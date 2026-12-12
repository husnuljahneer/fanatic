import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { NATIVE_PAID_TYPES, formatINR, isStructureBlock, normalizeWebUrl } from './storefront.js';
import { getBrowserTimezone, isValidTimezone, listTimezones } from './appointments.js';
import { DIRECT_SOURCE, bucketDaily, dayKey, formatActivityCsv, formatContactsCsv, formatDailyInsightsCsv, formatOrdersCsv, formatWebinarRegistrationsCsv, groupSources, normalizeSource, orderNetPaise, percentChange, splitPeriods, sumValues, summarizeStorefrontAnalytics, weekSeries } from './dashboard.js';
import { SOCIAL_ICONS, SocialIcon, isWebinarEnded } from './storefront-view.jsx';
import { BarList, Burst, ChartLegend, ChartTable, Funnel, ShareBar, TrendChart, WeekChart, formatCount, formatRupees, formatTickCount, formatTickRupees } from './charts.jsx';
import { SHARE_TARGETS, ShareLinks } from './studio-chrome.jsx';
// Loads the QR code library only when Home renders a published page's share card.
const QrButton = lazy(() => import('./growth-views.jsx').then((module) => ({ default: module.QrButton })));
import { CopyButton, TimezoneSelect, copyText, downloadCsv, downloadFile, loadErrorMessage } from './ui.jsx';
import { BlockIcon, Icon } from './icons.jsx';

// Phone, tablet, or browser chrome around a live page preview.
export function DeviceFrame({ device = 'Mobile', url = '', children }) {
  const kind = String(device).toLowerCase();
  return <div className={`device-frame device-frame-${kind}`}>
    {kind === 'desktop' && <div className="browser-bar"><span className="browser-dots"><i /><i /><i /></span><span className="browser-url"><Icon name="lock" size={11} />{url}</span></div>}
    {kind === 'mobile' && <span className="device-island" />}
    <div className="device-screen">{children}</div>
  </div>;
}

// supabase-js reports non-2xx Edge Function responses as a generic error; read the function's own message.
export async function invokeFunction(supabase, name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return { data, error: null };
  let message = error.message;
  try {
    const payload = await error.context?.json?.();
    message = payload?.error || payload?.message || message;
  } catch {
    // keep the generic message
  }
  if (/Failed to send a request|non-2xx/i.test(message) && error.context?.status === 404) message = 'This feature is not deployed yet.';
  return { data: null, error: { message, status: error.context?.status } };
}

const dateFormat = (value, options = { month: 'short', day: 'numeric', year: 'numeric' }, timeZone) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { ...options, ...(timeZone ? { timeZone } : {}) }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat('en-IN', options).format(new Date(value));
  }
};

function ConfirmInline({ message, confirmLabel, busy, onConfirm, onCancel, danger = true }) {
  return <span className="confirm-inline" role="group" aria-label="Confirm action">
    <span>{message}</span>
    <button className={danger ? 'danger' : 'publish'} type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : confirmLabel}</button>
    <button className="text-button" type="button" disabled={busy} onClick={onCancel}>Keep</button>
  </span>;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

export function getSetupChecklist({ profile, blocks, design, socialLinks, payout }) {
  const contentBlocks = blocks.filter((block) => block.type !== 'hero' && !isStructureBlock(block));
  const paidOffers = blocks.filter((block) => block.active && block.access === 'paid' && NATIVE_PAID_TYPES.includes(block.type));
  return [
    { key: 'account', done: true, label: 'Create your studio', detail: 'Your account and page address are ready.' },
    { key: 'photo', done: Boolean(normalizeWebUrl(design?.avatarUrl)), label: 'Add a profile photo', detail: 'A face gets more clicks than an initial.', action: ['Add photo', 'Storefront', 'design'] },
    { key: 'content', done: contentBlocks.length > 0, label: 'Add your first offer', detail: 'A session, download, webinar, or link.', action: ['Add content', 'add'] },
    { key: 'socials', done: socialLinks.some((link) => normalizeWebUrl(link.url)), label: 'Link your socials', detail: 'Show your Instagram, TikTok or YouTube under your name.', action: ['Add socials', 'Storefront', 'content'] },
    { key: 'payouts', done: payout?.status === 'activated', optional: paidOffers.length === 0, label: 'Set up payouts', detail: 'Get paid by UPI, straight to your bank.', action: ['Set up', 'Income'] },
    { key: 'publish', done: Boolean(profile.published), label: 'Publish your page', detail: 'Go live, then put the link in your bio.', action: ['Publish', 'Storefront'] },
  ];
}

export const setupProgress = (checklist) => {
  const complete = checklist.filter((item) => item.done || item.optional).length;
  return { complete, total: checklist.length, done: complete === checklist.length };
};

const DASH_RANGES = [7, 30, 90];
const DASH_METRICS = [
  { key: 'views', label: 'Page views', empty: ['No visits yet', 'Put your page link in your Instagram, TikTok or YouTube bio to start getting visits.'] },
  { key: 'clicks', label: 'Clicks', empty: ['No clicks yet', 'Clicks on your links, offers and socials show up here.'] },
  { key: 'signups', label: 'Sign-ups', columns: true, empty: ['No sign-ups yet', 'Add a free download or a webinar to start collecting emails.'] },
  { key: 'bookings', label: 'Bookings', columns: true, empty: ['No bookings yet', 'Add a booking block so people can book a call with you.'] },
  { key: 'sales', label: 'Sales', money: true, columns: true, empty: ['No sales yet', 'Set a price on a booking, download or webinar to start selling.'] },
];

function useDashboardData(supabase, userId, days, reloadKey) {
  const [state, setState] = useState({ loading: true, loaded: false, rows: [], orders: [], analyticsError: '', ordersError: '' });
  useEffect(() => {
    if (!supabase || !userId) return undefined;
    let active = true;
    setState((current) => ({ ...current, loading: true }));
    const since = new Date(Date.now() - (2 * days + 1) * 86_400_000);
    Promise.all([
      supabase.from('creator_storefront_analytics').select('event_type,block_id,event_date,event_count,source').eq('creator_id', userId).gte('event_date', since.toISOString().slice(0, 10)).limit(20000),
      supabase.from('orders').select('id,block_id,block_type,title,status,customer_name,amount_paise,creator_amount_paise,refunded_paise,source,created_at,paid_at')
        .eq('creator_id', userId).in('status', ['paid', 'refunded', 'partially_refunded']).gte('created_at', since.toISOString())
        .order('created_at', { ascending: false }).limit(2000),
    ]).then(([analytics, orders]) => {
      if (!active) return;
      setState({
        loading: false,
        loaded: true,
        rows: analytics.error ? [] : analytics.data || [],
        orders: orders.error ? [] : orders.data || [],
        analyticsError: analytics.error ? loadErrorMessage('page analytics', analytics.error) : '',
        ordersError: orders.error ? loadErrorMessage('sales', orders.error) : '',
      });
    }).catch((error) => {
      if (!active) return;
      setState({ loading: false, loaded: true, rows: [], orders: [], analyticsError: loadErrorMessage('page analytics', error), ordersError: '' });
    });
    return () => { active = false; };
  }, [supabase, userId, days, reloadKey]);
  return state;
}

function Delta({ value, current }) {
  if (value === null) return current ? <span className="delta is-new">New</span> : null;
  if (Math.abs(value) < 0.5) return <span className="delta is-flat">No change</span>;
  const up = value > 0;
  return <span className={`delta ${up ? 'is-up' : 'is-down'}`}><Icon name={up ? 'arrow-up' : 'arrow-down'} size={12} strokeWidth={2.25} /><span className="visually-hidden">{up ? 'Up' : 'Down'}</span>{Math.abs(value) >= 100 ? Math.round(Math.abs(value)).toLocaleString('en-IN') : Math.abs(value).toFixed(Math.abs(value) < 10 ? 1 : 0)}%</span>;
}

function SourceIcon({ source }) {
  if (SOCIAL_ICONS[source]) return <span className="source-icon"><SocialIcon platform={source} size={13} /></span>;
  return <span className="source-icon"><Icon name={source === DIRECT_SOURCE ? 'link' : source === 'Google' ? 'search' : 'globe'} size={13} /></span>;
}

const HOME_TABS = [
  { key: 'overview', label: 'Overview', metric: 'views' },
  { key: 'sales', label: 'Sales', metric: 'sales' },
  { key: 'audience', label: 'Audience', metric: 'views' },
  { key: 'content', label: 'Content', metric: 'clicks' },
];

// Card order and 12-column spans per tab. Each row adds up to 12.
const HOME_LAYOUT = {
  overview: [['perf', 8], ['week', 4], ['profile', 3], ['customers', 6], ['tasks', 3], ['mix', 4], ['content', 5], ['funnel', 3], ['upcoming', 6], ['share', 6]],
  sales: [['perf', 8], ['upcoming', 4], ['customers', 8], ['funnel', 4], ['content', 12]],
  audience: [['perf', 8], ['week', 4], ['mix', 5], ['profile', 3], ['share', 4]],
  content: [['perf', 8], ['tasks', 4], ['content', 8], ['share', 4]],
};

// Once setup is done its slot shows upcoming calls; the last card stretches so no row has a hole.
export function homeLayout(view, setupDone) {
  const seen = new Set();
  const items = (HOME_LAYOUT[view] || HOME_LAYOUT.overview)
    .map(([key, span]) => [key === 'tasks' && setupDone ? 'upcoming' : key, span])
    .filter(([key]) => !seen.has(key) && seen.add(key));
  const used = items.reduce((sum, [, span]) => sum + span, 0) % 12;
  if (used) items[items.length - 1] = [items.at(-1)[0], items.at(-1)[1] + 12 - used];
  return items;
}

const TASK_ICONS = { account: 'user', photo: 'image', content: 'layers', socials: 'share', payouts: 'wallet', publish: 'rocket' };
const CUSTOMER_STATUS = {
  paid: ['Paid', 'is-good'], refunded: ['Refunded', 'is-bad'], partially_refunded: ['Part refund', 'is-warn'],
  booking: ['Booked', 'is-info'], webinar: ['Registered', 'is-info'], lead: ['Free', ''],
};
const customerStatus = (item) => CUSTOMER_STATUS[item.type === 'sale' ? item.status || 'paid' : item.type] || ['', ''];
const initialsOf = (name) => (name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';

function heroDelta(current, previous) {
  const change = percentChange(current, previous);
  if (change === null) return current ? { text: 'New', label: 'new this period' } : null;
  if (Math.abs(change) < 0.5) return { text: '0%', label: 'no change' };
  const rounded = Math.abs(change) >= 10 ? Math.round(Math.abs(change)) : Math.abs(change).toFixed(1);
  return { text: `${change > 0 ? '+' : '−'}${Number(rounded).toLocaleString('en-IN')}%`, label: `${change > 0 ? 'up' : 'down'} ${rounded}% on the previous period` };
}

function CardHead({ icon, title, children }) {
  return <div className="card-head">
    <span className="card-chip" aria-hidden="true"><Icon name={icon} size={15} /></span>
    <h3>{title}</h3>
    {children && <div className="card-head-tools">{children}</div>}
  </div>;
}

export function HomeView({ supabase, userId, profile, blocks, design, socialLinks, appointments, loading, error, payout, activity, onNavigate, onAddContent }) {
  const [days, setDays] = useState(30);
  const [view, setView] = useState('overview');
  const [metricKey, setMetricKey] = useState('views');
  const [showTable, setShowTable] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [copied, setCopied] = useState(false);
  const data = useDashboardData(supabase, userId, days, reloadKey);
  const timeZone = profile.timezone || 'UTC';
  const now = Date.now();

  const handle = profile.published_handle || profile.handle;
  const publicUrl = `/s/${handle}`;
  const absoluteUrl = `${window.location.origin}${publicUrl}`;
  const avatarUrl = normalizeWebUrl(design?.avatarUrl);
  const displayName = (profile.display_name || 'Creator').trim();
  const firstName = displayName.split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Hello' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const paidOffers = blocks.filter((block) => block.active && block.access === 'paid' && NATIVE_PAID_TYPES.includes(block.type));
  const payoutsActive = payout?.status === 'activated';
  const checklist = getSetupChecklist({ profile, blocks, design, socialLinks, payout });
  const setup = setupProgress(checklist);
  const runAction = ([, target, tab]) => (target === 'add' ? onAddContent() : onNavigate(target, tab));
  const upcoming = appointments
    .filter((appointment) => appointment.status === 'confirmed' && new Date(appointment.starts_at).getTime() >= now)
    .sort((left, right) => new Date(left.starts_at) - new Date(right.starts_at));

  const model = useMemo(() => {
    const at = new Date();
    const full = summarizeStorefrontAnalytics(data.rows, Math.max(14, 2 * days), at, timeZone);
    const recent = summarizeStorefrontAnalytics(data.rows, days, at, timeZone);
    const visitsDaily = full.daily.map((day) => ({ date: day.date, value: day.pageViews + day.landingPageViews }));
    const fromDaily = (pick) => splitPeriods(full.daily.slice(-2 * days).map((day) => ({ date: day.date, value: pick(day) })), days);
    const confirmed = appointments.filter((appointment) => appointment.status === 'confirmed');
    const series = {
      views: fromDaily((day) => day.pageViews + day.landingPageViews),
      clicks: fromDaily((day) => day.clicks),
      signups: fromDaily((day) => day.signups),
      bookings: splitPeriods(bucketDaily(confirmed, { days: 2 * days, now: at, timeZone, dateOf: (item) => item.created_at }), days),
      sales: splitPeriods(bucketDaily(data.orders, { days: 2 * days, now: at, timeZone, dateOf: (order) => order.paid_at || order.created_at, weight: (order) => orderNetPaise(order) / 100 }), days),
    };
    const start = series.views.current[0]?.date || '';
    const inPeriod = (value) => dayKey(value, timeZone) >= start;
    const periodOrders = data.orders.filter((order) => inPeriod(order.paid_at || order.created_at));
    const periodBookings = confirmed.filter((item) => inPeriod(item.created_at));
    const totals = Object.fromEntries(Object.entries(series).map(([key, value]) => [key, { current: sumValues(value.current), previous: sumValues(value.previous) }]));
    const creatorPaise = periodOrders.reduce((sum, order) => sum + Math.max(0, (Number(order.creator_amount_paise) || 0) - (Number(order.refunded_paise) || 0)), 0);
    const sources = groupSources(recent.sourceRanks);

    const clicks = new Map(recent.contentRanks.map((item) => [item.id, item.count]));
    const conversions = new Map();
    const bump = (map, key, amount = 1) => map.set(key, (map.get(key) || 0) + amount);
    for (const row of data.rows) {
      if (row.event_date >= start && ['lead_submit', 'webinar_registration'].includes(row.event_type)) bump(conversions, row.block_id, Number(row.event_count) || 0);
    }
    for (const item of periodBookings) bump(conversions, item.block_id);
    const revenue = new Map();
    for (const order of periodOrders) {
      // Paid bookings arrive as appointments and paid webinars log a registration event; only paid downloads add here.
      if (order.block_type === 'download') bump(conversions, order.block_id);
      bump(revenue, order.block_id, orderNetPaise(order));
    }
    const content = blocks
      .filter((block) => block.type !== 'hero' && block.type !== 'testimonial' && !isStructureBlock(block) && (block.active || clicks.get(block.id)))
      .map((block) => ({ block, clicks: clicks.get(block.id) || 0, conversions: conversions.get(block.id) || 0, revenue: revenue.get(block.id) || 0 }))
      .sort((left, right) => right.clicks - left.clicks || right.revenue - left.revenue)
      .slice(0, 6);
    const actions = recent.leadSubmissions + recent.webinarRegistrations + periodBookings.length + periodOrders.filter((order) => order.block_type === 'download').length;
    return { series, totals, creatorPaise, sources, content, actions, week: weekSeries(visitsDaily, { now: at, timeZone }) };
  }, [data.rows, data.orders, appointments, blocks, days, timeZone]);

  const metric = DASH_METRICS.find((item) => item.key === metricKey) || DASH_METRICS[0];
  const metricError = (key) => (['views', 'clicks', 'signups'].includes(key) ? data.analyticsError : key === 'sales' ? data.ordersError : key === 'bookings' ? error : '');
  const formatMetric = (key, value) => (DASH_METRICS.find((item) => item.key === key)?.money ? formatRupees(value) : formatCount(value));
  const pending = !data.loaded || (metricKey === 'bookings' && loading);
  const errors = [...new Set([data.analyticsError, data.ordersError, error].filter(Boolean))];
  const selected = model.series[metric.key];
  const selectedTotal = model.totals[metric.key];
  const layout = homeLayout(view, setup.done);
  const pickView = (key) => { setView(key); setMetricKey(HOME_TABS.find((tab) => tab.key === key)?.metric || 'views'); };

  const heroStats = [
    { key: 'views', label: 'Page views', format: formatCount },
    { key: 'signups', label: 'Sign-ups', format: formatCount },
    { key: 'sales', label: 'Sales', format: (value) => (value >= 100000 ? formatTickRupees(value) : formatRupees(value)) },
  ];

  const week = model.week;
  const weekSoFar = week.days.slice(0, week.todayIndex + 1);
  const weekTotal = weekSoFar.reduce((sum, day) => sum + (day.value || 0), 0);
  const weekAverage = weekTotal / weekSoFar.length;

  const totalVisits = model.sources.reduce((sum, item) => sum + item.count, 0);
  const [firstSource, secondSource] = model.sources;
  const mixSegments = firstSource ? [
    { key: firstSource.source, label: firstSource.source, share: firstSource.share, kind: 'is-1' },
    ...(secondSource ? [{ key: secondSource.source, label: secondSource.source, share: secondSource.share, kind: 'is-2' }] : []),
    ...(model.sources.length > 2 ? [{ key: 'other', label: 'Everything else', share: Math.max(0, 1 - firstSource.share - secondSource.share), kind: 'is-rest' }] : []),
  ] : [];

  const customers = useMemo(() => {
    const items = (activity?.items || []).slice(0, 8);
    const value = {
      name: (item) => (item.name || '').toLowerCase(),
      amount: (item) => (item.type === 'sale' ? item.amountPaise || 0 : -1),
      date: (item) => new Date(item.at).getTime(),
    }[sort.key];
    return [...items].sort((left, right) => {
      const a = value(left);
      const b = value(right);
      return (a < b ? -1 : a > b ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1);
    });
  }, [activity?.items, sort]);
  const sortBy = (key) => setSort((current) => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : key === 'name' && current.key !== key ? 'asc' : 'desc' }));
  const sortHeader = (key, label, className = '') => <th scope="col" className={className} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
    <button type="button" className="sort-button" onClick={() => sortBy(key)}>{label}<Icon name={sort.key === key ? (sort.dir === 'asc' ? 'arrow-up' : 'arrow-down') : 'chevron-down'} size={12} /></button>
  </th>;

  const copyLink = async () => {
    if (await copyText(absoluteUrl)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const upcomingList = loading ? <div className="management-loading">Loading your bookings…</div>
    : error ? <p className="management-empty compact">Couldn’t load bookings.</p>
    : upcoming.length === 0 ? <div className="card-empty"><b>No upcoming calls</b><span>Add a booking block so followers can pick a time with you.</span><button className="small-action" type="button" onClick={onAddContent}><Icon name="plus" size={14} />Add a booking</button></div>
    : <ul className="tile-list">{upcoming.slice(0, 4).map((appointment) => {
      const start = new Date(appointment.starts_at);
      return <li key={appointment.id}><div className="tile-row">
        <span className="date-chip"><small>{dateFormat(start, { month: 'short' }, appointment.timezone)}</small><b>{dateFormat(start, { day: 'numeric' }, appointment.timezone)}</b></span>
        <span className="tile-copy"><b>{appointment.customer_name}</b><small>{appointment.title}{appointment.is_paid ? ' · Paid' : ''}</small></span>
        <time dateTime={appointment.starts_at}>{dateFormat(start, { weekday: 'short', hour: 'numeric', minute: '2-digit' }, appointment.timezone)}</time>
      </div></li>;
    })}</ul>;

  const cards = {
    perf: <section className="card perf-card">
      <div className="perf-main">
        <CardHead icon="chart" title="Performance">
          <button className={`icon-button ${showTable ? 'is-active' : ''}`} type="button" aria-pressed={showTable} aria-label="Show as table" title={showTable ? 'Show chart' : 'Show as table'} onClick={() => setShowTable((value) => !value)}><Icon name={showTable ? 'chart' : 'table'} size={16} /></button>
        </CardHead>
        <div className="metric-pills" role="group" aria-label="Metric">
          {DASH_METRICS.map((item) => <button key={item.key} type="button" className={metricKey === item.key ? 'active' : ''} aria-pressed={metricKey === item.key} onClick={() => setMetricKey(item.key)}>{item.label}</button>)}
        </div>
        <p className="perf-total">
          <strong>{metricError(metric.key) ? '—' : pending ? '…' : formatMetric(metric.key, selectedTotal.current)}</strong>
          {!metricError(metric.key) && !pending && <Delta value={percentChange(selectedTotal.current, selectedTotal.previous)} current={selectedTotal.current} />}
          <span>{metricError(metric.key) ? 'Couldn’t load' : `vs ${formatMetric(metric.key, selectedTotal.previous)} in the previous ${days} days`}</span>
        </p>
        {metricError(metric.key) ? <p className="management-empty">{metricError(metric.key)}</p>
          : showTable ? <ChartTable current={selected.current} previous={selected.previous} label={`Last ${days} days`} previousLabel={`Previous ${days} days`} formatValue={(value) => formatMetric(metric.key, value)} />
          : <TrendChart
            key={`${metric.key}-${days}`}
            current={selected.current}
            previous={selected.previous}
            label={metric.label}
            formatValue={(value) => formatMetric(metric.key, value)}
            formatTick={metric.money ? formatTickRupees : formatTickCount}
            loading={pending}
            height={230}
            marker
            variant={metric.columns ? 'columns' : 'area'}
            empty={<><b>{metric.empty[0]}</b><span>{metric.empty[1]}</span></>}
          />}
        {!metric.columns && !showTable && !metricError(metric.key) && <ChartLegend items={[{ label: `Last ${days} days`, kind: 'is-current' }, { label: `Previous ${days} days`, kind: 'is-previous' }]} />}
      </div>
      <aside className="earn-card" aria-label="Earnings">
        <div className="earn-head"><span className="card-chip is-glass" aria-hidden="true"><Icon name="wallet" size={15} /></span><span>Earnings</span></div>
        <div className="earn-value">
          <strong>{data.ordersError ? '—' : !data.loaded ? '…' : formatTickRupees(model.totals.sales.current)}</strong>
          {!data.ordersError && data.loaded && (() => { const delta = heroDelta(model.totals.sales.current, model.totals.sales.previous); return delta && <span className="stat-pill" title={delta.label}>{delta.text}</span>; })()}
        </div>
        <small>Sales in the last {days} days</small>
        <div className="earn-inner">
          <div className="earn-head"><span className="card-chip" aria-hidden="true"><Icon name="user" size={15} /></span><span>Your share</span></div>
          <strong>{data.ordersError ? '—' : !data.loaded ? '…' : formatTickRupees(model.creatorPaise / 100)}</strong>
          {payoutsActive ? <small>After fees and refunds</small>
            : <button className="text-button" type="button" onClick={() => onNavigate('Income')}>Set up payouts</button>}
        </div>
      </aside>
    </section>,

    week: <section className="card week-card">
      <CardHead icon="clock" title="This week"><span className="card-head-meta">Avg <b>{data.analyticsError ? '—' : formatCount(weekAverage)}</b> a day</span></CardHead>
      <div className="big-stat"><strong>{data.analyticsError ? '—' : !data.loaded ? '…' : formatCount(week.days[week.todayIndex].value)}</strong><span className="tag-chip">Visits today</span><Burst /></div>
      <p className="card-sub">{data.analyticsError ? 'Couldn’t load page analytics.' : <><b>{formatCount(weekTotal)}</b> visits since Monday</>}</p>
      {!data.analyticsError && <WeekChart days={week.days} todayIndex={week.todayIndex} label="Page views this week" />}
    </section>,

    profile: <section className={`card profile-card ${avatarUrl ? 'has-photo' : ''}`} aria-label="Your page">
      {avatarUrl ? <img className="profile-photo" src={avatarUrl} alt="" /> : <span className="profile-fallback" aria-hidden="true">{initialsOf(displayName)}</span>}
      <div className="profile-top">
        <div><b>{displayName}</b><small>Creator</small></div>
        <span className="profile-status">{profile.published ? 'Live' : 'Draft'}</span>
      </div>
      <div className="profile-bottom">
        <span className="profile-mini" aria-hidden="true">{avatarUrl ? <img src={avatarUrl} alt="" /> : initialsOf(displayName)}</span>
        <span className="profile-copy"><b>@{handle}</b><small>{profile.published ? 'Your page is live' : 'Not published yet'}</small></span>
        {!avatarUrl ? <button className="profile-pill" type="button" onClick={() => onNavigate('Storefront', 'design')}><Icon name="image" size={14} />Add photo</button>
          : profile.published ? <button className="profile-pill" type="button" onClick={copyLink}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : 'Copy link'}</button>
          : <button className="profile-pill" type="button" onClick={() => onNavigate('Storefront')}><Icon name="rocket" size={14} />Publish</button>}
      </div>
    </section>,

    customers: <section className="card customers-card">
      <CardHead icon="users" title="Recent customers">
        <button className="icon-button" type="button" aria-label="Download as CSV" title="Download as CSV" disabled={!customers.length} onClick={() => downloadCsv(`fanatic-recent-customers-${new Date().toISOString().slice(0, 10)}.csv`, formatActivityCsv(customers))}><Icon name="download" size={16} /></button>
      </CardHead>
      {activity?.error && !activity.items.length ? <p className="management-empty compact">{activity.error}</p>
        : !activity || (activity.loading && !activity.items.length) ? <div className="management-loading">Loading customers…</div>
        : customers.length === 0 ? <div className="card-empty"><b>No customers yet</b><span>When someone buys, books or signs up, they show up here first.</span></div>
        : <div className="table-scroll"><table className="data-table customers-table">
          <thead><tr>{sortHeader('name', 'Name')}<th scope="col">Offer</th>{sortHeader('amount', 'Amount', 'num')}{sortHeader('date', 'Date')}<th scope="col">Status</th></tr></thead>
          <tbody>{customers.map((item) => {
            const [statusLabel, statusClass] = customerStatus(item);
            return <tr key={item.id}>
              <th scope="row"><span className="person-cell"><span className="person-avatar" aria-hidden="true">{initialsOf(item.name)}</span><b>{item.name || 'Someone'}</b></span></th>
              <td className="muted-cell">{item.title}</td>
              <td className="num">{item.type === 'sale' ? formatINR(item.amountPaise) || '₹0' : '—'}</td>
              <td className="muted-cell"><time dateTime={item.at}>{dateFormat(item.at, { day: 'numeric', month: 'short', year: 'numeric' })}</time></td>
              <td><span className={`state-pill ${statusClass}`}>{statusLabel}</span></td>
            </tr>;
          })}</tbody>
        </table></div>}
    </section>,

    tasks: <section className="card tasks-card" aria-label="Set up your page">
      <CardHead icon="check" title="Set up your page"><span className="count-pill">{setup.complete}/{setup.total}</span></CardHead>
      <ul className="tile-list">{checklist.map((item) => {
        const body = <>
          <span className="tile-icon" aria-hidden="true"><Icon name={TASK_ICONS[item.key] || 'check'} size={15} /></span>
          <span className="tile-copy"><b>{item.label}</b><small>{item.done ? 'Done' : item.optional ? 'Optional' : item.detail}</small></span>
          <span className={`tile-check ${item.done ? 'is-done' : ''}`} aria-hidden="true">{item.done && <Icon name="check" size={12} strokeWidth={3} />}</span>
          <span className="visually-hidden">{item.done ? 'Done' : 'To do'}</span>
        </>;
        return <li key={item.key} className={item.done ? 'is-done' : ''}>{!item.done && item.action
          ? <button className="tile-row" type="button" onClick={() => runAction(item.action)}>{body}</button>
          : <div className="tile-row">{body}</div>}</li>;
      })}</ul>
    </section>,

    upcoming: <section className="card upcoming-card">
      <CardHead icon="calendar" title="Upcoming calls"><button className="text-button" type="button" onClick={() => onNavigate('Appointments')}>{upcoming.length ? `All ${upcoming.length}` : 'View all'}</button></CardHead>
      {upcomingList}
    </section>,

    mix: <section className="card mix-card">
      <CardHead icon="globe" title="Traffic mix"><button className="text-button" type="button" onClick={() => onNavigate('Insights')}>Details</button></CardHead>
      {data.analyticsError ? <p className="management-empty compact">Couldn’t load sources.</p>
        : !firstSource ? <div className="card-empty"><b>No visits in this period</b><span>Share your tagged links and each visit is credited to Instagram, TikTok or YouTube.</span></div>
        : <>
          <div className="big-stat"><strong>{Math.round(firstSource.share * 100)}%</strong><span className="tag-chip"><SourceIcon source={firstSource.source} />{firstSource.source}</span><Burst rays={24} /></div>
          <p className="card-sub">of {formatCount(totalVisits)} visits in the last {days} days came from <b>{firstSource.source}</b></p>
          <ShareBar segments={mixSegments} label="Visits by source" />
        </>}
    </section>,

    content: <section className="card content-card">
      <CardHead icon="layers" title="Top content"><button className="text-button" type="button" onClick={() => onNavigate('Storefront')}>Manage</button></CardHead>
      {model.content.length === 0 ? <div className="card-empty"><b>Nothing on your page yet</b><span>Add a booking, a download or a link to start getting clicks.</span><button className="small-action" type="button" onClick={onAddContent}><Icon name="plus" size={14} />Add content</button></div>
        : <div className="table-scroll"><table className="data-table">
          <thead><tr><th scope="col">Content</th><th scope="col" className="num">Clicks</th><th scope="col" className="num">Actions</th><th scope="col" className="num">Sales</th></tr></thead>
          <tbody>{model.content.map(({ block, clicks, conversions, revenue }) => {
            const max = Math.max(1, model.content[0].clicks);
            return <tr key={block.id}>
              <th scope="row"><span className="content-cell"><span className="content-icon" aria-hidden="true"><BlockIcon type={block.type} size={15} /></span><span><b>{block.title || block.label}</b><small>{block.label}{!block.active ? ' · Hidden' : ''}{clicks && conversions ? ` · ${Math.min(100, (conversions / clicks) * 100).toFixed(0)}% convert` : ''}</small></span></span></th>
              <td className="num"><span className="cell-bar"><span style={{ width: `${(clicks / max) * 100}%` }} /></span>{formatCount(clicks)}</td>
              <td className="num">{formatCount(conversions)}</td>
              <td className="num">{revenue ? formatINR(revenue) : '—'}</td>
            </tr>;
          })}</tbody>
        </table></div>}
    </section>,

    funnel: <section className="card funnel-card">
      <CardHead icon="zap" title="Conversion" />
      {data.analyticsError ? <p className="management-empty compact">Couldn’t load page analytics.</p> : <Funnel steps={[
        { label: 'Page views', value: model.totals.views.current },
        { label: 'Clicks', value: model.totals.clicks.current },
        { label: 'Actions', value: model.actions },
      ]} />}
      <p className="card-foot">Actions are sign-ups, bookings and purchases in the last {days} days.</p>
    </section>,

    share: <section className="card share-card" id="share-your-page">
      <CardHead icon="share" title="Share your page">{profile.published && <a className="text-button" href={publicUrl} target="_blank" rel="noreferrer">Open</a>}</CardHead>
      <ShareLinks url={absoluteUrl} published={profile.published} onPublish={() => onNavigate('Storefront')} targets={SHARE_TARGETS.slice(0, 4)} />
      {profile.published && <Suspense fallback={null}><QrButton url={absoluteUrl} label="Your page" accent={design?.accent} avatarUrl={normalizeWebUrl(design?.avatarUrl)} className="small-action share-qr" /></Suspense>}
    </section>,
  };

  return <section className="home dashboard">
    <section className="dash-hero" aria-labelledby="dash-greeting">
      <div className="dash-hero-copy">
        <p className="dash-hero-date">{today}{profile.published ? ' · Your page is live' : ' · Your page is a draft'}</p>
        <h2 id="dash-greeting">{greeting}, {firstName}</h2>
        <div className="hero-pills">
          <button className="hero-pill" type="button" onClick={onAddContent}><Icon name="plus" size={15} />Add content</button>
          <label className="hero-pill hero-select">
            <Icon name="calendar" size={15} />
            <span className="visually-hidden">Date range</span>
            <select value={days} onChange={(event) => setDays(Number(event.target.value))}>{DASH_RANGES.map((range) => <option key={range} value={range}>Last {range} days</option>)}</select>
            <Icon name="chevron-down" size={14} />
          </label>
          <button className="hero-pill" type="button" onClick={() => { setReloadKey((key) => key + 1); activity?.refresh(); }} disabled={data.loading}><Icon name="refresh" size={15} />{data.loading && data.loaded ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>
      <dl className="hero-stats">
        {heroStats.map((stat) => {
          const failed = Boolean(metricError(stat.key));
          const total = model.totals[stat.key];
          const delta = !failed && data.loaded ? heroDelta(total.current, total.previous) : null;
          return <div key={stat.key} className="hero-stat">
            <dt>{stat.label}</dt>
            <dd><strong>{failed ? '—' : !data.loaded ? '…' : stat.format(total.current)}</strong>{delta && <span className="stat-pill" title={delta.label}><span className="visually-hidden">{delta.label}: </span>{delta.text}</span>}</dd>
          </div>;
        })}
      </dl>
      <div className="hero-tabs" role="tablist" aria-label="Dashboard view" onKeyDown={(event) => {
        const index = HOME_TABS.findIndex((tab) => tab.key === view);
        const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: HOME_TABS.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const tab = HOME_TABS[(next + HOME_TABS.length) % HOME_TABS.length];
        pickView(tab.key);
        event.currentTarget.querySelector(`[data-view="${tab.key}"]`)?.focus();
      }}>
        {HOME_TABS.map((tab) => <button key={tab.key} id={`home-tab-${tab.key}`} data-view={tab.key} type="button" role="tab" aria-selected={view === tab.key} aria-controls="home-panel" tabIndex={view === tab.key ? 0 : -1} className={view === tab.key ? 'active' : ''} onClick={() => pickView(tab.key)}>{tab.label}</button>)}
      </div>
    </section>

    {paidOffers.length > 0 && !payoutsActive && <p className="management-error" role="alert">You have paid offers but payouts aren’t active yet, so visitors can’t buy them. <button className="text-button" type="button" onClick={() => onNavigate('Income')}>Set up payouts</button></p>}

    {errors.length > 0 && <div className="dash-notice" role="status"><Icon name="help" size={15} /><div>
      <b>Some numbers couldn’t load.</b>
      {errors.every((message) => message.includes('missing a recent update'))
        ? <span>The database is missing a recent update. Apply the pending files in supabase/migrations, then refresh.</span>
        : errors.map((message) => <span key={message}>{message}</span>)}
    </div></div>}

    <div id="home-panel" className={`dash-grid ${data.loading && data.loaded ? 'is-refreshing' : ''}`} role="tabpanel" aria-labelledby={`home-tab-${view}`}>
      {layout.map(([key, span]) => <div key={key} className="dash-cell" data-span={span}>{cards[key]}</div>)}
    </div>
  </section>;
}

// ---------------------------------------------------------------------------
// Contacts (bookings + leads + webinar registrations + purchases)
// ---------------------------------------------------------------------------

const SOURCE_LABELS = { booking: 'Booking', download: 'Download', webinar: 'Webinar', purchase: 'Purchase', membership: 'Membership' };

export function ContactsView({ supabase, userId }) {
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const [consentOnly, setConsentOnly] = useState(false);
  const [openEmail, setOpenEmail] = useState('');
  const [draft, setDraft] = useState({ tags: '', note: '' });
  const [confirmDelete, setConfirmDelete] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    supabase.rpc('get_creator_contacts').then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(loadErrorMessage('contacts', readError));
      else setContacts(Array.isArray(data) ? data : []);
      setLoading(false);
    });
    return () => { active = false; };
  }, [supabase, userId]);

  const filtered = contacts.filter((contact) => {
    const query = search.trim().toLowerCase();
    if (query && !`${contact.name} ${contact.email} ${(contact.tags || []).join(' ')}`.toLowerCase().includes(query)) return false;
    if (source !== 'all' && !(contact.sources || []).includes(source)) return false;
    return !consentOnly || contact.marketing_consent;
  });

  function open(contact) {
    setOpenEmail(openEmail === contact.email ? '' : contact.email);
    setDraft({ tags: (contact.tags || []).join(', '), note: contact.note || '' });
    setConfirmDelete('');
    setNotice('');
    setError('');
  }

  async function saveProfile(contact) {
    const tags = [...new Set(draft.tags.split(',').map((tag) => tag.trim().toLowerCase().slice(0, 30)).filter(Boolean))].slice(0, 10);
    const note = draft.note.slice(0, 2000);
    setBusy(contact.email);
    const { error: saveError } = await supabase.from('creator_contact_profiles').upsert({ creator_id: userId, email: contact.email, tags, note, updated_at: new Date().toISOString() });
    setBusy('');
    if (saveError) {
      setError(`Could not save this contact: ${saveError.message}`);
      return;
    }
    setContacts((current) => current.map((item) => item.email === contact.email ? { ...item, tags, note } : item));
    setNotice('Contact saved.');
  }

  async function withdrawConsent(contact) {
    setBusy(contact.email);
    const { error: rpcError } = await supabase.rpc('withdraw_creator_contact_consent', { p_email: contact.email });
    setBusy('');
    if (rpcError) setError(`Could not update consent: ${rpcError.message}`);
    else {
      setContacts((current) => current.map((item) => item.email === contact.email ? { ...item, marketing_consent: false } : item));
      setNotice(`${contact.email} won’t be included in marketing exports.`);
    }
  }

  async function deleteContact(contact) {
    setBusy(contact.email);
    const { error: rpcError } = await supabase.rpc('delete_creator_contact', { p_email: contact.email });
    setBusy('');
    setConfirmDelete('');
    if (rpcError) setError(`Could not delete this contact: ${rpcError.message}`);
    else {
      setContacts((current) => current.filter((item) => item.email !== contact.email));
      setOpenEmail('');
      setNotice('Contact deleted. Paid order amounts are kept, anonymised, for tax records.');
    }
  }

  return <section className="customers-page contacts-page">
    <div className="management-heading"><div><h2>Contacts</h2><p>Everyone who booked, signed up, registered, or bought from you.</p></div><button className="ghost" type="button" onClick={() => downloadCsv('fanatic-contacts.csv', formatContactsCsv(filtered))} disabled={loading || filtered.length === 0}>Export CSV</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    <div className="customer-toolbar">
      <label>Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, or tag" /></label>
      <label>Source<select value={source} onChange={(event) => setSource(event.target.value)}><option value="all">All sources</option>{Object.entries(SOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label className="consent-filter"><input type="checkbox" checked={consentOnly} onChange={(event) => setConsentOnly(event.target.checked)} />Opted in to updates</label>
      <span>{loading ? 'Loading…' : `${filtered.length} ${filtered.length === 1 ? 'contact' : 'contacts'}`}</span>
    </div>
    {loading ? <div className="management-loading">Loading your contacts…</div> : contacts.length === 0 ? <div className="management-empty"><p>Your contacts will appear here.</p><span>People who book, sign up for a download or webinar, or buy something are added automatically.</span></div> : filtered.length === 0 ? <div className="management-empty"><p>No matching contacts.</p><span>Try another search or filter.</span></div> : <div className="customer-list" role="list">
      {filtered.map((contact) => <article className={`customer-row contact-row ${openEmail === contact.email ? 'is-open' : ''}`} role="listitem" key={contact.email}>
        <div className="customer-identity"><span className="customer-avatar">{(contact.name || '?').slice(0, 1).toUpperCase()}</span><div><b>{contact.name}</b><a href={`mailto:${encodeURIComponent(contact.email)}`}>{contact.email}</a></div></div>
        <div className="contact-sources">{(contact.sources || []).map((item) => <span key={item} className="source-badge">{SOURCE_LABELS[item] || item}</span>)}{(contact.tags || []).map((tag) => <span key={tag} className="tag-badge">#{tag}</span>)}</div>
        <div className="customer-activity"><strong>{Number(contact.spent_paise) > 0 ? formatINR(Number(contact.spent_paise)) : contact.upcoming_count > 0 ? `${contact.upcoming_count} upcoming` : '—'}</strong><span>{contact.marketing_consent ? 'Opted in' : 'No marketing consent'}</span></div>
        <div className="contact-row-actions"><time dateTime={contact.last_seen}>{dateFormat(contact.last_seen)}</time><button className="small-action" type="button" aria-expanded={openEmail === contact.email} onClick={() => open(contact)}>{openEmail === contact.email ? 'Close' : 'Manage'}</button></div>
        {openEmail === contact.email && <div className="contact-editor">
          <p className="contact-stats">{contact.booking_count} bookings · {contact.download_count} downloads · {contact.webinar_count} webinars · {contact.purchase_count ?? 0} purchases · first seen {dateFormat(contact.first_seen)}</p>
          <label>Tags <span>(comma separated, up to 10)</span><input maxLength={300} value={draft.tags} onChange={(event) => setDraft((current) => ({ ...current, tags: event.target.value }))} placeholder="vip, cohort-2" /></label>
          <label>Private note<textarea rows="3" maxLength={2000} value={draft.note} onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))} /></label>
          <div className="settings-actions">
            <button className="publish" type="button" disabled={busy === contact.email} onClick={() => saveProfile(contact)}>Save</button>
            {contact.marketing_consent && <button className="ghost" type="button" disabled={busy === contact.email} onClick={() => withdrawConsent(contact)}>Remove marketing consent</button>}
            {confirmDelete === contact.email
              ? <ConfirmInline message={`Delete everything about ${contact.email}? Bookings, signups and registrations are removed; paid orders are anonymised.`} confirmLabel="Delete contact" busy={busy === contact.email} onConfirm={() => deleteContact(contact)} onCancel={() => setConfirmDelete('')} />
              : <button className="remove-link" type="button" onClick={() => setConfirmDelete(contact.email)}>Delete contact</button>}
          </div>
        </div>}
      </article>)}
    </div>}
    <p className="customer-privacy-note">Only email people who opted in. Customers can withdraw consent or delete their data from the manage link on their confirmation.</p>
  </section>;
}

// ---------------------------------------------------------------------------
// Appointments
// ---------------------------------------------------------------------------

export function AppointmentsView({ appointments, loading, error, actionId, onCancel, onAddBooking, onNavigate }) {
  const [confirmId, setConfirmId] = useState('');
  const [historyLimit, setHistoryLimit] = useState(20);
  const now = Date.now();
  const upcoming = appointments
    .filter((item) => item.status === 'confirmed' && new Date(item.ends_at || item.starts_at).getTime() >= now)
    .sort((left, right) => new Date(left.starts_at) - new Date(right.starts_at));
  const history = appointments
    .filter((item) => !upcoming.includes(item))
    .sort((left, right) => new Date(right.starts_at) - new Date(left.starts_at));
  const formatRange = (appointment) => `${dateFormat(appointment.starts_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, appointment.timezone)} (${appointment.timezone})`;
  const statusLabel = (appointment) => appointment.status === 'cancelled'
    ? `Cancelled${appointment.cancelled_by === 'customer' ? ' by customer' : appointment.cancelled_by === 'creator' ? ' by you' : ''}`
    : 'Past';

  return <section className="management-page">
    <div className="management-heading"><div><h2>Appointments</h2><p>Calls booked from your published page.</p></div><button className="publish" onClick={onAddBooking}>Add a booking block</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {loading ? <div className="management-loading">Loading your appointments…</div> : <>
      <div className="appointment-group"><h3>Upcoming <span>{upcoming.length}</span></h3>
        {upcoming.length === 0 ? <div className="management-empty"><p>No upcoming appointments.</p><span>Add a booking block to start accepting bookings.</span></div> : <div className="appointment-list">{upcoming.map((appointment) => <article className="appointment-row" key={appointment.id}>
          <div className="appointment-date">{formatRange(appointment)}</div>
          <div className="appointment-person"><b>{appointment.customer_name}</b><a href={`mailto:${encodeURIComponent(appointment.customer_email)}`}>{appointment.customer_email}</a>{appointment.customer_note && <p>{appointment.customer_note}</p>}</div>
          <div className="appointment-actions"><strong>{appointment.title}{appointment.is_paid && <span className="source-badge">Paid</span>}</strong>
            {confirmId === appointment.id
              ? <ConfirmInline message={appointment.is_paid ? 'Cancel this paid booking? This does not refund the customer; refund it from Income.' : `Cancel ${appointment.customer_name}’s booking? Let them know, since Fanatic doesn’t email them.`} confirmLabel="Cancel booking" busy={actionId === appointment.id} onConfirm={async () => { await onCancel(appointment.id); setConfirmId(''); }} onCancel={() => setConfirmId('')} />
              : <button className="small-action" type="button" disabled={actionId === appointment.id} onClick={() => setConfirmId(appointment.id)}>Cancel booking</button>}
            {appointment.is_paid && <button className="text-button" type="button" onClick={() => onNavigate('Income')}>Refund in Income</button>}
          </div>
        </article>)}</div>}
      </div>
      {history.length > 0 && <div className="appointment-group"><h3>Past and cancelled <span>{history.length}</span></h3><div className="appointment-list">{history.slice(0, historyLimit).map((appointment) => <article className="appointment-row historical" key={appointment.id}>
        <div className="appointment-date">{formatRange(appointment)}</div>
        <div className="appointment-person"><b>{appointment.customer_name}</b><a href={`mailto:${encodeURIComponent(appointment.customer_email)}`}>{appointment.customer_email}</a><p>{appointment.title}{appointment.is_paid ? ' · Paid' : ''}</p></div>
        <strong className="appointment-status">{statusLabel(appointment)}</strong>
      </article>)}</div>
        {history.length > historyLimit && <button className="small-action load-more" type="button" onClick={() => setHistoryLimit((limit) => limit + 20)}>Show more ({history.length - historyLimit} left)</button>}
      </div>}
    </>}
  </section>;
}

// ---------------------------------------------------------------------------
// Webinars
// ---------------------------------------------------------------------------

export function WebinarsView({ supabase, userId, blocks, publishedBlocks, onAddWebinar, onEditBlock }) {
  const [registrations, setRegistrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const webinars = blocks.filter((block) => block.type === 'webinar');
  const liveIds = new Set((Array.isArray(publishedBlocks) ? publishedBlocks : []).filter((block) => block.type === 'webinar' && block.active).map((block) => block.id));
  const titleById = new Map(webinars.map((block) => [block.id, block.title]));

  useEffect(() => {
    let active = true;
    setLoading(true);
    supabase.from('creator_webinar_registrations')
      .select('id,block_id,customer_name,customer_email,marketing_consent,starts_at,created_at')
      .eq('creator_id', userId)
      .order('created_at', { ascending: false })
      .limit(2000)
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(loadErrorMessage('webinar registrations', readError));
        else setRegistrations(Array.isArray(data) ? data : []);
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  const counts = registrations.reduce((result, item) => result.set(item.block_id, (result.get(item.block_id) || 0) + 1), new Map());
  const rows = registrations.map((item) => ({ ...item, webinar_title: titleById.get(item.block_id) || 'Removed webinar' }));

  return <section className="management-page webinars-page">
    <div className="management-heading"><div><h2>Webinars</h2><p>Your sessions and who registered.</p></div><div className="management-actions"><button className="ghost" type="button" onClick={() => downloadCsv('fanatic-webinar-registrations.csv', formatWebinarRegistrationsCsv(rows))} disabled={loading || rows.length === 0}>Export CSV</button><button className="publish" type="button" onClick={onAddWebinar}>Add webinar</button></div></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {webinars.length === 0 ? <div className="management-empty"><p>No webinars set up.</p><span>Add a webinar block to take registrations, free or paid.</span><button className="small-action" type="button" onClick={onAddWebinar}>Create webinar</button></div> : <div className="webinar-summary-list">{webinars.map((webinar) => {
      const count = counts.get(webinar.id) || 0;
      const ended = isWebinarEnded(webinar);
      const live = liveIds.has(webinar.id);
      const status = !webinar.active ? 'Hidden' : !live ? 'Draft: publish to go live' : ended ? 'Ended' : 'Live';
      const time = Date.parse(webinar.startsAt || '');
      return <article className="webinar-summary" key={webinar.id}>
        <div><span className={`landing-page-status ${live && webinar.active && !ended ? 'is-published' : ''}`}>{status}</span><h3>{webinar.title}</h3><p>{Number.isFinite(time) ? `${dateFormat(time, { dateStyle: 'medium', timeStyle: 'short' }, webinar.timezone)} · ${webinar.timezone}` : 'Add a start time in the storefront editor'}{webinar.access === 'paid' ? ` · ${formatINR(webinar.price)}` : ' · Free'}</p>
          {ended && !webinar.replayUrl && <p className="webinar-hint">Add a replay link, or set a new date, in the editor.</p>}</div>
        <div className="webinar-capacity"><strong>{count} / {webinar.capacity || 50}</strong><span>registrations</span><button className="text-button" type="button" onClick={() => onEditBlock(webinar.id)}>Edit</button></div>
      </article>;
    })}</div>}
    <section className="webinar-registrations">
      <div className="dashboard-section-heading"><div><h3>Registrations</h3><p>Visible only to you.</p></div></div>
      {loading ? <div className="management-loading">Loading webinar registrations…</div> : rows.length === 0 ? <div className="management-empty"><p>No registrations yet.</p><span>Registrations appear here after someone signs up.</span></div> : <div className="appointment-list">{rows.slice(0, 200).map((registration) => <article className="appointment-row" key={registration.id}>
        <div className="appointment-date">{dateFormat(registration.starts_at)}</div>
        <div className="appointment-person"><b>{registration.customer_name}</b><a href={`mailto:${encodeURIComponent(registration.customer_email)}`}>{registration.customer_email}</a><p>{registration.webinar_title}</p></div>
        <div className="appointment-actions"><span>{registration.marketing_consent ? 'Opted in to updates' : 'No marketing consent'}</span><time dateTime={registration.created_at}>{dateFormat(registration.created_at, { month: 'short', day: 'numeric' })}</time></div>
      </article>)}</div>}
      {rows.length > 200 && <p className="customer-privacy-note">Showing the latest 200. Export CSV for all {rows.length}.</p>}
    </section>
  </section>;
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

const CONVERSION_EVENTS = { download: ['lead_submit', 'download'], webinar: ['webinar_registration'] };

export function InsightsView({ supabase, userId, blocks, socialLinks, timeZone }) {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState([]);
  const [bookingCounts, setBookingCounts] = useState(new Map());
  const [totals, setTotals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const since = new Date(Date.now() - (2 * days + 1) * 86_400_000).toISOString().slice(0, 10);
    Promise.all([
      supabase.from('creator_storefront_analytics').select('event_type,block_id,event_date,event_count,source').eq('creator_id', userId).gte('event_date', since).limit(20000),
      supabase.rpc('get_creator_booking_counts_by_block', { p_days: days }),
      supabase.rpc('get_creator_order_totals', { p_days: days }),
    ]).then(([analyticsResult, bookingResult, totalsResult]) => {
      if (!active) return;
      if (analyticsResult.error) setError(loadErrorMessage('page insights', analyticsResult.error));
      else setRows(analyticsResult.data || []);
      if (!bookingResult.error) setBookingCounts(new Map((bookingResult.data || []).map((row) => [row.block_id, Number(row.booking_count)])));
      if (!totalsResult.error) setTotals((totalsResult.data || [])[0] || null);
      setLoading(false);
    });
    return () => { active = false; };
  }, [days, supabase, userId]);

  const summary = useMemo(() => summarizeStorefrontAnalytics(rows, days, new Date(), timeZone || 'UTC'), [rows, days, timeZone]);
  const [showTable, setShowTable] = useState(false);
  const visits = useMemo(() => {
    const full = summarizeStorefrontAnalytics(rows, 2 * days, new Date(), timeZone || 'UTC');
    return splitPeriods(full.daily.map((day) => ({ date: day.date, value: day.pageViews + day.landingPageViews })), days);
  }, [rows, days, timeZone]);
  const visitTotals = { current: sumValues(visits.current), previous: sumValues(visits.previous) };
  const clicksByBlock = new Map(summary.contentRanks.map((item) => [item.id, item.count]));
  const eventsByBlock = rows.reduce((result, row) => {
    const key = `${row.event_type}:${row.block_id}`;
    result.set(key, (result.get(key) || 0) + Number(row.event_count || 0));
    return result;
  }, new Map());
  const funnel = blocks.filter((block) => block.type !== 'hero' && !isStructureBlock(block)).map((block) => {
    const clicks = clicksByBlock.get(block.id) || 0;
    const conversions = block.type === 'booking'
      ? bookingCounts.get(block.id) || 0
      : (CONVERSION_EVENTS[block.type] || []).reduce((sum, type) => sum + (eventsByBlock.get(`${type}:${block.id}`) || 0), 0)
        + (block.access === 'paid' && block.type === 'download' ? eventsByBlock.get(`purchase:${block.id}`) || 0 : 0);
    const tracksConversions = block.type === 'booking' || Boolean(CONVERSION_EVENTS[block.type]);
    return { block, clicks, conversions, tracksConversions };
  }).filter((row) => row.clicks > 0 || row.conversions > 0).sort((left, right) => right.clicks - left.clicks);
  const socialById = new Map(socialLinks.map((link) => [link.id, link]));
  const metric = (value) => (loading ? '…' : error ? 'N/A' : Number(value || 0).toLocaleString('en-IN'));
  const totalBookings = [...bookingCounts.values()].reduce((sum, count) => sum + count, 0);

  return <section className="insights-page">
    <div className="management-heading"><div><h2>Insights</h2><p>How people find and use your pages.</p></div><div className="management-actions"><label className="insight-range">Date range<select value={days} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></label><button className="ghost" type="button" disabled={loading || Boolean(error)} onClick={() => downloadCsv(`fanatic-insights-${days}d.csv`, formatDailyInsightsCsv(summary.daily))}>Export CSV</button></div></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <div className="insight-metrics">
      <article className="insight-metric"><span>Page views</span><strong>{metric(summary.pageViews)}</strong><small>Storefront loads</small></article>
      <article className="insight-metric"><span>Landing page views</span><strong>{metric(summary.landingPageViews)}</strong><small>Campaign pages</small></article>
      <article className="insight-metric"><span>Content clicks</span><strong>{metric(summary.contentClicks)}</strong><small>{summary.pageViews ? `${((summary.contentClicks / summary.pageViews) * 100).toFixed(1)}% of views` : 'Links and offers opened'}</small></article>
      <article className="insight-metric"><span>Bookings</span><strong>{metric(totalBookings)}</strong><small>Confirmed calls</small></article>
      <article className="insight-metric"><span>Signups</span><strong>{metric(summary.leadSubmissions + summary.webinarRegistrations)}</strong><small>Downloads and webinars</small></article>
      <article className="insight-metric"><span>Sales</span><strong>{loading ? '…' : totals ? formatINR(Number(totals.gross_paise)) || '₹0' : '₹0'}</strong><small>{totals ? `${Number(totals.paid_count)} orders · your share ${formatINR(Number(totals.creator_paise)) || '₹0'}` : 'Paid offers'}</small></article>
    </div>
    <section className="insight-panel chart-card">
      <div className="chart-head">
        <div>
          <h3>Daily visits</h3>
          <p className="chart-total"><strong>{error ? '—' : formatCount(visitTotals.current)}</strong>{!error && !loading && <Delta value={percentChange(visitTotals.current, visitTotals.previous)} current={visitTotals.current} />}<span>Storefront and landing page views vs the previous {days} days ({(timeZone || 'UTC').replaceAll('_', ' ')})</span></p>
        </div>
        <div className="chart-tools">
          <ChartLegend items={[{ label: `Last ${days} days`, kind: 'is-current' }, { label: `Previous ${days} days`, kind: 'is-previous' }]} />
          <button className={`icon-button ${showTable ? 'is-active' : ''}`} type="button" aria-pressed={showTable} aria-label="Show as table" title={showTable ? 'Show chart' : 'Show as table'} onClick={() => setShowTable((value) => !value)}><Icon name={showTable ? 'chart' : 'table'} size={16} /></button>
        </div>
      </div>
      {error ? <p className="management-empty">Page activity could not be loaded.</p>
        : showTable ? <ChartTable current={visits.current} previous={visits.previous} label={`Last ${days} days`} previousLabel={`Previous ${days} days`} />
        : <TrendChart key={days} current={visits.current} previous={visits.previous} label="Page views" height={260} loading={loading} empty={<><b>No visits yet</b><span>Share your page in your Instagram, TikTok or YouTube bio. Visits show up here within a minute.</span></>} />}
    </section>
    <section className="insight-panel">
      <div className="dashboard-section-heading"><div><h3>Content performance</h3><p>Clicks and what they turned into.</p></div></div>
      {funnel.length === 0 ? <p className="management-empty">Activity appears once visitors open your content.</p> : <table className="insight-table"><thead><tr><th scope="col">Content</th><th scope="col">Clicks</th><th scope="col">Conversions</th><th scope="col">Rate</th></tr></thead><tbody>
        {funnel.map(({ block, clicks, conversions, tracksConversions }) => <tr key={block.id}><th scope="row">{block.title || block.label}<small>{block.label}</small></th><td>{clicks}</td><td>{tracksConversions ? conversions : '—'}</td><td>{tracksConversions && clicks ? `${Math.min(100, (conversions / clicks) * 100).toFixed(0)}%` : '—'}</td></tr>)}
      </tbody></table>}
    </section>
    <section className="insight-breakdowns">
      <div className="insight-panel"><h3>Traffic sources</h3>{summary.sourceRanks.length === 0 ? <p className="management-empty">Sources appear as people visit. Use the tagged links from Share so each visit is credited to its platform.</p> : <BarList label="Page views by source" items={groupSources(summary.sourceRanks).slice(0, 8).map((item) => ({ key: item.source, label: item.source, value: item.count, icon: <SourceIcon source={item.source} />, meta: `${Math.round(item.share * 100)}%` }))} />}</div>
      <div className="insight-panel"><h3>Social links</h3>{summary.socialRanks.length === 0 ? <p className="management-empty">Clicks appear when visitors open a social profile.</p> : <BarList label="Clicks by social link" items={summary.socialRanks.slice(0, 8).map((item) => {
        const platform = socialById.get(item.id)?.platform;
        return { key: item.id, label: platform || 'Removed social link', value: item.count, icon: <span className="source-icon">{platform ? <SocialIcon platform={platform} size={13} /> : <Icon name="link" size={13} />}</span> };
      })} />}</div>
      <div className="insight-panel"><h3>Landing page actions</h3>{summary.landingPageRanks.length === 0 ? <p className="management-empty">CTA clicks appear when visitors use your landing pages.</p> : <BarList label="Clicks by landing page" items={summary.landingPageRanks.slice(0, 8).map((item) => ({ key: item.id, label: `/${item.id}`, value: item.count, icon: <span className="source-icon"><Icon name="file" size={13} /></span> }))} />}</div>
    </section>
    <p className="insight-privacy-note">Views count page loads, not unique visitors. Your own visits from this browser aren’t counted. Fanatic stores daily totals and referrer names only: no cookies, names, or IP addresses.</p>
  </section>;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function SettingsView({ supabase, userId, profile, email, busy, error, notice, onSave, onUpdateEmail, onUpdatePassword, onProfileChange, onAccountDeleted, extraPanels = null }) {
  const zones = useMemo(() => listTimezones(), []);
  const [displayName, setDisplayName] = useState(profile.display_name || '');
  const [handle, setHandle] = useState(profile.handle || '');
  const [bio, setBio] = useState(profile.bio || '');
  const [timezone, setTimezone] = useState(profile.timezone || getBrowserTimezone());
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accountError, setAccountError] = useState('');
  const [accountNotice, setAccountNotice] = useState('');
  const [accountBusy, setAccountBusy] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [showDelete, setShowDelete] = useState(false);
  const expectedHandle = profile.published_handle || profile.handle;

  useEffect(() => {
    setDisplayName(profile.display_name || '');
    setHandle(profile.handle || '');
    setBio(profile.bio || '');
    setTimezone(profile.timezone || getBrowserTimezone());
  }, [profile]);

  const run = async (key, action) => {
    setAccountBusy(key);
    setAccountError('');
    setAccountNotice('');
    try {
      await action();
    } catch (requestError) {
      setAccountError(requestError.message);
    } finally {
      setAccountBusy('');
    }
  };

  const submitEmail = (event) => {
    event.preventDefault();
    run('email', async () => {
      await onUpdateEmail(newEmail.trim());
      setNewEmail('');
      setAccountNotice('Check your inbox to confirm the new email address. Your current email stays active until you confirm.');
    });
  };

  const submitPassword = (event) => {
    event.preventDefault();
    if (newPassword.length < 8) return setAccountError('Use a password with at least 8 characters.');
    if (newPassword !== confirmPassword) return setAccountError('The passwords do not match.');
    return run('password', async () => {
      await onUpdatePassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setAccountNotice('Your password has been updated.');
    });
  };

  const saveTimezone = () => run('timezone', async () => {
    if (!isValidTimezone(timezone)) throw new Error('Choose a valid timezone.');
    const { data, error: updateError } = await supabase.from('creator_storefronts').update({ timezone }).eq('id', userId).select().single();
    if (updateError) throw new Error(`Could not save your timezone: ${updateError.message}`);
    onProfileChange(data);
    setAccountNotice('Timezone saved. Insights now use your local days.');
  });

  const exportData = () => run('export', async () => {
    const tables = [
      ['storefront', supabase.from('creator_storefronts').select('*').eq('id', userId)],
      ['landing_pages', supabase.from('creator_landing_pages').select('*').eq('creator_id', userId)],
      ['appointments', supabase.from('appointments').select('*').eq('creator_id', userId)],
      ['leads', supabase.from('creator_leads').select('*').eq('creator_id', userId)],
      ['webinar_registrations', supabase.from('creator_webinar_registrations').select('*').eq('creator_id', userId)],
      ['contact_profiles', supabase.from('creator_contact_profiles').select('*').eq('creator_id', userId)],
      ['orders', supabase.from('orders').select('*').eq('creator_id', userId)],
      ['analytics', supabase.from('creator_storefront_analytics').select('*').eq('creator_id', userId).limit(50000)],
    ];
    const results = await Promise.all(tables.map(([, query]) => query));
    const exportBody = { exported_at: new Date().toISOString(), account_email: email };
    tables.forEach(([name], index) => {
      // Strip customer manage tokens: they are bearer credentials for the customer, not the creator.
      exportBody[name] = results[index].error ? { error: results[index].error.message } : (results[index].data || []).map(({ manage_token: _token, ...row }) => row);
    });
    downloadFile(`fanatic-export-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(exportBody, null, 2), 'application/json');
    setAccountNotice('Your data export has downloaded. It contains customer personal data; store it securely.');
  });

  const deleteAccount = () => run('delete', async () => {
    const { error: deleteError } = await invokeFunction(supabase, 'delete-account', { confirm: deleteConfirm });
    if (deleteError) throw new Error(deleteError.message);
    await onAccountDeleted();
  });

  return <section className="settings-page">
    <div className="management-heading"><div><h2>Settings</h2><p>Your public page, account, and data.</p></div></div>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Public page</h3><p>These details appear on your creator page.</p></div>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); onSave({ displayName, handle, bio }); }}>
        <label>Creator name<input required maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label>
        <label>Page address<div className="settings-handle"><span>fanatic.page/s/</span><input required minLength={3} maxLength={30} value={handle} onChange={(event) => setHandle(event.target.value)} /></div></label>
        <p className="settings-help">Old page addresses keep forwarding if you change this.</p>
        <label>Short description<textarea rows="3" maxLength={300} value={bio} onChange={(event) => setBio(event.target.value)} /></label>
        <div className="settings-actions"><button className="publish" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save page details'}</button>{profile.published && <a className="text-button" href={`/s/${expectedHandle}`} target="_blank" rel="noreferrer">Open published page ↗</a>}</div>
        {error && <p className="settings-error" role="alert">{error}</p>}
        {notice && <p className="settings-notice" role="status">{notice}</p>}
      </form>
    </section>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Region</h3><p>Used for Insights days. Booking and webinar blocks have their own timezone.</p></div>
      <div className="settings-form">
        <TimezoneSelect value={timezone} zones={zones} onChange={setTimezone} label="Your timezone" />
        <button className="ghost" type="button" disabled={accountBusy === 'timezone' || timezone === profile.timezone} onClick={saveTimezone}>{accountBusy === 'timezone' ? 'Saving…' : 'Save timezone'}</button>
      </div>
    </section>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Email address</h3><p>Changing your email requires confirmation from your inbox.</p></div>
      <form className="settings-form" onSubmit={submitEmail}>
        <label>Current email<input type="email" value={email} readOnly /></label>
        <label>New email<input type="email" autoComplete="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label>
        <button className="ghost" type="submit" disabled={Boolean(accountBusy) || !newEmail.trim()}>{accountBusy === 'email' ? 'Updating…' : 'Change email'}</button>
      </form>
    </section>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Password</h3><p>Use at least 8 characters.</p></div>
      <form className="settings-form" onSubmit={submitPassword}>
        <label>New password<input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
        <label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>
        <button className="ghost" type="submit" disabled={Boolean(accountBusy) || !newPassword || !confirmPassword}>{accountBusy === 'password' ? 'Updating…' : 'Update password'}</button>
      </form>
    </section>
    {extraPanels}
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Your data</h3><p>Download everything Fanatic stores for your account, including your contacts.</p></div>
      <div className="settings-form"><button className="ghost" type="button" disabled={Boolean(accountBusy)} onClick={exportData}>{accountBusy === 'export' ? 'Preparing…' : 'Export my data (JSON)'}</button></div>
    </section>
    <section className="settings-panel danger-zone">
      <div className="settings-panel-heading"><h3>Delete account</h3><p>Removes your page, landing pages, files, contacts, bookings, and sign-in. Paid order records are kept, without your account, for tax law. This can’t be undone.</p></div>
      {!showDelete ? <button className="remove-link" type="button" onClick={() => setShowDelete(true)}>Delete my account…</button> : <div className="settings-form">
        <label>Type <b>{expectedHandle}</b> to confirm<input autoComplete="off" value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} /></label>
        <div className="settings-actions"><button className="danger" type="button" disabled={accountBusy === 'delete' || deleteConfirm.trim().toLowerCase() !== String(expectedHandle).toLowerCase()} onClick={deleteAccount}>{accountBusy === 'delete' ? 'Deleting…' : 'Permanently delete account'}</button><button className="text-button" type="button" onClick={() => { setShowDelete(false); setDeleteConfirm(''); }}>Keep my account</button></div>
      </div>}
    </section>
    {accountError && <p className="settings-error" role="alert">{accountError}</p>}
    {accountNotice && <p className="settings-notice" role="status">{accountNotice}</p>}
  </section>;
}

// ---------------------------------------------------------------------------
// Income: Razorpay Route payouts, orders, refunds
// ---------------------------------------------------------------------------

const PAYOUT_STATUS = {
  not_started: ['Not set up', 'Connect your bank account to sell bookings, downloads, and webinars.'],
  created: ['Setup incomplete', 'Finish the form below to submit your details to Razorpay.'],
  needs_clarification: ['Action needed', 'Razorpay needs more information. Check the items below and resubmit.'],
  under_review: ['Under review', 'Razorpay is verifying your details. This usually takes 1-3 working days.'],
  activated: ['Active', 'You can publish paid offers. Razorpay settles your share to your bank.'],
  suspended: ['Suspended', 'Razorpay has paused payouts for this account. Contact support.'],
  rejected: ['Rejected', 'Razorpay could not verify these details. Contact support.'],
};

const BUSINESS_TYPES = [['individual', 'Individual'], ['proprietorship', 'Sole proprietorship'], ['partnership', 'Partnership'], ['llp', 'LLP'], ['private_limited', 'Private limited company']];

function PayoutForm({ email, onSubmit, busy }) {
  const [values, setValues] = useState({ legalName: '', businessType: 'individual', email, phone: '', pan: '', street1: '', street2: '', city: '', state: '', postalCode: '', accountNumber: '', ifsc: '', beneficiaryName: '', acceptTerms: false });
  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  return <form className="settings-form payout-form" autoComplete="off" onSubmit={async (event) => {
    event.preventDefault();
    const submitted = await onSubmit({
      action: 'start',
      legalName: values.legalName,
      businessType: values.businessType,
      email: values.email,
      phone: values.phone,
      pan: values.pan,
      address: { street1: values.street1, street2: values.street2, city: values.city, state: values.state, postalCode: values.postalCode },
      bank: { accountNumber: values.accountNumber, ifsc: values.ifsc, beneficiaryName: values.beneficiaryName || values.legalName },
      acceptTerms: values.acceptTerms,
    });
    // Do not keep PAN or account number in memory longer than needed.
    if (submitted) setValues((current) => ({ ...current, pan: '', accountNumber: '' }));
  }}>
    <div className="form-grid">
      <label>Legal name (as on PAN)<input required maxLength={120} value={values.legalName} onChange={set('legalName')} /></label>
      <label>Business type<select value={values.businessType} onChange={set('businessType')}>{BUSINESS_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>Email<input type="email" required value={values.email} onChange={set('email')} /></label>
      <label>Phone<input type="tel" required inputMode="tel" pattern="[+0-9 ]{10,16}" value={values.phone} onChange={set('phone')} placeholder="98765 43210" /></label>
      <label>PAN<input required maxLength={10} pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" value={values.pan} onChange={set('pan')} placeholder="ABCDE1234F" autoComplete="off" spellCheck={false} /></label>
      <label>Address line 1<input required maxLength={100} value={values.street1} onChange={set('street1')} /></label>
      <label>Address line 2 <span>(optional)</span><input maxLength={100} value={values.street2} onChange={set('street2')} /></label>
      <label>City<input required maxLength={40} value={values.city} onChange={set('city')} /></label>
      <label>State<input required maxLength={40} value={values.state} onChange={set('state')} placeholder="Karnataka" /></label>
      <label>PIN code<input required inputMode="numeric" pattern="[1-9][0-9]{5}" maxLength={6} value={values.postalCode} onChange={set('postalCode')} /></label>
      <label>Bank account number<input required inputMode="numeric" pattern="[0-9]{9,18}" maxLength={18} value={values.accountNumber} onChange={set('accountNumber')} autoComplete="off" /></label>
      <label>IFSC<input required maxLength={11} pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" value={values.ifsc} onChange={set('ifsc')} placeholder="HDFC0001234" spellCheck={false} /></label>
      <label>Account holder name <span>(if different)</span><input maxLength={120} value={values.beneficiaryName} onChange={set('beneficiaryName')} /></label>
    </div>
    <label className="consent-field"><input type="checkbox" required checked={values.acceptTerms} onChange={set('acceptTerms')} /><span>I agree to <a href="https://razorpay.com/terms/" target="_blank" rel="noopener noreferrer">Razorpay’s terms</a> and the <a href="/terms" target="_blank" rel="noopener">Fanatic seller terms</a>, and confirm these details are mine.</span></label>
    <p className="settings-help">Your PAN and bank details go straight to Razorpay for verification. Fanatic keeps only the last 4 digits of your account.</p>
    <button className="publish" type="submit" disabled={busy}>{busy ? 'Submitting to Razorpay…' : 'Submit for verification'}</button>
  </form>;
}

export function IncomeView({ supabase, userId, email, blocks, payout, onPayoutChange }) {
  const [orders, setOrders] = useState([]);
  const [totals, setTotals] = useState({ month: null, all: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRefund, setConfirmRefund] = useState('');
  const [showForm, setShowForm] = useState(false);
  const status = payout?.status || 'not_started';
  const [statusLabel, statusHelp] = PAYOUT_STATUS[status] || PAYOUT_STATUS.not_started;
  const paidOffers = blocks.filter((block) => block.type !== 'hero' && block.access === 'paid');
  const sales = useMemo(() => splitPeriods(bucketDaily(orders, {
    days: 60,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    dateOf: (order) => order.paid_at || order.created_at,
    weight: (order) => orderNetPaise(order) / 100,
  }), 30), [orders]);
  const salesTotals = { current: sumValues(sales.current), previous: sumValues(sales.previous) };

  const load = async () => {
    const [orderResult, monthResult, allResult] = await Promise.all([
      supabase.from('orders')
        .select('id,created_at,paid_at,title,block_type,customer_name,customer_email,status,fulfillment_status,fulfillment_error,amount_paise,platform_fee_paise,creator_amount_paise,refunded_paise,razorpay_payment_id')
        .eq('creator_id', userId)
        .in('status', ['paid', 'refunded', 'partially_refunded'])
        .order('created_at', { ascending: false })
        .limit(500),
      supabase.rpc('get_creator_order_totals', { p_days: 30 }),
      supabase.rpc('get_creator_order_totals', { p_days: 3650 }),
    ]);
    if (orderResult.error) setError(loadErrorMessage('orders', orderResult.error));
    else setOrders(orderResult.data || []);
    setTotals({ month: monthResult.data?.[0] ?? null, all: allResult.data?.[0] ?? null });
    setLoading(false);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [supabase, userId]);

  async function submitOnboarding(body) {
    setBusy('payout');
    setError('');
    setNotice('');
    const { data, error: onboardingError } = await invokeFunction(supabase, 'payout-onboarding', body);
    setBusy('');
    if (onboardingError) {
      setError(onboardingError.message);
      return false;
    }
    onPayoutChange({ ...payout, ...{ status: data.status, requirements: data.requirements, bank_account_last4: data.bankAccountLast4, bank_ifsc: data.bankIfsc, legal_name: data.legalName } });
    setShowForm(false);
    setNotice(data.status === 'activated' ? 'Payouts are active.' : 'Submitted to Razorpay. We’ll update the status as it changes.');
    return true;
  }

  async function refund(order) {
    setBusy(order.id);
    setError('');
    setNotice('');
    const { data, error: refundError } = await invokeFunction(supabase, 'refund-order', { orderId: order.id });
    setBusy('');
    setConfirmRefund('');
    if (refundError) {
      setError(refundError.message);
      return;
    }
    setNotice(`Refund started (${data.refundId}). The customer receives it in 5-7 working days.`);
    load();
  }

  const requirements = Array.isArray(payout?.requirements) ? payout.requirements : [];
  const canSubmit = ['not_started', 'created', 'needs_clarification'].includes(status);
  const money = (value) => formatINR(Number(value || 0)) || '₹0';

  return <section className="management-page income-page">
    <div className="management-heading"><div><h2>Income</h2><p>Sell bookings, downloads, and webinars. Buyers pay by UPI, card, or netbanking through Razorpay.</p></div><button className="ghost" type="button" disabled={orders.length === 0} onClick={() => downloadCsv('fanatic-orders.csv', formatOrdersCsv(orders))}>Export CSV</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}

    <section className={`income-status payout-${status}`}>
      <div><span>Payouts</span><strong>{statusLabel}</strong></div>
      <p>{statusHelp}{payout?.bank_account_last4 ? ` Settling to account ••••${payout.bank_account_last4} (${payout.bank_ifsc}).` : ''}</p>
      <div className="settings-actions">
        {canSubmit && !showForm && <button className="publish" type="button" onClick={() => setShowForm(true)}>{status === 'not_started' ? 'Set up payouts' : 'Continue setup'}</button>}
        {status !== 'not_started' && <button className="ghost" type="button" disabled={busy === 'payout'} onClick={() => submitOnboarding({ action: 'refresh' })}>{busy === 'payout' ? 'Checking…' : 'Refresh status'}</button>}
      </div>
      {requirements.length > 0 && <ul className="payout-requirements">{requirements.map((item, index) => <li key={index}>{String(item.field_reference || item.reason_code || 'Additional information').replaceAll('_', ' ')}{item.resolution_url ? '' : ''}</li>)}</ul>}
    </section>
    {showForm && canSubmit && <section className="settings-panel"><div className="settings-panel-heading"><h3>Payout details</h3><p>Verified by Razorpay under RBI KYC rules.</p></div><PayoutForm email={email} busy={busy === 'payout'} onSubmit={submitOnboarding} /><button className="text-button" type="button" onClick={() => setShowForm(false)}>Cancel</button></section>}

    <div className="insight-metrics income-metrics">
      <article className="insight-metric"><span>Sales, last 30 days</span><strong>{loading ? '…' : money(totals.month?.gross_paise)}</strong><small>{totals.month ? `${Number(totals.month.paid_count)} orders` : 'No orders yet'}</small></article>
      <article className="insight-metric"><span>Your share, last 30 days</span><strong>{loading ? '…' : money(Number(totals.month?.creator_paise || 0))}</strong><small>After Fanatic’s fee</small></article>
      <article className="insight-metric"><span>Refunded, last 30 days</span><strong>{loading ? '…' : money(totals.month?.refunded_paise)}</strong><small>Reversed from your share</small></article>
      <article className="insight-metric"><span>All-time sales</span><strong>{loading ? '…' : money(totals.all?.gross_paise)}</strong><small>{totals.all ? `${Number(totals.all.paid_count)} orders` : ''}</small></article>
    </div>

    {!error && <section className="card chart-card">
      <div className="chart-head">
        <div>
          <h3>Daily sales</h3>
          <p className="chart-total"><strong>{loading ? '…' : formatRupees(salesTotals.current)}</strong>{!loading && <Delta value={percentChange(salesTotals.current, salesTotals.previous)} current={salesTotals.current} />}<span>After refunds, vs {formatRupees(salesTotals.previous)} in the previous 30 days</span></p>
        </div>
      </div>
      <TrendChart variant="columns" current={sales.current} previous={sales.previous} label="Sales" formatValue={formatRupees} formatTick={formatTickRupees} height={220} loading={loading} empty={<><b>No sales in the last 30 days</b><span>{status === 'activated' ? 'Set a price on a booking, download or webinar, then share your page.' : 'Set up payouts, then set a price on a booking, download or webinar.'}</span></>} />
    </section>}

    <div className="appointment-group"><h3>Orders <span>{orders.length}</span></h3>
      {loading ? <div className="management-loading">Loading orders…</div> : orders.length === 0 ? <div className="management-empty"><p>No sales yet.</p><span>Set a booking, download, or webinar to Paid in the storefront editor.</span></div> : <div className="appointment-list">{orders.map((order) => {
        const refundable = ['paid', 'partially_refunded'].includes(order.status) && order.refunded_paise < order.amount_paise;
        return <article className="appointment-row order-row" key={order.id}>
          <div className="appointment-date">{dateFormat(order.paid_at || order.created_at, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
          <div className="appointment-person"><b>{order.customer_name}</b><a href={`mailto:${encodeURIComponent(order.customer_email)}`}>{order.customer_email}</a><p>{order.title} · {order.block_type}{order.fulfillment_status === 'failed' ? ' · not delivered (auto-refunded)' : ''}</p></div>
          <div className="appointment-actions">
            <strong>{money(order.amount_paise)}<small> · you get {money(order.creator_amount_paise)}</small></strong>
            <span className={`order-status status-${order.status}`}>{order.status === 'partially_refunded' ? `Refunded ${money(order.refunded_paise)}` : order.status === 'refunded' ? 'Refunded' : 'Paid'}</span>
            {refundable && (confirmRefund === order.id
              ? <ConfirmInline message={`Refund ${money(order.amount_paise - order.refunded_paise)} to ${order.customer_name}? Your share is reversed from your settlements.${order.block_type === 'booking' ? ' The booking is cancelled.' : ''}`} confirmLabel="Refund" busy={busy === order.id} onConfirm={() => refund(order)} onCancel={() => setConfirmRefund('')} />
              : <button className="small-action" type="button" onClick={() => setConfirmRefund(order.id)}>Refund</button>)}
          </div>
        </article>;
      })}</div>}
    </div>

    <div className="appointment-group"><h3>Paid offers <span>{paidOffers.length}</span></h3>
      {paidOffers.length === 0 ? <div className="management-empty"><p>No paid offers yet.</p><span>Set Access to Paid on a booking, download, or webinar block.</span></div> : <div className="paid-offer-list">{paidOffers.map((block) => <article className="paid-offer-row" key={block.id}>
        <div><span>{block.label}</span><b>{block.title}</b><small>{block.copy}</small></div>
        <strong>{block.price ? formatINR(block.price) : 'Price not set'}</strong>
        <span className="offer-status">{NATIVE_PAID_TYPES.includes(block.type) ? (status === 'activated' ? 'Fanatic checkout' : 'Needs payouts') : 'External checkout'}</span>
      </article>)}</div>}
    </div>
    <p className="income-footnote">Each order shows Fanatic’s fee and your share. Razorpay settles your share to your bank on its standard schedule. GST and TDS/TCS obligations depend on your registration; check with your accountant.</p>
  </section>;
}
