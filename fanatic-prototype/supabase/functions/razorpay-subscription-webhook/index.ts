// Razorpay Subscriptions webhook (deploy with --no-verify-jwt; authenticated by HMAC).
// Register it in the Razorpay dashboard as its own webhook, with only the subscription.* events below and
// RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET as its secret:
//   subscription.authenticated, .activated, .charged, .pending, .halted, .cancelled, .completed
// On every subscription.charged it records the charge and transfers the creator's share of that payment
// (Route: POST /v1/payments/{id}/transfers), at most once per payment.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adminClient, corsHeaders } from "../_shared/http.ts";
import { hmacSha256Hex, razorpay, RazorpayError, timingSafeEqual } from "../_shared/razorpay.ts";
import {
  epochToIso,
  eventParams,
  findExistingTransfer,
  HANDLED_EVENTS,
  isTransient,
  knownStatus,
  LIVE_STATUSES,
  PAYMENT_ID,
  siteOrigin,
  statusFromEvent,
  SUBSCRIPTION_ID,
  transferRequest,
} from "../_shared/subscriptions.ts";

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: corsHeaders });
const first = <T>(data: unknown) => (Array.isArray(data) ? data[0] : data) as T | null | undefined;

type ChargeRow = {
  payment_id: string;
  membership_id: string;
  amount_paise: number;
  creator_amount_paise: number;
  linked_account_id: string;
  transfer_status: string;
  needs_refund: boolean;
};

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const secret = Deno.env.get("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET");
  if (!secret) return json(503, { error: "Memberships aren't set up yet." });

  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature") ?? "";
  if (!/^[0-9a-f]{64}$/.test(signature) || !timingSafeEqual(await hmacSha256Hex(secret, rawBody), signature)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event: Record<string, any>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid body", { status: 400 });
  }
  const eventType = String(event.event ?? "");
  if (!HANDLED_EVENTS.includes(eventType)) return json(200, { ok: true, ignored: true });
  const subscription = (event.payload?.subscription?.entity ?? {}) as Record<string, any>;
  if (!SUBSCRIPTION_ID.test(String(subscription.id ?? ""))) return json(200, { ok: true, ignored: true });

  const admin = adminClient();
  // Namespaced so a delivery of the same event to the payments webhook can't mark it as seen here.
  const eventId = request.headers.get("x-razorpay-event-id") ?? "";
  const dedupeKey = eventId ? `sub:${eventId}`.slice(0, 100) : "";
  if (dedupeKey) {
    const { data: seen } = await admin.from("payment_webhook_events").select("event_id").eq("event_id", dedupeKey).maybeSingle();
    if (seen) return json(200, { ok: true, duplicate: true });
  }

  const siteUrl = siteOrigin(Deno.env.get("APP_URL"));
  try {
    const { data, error } = await admin.rpc(
      "apply_membership_event",
      eventParams(subscription, statusFromEvent(eventType, subscription.status), epochToIso(event.created_at), siteUrl),
    );
    if (error) throw error;
    const member = first<{ membership_id: string; status: string; erased: boolean }>(data);
    if (member) {
      const payment = event.payload?.payment?.entity as Record<string, any> | undefined;
      if (eventType === "subscription.charged" && payment && PAYMENT_ID.test(String(payment.id ?? ""))
          && payment.status === "captured" && payment.currency === "INR" && Number.isInteger(payment.amount)) {
        await handleCharge(admin, subscription, payment, member.membership_id);
      }
      // The member erased their data: stop billing them.
      if (member.erased && LIVE_STATUSES.includes(member.status)) await cancelNow(admin, subscription.id, siteUrl);
    }
  } catch (error) {
    console.error(`subscription webhook ${eventType} failed`, (error as Error)?.message?.slice(0, 160) ?? (error as { code?: string })?.code);
    // Non-2xx makes Razorpay retry; every step above is idempotent.
    return new Response("Processing failed", { status: 500 });
  }

  if (dedupeKey) {
    await admin.from("payment_webhook_events")
      .insert({ event_id: dedupeKey, event_type: eventType.slice(0, 80), entity_id: subscription.id })
      .then(() => undefined);
  }
  return json(200, { ok: true });
});

async function handleCharge(admin: SupabaseClient, subscription: Record<string, any>, payment: Record<string, any>, membershipId: string) {
  const { data, error } = await admin.rpc("record_membership_charge", {
    p_subscription_id: subscription.id,
    p_payment_id: payment.id,
    p_invoice_id: typeof payment.invoice_id === "string" ? payment.invoice_id : null,
    p_amount_paise: payment.amount,
    p_period_start: epochToIso(subscription.current_start),
    p_period_end: epochToIso(subscription.current_end),
  });
  if (error) throw error;
  const charge = first<ChargeRow>(data);
  if (!charge) return;

  if (charge.needs_refund) {
    // Erased member or deleted creator: nobody to deliver to, so give the money back (no transfer was made).
    const refund = await razorpay<{ id: string; amount: number }>("POST", `/v1/payments/${payment.id}/refund`, {
      amount: payment.amount,
      speed: "normal",
      notes: { fanatic_membership: membershipId, reason: "membership_closed" },
    });
    const { error: refundError } = await admin.rpc("record_membership_charge_refund", {
      p_payment_id: payment.id,
      p_refund_id: refund.id,
      p_amount_paise: refund.amount,
    });
    if (refundError) throw refundError;
    return;
  }

  await settleTransfer(admin, payment.id);

  // Retry earlier transfers of this membership that failed (for example while payouts were paused).
  const { data: older } = await admin.from("membership_charges")
    .select("razorpay_payment_id")
    .eq("membership_id", membershipId)
    .in("transfer_status", ["pending", "failed"])
    .neq("razorpay_payment_id", payment.id)
    .lt("transfer_attempts", 10)
    .order("charged_at", { ascending: true })
    .limit(3);
  for (const row of older ?? []) {
    await settleTransfer(admin, row.razorpay_payment_id).catch((retryError) => {
      console.error("membership transfer retry failed", (retryError as Error)?.message?.slice(0, 120));
    });
  }
}

// Transfers the creator's share of one payment. claim_membership_transfer makes sure only one caller
// works on a payment at a time and never after a transfer was recorded.
async function settleTransfer(admin: SupabaseClient, paymentId: string) {
  const { data, error } = await admin.rpc("claim_membership_transfer", { p_payment_id: paymentId });
  if (error) throw error;
  const claim = first<{ membership_id: string; linked_account_id: string; creator_amount_paise: number }>(data);
  if (!claim) return;

  let transferId: string | null = null;
  try {
    // A previous attempt may have created the transfer and failed before recording it.
    const existing = await razorpay<{ items?: unknown[] }>("GET", `/v1/payments/${paymentId}/transfers`);
    transferId = findExistingTransfer(existing.items, claim.linked_account_id, claim.creator_amount_paise);
    if (!transferId) {
      const created = await razorpay<{ items?: Array<{ id?: string }> }>("POST", `/v1/payments/${paymentId}/transfers`, transferRequest({
        account: claim.linked_account_id,
        amountPaise: claim.creator_amount_paise,
        membershipId: claim.membership_id,
        paymentId,
      }));
      transferId = typeof created.items?.[0]?.id === "string" ? created.items[0].id : null;
      if (!transferId || !/^trf_[A-Za-z0-9]{6,40}$/.test(transferId)) throw new Error("Razorpay returned no transfer id");
    }
    const { error: doneError } = await admin.rpc("complete_membership_transfer", { p_payment_id: paymentId, p_transfer_id: transferId, p_error: null });
    if (doneError) throw doneError;
  } catch (transferError) {
    const code = transferError instanceof RazorpayError ? transferError.code : transferId ? "record_failed" : "transfer_failed";
    await admin.rpc("complete_membership_transfer", { p_payment_id: paymentId, p_transfer_id: null, p_error: code });
    // Outages are retried by Razorpay redelivering the webhook; 4xx (e.g. account issues) are recorded for support.
    if (isTransient(transferError)) throw transferError;
  }
}

async function cancelNow(admin: SupabaseClient, subscriptionId: string, siteUrl: string | null) {
  let subscription: Record<string, unknown> | null = null;
  try {
    subscription = await razorpay<Record<string, unknown>>("POST", `/v1/subscriptions/${subscriptionId}/cancel`, { cancel_at_cycle_end: 0 });
  } catch (cancelError) {
    if (isTransient(cancelError)) throw cancelError;
    // Already cancelled or completed at Razorpay: read the current state instead.
    subscription = await razorpay<Record<string, unknown>>("GET", `/v1/subscriptions/${subscriptionId}`).catch(() => null);
  }
  if (!subscription) return;
  const { error } = await admin.rpc("apply_membership_event", eventParams(subscription, knownStatus(subscription.status), null, siteUrl));
  if (error) throw error;
}
