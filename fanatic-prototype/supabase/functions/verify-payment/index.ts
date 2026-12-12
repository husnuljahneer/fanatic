// Public. Called by the browser after Checkout succeeds. Trusts nothing from the browser except ids:
// checks the signature, re-reads the payment from Razorpay, captures if needed, then fulfils.
import { adminClient, HttpError, respond, serve, str, UUID } from "../_shared/http.ts";
import { capturePaymentIfNeeded, verifyCheckoutSignature } from "../_shared/razorpay.ts";
import { buyerView, fulfilPaidOrder } from "../_shared/fulfil.ts";

serve(async (_request, body) => {
  const orderId = str(body.orderId, 40);
  const razorpayOrderId = str(body.razorpayOrderId, 60);
  const paymentId = str(body.razorpayPaymentId, 60);
  const signature = str(body.razorpaySignature, 128);
  if (!UUID.test(orderId) || !/^order_[A-Za-z0-9]+$/.test(razorpayOrderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[0-9a-f]{64}$/.test(signature)) {
    throw new HttpError(400, "The payment confirmation is invalid.");
  }

  const admin = adminClient();
  const { data: order, error } = await admin.from("orders")
    .select("id, amount_paise, checkout_total_paise, razorpay_order_id")
    .eq("id", orderId)
    .is("parent_order_id", null)
    .maybeSingle();
  if (error) throw new HttpError(500, "Could not confirm your payment yet. It will be confirmed automatically shortly.");
  if (!order || order.razorpay_order_id !== razorpayOrderId) throw new HttpError(400, "The payment confirmation does not match this order.");
  if (!(await verifyCheckoutSignature(razorpayOrderId, paymentId, signature))) {
    throw new HttpError(400, "The payment confirmation could not be verified.");
  }

  // Orders from the previous create-checkout have no checkout total: the order amount is the charge.
  const total: number = order.checkout_total_paise ?? order.amount_paise;
  const payment = await capturePaymentIfNeeded(paymentId, total).catch(() => {
    throw new HttpError(502, "Your payment is still processing. It will be confirmed automatically; check your manage link or contact the creator.");
  });
  if (payment.order_id !== razorpayOrderId || payment.amount !== total || payment.currency !== "INR" || payment.status !== "captured") {
    throw new HttpError(400, "The payment does not match this order.");
  }

  const result = await fulfilPaidOrder(admin, orderId, paymentId, payment.amount);
  return respond(200, await buyerView(admin, result));
});
