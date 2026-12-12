import assert from 'node:assert/strict';
import test from 'node:test';
import { formatActivityCsv, weekSeries, formatCustomersCsv, formatLeadsCsv, formatWebinarRegistrationsCsv, summarizeStorefrontAnalytics } from '../src/dashboard.js';

test('summarizes page views and content/social clicks over the selected date range', () => {
  const now = new Date('2026-07-12T16:00:00.000Z');
  const result = summarizeStorefrontAnalytics([
    { event_type: 'page_view', block_id: '', event_date: '2026-07-12', event_count: 12 },
    { event_type: 'content_click', block_id: 'booking', event_date: '2026-07-12', event_count: 3 },
    { event_type: 'social_click', block_id: 'instagram', event_date: '2026-07-11', event_count: 4 },
    { event_type: 'landing_page_view', block_id: 'summer-guide', event_date: '2026-07-12', event_count: 7, source: 'newsletter' },
    { event_type: 'landing_page_click', block_id: 'summer-guide', event_date: '2026-07-12', event_count: 2 },
    { event_type: 'lead_submit', block_id: 'resource', event_date: '2026-07-12', event_count: 3 },
    { event_type: 'download', block_id: 'resource', event_date: '2026-07-12', event_count: 5 },
    { event_type: 'webinar_registration', block_id: 'session', event_date: '2026-07-12', event_count: 4 },
    { event_type: 'page_view', block_id: '', event_date: '2026-06-01', event_count: 50 },
  ], 7, now);

  assert.equal(result.pageViews, 12);
  assert.equal(result.landingPageViews, 7);
  assert.equal(result.contentClicks, 3);
  assert.equal(result.socialClicks, 4);
  assert.equal(result.landingPageClicks, 2);
  assert.equal(result.leadSubmissions, 3);
  assert.equal(result.downloads, 5);
  assert.equal(result.webinarRegistrations, 4);
  assert.equal(result.daily.length, 7);
  assert.equal(result.daily.at(-1).date, '2026-07-12');
  assert.equal(result.daily.at(-1).pageViews, 12);
  assert.deepEqual(result.contentRanks, [{ id: 'booking', count: 3 }]);
  assert.deepEqual(result.socialRanks, [{ id: 'instagram', count: 4 }]);
  assert.deepEqual(result.landingPageRanks, [{ id: 'summer-guide', count: 2 }]);
  assert.deepEqual(result.sourceRanks, [{ id: 'Direct / unknown', count: 12 }, { id: 'newsletter', count: 7 }]);
});

test('quotes customer values when building a CSV export', () => {
  const csv = formatCustomersCsv([{
    customer_name: 'Mira "M" Shah',
    customer_email: 'mira@example.com',
    appointment_count: 2,
    upcoming_count: 1,
    last_appointment: '2026-07-12T10:00:00.000Z',
  }]);

  assert.match(csv, /"Mira ""M"" Shah"/);
  assert.match(csv, /"mira@example\.com","2","1"/);
});

test('exports lead and webinar contact data with spreadsheet-safe quoting', () => {
  const leadsCsv = formatLeadsCsv([{
    customer_name: 'Nina "N" Park',
    customer_email: 'nina@example.com',
    source_title: 'Download: Field guide',
    marketing_consent: false,
    created_at: '2026-07-12T10:00:00.000Z',
  }]);
  const webinarsCsv = formatWebinarRegistrationsCsv([{
    customer_name: 'Mira Shah',
    customer_email: 'mira@example.com',
    webinar_title: 'Open studio',
    starts_at: '2026-07-20T10:00:00.000Z',
    marketing_consent: true,
    created_at: '2026-07-12T10:00:00.000Z',
  }]);

  assert.match(leadsCsv, /"Nina ""N"" Park"/);
  assert.match(leadsCsv, /"Download: Field guide"/);
  assert.match(leadsCsv, /"No","2026-07-12/);
  assert.match(webinarsCsv, /"Open studio","2026-07-20/);
  assert.match(webinarsCsv, /"Yes"/);
});

test('neutralises spreadsheet formulas in CSV exports', async () => {
  const { escapeCsvCell } = await import('../src/dashboard.js');
  assert.equal(escapeCsvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  for (const prefix of ['+', '-', '@', '\t', '\r']) assert.ok(escapeCsvCell(`${prefix}cmd`).startsWith(`"'${prefix}`));
  assert.equal(escapeCsvCell('Maya Sen'), '"Maya Sen"');
  assert.equal(escapeCsvCell(3), '"3"');
  assert.equal(escapeCsvCell(null), '""');
  const csv = formatLeadsCsv([{ customer_name: '=cmd|calc', customer_email: 'a@b.co', source_title: 'Guide', marketing_consent: false, created_at: '2026-12-12' }]);
  assert.ok(csv.includes(`"'=cmd|calc"`));
});

import { bucketDaily, buildActivity, dayKey, groupSources, niceTicks, normalizeSource, percentChange, splitPeriods, sumValues, trackedLink } from '../src/dashboard.js';

test('dashboard: sources collapse into creator platforms', () => {
  assert.equal(normalizeSource('l.instagram.com'), 'Instagram');
  assert.equal(normalizeSource('instagram'), 'Instagram');
  assert.equal(normalizeSource('IG_story'), 'Instagram');
  assert.equal(normalizeSource('m.youtube.com'), 'YouTube');
  assert.equal(normalizeSource('youtu.be'), 'YouTube');
  assert.equal(normalizeSource('vm.tiktok.com'), 'TikTok');
  assert.equal(normalizeSource('t.co'), 'X');
  assert.equal(normalizeSource('wa.me'), 'WhatsApp');
  assert.equal(normalizeSource('google.co.in'), 'Google');
  assert.equal(normalizeSource(''), 'Direct');
  assert.equal(normalizeSource('Direct / unknown'), 'Direct');
  assert.equal(normalizeSource('newsletter.example.com'), 'newsletter.example.com');
  assert.equal(normalizeSource('igloo.com'), 'igloo.com');
  const grouped = groupSources([{ id: 'instagram.com', count: 3 }, { id: 'instagram', count: 1 }, { id: '', count: 4 }]);
  assert.deepEqual(grouped.map((item) => [item.source, item.count, item.share]), [['Direct', 4, 0.5], ['Instagram', 4, 0.5]]);
});

test('dashboard: daily buckets follow the creator timezone', () => {
  const now = new Date('2026-07-12T20:00:00Z'); // 13 Jul 01:30 in Kolkata
  assert.equal(dayKey('2026-07-12T19:00:00Z', 'Asia/Kolkata'), '2026-07-13');
  const series = bucketDaily([
    { at: '2026-07-12T19:00:00Z', paise: 50000 },
    { at: '2026-07-12T10:00:00Z', paise: 20000 },
    { at: '2026-06-01T10:00:00Z', paise: 99900 },
  ], { days: 4, now, timeZone: 'Asia/Kolkata', dateOf: (item) => item.at, weight: (item) => item.paise });
  assert.deepEqual(series.map((day) => day.date), ['2026-07-10', '2026-07-11', '2026-07-12', '2026-07-13']);
  assert.deepEqual(series.map((day) => day.value), [0, 0, 20000, 50000]);
  // Without a weight each item counts once (regression: an option named valueOf resolved to Object.prototype.valueOf).
  const counts = bucketDaily([{ at: '2026-07-12T10:00:00Z' }, { at: '2026-07-12T11:00:00Z' }], { days: 2, now, timeZone: 'Asia/Kolkata', dateOf: (item) => item.at });
  assert.deepEqual(counts.map((day) => day.value), [2, 0]);
  const { current, previous } = splitPeriods(series, 2);
  assert.equal(sumValues(current), 70000);
  assert.equal(sumValues(previous), 0);
});

test('dashboard: deltas and axis ticks', () => {
  assert.equal(percentChange(15, 10), 50);
  assert.equal(percentChange(0, 0), 0);
  assert.equal(percentChange(5, 0), null);
  assert.deepEqual(niceTicks(0), [0, 1, 2, 3, 4]);
  assert.deepEqual(niceTicks(37), [0, 10, 20, 30, 40]);
  assert.deepEqual(niceTicks(1240), [0, 500, 1000, 1500]);
});

test('dashboard: tracked links and activity feed', () => {
  assert.equal(trackedLink('https://fanatic.page/s/asha', 'instagram'), 'https://fanatic.page/s/asha?utm_source=instagram');
  const feed = buildActivity({
    orders: [{ id: 'o1', status: 'paid', paid_at: '2026-07-10T10:00:00Z', created_at: '2026-07-10T09:59:00Z', customer_name: 'Ravi', title: 'Guide', amount_paise: 49900, refunded_paise: 0 },
      { id: 'o2', status: 'created', created_at: '2026-07-11T10:00:00Z', customer_name: 'Ghost', title: 'Guide', amount_paise: 49900 }],
    appointments: [{ id: 'a1', status: 'confirmed', created_at: '2026-07-11T08:00:00Z', customer_name: 'Mira', title: '1:1 call', starts_at: '2026-07-15T10:00:00Z' },
      { id: 'a2', status: 'cancelled', created_at: '2026-07-12T08:00:00Z', customer_name: 'Old', title: 'Call' }],
    leads: [{ id: 'l1', block_id: 'b1', created_at: '2026-07-09T08:00:00Z', customer_name: 'Sam' }],
    titles: new Map([['b1', 'Free checklist']]),
  });
  assert.deepEqual(feed.map((item) => item.id), ['booking:a1', 'order:o1', 'lead:l1']);
  assert.equal(feed[1].amountPaise, 49900);
  assert.equal(feed[2].title, 'Free checklist');
});

test('dashboard: Monday-first week in the creator timezone', () => {
  // Thursday 2026-12-10 21:00 UTC is already Friday 2026-12-11 in Kolkata.
  const now = new Date('2026-12-10T21:00:00Z');
  const daily = [
    { date: '2026-12-01', value: 4 }, // previous Tuesday
    { date: '2026-12-07', value: 3 }, // this Monday
    { date: '2026-12-11', value: 9 }, // this Friday (today in Kolkata)
    { date: '2026-12-12', value: 99 }, // tomorrow: must not show
  ];
  const kolkata = weekSeries(daily, { now, timeZone: 'Asia/Kolkata' });
  assert.equal(kolkata.todayIndex, 4);
  assert.deepEqual(kolkata.days.map((day) => day.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(kolkata.days[0].date, '2026-12-07');
  assert.equal(kolkata.days[0].value, 3);
  assert.equal(kolkata.days[1].previous, 4);
  assert.equal(kolkata.days[4].value, 9);
  assert.equal(kolkata.days[4].isToday, true);
  assert.equal(kolkata.days[5].value, null);
  assert.equal(weekSeries(daily, { now, timeZone: 'UTC' }).todayIndex, 3);
  // Sunday maps to the end of the week, not the start.
  assert.equal(weekSeries([], { now: new Date('2026-12-13T12:00:00Z') }).todayIndex, 6);
});

test('dashboard: activity CSV escapes formulas and only prices sales', () => {
  const csv = formatActivityCsv([
    { at: '2026-12-10T10:00:00Z', name: '=HYPERLINK("x")', type: 'sale', title: 'Guide', status: 'paid', amountPaise: 49900 },
    { at: '2026-12-09T10:00:00Z', name: 'Ravi', type: 'lead', title: 'Free kit' },
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /"'=HYPERLINK\(""x""\)"/);
  assert.match(lines[1], /"Purchase","Guide","paid","499.00"$/);
  assert.match(lines[2], /"Download","Free kit","",""$/);
});
