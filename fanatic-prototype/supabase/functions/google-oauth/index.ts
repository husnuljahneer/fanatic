// Creator connects Google Calendar. Deploy with --no-verify-jwt: Google's redirect (GET) carries no
// Supabase JWT. POST actions verify the caller's JWT themselves (requireUser).
//   POST { action: "start" }       -> { url }: consent URL with PKCE and a single-use, 10-minute state
//   POST { action: "sync" }        -> pull busy times now (at most once a minute)
//   POST { action: "disconnect" }  -> revoke at Google, delete tokens, busy times and queued work
//   GET  ?code&state / ?error&state -> exchange the code, store encrypted tokens, 302 to the studio
// Responses are JSON or redirects only (Supabase serves HTML from functions as text/plain).
import { adminClient, corsHeaders, HttpError, requireUser, respond, rpcError } from "../_shared/http.ts";
import { codeChallengeS256, createCodeVerifier, decryptSecret, encryptSecret, normalizeAppUrl, studioRedirect, tokenContext } from "../_shared/crypto.ts";
import {
  buildGoogleAuthUrl,
  emailFromIdToken,
  exchangeGoogleCode,
  GoogleApiError,
  googleConfig,
  GoogleReconnectError,
  hasCalendarScopes,
  revokeGoogleToken,
  syncGoogleBusy,
} from "../_shared/google.ts";
import type { GoogleConfig } from "../_shared/google.ts";

const env = (name: string) => Deno.env.get(name);
const NOT_SET_UP = "Google Calendar isn't set up yet.";
const busyDays = () => {
  const value = Number(env("GOOGLE_BUSY_DAYS") ?? "60");
  return Number.isInteger(value) && value >= 7 && value <= 60 ? value : 60;
};

async function callback(request: Request, config: GoogleConfig | null): Promise<Response> {
  if (!config) {
    const appUrl = normalizeAppUrl(env("APP_URL"));
    return appUrl ? studioRedirect(appUrl, "google", "error", "not_set_up") : respond(503, { error: NOT_SET_UP });
  }
  const back = (result: "connected" | "error", reason?: string) => studioRedirect(config.appUrl, "google", result, reason);
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!/^[0-9a-f]{64}$/.test(state)) return back("error", "expired");

  const admin = adminClient();
  // Consumed first, so a state works once whatever the outcome.
  const { data: rows, error: stateError } = await admin.rpc("consume_integration_oauth_state", { p_state: state, p_provider: "google" });
  const pending = Array.isArray(rows) ? rows[0] : null;
  if (stateError || !pending?.creator_id || !pending.code_verifier) return back("error", "expired");
  if (url.searchParams.get("error")) return back("error", "denied");
  if (!code || code.length > 2048) return back("error", "failed");

  const creatorId = String(pending.creator_id);
  try {
    const token = await exchangeGoogleCode(config, code, pending.code_verifier);
    if (!hasCalendarScopes(token.scope)) {
      await revokeGoogleToken(token.refresh_token ?? token.access_token ?? "");
      return back("error", "missing_scope");
    }
    if (typeof token.refresh_token !== "string" || typeof token.access_token !== "string") return back("error", "failed");

    const [key] = config.keys;
    const now = new Date();
    const { error: saveError } = await admin.from("creator_integrations").upsert({
      creator_id: creatorId,
      provider: "google",
      status: "connected",
      account_label: emailFromIdToken(token.id_token),
      external_account_id: null,
      external_user_id: null,
      scopes: String(token.scope ?? "").slice(0, 1000),
      last_error: null,
      connected_at: now.toISOString(),
    }, { onConflict: "creator_id,provider" });
    if (saveError) throw new Error(`save connection ${saveError.code ?? ""}`);
    const { error: tokenError } = await admin.from("creator_integration_tokens").upsert({
      creator_id: creatorId,
      provider: "google",
      access_token_enc: await encryptSecret(token.access_token, key, tokenContext("google", creatorId, "access")),
      refresh_token_enc: await encryptSecret(token.refresh_token, key, tokenContext("google", creatorId, "refresh")),
      access_expires_at: new Date(now.getTime() + (Number(token.expires_in) > 0 ? Number(token.expires_in) : 3600) * 1000).toISOString(),
      refreshed_at: now.toISOString(),
    }, { onConflict: "creator_id,provider" });
    if (tokenError) throw new Error(`save tokens ${tokenError.code ?? ""}`);

    // First busy read right away so slots match the calendar at once; the cron keeps it fresh.
    await syncGoogleBusy(admin, config, creatorId, busyDays()).catch(() => undefined);
    return back("connected");
  } catch (error) {
    console.error("google-oauth callback failed", error instanceof GoogleApiError ? `${error.status} ${error.reason}` : (error as Error)?.message?.slice(0, 80));
    return back("error", "failed");
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const config = await googleConfig(env);
  if (request.method === "GET") return callback(request, config);
  if (request.method !== "POST") return respond(405, { error: "Use POST." });

  try {
    if (!config) throw new HttpError(503, NOT_SET_UP);
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      throw new HttpError(400, "The request is invalid.");
    }
    const { user } = await requireUser(request);
    const admin = adminClient();

    if (body.action === "start") {
      const verifier = createCodeVerifier();
      const { data: state, error } = await admin.rpc("create_integration_oauth_state", {
        p_creator_id: user.id,
        p_provider: "google",
        p_code_verifier: verifier,
      });
      if (error) throw rpcError(error, "Could not start the connection. Try again.");
      return respond(200, { url: buildGoogleAuthUrl(config, String(state), await codeChallengeS256(verifier)) });
    }

    if (body.action === "sync") {
      const { data: row } = await admin
        .from("creator_integrations")
        .select("status, last_synced_at")
        .eq("creator_id", user.id)
        .eq("provider", "google")
        .maybeSingle();
      if (!row) throw new HttpError(400, "Connect Google Calendar first.");
      if (row.last_synced_at && Date.now() - Date.parse(row.last_synced_at) < 60_000) return respond(200, { synced: false, recent: true });
      try {
        const busyBlocks = await syncGoogleBusy(admin, config, user.id, busyDays());
        return respond(200, { synced: true, busyBlocks });
      } catch (error) {
        if (error instanceof GoogleReconnectError) throw new HttpError(409, "Google Calendar access was removed. Reconnect to keep your busy times in sync.");
        throw new HttpError(502, "Google Calendar didn’t respond. Try again in a few minutes.");
      }
    }

    if (body.action === "disconnect") {
      const { data: tokens } = await admin
        .from("creator_integration_tokens")
        .select("refresh_token_enc")
        .eq("creator_id", user.id)
        .eq("provider", "google")
        .maybeSingle();
      if (tokens?.refresh_token_enc) {
        try {
          await revokeGoogleToken(await decryptSecret(tokens.refresh_token_enc, config.keys, tokenContext("google", user.id, "refresh")));
        } catch {
          // Unreadable token: nothing we can revoke; it is deleted below.
        }
      }
      const { error } = await admin.rpc("disconnect_creator_integration", { p_creator_id: user.id, p_provider: "google" });
      if (error) throw rpcError(error, "Could not disconnect Google Calendar. Try again.");
      return respond(200, { disconnected: true });
    }

    throw new HttpError(400, "Unknown action.");
  } catch (error) {
    if (error instanceof HttpError) return respond(error.status, { error: error.message });
    console.error("google-oauth failed", (error as Error)?.message?.slice(0, 120));
    return respond(500, { error: "Something went wrong on our side. Please try again." });
  }
});
