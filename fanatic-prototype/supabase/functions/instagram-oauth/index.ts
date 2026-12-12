// Creator connects an Instagram professional account (Instagram API with Instagram Login).
// Deploy with --no-verify-jwt: Instagram's redirect (GET) carries no Supabase JWT. POST actions
// verify the caller's JWT themselves (requireUser).
//   POST { action: "start" }       -> { url }: consent URL with a single-use, 10-minute state
//   POST { action: "media" }       -> { media: [{ id, caption, permalink, timestamp }] } for the rule editor
//   POST { action: "disconnect" }  -> unsubscribe webhooks, delete the token and queued replies
//   GET  ?code&state / ?error&state -> long-lived token (encrypted), webhook subscription, 302 to the studio
import { adminClient, corsHeaders, HttpError, requireUser, respond, rpcError } from "../_shared/http.ts";
import { encryptSecret, normalizeAppUrl, studioRedirect, tokenContext } from "../_shared/crypto.ts";
import {
  buildInstagramAuthUrl,
  exchangeInstagramCode,
  exchangeLongLivedToken,
  getInstagramProfile,
  getInstagramToken,
  INSTAGRAM_SCOPES,
  InstagramApiError,
  instagramConfig,
  InstagramReconnectError,
  listInstagramMedia,
  subscribeInstagramWebhooks,
  unsubscribeInstagramWebhooks,
} from "../_shared/instagram.ts";
import type { InstagramConfig } from "../_shared/instagram.ts";

const env = (name: string) => Deno.env.get(name);
const NOT_SET_UP = "Instagram AutoDM isn't set up yet.";
const PROFESSIONAL = new Set(["BUSINESS", "MEDIA_CREATOR"]);

async function callback(request: Request, config: InstagramConfig | null): Promise<Response> {
  if (!config) {
    const appUrl = normalizeAppUrl(env("APP_URL"));
    return appUrl ? studioRedirect(appUrl, "instagram", "error", "not_set_up") : respond(503, { error: NOT_SET_UP });
  }
  const back = (result: "connected" | "error", reason?: string) => studioRedirect(config.appUrl, "instagram", result, reason);
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  // Instagram appends "#_" to the redirect; the code itself never contains "#".
  const code = (url.searchParams.get("code") ?? "").replace(/#_$/, "");
  if (!/^[0-9a-f]{64}$/.test(state)) return back("error", "expired");

  const admin = adminClient();
  const { data: rows, error: stateError } = await admin.rpc("consume_integration_oauth_state", { p_state: state, p_provider: "instagram" });
  const pending = Array.isArray(rows) ? rows[0] : null;
  if (stateError || !pending?.creator_id) return back("error", "expired");
  if (url.searchParams.get("error")) return back("error", "denied");
  if (!code || code.length > 2048) return back("error", "failed");

  const creatorId = String(pending.creator_id);
  try {
    const short = await exchangeInstagramCode(config, code);
    const granted = new Set(short.permissions.split(/[,\s]+/).filter(Boolean));
    if (granted.size && !INSTAGRAM_SCOPES.every((scope) => granted.has(scope))) return back("error", "missing_scope");
    const long = await exchangeLongLivedToken(config, short.accessToken);
    const profile = await getInstagramProfile(config, long.accessToken);
    if (!PROFESSIONAL.has(profile.accountType)) return back("error", "not_professional");
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(profile.userId)) return back("error", "failed");

    const now = new Date();
    const { error: saveError } = await admin.from("creator_integrations").upsert({
      creator_id: creatorId,
      provider: "instagram",
      status: "connected",
      account_label: profile.username ? `@${profile.username}` : null,
      external_account_id: profile.userId,
      external_user_id: /^[A-Za-z0-9_.-]{1,100}$/.test(profile.id) ? profile.id : null,
      scopes: INSTAGRAM_SCOPES.join(","),
      last_error: null,
      connected_at: now.toISOString(),
    }, { onConflict: "creator_id,provider" });
    if (saveError?.code === "23505") return back("error", "in_use");
    if (saveError) throw new Error(`save connection ${saveError.code ?? ""}`);
    const { error: tokenError } = await admin.from("creator_integration_tokens").upsert({
      creator_id: creatorId,
      provider: "instagram",
      access_token_enc: await encryptSecret(long.accessToken, config.keys[0], tokenContext("instagram", creatorId, "access")),
      refresh_token_enc: null,
      access_expires_at: new Date(now.getTime() + long.expiresIn * 1000).toISOString(),
      refreshed_at: now.toISOString(),
    }, { onConflict: "creator_id,provider" });
    if (tokenError) throw new Error(`save token ${tokenError.code ?? ""}`);

    try {
      await subscribeInstagramWebhooks(config, long.accessToken);
    } catch (error) {
      console.error("instagram webhook subscription failed", error instanceof InstagramApiError ? `${error.status} ${error.code}` : "network");
      await admin.from("creator_integrations").update({ last_error: "webhook_subscribe_failed" }).eq("creator_id", creatorId).eq("provider", "instagram");
    }
    return back("connected");
  } catch (error) {
    console.error("instagram-oauth callback failed", error instanceof InstagramApiError ? `${error.status} ${error.code}/${error.subcode}` : (error as Error)?.message?.slice(0, 80));
    return back("error", "failed");
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const config = await instagramConfig(env);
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
      const { data: state, error } = await admin.rpc("create_integration_oauth_state", {
        p_creator_id: user.id,
        p_provider: "instagram",
        p_code_verifier: null,
      });
      if (error) throw rpcError(error, "Could not start the connection. Try again.");
      return respond(200, { url: buildInstagramAuthUrl(config, String(state)) });
    }

    if (body.action === "media") {
      try {
        const token = await getInstagramToken(admin, config, user.id);
        return respond(200, { media: await listInstagramMedia(config, token) });
      } catch (error) {
        if (error instanceof InstagramReconnectError) throw new HttpError(409, "Reconnect Instagram to load your posts.");
        throw new HttpError(502, "Instagram didn’t respond. Try again in a few minutes.");
      }
    }

    if (body.action === "disconnect") {
      try {
        const token = await getInstagramToken(admin, config, user.id);
        await unsubscribeInstagramWebhooks(config, token);
      } catch {
        // Already revoked or expired: the creator can also remove the app in Instagram settings.
      }
      const { error } = await admin.rpc("disconnect_creator_integration", { p_creator_id: user.id, p_provider: "instagram" });
      if (error) throw rpcError(error, "Could not disconnect Instagram. Try again.");
      return respond(200, { disconnected: true });
    }

    throw new HttpError(400, "Unknown action.");
  } catch (error) {
    if (error instanceof HttpError) return respond(error.status, { error: error.message });
    console.error("instagram-oauth failed", (error as Error)?.message?.slice(0, 120));
    return respond(500, { error: "Something went wrong on our side. Please try again." });
  }
});
