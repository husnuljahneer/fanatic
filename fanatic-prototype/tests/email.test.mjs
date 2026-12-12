// Email: templates, unsubscribe tokens, the Resend client and the /u/ route.
// The Edge Function helpers are dependency-free TypeScript, run here through node's type stripping.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildResendBody, escapeHtml, formatInr, formatWhen, headerName, renderEmail, safeUrl,
} from '../supabase/functions/_shared/email-templates.ts';
import {
  createUnsubscribeToken, parseFromAddress, readEmailConfig, sendWithResend, timingSafeEqual, verifyUnsubscribeToken,
} from '../supabase/functions/_shared/email.ts';
import { buildIcs } from '../supabase/functions/_shared/ics.ts';
import { resolveRoute } from '../src/routes.js';

const CREATOR_ID = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'a'.repeat(64);
const SECRET = 'x'.repeat(40);
const ctx = (overrides = {}) => ({
  appUrl: 'https://fanatic.example',
  fromAddress: 'mail@send.fanatic.example',
  creator: { display_name: 'Maya <b>"Rao"</b>', handle: 'maya', timezone: 'Asia/Kolkata', email: 'maya@creator.example', reply_to_enabled: true },
  ...overrides,
});
const row = (kind, payload = {}, extra = {}) => ({
  id: '99999999-0000-4000-8000-000000000001',
  creator_id: CREATOR_ID,
  kind,
  to_email: 'fan@example.com',
  to_name: 'Asha Verma',
  payload,
  created_at: '2030-01-01T00:00:00.000Z',
  ...extra,
});
const booking = {
  appointment_id: '99999999-0000-4000-8000-0000000000aa',
  title: 'Portfolio review <script>alert(1)</script>',
  starts_at: '2030-01-01T10:00:00Z',
  ends_at: '2030-01-01T10:30:00Z',
  timezone: 'Asia/Kolkata',
  customer_name: 'Asha Verma',
  meeting_url: 'https://meet.example/abc',
  manage_token: TOKEN,
  is_paid: false,
};
const decodeAttachment = (body) => Buffer.from(body.attachments[0].content, 'base64').toString('utf8');

test('formatting: INR and the creator timezone', () => {
  assert.equal(formatInr(49900), '₹499');
  assert.equal(formatInr(49950), '₹499.50');
  assert.equal(formatInr(10000000), '₹1,00,000');
  assert.equal(formatWhen('2030-01-01T10:00:00Z', 'Asia/Kolkata'), 'Tuesday, 1 January 2030, 3:30 pm IST');
  assert.equal(formatWhen('nope', 'Asia/Kolkata'), '');
});

test('escaping and URL safety', () => {
  assert.equal(escapeHtml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('https://ok.example/a?b=1'), 'https://ok.example/a?b=1');
  assert.equal(safeUrl('https://x.example/"><script>'), '');
  assert.equal(headerName('Evil"\r\nBcc: x@y.z <a>'), 'Evil Bcc: x@y.z a');
});

test('booking confirmation: escaped content, plain text, manage link, deterministic invite', () => {
  const body = buildResendBody(row('booking_confirmed', booking), ctx());
  assert.equal(body.from, '"Maya bRao/b via Fanatic" <mail@send.fanatic.example>');
  assert.deepEqual(body.to, ['fan@example.com']);
  assert.equal(body.reply_to, 'maya@creator.example');
  assert.match(body.subject, /^Booked: Portfolio review <script>alert\(1\)<\/script> with Maya/);
  assert.doesNotMatch(body.html, /<script>/);
  assert.match(body.html, /Portfolio review &lt;script&gt;/);
  assert.match(body.html, /Tuesday, 1 January 2030, 3:30 pm IST/);
  assert.match(body.html, new RegExp(`https://fanatic.example/m/${TOKEN}`));
  assert.match(body.html, /href="https:\/\/meet.example\/abc"/);
  assert.match(body.text, /Join the call: https:\/\/meet.example\/abc/);
  assert.match(body.text, /Length: 30 minutes/);
  assert.equal(body.headers, undefined, 'transactional mail has no List-Unsubscribe');
  const ics = decodeAttachment(body);
  assert.match(ics, /UID:99999999-0000-4000-8000-0000000000aa@fanatic/);
  assert.match(ics, /DTSTAMP:20300101T000000Z/);
  assert.deepEqual(buildResendBody(row('booking_confirmed', booking), ctx()), body, 'same row renders the same body (idempotent retries)');
});

test('booking confirmation without a join link points at the manage page', () => {
  const body = buildResendBody(row('booking_confirmed', { ...booking, meeting_url: undefined, location: 'Studio 4, Pune' }), ctx());
  assert.match(body.text, /Where: Studio 4, Pune/);
  assert.match(body.text, new RegExp(`View your booking: https://fanatic.example/m/${TOKEN}`));
});

test('unsafe values never become links', () => {
  const body = buildResendBody(row('booking_confirmed', { ...booking, meeting_url: 'javascript:alert(1)', manage_token: '../../evil' }), ctx());
  assert.doesNotMatch(body.html, /javascript:/);
  assert.doesNotMatch(body.html, /evil/);
});

test('cancellation sends a CANCEL invite and the refund line', () => {
  const body = buildResendBody(row('booking_cancelled', { ...booking, is_paid: true, refunded: true, cancelled_by: 'creator' }), ctx());
  assert.match(body.subject, /^Cancelled:/);
  assert.match(body.text, /refunded in full/);
  const ics = decodeAttachment(body);
  assert.match(ics, /METHOD:CANCEL/);
  assert.match(ics, /STATUS:CANCELLED/);
});

test('creator alerts come from Fanatic and reply to the customer', () => {
  const body = buildResendBody(row('new_booking_creator', { ...booking, customer_email: 'fan@example.com', customer_note: 'Hi <3' }, { to_email: 'maya@creator.example' }), ctx());
  assert.equal(body.from, '"Fanatic" <mail@send.fanatic.example>');
  assert.equal(body.reply_to, 'fan@example.com');
  assert.match(body.html, /Hi &lt;3/);
});

test('reply-to the creator is off when the creator turned it off', () => {
  const body = buildResendBody(row('booking_confirmed', booking), ctx({ creator: { ...ctx().creator, reply_to_enabled: false } }));
  assert.equal(body.reply_to, undefined);
});

test('order receipt shows the amount in rupees and links the download page', () => {
  const body = buildResendBody(row('order_receipt', {
    block_type: 'download', title: 'Preset pack', amount_paise: 49900, payment_id: 'pay_123', paid_at: '2030-01-01T10:00:00Z',
    file_name: 'presets.zip', manage_token: TOKEN, timezone: 'Asia/Kolkata',
  }), ctx());
  assert.equal(body.subject, 'Receipt: Preset pack (₹499)');
  assert.match(body.text, /Amount: ₹499/);
  assert.match(body.text, /Payment ID: pay_123/);
  assert.match(body.text, new RegExp(`Download your file: https://fanatic.example/m/${TOKEN}`));
  assert.equal(body.attachments, undefined);
});

test('free (100% code) and question orders get fitting copy', () => {
  const free = buildResendBody(row('order_receipt', { block_type: 'download', title: 'Pack', amount_paise: 0, manage_token: TOKEN }), ctx());
  assert.equal(free.subject, 'Confirmed: Pack');
  assert.doesNotMatch(free.text, /You paid|Razorpay|Payment ID/);
  const alert = buildResendBody(row('new_sale_creator', { title: 'Pack', amount_paise: 0, customer_email: 'fan@example.com' }), ctx());
  assert.match(alert.subject, /^New order: Pack \(free with a code\)/);
  const question = buildResendBody(row('order_receipt', { block_type: 'question', title: 'Ask me', amount_paise: 29900, manage_token: TOKEN }), ctx());
  assert.match(question.text, /We’ll email you when they answer/);
});

test('a paid webinar receipt carries the registration invite', () => {
  const body = buildResendBody(row('order_receipt', {
    block_type: 'webinar', title: 'Live class', amount_paise: 99900, starts_at: '2030-01-02T12:30:00Z', registration_id: 'reg-1', manage_token: TOKEN,
  }), ctx());
  assert.match(decodeAttachment(body), /UID:reg-1@fanatic/);
});

test('every kind renders without throwing', () => {
  const kinds = ['booking_confirmed', 'booking_cancelled', 'booking_reminder', 'new_booking_creator', 'booking_cancelled_creator', 'order_receipt',
    'new_sale_creator', 'download_ready', 'webinar_registered', 'webinar_reminder', 'new_lead_creator', 'notice', 'test'];
  for (const kind of kinds) {
    const rendered = renderEmail(row(kind, { ...booking, lead: '24h', subject: 'Hello', lines: ['One'] }), ctx());
    assert.ok(rendered.subject && rendered.html.startsWith('<!doctype html>') && rendered.text.length > 10, kind);
    assert.doesNotMatch(rendered.html, /<script>/, kind);
  }
  assert.throws(() => renderEmail(row('unknown'), ctx()), /No template/);
});

test('broadcasts: unsubscribe headers, footer link, linkified escaped body, test banner', () => {
  const unsubscribe = { pageUrl: 'https://fanatic.example/u/tok', oneClickUrl: 'https://api.example/functions/v1/email-unsubscribe?token=tok' };
  const broadcast = { subject: 'New dates', body: 'Hi all,\n\nSee https://maya.example/dates. <b>bold</b>' };
  const body = buildResendBody(row('broadcast', { broadcast_id: 'b1' }), ctx({ broadcast, unsubscribe }));
  assert.equal(body.headers['List-Unsubscribe'], `<${unsubscribe.oneClickUrl}>`);
  assert.equal(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(body.html, /href="https:\/\/fanatic.example\/u\/tok"/);
  assert.match(body.html, /<a href="https:\/\/maya.example\/dates"[^>]*>https:\/\/maya.example\/dates<\/a>\./);
  assert.match(body.html, /&lt;b&gt;bold&lt;\/b&gt;/);
  assert.match(body.text, /Unsubscribe: https:\/\/fanatic.example\/u\/tok/);
  assert.equal(body.reply_to, 'maya@creator.example');
  const testBody = buildResendBody(row('broadcast', { broadcast_id: 'b1', is_test: true }), ctx({ broadcast, unsubscribe }));
  assert.equal(testBody.subject, '[Test] New dates');
  assert.throws(() => buildResendBody(row('broadcast', { broadcast_id: 'b1' }), ctx({ broadcast })), /missing_unsubscribe/);
});

test('linkify cannot break out of the href', () => {
  const unsubscribe = { pageUrl: 'https://fanatic.example/u/tok', oneClickUrl: 'https://fanatic.example/x' };
  const body = buildResendBody(row('broadcast', {}), ctx({ unsubscribe, broadcast: { subject: 's', body: 'https://a.example/"onmouseover="alert(1)' } }));
  assert.doesNotMatch(body.html, /href="[^"]*"onmouseover/);
  assert.doesNotMatch(body.html, /" onmouseover=|"onmouseover="/);
});

test('notices: app-relative CTA, no protocol-relative links, reply-to only when asked', () => {
  const notice = { subject: 'Your payout', heading: 'Paid', lines: ['Line <1>'], cta_label: 'Open', cta_url: '/payouts' };
  const body = buildResendBody(row('notice', notice), ctx());
  assert.match(body.text, /Open: https:\/\/fanatic.example\/payouts/);
  assert.equal(body.reply_to, undefined);
  assert.match(body.html, /Line &lt;1&gt;/);
  for (const cta_url of ['//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
    const evil = buildResendBody(row('notice', { ...notice, cta_url }), ctx());
    assert.doesNotMatch(evil.html, /evil|javascript/, cta_url);
  }
  const long = renderEmail(row('notice', { ...notice, lines: ['a'.repeat(12000)] }), ctx());
  assert.match(long.text, /a{10000}/);
  assert.doesNotMatch(long.text, /a{10001}/);
  assert.equal(buildResendBody(row('notice', { ...notice, reply_to_creator: true }), ctx()).reply_to, 'maya@creator.example');
});

test('invalid recipients and senders are refused', () => {
  assert.throws(() => buildResendBody(row('test', {}, { to_email: 'erased@invalid' }), ctx()), /invalid_recipient/);
  assert.throws(() => buildResendBody(row('test'), ctx({ fromAddress: 'nope' })), /invalid_from/);
});

test('ics folds long lines and escapes text', () => {
  const ics = buildIcs({ uid: 'u1', start: '2030-01-01T10:00:00Z', end: '2030-01-01T11:00:00Z', title: 'A, b; c\nd', description: 'x'.repeat(200), stamp: '2030-01-01T00:00:00Z' });
  assert.match(ics, /SUMMARY:A\\, b\\; c\\nd/);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
});

test('unsubscribe tokens: round trip, tamper and wrong-secret rejection', async () => {
  const token = await createUnsubscribeToken(SECRET, CREATOR_ID, ' Fan@Example.com ');
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await verifyUnsubscribeToken(SECRET, token), { creatorId: CREATOR_ID, email: 'fan@example.com' });
  assert.equal(await verifyUnsubscribeToken('y'.repeat(40), token), null);
  const [data, signature] = token.split('.');
  const forged = Buffer.from(`${CREATOR_ID}|victim@example.com`).toString('base64url');
  assert.equal(await verifyUnsubscribeToken(SECRET, `${forged}.${signature}`), null);
  const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  assert.equal(await verifyUnsubscribeToken(SECRET, `${data}.${flipped}`), null);
  assert.equal(await verifyUnsubscribeToken(SECRET, 'garbage'), null);
  assert.equal(await verifyUnsubscribeToken('', token), null);
  assert.deepEqual(resolveRoute(`/u/${token}`), { name: 'unsubscribe', token });
  assert.equal(resolveRoute('/u/short.x').name, 'not-found');
});

test('constant-time compare and config parsing', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'abcd'), false);
  assert.equal(timingSafeEqual('', 'a'), false);
  assert.equal(parseFromAddress('Fanatic <Mail@Send.Example.com>'), 'mail@send.example.com');
  assert.equal(parseFromAddress('nope'), '');
  const env = { RESEND_API_KEY: 're_x', EMAIL_FROM: 'mail@send.example.com', APP_URL: 'https://app.example/', EMAIL_UNSUBSCRIBE_SECRET: SECRET, SUPABASE_URL: 'https://p.supabase.co' };
  const ok = readEmailConfig((name) => env[name]);
  assert.equal(ok.config.appUrl, 'https://app.example');
  assert.equal(ok.config.functionsUrl, 'https://p.supabase.co/functions/v1');
  const missing = readEmailConfig((name) => (name === 'RESEND_API_KEY' ? undefined : env[name]));
  assert.equal(missing.config, null);
  assert.deepEqual(missing.missing, ['RESEND_API_KEY']);
  assert.match(readEmailConfig((name) => (name === 'EMAIL_UNSUBSCRIBE_SECRET' ? 'short' : env[name])).missing[0], /at least 32/);
});

test('Resend client: idempotency key and outcome mapping', async () => {
  const calls = [];
  const reply = (status, json) => async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  assert.deepEqual(await sendWithResend('re_key', { a: 1 }, 'row-1', reply(200, { id: 'em_1' })), { ok: true, id: 'em_1' });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'row-1');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer re_key');
  assert.deepEqual(await sendWithResend('k', {}, 'r', reply(429, { name: 'rate_limit_exceeded' })), { ok: false, retry: true, stop: true, code: 'resend_429_rate_limit_exceeded' });
  assert.deepEqual(await sendWithResend('k', {}, 'r', reply(403, { name: 'validation_error' })), { ok: false, retry: true, stop: true, code: 'resend_403_validation_error' });
  assert.deepEqual(await sendWithResend('k', {}, 'r', reply(422, { name: 'validation_error' })), { ok: false, retry: false, stop: false, code: 'resend_422_validation_error' });
  assert.equal((await sendWithResend('k', {}, 'r', reply(409, { name: 'concurrent_idempotent_requests' }))).retry, true);
  assert.equal((await sendWithResend('k', {}, 'r', reply(409, { name: 'invalid_idempotent_request' }))).retry, false);
  assert.equal((await sendWithResend('k', {}, 'r', reply(502, {}))).retry, true);
  assert.deepEqual(await sendWithResend('k', {}, 'r', async () => { throw new Error('down'); }), { ok: false, retry: true, stop: false, code: 'resend_network' });
});

test('order receipt lists add-ons and charges the checkout total', () => {
  const email = renderEmail(row('order_receipt', { title: 'Main', block_type: 'download', amount_paise: 49900, total_paise: 59800, extras: [{ title: 'Add-on <b>', amount_paise: 9900 }], manage_token: 'a'.repeat(64) }), ctx());
  assert.match(email.subject, /598/);
  assert.match(email.text, /Also included: Add-on <b> \(₹99\)/);
  assert.match(email.html, /Add-on &lt;b&gt;/);
  assert.doesNotMatch(email.html, /Add-on <b>/);
});
