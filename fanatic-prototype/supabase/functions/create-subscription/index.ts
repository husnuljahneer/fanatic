// Public. Starts a membership (Razorpay Subscriptions).
//   default:          validates the published block on the server (price from the DB, never the browser),
//                     creates or reuses the Razorpay Plan, creates the Subscription, returns what Checkout needs.
//   action "confirm": after Checkout, verifies the signature, syncs the status from Razorpay and returns the
//                     member page token. The webhook remains the source of truth for later changes.
// Inert until RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET is set (answers 503 "Memberships aren't set up yet.").
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adminClient, HANDLE, HttpError, isEmail, respond, rpcError, serve, str, UUID } from "../_shared/http.ts";
import { hmacSha256Hex, platformFeeBps, razorpay, RazorpayError, timingSafeEqual } from "../_shared/razorpay.ts";
import {
  eventParams,
  knownStatus,
  PAYMENT_ID,
  planRequest,
  siteOrigin,
  SUBSCRIPTION_ID,
  subscriptionRequest,
  type BillingInterval,
} from "../_shared/subscriptions.ts";

const NOT_SET_UP = "Memberships aren't set up yet.";

function membershipKeys() {
  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  // Without the subscription webhook, statuses and creator transfers never sync: stay off.
  if (!keyId || !keySecret || !Deno.env.get("RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET")) throw new HttpError(503, NOT_SET_UP);
  return { keyId, keySecret };
}

type Prepared = {
  membership_id: string;
  creator_id: string;
  creator_handle: string;
  creator_name: string | null;
  block_id: string;
  title: string;
  billing_interval: BillingInterval;
  amount_paise: number;
  razorpay_plan_id: string | null;
};

serve(async (_request, body) => {
  const { keyId, keySecret } = membershipKeys();
  const admin = adminClient();
  if (body.action === "confirm") return confirm(admin, body, keySecret);

  const handle = str(body.handle, 30).toLowerCase();
  const blockId = str(body.blockId, 80);
  const interval = body.interval === undefined || body.interval === "monthly" ? "monthly" : body.interval === "yearly" ? "yearly" : "";
  const name = str(body.name, 100);
  const email = str(body.email, 254).toLowerCase();
  const phone = str(body.phone, 20);
  if (!HANDLE.test(handle) || !blockId || !interval) throw new HttpError(400, "This membership request is invalid.");
  if (!name || !isEmail(email)) throw new HttpError(400, "Enter your name and a valid email address.");
  const feeBps = platformFeeBps();

  const { data, error } = await admin.rpc("prepare_membership", {
    p_storefront_handle: handle,
    p_block_id: blockId,
    p_interval: interval,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: phone || null,
    p_marketing_consent: body.marketingConsent === true,
    p_source: str(body.source, 120),
    p_fee_bps: feeBps,
  });
  const failure = rpcError(error, "Checkout could not start. Please try again.");
  if (failure) throw failure;
  const member = (Array.isArray(data) ? data[0] : data) as Prepared | null;
  if (!member?.membership_id) throw new HttpError(500, "Checkout could not start. Please try again.");

  let subscriptionId = "";
  try {
    let planId = member.razorpay_plan_id;
    if (!planId) {
      const plan = await razorpay<{ id: string }>("POST", "/v1/plans", planRequest({
        interval: member.billing_interval,
        amountPaise: member.amount_paise,
        title: member.title,
        creatorHandle: member.creator_handle,
        blockId: member.block_id,
      }));
      const { data: stored, error: planError } = await admin.rpc("save_membership_plan", {
        p_creator_id: member.creator_id,
        p_block_id: member.block_id,
        p_interval: member.billing_interval,
        p_amount_paise: member.amount_paise,
        p_razorpay_plan_id: plan.id,
      });
      if (planError || typeof stored !== "string") throw planError ?? new Error("plan not stored");
      planId = stored;
    }

    const subscription = await razorpay<{ id: string }>("POST", "/v1/subscriptions", subscriptionRequest({
      planId,
      interval: member.billing_interval,
      membershipId: member.membership_id,
      creatorHandle: member.creator_handle,
      blockId: member.block_id,
    }));
    if (!SUBSCRIPTION_ID.test(subscription?.id ?? "")) throw new Error("unexpected subscription id");
    const { error: attachError } = await admin.rpc("attach_membership_subscription", {
      p_membership_id: member.membership_id,
      p_razorpay_plan_id: planId,
      p_subscription_id: subscription.id,
    });
    if (attachError) {
      // Nobody can pay for it without the row; cancel it so it doesn't linger (best effort).
      await razorpay("POST", `/v1/subscriptions/${subscription.id}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => undefined);
      throw attachError;
    }
    subscriptionId = subscription.id;
  } catch (startError) {
    await admin.rpc("abandon_membership", { p_membership_id: member.membership_id });
    // 401/403/404 from Razorpay: wrong keys or Subscriptions not enabled on the account.
    if (startError instanceof RazorpayError && [401, 403, 404].includes(startError.status)) throw new HttpError(503, NOT_SET_UP);
    if (!(startError instanceof RazorpayError)) console.error("create-subscription failed", (startError as Error)?.message?.slice(0, 160));
    throw new HttpError(502, "Checkout could not start. Please try again in a moment.");
  }

  return respond(200, {
    membershipId: member.membership_id,
    subscriptionId,
    keyId,
    amount: member.amount_paise,
    currency: "INR",
    interval: member.billing_interval,
    title: member.title,
    creatorName: member.creator_name || member.creator_handle,
  });
});

async function confirm(admin: SupabaseClient, body: Record<string, unknown>, keySecret: string) {
  const membershipId = str(body.membershipId, 40);
  const subscriptionId = str(body.razorpaySubscriptionId, 60);
  const paymentId = str(body.razorpayPaymentId, 60);
  const signature = str(body.razorpaySignature, 128);
  if (!UUID.test(membershipId) || !SUBSCRIPTION_ID.test(subscriptionId) || !PAYMENT_ID.test(paymentId) || !/^[0-9a-f]{64}$/.test(signature)) {
    throw new HttpError(400, "The payment confirmation is invalid.");
  }

  const { data: member, error } = await admin.from("memberships")
    .select("id, razorpay_subscription_id, manage_token, erased_at")
    .eq("id", membershipId)
    .maybeSingle();
  if (error) throw new HttpError(500, "Could not confirm your membership yet. It will be confirmed automatically shortly.");
  if (!member || member.razorpay_subscription_id !== subscriptionId || member.erased_at) {
    throw new HttpError(400, "The payment confirmation does not match this membership.");
  }
  // Subscription checkout signature: HMAC_SHA256(payment_id + "|" + subscription_id, key_secret).
  if (!timingSafeEqual(await hmacSha256Hex(keySecret, `${paymentId}|${subscriptionId}`), signature)) {
    throw new HttpError(400, "The payment confirmation could not be verified.");
  }

  // Sync now so the member page works before the webhook arrives; the webhook stays the source of truth.
  try {
    const subscription = await razorpay<Record<string, unknown>>("GET", `/v1/subscriptions/${subscriptionId}`);
    const { error: syncError } = await admin.rpc(
      "apply_membership_event",
      eventParams(subscription, knownStatus(subscription.status), null, siteOrigin(Deno.env.get("APP_URL"))),
    );
    if (syncError) console.error("membership sync failed", syncError.code);
  } catch (syncError) {
    console.error("membership sync failed", (syncError as Error)?.message?.slice(0, 120));
  }

  return respond(200, { membershipId, manageToken: member.manage_token });
}
