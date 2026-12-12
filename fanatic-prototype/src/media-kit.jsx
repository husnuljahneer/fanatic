// Public media kit: /k/<handle>. A printable one-pager for brands, built from the creator's
// published kit, their published page (name, photo, booking) and 30-day Fanatic totals.
import { useEffect, useMemo, useState } from 'react';
import { designVariables, formatINR, normalizeDesign, normalizeWebUrl } from './storefront.js';
import { MEDIA_KIT_PLATFORMS, formatFollowers, kitAccent, totalFollowers } from './platform.js';
import { SocialIcon } from './storefront-view.jsx';
import { BookingDialog, friendlyError } from './public.jsx';
import { LoadingScreen, shareOrCopy, usePageMeta } from './ui.jsx';
import { Icon, Logo } from './icons.jsx';
import './styles/platform-public.css';

const MISSING = new Set(['PGRST202', '42883', '42P01']);
const firstRow = (data) => (Array.isArray(data) ? data[0] ?? null : data ?? null);

function formatAsOf(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
  } catch {
    return value;
  }
}

function MediaKitMessage({ title, children }) {
  return <main className="brand-screen"><section className="brand-card brand-message"><a href="/" aria-label="Fanatic home"><Logo /></a><h1>{title}</h1>{children}</section></main>;
}

export function MediaKitPage({ supabase, handle }) {
  const [state, setState] = useState({ loading: true, error: '', row: null, store: null, stats: null });
  const [booking, setBooking] = useState(false);
  const [shareStatus, setShareStatus] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([
      supabase.rpc('get_published_media_kit', { p_storefront_handle: handle }),
      supabase.rpc('get_published_storefront', { p_storefront_handle: handle }),
      supabase.rpc('get_media_kit_stats', { p_storefront_handle: handle }),
    ]).then(([kitResult, storeResult, statsResult]) => {
      if (!active) return;
      if (kitResult.error && !MISSING.has(kitResult.error.code) && kitResult.error.status !== 404) {
        setState({ loading: false, error: friendlyError(kitResult.error), row: null, store: null, stats: null });
        return;
      }
      const row = kitResult.error ? null : firstRow(kitResult.data);
      if (row?.handle && row.handle !== handle) window.history.replaceState({}, '', `/k/${row.handle}${window.location.search}`);
      setState({
        loading: false,
        error: '',
        row,
        store: storeResult.error ? null : firstRow(storeResult.data),
        stats: statsResult.error ? null : firstRow(statsResult.data),
      });
    });
    return () => { active = false; };
  }, [handle, supabase]);

  const { row, store, stats } = state;
  const kit = row?.kit && typeof row.kit === 'object' ? row.kit : null;
  const name = row?.display_name || row?.handle || '';
  const currentHandle = row?.handle || handle;
  const design = useMemo(() => normalizeDesign(store?.design || (row?.accent ? { accent: row.accent } : {})), [row, store]);
  const avatar = normalizeWebUrl(row?.avatar_url) || normalizeWebUrl(design.avatarUrl) || '';
  const pageUrl = `${window.location.origin}/k/${currentHandle}`;

  usePageMeta({
    title: kit ? `${name}: media kit${kit.niche ? ` · ${kit.niche}` : ''}` : '',
    description: kit?.headline || '',
    image: avatar,
    url: kit ? pageUrl : '',
  });

  if (state.loading) return <LoadingScreen label="Loading media kit…" />;
  if (state.error) return <MediaKitMessage title="Media kit unavailable"><p>{state.error}</p></MediaKitMessage>;
  if (!kit) return <MediaKitMessage title="This media kit isn’t live yet."><p>It may be unpublished, or the address may be incorrect.</p></MediaKitMessage>;

  const platforms = (Array.isArray(kit.platforms) ? kit.platforms : [])
    .map((entry) => ({ ...entry, meta: MEDIA_KIT_PLATFORMS.find((platform) => platform.id === entry?.platform) }))
    .filter((entry) => entry.meta && Number.isFinite(Number(entry.followers)));
  const reach = totalFollowers(platforms);
  const packages = Array.isArray(kit.packages) ? kit.packages.filter((item) => item?.name) : [];
  const brands = Array.isArray(kit.collaborations) ? kit.collaborations.filter((item) => item?.name) : [];
  const contact = kit.contact || { type: 'none' };
  const bookingBlock = contact.type === 'booking'
    ? (Array.isArray(store?.blocks) ? store.blocks : []).find((block) => block?.id === contact.blockId && block.type === 'booking' && block.active !== false)
    : null;
  const contactEmail = contact.type === 'email' && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(contact.email || '') ? contact.email : '';
  const asOf = formatAsOf(kit.asOf);
  const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();

  return <main className="public-page media-kit-page" style={{ ...designVariables(design), '--kit-accent': kitAccent(design.accent) }}>
    <div className="media-kit-toolbar">
      {shareStatus && <span role="status">{shareStatus}</span>}
      <button type="button" onClick={async () => {
        const result = await shareOrCopy({ title: `${name}: media kit`, url: pageUrl });
        setShareStatus(result === 'copied' ? 'Link copied' : result === 'failed' ? 'Copy the address bar to share' : '');
        if (result === 'copied' || result === 'failed') setTimeout(() => setShareStatus(''), 2500);
      }}><Icon name="share" size={15} />Share</button>
      <button type="button" onClick={() => window.print()}><Icon name="download" size={15} />Save as PDF</button>
    </div>

    <article className="media-kit-sheet" aria-labelledby="media-kit-name">
      <header className="media-kit-header">
        {avatar ? <img className="media-kit-avatar" src={avatar} alt="" /> : <span className="media-kit-avatar is-initials" aria-hidden="true">{initials}</span>}
        <div>
          <span className="media-kit-eyebrow">Media kit{kit.niche ? ` · ${kit.niche}` : ''}</span>
          <h1 id="media-kit-name">{name}</h1>
          <span className="media-kit-handle">@{currentHandle}</span>
        </div>
      </header>
      <p className="media-kit-headline">{kit.headline}</p>
      {row.bio && <p className="media-kit-bio">{row.bio}</p>}

      {platforms.length > 0 && <section className="media-kit-section" aria-labelledby="media-kit-audience-size">
        <h2 id="media-kit-audience-size">Audience</h2>
        <div className="media-kit-stats">
          {platforms.length > 1 && <div className="media-kit-stat is-total"><b>{formatFollowers(reach)}</b><span>Total followers</span></div>}
          {platforms.map((entry) => {
            const url = normalizeWebUrl(entry.url);
            const label = <><SocialIcon platform={entry.meta.icon} size={14} />{entry.meta.label} {entry.meta.unit}</>;
            return <div className="media-kit-stat" key={entry.platform}>
              <b>{formatFollowers(entry.followers)}</b>
              <span>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{label}</a> : label}</span>
            </div>;
          })}
        </div>
        {asOf && <p className="media-kit-note">Follower counts as of {asOf}, entered by {name}.</p>}
      </section>}

      {stats && <section className="media-kit-section" aria-labelledby="media-kit-fanatic-stats">
        <h2 id="media-kit-fanatic-stats">Page activity, last {stats.period_days || 30} days</h2>
        <div className="media-kit-stats">
          <div className="media-kit-stat"><b>{formatFollowers(stats.page_views)}</b><span>Page views</span></div>
          <div className="media-kit-stat"><b>{formatFollowers(stats.clicks)}</b><span>Link and offer clicks</span></div>
        </div>
        <p className="media-kit-note">Measured by Fanatic on {name}’s page. Daily totals only, with no visitor data.</p>
      </section>}

      {kit.audience && <section className="media-kit-section" aria-labelledby="media-kit-who">
        <h2 id="media-kit-who">Who follows {name}</h2>
        <p className="media-kit-audience">{kit.audience}</p>
      </section>}

      {packages.length > 0 && <section className="media-kit-section" aria-labelledby="media-kit-rates">
        <h2 id="media-kit-rates">Packages and rates</h2>
        <div className="media-kit-packages">
          {packages.map((item, index) => <div className="media-kit-package" key={`${item.name}-${index}`}>
            <b>{item.name}</b>
            {item.description && <p>{item.description}</p>}
            <strong>{item.priceInr !== null && item.priceInr !== undefined && item.priceInr !== '' ? formatINR(String(item.priceInr)) : 'On request'}</strong>
          </div>)}
        </div>
        <p className="media-kit-note">Rates in Indian rupees. GST extra where applicable.</p>
      </section>}

      {brands.length > 0 && <section className="media-kit-section" aria-labelledby="media-kit-brands">
        <h2 id="media-kit-brands">Brands {name} has worked with</h2>
        <ul className="media-kit-brands">
          {brands.map((brand, index) => {
            const url = normalizeWebUrl(brand.url);
            return <li key={`${brand.name}-${index}`}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{brand.name}</a> : brand.name}</li>;
          })}
        </ul>
      </section>}

      {(contactEmail || bookingBlock) && <section className="media-kit-section" aria-labelledby="media-kit-contact">
        <h2 id="media-kit-contact">Work together</h2>
        <div className="media-kit-contact">
          <p>{bookingBlock ? `Book a call with ${name} to talk about a campaign.` : `Email ${name} about a campaign.`}</p>
          {bookingBlock
            ? <button type="button" className="media-kit-cta" onClick={() => setBooking(true)}>{bookingBlock.title || 'Book a call'}</button>
            : <a className="media-kit-cta" href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Collaboration with ${name}`)}`}>{contactEmail}</a>}
        </div>
      </section>}

      <footer className="media-kit-footer">
        {store ? <a href={`/s/${currentHandle}`}>{name}’s page</a> : null}{store ? ' · ' : ''}Made with Fanatic
      </footer>
    </article>

    {booking && bookingBlock && <BookingDialog supabase={supabase} handle={currentHandle} block={bookingBlock} creatorName={name} themeColor={design.accent} onClose={() => setBooking(false)} />}
  </main>;
}
