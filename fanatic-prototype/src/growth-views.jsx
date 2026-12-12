// Studio views for growth features: QR codes, custom domains, tracking pixels and the media kit.
// The lead mounts these (see the platform report); this module doesn't touch studio navigation.
import { useEffect, useId, useMemo, useState } from 'react';
import { FEATURES } from './features.js';
import { normalizePixelIds } from './pixels.js';
import {
  MEDIA_KIT_LIMITS, MEDIA_KIT_PLATFORMS, domainRecords, formatFollowers, isApexDomain, normalizeCustomDomain,
  normalizeMediaKit, prepareMediaKit, qrColors, qrFileName, qrGeometry, qrOptions, qrSvg,
} from './platform.js';
import { SocialIcon } from './storefront-view.jsx';
import { CopyButton, copyText, downloadFile, isSchemaMissing, loadErrorMessage, useDialog } from './ui.jsx';
import { Icon } from './icons.jsx';
import './styles/platform.css';

// supabase-js reports non-2xx Edge Function answers as a generic error; read the function's message.
async function callFunction(supabase, name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return { data, error: null };
  let message = error.message;
  const status = error.context?.status;
  try {
    const payload = await error.context?.json?.();
    message = payload?.error || payload?.message || message;
  } catch {
    // keep the generic message
  }
  if (status === 404 && /non-2xx|Failed to send/i.test(message)) message = 'This feature is not deployed yet.';
  return { data: null, error: { message, status } };
}

const errorText = (error, fallback) => error?.message || fallback;

function StatusLine({ error, notice }) {
  return <>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {notice && <p className="settings-notice" role="status">{notice}</p>}
  </>;
}

// ---------------------------------------------------------------------------
// QR code
// ---------------------------------------------------------------------------

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

// The avatar as a data: URL, so the SVG works offline and the PNG canvas isn't tainted.
async function imageDataUrl(url) {
  const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!response.ok) throw new Error('Image unavailable');
  const blob = await response.blob();
  if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type) || blob.size > MAX_LOGO_BYTES) throw new Error('Unsupported image');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Image unreadable'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image unreadable'));
    image.src = src;
  });
}

async function qrPng(geometry, colors, logoDataUrl) {
  // Whole pixels per module keep edges crisp (no anti-aliased seams between modules).
  const scale = Math.max(8, Math.floor(1024 / geometry.total));
  const canvas = document.createElement('canvas');
  canvas.width = geometry.total * scale;
  canvas.height = geometry.total * scale;
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = false;
  context.fillStyle = colors.light;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.scale(scale, scale);
  context.fillStyle = colors.dark;
  context.fill(new Path2D(geometry.path));
  context.restore();
  if (geometry.logoBox && logoDataUrl) {
    const { x, y, size } = geometry.logoBox;
    const image = await loadImage(logoDataUrl);
    context.imageSmoothingEnabled = true;
    context.fillStyle = colors.light;
    context.beginPath();
    context.roundRect((x - 0.5) * scale, (y - 0.5) * scale, (size + 1) * scale, (size + 1) * scale, ((size + 1) / 5) * scale);
    context.fill();
    context.save();
    context.beginPath();
    context.roundRect(x * scale, y * scale, size * scale, size * scale, (size / 5) * scale);
    context.clip();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, x * scale, y * scale, size * scale, size * scale);
    context.restore();
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG export failed'))), 'image/png'));
}

/**
 * QR card for a page URL. Mount on Home, in the share menu, per landing page, and on the media kit.
 * Props: url (absolute), label (used in file names and alt text), accent (#rrggbb, optional),
 * avatarUrl (https, optional: enables "photo in the middle"), compact (smaller preview).
 */
export function QrCard({ url, label = 'Your page', accent = '', avatarUrl = '', compact = false }) {
  const clipId = useId().replace(/:/g, '');
  const [qrModule, setQrModule] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [color, setColor] = useState('ink');
  const [withLogo, setWithLogo] = useState(false);
  const [logoDataUrl, setLogoDataUrl] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const hasAccent = /^#[0-9a-f]{6}$/i.test(accent || '');
  const avatar = /^https:\/\//.test(avatarUrl || '') ? avatarUrl : '';

  // Loaded on demand so the studio's first paint doesn't carry the QR encoder.
  useEffect(() => {
    let active = true;
    import('qrcode')
      .then((module) => { if (active) setQrModule(() => module.default ?? module); })
      .catch(() => { if (active) setLoadError('The QR code couldn’t load. Check your connection and reload.'); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!withLogo || !avatar) {
      setLogoDataUrl('');
      return undefined;
    }
    let active = true;
    imageDataUrl(avatar)
      .then((dataUrl) => { if (active) setLogoDataUrl(dataUrl); })
      .catch(() => {
        if (!active) return;
        setWithLogo(false);
        setNotice('Your photo couldn’t be added, so the code is shown without it.');
      });
    return () => { active = false; };
  }, [avatar, withLogo]);

  const qr = useMemo(() => {
    if (!qrModule || !url) return null;
    try {
      return qrModule.create(url, qrOptions({ logo: withLogo }));
    } catch {
      return null;
    }
  }, [qrModule, url, withLogo]);
  const colors = qrColors(color === 'accent' && hasAccent ? accent : '#141414');
  const geometry = qr ? qrGeometry(qr, { logo: Boolean(withLogo && logoDataUrl) }) : null;
  const fileName = qrFileName(label);
  const title = `QR code for ${label}`;

  const download = async (kind) => {
    if (!qr || !geometry) return;
    setBusy(kind);
    setNotice('');
    try {
      if (kind === 'svg') {
        downloadFile(`${fileName}.svg`, qrSvg(qr, { dark: colors.dark, light: colors.light, logoDataUrl: withLogo ? logoDataUrl : '', title }), 'image/svg+xml');
      } else {
        downloadFile(`${fileName}.png`, await qrPng(geometry, colors, withLogo ? logoDataUrl : ''), 'image/png');
      }
    } catch {
      setNotice('The download didn’t work. Try the other format.');
    } finally {
      setBusy('');
    }
  };

  return <section className={`card qr-card ${compact ? 'is-compact' : ''}`} aria-label={title}>
    <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="qr" size={16} /></span><h3>QR code</h3><CopyButton text={url} label="Copy link" /></div>
    <div className="qr-card-body">
      <div className="qr-preview">
        {loadError ? <p className="settings-error" role="alert">{loadError}</p> : geometry ? <svg viewBox={`0 0 ${geometry.total} ${geometry.total}`} role="img" aria-label={title} shapeRendering="crispEdges">
          <rect width={geometry.total} height={geometry.total} fill={colors.light} />
          <path d={geometry.path} fill={colors.dark} />
          {geometry.logoBox && <>
            <rect x={geometry.logoBox.x - 0.5} y={geometry.logoBox.y - 0.5} width={geometry.logoBox.size + 1} height={geometry.logoBox.size + 1} rx={(geometry.logoBox.size + 1) / 5} fill={colors.light} />
            <clipPath id={clipId}><rect x={geometry.logoBox.x} y={geometry.logoBox.y} width={geometry.logoBox.size} height={geometry.logoBox.size} rx={geometry.logoBox.size / 5} /></clipPath>
            <image href={logoDataUrl} x={geometry.logoBox.x} y={geometry.logoBox.y} width={geometry.logoBox.size} height={geometry.logoBox.size} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clipId})`} />
          </>}
        </svg> : <span className="qr-placeholder" role="status">Preparing QR code…</span>}
      </div>
      <div className="qr-options">
        <p className="qr-url" title={url}>{url.replace(/^https?:\/\//, '')}</p>
        {hasAccent && <div className="qr-colors" role="radiogroup" aria-label="QR colour">
          {[['ink', 'Black', '#141414'], ['accent', 'Your colour', qrColors(accent).dark]].map(([value, name, swatch]) => <label key={value} className={color === value ? 'is-selected' : ''}>
            <input type="radio" name={`${clipId}-color`} value={value} checked={color === value} onChange={() => setColor(value)} />
            <span className="qr-swatch" style={{ background: swatch }} aria-hidden="true" />{name}
          </label>)}
        </div>}
        {color === 'accent' && colors.adjusted && <p className="settings-help">Darkened a little so phone cameras can read it.</p>}
        {avatar && <label className="consent-field"><input type="checkbox" checked={withLogo} onChange={(event) => { setNotice(''); setWithLogo(event.target.checked); }} /><span>Add your photo in the middle <small>(uses the strongest error correction, so it still scans)</small></span></label>}
        <div className="qr-actions">
          <button className="ghost" type="button" disabled={!geometry || Boolean(busy)} onClick={() => download('png')}><Icon name="download" size={15} />{busy === 'png' ? 'Preparing…' : 'PNG'}</button>
          <button className="ghost" type="button" disabled={!geometry || Boolean(busy)} onClick={() => download('svg')}><Icon name="download" size={15} />SVG</button>
        </div>
        {!compact && <p className="settings-help">Scan it with your phone before you print it. SVG stays sharp at any size.</p>}
        {notice && <p className="settings-help" role="status">{notice}</p>}
      </div>
    </div>
  </section>;
}

/** Small button that opens a QrCard in a dialog (for landing-page rows and the share menu). */
export function QrButton({ url, label, accent, avatarUrl, className = 'small-action' }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={className} onClick={() => setOpen(true)} aria-haspopup="dialog"><Icon name="qr" size={14} />QR code</button>
    {open && <QrDialog url={url} label={label} accent={accent} avatarUrl={avatarUrl} onClose={() => setOpen(false)} />}
  </>;
}

function QrDialog({ onClose, ...props }) {
  const ref = useDialog(onClose);
  return <div className="modal-backdrop" onClick={onClose}>
    <section ref={ref} className="qr-dialog" role="dialog" aria-modal="true" aria-label={`QR code for ${props.label || 'your page'}`} onClick={(event) => event.stopPropagation()}>
      <button className="icon-button modal-close" type="button" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
      <QrCard {...props} />
    </section>
  </div>;
}

// ---------------------------------------------------------------------------
// Custom domain (Settings, behind FEATURES.customDomains)
// ---------------------------------------------------------------------------

/** Settings panel. Props: supabase, userId, published (storefront is live). */
export function DomainSettingsPanel({ supabase, userId, published = true }) {
  const [row, setRow] = useState(null);
  const [target, setTarget] = useState('');
  const [setup, setSetup] = useState('loading'); // loading | ready | unavailable
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [lastCheck, setLastCheck] = useState(null);

  useEffect(() => {
    if (!FEATURES.customDomains || !supabase || !userId) return undefined;
    let active = true;
    Promise.all([
      supabase.from('creator_custom_domains').select('domain,verification_token,verified_at,last_checked_at,last_error').eq('creator_id', userId).maybeSingle(),
      callFunction(supabase, 'verify-domain', { action: 'config' }),
    ]).then(([domainResult, configResult]) => {
      if (!active) return;
      if (domainResult.error) setError(loadErrorMessage('your domain', domainResult.error));
      else setRow(domainResult.data || null);
      if (configResult.error) {
        setSetup('unavailable');
      } else {
        setTarget(String(configResult.data?.target || ''));
        setSetup('ready');
      }
    });
    return () => { active = false; };
  }, [supabase, userId]);

  if (!FEATURES.customDomains) return null;

  const save = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const { domain, error: inputError } = normalizeCustomDomain(input);
    if (inputError) return setError(inputError);
    setBusy('save');
    const { data, error: saveError } = await supabase.rpc('set_creator_custom_domain', { p_domain: domain });
    setBusy('');
    if (saveError) return setError(errorText(saveError, 'Couldn’t save the domain.'));
    setRow(Array.isArray(data) ? data[0] : data);
    setInput('');
    setLastCheck(null);
    return setNotice('Domain saved. Add the two DNS records below, then check.');
  };

  const verify = async () => {
    setBusy('verify');
    setError('');
    setNotice('');
    const { data, error: verifyError } = await callFunction(supabase, 'verify-domain', { action: 'verify' });
    setBusy('');
    if (verifyError) return setError(verifyError.message);
    setLastCheck(data);
    setRow((current) => (current ? { ...current, verified_at: data?.verifiedAt || current.verified_at, last_error: data?.error || null, last_checked_at: new Date().toISOString() } : current));
    return setNotice(data?.verified ? 'Verified. Your domain will show your page once HTTPS is connected.' : '');
  };

  const remove = async () => {
    setBusy('remove');
    setError('');
    const { error: removeError } = await supabase.rpc('remove_creator_custom_domain');
    setBusy('');
    setConfirmRemove(false);
    if (removeError) return setError(errorText(removeError, 'Couldn’t remove the domain.'));
    setRow(null);
    setLastCheck(null);
    return setNotice('Domain removed. Your page stays at its Fanatic address.');
  };

  const records = row ? domainRecords(row.domain, row.verification_token, target) : [];

  return <section className="settings-panel platform-domain">
    <div className="settings-panel-heading"><h3>Custom domain</h3><p>Show your page on your own domain, like links.yourname.in. Your Fanatic address keeps working.</p></div>
    <div className="settings-form">
      {setup === 'unavailable' && <p className="settings-help">Custom domains aren’t set up yet. You can add your domain now and verify it later.</p>}
      {!published && <p className="settings-help">Publish your page first: the domain shows your published page.</p>}
      {row ? <>
        <div className="domain-status">
          <b>{row.domain}</b>
          <span className={`status-pill ${row.verified_at ? 'is-live' : 'is-draft'}`}>{row.verified_at ? 'Verified' : 'Waiting for DNS'}</span>
        </div>
        <p className="settings-help">At your domain provider, add these records. DNS changes can take up to an hour to show.</p>
        <div className="dns-records" role="table" aria-label="DNS records to add">
          <div role="row" className="dns-record is-head"><span role="columnheader">Type</span><span role="columnheader">Name</span><span role="columnheader">Value</span></div>
          {records.map((record) => <div role="row" className="dns-record" key={record.type}>
            <span role="cell"><b>{record.type}</b></span>
            <span role="cell" className="dns-value"><code>{record.name}</code><CopyButton text={record.name} label={`Copy ${record.type} name`} /></span>
            <span role="cell" className="dns-value">{record.value ? <><code>{record.value}</code><CopyButton text={record.value} label={`Copy ${record.type} value`} /></> : <span className="settings-help">Shown once custom domains are set up</span>}</span>
          </div>)}
        </div>
        {isApexDomain(row.domain) && <p className="settings-help">{row.domain} is a root domain. Most providers don’t allow a CNAME there: use ALIAS, ANAME or “CNAME flattening”, or use a subdomain like links.{row.domain}.</p>}
        {lastCheck && !lastCheck.verified && <p className="settings-help" role="status">{lastCheck.error || 'The TXT record wasn’t found yet.'}{lastCheck.cnamePointsHere === false && !isApexDomain(row.domain) ? ` The CNAME doesn’t point to ${target || 'Fanatic'} yet.` : ''}</p>}
        {!lastCheck && row.last_error && !row.verified_at && <p className="settings-help">Last check: {row.last_error}</p>}
        <div className="settings-actions">
          <button className="publish" type="button" disabled={Boolean(busy) || setup !== 'ready'} onClick={verify}>{busy === 'verify' ? 'Checking DNS…' : row.verified_at ? 'Check again' : 'Check DNS'}</button>
          {row.verified_at && <a className="text-button" href={`https://${row.domain}`} target="_blank" rel="noreferrer">Open {row.domain} ↗</a>}
          {!confirmRemove ? <button className="remove-link" type="button" disabled={Boolean(busy)} onClick={() => setConfirmRemove(true)}>Remove domain</button> : <span className="confirm-inline" role="group" aria-label="Confirm removal">
            <span>Stop showing your page on {row.domain}?</span>
            <button className="danger" type="button" disabled={busy === 'remove'} onClick={remove}>{busy === 'remove' ? 'Removing…' : 'Remove'}</button>
            <button className="text-button" type="button" onClick={() => setConfirmRemove(false)}>Keep</button>
          </span>}
        </div>
      </> : null}
      <form className="settings-form" onSubmit={save}>
        <label>{row ? 'Use a different domain' : 'Your domain'}<input value={input} onChange={(event) => setInput(event.target.value)} placeholder="links.yourname.in" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={260} /></label>
        <button className="ghost" type="submit" disabled={Boolean(busy) || !input.trim()}>{busy === 'save' ? 'Saving…' : row ? 'Replace domain' : 'Add domain'}</button>
      </form>
      <StatusLine error={error} notice={notice} />
    </div>
  </section>;
}

// ---------------------------------------------------------------------------
// Tracking pixels (Settings)
// ---------------------------------------------------------------------------

/** Settings panel. Props: supabase, userId. */
// Shown instead of a form when the hosted database doesn't have this feature's tables yet.
function NotReady({ what }) {
  return <div className="management-empty"><p>{what} isn’t available yet.</p><span>The database is missing a recent update. Apply the pending files in supabase/migrations, then reload.</span></div>;
}

export function PixelSettingsPanel({ supabase, userId }) {
  const [stored, setStored] = useState(undefined); // undefined = loading, null = none
  const [values, setValues] = useState({ metaPixelId: '', ga4MeasurementId: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!supabase || !userId) return undefined;
    let active = true;
    supabase.from('creator_tracking_pixels').select('meta_pixel_id,ga4_measurement_id').eq('creator_id', userId).maybeSingle().then(({ data, error: loadError }) => {
      if (!active) return;
      if (loadError) {
        if (isSchemaMissing(loadError)) setUnavailable(true);
        else setError(loadErrorMessage('your tracking settings', loadError));
        setStored(null);
        return;
      }
      setStored(data || null);
      setValues({ metaPixelId: data?.meta_pixel_id || '', ga4MeasurementId: data?.ga4_measurement_id || '' });
    });
    return () => { active = false; };
  }, [supabase, userId]);

  const save = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const { metaPixelId, ga4MeasurementId, errors } = normalizePixelIds(values);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    const ids = { meta_pixel_id: metaPixelId, ga4_measurement_id: ga4MeasurementId };
    let result;
    if (!metaPixelId && !ga4MeasurementId) result = stored ? await supabase.from('creator_tracking_pixels').delete().eq('creator_id', userId) : { error: null };
    else if (stored) result = await supabase.from('creator_tracking_pixels').update(ids).eq('creator_id', userId);
    else result = await supabase.from('creator_tracking_pixels').insert({ creator_id: userId, ...ids });
    setBusy(false);
    if (result.error) return setError(loadErrorMessage('your tracking settings', result.error).replace('Couldn’t load', 'Couldn’t save'));
    setStored(metaPixelId || ga4MeasurementId ? ids : null);
    setValues({ metaPixelId: metaPixelId || '', ga4MeasurementId: ga4MeasurementId || '' });
    return setNotice(metaPixelId || ga4MeasurementId ? 'Saved. Visitors see a cookie choice on your page; pixels load only if they allow them.' : 'Tracking removed from your page.');
  };

  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.value }));

  return <section className="settings-panel platform-pixels">
    <div className="settings-panel-heading"><h3>Ads and analytics</h3><p>Measure your ads with your own Meta Pixel and Google Analytics 4. They run on your page and landing pages.</p></div>
    {unavailable ? <NotReady what="Ads and analytics" /> : <form className="settings-form" onSubmit={save} noValidate>
      <label>Meta Pixel ID <span>(optional)</span>
        <input value={values.metaPixelId} onChange={set('metaPixelId')} inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={20} placeholder="123456789012345" aria-invalid={Boolean(fieldErrors.metaPixelId)} aria-describedby={fieldErrors.metaPixelId ? 'pixel-meta-error' : undefined} disabled={stored === undefined} />
      </label>
      {fieldErrors.metaPixelId && <p className="settings-error" id="pixel-meta-error">{fieldErrors.metaPixelId}</p>}
      <label>GA4 Measurement ID <span>(optional)</span>
        <input value={values.ga4MeasurementId} onChange={set('ga4MeasurementId')} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20} placeholder="G-XXXXXXXXXX" aria-invalid={Boolean(fieldErrors.ga4MeasurementId)} aria-describedby={fieldErrors.ga4MeasurementId ? 'pixel-ga4-error' : undefined} disabled={stored === undefined} />
      </label>
      {fieldErrors.ga4MeasurementId && <p className="settings-error" id="pixel-ga4-error">{fieldErrors.ga4MeasurementId}</p>}
      <ul className="pixel-facts">
        <li>Visitors choose first: nothing loads until they tap Allow.</li>
        <li>Events sent: page view, offer viewed, checkout started, sign-up or booking (Lead), and purchase with the amount in ₹.</li>
        <li>Your customers’ names, emails and phone numbers are never sent. In Meta Events Manager, keep Automatic Advanced Matching off.</li>
      </ul>
      <div className="settings-actions"><button className="publish" type="submit" disabled={busy || stored === undefined}>{busy ? 'Saving…' : 'Save tracking'}</button></div>
      <StatusLine error={error} notice={notice} />
    </form>}
  </section>;
}

// ---------------------------------------------------------------------------
// Media kit (studio editor)
// ---------------------------------------------------------------------------

const emptyCollab = () => ({ name: '', url: '' });
const emptyPackage = () => ({ name: '', description: '', priceInr: '' });

function useKitStats(supabase, userId) {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    if (!supabase || !userId) return undefined;
    let active = true;
    const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    supabase.from('creator_storefront_analytics').select('event_type,event_count').eq('creator_id', userId).gte('event_date', since).limit(20000).then(({ data, error }) => {
      if (!active) return;
      if (error) return setStats({ error: true });
      const sum = (types) => (data || []).filter((row) => types.includes(row.event_type)).reduce((total, row) => total + (row.event_count || 0), 0);
      return setStats({ views: sum(['page_view', 'landing_page_view']), clicks: sum(['content_click', 'social_click', 'landing_page_click']) });
    });
    return () => { active = false; };
  }, [supabase, userId]);
  return stats;
}

/**
 * Media kit editor (a studio section). Props: supabase, userId, handle (published handle),
 * published (storefront is live), blocks (draft blocks, for the booking picker),
 * accent and avatarUrl (for the QR code), origin (defaults to window.location.origin).
 */
export function MediaKitView({ supabase, userId, handle, published = false, blocks = [], accent = '', avatarUrl = '', origin = '' }) {
  const [record, setRecord] = useState(undefined); // undefined = loading, null = none yet
  const [kit, setKit] = useState(() => normalizeMediaKit({}));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const stats = useKitStats(supabase, userId);
  const bookingBlocks = (Array.isArray(blocks) ? blocks : []).filter((block) => block?.type === 'booking' && block.active !== false);
  const kitUrl = `${origin || window.location.origin}/k/${handle}`;

  useEffect(() => {
    if (!supabase || !userId) return undefined;
    let active = true;
    supabase.from('creator_media_kits').select('kit,published,published_at,updated_at').eq('creator_id', userId).maybeSingle().then(({ data, error: loadError }) => {
      if (!active) return;
      if (loadError) {
        if (isSchemaMissing(loadError)) setUnavailable(true);
        else setError(loadErrorMessage('your media kit', loadError));
        setRecord(null);
        return;
      }
      setRecord(data || null);
      setKit(normalizeMediaKit(data?.kit || {}));
    });
    return () => { active = false; };
  }, [supabase, userId]);

  const update = (patch) => {
    setKit((current) => ({ ...current, ...patch }));
    setDirty(true);
    setNotice('');
  };
  const updateList = (key, index, patch) => update({ [key]: kit[key].map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)) });
  const removeFrom = (key, index) => update({ [key]: kit[key].filter((_, itemIndex) => itemIndex !== index) });

  async function saveDraft() {
    const prepared = prepareMediaKit(kit, { bookingBlockIds: bookingBlocks.map((block) => block.id) });
    setErrors(prepared.errors);
    setError('');
    if (prepared.errors.length > 0) return false;
    const result = record
      ? await supabase.from('creator_media_kits').update({ kit: prepared.kit }).eq('creator_id', userId).select('kit,published,published_at,updated_at').single()
      : await supabase.from('creator_media_kits').insert({ creator_id: userId, kit: prepared.kit }).select('kit,published,published_at,updated_at').single();
    if (result.error) {
      setError(loadErrorMessage('your media kit', result.error).replace('Couldn’t load', 'Couldn’t save'));
      return false;
    }
    setRecord(result.data);
    setDirty(false);
    return true;
  }

  const run = async (key, action) => {
    setBusy(key);
    setNotice('');
    try {
      await action();
    } finally {
      setBusy('');
    }
  };

  const save = () => run('save', async () => {
    if (await saveDraft()) setNotice(record?.published ? 'Draft saved. Publish to update the live media kit.' : 'Draft saved.');
  });
  const publish = () => run('publish', async () => {
    if (!(await saveDraft())) return;
    const { data, error: publishError } = await supabase.rpc('publish_creator_media_kit');
    if (publishError) return setError(errorText(publishError, 'Couldn’t publish your media kit.'));
    setRecord((current) => ({ ...current, ...(Array.isArray(data) ? data[0] : data) }));
    return setNotice('Published. Brands can open your media kit at the link below.');
  });
  const unpublish = () => run('unpublish', async () => {
    const { error: unpublishError } = await supabase.rpc('unpublish_creator_media_kit');
    if (unpublishError) return setError(errorText(unpublishError, 'Couldn’t unpublish your media kit.'));
    setRecord((current) => ({ ...current, published: false }));
    return setNotice('Unpublished. The link now shows “not live”.');
  });

  const live = Boolean(record?.published);
  const totalReach = kit.platforms.reduce((sum, entry) => sum + (Number(entry.followers.replace(/[\s,]/g, '')) || 0), 0);

  return <section className="management-page media-kit-editor">
    <div className="management-heading">
      <div><h2>Media kit</h2><p>A one-page summary for brands: audience, rates, past collaborations and how to reach you.</p></div>
      <div className="settings-actions">
        <span className={`status-pill ${live ? 'is-live' : 'is-draft'}`}>{live ? 'Live' : 'Not published'}</span>
        {live && <a className="small-action" href={kitUrl} target="_blank" rel="noreferrer"><Icon name="external" size={13} />Open</a>}
        {live && <CopyButton text={kitUrl} label="Copy media kit link" />}
        {live && <QrButton url={kitUrl} label="Media kit" accent={accent} avatarUrl={avatarUrl} />}
      </div>
    </div>
    {unavailable ? <NotReady what="The media kit" /> : record === undefined ? <div className="management-loading">Loading your media kit…</div> : <div className="media-kit-grid">
      <div className="media-kit-form">
        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="user" size={16} /></span><h3>About you</h3></div>
          <label>Headline<input value={kit.headline} maxLength={MEDIA_KIT_LIMITS.headline} onChange={(event) => update({ headline: event.target.value })} placeholder="Home cooking for busy people in Bengaluru" /></label>
          <label>Niche<input value={kit.niche} maxLength={MEDIA_KIT_LIMITS.niche} onChange={(event) => update({ niche: event.target.value })} placeholder="Food, budget recipes" /></label>
          <label>Audience notes <span>(optional)</span><textarea rows="3" value={kit.audience} maxLength={MEDIA_KIT_LIMITS.audience} onChange={(event) => update({ audience: event.target.value })} placeholder="Mostly 22–34, metro India, 60% women. Top cities: Bengaluru, Mumbai, Pune." /></label>
        </section>

        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="users" size={16} /></span><h3>Followers</h3><span className="card-head-meta">Total <b>{formatFollowers(totalReach) || '0'}</b></span></div>
          <div className="kit-platforms">
            {kit.platforms.map((entry, index) => {
              const meta = MEDIA_KIT_PLATFORMS.find((platform) => platform.id === entry.platform);
              return <div className="kit-platform" key={entry.platform}>
                <span className="kit-platform-name"><SocialIcon platform={meta.icon} size={15} />{meta.label}</span>
                <label><span className="visually-hidden">{meta.label} {meta.unit}</span><input inputMode="numeric" value={entry.followers} maxLength={13} placeholder={meta.unit} onChange={(event) => updateList('platforms', index, { followers: event.target.value })} /></label>
                <label><span className="visually-hidden">{meta.label} profile link</span><input type="url" value={entry.url} maxLength={500} placeholder="https:// profile link (optional)" onChange={(event) => updateList('platforms', index, { url: event.target.value })} /></label>
              </div>;
            })}
          </div>
          <label className="kit-as-of">Counts as of<input type="date" value={kit.asOf} max={new Date().toISOString().slice(0, 10)} onChange={(event) => update({ asOf: event.target.value })} /></label>
        </section>

        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="tag" size={16} /></span><h3>Packages and rates</h3></div>
          {kit.packages.length === 0 && <p className="card-sub">Add what brands can buy, like “1 reel + 3 stories”.</p>}
          {kit.packages.map((item, index) => <div className="kit-row" key={`package-${index}`}>
            <label>Package<input value={item.name} maxLength={MEDIA_KIT_LIMITS.name} onChange={(event) => updateList('packages', index, { name: event.target.value })} placeholder="1 reel + 3 stories" /></label>
            <label>Rate (₹)<input inputMode="decimal" value={item.priceInr} maxLength={12} onChange={(event) => updateList('packages', index, { priceInr: event.target.value })} placeholder="25000" /></label>
            <label className="kit-row-wide">What’s included <span>(optional)</span><input value={item.description} maxLength={MEDIA_KIT_LIMITS.description} onChange={(event) => updateList('packages', index, { description: event.target.value })} /></label>
            <button className="icon-button" type="button" aria-label={`Remove ${item.name || 'package'}`} onClick={() => removeFrom('packages', index)}><Icon name="trash" size={15} /></button>
          </div>)}
          {kit.packages.length < MEDIA_KIT_LIMITS.packages && <button className="small-action" type="button" onClick={() => update({ packages: [...kit.packages, emptyPackage()] })}><Icon name="plus" size={13} />Add package</button>}
          <p className="settings-help">Leave the rate empty to show “On request”.</p>
        </section>

        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="badge-check" size={16} /></span><h3>Brands you’ve worked with</h3></div>
          {kit.collaborations.map((item, index) => <div className="kit-row" key={`brand-${index}`}>
            <label>Brand<input value={item.name} maxLength={MEDIA_KIT_LIMITS.name} onChange={(event) => updateList('collaborations', index, { name: event.target.value })} /></label>
            <label className="kit-row-wide">Link to the work <span>(optional)</span><input type="url" value={item.url} maxLength={500} placeholder="https://" onChange={(event) => updateList('collaborations', index, { url: event.target.value })} /></label>
            <button className="icon-button" type="button" aria-label={`Remove ${item.name || 'brand'}`} onClick={() => removeFrom('collaborations', index)}><Icon name="trash" size={15} /></button>
          </div>)}
          {kit.collaborations.length < MEDIA_KIT_LIMITS.collaborations && <button className="small-action" type="button" onClick={() => update({ collaborations: [...kit.collaborations, emptyCollab()] })}><Icon name="plus" size={13} />Add brand</button>}
        </section>

        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="mail" size={16} /></span><h3>How brands reach you</h3></div>
          <div className="kit-contact" role="radiogroup" aria-label="Contact option">
            {[['email', 'Email'], ['booking', 'Book a call'], ['none', 'Don’t show']].map(([value, label]) => <label key={value} className="consent-field">
              <input type="radio" name="kit-contact" value={value} checked={kit.contact.type === value} disabled={value === 'booking' && bookingBlocks.length === 0} onChange={() => update({ contact: { ...kit.contact, type: value } })} />
              <span>{label}{value === 'booking' && bookingBlocks.length === 0 ? ' (add a booking to your page first)' : ''}</span>
            </label>)}
          </div>
          {kit.contact.type === 'email' && <label>Email for brand enquiries<input type="email" value={kit.contact.email} maxLength={254} onChange={(event) => update({ contact: { ...kit.contact, email: event.target.value } })} placeholder="collabs@yourname.in" /></label>}
          {kit.contact.type === 'email' && <p className="settings-help">This email is shown publicly on your media kit.</p>}
          {kit.contact.type === 'booking' && <label>Booking<select value={kit.contact.blockId} onChange={(event) => update({ contact: { ...kit.contact, blockId: event.target.value } })}>
            <option value="">Choose a booking</option>
            {bookingBlocks.map((block) => <option key={block.id} value={block.id}>{block.title || 'Untitled booking'}</option>)}
          </select></label>}
          {kit.contact.type === 'booking' && <p className="settings-help">The booking must be published on your page.</p>}
        </section>

        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="chart" size={16} /></span><h3>Page activity</h3></div>
          <label className="consent-field"><input type="checkbox" checked={kit.showStats} onChange={(event) => update({ showStats: event.target.checked })} /><span>Show my page views and clicks from the last 30 days</span></label>
          <p className="card-sub">Right now: <b>{stats?.error ? '—' : stats ? formatFollowers(stats.views) : '…'}</b> page views and <b>{stats?.error ? '—' : stats ? formatFollowers(stats.clicks) : '…'}</b> clicks. Only these two totals are shown, never visitor details.</p>
        </section>
      </div>

      <aside className="media-kit-side">
        <section className="card">
          <div className="card-head"><span className="card-chip" aria-hidden="true"><Icon name="file" size={16} /></span><h3>Publish</h3></div>
          <p className="card-sub">{live ? 'Your media kit is live. Publish again after changes.' : 'Brands can open it once you publish.'} It works as a printable PDF too.</p>
          {!published && <p className="settings-help">Publish your page first: the media kit uses your page address.</p>}
          {errors.length > 0 && <ul className="settings-error kit-errors" role="alert">{errors.map((message) => <li key={message}>{message}</li>)}</ul>}
          <div className="settings-actions">
            <button className="publish" type="button" disabled={Boolean(busy) || !published} onClick={publish}>{busy === 'publish' ? 'Publishing…' : live ? 'Publish changes' : 'Publish media kit'}</button>
            <button className="ghost" type="button" disabled={Boolean(busy) || !dirty} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save draft'}</button>
          </div>
          {live && <button className="text-button" type="button" disabled={Boolean(busy)} onClick={unpublish}>{busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish'}</button>}
          <StatusLine error={error} notice={notice} />
          <p className="settings-help kit-link">{kitUrl.replace(/^https?:\/\//, '')} <button className="text-button" type="button" onClick={() => copyText(kitUrl).then((ok) => ok && setNotice('Link copied.'))}>Copy</button></p>
        </section>
      </aside>
    </div>}
  </section>;
}
