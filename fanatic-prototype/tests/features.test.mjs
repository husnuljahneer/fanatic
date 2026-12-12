import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAvailability, validateAvailability } from '../src/appointments.js';
import { formatContactsCsv, formatOrdersCsv, summarizeStorefrontAnalytics } from '../src/dashboard.js';
import { formatINR, priceToPaise, socialUrlMatchesPlatform, validateCreatorPage } from '../src/storefront.js';

const WEEK = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, enabled: true, start: '09:00', end: '17:00' }));

test('prices convert to integer paise without float drift', () => {
  assert.equal(priceToPaise('499'), 49900);
  assert.equal(priceToPaise('499.5'), 49950);
  assert.equal(priceToPaise('0.29'), 29);
  assert.equal(priceToPaise('19.99'), 1999);
  assert.equal(priceToPaise('1.234'), null);
  assert.equal(priceToPaise('-5'), null);
  assert.equal(priceToPaise('1e3'), null);
  assert.equal(priceToPaise(''), null);
});

test('formats INR in the Indian grouping', () => {
  assert.equal(formatINR(12345600), '₹1,23,456');
  assert.equal(formatINR('499.50'), '₹499.50');
  assert.equal(formatINR('abc'), '');
});

test('social links must match the platform host', () => {
  assert.equal(socialUrlMatchesPlatform('Instagram', 'https://www.instagram.com/creator'), true);
  assert.equal(socialUrlMatchesPlatform('Instagram', 'https://instgram.com/creator'), false);
  assert.equal(socialUrlMatchesPlatform('Instagram', 'https://evilinstagram.com/x'), false);
  assert.equal(socialUrlMatchesPlatform('X', 'https://twitter.com/creator'), true);
  assert.equal(socialUrlMatchesPlatform('Substack', 'https://creator.substack.com'), true);
  assert.equal(socialUrlMatchesPlatform('WhatsApp', 'https://wa.me/919876543210'), true);
  assert.equal(socialUrlMatchesPlatform('Website', 'https://anything.example'), true);
});

test('publish validation rejects mistyped social hosts', () => {
  const message = validateCreatorPage([], [{ id: 's', platform: 'Instagram', url: 'https://instgram.com/me' }]);
  assert.match(message, /doesn’t point to Instagram/);
});

test('paid native offers need active payouts and a real price', () => {
  const booking = { id: 'b', type: 'booking', title: 'Call', active: true, access: 'paid', price: '499', availability: { timezone: 'Asia/Kolkata', durationMinutes: 30, weekly: WEEK } };
  assert.match(validateCreatorPage([booking], []), /Connect payouts/);
  assert.equal(validateCreatorPage([booking], [], { payoutsActive: true }), '');
  assert.match(validateCreatorPage([{ ...booking, price: '0.50' }], [], { payoutsActive: true }), /at least ₹1/);
});

test('past webinars stay publishable', () => {
  const webinar = { id: 'w', type: 'webinar', title: 'Live', active: true, access: 'free', capacity: 10, timezone: 'UTC', startsAt: '2020-01-01T10:00:00Z', meetingUrl: 'https://zoom.us/j/1' };
  assert.equal(validateCreatorPage([webinar], []), '');
  assert.match(validateCreatorPage([{ ...webinar, replayUrl: 'not a url' }], []), /replay link/);
});

test('availability keeps advanced settings and does not snap a half-typed timezone', () => {
  const value = normalizeAvailability({ timezone: 'Asia/Kol', durationMinutes: 90, bufferMinutes: 15, minNoticeMinutes: 1440, maxPerDay: 4, windowDays: 30, blockedDates: ['2030-01-02', 'bad', '2030-01-01', '2030-01-02'], weekly: WEEK });
  assert.equal(value.timezone, 'Asia/Kol');
  assert.equal(value.durationMinutes, 90);
  assert.equal(value.bufferMinutes, 15);
  assert.equal(value.minNoticeMinutes, 1440);
  assert.equal(value.maxPerDay, 4);
  assert.equal(value.windowDays, 30);
  assert.deepEqual(value.blockedDates, ['2030-01-01', '2030-01-02']);
  assert.match(validateAvailability(value), /valid timezone/);
  assert.equal(validateAvailability({ ...value, timezone: 'Asia/Kolkata' }), '');
});

test('availability clamps out-of-range numbers to safe defaults', () => {
  const value = normalizeAvailability({ timezone: 'UTC', durationMinutes: 7, bufferMinutes: 999, windowDays: 0, maxPerDay: -1, weekly: WEEK });
  assert.equal(value.durationMinutes, 30);
  assert.equal(value.bufferMinutes, 0);
  assert.equal(value.windowDays, 14);
  assert.equal(value.maxPerDay, 0);
});

test('insights bucket days in the creator timezone', () => {
  // 20:00 UTC on Jan 10 is already Jan 11 in India.
  const now = new Date('2030-01-10T20:00:00Z');
  const rows = [{ event_type: 'page_view', block_id: null, event_date: '2030-01-11', event_count: 3, source: '' }];
  assert.equal(summarizeStorefrontAnalytics(rows, 7, now, 'Asia/Kolkata').pageViews, 3);
  assert.equal(summarizeStorefrontAnalytics(rows, 7, now, 'UTC').pageViews, 0);
});

test('order and contact CSVs neutralise formulas and show rupees', () => {
  const orders = formatOrdersCsv([{ id: 'o1', paid_at: '2030-01-01', title: '=HYPERLINK("x")', block_type: 'download', customer_name: 'A', customer_email: 'a@x.com', status: 'paid', amount_paise: 49950, platform_fee_paise: 2497, creator_amount_paise: 47453, refunded_paise: 0, razorpay_payment_id: 'pay_1' }]);
  assert.match(orders, /"'=HYPERLINK\(""x""\)"/);
  assert.match(orders, /"499\.50","24\.97","474\.53","0\.00"/);
  const contacts = formatContactsCsv([{ name: '+cmd', email: 'b@x.com', sources: ['booking'], booking_count: 1, download_count: 0, webinar_count: 0, purchase_count: 0, spent_paise: 0, marketing_consent: false, tags: ['vip'], note: '', first_seen: 't', last_seen: 't' }]);
  assert.match(contacts, /"'\+cmd"/);
});
