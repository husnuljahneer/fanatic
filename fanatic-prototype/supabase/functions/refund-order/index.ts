// Creator-only. Refunds a paid order row (full remaining amount by default) and reverses the
// creator's transfer. An add-on row is refunded against its checkout's payment, for its own amount.
import { adminClient, HttpError, requireUser, respond, serve, UUID } from "../_shared/http.ts";
import { RazorpayError, refundPayment } from "../_shared/razorpay.ts";

serve(async (request, body) => {
  const { userClient } = await requireUser(request);
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (!UUID.test(orderId)) throw new HttpError(400, "Choose an order to refund.");

  // RLS: the creator can only read their own orders.
  const { data: order, error } = await userClient.from("orders")
    .select("id, status, amount_paise, refunded_paise, razorpay_payment_id, parent_order_id")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new HttpError(500, "Could not load this order.");
  if (!order) throw new HttpError(404, "Order not found.");

  let paymentId: string | null = order.razorpay_payment_id;
  if (order.parent_order_id) {
    const { data: parent, error: parentError } = await userClient.from("orders")
      .select("razorpay_payment_id")
      .eq("id", order.parent_order_id)
      .maybeSingle();
    if (parentError) throw new HttpError(500, "Could not load this order.");
    paymentId = parent?.razorpay_payment_id ?? null;
  }
  if (!["paid", "partially_refunded"].includes(order.status)) throw new HttpError(409, "Only paid orders can be refunded.");
  if (order.amount_paise === 0) throw new HttpError(409, "This order was free with a discount code, so there is nothing to refund.");
  if (!paymentId) throw new HttpError(409, "Only paid orders can be refunded.");

  const remaining = order.amount_paise - order.refunded_paise;
  const requested = body.amountPaise === undefined ? remaining : Number(body.amountPaise);
  if (!Number.isInteger(requested) || requested < 100 || requested > remaining) {
    throw new HttpError(400, `Enter a refund between ₹1 and ₹${(remaining / 100).toFixed(2)}.`);
  }

  let refund;
  try {
    // notes.fanatic_order = this row, so the webhook books the refund against the right offer.
    refund = await refundPayment(paymentId, requested, order.id);
  } catch (refundError) {
    if (refundError instanceof RazorpayError && refundError.status < 500) {
      throw new HttpError(409, `Razorpay declined the refund: ${refundError.message}`);
    }
    throw new HttpError(502, "Razorpay did not respond. Try again in a few minutes.");
  }

  const admin = adminClient();
  const { data: updated, error: recordError } = await admin.rpc("record_checkout_refund", {
    p_order_id: order.id,
    p_refund_id: refund.id,
    p_amount_paise: refund.amount,
  });
  if (recordError) {
    // Refund went through; the webhook will record it.
    console.error("record_checkout_refund failed", recordError.code);
    return respond(200, { refundId: refund.id, status: "pending_record" });
  }
  return respond(200, { refundId: refund.id, status: updated.status, refundedPaise: updated.refunded_paise });
});
