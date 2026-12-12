// Email plumbing shared by email-dispatch and email-unsubscribe: configuration, unsubscribe tokens
// (HMAC-SHA256), constant-time comparison, and the Resend HTTP call.
// Dependency-free (WebCrypto + fetch only), so node tests can import it. Never log secrets or addresses here.

export type EmailConfig = {
  apiKey: string;
  fromAddress: string;
  appUrl: string;
  unsubscribeSecret: string;
  functionsUrl: string;
};

const REQUIRED = ["RESEND_API_KEY", "EMAIL_FROM", "APP_URL", "EMAIL_UNSUBSCRIBE_SECRET", "SUPABASE_URL"] as const;

// EMAIL_FROM may be "hello@mail.example.com" or "Fanatic <hello@mail.example.com>"; only the address is used,
// because the display name is set per email ("<Creator> via Fanatic").
export function parseFromAddress(value: string | undefined | null) {
  const text = String(value ?? "").trim();
  const match = text.match(/<([^<>\s]+)>\s*$/);
  const address = (match ? match[1] : text).toLowerCase();
  return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]+$/.test(address) ? address : "";
}

function httpsBase(value: string | undefined | null) {
  const text = String(value ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(text) ? text : "";
}

// Returns the config, or the names of what's missing (names only, never values).
export function readEmailConfig(env: (name: string) => string | undefined) {
  const missing: string[] = REQUIRED.filter((name) => !String(env(name) ?? "").trim());
  const fromAddress = parseFromAddress(env("EMAIL_FROM"));
  const appUrl = httpsBase(env("APP_URL"));
  const supabaseUrl = httpsBase(env("SUPABASE_URL"));
  if (env("EMAIL_FROM") && !fromAddress) missing.push("EMAIL_FROM (invalid)");
  if (env("APP_URL") && !appUrl) missing.push("APP_URL (invalid)");
  if ((env("EMAIL_UNSUBSCRIBE_SECRET") ?? "").length > 0 && (env("EMAIL_UNSUBSCRIBE_SECRET") ?? "").length < 32) {
    missing.push("EMAIL_UNSUBSCRIBE_SECRET (use at least 32 characters)");
  }
  if (missing.length) return { config: null, missing };
  const config: EmailConfig = {
    apiKey: String(env("RESEND_API_KEY")).trim(),
    fromAddress,
    appUrl,
    unsubscribeSecret: String(env("EMAIL_UNSUBSCRIBE_SECRET")),
    functionsUrl: `${supabaseUrl}/functions/v1`,
  };
  return { config, missing };
}

// ---------------------------------------------------------------------------
// Constant-time comparison and base64url
// ---------------------------------------------------------------------------

export function timingSafeEqual(a: string, b: string) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return difference === 0;
}

export function base64UrlEncode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text: string) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Unsubscribe tokens: <base64url(creator_id|email)>.<base64url(HMAC-SHA256(secret, creator_id|email))>
// Self-contained, so links keep working after the outbox row is purged. The address is encoded, not
// encrypted: the link is only ever sent to that address.
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UNSUBSCRIBE_TOKEN = /^[A-Za-z0-9_-]{16,400}\.[A-Za-z0-9_-]{43}$/;

async function hmacSha256(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export async function createUnsubscribeToken(secret: string, creatorId: string, email: string) {
  if (!secret) throw new Error("missing_secret");
  const message = `${creatorId.toLowerCase()}|${email.trim().toLowerCase()}`;
  const data = base64UrlEncode(new TextEncoder().encode(message));
  return `${data}.${base64UrlEncode(await hmacSha256(secret, message))}`;
}

export async function verifyUnsubscribeToken(secret: string, token: string) {
  if (!secret || typeof token !== "string" || !UNSUBSCRIBE_TOKEN.test(token)) return null;
  const [data, signature] = token.split(".");
  const bytes = base64UrlDecode(data);
  if (!bytes) return null;
  let message: string;
  try {
    message = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const expected = base64UrlEncode(await hmacSha256(secret, message));
  if (!timingSafeEqual(expected, signature)) return null;
  const separator = message.indexOf("|");
  const creatorId = message.slice(0, separator);
  const email = message.slice(separator + 1);
  if (separator < 0 || !UUID.test(creatorId) || !email || email.length > 254) return null;
  return { creatorId, email };
}

// ---------------------------------------------------------------------------
// Resend
// ---------------------------------------------------------------------------

export type SendOutcome =
  | { ok: true; id: string }
  // retry: try again later with backoff. stop: don't send anything else this run (bad key, unverified
  // domain, rate limited); the remaining claimed rows are released untouched.
  | { ok: false; retry: boolean; stop: boolean; code: string };

const code = (status: number | string, name?: unknown) =>
  `resend_${status}${typeof name === "string" && name ? `_${name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 60)}` : ""}`;

export async function sendWithResend(
  apiKey: string,
  body: unknown,
  idempotencyKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SendOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        // Resend dedupes for 24 h: a retry after a timeout or crash never sends twice.
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, retry: true, stop: false, code: "resend_network" };
  }
  let json: Record<string, unknown> = {};
  try {
    json = await response.json();
  } catch {
    // keep the empty object
  }
  if (response.ok && typeof json.id === "string") return { ok: true, id: json.id };
  if (response.ok) return { ok: false, retry: true, stop: false, code: "resend_no_id" };
  const status = response.status;
  if (status === 401 || status === 403) return { ok: false, retry: true, stop: true, code: code(status, json.name) };
  if (status === 429) return { ok: false, retry: true, stop: true, code: code(status, json.name) };
  if (status === 409) {
    // Same key still in flight: try later. Same key with a different body: retrying can't help.
    const concurrent = json.name === "concurrent_idempotent_requests";
    return { ok: false, retry: concurrent, stop: false, code: code(status, json.name) };
  }
  if (status >= 500) return { ok: false, retry: true, stop: false, code: code(status, json.name) };
  return { ok: false, retry: false, stop: false, code: code(status, json.name) };
}
