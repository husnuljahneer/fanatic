// Pure helpers for Razorpay Subscriptions (memberships). No imports, so `node --test` can load this file
// (tests/memberships.test.mjs). Network and Deno-specific code lives in the functions themselves.

export const MEMBERSHIP_STATUSES = ["created", "authenticated", "active", "pending", "halted", "cancelled", "completed"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];
export type BillingInterval = "monthly" | "yearly";

// Statuses where Razorpay may still charge the member.
export const LIVE_STATUSES: readonly string[] = ["authenticated", "active", "pending", "halted"];

// Mirrors public.membership_transition_allowed() in 20261213040000_memberships.sql.
export function canTransition(from: string, to: string): boolean {
  if (!from || !to || from === to) return false;
  if (!["authenticated", "active", "pending", "halted", "cancelled", "completed"].includes(to)) return false;
  switch (from) {
    case "created":
      return true;
    case "authenticated":
      return ["active", "pending", "halted", "cancelled", "completed"].includes(to);
    case "active":
      return ["pending", "halted", "cancelled", "completed"].includes(to);
    case "pending":
      return ["active", "halted", "cancelled", "completed"].includes(to);
    case "halted":
      return ["active", "cancelled", "completed"].includes(to);
    default:
      return false;
  }
}

// Mirrors public.membership_has_access(): active, plus pending while Razorpay retries a renewal.
export const hasAccess = (status: string) => status === "active" || status === "pending";

const EVENT_STATUS: Record<string, MembershipStatus> = {
  "subscription.authenticated": "authenticated",
  "subscription.activated": "active",
  "subscription.charged": "active",
  "subscription.pending": "pending",
  "subscription.halted": "halted",
  "subscription.cancelled": "cancelled",
  "subscription.completed": "completed",
};

export const HANDLED_EVENTS = Object.keys(EVENT_STATUS);

// A Razorpay subscription status Fanatic applies. "created" is never applied (it is the starting state);
// statuses Fanatic doesn't track (paused, expired, ...) return null so only the billing period is synced.
export function knownStatus(value: unknown): MembershipStatus | null {
  return typeof value === "string" && value !== "created" && (MEMBERSHIP_STATUSES as readonly string[]).includes(value)
    ? (value as MembershipStatus)
    : null;
}

// The subscription entity's own status wins (it is the state at delivery time); the event name is the fallback.
export function statusFromEvent(eventType: string, entityStatus: unknown): MembershipStatus | null {
  if (!HANDLED_EVENTS.includes(eventType)) return null;
  if (typeof entityStatus === "string" && entityStatus) return knownStatus(entityStatus);
  return EVENT_STATUS[eventType];
}

// Arguments for public.apply_membership_event from a subscription entity. eventAt null = a direct API read.
export function eventParams(subscription: Record<string, unknown>, status: MembershipStatus | null, eventAt: string | null, siteUrl: string | null) {
  const paidCount = subscription.paid_count;
  const customerId = subscription.customer_id;
  return {
    p_subscription_id: String(subscription.id ?? ""),
    p_status: status,
    p_event_at: eventAt,
    p_current_start: epochToIso(subscription.current_start),
    p_current_end: epochToIso(subscription.current_end),
    p_charge_at: epochToIso(subscription.charge_at),
    p_paid_count: typeof paidCount === "number" && Number.isInteger(paidCount) && paidCount >= 0 ? paidCount : null,
    p_customer_id: typeof customerId === "string" && /^cust_[A-Za-z0-9]{6,40}$/.test(customerId) ? customerId : null,
    p_site_url: siteUrl,
  };
}

// Razorpay Plan period and the number of billing cycles: 10 years either way.
export function planForInterval(interval: string) {
  if (interval === "monthly") return { period: "monthly" as const, interval: 1, totalCount: 120 };
  if (interval === "yearly") return { period: "yearly" as const, interval: 1, totalCount: 10 };
  return null;
}

export const PRICE_PATTERN = /^\d{1,7}(?:\.\d{1,2})?$/;

export function priceToPaise(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!PRICE_PATTERN.test(text)) return null;
  const [rupees, paise = ""] = text.split(".");
  const amount = Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
  return amount >= 100 && amount <= 50_000_000 ? amount : null;
}

// Same rounding as the database (floor of the fee): the creator never gets less than amount - fee.
export function splitShare(amountPaise: number, feeBps: number) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw new RangeError("amount must be a positive integer (paise)");
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 5000) throw new RangeError("fee must be 0-5000 bps");
  const fee = Math.floor((amountPaise * feeBps) / 10000);
  return { fee, creator: amountPaise - fee };
}

// Active members cancel at the end of the period they paid for. Anything not currently paid up stops now.
export function cancelMode(status: string): "cycle_end" | "immediate" | "none" {
  if (status === "active") return "cycle_end";
  if (["created", "authenticated", "pending", "halted"].includes(status)) return "immediate";
  return "none";
}

export function epochToIso(value: unknown): string | null {
  const seconds = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

// Retry (non-2xx to Razorpay) only for outages: network errors and 5xx. 4xx are recorded, not retried.
export function isTransient(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  return typeof status !== "number" || status >= 500 || status === 429;
}

const clip = (value: unknown, max: number) => String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

export function planRequest(input: { interval: BillingInterval; amountPaise: number; title: string; creatorHandle: string; blockId: string }) {
  const plan = planForInterval(input.interval);
  if (!plan) throw new RangeError("unknown interval");
  return {
    period: plan.period,
    interval: plan.interval,
    item: {
      name: clip(input.title, 100) || "Membership",
      amount: input.amountPaise,
      currency: "INR",
      description: clip(`${input.interval === "yearly" ? "Yearly" : "Monthly"} membership · @${input.creatorHandle}`, 200),
    },
    notes: { fanatic_creator: clip(input.creatorHandle, 60), fanatic_block: clip(input.blockId, 80) },
  };
}

export function subscriptionRequest(input: { planId: string; interval: BillingInterval; membershipId: string; creatorHandle: string; blockId: string }) {
  const plan = planForInterval(input.interval);
  if (!plan) throw new RangeError("unknown interval");
  return {
    plan_id: input.planId,
    total_count: plan.totalCount,
    quantity: 1,
    customer_notify: 1,
    notes: {
      fanatic_membership: input.membershipId,
      fanatic_creator: clip(input.creatorHandle, 60),
      fanatic_block: clip(input.blockId, 80),
    },
  };
}

export function transferRequest(input: { account: string; amountPaise: number; membershipId: string; paymentId: string }) {
  return {
    transfers: [{
      account: input.account,
      amount: input.amountPaise,
      currency: "INR",
      notes: { fanatic_membership: input.membershipId, fanatic_payment: input.paymentId },
      on_hold: false,
    }],
  };
}

// An earlier attempt may have created the transfer and died before recording it: find it instead of paying twice.
export function findExistingTransfer(items: unknown, account: string, amountPaise: number): string | null {
  if (!Array.isArray(items)) return null;
  for (const item of items as Array<Record<string, unknown>>) {
    const id = typeof item?.id === "string" ? item.id : "";
    if (/^trf_[A-Za-z0-9]+$/.test(id) && item.recipient === account && item.amount === amountPaise && item.status !== "reversed" && item.status !== "failed") {
      return id;
    }
  }
  return null;
}

// Public origin for links in emails (APP_URL, shared with the email functions). https only, no path.
export function siteOrigin(value: unknown): string | null {
  const text = String(value ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?$/.test(text) ? text : null;
}

export const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{6,40}$/;
export const PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;
export const MANAGE_TOKEN = /^[0-9a-f]{64}$/;
