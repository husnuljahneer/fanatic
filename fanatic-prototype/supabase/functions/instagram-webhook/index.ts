// Instagram webhooks (deploy with --no-verify-jwt; authenticated by Meta's signature).
//   GET  hub.mode=subscribe&hub.verify_token=...&hub.challenge=...  -> echoes the challenge
//   POST comments events, X-Hub-Signature-256 = HMAC-SHA256(IG_APP_SECRET, raw body)
//        -> matches keywords and queues one private reply per matching comment (sent by integrations-cron)
//   POST ?callback=deauthorize | ?callback=data-deletion  (signed_request from Meta)
// Stored: comment id, media id, the commenter's Instagram-scoped id, matched rule, outcome (30 days).
// Comment text and usernames are never stored or logged.
import { adminClient, respond } from "../_shared/http.ts";
import { normalizeAppUrl, randomHex, timingSafeEqual, verifyHubSignature } from "../_shared/crypto.ts";
import { instagramWebhookSecrets, isActionableComment, parseCommentEvents, parseSignedRequest, pickRule } from "../_shared/instagram.ts";
import type { AutoDmRule } from "../_shared/instagram.ts";

const env = (name: string) => Deno.env.get(name);
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });

function dailyCap() {
  const value = Number(env("IG_DAILY_DM_CAP") ?? "1000");
  return Number.isInteger(value) && value >= 1 && value <= 10000 ? value : 1000;
}

async function signedRequestCallback(request: Request, kind: string, appSecret: string): Promise<Response> {
  let signedRequest: string | null = null;
  try {
    signedRequest = new URLSearchParams(await request.text()).get("signed_request");
  } catch {
    signedRequest = null;
  }
  const payload = await parseSignedRequest(signedRequest, appSecret);
  const userId = String(payload?.user_id ?? "");
  if (!payload || !/^[A-Za-z0-9_.-]{1,100}$/.test(userId)) return new Response("Invalid signed request", { status: 400 });
  const { error } = await adminClient().rpc("forget_instagram_account", { p_instagram_user_id: userId, p_erase: kind === "data-deletion" });
  if (error) {
    console.error("instagram forget failed", error.code ?? "");
    return new Response("Processing failed", { status: 500 });
  }
  if (kind === "deauthorize") return ok();
  const confirmationCode = randomHex(8);
  const appUrl = normalizeAppUrl(env("APP_URL")) ?? "";
  return respond(200, { url: `${appUrl}/privacy?deletion=${confirmationCode}`, confirmation_code: confirmationCode });
}

Deno.serve(async (request: Request) => {
  const secrets = instagramWebhookSecrets(env);
  if (!secrets) return respond(503, { error: "Instagram AutoDM isn't set up yet." });
  const url = new URL(request.url);

  if (request.method === "GET") {
    const challenge = url.searchParams.get("hub.challenge") ?? "";
    const valid = url.searchParams.get("hub.mode") === "subscribe"
      && timingSafeEqual(url.searchParams.get("hub.verify_token") ?? "", secrets.verifyToken)
      && /^[A-Za-z0-9_-]{1,200}$/.test(challenge);
    return valid ? new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } }) : new Response("Forbidden", { status: 403 });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const callbackKind = url.searchParams.get("callback");
  if (callbackKind === "deauthorize" || callbackKind === "data-deletion") return signedRequestCallback(request, callbackKind, secrets.appSecret);

  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > 1_000_000) return new Response("Payload too large", { status: 413 });
  if (!(await verifyHubSignature(raw, request.headers.get("x-hub-signature-256"), secrets.appSecret))) {
    return new Response("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response("Invalid body", { status: 400 });
  }

  const events = parseCommentEvents(payload).filter(isActionableComment);
  if (!events.length) return ok();

  const admin = adminClient();
  const creators = new Map<string, { creatorId: string; rules: (AutoDmRule & { created_at: string })[] } | null>();
  try {
    for (const event of events) {
      if (!creators.has(event.accountId)) {
        const { data: integration, error } = await admin
          .from("creator_integrations")
          .select("creator_id")
          .eq("provider", "instagram")
          .eq("external_account_id", event.accountId)
          .eq("status", "connected")
          .maybeSingle();
        if (error) throw error;
        if (!integration) {
          creators.set(event.accountId, null);
        } else {
          const { data: rules, error: rulesError } = await admin
            .from("instagram_autodm_rules")
            .select("id, enabled, keywords, media_id, created_at")
            .eq("creator_id", integration.creator_id)
            .eq("enabled", true)
            .order("created_at", { ascending: true })
            .limit(25);
          if (rulesError) throw rulesError;
          creators.set(event.accountId, { creatorId: integration.creator_id, rules: rules ?? [] });
        }
      }
      const creator = creators.get(event.accountId);
      if (!creator) continue;
      const rule = pickRule(creator.rules, event.mediaId, event.text);
      if (!rule) continue;
      const { error } = await admin.rpc("record_instagram_comment", {
        p_account_id: event.accountId,
        p_comment_id: event.commentId,
        p_media_id: event.mediaId,
        p_commenter_id: event.commenterId,
        p_rule_id: rule.id,
        p_commented_at: event.commentedAt.toISOString(),
        p_daily_cap: dailyCap(),
      });
      if (error) throw error;
    }
  } catch (error) {
    // Non-2xx makes Meta retry; record_instagram_comment is idempotent per comment id.
    console.error("instagram-webhook failed", (error as { code?: string })?.code ?? "");
    return new Response("Processing failed", { status: 500 });
  }
  return ok();
});
