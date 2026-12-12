import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { HttpError, signDownload } from "./http.ts";
import { refundPayment } from "./razorpay.ts";

// Row returned by fulfill_checkout / fulfill_free_checkout (20261213010000_commerce.sql).
// The first 14 fields are the same as fulfill_paid_order's.
export type FulfilResult = {
  order_id: string;
  block_type: "booking" | "download" | "webinar" | "question";
  fulfillment_status: "pending" | "fulfilled" | "failed";
  fulfillment_error: string | null;
  manage_token: string;
  appointment_id: string | null;
  registration_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  meeting_url: string | null;
  location: string | null;
  file_path: string | null;
  file_name: string | null;
  needs_refund: boolean;
  total_paise?: number;
  bump_order_id?: string | null;
  bump_title?: string | null;
  question_id?: string | null;
  reply_due_at?: string | null;
  thank_you_block_id?: string | null;
  thank_you_code?: string | null;
  invoice_number?: string | null;
};

const FAILURE_MESSAGES: Record<string, string> = {
  slot_unavailable: "That time was booked by someone else while you were paying.",
  webinar_full: "This webinar filled up while you were paying.",
  webinar_started: "This webinar started before your payment completed.",
  offer_unavailable: "This offer was removed while you were paying.",
  booking_missing: "Your booking hold could not be found.",
  creator_unavailable: "This creator is no longer on Fanatic.",
  duplicate_payment: "This order was already paid.",
  discount_unavailable: "This code was used up while you were checking out.",
};

const firstRow = (data: unknown) => (Array.isArray(data) ? data[0] : data) as FulfilResult;

// Idempotent. Safe to call from both verify-payment and the webhook. `amount` is the whole payment
// (main offer + add-on). When fulfilment fails after payment, the whole payment is refunded
// (including the creator transfer) and the refund is spread over the checkout's order rows.
export async function fulfilPaidOrder(admin: SupabaseClient, orderId: string, paymentId: string, amount: number) {
  const { data, error } = await admin.rpc("fulfill_checkout", {
    p_order_id: orderId,
    p_payment_id: paymentId,
    p_amount_paise: amount,
  });
  if (error) {
    console.error("fulfill_checkout failed", error.code);
    throw new HttpError(500, "Your payment was received but we could not confirm it yet. It will be confirmed automatically shortly.");
  }
  const result = firstRow(data);

  if (result.needs_refund) {
    let refunded = false;
    try {
      const refund = await refundPayment(paymentId, amount, orderId);
      refunded = true;
      // Duplicate payments are a separate payment; the order's own refund ledger stays untouched.
      if (result.fulfillment_error !== "duplicate_payment") {
        await admin.rpc("record_checkout_refund", { p_order_id: orderId, p_refund_id: refund.id, p_amount_paise: refund.amount });
      }
    } catch (refundError) {
      // Concurrent callers may both try; Razorpay rejects the second refund. The creator can refund manually.
      console.error("auto-refund failed", (refundError as Error).message?.slice(0, 120));
    }
    const reason = FAILURE_MESSAGES[result.fulfillment_error ?? ""] ?? "We could not complete your order.";
    throw new HttpError(409, `${reason} ${refunded ? "Your payment is being refunded in full (5-7 working days)." : "Your payment will be refunded; contact the creator if it doesn't arrive within 7 working days."}`);
  }
  return result;
}

// ₹0 checkouts (a code covers the whole price): nothing was charged, so a failure needs no refund.
export async function fulfilFreeOrder(admin: SupabaseClient, orderId: string) {
  const { data, error } = await admin.rpc("fulfill_free_checkout", { p_order_id: orderId });
  if (error) {
    console.error("fulfill_free_checkout failed", error.code);
    throw new HttpError(500, "We could not confirm your order. Please try again.");
  }
  const result = firstRow(data);
  if (result.fulfillment_status !== "fulfilled") {
    const reason = FAILURE_MESSAGES[result.fulfillment_error ?? ""] ?? "We could not complete your order.";
    throw new HttpError(409, `${reason} Nothing was charged.`);
  }
  return result;
}

export async function buyerView(admin: SupabaseClient, result: FulfilResult) {
  return {
    orderId: result.order_id,
    blockType: result.block_type,
    manageToken: result.manage_token,
    appointmentId: result.appointment_id,
    registrationId: result.registration_id,
    startsAt: result.starts_at,
    endsAt: result.ends_at,
    meetingUrl: result.meeting_url,
    location: result.location,
    signedUrl: result.block_type === "download" && result.file_path ? await signDownload(admin, result.file_path, result.file_name) : null,
    total: result.total_paise ?? null,
    // The add-on is downloaded on click through order-access (signed URLs live 60 seconds).
    bumpOrderId: result.bump_order_id ?? null,
    bumpTitle: result.bump_title ?? null,
    questionId: result.question_id ?? null,
    replyDueAt: result.reply_due_at ?? null,
    thankYouBlockId: result.thank_you_block_id ?? null,
    thankYouCode: result.thank_you_code ?? null,
    invoiceNumber: result.invoice_number ?? null,
  };
}
