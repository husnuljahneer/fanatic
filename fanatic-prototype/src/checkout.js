// Razorpay Standard Checkout for native paid offers (bookings, downloads, webinars, questions).
// The server creates the order (price, discount and add-on come from the published block and the
// creator's codes, never the browser), and verifies the payment signature before anything is
// delivered. A code that covers the whole price is confirmed by the server with no payment step.

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let loader;

export class CheckoutCancelled extends Error {
  constructor(message = 'Payment was cancelled.') {
    super(message);
    this.name = 'CheckoutCancelled';
  }
}

export function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loader ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Checkout could not start.')));
    script.onerror = () => {
      loader = undefined;
      reject(new Error('Checkout could not load. Check your connection and try again.'));
    };
    document.head.append(script);
  });
  return loader;
}

export async function payForOffer(client, request, { themeColor } = {}) {
  const { data: order, error: orderError } = await client.functions.invoke('create-checkout', { body: request });
  if (orderError) throw new Error(orderError.message);
  if (order?.free && order.result) return { ...order.result, paymentId: null, amount: 0, free: true };
  if (!order?.razorpayOrderId || !order?.keyId) throw new Error('Checkout could not start. Please try again.');

  const Razorpay = await loadRazorpay();
  const payment = await new Promise((resolve, reject) => {
    let lastFailure = '';
    const checkout = new Razorpay({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency || 'INR',
      order_id: order.razorpayOrderId,
      name: order.creatorName || 'Fanatic',
      description: order.title,
      prefill: { name: request.name, email: request.email, contact: request.phone || undefined },
      notes: { fanatic_order: order.orderId },
      theme: themeColor ? { color: themeColor } : undefined,
      retry: { enabled: true },
      modal: {
        // Checkout keeps the modal open after a failed attempt so the buyer can retry.
        ondismiss: () => reject(new CheckoutCancelled(lastFailure ? `Payment failed: ${lastFailure}` : 'Payment was cancelled.')),
      },
      handler: resolve,
    });
    checkout.on('payment.failed', (response) => {
      lastFailure = response?.error?.description || 'the payment was declined';
    });
    checkout.open();
  });

  const { data: result, error: verifyError } = await client.functions.invoke('verify-payment', {
    body: {
      orderId: order.orderId,
      razorpayPaymentId: payment.razorpay_payment_id,
      razorpayOrderId: payment.razorpay_order_id,
      razorpaySignature: payment.razorpay_signature,
    },
  });
  if (verifyError) {
    throw new Error(`${verifyError.message} If you were charged, keep your payment ID ${payment.razorpay_payment_id}; the creator can confirm or refund it.`);
  }
  return { ...result, paymentId: payment.razorpay_payment_id, amount: order.amount };
}

// What a code does to an offer. Unknown, expired and used-up codes get one generic answer.
export async function previewDiscountCode(client, { handle, blockId, code }) {
  const { data, error } = await client.rpc('preview_discount_code', { p_storefront_handle: handle, p_block_id: blockId, p_code: code });
  if (error) throw new Error(error.code === 'PGRST202' || error.status === 404 ? 'Discount codes aren’t available right now.' : error.message || 'The code could not be checked. Try again.');
  const row = Array.isArray(data) ? data[0] : data;
  return {
    valid: Boolean(row?.valid),
    message: row?.message || '',
    code: row?.code || '',
    listPrice: Number(row?.list_price_paise) || 0,
    discount: Number(row?.discount_paise) || 0,
    total: Number(row?.total_paise) || 0,
  };
}

// Add-on, GST state question and "Have a code?" for one offer. Null when unavailable (for example
// before the commerce migration is applied): checkout then works as before.
export async function getCheckoutOptions(client, { handle, blockId }) {
  const { data, error } = await client.rpc('get_checkout_options', { p_storefront_handle: handle, p_block_id: blockId });
  if (error) return null;
  return (Array.isArray(data) ? data[0] : data) ?? null;
}

// A file bought in a checkout (an add-on, or the main download) from the buyer's manage token.
export async function purchasedFileUrl(client, { token, orderId }) {
  const { data, error } = await client.functions.invoke('order-access', { body: orderId ? { token, orderId } : { token } });
  if (error || !data?.signedUrl) throw new Error(error?.message || 'The file could not be prepared. Please try again.');
  return data.signedUrl;
}
