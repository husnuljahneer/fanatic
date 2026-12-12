// Minimal Razorpay REST client (no SDK): Basic auth, JSON, typed errors.
// Secrets: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.
import { HttpError } from "./http.ts";

const API = "https://api.razorpay.com";

export function razorpayKeys() {
  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) throw new HttpError(503, "Payments are not configured yet.");
  return { keyId, keySecret };
}

export class RazorpayError extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string) {
    super(message);
  }
}

export async function razorpay<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const { keyId, keySecret } = razorpayKeys();
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = (data.error ?? {}) as Record<string, string>;
    // Log code and field only: Razorpay error descriptions can echo submitted values.
    console.error(`Razorpay ${method} ${path.replace(/\/(acc|pay|order|rfnd)_[A-Za-z0-9]+/g, "/$1_*")} -> ${response.status} ${error.code ?? ""} ${error.field ?? ""}`);
    throw new RazorpayError(response.status, error.code ?? "UNKNOWN", error.description ?? "Payment provider error.", error.field);
  }
  return data as T;
}

const encoder = new TextEncoder();

export async function hmacSha256Hex(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string) {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

// Checkout handler signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret).
export async function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
  const { keySecret } = razorpayKeys();
  return timingSafeEqual(await hmacSha256Hex(keySecret, `${orderId}|${paymentId}`), signature);
}

// Webhook signature: HMAC_SHA256(raw body, webhook secret).
export async function verifyWebhookSignature(rawBody: string, signature: string) {
  const secret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
  if (!secret) throw new HttpError(503, "Webhook secret is not configured.");
  return timingSafeEqual(await hmacSha256Hex(secret, rawBody), signature);
}

export function platformFeeBps() {
  const value = Number(Deno.env.get("PLATFORM_FEE_BPS") ?? "500");
  if (!Number.isInteger(value) || value < 0 || value > 5000) throw new HttpError(503, "Payments are not configured correctly.");
  return value;
}

// Route product activation_status -> our status.
export function mapActivationStatus(status: unknown) {
  switch (status) {
    case "activated":
      return "activated";
    case "needs_clarification":
      return "needs_clarification";
    case "under_review":
      return "under_review";
    case "suspended":
      return "suspended";
    case "rejected":
      return "rejected";
    default:
      return "created";
  }
}

export type Payment = { id: string; order_id: string; amount: number; currency: string; status: string };
export type Refund = { id: string; amount: number; payment_id: string; status: string };

export async function capturePaymentIfNeeded(paymentId: string, amount: number) {
  let payment = await razorpay<Payment>("GET", `/v1/payments/${paymentId}`);
  if (payment.status === "authorized") {
    payment = await razorpay<Payment>("POST", `/v1/payments/${paymentId}/capture`, { amount, currency: "INR" });
  }
  return payment;
}

// Full or partial refund; reverse_all pulls the creator's share back from their linked account.
export function refundPayment(paymentId: string, amount: number, orderId: string) {
  return razorpay<Refund>("POST", `/v1/payments/${paymentId}/refund`, {
    amount,
    speed: "normal",
    reverse_all: true,
    notes: { fanatic_order: orderId },
  });
}
