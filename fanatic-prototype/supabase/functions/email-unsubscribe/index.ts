// Public. Unsubscribes one address from one creator's marketing email (broadcasts).
// Deploy with --no-verify-jwt: mail clients' one-click POST (RFC 8058) carries no Supabase JWT.
//
//   GET  ?token=…  → 303 to the app page /u/<token>. Never changes anything: link scanners prefetch GETs.
//   POST ?token=…  with body "List-Unsubscribe=One-Click"   (the List-Unsubscribe header, from Gmail/Yahoo)
//   POST { token }                                          (the app page's button)
//
// The token is HMAC-SHA256(EMAIL_UNSUBSCRIBE_SECRET, creator_id|email), so it can't be forged or pointed at
// someone else; nothing is looked up for an invalid token.
import { adminClient, corsHeaders, respond } from "../_shared/http.ts";
import { UNSUBSCRIBE_TOKEN, verifyUnsubscribeToken } from "../_shared/email.ts";

async function readToken(request: Request, url: URL) {
  const fromQuery = url.searchParams.get("token") ?? "";
  if (fromQuery) return fromQuery;
  const text = (await request.text()).slice(0, 4096);
  if ((request.headers.get("Content-Type") ?? "").includes("application/json")) {
    try {
      const body = JSON.parse(text);
      return typeof body?.token === "string" ? body.token : "";
    } catch {
      return "";
    }
  }
  return new URLSearchParams(text).get("token") ?? "";
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const url = new URL(request.url);

  if (request.method === "GET") {
    const appUrl = (Deno.env.get("APP_URL") ?? "").trim().replace(/\/+$/, "");
    const token = url.searchParams.get("token") ?? "";
    if (/^https?:\/\//.test(appUrl) && UNSUBSCRIBE_TOKEN.test(token)) {
      return new Response(null, { status: 303, headers: { Location: `${appUrl}/u/${token}` } });
    }
    return respond(400, { error: "This unsubscribe link isn't valid." });
  }
  if (request.method !== "POST") return respond(405, { error: "Use POST." });

  const secret = Deno.env.get("EMAIL_UNSUBSCRIBE_SECRET") ?? "";
  if (!secret) return respond(503, { error: "Email isn't set up yet." });

  try {
    const token = await readToken(request, url);
    const parsed = await verifyUnsubscribeToken(secret, token);
    if (!parsed) return respond(400, { error: "This unsubscribe link isn't valid." });

    const admin = adminClient();
    const { data, error } = await admin.rpc("email_unsubscribe", { p_creator_id: parsed.creatorId, p_email: parsed.email });
    if (error) {
      console.error("email_unsubscribe failed", error.code);
      return respond(500, { error: "Something went wrong on our side. Please try again." });
    }
    return respond(200, { ok: true, creatorName: typeof data === "string" ? data : null });
  } catch (error) {
    console.error("email-unsubscribe failed", (error as Error).message?.slice(0, 80));
    return respond(500, { error: "Something went wrong on our side. Please try again." });
  }
});
