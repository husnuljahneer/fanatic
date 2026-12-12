// Razorpay webhook (deploy with --no-verify-jwt). Backstop for browsers that close before
// verify-payment runs, plus refunds, transfers and linked-account status changes.
// Subscribe to: payment.captured, order.paid, refund.processed, transfer.processed,
// and the Route account/product activation events.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adminClient, corsHeaders, UUID } from "../_shared/http.ts";
import { mapActivationStatus, razorpay, verifyWebhookSignature } from "../_shared/razorpay.ts";
import { fulfilPaidOrder } from "../_shared/fulfil.ts";

const ok = (body: Record<string, unknown> = { ok: true }) => new Response(JSON.stringify(body), { status: 200, headers: corsHeaders });

// Which order row a refund belongs to. refund-order and auto-refunds put the row id in the refund's
// notes (an add-on's own row for add-on refunds); it is trusted only if that row's checkout was paid
// with this payment. Otherwise (dashboard refunds) the checkout's parent row, found by payment id.
async function refundTarget(admin: SupabaseClient, refund: Record<string, any>) {
  const noted = refund?.notes?.fanatic_order;
  if (typeof noted === "string" && UUID.test(noted)) {
    const { data: row } = await admin.from("orders").select("id, parent_order_id, razorpay_payment_id").eq("id", noted).maybeSingle();
    if (row) {
      let paymentId = row.razorpay_payment_id;
      if (row.parent_order_id) {
        const { data: parent } = await admin.from("orders").select("razorpay_payment_id").eq("id", row.parent_order_id).maybeSingle();
        paymentId = parent?.razorpay_payment_id ?? null;
      }
      if (paymentId && paymentId === refund.payment_id) return row.id as string;
    }
  }
  const { data: order } = await admin.from("orders").select("id").eq("razorpay_payment_id", refund.payment_id).maybeSingle();
  return (order?.id as string | undefined) ?? null;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature") ?? "";
  if (!signature || !(await verifyWebhookSignature(rawBody, signature).catch(() => false))) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event: Record<string, any>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid body", { status: 400 });
  }
  const eventId = request.headers.get("x-razorpay-event-id") ?? "";
  const eventType = String(event.event ?? "");
  const admin = adminClient();

  if (eventId) {
    const { data: seen } = await admin.from("payment_webhook_events").select("event_id").eq("event_id", eventId).maybeSingle();
    if (seen) return ok({ ok: true, duplicate: true });
  }

  let entityId: string | null = null;
  try {
    if (eventType === "payment.captured" || eventType === "order.paid") {
      const payment = event.payload?.payment?.entity;
      entityId = payment?.id ?? null;
      if (payment?.order_id && payment?.id && payment.status === "captured") {
        const { data: order } = await admin.from("orders").select("id, amount_paise, checkout_total_paise").eq("razorpay_order_id", payment.order_id).maybeSingle();
        // The charge covers the offer and any add-on; orders from the previous checkout have no total.
        if (order && payment.amount === (order.checkout_total_paise ?? order.amount_paise) && payment.currency === "INR") {
          await fulfilPaidOrder(admin, order.id, payment.id, payment.amount).catch((error) => {
            // 409 = refunded because the slot/seat was gone; that is a handled outcome, not a retry case.
            if (error?.status !== 409) throw error;
          });
        }
      }
    } else if (eventType === "refund.processed") {
      const refund = event.payload?.refund?.entity;
      entityId = refund?.id ?? null;
      if (refund?.payment_id) {
        const orderId = await refundTarget(admin, refund);
        if (orderId) {
          // Idempotent per refund id across the checkout; a full-payment refund also covers the add-on.
          const { error } = await admin.rpc("record_checkout_refund", { p_order_id: orderId, p_refund_id: refund.id, p_amount_paise: refund.amount });
          if (error) throw error;
        }
      }
    } else if (eventType === "transfer.processed") {
      const transfer = event.payload?.transfer?.entity;
      entityId = transfer?.id ?? null;
      if (transfer?.source?.startsWith?.("order_")) {
        await admin.from("orders").update({ razorpay_transfer_id: transfer.id }).eq("razorpay_order_id", transfer.source);
      } else if (transfer?.source?.startsWith?.("pay_")) {
        await admin.from("orders").update({ razorpay_transfer_id: transfer.id }).eq("razorpay_payment_id", transfer.source);
      }
    } else if (eventType.startsWith("account.") || eventType.startsWith("product.route.")) {
      // Payload shapes vary across these events; re-read the authoritative status instead of trusting them.
      const accountId = event.payload?.account?.entity?.id ?? event.payload?.merchant_product?.entity?.account_id ?? event.account_id;
      entityId = typeof accountId === "string" ? accountId : null;
      if (entityId?.startsWith("acc_")) {
        const { data: account } = await admin.from("creator_payout_accounts").select("creator_id, razorpay_product_id").eq("razorpay_account_id", entityId).maybeSingle();
        if (account?.razorpay_product_id) {
          const product = await razorpay<Record<string, any>>("GET", `/v2/accounts/${entityId}/products/${account.razorpay_product_id}`);
          const status = mapActivationStatus(product.activation_status);
          await admin.from("creator_payout_accounts").update({
            status,
            requirements: Array.isArray(product.requirements) ? product.requirements : [],
            activated_at: status === "activated" ? new Date().toISOString() : null,
          }).eq("creator_id", account.creator_id);
        }
      }
    }
  } catch (error) {
    console.error(`webhook ${eventType} failed`, (error as Error)?.message?.slice(0, 160));
    // Non-2xx makes Razorpay retry; all handlers above are idempotent.
    return new Response("Processing failed", { status: 500 });
  }

  if (eventId) {
    await admin.from("payment_webhook_events").insert({ event_id: eventId, event_type: eventType.slice(0, 80), entity_id: entityId }).then(() => undefined);
  }
  return ok();
});
