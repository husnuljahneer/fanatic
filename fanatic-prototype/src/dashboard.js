// Analytics rows are bucketed by the creator's timezone (event_date), so "today" must be too.
function todayInZone(now, timeZone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now).map(({ type, value }) => [type, value]));
    return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
}

export function summarizeStorefrontAnalytics(rows, days = 30, now = new Date(), timeZone = 'UTC') {
  const today = todayInZone(now, timeZone);
  const daily = Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - days + index + 1);
    return {
      date: date.toISOString().slice(0, 10),
      pageViews: 0,
      landingPageViews: 0,
      clicks: 0,
      signups: 0,
      purchases: 0,
    };
  });
  const byDate = new Map(daily.map((day) => [day.date, day]));
  const contentClicks = new Map();
  const socialClicks = new Map();
  const landingPageClicks = new Map();
  const sources = new Map();
  let pageViews = 0;
  let landingPageViews = 0;
  let totalContentClicks = 0;
  let totalSocialClicks = 0;
  let totalLandingPageClicks = 0;
  let leadSubmissions = 0;
  let downloads = 0;
  let webinarRegistrations = 0;
  let purchases = 0;

  for (const row of rows) {
    const day = byDate.get(row.event_date);
    if (!day) continue;
    const count = Math.max(0, Number(row.event_count) || 0);
    if (row.event_type === 'page_view') {
      pageViews += count;
      day.pageViews += count;
      const source = row.source?.trim() || 'Direct / unknown';
      sources.set(source, (sources.get(source) || 0) + count);
    } else if (row.event_type === 'landing_page_view') {
      landingPageViews += count;
      day.landingPageViews += count;
      const source = row.source?.trim() || 'Direct / unknown';
      sources.set(source, (sources.get(source) || 0) + count);
    } else if (row.event_type === 'content_click') {
      totalContentClicks += count;
      contentClicks.set(row.block_id, (contentClicks.get(row.block_id) || 0) + count);
      day.clicks += count;
    } else if (row.event_type === 'social_click') {
      totalSocialClicks += count;
      socialClicks.set(row.block_id, (socialClicks.get(row.block_id) || 0) + count);
      day.clicks += count;
    } else if (row.event_type === 'landing_page_click') {
      totalLandingPageClicks += count;
      landingPageClicks.set(row.block_id, (landingPageClicks.get(row.block_id) || 0) + count);
      day.clicks += count;
    } else if (row.event_type === 'lead_submit') {
      leadSubmissions += count;
      day.signups += count;
    } else if (row.event_type === 'download') {
      downloads += count;
    } else if (row.event_type === 'webinar_registration') {
      webinarRegistrations += count;
      day.signups += count;
    } else if (row.event_type === 'purchase') {
      purchases += count;
      day.purchases += count;
    }
  }

  const rank = (counts) => [...counts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((left, right) => right.count - left.count);

  return {
    pageViews,
    landingPageViews,
    contentClicks: totalContentClicks,
    socialClicks: totalSocialClicks,
    landingPageClicks: totalLandingPageClicks,
    leadSubmissions,
    downloads,
    webinarRegistrations,
    purchases,
    daily,
    contentRanks: rank(contentClicks),
    socialRanks: rank(socialClicks),
    landingPageRanks: rank(landingPageClicks),
    sourceRanks: rank(sources),
  };
}

// Quote every cell and neutralise spreadsheet formulas (CWE-1236): visitor-supplied
// names such as "=HYPERLINK(...)" must open as text, not execute.
export function escapeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function formatCustomersCsv(customers) {
  const escape = escapeCsvCell;
  const rows = [
    ['Name', 'Email', 'Bookings', 'Upcoming bookings', 'Last appointment'],
    ...customers.map((customer) => [
      customer.customer_name,
      customer.customer_email,
      customer.appointment_count,
      customer.upcoming_count,
      customer.last_appointment,
    ]),
  ];
  return rows.map((row) => row.map(escape).join(',')).join('\r\n');
}

export function formatLeadsCsv(leads) {
  const escape = escapeCsvCell;
  const rows = [
    ['Name', 'Email', 'Signup source', 'Marketing consent', 'Captured at'],
    ...leads.map((lead) => [
      lead.customer_name,
      lead.customer_email,
      lead.source_title,
      lead.marketing_consent ? 'Yes' : 'No',
      lead.created_at,
    ]),
  ];
  return rows.map((row) => row.map(escape).join(',')).join('\r\n');
}

export function formatWebinarRegistrationsCsv(registrations) {
  const escape = escapeCsvCell;
  const rows = [
    ['Name', 'Email', 'Webinar', 'Starts at', 'Marketing consent', 'Registered at'],
    ...registrations.map((registration) => [
      registration.customer_name,
      registration.customer_email,
      registration.webinar_title,
      registration.starts_at,
      registration.marketing_consent ? 'Yes' : 'No',
      registration.created_at,
    ]),
  ];
  return rows.map((row) => row.map(escape).join(',')).join('\r\n');
}

const toCsv = (rows) => rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);

export function formatContactsCsv(contacts) {
  return toCsv([
    ['Name', 'Email', 'Sources', 'Bookings', 'Downloads', 'Webinars', 'Purchases', 'Spent (INR)', 'Marketing consent', 'Tags', 'Note', 'First seen', 'Last seen'],
    ...contacts.map((contact) => [
      contact.name,
      contact.email,
      (contact.sources || []).join(' '),
      contact.booking_count,
      contact.download_count,
      contact.webinar_count,
      contact.purchase_count ?? 0,
      rupees(contact.spent_paise),
      contact.marketing_consent ? 'Yes' : 'No',
      (contact.tags || []).join(' '),
      contact.note || '',
      contact.first_seen,
      contact.last_seen,
    ]),
  ]);
}

export function formatOrdersCsv(orders) {
  return toCsv([
    ['Order ID', 'Date', 'Offer', 'Type', 'Customer', 'Email', 'Status', 'Amount (INR)', 'Platform fee (INR)', 'Your share (INR)', 'Refunded (INR)', 'Razorpay payment ID'],
    ...orders.map((order) => [
      order.id,
      order.paid_at || order.created_at,
      order.title,
      order.block_type,
      order.customer_name,
      order.customer_email,
      order.status,
      rupees(order.amount_paise),
      rupees(order.platform_fee_paise),
      rupees(order.creator_amount_paise),
      rupees(order.refunded_paise),
      order.razorpay_payment_id || '',
    ]),
  ]);
}

export function formatDailyInsightsCsv(daily) {
  return toCsv([
    ['Date', 'Page views', 'Landing page views', 'Clicks', 'Purchases'],
    ...daily.map((day) => [day.date, day.pageViews, day.landingPageViews, day.clicks, day.purchases ?? 0]),
  ]);
}

// ---------------------------------------------------------------------------
// Dashboard: periods, deltas, traffic sources, activity.
// ---------------------------------------------------------------------------

// Calendar day (YYYY-MM-DD) of a timestamp in the creator's timezone.
export function dayKey(value, timeZone = 'UTC') {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(date).map(({ type, value: part }) => [type, part]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

// One { date, value } per day for the last `days` days, ending today in `timeZone`.
export function bucketDaily(items, { days, now = new Date(), timeZone = 'UTC', dateOf, weight = () => 1 }) {
  const today = todayInZone(now, timeZone);
  const series = Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - days + index + 1);
    return { date: date.toISOString().slice(0, 10), value: 0 };
  });
  const byDate = new Map(series.map((day) => [day.date, day]));
  for (const item of items || []) {
    const day = byDate.get(dayKey(dateOf(item), timeZone));
    if (day) day.value += Number(weight(item)) || 0;
  }
  return series;
}

// Split a 2×days series into the current period and the one before it.
export function splitPeriods(series, days) {
  return { current: series.slice(-days), previous: series.slice(-2 * days, -days) };
}

export const sumValues = (series) => series.reduce((total, point) => total + point.value, 0);

// Percent change vs the previous period; null when there is nothing to compare against.
export function percentChange(current, previous) {
  if (!previous) return current ? null : 0;
  return ((current - previous) / previous) * 100;
}

// Round axis ticks: 0 and steps of 1, 2, 2.5 or 5 × 10^n.
export function niceTicks(max, count = 4) {
  const top = Math.max(Number(max) || 0, count);
  const raw = top / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw);
  const ticks = [];
  for (let value = 0; value <= top + step * 0.001; value += step) ticks.push(Math.round(value * 100) / 100);
  if (ticks.at(-1) < top) ticks.push(Math.round((ticks.at(-1) + step) * 100) / 100);
  return ticks;
}

// Referrer hosts and utm_source values collapse into the platforms creators post on.
const SOURCE_RULES = [
  ['Instagram', /(^|\.)instagram\.com$|(^|\.)instagr\.am$|^(ig|insta|instagram)([^a-z].*)?$/],
  ['TikTok', /(^|\.)tiktok\.com$|^(tt|tiktok)([^a-z].*)?$/],
  ['YouTube', /(^|\.)youtube\.com$|(^|\.)youtu\.be$|^(yt|youtube)([^a-z].*)?$/],
  ['X', /(^|\.)x\.com$|(^|\.)twitter\.com$|^t\.co$|^(x|twitter)([^a-z].*)?$/],
  ['Facebook', /(^|\.)facebook\.com$|(^|\.)fb\.(com|me)$|^(fb|facebook)([^a-z].*)?$/],
  ['Threads', /(^|\.)threads\.(net|com)$|^threads([^a-z].*)?$/],
  ['WhatsApp', /(^|\.)whatsapp\.com$|^wa\.me$|^(wa|whatsapp)([^a-z].*)?$/],
  ['Telegram', /^t\.me$|(^|\.)telegram\.(me|org)$|^(tg|telegram)([^a-z].*)?$/],
  ['LinkedIn', /(^|\.)linkedin\.com$|^lnkd\.in$|^linkedin([^a-z].*)?$/],
  ['Google', /(^|\.)google\.[a-z.]+$|^google([^a-z].*)?$/],
];

export const DIRECT_SOURCE = 'Direct';

export function normalizeSource(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/^www\./, '');
  if (!value || value === 'direct / unknown' || value === 'direct') return DIRECT_SOURCE;
  return SOURCE_RULES.find(([, pattern]) => pattern.test(value))?.[0] || value;
}

// [{ id: rawSource, count }] -> [{ source, count, share }], merged by platform.
export function groupSources(ranks) {
  const totals = new Map();
  for (const { id, count } of ranks || []) {
    const source = normalizeSource(id);
    totals.set(source, (totals.get(source) || 0) + (Number(count) || 0));
  }
  const total = [...totals.values()].reduce((sum, count) => sum + count, 0);
  return [...totals.entries()]
    .map(([source, count]) => ({ source, count, share: total ? count / total : 0 }))
    .sort((left, right) => right.count - left.count || left.source.localeCompare(right.source));
}

// Link that reports its platform in Traffic sources, e.g. /s/name?utm_source=instagram.
export function trackedLink(baseUrl, source) {
  const url = new URL(baseUrl);
  url.searchParams.set('utm_source', source);
  return url.toString();
}

const net = (order) => Math.max(0, (Number(order.amount_paise) || 0) - (Number(order.refunded_paise) || 0));
export const orderNetPaise = net;

// Newest-first feed of sales, bookings and sign-ups.
export function buildActivity({ orders = [], appointments = [], leads = [], registrations = [], titles = new Map() }, limit = 12) {
  const items = [
    ...orders.filter((order) => order.status !== 'created' && order.status !== 'failed').map((order) => ({
      id: `order:${order.id}`, type: 'sale', at: order.paid_at || order.created_at, name: order.customer_name, title: order.title, amountPaise: net(order), status: order.status,
    })),
    ...appointments.filter((item) => item.status === 'confirmed').map((item) => ({
      id: `booking:${item.id}`, type: 'booking', at: item.created_at, name: item.customer_name, title: item.title || titles.get(item.block_id) || 'a call', startsAt: item.starts_at,
    })),
    ...leads.map((lead) => ({ id: `lead:${lead.id}`, type: 'lead', at: lead.created_at, name: lead.customer_name, title: titles.get(lead.block_id) || 'a download' })),
    ...registrations.map((item) => ({ id: `webinar:${item.id}`, type: 'webinar', at: item.created_at, name: item.customer_name, title: titles.get(item.block_id) || 'a webinar' })),
  ].filter((item) => item.at && !Number.isNaN(new Date(item.at).getTime()));
  return items.sort((left, right) => new Date(right.at) - new Date(left.at)).slice(0, limit);
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// The Monday-first week containing `now` in `timeZone`, from a { date, value } daily series.
// Days after today have value null (not 0) so a chart can stop the line at today.
export function weekSeries(daily, { now = new Date(), timeZone = 'UTC' } = {}) {
  const values = new Map((daily || []).map((day) => [day.date, Number(day.value) || 0]));
  const today = todayInZone(now, timeZone);
  const todayKey = today.toISOString().slice(0, 10);
  const offset = (today.getUTCDay() + 6) % 7;
  const keyAt = (delta) => new Date(today.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
  const days = WEEKDAYS.map((label, index) => {
    const date = keyAt(index - offset);
    return { date, label, value: date <= todayKey ? values.get(date) || 0 : null, previous: values.get(keyAt(index - offset - 7)) || 0, isToday: date === todayKey };
  });
  return { days, todayIndex: offset };
}

const ACTIVITY_LABELS = { sale: 'Purchase', booking: 'Booking', lead: 'Download', webinar: 'Webinar' };

export function formatActivityCsv(items) {
  return toCsv([
    ['Date', 'Customer', 'Type', 'Offer', 'Status', 'Amount (INR)'],
    ...items.map((item) => [item.at, item.name, ACTIVITY_LABELS[item.type] || item.type, item.title, item.status || '', item.type === 'sale' ? rupees(item.amountPaise) : '']),
  ]);
}
