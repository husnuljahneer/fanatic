// Commerce rules shared by the studio, the visitor checkout and the tests: discount codes, order
// bumps, thank-you offers, paid questions and GST invoices. Pure functions, no React, no network.
// The server is the source of truth (20261213010000_commerce.sql); these mirror it for display
// and publish-time checks, and never decide what a buyer is charged.
import { escapeCsvCell } from './dashboard.js';

export const GST_RATE_BPS = 1800;
export const QUESTION_MAX = 2000;
export const ANSWER_MAX = 10000;
export const PROMPT_MAX = 300;
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const PRICE_TEXT = /^\d{1,7}(?:\.\d{1,2})?$/;
const FILE_PATH = /^[a-f0-9-]{36}\/[a-zA-Z0-9._-]{1,180}$/i;
const NATIVE_TYPES = ['booking', 'download', 'webinar', 'question'];

export const REPLY_WINDOWS = [
  { value: '24h', hours: 24, label: '24 hours' },
  { value: '48h', hours: 48, label: '48 hours' },
  { value: '72h', hours: 72, label: '3 days' },
  { value: '7d', hours: 168, label: '7 days' },
];

export function replyWindow(value) {
  return REPLY_WINDOWS.find((item) => item.value === value) || REPLY_WINDOWS[1];
}

// GST state codes. `legacy` codes stay valid in GSTINs but aren't offered to buyers.
export const GST_STATES = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'],
  ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'],
  ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'],
  ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'],
  ['25', 'Daman and Diu (old code)', true], ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'],
  ['28', 'Andhra Pradesh (old code)', true], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'],
  ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'],
  ['37', 'Andhra Pradesh'], ['38', 'Ladakh'], ['97', 'Other Territory'],
].map(([code, name, legacy = false]) => ({ code, name, legacy }));

export const BUYER_STATES = GST_STATES.filter((state) => !state.legacy).sort((a, b) => a.name.localeCompare(b.name));
export const stateName = (code) => GST_STATES.find((state) => state.code === code)?.name || '';

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export function pricePaise(value) {
  const text = String(value ?? '').trim();
  if (!PRICE_TEXT.test(text)) return null;
  const [rupees, paise = ''] = text.split('.');
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
}

export function formatPaise(paise) {
  if (!Number.isFinite(paise)) return '';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

// ---------------------------------------------------------------------------
// Discount codes
// ---------------------------------------------------------------------------

export const normalizeCode = (value) => String(value ?? '').trim().toUpperCase();

// Mirrors commerce_code_discount: percent rounds to the nearest paisa, fixed never exceeds the
// price, and a total between 1 and 99 paise is raised to ₹1 (Razorpay's minimum). Only exactly
// ₹0 is free.
export function applyDiscount(code, price) {
  if (!code || !Number.isInteger(price) || price <= 0) return { discount: 0, total: Math.max(price || 0, 0) };
  let discount = code.kind === 'percent' ? Math.round((price * Number(code.percent_off)) / 100) : Math.min(Number(code.amount_off_paise), price);
  discount = Math.min(Math.max(discount || 0, 0), price);
  if (price - discount >= 1 && price - discount <= 99) discount = price - 100;
  discount = Math.max(discount, 0);
  return { discount, total: price - discount };
}

export function discountLabel(code) {
  if (!code) return '';
  return code.kind === 'percent' ? `${code.percent_off}% off` : `${formatPaise(Number(code.amount_off_paise))} off`;
}

// Studio status of a code at `now`.
export function codeStatus(code, now = Date.now()) {
  if (!code?.active) return 'off';
  if (code.ends_at && Date.parse(code.ends_at) <= now) return 'expired';
  if (code.starts_at && Date.parse(code.starts_at) > now) return 'scheduled';
  if (code.max_redemptions && code.redemption_count >= code.max_redemptions) return 'used_up';
  return 'active';
}

export const CODE_STATUS_LABELS = { active: 'Active', scheduled: 'Scheduled', expired: 'Expired', used_up: 'Used up', off: 'Off' };

// Form values (strings from inputs) -> a row for discount_codes, or { error }.
export function discountDraftToRow(draft) {
  const code = normalizeCode(draft.code);
  if (!CODE_PATTERN.test(code)) return { error: 'Use 3 to 32 letters, digits, - or _ for the code, starting with a letter or digit.' };
  const kind = draft.kind === 'fixed' ? 'fixed' : 'percent';
  let percentOff = null;
  let amountOff = null;
  if (kind === 'percent') {
    percentOff = Number(draft.value);
    if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100) return { error: 'Enter a whole percentage from 1 to 100.' };
  } else {
    amountOff = pricePaise(draft.value);
    if (amountOff === null || amountOff < 100) return { error: 'Enter an amount of at least ₹1, with up to two decimals.' };
  }
  const maxText = String(draft.maxRedemptions ?? '').trim();
  const maxRedemptions = maxText ? Number(maxText) : null;
  if (maxText && (!Number.isInteger(maxRedemptions) || maxRedemptions < 1 || maxRedemptions > 100000)) return { error: 'Set the number of uses as a whole number from 1 to 100,000, or leave it empty.' };
  if (kind === 'percent' && percentOff === 100 && !maxRedemptions) return { error: '100% codes give the offer away free, so set how many times the code can be used.' };
  const blockIds = draft.appliesTo === 'blocks' ? [...new Set((draft.blockIds || []).filter(Boolean))] : [];
  if (draft.appliesTo === 'blocks' && blockIds.length === 0) return { error: 'Choose at least one offer, or apply the code to all paid offers.' };
  const startsAt = draft.startsAt ? new Date(draft.startsAt) : null;
  const endsAt = draft.endsAt ? new Date(draft.endsAt) : null;
  if ((startsAt && Number.isNaN(startsAt.getTime())) || (endsAt && Number.isNaN(endsAt.getTime()))) return { error: 'Check the start and end dates.' };
  if (startsAt && endsAt && endsAt <= startsAt) return { error: 'The end must be after the start.' };
  return {
    row: {
      code,
      kind,
      percent_off: percentOff,
      amount_off_paise: amountOff,
      applies_to: blockIds.length ? 'blocks' : 'all',
      block_ids: blockIds,
      max_redemptions: maxRedemptions,
      once_per_email: Boolean(draft.oncePerEmail),
      starts_at: startsAt ? startsAt.toISOString() : null,
      ends_at: endsAt ? endsAt.toISOString() : null,
      active: draft.active !== false,
    },
  };
}

export function rowToDiscountDraft(row) {
  return {
    code: row?.code || '',
    kind: row?.kind || 'percent',
    value: row ? (row.kind === 'fixed' ? String(Number(row.amount_off_paise) / 100) : String(row.percent_off)) : '10',
    appliesTo: row?.applies_to || 'all',
    blockIds: row?.block_ids || [],
    maxRedemptions: row?.max_redemptions ? String(row.max_redemptions) : '',
    oncePerEmail: Boolean(row?.once_per_email),
    startsAt: row?.starts_at || '',
    endsAt: row?.ends_at || '',
    active: row ? row.active : true,
  };
}

// ---------------------------------------------------------------------------
// GSTIN and tax
// ---------------------------------------------------------------------------

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckChar(first14) {
  let sum = 0;
  for (let index = 0; index < 14; index += 1) {
    const product = GSTIN_CHARS.indexOf(first14[index]) * (index % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export const normalizeGstin = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

export function isValidGstin(value) {
  const gstin = String(value ?? '');
  if (!GSTIN_PATTERN.test(gstin)) return false;
  if (!GST_STATES.some((state) => state.code === gstin.slice(0, 2))) return false;
  return gstinCheckChar(gstin) === gstin[14];
}

// Why a GSTIN is wrong, for the form. Empty string when it's fine.
export function gstinProblem(value) {
  const gstin = normalizeGstin(value);
  if (!gstin) return '';
  if (gstin.length !== 15) return 'A GSTIN has 15 characters.';
  if (!GSTIN_PATTERN.test(gstin)) return 'That isn’t a GSTIN format: 2-digit state code, 10-character PAN, entity code, Z, check character.';
  if (!GST_STATES.some((state) => state.code === gstin.slice(0, 2))) return 'The first two digits must be a state code.';
  if (gstinCheckChar(gstin) !== gstin[14]) return 'The last character doesn’t match. Check for a typo.';
  return '';
}

// GST-inclusive price -> taxable value and tax. Mirrors commerce_split_gst.
export function splitGst(amount, intraState, rateBps = GST_RATE_BPS) {
  const taxable = Math.round((amount * 10000) / (10000 + rateBps));
  const tax = amount - taxable;
  if (intraState) {
    const cgst = Math.floor(tax / 2);
    return { taxable, cgst, sgst: tax - cgst, igst: 0 };
  }
  return { taxable, cgst: 0, sgst: 0, igst: tax };
}

// Indian financial year (April to March, in IST) of a date.
export function financialYear(date) {
  const ist = new Date(new Date(date).getTime() + 330 * 60_000);
  const start = ist.getUTCFullYear() - (ist.getUTCMonth() < 3 ? 1 : 0);
  const two = (year) => String(year % 100).padStart(2, '0');
  return { start, label: `${start}-${two(start + 1)}`, short: `${two(start)}-${two(start + 1)}` };
}

// FAN/26-27/000123: 16 characters at most, as GST invoice numbers must be.
export function formatInvoiceNumber(prefix, fyStart, sequence) {
  const two = (year) => String(year % 100).padStart(2, '0');
  return `${prefix}/${two(fyStart)}-${two(fyStart + 1)}/${String(sequence).padStart(6, '0')}`;
}

export function formatInvoicesCsv(invoices) {
  const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);
  const rows = [['Invoice number', 'Invoice date', 'Buyer', 'Place of supply', 'Item', 'Taxable value (INR)', 'CGST (INR)', 'SGST (INR)', 'IGST (INR)', 'Total (INR)', 'GST rate', 'Supplier GSTIN', 'Order ID']];
  for (const invoice of invoices) {
    const lines = Array.isArray(invoice.lines) && invoice.lines.length ? invoice.lines : [{ title: '', order_id: invoice.order_id, amount_paise: invoice.total_paise, taxable_paise: invoice.taxable_paise, cgst_paise: invoice.cgst_paise, sgst_paise: invoice.sgst_paise, igst_paise: invoice.igst_paise }];
    for (const line of lines) {
      rows.push([
        invoice.invoice_number,
        String(invoice.issued_at || '').slice(0, 10),
        invoice.buyer_name,
        `${invoice.place_of_supply} ${stateName(invoice.place_of_supply)}`.trim(),
        line.title,
        rupees(line.taxable_paise),
        rupees(line.cgst_paise),
        rupees(line.sgst_paise),
        rupees(line.igst_paise),
        rupees(line.amount_paise),
        `${(Number(invoice.tax_rate_bps || GST_RATE_BPS) / 100).toFixed(0)}%`,
        invoice.supplier_gstin,
        line.order_id,
      ]);
    }
  }
  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

// ---------------------------------------------------------------------------
// Bumps, thank-you offers, questions
// ---------------------------------------------------------------------------

const isPaidNative = (block) => block?.access === 'paid' && NATIVE_TYPES.includes(block?.type);
const isBumpTarget = (block, self) => block?.type === 'download' && block.access === 'paid' && block.id !== self?.id;

// Paid downloads a block can offer as its add-on (hidden ones too: add-on-only products).
export const bumpCandidates = (block, blocks = []) => blocks.filter((item) => isBumpTarget(item, block));

// Offers worth showing after a purchase: visible, sellable, not the block itself.
export const thankYouCandidates = (block, blocks = []) => blocks.filter((item) => item.id !== block?.id && item.active !== false && item.type !== 'hero' && item.type !== 'testimonial'
  && (isPaidNative(item) || ['booking', 'download', 'webinar', 'course', 'product', 'question'].includes(item.type)));

// The add-on as the checkout will show it (mirrors commerce_bump_for), or null.
export function bumpOffer(block, blocks = []) {
  if (!isPaidNative(block) || !block.bumpBlockId) return null;
  const target = blocks.find((item) => item.id === block.bumpBlockId);
  if (!isBumpTarget(target, block)) return null;
  const listPrice = pricePaise(target.price);
  const price = String(block.bumpPrice ?? '').trim() ? pricePaise(block.bumpPrice) : listPrice;
  if (price === null || price < 100) return null;
  return { block: target, price, listPrice };
}

export function thankYouOffer(block, blocks = []) {
  if (!block?.thankYouBlockId) return null;
  return thankYouCandidates(block, blocks).find((item) => item.id === block.thankYouBlockId) || null;
}

// Inbox state of a question at `now`.
export function questionState(question, now = Date.now()) {
  if (question.status === 'refunded') return 'refunded';
  if (question.status === 'answered') return 'answered';
  if (question.due_at && Date.parse(question.due_at) < now) return 'overdue';
  return 'open';
}

export function timeLeft(dueAt, now = Date.now()) {
  const minutes = Math.round((Date.parse(dueAt) - now) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  const span = Math.abs(minutes);
  const text = span < 60 ? `${span} min` : span < 48 * 60 ? `${Math.round(span / 60)} h` : `${Math.round(span / 1440)} days`;
  return minutes >= 0 ? `${text} left` : `${text} overdue`;
}

// Publish-time checks for commerce fields. Returns '' when the block is fine.
export function validateCommerceFields(block, blocks = []) {
  const name = block.title || block.label || 'This offer';
  if (block.type === 'question') {
    if (block.access !== 'paid') return `${name} is a paid question. Set a price of at least ₹1.`;
    if (block.replyWindow && !REPLY_WINDOWS.some((item) => item.value === block.replyWindow)) return `Choose how fast you reply to ${name}.`;
    if (String(block.prompt || '').length > PROMPT_MAX) return `Keep the prompt for ${name} to ${PROMPT_MAX} characters.`;
  }
  if (!isPaidNative(block)) return '';
  if (block.bumpBlockId) {
    const target = blocks.find((item) => item.id === block.bumpBlockId);
    if (!isBumpTarget(target, block)) return `The add-on for ${name} must be another paid download on your page.`;
    if (!FILE_PATH.test(target.filePath || '')) return `Upload the file for ${target.title || 'the add-on'} before offering it with ${name}.`;
    const bumpPrice = String(block.bumpPrice ?? '').trim();
    if (bumpPrice && (pricePaise(bumpPrice) === null || pricePaise(bumpPrice) < 100)) return `Enter an add-on price of at least ₹1 for ${name}, or leave it empty to use the download’s price.`;
    if (!bumpPrice && (pricePaise(target.price) === null || pricePaise(target.price) < 100)) return `Set a price for ${target.title || 'the add-on'}.`;
  }
  if (block.thankYouBlockId && !thankYouOffer(block, blocks)) return `The offer shown after buying ${name} must be another visible offer on your page.`;
  return '';
}
