export function summarizeStorefrontAnalytics(rows, days = 30, now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daily = Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - days + index + 1);
    return {
      date: date.toISOString().slice(0, 10),
      pageViews: 0,
      landingPageViews: 0,
      clicks: 0,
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
    } else if (row.event_type === 'download') {
      downloads += count;
    } else if (row.event_type === 'webinar_registration') {
      webinarRegistrations += count;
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
    daily,
    contentRanks: rank(contentClicks),
    socialRanks: rank(socialClicks),
    landingPageRanks: rank(landingPageClicks),
    sourceRanks: rank(sources),
  };
}

export function formatCustomersCsv(customers) {
  const escape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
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
  const escape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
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
  const escape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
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
