// Email templates: one outbox row + context in, one Resend request body out.
//
// Pure and dependency-free (no Deno APIs, no https imports): email-dispatch uses it, node tests import it,
// and the studio's broadcast preview (src/email-views.jsx) renders with it, so what creators preview is
// exactly what gets sent. Keep it that way.
//
// Every value that came from a creator or a visitor is escaped (escapeHtml) or validated (safeUrl) here.
// Rendering is deterministic for a given row and context, so a retried send with the same Idempotency-Key
// carries the same body.

import { buildIcs, toBase64Utf8 } from "./ics.ts";

export type OutboxRow = {
  id: string;
  creator_id: string | null;
  kind: string;
  to_email: string;
  to_name?: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  broadcast_id?: string | null;
};

export type CreatorContext = {
  display_name: string;
  handle: string | null;
  timezone: string | null;
  email: string | null;
  reply_to_enabled: boolean;
};

export type RenderContext = {
  appUrl: string;
  fromAddress: string;
  creator: CreatorContext | null;
  broadcast?: { subject: string; body: string } | null;
  // Marketing mail only: the visible page (footer link) and the RFC 8058 one-click endpoint (header).
  unsubscribe?: { pageUrl: string; oneClickUrl: string } | null;
};

export type ResendBody = {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: string }[];
  tags: { name: string; value: string }[];
};

export const CREATOR_KINDS = new Set(["new_booking_creator", "booking_cancelled_creator", "new_sale_creator", "new_lead_creator", "test"]);
export const MARKETING_KINDS = new Set(["broadcast"]);

// ---------------------------------------------------------------------------
// Safe values
// ---------------------------------------------------------------------------

export function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// http(s) only, no whitespace or control characters; anything else is dropped.
export function safeUrl(value: unknown) {
  const text = String(value ?? "").trim();
  if (!/^https?:\/\/[^\s<>"'\u0000-\u001f\u007f]+$/i.test(text) || text.length > 2000) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : "";
  } catch {
    return "";
  }
}

const str = (value: unknown, max = 500) => (typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max) : "");
const oneLine = (value: unknown, max = 200) => str(value, max).replace(/\s+/g, " ");

// Display names go inside a quoted From header: no quotes, backslashes, angle brackets or line breaks.
export function headerName(value: unknown, max = 64) {
  return oneLine(value, 200).replace(/["\\<>]/g, "").slice(0, max).trim();
}

function validEmail(value: unknown) {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return text.length <= 254 && /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]+$/.test(text) && !/[.@]invalid$/.test(text) ? text : "";
}

// ---------------------------------------------------------------------------
// India-friendly formatting
// ---------------------------------------------------------------------------

export function formatInr(paise: unknown) {
  const amount = Number(paise);
  if (!Number.isFinite(amount)) return "";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount / 100);
}

// Order add-ons as "Title (₹99)" lines; at most 5, escaped later like every other detail value.
function orderExtras(payload: Record<string, unknown>): string[] {
  const extras = Array.isArray(payload.extras) ? payload.extras : [];
  return extras.slice(0, 5).flatMap((extra) => {
    if (!extra || typeof extra !== "object") return [];
    const item = extra as Record<string, unknown>;
    const title = oneLine(item.title, 120);
    if (!title) return [];
    const price = formatInr(item.amount_paise);
    return [price ? `${title} (${price})` : title];
  });
}

function validZone(zone: unknown) {
  if (typeof zone !== "string" || !zone) return "";
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: zone }).format(0);
    return zone;
  } catch {
    return "";
  }
}

export function pickZone(...zones: unknown[]) {
  for (const zone of zones) {
    const valid = validZone(zone);
    if (valid) return valid;
  }
  return "Asia/Kolkata";
}

const parseTime = (value: unknown) => {
  const time = typeof value === "string" || typeof value === "number" ? Date.parse(String(value)) : NaN;
  return Number.isFinite(time) ? time : null;
};

// "Tuesday, 1 January 2030, 3:30 pm IST"
export function formatWhen(value: unknown, zone: string) {
  const time = parseTime(value);
  if (time === null) return "";
  const date = new Intl.DateTimeFormat("en-IN", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(time);
  const clock = new Intl.DateTimeFormat("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(time);
  return `${date}, ${clock}`;
}

// "Tue, 1 Jan, 3:30 pm IST" (subjects)
export function formatShortWhen(value: unknown, zone: string) {
  const time = parseTime(value);
  if (time === null) return "";
  const date = new Intl.DateTimeFormat("en-IN", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(time);
  const clock = new Intl.DateTimeFormat("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(time);
  return `${date}, ${clock}`;
}

function formatDuration(start: unknown, end: unknown) {
  const from = parseTime(start);
  const to = parseTime(end);
  if (from === null || to === null || to <= from) return "";
  const minutes = Math.round((to - from) / 60_000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} hour${hours === 1 ? "" : "s"}` : `${hours.toFixed(1).replace(/\.0$/, "")} hours`;
}

const firstName = (name: unknown) => oneLine(name, 100).split(" ")[0] || "there";
const withWhen = (text: string, when: string) => (when ? `${text}, ${when}` : text);

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

type Link = { label: string; url: string };
type Model = {
  subject: string;
  preheader?: string;
  eyebrow?: string;
  heading?: string;
  notice?: string;
  paragraphs?: string[];
  body?: string; // broadcast plain text: paragraphs + autolinks
  details?: [string, string][];
  cta?: Link | null;
  links?: (Link | null)[];
  footer: string[];
  footerLinks?: (Link | null)[];
  ics?: { filename: string; content: string } | null;
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = "#111411";
const MUTED = "#5c625b";
const ACCENT = "#2f7d18";

function linkify(escapedText: string) {
  // Runs on already-escaped text, so the URL can't break out of the attribute.
  return escapedText.replace(/https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<])+/g, (match) => {
    const trailing = match.match(/[).,;:!?]+$/)?.[0] ?? "";
    const url = trailing ? match.slice(0, -trailing.length) : match;
    const raw = url.replace(/&amp;/g, "&");
    if (!safeUrl(raw)) return match;
    return `<a href="${url}" style="color:${ACCENT};">${url}</a>${trailing}`;
  });
}

function bodyParagraphs(text: string) {
  return text.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
}

function renderHtml(model: Model) {
  const p = (inner: string, style = "") => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;${style}">${inner}</p>`;
  const parts: string[] = [];
  if (model.notice) {
    parts.push(`<p style="margin:0 0 18px;padding:10px 12px;border-radius:10px;background:#fcf3e4;color:#6b3f06;font-size:14px;line-height:1.5;">${escapeHtml(model.notice)}</p>`);
  }
  if (model.eyebrow) parts.push(`<p style="margin:0 0 10px;font-size:13px;line-height:1.4;color:${MUTED};">${escapeHtml(model.eyebrow)}</p>`);
  if (model.heading) parts.push(`<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:600;color:${INK};">${escapeHtml(model.heading)}</h1>`);
  for (const paragraph of model.paragraphs ?? []) parts.push(p(escapeHtml(paragraph)));
  if (model.body) {
    for (const paragraph of bodyParagraphs(model.body)) parts.push(p(linkify(escapeHtml(paragraph)).replace(/\n/g, "<br>")));
  }
  const details = (model.details ?? []).filter(([, value]) => value);
  if (details.length) {
    const rows = details.map(([label, value]) => {
      const url = safeUrl(value);
      const cell = url ? `<a href="${escapeHtml(url)}" style="color:${ACCENT};word-break:break-all;">${escapeHtml(url)}</a>` : escapeHtml(value).replace(/\n/g, "<br>");
      return `<tr><th scope="row" align="left" valign="top" style="padding:8px 12px 8px 0;font-size:14px;font-weight:600;color:${MUTED};white-space:nowrap;">${escapeHtml(label)}</th><td style="padding:8px 0;font-size:15px;line-height:1.5;color:${INK};">${cell}</td></tr>`;
    }).join("");
    parts.push(`<table cellpadding="0" cellspacing="0" style="width:100%;margin:4px 0 18px;border-top:1px solid #e6e9ea;border-bottom:1px solid #e6e9ea;">${rows}</table>`);
  }
  const ctaUrl = model.cta ? safeUrl(model.cta.url) : "";
  if (model.cta && ctaUrl) {
    parts.push(`<p style="margin:6px 0 18px;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:${ACCENT};color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${escapeHtml(model.cta.label)}</a></p>`);
  }
  for (const link of model.links ?? []) {
    const url = link ? safeUrl(link.url) : "";
    if (link && url) parts.push(p(`<a href="${escapeHtml(url)}" style="color:${ACCENT};">${escapeHtml(link.label)}</a>`, "font-size:15px;"));
  }
  const footerLinks = (model.footerLinks ?? []).flatMap((link) => {
    const url = link ? safeUrl(link.url) : "";
    return link && url ? [`<a href="${escapeHtml(url)}" style="color:${MUTED};">${escapeHtml(link.label)}</a>`] : [];
  });
  const footer = [...model.footer.map(escapeHtml), ...(footerLinks.length ? [footerLinks.join(" · ")] : [])]
    .map((line) => `<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:${MUTED};">${line}</p>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${escapeHtml(model.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#eef0f1;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(model.preheader ?? "")}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f1;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;">
<tr><td style="padding:28px 28px 10px;font-family:${FONT};color:${INK};">
${parts.join("\n")}
</td></tr>
<tr><td style="padding:14px 28px 26px;font-family:${FONT};border-top:1px solid #eef0f1;">
${footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function renderText(model: Model) {
  const lines: string[] = [];
  if (model.notice) lines.push(model.notice, "");
  if (model.heading) lines.push(model.heading, "");
  for (const paragraph of model.paragraphs ?? []) lines.push(paragraph, "");
  if (model.body) for (const paragraph of bodyParagraphs(model.body)) lines.push(paragraph, "");
  const details = (model.details ?? []).filter(([, value]) => value);
  if (details.length) {
    for (const [label, value] of details) lines.push(`${label}: ${value}`);
    lines.push("");
  }
  const ctaUrl = model.cta ? safeUrl(model.cta.url) : "";
  if (model.cta && ctaUrl) lines.push(`${model.cta.label}: ${ctaUrl}`, "");
  for (const link of model.links ?? []) {
    const url = link ? safeUrl(link.url) : "";
    if (link && url) lines.push(`${link.label}: ${url}`, "");
  }
  lines.push("--");
  lines.push(...model.footer);
  for (const link of model.footerLinks ?? []) {
    const url = link ? safeUrl(link.url) : "";
    if (link && url) lines.push(`${link.label}: ${url}`);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

function appLink(appUrl: string, path: string) {
  const base = safeUrl(appUrl).replace(/\/+$/, "");
  return base ? `${base}${path}` : "";
}

function manageLink(appUrl: string, token: unknown) {
  return typeof token === "string" && /^[0-9a-f]{64}$/.test(token) ? appLink(appUrl, `/m/${token}`) : "";
}

function creatorPage(appUrl: string, creator: CreatorContext | null) {
  return creator?.handle && /^[a-z0-9-]{3,30}$/.test(creator.handle) ? appLink(appUrl, `/s/${creator.handle}`) : "";
}

function sessionIcs(row: OutboxRow, ctx: RenderContext, uid: unknown, method: "PUBLISH" | "CANCEL") {
  const payload = row.payload;
  const start = parseTime(payload.starts_at);
  const end = parseTime(payload.ends_at) ?? (start === null ? null : start + 60 * 60_000);
  if (start === null || end === null || typeof uid !== "string" || !uid) return null;
  const creatorName = oneLine(ctx.creator?.display_name, 80) || "your creator";
  const meetingUrl = safeUrl(payload.meeting_url);
  const manage = manageLink(ctx.appUrl, payload.manage_token);
  const content = buildIcs({
    uid,
    start,
    end,
    stamp: row.created_at,
    title: `${oneLine(payload.title, 200) || "Session"} with ${creatorName}`,
    description: [meetingUrl && `Join: ${meetingUrl}`, manage && `Manage: ${manage}`].filter(Boolean).join("\n\n"),
    location: meetingUrl || oneLine(payload.location, 200),
    url: meetingUrl,
    method,
  });
  return { filename: method === "CANCEL" ? "cancelled.ics" : "invite.ics", content: toBase64Utf8(content) };
}

function buildModel(row: OutboxRow, ctx: RenderContext): Model {
  const payload = row.payload ?? {};
  const creatorName = oneLine(ctx.creator?.display_name, 80) || "your creator";
  const zone = pickZone(payload.timezone, ctx.creator?.timezone);
  const title = oneLine(payload.title, 200);
  const when = formatWhen(payload.starts_at, zone);
  const shortWhen = formatShortWhen(payload.starts_at, zone);
  const manage = manageLink(ctx.appUrl, payload.manage_token);
  const meetingUrl = safeUrl(payload.meeting_url);
  const location = oneLine(payload.location, 200);
  const studio = appLink(ctx.appUrl, "/");
  const customerName = oneLine(payload.customer_name ?? row.to_name, 100);
  const customerEmail = validEmail(payload.customer_email);
  const hi = `Hi ${firstName(payload.customer_name ?? row.to_name)},`;
  const customerFooter = (what: string) => [
    `You’re getting this email because you ${what} with ${creatorName} on Fanatic.`,
  ];
  const creatorFooter = ["You’re getting this because you sell on Fanatic. Turn these alerts off in Settings → Email."];
  const where = meetingUrl || location;

  switch (row.kind) {
    case "booking_confirmed": {
      return {
        subject: withWhen(`Booked: ${title || "your call"} with ${creatorName}`, shortWhen),
        preheader: `${when}${where ? ` · ${where}` : ""}`,
        eyebrow: creatorName,
        heading: "Your booking is confirmed",
        paragraphs: [hi, `You’re booked with ${creatorName}. A calendar invite is attached.`],
        details: [["What", title], ["When", when], ["Length", formatDuration(payload.starts_at, payload.ends_at)], ["Join", meetingUrl], ["Where", meetingUrl ? "" : location]],
        cta: meetingUrl ? { label: "Join the call", url: meetingUrl } : manage ? { label: "View your booking", url: manage } : null,
        links: meetingUrl && manage ? [{ label: payload.is_paid ? "View your booking" : "View or cancel your booking", url: manage }] : [],
        footer: customerFooter("booked a call"),
        footerLinks: [manage ? { label: "Manage your booking and data", url: manage } : null],
        ics: sessionIcs(row, ctx, payload.appointment_id, "PUBLISH"),
      };
    }
    case "booking_cancelled": {
      const byCustomer = payload.cancelled_by === "customer";
      const paidNote = payload.is_paid
        ? payload.refunded
          ? "Your payment has been refunded in full. Refunds usually reach you in 5-7 working days."
          : `If you paid, contact ${creatorName} about a refund.`
        : "";
      const page = creatorPage(ctx.appUrl, ctx.creator);
      return {
        subject: withWhen(`Cancelled: ${title || "your call"}`, shortWhen),
        preheader: byCustomer ? "Your cancellation is confirmed." : `${creatorName} cancelled this booking.`,
        eyebrow: creatorName,
        heading: "Your booking is cancelled",
        paragraphs: [hi, byCustomer ? `You cancelled your booking with ${creatorName}. The time is free for others again.` : `${creatorName} cancelled your booking.`, paidNote].filter(Boolean),
        details: [["What", title], ["When", when]],
        cta: page ? { label: "Book another time", url: page } : null,
        footer: customerFooter("booked a call"),
        ics: sessionIcs(row, ctx, payload.appointment_id, "CANCEL"),
      };
    }
    case "booking_reminder":
    case "webinar_reminder": {
      const webinar = row.kind === "webinar_reminder";
      const soon = payload.lead === "1h";
      return {
        subject: soon ? `Starting soon: ${title || (webinar ? "your webinar" : "your call")} with ${creatorName}` : withWhen(`Reminder: ${title || (webinar ? "your webinar" : "your call")} with ${creatorName}`, shortWhen),
        preheader: `${when}${where ? ` · ${where}` : ""}`,
        eyebrow: creatorName,
        heading: soon ? (webinar ? "Your webinar starts within the hour" : "Your call starts within the hour") : (webinar ? "Your webinar is coming up" : "Your call is coming up"),
        paragraphs: [hi, webinar ? `This is a reminder about ${creatorName}’s webinar.` : `This is a reminder about your call with ${creatorName}.`],
        details: [["What", title], ["When", when], ["Join", meetingUrl], ["Where", meetingUrl ? "" : location]],
        cta: meetingUrl ? { label: webinar ? "Join the webinar" : "Join the call", url: meetingUrl } : manage ? { label: "Get your join details", url: manage } : null,
        links: meetingUrl && manage ? [{ label: webinar ? "View your registration" : "View your booking", url: manage }] : [],
        footer: customerFooter(webinar ? "registered for a webinar" : "booked a call"),
        footerLinks: [manage ? { label: "Manage your details", url: manage } : null],
      };
    }
    case "new_booking_creator": {
      return {
        subject: withWhen(`New booking: ${customerName || "someone"}`, shortWhen),
        preheader: `${title} · ${when}`,
        heading: "You have a new booking",
        paragraphs: [`${customerName || "Someone"} booked ${title || "a call"}${payload.is_paid ? " and paid" : ""}.`],
        details: [["Who", customerName], ["Email", customerEmail], ["What", title], ["When", when], ["Note", str(payload.customer_note, 500)]],
        cta: studio ? { label: "Open your studio", url: studio } : null,
        footer: creatorFooter,
      };
    }
    case "booking_cancelled_creator": {
      return {
        subject: withWhen(`Cancelled: ${customerName || "a customer"}`, shortWhen),
        preheader: `${title} · ${when}`,
        heading: "A booking was cancelled",
        paragraphs: [`${customerName || "Your customer"} cancelled ${title || "their booking"}. The time is open again on your page.`],
        details: [["Who", customerName], ["Email", customerEmail], ["What", title], ["When", when]],
        cta: studio ? { label: "Open your studio", url: studio } : null,
        footer: creatorFooter,
      };
    }
    case "order_receipt": {
      // total_paise covers order add-ons (listed in payload.extras); older rows only have amount_paise.
      const amount = formatInr(payload.total_paise ?? payload.amount_paise);
      const extras = orderExtras(payload);
      const session = payload.block_type === "booking" || payload.block_type === "webinar";
      const webinar = payload.block_type === "webinar";
      const download = payload.block_type === "download";
      const question = payload.block_type === "question";
      const free = Number(payload.total_paise ?? payload.amount_paise) === 0;
      const paidAt = formatWhen(payload.paid_at, zone);
      return {
        subject: free ? `Confirmed: ${title || "your order"}` : `Receipt: ${title || "your purchase"} (${amount})`,
        preheader: free ? `Your order with ${creatorName} is confirmed.` : `You paid ${amount} to ${creatorName}.`,
        eyebrow: creatorName,
        heading: session ? (webinar ? "You’re registered" : "Your booking is confirmed") : "Thanks for your purchase",
        paragraphs: [
          hi,
          `${free ? `Your order with ${creatorName} is confirmed. A discount code covered the full price.` : `You paid ${amount} to ${creatorName}.`}${session ? " A calendar invite is attached." : ""}`,
          download ? "Download your file from your private page. The link keeps working, so you can download it again later." : "",
          question ? `Your question has been sent to ${creatorName}. We’ll email you when they answer.` : "",
        ].filter(Boolean),
        details: [
          ["Item", title],
          ...extras.map((extra) => ["Also included", extra]),
          ["When", session ? when : ""],
          ["Join", session ? meetingUrl : ""],
          ["Where", session && !meetingUrl ? location : ""],
          ["File", download ? oneLine(payload.file_name, 180) : ""],
          ["Amount", amount],
          ["Paid on", paidAt],
          ["Payment ID", free ? "" : oneLine(payload.payment_id, 60)],
        ],
        cta: download && manage
          ? { label: "Download your file", url: manage }
          : session && meetingUrl
            ? { label: webinar ? "Join the webinar" : "Join the call", url: meetingUrl }
            : manage ? { label: webinar ? "View your registration" : "View your purchase", url: manage } : null,
        links: session && meetingUrl && manage ? [{ label: webinar ? "View your registration" : "View your booking", url: manage }] : [],
        footer: [free ? `Keep this email for your records.` : `Keep this email for your records. Payments to ${creatorName} are processed by Fanatic through Razorpay.`],
        footerLinks: [manage ? { label: "Manage your purchase and data", url: manage } : null],
        ics: session ? sessionIcs(row, ctx, webinar ? payload.registration_id : payload.appointment_id, "PUBLISH") : null,
      };
    }
    case "new_sale_creator": {
      const amount = formatInr(payload.total_paise ?? payload.amount_paise);
      const extras = orderExtras(payload);
      const free = Number(payload.total_paise ?? payload.amount_paise) === 0;
      return {
        subject: free ? `New order: ${title || "your offer"} (free with a code)` : `New sale: ${title || "your offer"} for ${amount}`,
        preheader: free ? `${customerName || "Someone"} used a 100% discount code.` : `${customerName || "Someone"} paid ${amount}.`,
        heading: free ? "You have a new order" : "You made a sale",
        paragraphs: [free ? `${customerName || "Someone"} got ${title || "your offer"} with a discount code that covered the full price.` : `${customerName || "Someone"} bought ${title || "your offer"}.`],
        details: [
          ["Item", title],
          ...extras.map((extra) => ["Also included", extra]),
          ["Buyer", customerName],
          ["Email", customerEmail],
          ["When", payload.block_type === "booking" || payload.block_type === "webinar" ? when : ""],
          ["Paid", amount],
          ["Fanatic fee", formatInr(payload.platform_fee_paise)],
          ["Your share", formatInr(payload.creator_amount_paise)],
        ],
        cta: studio ? { label: "Open your studio", url: studio } : null,
        footer: creatorFooter,
      };
    }
    case "download_ready": {
      const fileName = oneLine(payload.file_name, 180);
      return {
        subject: `Your download: ${title || "your file"}`,
        preheader: `Download ${title || "your file"} from ${creatorName} any time.`,
        eyebrow: creatorName,
        heading: "Here’s your download",
        paragraphs: [hi, `Thanks for signing up. Download ${title || "your file"} from your private page. The link keeps working, so you can download it again later.`],
        details: [["File", fileName]],
        cta: manage ? { label: "Download your file", url: manage } : null,
        footer: customerFooter("signed up for a free download"),
        footerLinks: [manage ? { label: "Stop updates or delete your details", url: manage } : null],
      };
    }
    case "webinar_registered": {
      return {
        subject: withWhen(`You’re registered: ${title || "the webinar"}`, shortWhen),
        preheader: `${when}`,
        eyebrow: creatorName,
        heading: "You’re registered",
        paragraphs: [hi, `You’re registered for ${creatorName}’s webinar. A calendar invite is attached.`, meetingUrl ? "" : "Your join link is on your private page."].filter(Boolean),
        details: [["What", title], ["When", when], ["Join", meetingUrl]],
        cta: meetingUrl ? { label: "Join the webinar", url: meetingUrl } : manage ? { label: "Get your join link", url: manage } : null,
        links: meetingUrl && manage ? [{ label: "View your registration", url: manage }] : [],
        footer: customerFooter("registered for a webinar"),
        footerLinks: [manage ? { label: "Manage your registration and data", url: manage } : null],
        ics: sessionIcs(row, ctx, payload.registration_id, "PUBLISH"),
      };
    }
    case "new_lead_creator": {
      const webinar = payload.source === "webinar";
      return {
        subject: webinar ? `New registration: ${customerName || "someone"} for ${title || "your webinar"}` : `New signup: ${customerName || "someone"} for ${title || "your download"}`,
        preheader: `${customerName || "Someone"} ${webinar ? "registered" : "signed up"}.`,
        heading: webinar ? "Someone registered for your webinar" : "Someone signed up for your download",
        details: [["Name", customerName], ["Email", customerEmail], ["Offer", title], ["When", webinar ? when : ""], ["Agreed to updates", payload.marketing_consent ? "Yes" : "No"]],
        cta: studio ? { label: "Open your studio", url: studio } : null,
        footer: creatorFooter,
      };
    }
    case "broadcast": {
      const isTest = payload.is_test === true;
      const subject = oneLine(ctx.broadcast?.subject, 150) || `An update from ${creatorName}`;
      const page = creatorPage(ctx.appUrl, ctx.creator);
      return {
        subject: isTest ? `[Test] ${subject}` : subject,
        preheader: str(ctx.broadcast?.body, 140).replace(/\s+/g, " "),
        notice: isTest ? "This is a test. Only you received it." : "",
        eyebrow: creatorName,
        body: str(ctx.broadcast?.body, 20000),
        footer: [`You’re getting this because you agreed to get updates from ${creatorName} on Fanatic.`],
        footerLinks: [
          ctx.unsubscribe?.pageUrl ? { label: "Unsubscribe", url: ctx.unsubscribe.pageUrl } : null,
          page ? { label: `${creatorName} on Fanatic`, url: page } : null,
        ],
      };
    }
    case "notice": {
      const cta = str(payload.cta_url, 2000);
      const ctaUrl = /^\/[^/\\]/.test(cta) ? appLink(ctx.appUrl, cta) : safeUrl(cta);
      const lines = Array.isArray(payload.lines) ? payload.lines.filter((line) => typeof line === "string").map((line) => str(line, 10000)).filter(Boolean).slice(0, 30) : [];
      return {
        subject: oneLine(payload.subject, 150) || `A message from ${creatorName}`,
        preheader: lines[0] ?? "",
        eyebrow: ctx.creator ? creatorName : "",
        heading: oneLine(payload.heading, 150),
        paragraphs: lines,
        cta: ctaUrl ? { label: oneLine(payload.cta_label, 60) || "Open", url: ctaUrl } : null,
        footer: [ctx.creator ? `Sent by Fanatic on behalf of ${creatorName}.` : "Sent by Fanatic."],
      };
    }
    case "test": {
      return {
        subject: "Your Fanatic email is working",
        heading: "Email is set up",
        paragraphs: ["This test was sent from your studio. Booking confirmations, reminders, receipts and your alerts will arrive like this."],
        cta: studio ? { label: "Open your studio", url: studio } : null,
        footer: ["Sent by Fanatic because you asked for a test email."],
      };
    }
    default:
      throw new Error(`No template for ${row.kind}`);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function renderEmail(row: OutboxRow, ctx: RenderContext) {
  const model = buildModel(row, ctx);
  return { subject: model.subject.replace(/[\r\n]+/g, " ").slice(0, 200), html: renderHtml(model), text: renderText(model), ics: model.ics ?? null };
}

export function buildResendBody(row: OutboxRow, ctx: RenderContext): ResendBody {
  const to = validEmail(row.to_email);
  if (!to) throw new Error("invalid_recipient");
  const fromAddress = validEmail(ctx.fromAddress);
  if (!fromAddress) throw new Error("invalid_from");
  const marketing = MARKETING_KINDS.has(row.kind);
  if (marketing && !(ctx.unsubscribe && safeUrl(ctx.unsubscribe.oneClickUrl) && safeUrl(ctx.unsubscribe.pageUrl))) {
    throw new Error("missing_unsubscribe");
  }
  const rendered = renderEmail(row, ctx);
  const creatorName = headerName(ctx.creator?.display_name);
  const fromName = !CREATOR_KINDS.has(row.kind) && ctx.creator && creatorName ? `${creatorName} via Fanatic` : "Fanatic";

  let replyTo = "";
  if (CREATOR_KINDS.has(row.kind)) replyTo = validEmail(row.payload?.customer_email);
  else if (ctx.creator?.reply_to_enabled && (row.kind !== "notice" || row.payload?.reply_to_creator === true)) replyTo = validEmail(ctx.creator.email);

  const body: ResendBody = {
    from: `"${fromName}" <${fromAddress}>`,
    to: [to],
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tags: [{ name: "kind", value: row.kind.replace(/[^A-Za-z0-9_-]/g, "_") }],
  };
  if (replyTo && replyTo !== to) body.reply_to = replyTo;
  if (marketing && ctx.unsubscribe) {
    body.headers = {
      "List-Unsubscribe": `<${safeUrl(ctx.unsubscribe.oneClickUrl)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
  }
  if (rendered.ics) body.attachments = [rendered.ics];
  return body;
}
