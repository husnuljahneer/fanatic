// Public. Creates a pending order from the published block (server-side price, discount and add-on)
// and a Razorpay order that transfers the creator's share to their Route linked account on capture.
// A code that covers the whole price is fulfilled here without Razorpay (no transfer, no fee).
import { adminClient, HANDLE, HttpError, isEmail, respond, rpcError, serve, str } from "../_shared/http.ts";
import { platformFeeBps, razorpay, razorpayKeys } from "../_shared/razorpay.ts";
import { buyerView, fulfilFreeOrder } from "../_shared/fulfil.ts";

const CODE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const INVALID_CODE = "This code isn't valid for this offer.";

type Prepared = {
  order_id: string;
  creator_id: string;
  creator_handle: string;
  block_type: string;
  title: string;
  total_paise: number;
  transfer_paise: number;
  linked_account_id: string;
  discount_paise: number;
  bump_order_id: string | null;
  bump_title: string | null;
  is_free: boolean;
};

serve(async (_request, body) => {
  const handle = str(body.handle, 30).toLowerCase();
  const blockId = str(body.blockId, 80);
  const name = str(body.name, 100);
  const email = str(body.email, 254).toLowerCase();
  const phone = str(body.phone, 20);
  const slotStart = str(body.slotStart, 40);
  const discountCode = str(body.discountCode, 40).toUpperCase();
  const buyerState = str(body.buyerState, 4);
  const rawQuestion = typeof body.question === "string" ? body.question.trim() : "";
  if (!HANDLE.test(handle) || !blockId) throw new HttpError(400, "This checkout request is invalid.");
  if (!name || !isEmail(email)) throw new HttpError(400, "Enter your name and a valid email address.");
  if (slotStart && !Number.isFinite(Date.parse(slotStart))) throw new HttpError(400, "Choose an available time.");
  if (discountCode && !CODE.test(discountCode)) throw new HttpError(400, INVALID_CODE);
  if (buyerState && !/^[0-9]{2}$/.test(buyerState)) throw new HttpError(400, "Choose a valid state.");
  if (rawQuestion.length > 2000) throw new HttpError(400, "Keep your question to 2,000 characters.");

  // Without a code the order can't be free, so fail fast when payments aren't configured.
  if (!discountCode) razorpayKeys();
  const feeBps = platformFeeBps();
  const admin = adminClient();

  // Every visitor-supplied code goes through the public preview first: it counts failed attempts
  // per creator, which is what stops codes being guessed through checkout.
  if (discountCode) {
    const { data: preview, error: previewError } = await admin.rpc("preview_discount_code", {
      p_storefront_handle: handle,
      p_block_id: blockId,
      p_code: discountCode,
    });
    const failure = rpcError(previewError, "Checkout could not start. Please try again.");
    if (failure) throw failure;
    const row = (Array.isArray(preview) ? preview[0] : preview) as { valid?: boolean; message?: string } | null;
    if (!row?.valid) throw new HttpError(400, row?.message || INVALID_CODE);
  }

  const { data, error } = await admin.rpc("prepare_checkout", {
    p_storefront_handle: handle,
    p_block_id: blockId,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: phone || null,
    p_customer_note: str(body.note, 500),
    p_marketing_consent: body.marketingConsent === true,
    p_slot_start: slotStart || null,
    p_source: str(body.source, 120),
    p_fee_bps: feeBps,
    p_discount_code: discountCode,
    p_include_bump: body.includeBump === true,
    p_buyer_state: buyerState || null,
    p_question: rawQuestion || null,
  });
  const failure = rpcError(error, "Checkout could not start. Please try again.");
  if (failure) throw failure;
  const order = (Array.isArray(data) ? data[0] : data) as Prepared;

  const { data: store } = await admin.from("creator_storefronts").select("published_display_name").eq("id", order.creator_id).maybeSingle();
  const creatorName = store?.published_display_name ?? order.creator_handle;

  if (order.is_free) {
    const result = await fulfilFreeOrder(admin, order.order_id);
    return respond(200, {
      free: true,
      orderId: order.order_id,
      amount: 0,
      currency: "INR",
      title: order.title,
      creatorName,
      result: await buyerView(admin, result),
    });
  }

  let keyId: string;
  try {
    keyId = razorpayKeys().keyId;
  } catch (configError) {
    await admin.rpc("abandon_checkout", { p_order_id: order.order_id });
    throw configError;
  }

  let razorpayOrder: { id: string };
  try {
    razorpayOrder = await razorpay<{ id: string }>("POST", "/v1/orders", {
      amount: order.total_paise,
      currency: "INR",
      receipt: order.order_id,
      notes: {
        fanatic_order: order.order_id,
        creator: order.creator_handle,
        offer: order.block_type,
        ...(order.bump_order_id ? { fanatic_addon: order.bump_order_id } : {}),
      },
      // One transfer for the whole checkout: the creator's share of the offer and the add-on.
      transfers: [{
        account: order.linked_account_id,
        amount: order.transfer_paise,
        currency: "INR",
        notes: { fanatic_order: order.order_id },
        on_hold: false,
      }],
    });
  } catch {
    await admin.rpc("abandon_checkout", { p_order_id: order.order_id });
    throw new HttpError(502, "Checkout could not start. Please try again in a moment.");
  }

  const { error: attachError } = await admin.from("orders").update({ razorpay_order_id: razorpayOrder.id }).eq("id", order.order_id);
  if (attachError) {
    await admin.rpc("abandon_checkout", { p_order_id: order.order_id });
    throw new HttpError(500, "Checkout could not start. Please try again.");
  }

  return respond(200, {
    orderId: order.order_id,
    razorpayOrderId: razorpayOrder.id,
    keyId,
    amount: order.total_paise,
    currency: "INR",
    title: order.bump_title ? `${order.title} + ${order.bump_title}` : order.title,
    creatorName,
    discount: order.discount_paise,
    holdExpiresInSeconds: order.block_type === "booking" ? 900 : null,
  });
});
