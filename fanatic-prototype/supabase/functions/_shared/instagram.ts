// Instagram AutoDM: "Instagram API with Instagram Login" (graph.instagram.com), the route Meta
// supports for professional accounts without a Facebook Page. Going live needs Meta app review for
// instagram_business_manage_messages and instagram_business_manage_comments (and Advanced Access).
// Secrets: IG_APP_ID, IG_APP_SECRET, IG_REDIRECT_URI, IG_WEBHOOK_VERIFY_TOKEN,
//          INTEGRATIONS_ENCRYPTION_KEY, APP_URL; optional IG_GRAPH_VERSION.
// Pure helpers (keyword matching, webhook parsing, signed requests) have no imports beyond
// ./crypto.ts and are unit-tested from node. Never log tokens or comment text.
import { bytesToBase64Url, decryptSecret, hmacSha256, loadEncryptionKeys, normalizeAppUrl, timingSafeEqual, tokenContext } from "./crypto.ts";
import type { EnvGetter } from "./crypto.ts";

export const INSTAGRAM_SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
  "instagram_business_manage_comments",
];

export type InstagramConfig = {
  appId: string;
  appSecret: string;
  redirectUri: string;
  appUrl: string;
  keys: CryptoKey[];
  graphVersion: string;
};

// deno-lint-ignore no-explicit-any
export type Admin = any;

export async function instagramConfig(env: EnvGetter): Promise<InstagramConfig | null> {
  const appId = env("IG_APP_ID")?.trim();
  const appSecret = env("IG_APP_SECRET")?.trim();
  const redirectUri = env("IG_REDIRECT_URI")?.trim();
  const appUrl = normalizeAppUrl(env("APP_URL"));
  const keys = await loadEncryptionKeys(env("INTEGRATIONS_ENCRYPTION_KEY"), env("INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS"));
  const version = env("IG_GRAPH_VERSION")?.trim() || "v24.0";
  if (!appId || !appSecret || !redirectUri || !/^https:\/\//.test(redirectUri) || !appUrl || !keys || !/^v\d{1,2}\.\d$/.test(version)) return null;
  return { appId, appSecret, redirectUri, appUrl, keys, graphVersion: version };
}

// The webhook needs only the app secret (signatures) and the verify token (subscription handshake).
export function instagramWebhookSecrets(env: EnvGetter): { appSecret: string; verifyToken: string } | null {
  const appSecret = env("IG_APP_SECRET")?.trim();
  const verifyToken = env("IG_WEBHOOK_VERIFY_TOKEN")?.trim();
  return appSecret && verifyToken ? { appSecret, verifyToken } : null;
}

export function buildInstagramAuthUrl(config: { appId: string; redirectUri: string }, state: string): string {
  const url = new URL("https://www.instagram.com/oauth/authorize");
  url.search = new URLSearchParams({
    enable_fb_login: "0",
    force_reauth: "true",
    client_id: config.appId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: INSTAGRAM_SCOPES.join(","),
    state,
  }).toString();
  return url.toString();
}

// ---------------------------------------------------------------------------
// Keywords and rules
// ---------------------------------------------------------------------------

export const KEYWORD_MAX = 30;
export const KEYWORDS_PER_RULE = 10;

// Same normal form the database enforces: lowercase, trimmed, single spaces, at most 30 characters.
export function normalizeKeyword(value: unknown): string {
  return String(value ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, KEYWORD_MAX)
    .trim();
}

export function parseKeywordList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/[,\n]/);
  const seen = new Set<string>();
  for (const item of items) {
    const keyword = normalizeKeyword(item);
    if (keyword && !seen.has(keyword)) seen.add(keyword);
    if (seen.size >= KEYWORDS_PER_RULE) break;
  }
  return [...seen];
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "\\p{L}\\p{M}\\p{N}_";

// Case-insensitive, whole word (or whole phrase), Unicode-aware: "link" matches "Link please!" and
// "send LINK", not "linkedin" or "blink". Phrases allow any run of whitespace between words.
export function matchesKeyword(text: unknown, keywords: readonly string[]): boolean {
  const haystack = String(text ?? "").normalize("NFC").toLowerCase();
  if (!haystack.trim()) return false;
  return keywords.some((raw) => {
    const keyword = normalizeKeyword(raw);
    if (!keyword) return false;
    const body = keyword.split(" ").map(escapeRegExp).join("\\s+");
    return new RegExp(`(?:^|[^${WORD}])${body}(?=$|[^${WORD}])`, "u").test(haystack);
  });
}

export type AutoDmRule = {
  id: string;
  enabled: boolean;
  keywords: string[];
  media_id: string | null;
};

// Rules for this exact post win over "any post" rules; within each group the caller's order
// (oldest first) decides. Only enabled rules match.
export function pickRule<T extends AutoDmRule>(rules: readonly T[], mediaId: string | null, text: unknown): T | null {
  const enabled = rules.filter((rule) => rule.enabled && Array.isArray(rule.keywords));
  const specific = enabled.filter((rule) => rule.media_id && rule.media_id === mediaId);
  const general = enabled.filter((rule) => !rule.media_id);
  return [...specific, ...general].find((rule) => matchesKeyword(text, rule.keywords)) ?? null;
}

export function pickPublicReply(replies: readonly string[] | null | undefined, commentId: string): string | null {
  const options = (replies ?? []).filter((reply) => typeof reply === "string" && reply.trim());
  if (!options.length) return null;
  let hash = 0;
  for (const char of String(commentId)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return options[hash % options.length].trim().slice(0, 150);
}

export function buildDmText(dmText: string, url: string | null): string {
  const text = String(dmText ?? "").trim().slice(0, 900);
  return (url ? `${text}\n\n${url}` : text).slice(0, 1000);
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

const ID = /^[A-Za-z0-9_]{1,64}$/;

export type CommentEvent = {
  accountId: string;
  commentId: string;
  mediaId: string | null;
  commenterId: string;
  parentId: string | null;
  text: string;
  commentedAt: Date;
};

// Extracts comment changes from an Instagram webhook payload; anything malformed is dropped.
// deno-lint-ignore no-explicit-any
export function parseCommentEvents(payload: any): CommentEvent[] {
  if (!payload || payload.object !== "instagram" || !Array.isArray(payload.entry)) return [];
  const events: CommentEvent[] = [];
  for (const entry of payload.entry.slice(0, 100)) {
    const accountId = String(entry?.id ?? "");
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(accountId) || !Array.isArray(entry?.changes)) continue;
    const time = Number(entry.time);
    const commentedAt = Number.isFinite(time) && time > 0 ? new Date(time > 1e12 ? time : time * 1000) : new Date();
    for (const change of entry.changes.slice(0, 100)) {
      if (change?.field !== "comments" || !change.value) continue;
      const value = change.value;
      const commentId = String(value.id ?? "");
      const commenterId = String(value.from?.id ?? "");
      const mediaId = value.media?.id == null ? null : String(value.media.id);
      const parentId = value.parent_id == null ? null : String(value.parent_id);
      if (!ID.test(commentId) || !ID.test(commenterId) || (mediaId && !ID.test(mediaId))) continue;
      events.push({
        accountId,
        commentId,
        mediaId,
        commenterId,
        parentId,
        text: typeof value.text === "string" ? value.text.slice(0, 2200) : "",
        commentedAt,
      });
    }
  }
  return events;
}

// Comments AutoDM acts on: top-level comments by someone other than the account itself (the
// account's own public replies arrive as comment events too, and must never trigger a rule).
export const isActionableComment = (event: CommentEvent) => !event.parentId && event.commenterId !== event.accountId;

// Meta's deauthorize and data-deletion callbacks: "<base64url sig>.<base64url payload>",
// sig = HMAC-SHA256(app secret, payload as sent). Returns the payload, or null if invalid.
// deno-lint-ignore no-explicit-any
export async function parseSignedRequest(signedRequest: unknown, appSecret: string): Promise<Record<string, any> | null> {
  if (typeof signedRequest !== "string" || !appSecret) return null;
  const [signature, payload, extra] = signedRequest.split(".");
  if (!signature || !payload || extra !== undefined) return null;
  const expected = bytesToBase64Url(await hmacSha256(appSecret, payload));
  if (!timingSafeEqual(expected, signature.replace(/=+$/, ""))) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    if (String(json?.algorithm ?? "").toUpperCase() !== "HMAC-SHA256") return null;
    return json;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Graph API
// ---------------------------------------------------------------------------

export class InstagramApiError extends Error {
  status: number;
  code: number;
  subcode: number;
  constructor(status: number, code: number, subcode: number) {
    super(`Instagram API ${status} ${code}/${subcode}`);
    this.status = status;
    this.code = code;
    this.subcode = subcode;
  }
}

export class InstagramReconnectError extends Error {
  constructor() {
    super("Instagram needs to be reconnected.");
  }
}

// What the job runner does with an API error. Rate limits and 5xx retry later; an invalid token
// needs the creator to reconnect; anything else (outside the reply window, user can't receive
// messages, reply already sent) is final.
export function classifyInstagramError(error: unknown): { action: "retry" | "reconnect" | "fail"; code: string } {
  if (!(error instanceof InstagramApiError)) return { action: "retry", code: "network" };
  const code = `ig_${error.code || error.status}${error.subcode ? `_${error.subcode}` : ""}`;
  if (error.code === 190 || error.status === 401) return { action: "reconnect", code };
  if ([4, 17, 32, 613, 80002, 80006].includes(error.code) || error.status === 429 || error.status >= 500) return { action: "retry", code };
  return { action: "fail", code };
}

async function graphFetch(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  // deno-lint-ignore no-explicit-any
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!response.ok || data?.error) {
    throw new InstagramApiError(response.ok ? 400 : response.status, Number(data?.error?.code ?? 0) || 0, Number(data?.error?.error_subcode ?? 0) || 0);
  }
  return data;
}

const graph = (config: InstagramConfig, path: string) => `https://graph.instagram.com/${config.graphVersion}${path}`;

export async function exchangeInstagramCode(config: InstagramConfig, code: string) {
  const data = await graphFetch("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.appId,
      client_secret: config.appSecret,
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
      code,
    }).toString(),
  });
  const item = Array.isArray(data?.data) ? data.data[0] : data;
  if (typeof item?.access_token !== "string") throw new InstagramApiError(502, 0, 0);
  return { accessToken: item.access_token as string, permissions: String(item.permissions ?? "") };
}

// Short-lived (1 hour) -> long-lived (60 days) token. Refreshed by the cron before it expires.
export async function exchangeLongLivedToken(config: InstagramConfig, shortToken: string) {
  const url = new URL("https://graph.instagram.com/access_token");
  url.search = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: config.appSecret, access_token: shortToken }).toString();
  const data = await graphFetch(url.toString());
  if (typeof data?.access_token !== "string") throw new InstagramApiError(502, 0, 0);
  return { accessToken: data.access_token as string, expiresIn: Number(data.expires_in) || 5_184_000 };
}

export async function refreshLongLivedToken(token: string) {
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.search = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token }).toString();
  const data = await graphFetch(url.toString());
  if (typeof data?.access_token !== "string") throw new InstagramApiError(502, 0, 0);
  return { accessToken: data.access_token as string, expiresIn: Number(data.expires_in) || 5_184_000 };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// user_id is the professional account id used in webhooks (entry.id); id is app-scoped.
export async function getInstagramProfile(config: InstagramConfig, token: string) {
  const data = await graphFetch(graph(config, "/me?fields=id,user_id,username,account_type"), { headers: bearer(token) });
  return {
    id: String(data?.id ?? ""),
    userId: String(data?.user_id ?? data?.id ?? ""),
    username: String(data?.username ?? "").slice(0, 60),
    accountType: String(data?.account_type ?? "").toUpperCase(),
  };
}

export function subscribeInstagramWebhooks(config: InstagramConfig, token: string) {
  return graphFetch(graph(config, "/me/subscribed_apps?subscribed_fields=comments"), { method: "POST", headers: bearer(token) });
}

export function unsubscribeInstagramWebhooks(config: InstagramConfig, token: string) {
  return graphFetch(graph(config, "/me/subscribed_apps"), { method: "DELETE", headers: bearer(token) });
}

// Private reply: one DM per comment, within 7 days of the comment.
export function sendPrivateReply(config: InstagramConfig, token: string, accountId: string, commentId: string, text: string) {
  return graphFetch(graph(config, `/${encodeURIComponent(accountId)}/messages`), {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
  });
}

export function replyToComment(config: InstagramConfig, token: string, commentId: string, message: string) {
  return graphFetch(graph(config, `/${encodeURIComponent(commentId)}/replies`), {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ message }).toString(),
  });
}

export async function listInstagramMedia(config: InstagramConfig, token: string) {
  const data = await graphFetch(graph(config, "/me/media?fields=id,caption,media_type,permalink,timestamp&limit=30"), { headers: bearer(token) });
  return (Array.isArray(data?.data) ? data.data : [])
    // deno-lint-ignore no-explicit-any
    .filter((item: any) => ID.test(String(item?.id ?? "")))
    // deno-lint-ignore no-explicit-any
    .map((item: any) => ({
      id: String(item.id),
      caption: String(item.caption ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
      mediaType: String(item.media_type ?? "").slice(0, 20),
      permalink: /^https:\/\/(www\.)?instagram\.com\//.test(String(item.permalink ?? "")) ? String(item.permalink) : null,
      timestamp: typeof item.timestamp === "string" ? item.timestamp : null,
    }));
}

// ---------------------------------------------------------------------------
// Database-backed helpers
// ---------------------------------------------------------------------------

export async function getInstagramToken(admin: Admin, config: InstagramConfig, creatorId: string): Promise<string> {
  const { data: row, error } = await admin
    .from("creator_integration_tokens")
    .select("access_token_enc, access_expires_at")
    .eq("creator_id", creatorId)
    .eq("provider", "instagram")
    .maybeSingle();
  if (error) throw new Error("Could not load Instagram token.");
  const expired = row?.access_expires_at && Date.parse(row.access_expires_at) <= Date.now();
  if (!row?.access_token_enc || expired) {
    await admin.from("creator_integrations").update({ status: "needs_reconnect", last_error: expired ? "token_expired" : "token_missing" })
      .eq("creator_id", creatorId).eq("provider", "instagram");
    throw new InstagramReconnectError();
  }
  try {
    return await decryptSecret(row.access_token_enc, config.keys, tokenContext("instagram", creatorId, "access"));
  } catch {
    await admin.from("creator_integrations").update({ status: "needs_reconnect", last_error: "token_unreadable" })
      .eq("creator_id", creatorId).eq("provider", "instagram");
    throw new InstagramReconnectError();
  }
}
