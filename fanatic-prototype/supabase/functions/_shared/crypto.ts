// Crypto helpers for the integrations (Google Calendar, Instagram, cron). WebCrypto only, no imports,
// so the same file runs in Deno (Edge Functions) and in Node 24 (tests/integrations.test.mjs).
//
// Token encryption: AES-256-GCM, 96-bit random IV, additional data = "<provider>:<creator>:<field>",
// stored as "v1.<iv>.<ciphertext+tag>" (base64url). The additional data binds a ciphertext to its row
// and field, so a token copied into another creator's row fails to decrypt.
// Key: INTEGRATIONS_ENCRYPTION_KEY = base64 of 32 random bytes (`openssl rand -base64 32`).
// Rotation: set the new key, move the old one to INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS; tokens are
// decrypted with either and re-encrypted with the new key the next time they are refreshed.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(value: string): Uint8Array {
  const normalized = String(value).trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) throw new Error("Invalid base64.");
  const padded = normalized.replace(/=+$/, "") + "=".repeat((4 - (normalized.replace(/=+$/, "").length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let index = 0; index < bytes.length; index += 1) hex += bytes[index].toString(16).padStart(2, "0");
  return hex;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export const randomHex = (length = 32) => bytesToHex(randomBytes(length));

// RFC 7636 code verifier: 64 characters from the unreserved set.
export const createCodeVerifier = () => bytesToBase64Url(randomBytes(48));

export async function codeChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

// Constant-time string comparison (length is not secret here: signatures and tokens have fixed sizes).
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0;
}

export async function hmacSha256(secret: string | Uint8Array, data: string | Uint8Array): Promise<Uint8Array> {
  const keyBytes = typeof secret === "string" ? encoder.encode(secret) : secret;
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, typeof data === "string" ? encoder.encode(data) : data);
  return new Uint8Array(signature);
}

export async function hmacSha256Hex(secret: string | Uint8Array, data: string | Uint8Array): Promise<string> {
  return bytesToHex(await hmacSha256(secret, data));
}

// Meta webhooks: X-Hub-Signature-256 = "sha256=" + hex(HMAC_SHA256(app secret, raw body bytes)).
export async function verifyHubSignature(rawBody: Uint8Array, header: string | null | undefined, appSecret: string): Promise<boolean> {
  if (!appSecret || typeof header !== "string") return false;
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!match) return false;
  const expected = await hmacSha256Hex(appSecret, rawBody);
  return timingSafeEqual(expected, match[1].toLowerCase());
}

// "Authorization: Bearer <secret>" check for the cron endpoint.
export function bearerMatches(authorization: string | null | undefined, secret: string): boolean {
  if (!secret || typeof authorization !== "string") return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return Boolean(match) && timingSafeEqual(match![1].trim(), secret);
}

// Imports a base64 (standard or url-safe) 32-byte key. Returns null for a missing or wrong-size key.
export async function importEncryptionKey(secret: string | null | undefined): Promise<CryptoKey | null> {
  if (!secret) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64UrlToBytes(secret);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// Current key first, then the previous one (rotation). Null when the current key is missing or invalid.
export async function loadEncryptionKeys(current: string | null | undefined, previous?: string | null): Promise<CryptoKey[] | null> {
  const primary = await importEncryptionKey(current);
  if (!primary) return null;
  const fallback = await importEncryptionKey(previous ?? null);
  return fallback ? [primary, fallback] : [primary];
}

export const tokenContext = (provider: string, creatorId: string, field: string) => `${provider}:${creatorId}:${field}`;

export async function encryptSecret(plaintext: string, key: CryptoKey, context: string): Promise<string> {
  if (typeof plaintext !== "string" || !plaintext) throw new Error("Nothing to encrypt.");
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, encoder.encode(plaintext));
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(token: string, keys: CryptoKey[], context: string): Promise<string> {
  const match = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/.exec(String(token ?? ""));
  if (!match) throw new Error("Unsupported token format.");
  const iv = base64UrlToBytes(match[1]);
  const data = base64UrlToBytes(match[2]);
  for (const key of keys) {
    try {
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, data);
      return decoder.decode(plaintext);
    } catch {
      // try the next key
    }
  }
  throw new Error("Token could not be decrypted.");
}

// Reads an env var through an injected getter (Deno.env.get in functions, a map in tests).
export type EnvGetter = (name: string) => string | undefined;

// APP_URL must be an absolute https origin (http allowed only for localhost), without a trailing slash.
export function normalizeAppUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

// Where OAuth callbacks send the creator back to: the studio, with a result the studio shows once.
export function studioRedirect(appUrl: string, provider: string, result: "connected" | "error", reason?: string): Response {
  const url = new URL(`${appUrl}/`);
  url.searchParams.set("integration", provider);
  url.searchParams.set("result", result);
  if (reason) url.searchParams.set("reason", reason.replace(/[^a-z_]/g, "").slice(0, 40));
  return new Response(null, { status: 302, headers: { Location: url.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
