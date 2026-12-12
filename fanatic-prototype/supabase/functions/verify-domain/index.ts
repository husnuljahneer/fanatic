// Creator-only. Custom-domain verification over DNS-over-HTTPS.
// Actions:
//   "config": returns the CNAME target the creator should point their domain at.
//   "verify" (default): looks up TXT _fanatic.<domain> and marks the domain verified when it holds
//            the creator's token. Also reports (informational) whether the CNAME points at us.
// Secrets: CUSTOM_DOMAIN_TARGET (e.g. domains.fanatic.page). Missing -> 503, the UI shows "not set up".
// Writes go through service-role-only SQL functions; creators can't mark a domain verified themselves.
import { adminClient, HttpError, requireUser, respond, rpcError, serve } from "../_shared/http.ts";
import { cnameTargets, describeTxtMiss, dohUrl, type DohResponse, isHostname, normalizeTarget, txtMatches, txtRecordName } from "./dns.ts";

const DOH_TIMEOUT_MS = 5000;

async function doh(name: string, type: "TXT" | "CNAME"): Promise<DohResponse> {
  const response = await fetch(dohUrl(name, type), {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`DoH ${response.status}`);
  return await response.json() as DohResponse;
}

serve(async (request, body) => {
  const target = normalizeTarget(Deno.env.get("CUSTOM_DOMAIN_TARGET") ?? "");
  if (!target) return respond(503, { error: "Custom domains aren't set up yet." });
  const { user } = await requireUser(request);
  if (body.action === "config") return respond(200, { target });

  const admin = adminClient();
  // Throttled in SQL: one check per creator every 10 seconds.
  const { data: claimed, error: claimError } = await admin.rpc("claim_custom_domain_check", { p_creator_id: user.id });
  if (claimError) throw rpcError(claimError, "Couldn't check your domain. Try again.");
  const row = Array.isArray(claimed) ? claimed[0] : claimed;
  const domain = typeof row?.domain === "string" ? row.domain : "";
  if (!isHostname(domain) || typeof row?.verification_token !== "string") throw new HttpError(404, "Add a domain first.");

  const recordName = txtRecordName(domain);
  let txt: DohResponse | null = null;
  let cname: DohResponse | null = null;
  try {
    [txt, cname] = await Promise.all([doh(recordName, "TXT"), doh(domain, "CNAME").catch(() => null)]);
  } catch {
    await admin.rpc("record_custom_domain_check", { p_creator_id: user.id, p_domain: domain, p_verified: false, p_error: describeTxtMiss(null, recordName) });
    throw new HttpError(502, "Couldn't reach DNS. Try again in a minute.");
  }

  const verified = txtMatches(txt, row.verification_token);
  const message = verified ? null : describeTxtMiss(txt, recordName);
  const { data: saved, error: saveError } = await admin.rpc("record_custom_domain_check", {
    p_creator_id: user.id,
    p_domain: domain,
    p_verified: verified,
    p_error: message,
  });
  if (saveError) throw rpcError(saveError, "Couldn't save the result. Try again.");
  const result = Array.isArray(saved) ? saved[0] : saved;
  // null result: the creator changed the domain while we were checking.
  if (!result?.domain) throw new HttpError(409, "The domain changed while it was being checked. Check again.");

  return respond(200, {
    domain,
    verified: Boolean(result.verified_at),
    verifiedAt: result.verified_at ?? null,
    txtFound: verified,
    cnamePointsHere: cnameTargets(cname).includes(target),
    target,
    error: result.verified_at ? null : message,
  });
});
