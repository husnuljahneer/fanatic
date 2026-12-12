import { useEffect, useRef, useState } from 'react';
import { SiApplepodcasts, SiFacebook, SiInstagram, SiSpotify, SiSubstack, SiTelegram, SiThreads, SiTiktok, SiTwitch, SiWhatsapp, SiX, SiYoutube } from '@icons-pack/react-simple-icons';
import { BLOCK_CATALOG, NATIVE_PAID_TYPES, SELLABLE_TYPES, cleanBadge, getVideoEmbedUrl, isDarkColor, normalizeDesign, normalizeWebUrl, offerPoints, offerPricing, profileHighlights } from './storefront.js';
import { SPOTLIGHTS, designFontIds, fontStylesheetHref, isStructureBlock, isVisibleNow, scheduleState } from './storefront.js';
import { supabaseConfigError } from './config.js';
import { replyWindow } from './commerce.js';
import { BlockIcon, Icon, Logo } from './icons.jsx';
import './styles/storefront.css';

export const SOCIAL_ICONS = {
  Instagram: SiInstagram,
  TikTok: SiTiktok,
  YouTube: SiYoutube,
  Spotify: SiSpotify,
  'Apple Podcasts': SiApplepodcasts,
  Facebook: SiFacebook,
  X: SiX,
  Twitch: SiTwitch,
  Substack: SiSubstack,
  WhatsApp: SiWhatsapp,
  Telegram: SiTelegram,
  Threads: SiThreads,
};

export const SOCIAL_MARKS = { LinkedIn: 'in' };

export const socialMark = (platform) => SOCIAL_MARKS[platform] || platform.slice(0, 2).toLowerCase();

export function SocialIcon({ platform, size = 16 }) {
  const Brand = SOCIAL_ICONS[platform];
  if (Brand) return <Brand className="social-brand-icon" size={size} color="currentColor" aria-hidden="true" focusable="false" />;
  if (platform === 'Website') return <Icon name="globe" size={size} />;
  return <span className="social-text-mark" aria-hidden="true">{socialMark(platform)}</span>;
}

export const typeDetails = (type) => BLOCK_CATALOG.find((item) => item.type === type);

// Short labels visitors see on cards (the studio uses the longer catalog labels).
const PUBLIC_KIND = {
  booking: '1:1 session',
  download: 'Digital product',
  webinar: 'Live session',
  membership: 'Membership',
  question: 'Priority DM',
  image: 'Gallery',
  podcast: 'Podcast',
  video: 'Video',
  affiliate: 'Recommended',
  course: 'Course',
  link: 'Link',
  product: 'Product',
};

// Structure blocks (heading, text, divider) have no section of their own: they stay in the current one.
const groupSections = (blocks) => blocks.reduce((groups, block) => {
  const title = block.sectionTitle?.trim() || '';
  const lastGroup = groups.at(-1);
  if (lastGroup && isStructureBlock(block)) lastGroup.blocks.push(block);
  else if (!lastGroup || lastGroup.title !== title) groups.push({ title, blocks: [block] });
  else lastGroup.blocks.push(block);
  return groups;
}, []);

// Split a section at structure blocks, so every layout (grid, masonry, carousel) restarts after one.
const groupSegments = (blocks) => blocks.reduce((segments, block) => {
  if (isStructureBlock(block)) segments.push({ structure: true, block });
  else if (segments.at(-1)?.items) segments.at(-1).items.push(block);
  else segments.push({ structure: false, items: [block] });
  return segments;
}, []);

// Fonts beyond the presets load on demand: one stylesheet per family, added once per document.
export function loadStoreFonts(ids) {
  if (typeof document === 'undefined') return;
  for (const id of ids) {
    const href = fontStylesheetHref(id);
    if (!href || document.head.querySelector(`link[data-store-font="${id}"]`)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.storeFont = id;
    document.head.append(link);
  }
}

export function useStoreFonts(design) {
  const ids = designFontIds(design).join(' ');
  useEffect(() => {
    if (ids) loadStoreFonts(ids.split(' '));
  }, [ids]);
}

const STARTERS = [['link', 'Add a link', 'link'], ['booking', 'Add a booking', 'calendar'], ['download', 'Add a free download', 'download']];

// Consecutive testimonials in a section become one swipeable row.
const groupRuns = (blocks) => blocks.reduce((runs, block) => {
  const last = runs.at(-1);
  if (block.type === 'testimonial' && last?.quotes) last.items.push(block);
  else runs.push(block.type === 'testimonial' ? { quotes: true, id: block.id, items: [block] } : { quotes: false, id: block.id, block });
  return runs;
}, []);

// Studio-only extras (never set on public pages): onSelectBlock / onSelectHeader turn on click-to-edit,
// selectedId outlines the block being edited, onAddStarter shows starter actions on an empty page.
export function StorefrontPreview({ blocks, socialLinks, design, preview = 'Desktop', variables, handle = '', interactive = false, onBook, onDownload, onWebinar, onBuy, onTrackClick, previewSocialPlatforms = [], onSelectBlock, onSelectHeader, selectedId = '', onAddStarter }) {
  const rootRef = useRef(null);
  const [buyBarVisible, setBuyBarVisible] = useState(false);
  const profile = blocks.find((block) => block.type === 'hero');
  // Scheduled links show on the live page only inside their window; the studio shows them all, badged.
  const visibleBlocks = blocks.filter((block) => block.active && block.type !== 'hero' && (!interactive || isVisibleNow(block)));
  const safe = normalizeDesign(design);
  const editing = !interactive && Boolean(onSelectBlock || onSelectHeader);
  useStoreFonts(safe);
  const avatarUrl = normalizeWebUrl(safe.avatarUrl);
  const coverUrl = normalizeWebUrl(safe.heroImage);
  const name = profile?.title?.trim() || 'Your name';
  const initial = name.slice(0, 1).toUpperCase();
  const heroBadge = String(profile?.badge || '').trim().slice(0, 48);
  const highlights = profileHighlights(profile?.highlights);
  const sections = groupSections(visibleBlocks);
  const Heading = interactive ? 'h1' : 'h2';
  const socialItems = previewSocialPlatforms.length > 0
    ? previewSocialPlatforms.map((platform) => ({ id: platform, platform, url: '' }))
    : socialLinks.filter((link) => normalizeWebUrl(link.url)).map((link) => ({ ...link, url: normalizeWebUrl(link.url) }));
  // In the studio, every block is a button that opens its editor.
  const edit = editing ? (block) => ({
    tabIndex: 0,
    role: 'button',
    'aria-label': `Edit ${block.title || block.label || typeDetails(block.type)?.label || 'this block'}`,
    'data-edit-target': '',
    'data-selected': selectedId === block.id ? 'true' : undefined,
  }) : null;
  const handlers = { interactive, onBook, onDownload, onWebinar, onBuy, onTrackClick, edit };
  // The first featured offer gets a buy bar that slides in once its card scrolls away.
  const buyBlock = visibleBlocks.find((block) => isFeaturedOffer(block));
  const buyBlockId = buyBlock?.id;

  useEffect(() => {
    setBuyBarVisible(false);
    if (!buyBlockId || typeof IntersectionObserver === 'undefined') return undefined;
    const target = [...(rootRef.current?.querySelectorAll('[data-block-id]') || [])].find((node) => node.dataset.blockId === buyBlockId);
    if (!target) return undefined;
    // The studio previews scroll inside a frame, the public page scrolls the window.
    const root = scrollParent(rootRef.current);
    const observer = new IntersectionObserver(([entry]) => {
      setBuyBarVisible(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0));
    }, { root });
    observer.observe(target);
    return () => observer.disconnect();
  }, [buyBlockId]);

  const classes = [
    'storefront',
    `device-${String(preview).toLowerCase()}`,
    `tpl-${safe.template}`,
    // A custom heading font replaces the preset's display tweaks (font-custom, from designClasses).
    safe.fontHeading ? '' : `font-${safe.font}`,
    `layout-${safe.layout}`,
    `links-${safe.buttonStyle}`,
    `corners-${safe.corners}`,
    `hero-align-${safe.heroAlignment}`,
    `hero-text-${safe.heroTextColor}`,
    `hero-height-${safe.heroHeight}`,
    `avatar-${safe.avatarShape}`,
    `social-${safe.socialStyle}`,
    `section-style-${safe.sectionStyle}`,
    coverUrl ? 'has-cover' : 'no-cover',
    isDarkColor(safe.background) ? 'bg-dark' : 'bg-light',
    ...designClasses(safe, variables),
    editing ? 'is-editing' : '',
  ].filter(Boolean).join(' ');
  const backgroundImage = safe.backgroundType === 'image' ? normalizeWebUrl(safe.backgroundImage) : null;

  // Click-to-edit: one delegated handler, so blocks added by other modules work too (data-block-id).
  const selectFrom = (target) => {
    const node = target?.closest?.('[data-block-id], .sf-hero');
    if (!node || !rootRef.current?.contains(node) || node.closest('.sf-starter')) return false;
    if (node.dataset.blockId) onSelectBlock?.(node.dataset.blockId);
    else onSelectHeader?.();
    return true;
  };
  const editProps = editing ? {
    onClick: (event) => { if (selectFrom(event.target)) event.preventDefault(); },
    onKeyDown: (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-edit-target]') && selectFrom(event.target)) event.preventDefault();
    },
  } : {};
  const heroEdit = editing ? { tabIndex: 0, role: 'button', 'aria-label': 'Edit header: photo, cover and alignment', 'data-edit-target': '' } : {};

  return <div className={classes} style={variables} ref={rootRef} {...editProps}>
    {backgroundImage && <div className="sf-bg-media" aria-hidden="true" />}
    <div className="sf-backdrop" aria-hidden="true"><span /><span /><span /></div>
    <div className="sf-page">
      <div className="sf-topbar"><span className="sf-mark" aria-hidden="true">{initial}</span><span className="sf-handle">@{handle || 'your-page'}</span></div>
      <header className="sf-hero" {...heroEdit}>
        {coverUrl && <div className="sf-cover"><img src={coverUrl} alt="" loading="lazy" /></div>}
        <div className="sf-identity">
          <div className="sf-avatar">{avatarUrl ? <img src={avatarUrl} alt="" loading="lazy" /> : <span>{initial}</span>}</div>
          {heroBadge && <span className="sf-hero-badge"><Icon name="badge-check" size={15} />{heroBadge}</span>}
          <Heading className="sf-name">{name}</Heading>
          {profile?.copy && <p className="sf-bio">{profile.copy}</p>}
          {highlights.length > 0 && <dl className="sf-stats">{highlights.map((item) => <div key={`${item.value}-${item.label}`}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
          {socialItems.length > 0 && <nav className="sf-socials" aria-label="Social profiles">{socialItems.map((link) => {
            const inner = <>{safe.socialStyle !== 'text' && <SocialIcon platform={link.platform} />}{safe.socialStyle !== 'icons' && <span>{link.platform}</span>}</>;
            return link.url && !editing
              ? <a key={link.id} href={link.url} target="_blank" rel="noopener noreferrer" aria-label={link.platform} title={link.platform} onClick={interactive ? () => onTrackClick?.('social_click', link.id) : undefined}>{inner}</a>
              : <span key={link.id} title={link.platform}>{inner}</span>;
          })}</nav>}
        </div>
      </header>
      <div className="sf-sections">
        {sections.length === 0 && !interactive && (onAddStarter
          ? <div className="sf-starter">
            <p><b>Your page is empty</b><span>Start with one of these. You can change everything later.</span></p>
            <div>{STARTERS.map(([type, label, icon]) => <button key={type} type="button" onClick={() => onAddStarter(type)}><Icon name={icon} size={17} />{label}</button>)}</div>
          </div>
          : <p className="sf-empty">Add content to fill your page.</p>)}
        {sections.map((group, index) => <section className="sf-section" key={`${group.title}-${index}`}>
          {group.title && <h3 className="sf-section-title"><span>{group.title}</span></h3>}
          {groupSegments(group.blocks).map((segment, segmentIndex) => segment.structure
            ? <StructureBlock key={segment.block.id} block={segment.block} level={interactive ? 'h2' : 'h3'} edit={handlers.edit} />
            : <div className="sf-items" key={`items-${segmentIndex}`}>{groupRuns(segment.items).map((run) => run.quotes
              ? <div className="sf-quotes" key={run.id}>{run.items.map((block) => <Testimonial key={block.id} block={block} edit={handlers.edit} />)}</div>
              : <PublicBlock key={run.id} block={run.block} {...handlers} />)}</div>)}
        </section>)}
      </div>
      <footer className="sf-footer">{interactive
        ? <a className="sf-badge" href="/" rel="noopener"><Logo compact />Made with <b>fanatic</b></a>
        : <span className="sf-badge"><Logo compact />Made with <b>fanatic</b></span>}</footer>
      {buyBlock && buyBarVisible && <BuyBar block={buyBlock} {...handlers} />}
    </div>
  </div>;
}

// Classes for the design studio v2 keys; none for designs that don't use them.
function designClasses(safe, variables) {
  const vars = variables || {};
  const background = safe.backgroundType === 'image' && !vars['--store-bg-image'] ? 'solid' : safe.backgroundType;
  // A custom button colour on the template's own button style shows as a solid fill.
  const variant = safe.buttonVariant === 'auto' && vars['--store-button'] ? 'filled' : safe.buttonVariant;
  return [
    background !== 'solid' ? `bgt-${background}` : '',
    background === 'texture' ? `tex-${safe.texture}` : '',
    variant !== 'auto' ? `btn-${variant}` : '',
    safe.buttonShape !== 'auto' ? `btnshape-${safe.buttonShape}` : '',
    vars['--store-button'] ? 'has-button-color' : '',
    vars['--store-title'] ? 'has-title-color' : '',
    safe.fontScale !== 'm' ? `type-${safe.fontScale}` : '',
    safe.fontHeading ? 'font-custom' : '',
  ];
}

// Heading, text and divider blocks: on the page background, not clickable, no analytics.
function StructureBlock({ block, level = 'h2', edit }) {
  const editAttrs = edit?.(block) || {};
  if (block.type === 'heading') {
    const Tag = level;
    return <Tag className="sf-heading-block" data-block-id={block.id} {...editAttrs}>{String(block.title || '').slice(0, 80)}</Tag>;
  }
  if (block.type === 'text') return <p className="sf-text-block" data-block-id={block.id} {...editAttrs}>{String(block.copy || '').slice(0, 600)}</p>;
  const variant = ['line', 'dots', 'space'].includes(block.variant) ? block.variant : 'line';
  return <div className={`sf-divider sf-divider-${variant}`} data-block-id={block.id} {...editAttrs}><hr /></div>;
}

function scrollParent(node) {
  for (let element = node?.parentElement; element && element !== document.body; element = element.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(element).overflowY)) return element;
  }
  return null;
}

const isFeaturedOffer = (block) => block?.featured === true
  && (SELLABLE_TYPES.includes(block.type) || block.access === 'paid')
  && !(block.type === 'webinar' && isWebinarEnded(block));

function actionLabel(block, { isPaid, nativePaid, webinarEnded, replayUrl, isOffer, url }) {
  if (block.type === 'webinar' && webinarEnded) return replayUrl ? 'Watch replay' : 'Ended';
  const custom = String(block.ctaLabel || '').trim().slice(0, 28);
  if (custom && isOffer) return custom;
  switch (block.type) {
    case 'booking': return nativePaid ? 'Book now' : 'Pick a time';
    case 'download': return nativePaid ? 'Buy now' : block.access === 'lead' ? 'Get it free' : 'Download';
    case 'webinar': return nativePaid ? 'Reserve a seat' : 'Register free';
    case 'membership': return 'Join';
    case 'question': return 'Ask now';
    case 'course': return isPaid ? 'Enroll now' : 'Start learning';
    case 'product': return isPaid || block.price ? 'Buy now' : 'View';
    case 'podcast': return isPaid ? 'Buy access' : 'Listen';
    case 'video': return isPaid ? 'Buy access' : 'Watch';
    case 'affiliate': return 'Shop';
    case 'image': return url ? 'Open' : '';
    default: return isPaid ? 'Buy now' : 'Visit';
  }
}

function trustLine(block, { nativePaid, isPaid }) {
  if (block.type === 'membership') return 'UPI Autopay or card · cancel anytime';
  if (nativePaid) return block.type === 'download' ? 'Secure UPI checkout · instant download' : 'Secure checkout · UPI, cards, netbanking';
  if (isPaid) return 'Checkout on the creator’s site';
  if (block.type === 'download') return block.access === 'lead' ? 'Free · sent to you instantly' : 'Free · instant download';
  if (block.type === 'webinar') return 'Free · calendar invite included';
  if (block.type === 'booking') return 'Free · instant confirmation';
  return '';
}

function offerChips(block, webinarDate) {
  const chips = [];
  if (block.type === 'booking') {
    const minutes = Number(block.availability?.durationMinutes);
    if (minutes > 0) chips.push({ icon: 'clock', text: minutes < 60 ? `${minutes} min` : minutes % 60 ? `${(minutes / 60).toFixed(1)} hr` : `${minutes / 60} hr` });
    if (block.location?.trim()) chips.push({ icon: 'pin', text: block.location.trim().slice(0, 40) });
  }
  if (block.type === 'webinar' && webinarDate) chips.push({ icon: 'calendar', text: webinarDate });
  if (block.type === 'question') chips.push({ icon: 'clock', text: `Reply within ${replyWindow(block.replyWindow).label}` });
  if (block.type === 'membership') chips.push({ icon: 'refresh', text: String(block.yearlyPrice || '').trim() ? 'Monthly or yearly' : 'Billed monthly' });
  if (block.type === 'download') {
    const extension = String(block.fileName || '').split('.').pop();
    if (block.fileName && extension && extension.length <= 5) chips.push({ icon: 'file', text: extension.toUpperCase() });
  }
  return chips;
}

// What a block does when used on the live page: open a dialog, follow a link, or nothing (preview).
function blockBehavior(block, { interactive, onBook, onDownload, onWebinar, onBuy, onTrackClick }) {
  if (!interactive) return { kind: 'static' };
  const track = () => onTrackClick?.('content_click', block.id);
  const isPaid = block.access === 'paid';
  const nativePaid = isPaid && NATIVE_PAID_TYPES.includes(block.type);
  if (block.type === 'webinar' && isWebinarEnded(block)) {
    const replayUrl = normalizeWebUrl(block.replayUrl);
    return replayUrl ? { kind: 'link', href: replayUrl, rel: 'noopener noreferrer', onClick: track } : { kind: 'static' };
  }
  const handler = nativePaid || block.type === 'membership' ? onBuy : block.type === 'booking' ? onBook : block.type === 'download' ? onDownload : block.type === 'webinar' ? onWebinar : null;
  if (handler) return { kind: 'button', onClick: () => { track(); handler(block); } };
  const url = normalizeWebUrl(block.url);
  if (url) return { kind: 'link', href: url, rel: block.type === 'affiliate' ? 'noopener noreferrer sponsored' : 'noopener noreferrer', onClick: track };
  return { kind: 'static' };
}

function OfferPrice({ pricing }) {
  if (pricing.price) {
    return <span className="sf-price">
      <strong>{pricing.price}{pricing.per && <small className="sf-price-per">/{pricing.per}</small>}</strong>
      {pricing.compareAt && <s><span className="visually-hidden">Original price </span>{pricing.compareAt}</s>}
      {pricing.saving >= 5 && <em>Save {pricing.saving}%</em>}
    </span>;
  }
  return pricing.free ? <span className="sf-price is-free"><strong>Free</strong></span> : <span className="sf-price" />;
}

export function PublicBlock({ block, interactive, onBook, onDownload, onWebinar, onBuy, onTrackClick, edit }) {
  if (block.type === 'testimonial') return <div className="sf-quotes"><Testimonial block={block} edit={edit} /></div>;
  if (isStructureBlock(block)) return <StructureBlock block={block} level={interactive ? 'h2' : 'h3'} edit={edit} />;
  const editAttrs = edit?.(block) || {};
  const extras = linkExtras(block, interactive);
  const url = normalizeWebUrl(block.url);
  const imageUrl = normalizeWebUrl(block.imageUrl);
  const videoUrl = block.type === 'video' ? getVideoEmbedUrl(block.url) : null;
  const isPaid = block.access === 'paid';
  const nativePaid = isPaid && NATIVE_PAID_TYPES.includes(block.type);
  const webinarEnded = block.type === 'webinar' && isWebinarEnded(block);
  const replayUrl = block.type === 'webinar' ? normalizeWebUrl(block.replayUrl) : null;
  const isOffer = SELLABLE_TYPES.includes(block.type) || isPaid;
  const featured = isFeaturedOffer(block);
  const pricing = offerPricing(block);
  const action = actionLabel(block, { isPaid, nativePaid, webinarEnded, replayUrl, isOffer, url });
  const webinarDate = block.type === 'webinar' ? formatWebinarDate(block) : '';
  const chips = isOffer ? offerChips(block, webinarDate) : [];
  const points = featured ? offerPoints(block.points) : [];
  const badge = isOffer ? cleanBadge(block.badge) : '';
  const trust = featured ? trustLine(block, { nativePaid, isPaid }) : '';
  const imageAlt = block.type === 'image' ? (block.alt?.trim() || block.title || '') : '';
  const kind = PUBLIC_KIND[block.type] || typeDetails(block.type)?.label || block.label;
  const className = ['sf-item', `sf-type-${block.type}`, imageUrl ? 'has-media' : 'no-media', isPaid ? 'is-paid' : '', webinarEnded ? 'is-ended' : '', isOffer ? 'sf-offer' : '', featured ? 'is-featured' : '', badge ? 'has-tag' : '', ...extras.classes].filter(Boolean).join(' ');

  const media = imageUrl
    ? <span className="sf-item-media"><img src={imageUrl} alt={imageAlt} loading="lazy" /></span>
    : <span className="sf-item-icon" aria-hidden="true"><BlockIcon type={block.type} size={featured ? 24 : 20} /></span>;
  const cta = action && <span className="sf-item-cta"><span>{action}</span>{!(webinarEnded && !replayUrl) && <Icon name={isOffer ? 'arrow-right' : 'arrow-up-right'} size={15} strokeWidth={2} />}</span>;
  const content = <>
    {extras.badge}
    {media}
    <span className="sf-item-body">
      <span className="sf-item-kind">{kind}{block.type === 'webinar' && !webinarEnded && webinarDate ? <i className="sf-live-dot" /> : null}{badge && <em className="sf-tag">{badge}</em>}</span>
      <b className="sf-item-title">{block.title}</b>
      {block.copy && <small className="sf-item-copy">{block.copy}</small>}
      {chips.length > 0 && <span className="sf-chips">{chips.map((chip) => <i key={`${chip.icon}-${chip.text}`}><Icon name={chip.icon} size={12} />{chip.text}</i>)}</span>}
      {!isOffer && block.type === 'webinar' && webinarDate && <small className="sf-item-meta"><Icon name="clock" size={13} />{webinarDate}</small>}
      {block.type === 'affiliate' && block.disclosure && <small className="sf-item-meta sf-disclosure">{block.disclosure}</small>}
    </span>
    {points.length > 0 && <span className="sf-points">{points.map((point) => <span key={point}><Icon name="check" size={13} strokeWidth={2.6} />{point}</span>)}</span>}
    {isOffer
      ? <span className="sf-offer-foot"><OfferPrice pricing={pricing} />{cta}</span>
      : cta}
    {trust && <small className="sf-trust"><Icon name={nativePaid ? 'lock' : 'zap'} size={12} />{trust}</small>}
  </>;

  if (block.type === 'video' && videoUrl && !isPaid) {
    return <article className={['sf-item sf-type-video sf-video', ...extras.classes].join(' ')} data-block-id={block.id} {...editAttrs}>
      {extras.badge}
      <div className="sf-video-frame"><iframe src={videoUrl} title={block.title} tabIndex={editAttrs.role ? -1 : undefined} loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen /></div>
      <span className="sf-item-body"><span className="sf-item-kind">Video</span><b className="sf-item-title">{block.title}</b>{block.copy && <small className="sf-item-copy">{block.copy}</small>}</span>
    </article>;
  }

  const behavior = blockBehavior(block, { interactive, onBook, onDownload, onWebinar, onBuy, onTrackClick });
  if (behavior.kind === 'button') return <button className={`${className} sf-action`} type="button" data-block-id={block.id} onClick={behavior.onClick}>{content}</button>;
  if (behavior.kind === 'link') return <a className={className} href={behavior.href} target="_blank" rel={behavior.rel} data-block-id={block.id} onClick={behavior.onClick}>{content}</a>;
  return <article className={className} data-block-id={block.id} {...editAttrs}>{content}</article>;
}

// Spotlight animation and schedule state for links. The studio badges scheduled and expired links;
// the live page never renders them (StorefrontPreview filters them out).
function linkExtras(block, interactive) {
  const spotlight = SPOTLIGHTS.includes(block.spotlight) && block.spotlight !== 'none' ? block.spotlight : '';
  const schedule = interactive ? 'always' : scheduleState(block);
  const classes = [spotlight ? `sf-spot sf-spot-${spotlight}` : '', schedule === 'scheduled' ? 'is-scheduled' : '', schedule === 'expired' ? 'is-expired' : ''];
  const badge = schedule === 'scheduled' || schedule === 'expired'
    ? <span className={`sf-schedule-badge is-${schedule}`}><Icon name="clock" size={12} />{schedule === 'scheduled' ? `Scheduled · ${formatScheduleDate(block.visibleFrom)}` : 'Expired'}</span>
    : null;
  return { classes, badge };
}

function formatScheduleDate(value) {
  const timestamp = Date.parse(value || '');
  if (!Number.isFinite(timestamp)) return '';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp));
}

function Testimonial({ block, edit }) {
  const rating = Math.min(5, Math.max(0, Math.round(Number(block.rating ?? 5)) || 0));
  const photo = normalizeWebUrl(block.imageUrl);
  const name = block.title?.trim() || 'Happy client';
  return <figure className="sf-quote" data-block-id={edit ? block.id : undefined} {...(edit?.(block) || {})}>
    {rating > 0 && <span className="sf-stars" role="img" aria-label={`Rated ${rating} out of 5`}>{Array.from({ length: 5 }, (_, index) => <Icon key={index} name="star" size={14} className={index < rating ? 'is-on' : ''} />)}</span>}
    <blockquote>{block.copy}</blockquote>
    <figcaption>
      <span className="sf-quote-photo">{photo ? <img src={photo} alt="" loading="lazy" /> : name.slice(0, 1).toUpperCase()}</span>
      <span><b>{name}</b>{block.role?.trim() && <small>{block.role.trim().slice(0, 60)}</small>}</span>
    </figcaption>
  </figure>;
}

function BuyBar({ block, ...handlers }) {
  const pricing = offerPricing(block);
  const isPaid = block.access === 'paid';
  const nativePaid = isPaid && NATIVE_PAID_TYPES.includes(block.type);
  const label = actionLabel(block, { isPaid, nativePaid, webinarEnded: false, replayUrl: null, isOffer: true, url: normalizeWebUrl(block.url) });
  const behavior = blockBehavior(block, handlers);
  const button = behavior.kind === 'button'
    ? <button type="button" className="sf-buybar-cta" onClick={behavior.onClick}>{label}</button>
    : behavior.kind === 'link'
      ? <a className="sf-buybar-cta" href={behavior.href} target="_blank" rel={behavior.rel} onClick={behavior.onClick}>{label}</a>
      : <span className="sf-buybar-cta">{label}</span>;
  return <div className="sf-buybar" role="region" aria-label={`Get ${block.title}`}>
    <span className="sf-buybar-copy"><b>{block.title}</b><span>{pricing.price || (pricing.free ? 'Free' : '')}{pricing.per && `/${pricing.per}`}{pricing.compareAt && <s>{pricing.compareAt}</s>}</span></span>
    {button}
  </div>;
}

export function isWebinarEnded(block, now = Date.now()) {
  const timestamp = Date.parse(block?.startsAt || '');
  return Number.isFinite(timestamp) && timestamp <= now;
}

export function formatWebinarDate(block) {
  const timestamp = Date.parse(block.startsAt || '');
  if (!Number.isFinite(timestamp)) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: block.timezone }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

export function getAnalyticsSource() {
  const source = new URLSearchParams(window.location.search).get('utm_source');
  if (source?.trim()) return source.trim().slice(0, 120);
  if (!document.referrer) return '';
  try {
    return new URL(document.referrer).hostname.replace(/^www\./i, '').slice(0, 120);
  } catch {
    return '';
  }
}

export function SetupScreen() {
  return <main className="brand-screen">
    <section className="brand-card">
      <Logo />
      <span className="eyebrow">Backend setup required</span>
      <h1>Connect your studio.</h1>
      <p>Fanatic uses Supabase for secure accounts and storefront storage. Add the project URL and public anon key to your environment to continue.</p>
      <pre>{supabaseConfigError}</pre>
      <p className="brand-footnote">Then apply every file in supabase/migrations in filename order and deploy the Edge Functions. See supabase/README.md.</p>
    </section>
  </main>;
}
