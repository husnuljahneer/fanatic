// Google Calendar for creators: OAuth 2.0 (authorization code + PKCE, offline access), free/busy
// sync into creator_busy_blocks, and booking events with an auto-created Google Meet link.
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI, INTEGRATIONS_ENCRYPTION_KEY, APP_URL.
// No imports beyond ./crypto.ts, so the pure helpers are unit-tested from node. Never log tokens:
// errors carry the HTTP status and Google's short reason code only.
import { decryptSecret, encryptSecret, loadEncryptionKeys, normalizeAppUrl, tokenContext } from "./crypto.ts";
import type { EnvGetter } from "./crypto.ts";

// calendar.events: create/delete the booking events. calendar.freebusy: busy times only (no titles).
// openid + email: label the connection ("Connected as ...").
export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
];
export const GOOGLE_SCOPES = ["openid", "email", ...GOOGLE_CALENDAR_SCOPES];

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  appUrl: string;
  keys: CryptoKey[];
};

// deno-lint-ignore no-explicit-any
export type Admin = any;

export async function googleConfig(env: EnvGetter): Promise<GoogleConfig | null> {
  const clientId = env("GOOGLE_CLIENT_ID")?.trim();
  const clientSecret = env("GOOGLE_CLIENT_SECRET")?.trim();
  const redirectUri = env("GOOGLE_REDIRECT_URI")?.trim();
  const appUrl = normalizeAppUrl(env("APP_URL"));
  const keys = await loadEncryptionKeys(env("INTEGRATIONS_ENCRYPTION_KEY"), env("INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS"));
  if (!clientId || !clientSecret || !redirectUri || !/^https:\/\//.test(redirectUri) || !appUrl || !keys) return null;
  return { clientId, clientSecret, redirectUri, appUrl, keys };
}

export function buildGoogleAuthUrl(config: { clientId: string; redirectUri: string }, state: string, codeChallenge: string): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

// Google's consent screen lets people untick scopes; both calendar scopes are required.
export function hasCalendarScopes(scope: unknown): boolean {
  const granted = new Set(String(scope ?? "").split(/\s+/).filter(Boolean));
  return GOOGLE_CALENDAR_SCOPES.every((item) => granted.has(item));
}

// The id_token comes straight from Google's token endpoint over TLS, so its payload is only decoded
// (not verified) and used as a display label, never for authorization.
export function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  const part = idToken.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    const email = typeof json.email === "string" ? json.email.trim().toLowerCase() : "";
    return /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email) ? email : null;
  } catch {
    return null;
  }
}

// Client-chosen event id (base32hex: 0-9 a-v), so a retried create returns 409 instead of a duplicate event.
export function googleEventId(appointmentId: string): string {
  const hex = String(appointmentId).toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error("Invalid appointment id.");
  return `fanatic${hex}`;
}

export function isGoogleMeetLocation(location: unknown): boolean {
  const value = String(location ?? "").toLowerCase().replace(/[\s-]+/g, " ").trim();
  return value === "meet" || value === "gmeet" || value === "g meet" || value.startsWith("google meet") || value.includes("meet.google.com");
}

const MEET_LINK = /^https:\/\/meet\.google\.com\/[a-z0-9-]{3,64}$/;

// deno-lint-ignore no-explicit-any
export function extractMeetLink(event: any): string | null {
  const candidates = [
    event?.hangoutLink,
    ...(Array.isArray(event?.conferenceData?.entryPoints)
      // deno-lint-ignore no-explicit-any
      ? event.conferenceData.entryPoints.filter((entry: any) => entry?.entryPointType === "video").map((entry: any) => entry?.uri)
      : []),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const link = candidate.split("?")[0].toLowerCase();
    if (MEET_LINK.test(link)) return link;
  }
  return null;
}

export type BusyBlock = { start: string; end: string };

// Clips free/busy periods to [from, to), drops invalid ones, merges overlaps, caps the count.
export function normalizeBusyBlocks(busy: unknown, from: Date, to: Date, max = 2000): BusyBlock[] {
  if (!Array.isArray(busy)) return [];
  const periods = busy
    .map((item) => ({ start: Date.parse(item?.start), end: Date.parse(item?.end) }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end))
    .map((item) => ({ start: Math.max(item.start, from.getTime()), end: Math.min(item.end, to.getTime()) }))
    .filter((item) => item.end > item.start)
    .sort((left, right) => left.start - right.start);
  const merged: { start: number; end: number }[] = [];
  for (const period of periods) {
    const last = merged[merged.length - 1];
    if (last && period.start <= last.end) last.end = Math.max(last.end, period.end);
    else merged.push({ ...period });
  }
  return merged.slice(0, max).map((item) => ({ start: new Date(item.start).toISOString(), end: new Date(item.end).toISOString() }));
}

export type CalendarJobContext = {
  creator_id: string;
  status: string;
  title: string;
  customer_name: string;
  customer_email: string;
  customer_note: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  google_event_id: string | null;
  google_meet_url: string | null;
  location: string | null;
  meeting_url: string | null;
  creator_name: string | null;
};

// Customer-supplied text goes into the creator's calendar, which may render HTML: drop angle brackets.
const plain = (value: unknown, max: number) => String(value ?? "").replace(/[<>]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);

export function wantsMeetLink(context: Pick<CalendarJobContext, "location" | "meeting_url">): boolean {
  return !context.meeting_url && isGoogleMeetLocation(context.location);
}

export function buildCalendarEvent(context: CalendarJobContext, appointmentId: string) {
  const name = plain(context.customer_name, 100) || "Customer";
  const note = plain(context.customer_note, 500);
  const meetingUrl = /^https:\/\/[^\s<>"]+$/.test(context.meeting_url ?? "") ? context.meeting_url! : "";
  const description = [
    "Booked on Fanatic.",
    note ? `Note from ${name}: ${note}` : "",
    meetingUrl ? `Join: ${meetingUrl}` : "",
  ].filter(Boolean).join("\n\n");
  return {
    id: googleEventId(appointmentId),
    summary: `${plain(context.title, 150) || "Appointment"} with ${name}`,
    description,
    location: meetingUrl || plain(context.location, 200) || undefined,
    start: { dateTime: new Date(context.starts_at).toISOString(), timeZone: context.timezone || "UTC" },
    end: { dateTime: new Date(context.ends_at).toISOString(), timeZone: context.timezone || "UTC" },
    attendees: [{ email: String(context.customer_email).trim().toLowerCase(), displayName: name }],
    guestsCanInviteOthers: false,
    guestsCanSeeOtherGuests: false,
    reminders: { useDefault: true },
    extendedProperties: { private: { fanaticAppointmentId: appointmentId } },
    ...(wantsMeetLink(context)
      ? { conferenceData: { createRequest: { requestId: appointmentId, conferenceSolutionKey: { type: "hangoutsMeet" } } } }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export class GoogleApiError extends Error {
  status: number;
  reason: string;
  constructor(status: number, reason: string) {
    super(`Google API ${status} ${reason}`);
    this.status = status;
    this.reason = reason;
  }
}

export class GoogleReconnectError extends Error {
  constructor() {
    super("Google Calendar needs to be reconnected.");
  }
}

async function googleFetch(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  // deno-lint-ignore no-explicit-any
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!response.ok) {
    const reason = typeof data.error === "string"
      ? data.error
      : data.error?.errors?.[0]?.reason ?? data.error?.status ?? "error";
    throw new GoogleApiError(response.status, String(reason).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60));
  }
  return data;
}

function tokenRequest(params: Record<string, string>) {
  return googleFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
}

export function exchangeGoogleCode(config: GoogleConfig, code: string, codeVerifier: string) {
  return tokenRequest({
    code,
    code_verifier: codeVerifier,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: "authorization_code",
  });
}

export function refreshGoogleAccessToken(config: GoogleConfig, refreshToken: string) {
  return tokenRequest({
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
  });
}

// Revoking the refresh token also revokes its access tokens. Best effort: a token that is already
// revoked or expired is fine.
export async function revokeGoogleToken(token: string): Promise<boolean> {
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    return response.ok || response.status === 400;
  } catch {
    return false;
  }
}

const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

export function calendarRequest(accessToken: string, method: string, path: string, body?: unknown) {
  return googleFetch(`${CALENDAR_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function fetchPrimaryBusy(accessToken: string, from: Date, to: Date) {
  const data = await calendarRequest(accessToken, "POST", "/freeBusy", {
    timeMin: from.toISOString(),
    timeMax: to.toISOString(),
    items: [{ id: "primary" }],
  });
  const primary = data?.calendars?.primary;
  if (Array.isArray(primary?.errors) && primary.errors.length) {
    throw new GoogleApiError(400, String(primary.errors[0]?.reason ?? "freebusy_error").slice(0, 60));
  }
  return primary?.busy ?? [];
}

// ---------------------------------------------------------------------------
// Database-backed helpers (admin = service-role supabase client)
// ---------------------------------------------------------------------------

export async function markIntegration(admin: Admin, creatorId: string, provider: string, patch: Record<string, unknown>) {
  await admin.from("creator_integrations").update(patch).eq("creator_id", creatorId).eq("provider", provider);
}

// A cached access token while it has 2+ minutes left; otherwise refresh (and re-encrypt both tokens
// with the current key, which completes a key rotation). invalid_grant -> needs_reconnect.
export async function getGoogleAccessToken(admin: Admin, config: GoogleConfig, creatorId: string): Promise<string> {
  const { data: row, error } = await admin
    .from("creator_integration_tokens")
    .select("access_token_enc, refresh_token_enc, access_expires_at")
    .eq("creator_id", creatorId)
    .eq("provider", "google")
    .maybeSingle();
  if (error) throw new Error("Could not load calendar tokens.");
  if (!row?.refresh_token_enc) throw new GoogleReconnectError();

  if (row.access_token_enc && row.access_expires_at && Date.parse(row.access_expires_at) > Date.now() + 120_000) {
    try {
      return await decryptSecret(row.access_token_enc, config.keys, tokenContext("google", creatorId, "access"));
    } catch {
      // fall through to a refresh
    }
  }

  let refreshToken: string;
  try {
    refreshToken = await decryptSecret(row.refresh_token_enc, config.keys, tokenContext("google", creatorId, "refresh"));
  } catch {
    await markIntegration(admin, creatorId, "google", { status: "needs_reconnect", last_error: "token_unreadable" });
    throw new GoogleReconnectError();
  }

  let token;
  try {
    token = await refreshGoogleAccessToken(config, refreshToken);
  } catch (error) {
    if (error instanceof GoogleApiError && (error.reason === "invalid_grant" || error.status === 401)) {
      await markIntegration(admin, creatorId, "google", { status: "needs_reconnect", last_error: "access_revoked" });
      throw new GoogleReconnectError();
    }
    throw error;
  }
  if (typeof token?.access_token !== "string") throw new GoogleApiError(502, "no_access_token");

  const [key] = config.keys;
  const expiresIn = Number(token.expires_in) > 0 ? Number(token.expires_in) : 3600;
  const { error: saveError } = await admin.from("creator_integration_tokens").update({
    access_token_enc: await encryptSecret(token.access_token, key, tokenContext("google", creatorId, "access")),
    refresh_token_enc: await encryptSecret(
      typeof token.refresh_token === "string" ? token.refresh_token : refreshToken,
      key,
      tokenContext("google", creatorId, "refresh"),
    ),
    access_expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
    refreshed_at: new Date().toISOString(),
  }).eq("creator_id", creatorId).eq("provider", "google");
  if (saveError) console.error("google token save failed", saveError.code ?? "");
  return token.access_token;
}

// Pulls the next `days` of free/busy for the primary calendar into creator_busy_blocks.
export async function syncGoogleBusy(admin: Admin, config: GoogleConfig, creatorId: string, days: number): Promise<number> {
  const from = new Date();
  const to = new Date(from.getTime() + Math.min(Math.max(days, 1), 60) * 86_400_000);
  try {
    const accessToken = await getGoogleAccessToken(admin, config, creatorId);
    const blocks = normalizeBusyBlocks(await fetchPrimaryBusy(accessToken, from, to), from, to);
    const { data, error } = await admin.rpc("replace_creator_busy_blocks", {
      p_creator_id: creatorId,
      p_from: from.toISOString(),
      p_to: to.toISOString(),
      p_blocks: blocks,
    });
    if (error) throw new Error(`busy save failed ${error.code ?? ""}`);
    return Number(data ?? 0);
  } catch (error) {
    if (!(error instanceof GoogleReconnectError)) {
      await markIntegration(admin, creatorId, "google", {
        last_error: error instanceof GoogleApiError ? `sync_failed_${error.status}` : "sync_failed",
      });
    }
    throw error;
  }
}
