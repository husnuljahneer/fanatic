import { useEffect, useMemo, useRef, useState } from 'react';
import { NATIVE_PAID_TYPES, designVariables, formatINR, normalizeDesign, normalizeWebUrl } from './storefront.js';
import { formatCalendarDate, getBrowserTimezone, getCalendarDateKeys, isValidTimezone, normalizeAvailability } from './appointments.js';
import { StorefrontPreview, getAnalyticsSource } from './storefront-view.jsx';
import { CheckoutCancelled, payForOffer } from './checkout.js';
import { MembershipDialog } from './membership-public.jsx';
import { PurchaseExtras, QuestionDialog, useCheckoutExtras } from './commerce-public.jsx';
import { LoadingScreen, copyText, downloadIcs, manageUrl, shareOrCopy, useDialog, usePageMeta } from './ui.jsx';
import { Icon, Logo } from './icons.jsx';
import { pixelEvent } from './pixels.js';
import { PixelConsent } from './consent-bar.jsx';

// Database exceptions raised on purpose (SQLSTATE P0001) and Edge Function errors are written for
// visitors. Anything else (permissions, missing functions, outages) gets a generic message.
const INTERNAL_CODES = /^(42|PGRST|08|53|57|XX)/;
export function friendlyError(error, fallback = 'Something went wrong on our side. Please try again in a moment.') {
  if (!error) return fallback;
  if (error.code && error.code !== 'P0001' && INTERNAL_CODES.test(error.code)) return fallback;
  if (error.status >= 500 && !error.message) return fallback;
  return error.message || fallback;
}

const OWN_HANDLES_KEY = 'fanatic:own-handles';
// The studio records the creator's own handles so their visits are not counted as page views.
function isOwnHandle(handle) {
  try {
    return JSON.parse(localStorage.getItem(OWN_HANDLES_KEY) || '[]').includes(handle);
  } catch {
    return false;
  }
}

function track(client, handle, eventType, blockId) {
  if (!client || isOwnHandle(handle)) return;
  client.rpc('record_creator_storefront_event', {
    p_storefront_handle: handle,
    p_event_type: eventType,
    p_block_id: blockId ?? null,
    p_source: getAnalyticsSource(),
  }).then(({ error }) => {
    if (error) console.warn(`Analytics event not recorded: ${error.message}`);
  });
}

function formatInZone(timestamp, timeZone, options) {
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone, ...options }).format(new Date(timestamp));
  } catch {
    return new Intl.DateTimeFormat('en-IN', options).format(new Date(timestamp));
  }
}

function dateKeyInZone(timestamp, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function PublicMessage({ title, children }) {
  return <main className="brand-screen"><section className="brand-card brand-message"><a href="/" aria-label="Fanatic home"><Logo /></a><h1>{title}</h1>{children}<a className="ghost" href="/">Go to Fanatic</a></section></main>;
}

export function NotFoundPage() {
  usePageMeta({ title: 'Page not found | Fanatic', description: 'This page does not exist.' });
  return <PublicMessage title="Page not found."><p>The address may be mistyped, or the page may have moved.</p></PublicMessage>;
}

function ShareButton({ title }) {
  const [status, setStatus] = useState('');
  return <div className="public-share">
    <button type="button" onClick={async () => {
      const result = await shareOrCopy({ title, url: window.location.href.split('?')[0] });
      setStatus(result === 'copied' ? 'Link copied' : result === 'failed' ? 'Copy the address bar to share' : '');
      if (result === 'copied' || result === 'failed') setTimeout(() => setStatus(''), 2500);
    }} aria-label="Share this page"><Icon name="share" size={16} /><span>Share</span></button>
    {status && <span role="status">{status}</span>}
  </div>;
}

function ManageLinkNote({ token }) {
  const [copied, setCopied] = useState(false);
  if (!token) return null;
  const url = manageUrl(token);
  return <div className="manage-link-note">
    <p>Save this private link to {''}<b>view, cancel, or delete your details</b> later. Fanatic doesn’t email it to you.</p>
    <div><a href={url} target="_blank" rel="noopener noreferrer">Open my manage page</a><button type="button" onClick={async () => { setCopied(await copyText(url)); setTimeout(() => setCopied(false), 2000); }}>{copied ? 'Copied' : 'Copy link'}</button></div>
  </div>;
}

function ConsentField() {
  return <label className="consent-field"><input type="checkbox" name="marketing_consent" /><span>Send me occasional updates from this creator. I can withdraw this anytime. <a href="/privacy" target="_blank" rel="noopener">Privacy notice</a></span></label>;
}

// ---------------------------------------------------------------------------
// Storefront
// ---------------------------------------------------------------------------

export function PublicStorefront({ supabase, handle }) {
  const [store, setStore] = useState(null);
  const [loading, setLoading] = useState(Boolean(supabase));
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null);
  const viewTracked = useRef(false);

  useEffect(() => {
    let active = true;
    supabase.rpc('get_published_storefront', { p_storefront_handle: handle }).then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(friendlyError(readError));
      else {
        const publishedStore = data?.[0] ?? null;
        if (publishedStore?.handle && publishedStore.handle !== handle) {
          const currentUrl = new URL(window.location.href);
          currentUrl.pathname = `/s/${publishedStore.handle}`;
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
        }
        setStore(publishedStore);
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [handle, supabase]);

  const currentHandle = store?.handle || handle;
  const design = useMemo(() => normalizeDesign(store?.design), [store]);
  usePageMeta({
    title: store ? `${store.display_name} (@${currentHandle}) | Fanatic` : '',
    description: store?.bio || '',
    image: normalizeWebUrl(design.heroImage) || normalizeWebUrl(design.avatarUrl) || '',
    url: store ? `${window.location.origin}/s/${currentHandle}` : '',
  });

  useEffect(() => {
    if (!store || viewTracked.current) return;
    viewTracked.current = true;
    track(supabase, currentHandle, 'page_view');
  }, [currentHandle, store, supabase]);

  if (loading) return <LoadingScreen label="Loading page…" />;
  if (error) return <PublicMessage title="Page unavailable"><p>{error}</p></PublicMessage>;
  if (!store) return <PublicMessage title="This page isn’t live yet."><p>It may be unpublished, or the address may be incorrect.</p></PublicMessage>;

  const blocks = Array.isArray(store.blocks) ? store.blocks : [];
  const socialLinks = Array.isArray(store.social_links) ? store.social_links : [];
  // Name and bio come from the profile columns; the published hero block adds the badge and stats.
  const heroBlock = blocks.find((block) => block?.type === 'hero') || {};
  const profile = { ...heroBlock, id: 'published-profile', type: 'hero', title: store.display_name, copy: store.bio, active: true };
  const open = (block) => {
    pixelEvent('ViewContent', block);
    setDialog(block);
  };
  // onOpenOffer (thank-you offers) closes the finished dialog first so the next one starts fresh.
  const dialogProps = { supabase, handle: currentHandle, block: dialog, creatorName: store.display_name, themeColor: design.accent, onClose: () => setDialog(null), blocks, onOpenOffer: (next) => { setDialog(null); window.setTimeout(() => open(next), 0); } };

  return <main className={`public-page layout-${design.layout}`} style={designVariables(design)}>
    <ShareButton title={store.display_name} />
    <StorefrontPreview blocks={[profile, ...blocks]} socialLinks={socialLinks} design={design} preview="Desktop" variables={designVariables(design)} handle={currentHandle} interactive onBook={open} onDownload={open} onWebinar={open} onBuy={open} onTrackClick={(eventType, blockId) => track(supabase, currentHandle, eventType, blockId)} />
    <PixelConsent supabase={supabase} handle={currentHandle} />
    {dialog?.type === 'booking' && <BookingDialog {...dialogProps} />}
    {dialog?.type === 'download' && <DownloadDialog {...dialogProps} />}
    {dialog?.type === 'webinar' && <WebinarDialog {...dialogProps} />}
    {dialog?.type === 'membership' && <MembershipDialog {...dialogProps} />}
    {dialog?.type === 'question' && <QuestionDialog {...dialogProps} kit={{ DialogShell, ManageLinkNote, ConsentField, runCheckout }} />}
  </main>;
}

export function PublicLandingPage({ supabase, handle, slug }) {
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const viewTracked = useRef(false);

  useEffect(() => {
    let active = true;
    supabase.rpc('get_published_landing_page', { p_storefront_handle: handle, p_slug: slug }).then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(friendlyError(readError));
      else {
        const publishedPage = data?.[0] ?? null;
        if (publishedPage?.creator_handle && publishedPage.creator_handle !== handle) {
          window.history.replaceState({}, '', `/p/${publishedPage.creator_handle}/${publishedPage.slug}`);
        }
        setPage(publishedPage);
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [handle, slug, supabase]);

  const design = useMemo(() => normalizeDesign({ ...page?.design, heroImage: page?.image_url || page?.design?.heroImage }), [page]);
  usePageMeta({
    title: page ? `${page.title} | ${page.creator_name}` : '',
    description: page?.description?.slice(0, 200) || '',
    image: normalizeWebUrl(page?.image_url) || '',
    url: page ? `${window.location.origin}/p/${page.creator_handle}/${page.slug}` : '',
  });

  useEffect(() => {
    if (!page || viewTracked.current) return;
    viewTracked.current = true;
    track(supabase, page.creator_handle, 'landing_page_view', page.slug);
  }, [page, supabase]);

  if (loading) return <LoadingScreen label="Loading page…" />;
  if (error) return <PublicMessage title="Page unavailable"><p>{error}</p></PublicMessage>;
  if (!page) return <PublicMessage title="This page isn’t live yet."><p>It may be unpublished, or the address may be incorrect.</p></PublicMessage>;

  const profile = { id: 'landing-page-profile', type: 'hero', title: page.title, copy: page.description, active: true };
  const ctaUrl = normalizeWebUrl(page.cta_url);
  const cta = { id: page.slug, type: 'link', label: 'Landing page link', title: page.cta_text, copy: '', url: ctaUrl || '', active: Boolean(ctaUrl) };

  return <main className={`public-page layout-${design.layout}`} style={designVariables(design)}>
    <ShareButton title={page.title} />
    <StorefrontPreview blocks={[profile, cta]} socialLinks={[]} design={design} preview="Desktop" variables={designVariables(design)} handle={page.creator_handle} interactive onTrackClick={() => track(supabase, page.creator_handle, 'landing_page_click', page.slug)} />
    <PixelConsent supabase={supabase} handle={page.creator_handle} />
  </main>;
}

// ---------------------------------------------------------------------------
// Offer dialogs
// ---------------------------------------------------------------------------

function DialogShell({ labelledBy, onClose, closeLabel, children }) {
  const ref = useDialog(onClose);
  return <div className="booking-backdrop" onClick={onClose}>
    <section ref={ref} className="booking-dialog" role="dialog" aria-modal="true" aria-labelledby={labelledBy} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grabber" aria-hidden="true" />
      <button className="booking-close" type="button" aria-label={closeLabel} onClick={onClose}><Icon name="x" size={18} /></button>
      {children}
    </section>
  </div>;
}

function usePaidOffer(block) {
  const paid = block.access === 'paid' && NATIVE_PAID_TYPES.includes(block.type);
  return { paid, price: paid ? formatINR(block.price) : '' };
}

async function runCheckout(supabase, request, themeColor, setError) {
  pixelEvent('InitiateCheckout', { id: request.blockId });
  try {
    const result = await payForOffer(supabase, request, { themeColor });
    // amount is the server's order amount in paise, not a browser-side price.
    pixelEvent('Purchase', { id: request.blockId, valueInr: Number(result?.amount) / 100 });
    return result;
  } catch (checkoutError) {
    setError(checkoutError instanceof CheckoutCancelled ? checkoutError.message : friendlyError(checkoutError));
    return null;
  }
}

export function BookingDialog({ supabase, handle, block, creatorName, themeColor, onClose, blocks, onOpenOffer }) {
  const availability = normalizeAvailability(block.availability);
  const creatorZone = isValidTimezone(availability.timezone) ? availability.timezone : 'Asia/Kolkata';
  const visitorZone = getBrowserTimezone();
  const [displayZone, setDisplayZone] = useState(visitorZone && visitorZone !== creatorZone ? visitorZone : creatorZone);
  const { paid, price } = usePaidOffer(block);
  const extras = useCheckoutExtras({ supabase, handle, block, paid, blocks, onOpenOffer });
  const [slots, setSlots] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedSlot, setSelectedSlot] = useState('');
  const [slotLoading, setSlotLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [booked, setBooked] = useState(null);

  useEffect(() => {
    let active = true;
    supabase.rpc('get_available_appointment_slots', { p_storefront_handle: handle, p_block_id: block.id, p_days: availability.windowDays }).then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setLoadError(friendlyError(readError));
      else setSlots(Array.isArray(data) ? data : []);
      setSlotLoading(false);
    });
    return () => { active = false; };
  }, [availability.windowDays, block.id, handle, supabase]);

  const slotsByDate = useMemo(() => {
    const groups = new Map();
    for (const slot of slots) {
      const key = dateKeyInZone(slot.slot_start, displayZone);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(slot);
    }
    return groups;
  }, [displayZone, slots]);
  const dateKeys = getCalendarDateKeys(displayZone, Math.min(availability.windowDays + 1, 61));
  const activeDate = slotsByDate.has(selectedDate) ? selectedDate : [...slotsByDate.keys()][0] || '';
  const dateSlots = slotsByDate.get(activeDate) || [];
  const selected = slots.find((slot) => slot.slot_start === selectedSlot);
  const timeLabel = (timestamp) => formatInZone(timestamp, displayZone, { hour: 'numeric', minute: '2-digit' });

  async function submitBooking(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    const customer = { name: String(form.get('customer_name') || ''), email: String(form.get('customer_email') || ''), phone: String(form.get('customer_phone') || ''), note: String(form.get('customer_note') || '') };
    try {
      if (paid) {
        const result = extras.keep(await runCheckout(supabase, extras.request({ handle, blockId: block.id, slotStart: selectedSlot, ...customer, source: getAnalyticsSource() }), themeColor, setError));
        if (result) setBooked({ id: result.appointmentId, token: result.manageToken, meetingUrl: result.meetingUrl, location: result.location, start: result.startsAt, end: result.endsAt, paymentId: result.paymentId });
        return;
      }
      const { data, error: bookingError } = await supabase.rpc('create_creator_appointment', {
        p_storefront_handle: handle,
        p_block_id: block.id,
        p_slot_start: selectedSlot,
        p_customer_name: customer.name,
        p_customer_email: customer.email,
        p_customer_note: customer.note,
      });
      if (bookingError) {
        setError(friendlyError(bookingError));
        return;
      }
      const row = Array.isArray(data) ? data[0] : data;
      setBooked({ id: row.appointment_id, token: row.manage_token, meetingUrl: row.meeting_url, location: row.location, start: row.starts_at, end: row.ends_at });
      pixelEvent('Lead', block);
    } finally {
      setBusy(false);
    }
  }

  if (booked) {
    const meetingUrl = normalizeWebUrl(booked.meetingUrl);
    return <DialogShell labelledBy="booking-title" closeLabel="Close booking dialog" onClose={onClose}>
      <div className="booking-confirmation">
        <span className="confirm-badge" aria-hidden="true"><Icon name="check" size={26} strokeWidth={2.5} /></span>
        <span className="booking-eyebrow">{paid ? 'Paid · booking confirmed' : 'Booking confirmed'}</span>
        <h2 id="booking-title">{block.title}</h2>
        <p>{formatInZone(booked.start, displayZone, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ({displayZone.replaceAll('_', ' ')}) with {creatorName}.</p>
        {booked.location && <p className="booking-location">Where: {booked.location}</p>}
        {meetingUrl && <a className="booking-submit webinar-meeting-link" href={meetingUrl} target="_blank" rel="noopener noreferrer">Open meeting link</a>}
        <button className={meetingUrl ? 'booking-secondary' : 'booking-submit'} type="button" onClick={() => downloadIcs('fanatic-booking.ics', {
          uid: booked.id,
          start: booked.start,
          end: booked.end,
          title: `${block.title} with ${creatorName}`,
          description: [block.copy, meetingUrl && `Join: ${meetingUrl}`, booked.token && `Manage or cancel: ${manageUrl(booked.token)}`].filter(Boolean).join('\n\n'),
          location: meetingUrl || booked.location || '',
          url: meetingUrl || '',
        })}>Add to calendar</button>
        {booked.paymentId && <p className="download-privacy-note">Payment ID {booked.paymentId}. Keep it for your records.</p>}
        <ManageLinkNote token={booked.token} />
        {extras.followUp}
      </div>
    </DialogShell>;
  }

  return <DialogShell labelledBy="booking-title" closeLabel="Close booking dialog" onClose={onClose}>
    <span className="booking-eyebrow">{paid ? `Paid session · ${price}` : `Book with ${creatorName}`}</span>
    <h2 id="booking-title">{block.title}</h2>
    <p className="booking-description">{block.copy}</p>
    {block.location && <p className="booking-location">Where: {block.location}</p>}
    <div className="booking-timezone">
      <span>Calls last {availability.durationMinutes} minutes. Times in</span>
      <select aria-label="Show times in timezone" value={displayZone} onChange={(event) => { setDisplayZone(event.target.value); setSelectedSlot(''); }}>
        {[...new Set([visitorZone, creatorZone])].filter(isValidTimezone).map((zone) => <option key={zone} value={zone}>{zone === visitorZone ? `your time (${zone.replaceAll('_', ' ')})` : `creator’s time (${zone.replaceAll('_', ' ')})`}</option>)}
      </select>
    </div>
    {slotLoading ? <div className="booking-loading">Loading available times…</div> : <>
      <div className="booking-calendar" aria-label="Choose a date">
        {dateKeys.map((dateKey) => {
          const available = slotsByDate.has(dateKey);
          return <button key={dateKey} type="button" disabled={!available} aria-pressed={activeDate === dateKey} onClick={() => { setSelectedDate(dateKey); setSelectedSlot(''); }}>
            <small>{formatCalendarDate(dateKey, { weekday: 'short' })}</small>
            <b>{formatCalendarDate(dateKey, { day: 'numeric' })}</b>
          </button>;
        })}
      </div>
      {loadError && <p className="booking-error" role="alert">{loadError}</p>}
      {!loadError && slots.length === 0 && <p className="booking-empty">No times are available right now. Check back soon.</p>}
      {dateSlots.length > 0 && <div className="booking-times">
        <h3>{formatCalendarDate(activeDate, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
        <div>{dateSlots.map((slot) => <button key={slot.slot_start} type="button" aria-pressed={selectedSlot === slot.slot_start} onClick={() => setSelectedSlot(slot.slot_start)}>{timeLabel(slot.slot_start)}</button>)}</div>
      </div>}
      <form className="booking-form" onSubmit={submitBooking}>
        <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
        <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
        {paid && <label>Phone <span>(optional, for UPI)</span><input name="customer_phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={16} pattern="[+0-9 ]{8,16}" /></label>}
        <label>Note for the creator <span>(optional)</span><textarea name="customer_note" rows="2" maxLength={500} /></label>
        {extras.fields}
        {error && <p className="booking-error" role="alert">{error}</p>}
        {selected && <p className="booking-summary">{formatInZone(selected.slot_start, displayZone, { weekday: 'short', month: 'short', day: 'numeric' })} at {timeLabel(selected.slot_start)}</p>}
        <button className="booking-submit" type="submit" disabled={!selectedSlot || busy}>{busy ? (paid ? 'Opening checkout…' : 'Confirming…') : paid ? extras.payLabel('and book') : 'Confirm free booking'}</button>
        <p className="download-privacy-note">By booking you share your details with {creatorName}. <a href="/privacy" target="_blank" rel="noopener">Privacy notice</a></p>
      </form>
    </>}
  </DialogShell>;
}

export function DownloadDialog({ supabase, handle, block, creatorName, themeColor, onClose, blocks, onOpenOffer }) {
  const { paid, price } = usePaidOffer(block);
  const extras = useCheckoutExtras({ supabase, handle, block, paid, blocks, onOpenOffer });
  const requiresDetails = block.access === 'lead' || paid;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  async function requestDownload(event) {
    event?.preventDefault();
    const form = event ? new FormData(event.currentTarget) : null;
    const customer = { name: String(form?.get('customer_name') || ''), email: String(form?.get('customer_email') || ''), phone: String(form?.get('customer_phone') || '') };
    setBusy(true);
    setError('');
    try {
      if (paid) {
        const result = extras.keep(await runCheckout(supabase, extras.request({ handle, blockId: block.id, ...customer, marketingConsent: form?.get('marketing_consent') === 'on', source: getAnalyticsSource() }), themeColor, setError));
        if (!result) return;
        setDone({ token: result.manageToken, paymentId: result.paymentId });
        if (result.signedUrl) window.location.assign(result.signedUrl);
        return;
      }
      const { data, error: requestError } = await supabase.functions.invoke('deliver-free-download', {
        body: { handle, blockId: block.id, ...customer, marketingConsent: form?.get('marketing_consent') === 'on', source: getAnalyticsSource() },
      });
      if (requestError) {
        setError(friendlyError(requestError));
        return;
      }
      if (!data?.signedUrl) {
        setError('The download link could not be prepared. Please try again.');
        return;
      }
      setDone({ token: data.manageToken || '' });
      pixelEvent('Lead', block);
      window.location.assign(data.signedUrl);
    } finally {
      setBusy(false);
    }
  }

  return <DialogShell labelledBy="download-title" closeLabel="Close download dialog" onClose={onClose}>
    <span className="booking-eyebrow">{paid ? `Digital product · ${price}` : block.access === 'lead' ? 'Free resource' : 'Download'}</span>
    <h2 id="download-title">{block.title}</h2>
    <p className="booking-description">{block.copy}</p>
    {block.fileName && <p className="download-file-note">{block.fileName}</p>}
    {done ? <>
      <p className="booking-confirmation-note" role="status">Your download has started. If it didn’t, {done.token ? 'use your manage page below to download again.' : 'close this window and try again.'}</p>
      {done.paymentId && <p className="download-privacy-note">Payment ID {done.paymentId}. Keep it for your records.</p>}
      <ManageLinkNote token={done.token} />
      {extras.followUp}
    </> : <>
      {error && <p className="booking-error" role="alert">{error}</p>}
      {requiresDetails ? <form className="booking-form" onSubmit={requestDownload}>
        <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
        <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
        {paid && <label>Phone <span>(optional, for UPI)</span><input name="customer_phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={16} pattern="[+0-9 ]{8,16}" /></label>}
        {extras.fields}
        <ConsentField />
        <p className="download-privacy-note">Your file downloads right after {paid ? 'payment' : 'signup'}. You share your details with {creatorName}.</p>
        <button className="booking-submit" type="submit" disabled={busy}>{busy ? (paid ? 'Opening checkout…' : 'Preparing file…') : paid ? extras.payLabel('and download') : 'Get the download'}</button>
      </form> : <button className="booking-submit" type="button" disabled={busy} onClick={() => requestDownload()}>{busy ? 'Preparing file…' : 'Download file'}</button>}
    </>}
  </DialogShell>;
}

export function WebinarDialog({ supabase, handle, block, creatorName, themeColor, onClose, blocks, onOpenOffer }) {
  const { paid, price } = usePaidOffer(block);
  const extras = useCheckoutExtras({ supabase, handle, block, paid, blocks, onOpenOffer });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [registration, setRegistration] = useState(null);
  const startsAt = Date.parse(block.startsAt || '');
  const zone = isValidTimezone(block.timezone) ? block.timezone : getBrowserTimezone();
  const visitorZone = getBrowserTimezone();
  const dateLabel = Number.isFinite(startsAt) ? formatInZone(startsAt, zone, { dateStyle: 'full', timeStyle: 'short' }) : 'Time details are unavailable';
  const localLabel = Number.isFinite(startsAt) && visitorZone !== zone ? formatInZone(startsAt, visitorZone, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';

  async function submitRegistration(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const customer = { name: String(form.get('customer_name') || ''), email: String(form.get('customer_email') || ''), phone: String(form.get('customer_phone') || '') };
    const marketingConsent = form.get('marketing_consent') === 'on';
    setBusy(true);
    setError('');
    try {
      if (paid) {
        const result = extras.keep(await runCheckout(supabase, extras.request({ handle, blockId: block.id, ...customer, marketingConsent, source: getAnalyticsSource() }), themeColor, setError));
        if (result) setRegistration({ registration_id: result.registrationId, meeting_url: result.meetingUrl, manage_token: result.manageToken, paymentId: result.paymentId });
        return;
      }
      const { data, error: registrationError } = await supabase.rpc('register_creator_webinar', {
        p_storefront_handle: handle,
        p_block_id: block.id,
        p_customer_name: customer.name,
        p_customer_email: customer.email,
        p_marketing_consent: marketingConsent,
        p_source: getAnalyticsSource(),
      });
      if (registrationError) {
        setError(friendlyError(registrationError));
        return;
      }
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.registration_id || !normalizeWebUrl(result.meeting_url)) {
        setError('Registration confirmation was incomplete. Please try again.');
        return;
      }
      setRegistration(result);
      pixelEvent('Lead', block);
    } finally {
      setBusy(false);
    }
  }

  const meetingUrl = normalizeWebUrl(registration?.meeting_url);
  return <DialogShell labelledBy="webinar-title" closeLabel="Close webinar registration" onClose={onClose}>
    {registration ? <>
      <span className="confirm-badge" aria-hidden="true"><Icon name="check" size={26} strokeWidth={2.5} /></span>
      <span className="booking-eyebrow">Registration confirmed</span>
      <h2 id="webinar-title">{block.title}</h2>
      <p className="booking-description">{dateLabel} ({zone.replaceAll('_', ' ')}){localLabel ? ` · ${localLabel} your time` : ''}</p>
      {meetingUrl && <a className="booking-submit webinar-meeting-link" href={meetingUrl} target="_blank" rel="noopener noreferrer">Open meeting link</a>}
      {Number.isFinite(startsAt) && <button className="booking-secondary" type="button" onClick={() => downloadIcs('fanatic-webinar.ics', {
        uid: registration.registration_id || block.id,
        start: startsAt,
        end: startsAt + 60 * 60_000,
        title: `${block.title} with ${creatorName}`,
        description: [block.copy, meetingUrl && `Join: ${meetingUrl}`, registration.manage_token && `Manage: ${manageUrl(registration.manage_token)}`].filter(Boolean).join('\n\n'),
        location: meetingUrl || '',
        url: meetingUrl || '',
      })}>Add to calendar</button>}
      {registration.paymentId && <p className="download-privacy-note">Payment ID {registration.paymentId}. Keep it for your records.</p>}
      <ManageLinkNote token={registration.manage_token} />
      {extras.followUp}
    </> : <>
      <span className="booking-eyebrow">{paid ? `Paid webinar · ${price}` : 'Free webinar'}</span>
      <h2 id="webinar-title">{block.title}</h2>
      <p className="booking-description">{block.copy}</p>
      <p className="booking-timezone">{dateLabel} ({zone.replaceAll('_', ' ')}){localLabel ? ` · ${localLabel} your time` : ''}</p>
      {error && <p className="booking-error" role="alert">{error}</p>}
      <form className="booking-form" onSubmit={submitRegistration}>
        <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
        <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
        {paid && <label>Phone <span>(optional, for UPI)</span><input name="customer_phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={16} pattern="[+0-9 ]{8,16}" /></label>}
        {extras.fields}
        <ConsentField />
        <button className="booking-submit" type="submit" disabled={busy}>{busy ? (paid ? 'Opening checkout…' : 'Saving your place…') : paid ? extras.payLabel('and register') : 'Register for free'}</button>
      </form>
    </>}
  </DialogShell>;
}

// ---------------------------------------------------------------------------
// Customer self-service: /m/<token>
// ---------------------------------------------------------------------------

export function ManagePage({ supabase, token }) {
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmErase, setConfirmErase] = useState(false);
  const [erased, setErased] = useState(false);
  usePageMeta({ title: 'Manage your booking and data | Fanatic', description: 'View, cancel, or delete what you shared with a creator.' });

  const load = () => supabase.rpc('get_customer_record', { p_token: token }).then(({ data, error: readError }) => {
    if (readError) setError(friendlyError(readError));
    else setRecord(Array.isArray(data) ? data[0] ?? null : data);
    setLoading(false);
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [token]);

  async function act(action, rpcName, successMessage) {
    setBusy(action);
    setError('');
    setNotice('');
    const { error: actionError } = await supabase.rpc(rpcName, { p_token: token });
    setBusy('');
    if (actionError) {
      setError(friendlyError(actionError));
      return false;
    }
    setNotice(successMessage);
    return true;
  }

  async function downloadAgain() {
    setBusy('download');
    setError('');
    // Paid downloads go through order-access; free and signup downloads through deliver-free-download.
    const { data, error: accessError } = await supabase.functions.invoke(record?.record_type === 'download' ? 'deliver-free-download' : 'order-access', { body: { token } });
    setBusy('');
    if (accessError || !data?.signedUrl) setError(friendlyError(accessError, 'The file could not be prepared. Please try again.'));
    else window.location.assign(data.signedUrl);
  }

  if (loading) return <LoadingScreen label="Loading…" />;
  if (erased) return <PublicMessage title="Your details were deleted."><p>The creator no longer has the information you shared through this page. Records of payments are kept only where the law requires.</p></PublicMessage>;
  if (!record) return <PublicMessage title="This link isn’t valid."><p>{error || 'It may have been mistyped, or the details it pointed to were deleted.'}</p></PublicMessage>;

  const meetingUrl = normalizeWebUrl(record.meeting_url);
  const replayUrl = normalizeWebUrl(record.replay_url);
  const when = record.starts_at ? formatInZone(record.starts_at, getBrowserTimezone(), { dateStyle: 'full', timeStyle: 'short' }) : '';
  const kindLabel = { appointment: 'Booking', download: 'Free download', webinar: 'Webinar registration', order: 'Purchase', order_question: 'Question' }[record.record_type] || 'Record';
  const statusLabel = { confirmed: 'Confirmed', cancelled: 'Cancelled', registered: 'Registered', ended: 'Ended', signed_up: 'Signed up', paid: 'Paid', refunded: 'Refunded' }[record.status] || record.status;

  return <main className="manage-page">
    <a className="manage-logo" href="/" aria-label="Fanatic home"><Logo /></a>
    <section className="manage-card">
      <span className="eyebrow">{kindLabel} · {statusLabel}</span>
      <h1>{record.title}</h1>
      <p>With <a href={`/s/${record.creator_handle}`}>{record.creator_name}</a>{when ? ` · ${when} (your time)` : ''}</p>
      {record.location && <p>Where: {record.location}</p>}
      <div className="manage-actions">
        {meetingUrl && <a className="publish" href={meetingUrl} target="_blank" rel="noopener noreferrer">Open meeting link</a>}
        {replayUrl && <a className="publish" href={replayUrl} target="_blank" rel="noopener noreferrer">Watch the replay</a>}
        {((record.record_type === 'order' && ['paid', 'partially_refunded'].includes(record.status)) || record.record_type === 'download') && <button className="publish" type="button" disabled={Boolean(busy)} onClick={downloadAgain}>{busy === 'download' ? 'Preparing…' : 'Download again'}</button>}
        {record.can_cancel && <button className="ghost" type="button" disabled={Boolean(busy)} onClick={async () => { if (await act('cancel', 'cancel_customer_appointment', 'Your booking is cancelled. The time is free for others again.')) load(); }}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel booking'}</button>}
        {record.record_type === 'appointment' && record.status === 'confirmed' && record.is_paid && <p className="manage-note">Paid bookings can’t be cancelled online. Contact {record.creator_name} about changes or refunds.</p>}
      </div>
      {error && <div className="auth-error" role="alert">{error}</div>}
      {notice && <div className="auth-notice" role="status">{notice}</div>}
      <PurchaseExtras supabase={supabase} token={token} record={record} />

      <section className="manage-privacy">
        <h2>Your details</h2>
        <dl><dt>Name</dt><dd>{record.customer_name}</dd><dt>Email</dt><dd>{record.customer_email}</dd>{record.marketing_consent !== null && <><dt>Marketing updates</dt><dd>{record.marketing_consent ? 'You agreed to receive updates' : 'Not subscribed'}</dd></>}</dl>
        <div className="manage-actions">
          {record.marketing_consent && <button className="ghost" type="button" disabled={Boolean(busy)} onClick={async () => { if (await act('withdraw', 'withdraw_customer_consent', 'You won’t receive marketing updates from this creator.')) load(); }}>{busy === 'withdraw' ? 'Saving…' : 'Stop marketing updates'}</button>}
          {!confirmErase ? <button className="remove-link" type="button" disabled={Boolean(busy)} onClick={() => setConfirmErase(true)}>Delete my details</button> : <span className="confirm-inline">
            Delete everything {record.creator_name} holds about {record.customer_email}? Upcoming free bookings are cancelled. This can’t be undone.
            <button className="danger" type="button" disabled={Boolean(busy)} onClick={async () => { if (await act('erase', 'erase_customer_data', '')) setErased(true); }}>{busy === 'erase' ? 'Deleting…' : 'Yes, delete'}</button>
            <button className="text-button" type="button" onClick={() => setConfirmErase(false)}>Keep</button>
          </span>}
        </div>
        <p className="manage-note">Anyone with this link can manage these details. Don’t share it. <a href="/privacy">Privacy notice</a></p>
      </section>
    </section>
  </main>;
}

// ---------------------------------------------------------------------------
// Policies. Template text: must be reviewed by counsel before launch.
// ---------------------------------------------------------------------------

export function PolicyPage({ kind }) {
  const privacy = kind === 'privacy';
  usePageMeta({ title: `${privacy ? 'Privacy notice' : 'Terms of use'} | Fanatic`, description: privacy ? 'How Fanatic handles personal data.' : 'Terms for using Fanatic.' });
  return <main className="policy-page">
    <article>
      <a href="/" className="policy-logo" aria-label="Fanatic home"><Logo /></a>
      <p className="policy-draft">Draft for legal review. Not yet final.</p>
      {privacy ? <>
        <h1>Privacy notice</h1>
        <p>This notice explains what personal data Fanatic processes when you visit a creator’s page, book a session, sign up for a resource or webinar, or buy something. It is written to meet the Digital Personal Data Protection Act, 2023 (India).</p>
        <h2>Who decides how your data is used</h2>
        <p>The creator whose page you use decides why your details are collected (for example, to hold your booking). Fanatic processes them on the creator’s behalf, and as a data fiduciary for its own platform operations such as security and payments.</p>
        <h2>What we collect and why</h2>
        <ul>
          <li><b>Name and email</b> to confirm a booking, registration, download, or purchase, and to let the creator contact you about it.</li>
          <li><b>Phone number</b> (optional, paid offers) so the payment provider can complete UPI payments.</li>
          <li><b>Marketing consent</b>, only if you tick the box. You can withdraw it anytime from your manage link.</li>
          <li><b>Aggregate page analytics</b>: daily counts and the referring site. No cookies, no visitor identifiers, no IP addresses are stored.</li>
          <li><b>Payments</b> are processed by Razorpay. Fanatic stores the order, amount, and Razorpay reference, never card or UPI credentials.</li>
        </ul>
        <h2>Your rights</h2>
        <p>Every confirmation shows a private manage link. Use it to see what you shared, withdraw marketing consent, cancel a free booking, or delete your details. Payment records are kept for the period tax law requires, with personal details minimised.</p>
        <h2>Retention</h2>
        <p>Creators keep contact details until you or they delete them, or until the creator deletes their account. Deleted data is removed from active systems immediately and from backups within their rotation period.</p>
        <h2>Contact and grievances</h2>
        <p>Grievance Officer: [name, email, and postal address to be added before launch]. We respond within the period the law requires. You may also complain to the Data Protection Board of India.</p>
      </> : <>
        <h1>Terms of use</h1>
        <p>These terms govern use of Fanatic by creators and visitors.</p>
        <h2>Creators</h2>
        <ul>
          <li>You are responsible for what you publish, for honouring bookings and sales, and for having the rights to the files and images you upload.</li>
          <li>Paid offers are settled to your Razorpay linked account after Razorpay’s checks. Fanatic deducts its platform fee from each sale. Refunds you issue are reversed from your settlement.</li>
          <li>You must handle visitor data lawfully and only for the purpose it was shared.</li>
        </ul>
        <h2>Visitors</h2>
        <ul>
          <li>Bookings, downloads, and webinars are provided by the creator, not by Fanatic.</li>
          <li>Refund requests go to the creator. Payments are processed by Razorpay.</li>
        </ul>
        <h2>Acceptable use</h2>
        <p>No unlawful, infringing, deceptive, or harmful content, and no automated abuse of booking or signup forms.</p>
        <p>[Governing law, liability limits, and company details to be added by counsel.]</p>
      </>}
    </article>
  </main>;
}
