import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCustomersCsv, formatLeadsCsv, formatWebinarRegistrationsCsv, summarizeStorefrontAnalytics } from '../src/dashboard.js';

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
