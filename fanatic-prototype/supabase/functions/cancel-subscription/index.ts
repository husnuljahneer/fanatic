// Cancels a membership.
//   Member:  { token }        manage token from the member page (/ms/<token>).
//   Creator: { membershipId } with the creator's JWT; only their own members.
// Active memberships cancel at the end of the paid period (Razorpay cancel_at_cycle_end: 1); anything not
// paid up (authenticated, pending, halted) and erased members are cancelled immediately.
import { adminClient, HttpError, requireUser, respond, serve, str, UUID } from "../_shared/http.ts";
import { razorpay, RazorpayError } from "../_shared/razorpay.ts";
import { cancelMode, epochToIso, eventParams, knownStatus, LIVE_STATUSES, MANAGE_TOKEN, siteOrigin } from "../_shared/subscriptions.ts";

const COLUMNS = "id, status, razorpay_subscription_id, cancel_at_cycle_end, current_end, erased_at";

serve(async (request, body) => {
  if (!Deno.env.get("RAZORPAY_KEY_ID") || !Deno.env.get("RAZORPAY_KEY_SECRET") || !Deno.env.get("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET")) {
    throw new HttpError(503, "Memberships aren't set up yet.");
  }
  const admin = adminClient();

  let query;
  if (typeof body.token === "string") {
    const token = str(body.token, 64);
    if (!MANAGE_TOKEN.test(token)) throw new HttpError(400, "This link is not valid.");
    query = admin.from("memberships").select(COLUMNS).eq("manage_token", token).is("erased_at", null).neq("status", "created");
  } else {
    const { user } = await requireUser(request);
    const membershipId = str(body.membershipId, 40);
    if (!UUID.test(membershipId)) throw new HttpError(400, "This request is invalid.");
    query = admin.from("memberships").select(COLUMNS).eq("id", membershipId).eq("creator_id", user.id);
  }
  const { data: member, error } = await query.maybeSingle();
  if (error) throw new HttpError(500, "Could not load this membership. Please try again.");
  if (!member) throw new HttpError(404, "This membership could not be found.");

  const mode = member.erased_at ? (LIVE_STATUSES.includes(member.status) ? "immediate" : "none") : cancelMode(member.status);
  if (mode === "none") throw new HttpError(409, "This membership has already ended.");
  if (mode === "cycle_end" && member.cancel_at_cycle_end) {
    return respond(200, { status: member.status, cancelAtCycleEnd: true, endsAt: member.current_end });
  }
  if (!member.razorpay_subscription_id) {
    // Checkout never started at Razorpay: nothing to cancel there.
    await admin.rpc("abandon_membership", { p_membership_id: member.id });
    return respond(200, { status: "cancelled", cancelAtCycleEnd: false, endsAt: null });
  }

  const subscription = await cancelAtRazorpay(member.razorpay_subscription_id, mode === "cycle_end");

  const siteUrl = siteOrigin(Deno.env.get("APP_URL"));
  const status = knownStatus(subscription.status);
  const { data: applied, error: applyError } = await admin.rpc("apply_membership_event", eventParams(subscription, status, null, siteUrl));
  if (applyError) console.error("membership sync after cancel failed", applyError.code);
  const current = (Array.isArray(applied) ? applied[0] : applied)?.status ?? status ?? member.status;

  if (current !== "cancelled" && current !== "completed") {
    const { error: markError } = await admin.rpc("mark_membership_cancel_requested", { p_membership_id: member.id, p_site_url: siteUrl });
    if (markError) {
      console.error("mark cancel failed", markError.code);
      throw new HttpError(500, "Razorpay accepted the cancellation, but we couldn't record it yet. Refresh in a minute.");
    }
  }
  return respond(200, {
    status: current,
    cancelAtCycleEnd: current !== "cancelled" && current !== "completed",
    endsAt: current === "cancelled" || current === "completed" ? null : epochToIso(subscription.current_end) ?? member.current_end,
  });
});

async function cancelAtRazorpay(subscriptionId: string, atCycleEnd: boolean): Promise<Record<string, unknown>> {
  const path = `/v1/subscriptions/${subscriptionId}`;
  try {
    return await razorpay<Record<string, unknown>>("POST", `${path}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 });
  } catch (cancelError) {
    if (!(cancelError instanceof RazorpayError) || cancelError.status >= 500) {
      throw new HttpError(502, "Could not cancel right now. Please try again in a moment.");
    }
    // Razorpay refuses to cancel what already ended: sync its current state instead.
    const current = await razorpay<Record<string, unknown>>("GET", path).catch(() => null);
    if (!current) throw new HttpError(502, "Could not cancel right now. Please try again in a moment.");
    return current;
  }
}
