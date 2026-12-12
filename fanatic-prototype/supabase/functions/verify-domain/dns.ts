// DNS-over-HTTPS helpers for custom-domain verification. Dependency-free (unit tested from node).

export const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const TXT = 16;
const CNAME = 5;

export type DohAnswer = { name?: string; type?: number; TTL?: number; data?: string };
export type DohResponse = { Status?: number; Answer?: DohAnswer[] };

export const isHostname = (value: string) => HOSTNAME.test(value);

export function txtRecordName(domain: string) {
  return `_fanatic.${domain}`;
}

// CUSTOM_DOMAIN_TARGET -> bare lower-case hostname, or "" when unset or invalid.
export function normalizeTarget(value: string) {
  const host = String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  return isHostname(host) ? host : "";
}

export function dohUrl(name: string, type: "TXT" | "CNAME") {
  return `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${type}`;
}

// A TXT answer's data is one or more quoted strings ("abc" "def"); long values are split into
// 255-byte chunks that must be joined back together.
export function parseTxtData(data: string) {
  const raw = String(data ?? "");
  const parts = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1].replace(/\\(.)/g, "$1"));
  return parts.length > 0 ? parts.join("") : raw.trim();
}

export function txtValues(response: DohResponse | null) {
  if (!response || response.Status !== 0 || !Array.isArray(response.Answer)) return [];
  return response.Answer.filter((answer) => answer?.type === TXT && typeof answer.data === "string").map((answer) => parseTxtData(answer.data as string));
}

export function txtMatches(response: DohResponse | null, token: string) {
  return Boolean(token) && txtValues(response).some((value) => value.trim() === token);
}

export function cnameTargets(response: DohResponse | null) {
  if (!response || response.Status !== 0 || !Array.isArray(response.Answer)) return [];
  return response.Answer.filter((answer) => answer?.type === CNAME && typeof answer.data === "string")
    .map((answer) => String(answer.data).trim().toLowerCase().replace(/\.$/, ""));
}

// Explains a failed TXT check in words a creator can act on.
export function describeTxtMiss(response: DohResponse | null, name: string) {
  if (!response) return "Couldn't reach DNS. Try again in a minute.";
  if (response.Status === 3) return `No DNS record named ${name} yet. Add the TXT record, then check again.`;
  if (response.Status !== 0) return "Your DNS provider didn't answer. Try again in a few minutes.";
  return txtValues(response).length > 0
    ? `${name} has a TXT record, but not the one shown here. Copy the value exactly.`
    : `No TXT record on ${name} yet. DNS changes can take up to an hour.`;
}
