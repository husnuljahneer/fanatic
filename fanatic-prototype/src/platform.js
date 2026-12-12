// Pure helpers for custom domains, QR codes and the media kit. No React, no DOM: unit tested.
import { contrastRatio } from './storefront.js';

// ---------------------------------------------------------------------------
// Custom domains
// ---------------------------------------------------------------------------

// Mirrors public.is_valid_custom_domain (the database is the source of truth).
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const RESERVED_LABEL = /(^|\.)(?!xn)[a-z0-9]{2}--/;
export const RESERVED_DOMAINS = [
  'fanatic.page', 'supabase.co', 'supabase.in', 'supabase.com', 'razorpay.com',
  'example.com', 'example.net', 'example.org',
  'localhost', 'local', 'internal', 'test', 'example', 'invalid', 'onion', 'arpa', 'home', 'lan', 'corp',
];

// Accepts what creators paste ("https://Links.Priya.in/", "लिंक.भारत") and returns the
// lower-case ASCII (punycode) hostname, or an error to show next to the field.
export function normalizeCustomDomain(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { domain: '', error: 'Enter a domain.' };
  if (raw.length > 300) return { domain: '', error: 'That domain is too long.' };
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { domain: '', error: 'Enter a domain like links.yourname.in.' };
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return { domain: '', error: 'Enter just the domain, without a path or port.' };
  }
  const domain = url.hostname.toLowerCase().replace(/\.$/, '');
  if (/^[0-9.]+$/.test(domain) || domain.startsWith('[')) return { domain: '', error: 'Use a domain name, not an IP address.' };
  if (!HOSTNAME.test(domain) || RESERVED_LABEL.test(domain)) return { domain: '', error: 'Enter a domain like links.yourname.in.' };
  if (RESERVED_DOMAINS.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`))) {
    return { domain: '', error: 'That domain can’t be connected. Use one you own.' };
  }
  return { domain, error: '' };
}

// Two-label domains (priya.in) and common two-level suffixes (priya.co.in) can't hold a CNAME at
// most DNS providers: they need ALIAS/ANAME or CNAME flattening.
export function isApexDomain(domain) {
  const labels = String(domain || '').split('.');
  if (labels.length <= 2) return true;
  return labels.length === 3 && ['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'gen', 'firm', 'ind'].includes(labels[1]) && labels[2].length === 2;
}

export function domainRecords(domain, token, target) {
  return [
    { type: 'TXT', name: `_fanatic.${domain}`, value: token, purpose: 'Proves you own the domain.' },
    { type: isApexDomain(domain) ? 'ALIAS / ANAME' : 'CNAME', name: domain, value: target || '', purpose: 'Sends visitors to your Fanatic page.' },
  ];
}

// ---------------------------------------------------------------------------
// QR codes
// ---------------------------------------------------------------------------

export const QR_LIGHT = '#ffffff';
const INK = '#141414';

// Scanners need dark modules on a light background with strong contrast. The creator's accent is
// darkened until it reaches 4.5:1 on white; anything else falls back to near-black.
export function qrColors(preferred) {
  const hex = /^#[0-9a-f]{6}$/i.test(String(preferred || '')) ? preferred.toLowerCase() : INK;
  let [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
  let dark = hex;
  for (let step = 0; step < 40 && contrastRatio(dark, QR_LIGHT) < 4.5; step += 1) {
    [r, g, b] = [r, g, b].map((channel) => Math.floor(channel * 0.9));
    dark = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  }
  if (contrastRatio(dark, QR_LIGHT) < 4.5) dark = INK;
  return { dark, light: QR_LIGHT, adjusted: dark !== hex };
}

// A logo covers modules, so it is only allowed with the highest error correction (H, ~30%).
export function qrOptions({ logo = false } = {}) {
  return { errorCorrectionLevel: logo ? 'H' : 'M', margin: 4 };
}

// Geometry for the SVG preview, the SVG file and the PNG: one source of truth.
// `qr` is the result of QRCode.create(): { modules: { size, get(row, col) } }.
export function qrGeometry(qr, { margin = 4, logo = false } = {}) {
  const size = qr.modules.size;
  // Logo box: about 22% of the code, odd module count so it stays centred. Well under the ~30%
  // that level H can recover.
  let box = 0;
  if (logo) {
    box = Math.max(5, Math.round(size * 0.22));
    if (box % 2 === 0) box += 1;
  }
  const boxStart = Math.floor((size - box) / 2);
  const inBox = (row, col) => box > 0 && row >= boxStart - 1 && row < boxStart + box + 1 && col >= boxStart - 1 && col < boxStart + box + 1;
  const rects = [];
  for (let row = 0; row < size; row += 1) {
    let col = 0;
    while (col < size) {
      if (!qr.modules.get(row, col) || inBox(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < size && qr.modules.get(row, col) && !inBox(row, col)) col += 1;
      rects.push({ x: start + margin, y: row + margin, width: col - start });
    }
  }
  const total = size + margin * 2;
  return {
    total,
    path: rects.map(({ x, y, width }) => `M${x} ${y}h${width}v1h-${width}z`).join(''),
    logoBox: box > 0 ? { x: boxStart + margin, y: boxStart + margin, size: box } : null,
  };
}

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);

// Standalone SVG file. The logo must be a data: URL so the file works offline.
export function qrSvg(qr, { dark = INK, light = QR_LIGHT, margin = 4, logoDataUrl = '', title = 'QR code', pixels = 1024 } = {}) {
  const logo = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(logoDataUrl) ? logoDataUrl : '';
  const geometry = qrGeometry(qr, { margin, logo: Boolean(logo) });
  const safeDark = /^#[0-9a-f]{6}$/i.test(dark) ? dark : INK;
  const safeLight = /^#[0-9a-f]{6}$/i.test(light) ? light : QR_LIGHT;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${geometry.total} ${geometry.total}" width="${pixels}" height="${pixels}" shape-rendering="crispEdges" role="img">`,
    `<title>${escapeXml(title)}</title>`,
    `<rect width="${geometry.total}" height="${geometry.total}" fill="${safeLight}"/>`,
    `<path d="${geometry.path}" fill="${safeDark}"/>`,
  ];
  if (geometry.logoBox) {
    const { x, y, size } = geometry.logoBox;
    parts.push(`<rect x="${x - 0.5}" y="${y - 0.5}" width="${size + 1}" height="${size + 1}" rx="${(size + 1) / 5}" fill="${safeLight}"/>`);
    parts.push(`<clipPath id="qr-logo"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size / 5}"/></clipPath>`);
    parts.push(`<image href="${escapeXml(logo)}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#qr-logo)"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

export function qrFileName(label) {
  const base = String(label || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'page';
  return `fanatic-qr-${base}`;
}

// ---------------------------------------------------------------------------
// Media kit
// ---------------------------------------------------------------------------

export const MEDIA_KIT_PLATFORMS = [
  { id: 'instagram', label: 'Instagram', icon: 'Instagram', unit: 'followers' },
  { id: 'youtube', label: 'YouTube', icon: 'YouTube', unit: 'subscribers' },
  { id: 'tiktok', label: 'TikTok', icon: 'TikTok', unit: 'followers' },
  { id: 'x', label: 'X', icon: 'X', unit: 'followers' },
  { id: 'linkedin', label: 'LinkedIn', icon: 'LinkedIn', unit: 'followers' },
];

export const MEDIA_KIT_LIMITS = { headline: 120, niche: 80, audience: 600, collaborations: 20, packages: 10, name: 80, description: 300 };

const text = (value, max) => (typeof value === 'string' ? value : '').slice(0, max);

// Editor state from a stored draft (anything missing gets a default).
export function normalizeMediaKit(value) {
  const kit = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const platforms = Array.isArray(kit.platforms) ? kit.platforms : [];
  const contact = kit.contact && typeof kit.contact === 'object' ? kit.contact : {};
  return {
    headline: text(kit.headline, MEDIA_KIT_LIMITS.headline),
    niche: text(kit.niche, MEDIA_KIT_LIMITS.niche),
    audience: text(kit.audience, MEDIA_KIT_LIMITS.audience),
    asOf: /^\d{4}-\d{2}-\d{2}$/.test(kit.asOf || '') ? kit.asOf : '',
    platforms: MEDIA_KIT_PLATFORMS.map(({ id }) => {
      const entry = platforms.find((item) => item?.platform === id) || {};
      const followers = entry.followers === null || entry.followers === undefined ? '' : String(entry.followers);
      return { platform: id, followers, url: text(entry.url, 500) };
    }),
    collaborations: (Array.isArray(kit.collaborations) ? kit.collaborations : []).slice(0, MEDIA_KIT_LIMITS.collaborations)
      .map((item) => ({ name: text(item?.name, MEDIA_KIT_LIMITS.name), url: text(item?.url, 500) })),
    packages: (Array.isArray(kit.packages) ? kit.packages : []).slice(0, MEDIA_KIT_LIMITS.packages)
      .map((item) => ({ name: text(item?.name, MEDIA_KIT_LIMITS.name), description: text(item?.description, MEDIA_KIT_LIMITS.description), priceInr: item?.priceInr === null || item?.priceInr === undefined ? '' : String(item.priceInr) })),
    contact: {
      type: ['email', 'booking'].includes(contact.type) ? contact.type : 'none',
      email: text(contact.email, 254),
      blockId: text(contact.blockId, 80),
    },
    showStats: kit.showStats !== false,
  };
}

const HTTPS_URL = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]{1,5})?([/?#][^\s"<>\\]*)?$/;

// Normalises a pasted link the way the server will accept it (lower-case host), or returns null.
export function kitUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return HTTPS_URL.test(url.href) && url.href.length <= 500 ? url.href : null;
  } catch {
    return null;
  }
}

// Same rules as public.sanitize_media_kit, checked before saving so errors show in the editor.
// Returns { kit, errors } where kit is the draft to store.
export function prepareMediaKit(state, { bookingBlockIds = [], today = new Date() } = {}) {
  const errors = [];
  const kit = normalizeMediaKit(state);
  if (!kit.headline.trim()) errors.push('Add a headline.');
  const platforms = [];
  for (const entry of kit.platforms) {
    const followers = entry.followers.replace(/[\s,]/g, '');
    const url = kitUrl(entry.url);
    const label = MEDIA_KIT_PLATFORMS.find((platform) => platform.id === entry.platform)?.label;
    if (followers && !/^\d{1,10}$/.test(followers)) errors.push(`Enter ${label} followers as a whole number.`);
    else if (followers && Number(followers) > 2_000_000_000) errors.push(`${label} followers look too high.`);
    if (url === null) errors.push(`Use a full https:// link for your ${label} profile.`);
    if (followers || url) platforms.push({ platform: entry.platform, followers, url: url || '' });
  }
  if (kit.asOf) {
    const date = new Date(`${kit.asOf}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== kit.asOf) errors.push('Use a valid “as of” date.');
    else if (date.getTime() > today.getTime() + 86_400_000) errors.push('The “as of” date can’t be in the future.');
  }
  const collaborations = [];
  for (const item of kit.collaborations) {
    if (!item.name.trim()) continue;
    const url = kitUrl(item.url);
    if (url === null) errors.push(`Use a full https:// link for ${item.name.trim()}.`);
    collaborations.push({ name: item.name.trim(), url: url || '' });
  }
  const packages = [];
  for (const item of kit.packages) {
    if (!item.name.trim()) continue;
    const price = item.priceInr.replace(/[\s,₹]/g, '');
    if (price && (!/^\d{1,8}(\.\d{1,2})?$/.test(price) || Number(price) > 10_000_000)) errors.push(`Enter the rate for “${item.name.trim()}” in rupees, up to ₹1,00,00,000.`);
    packages.push({ name: item.name.trim(), description: item.description.trim(), priceInr: price });
  }
  if (kit.contact.type === 'email' && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(kit.contact.email.trim())) errors.push('Enter a valid contact email for brands.');
  if (kit.contact.type === 'booking' && !bookingBlockIds.includes(kit.contact.blockId)) errors.push('Choose a booking for brand enquiries.');
  return {
    errors,
    kit: {
      headline: kit.headline.trim(),
      niche: kit.niche.trim(),
      audience: kit.audience.trim(),
      asOf: kit.asOf,
      platforms,
      collaborations,
      packages,
      contact: kit.contact.type === 'email' ? { type: 'email', email: kit.contact.email.trim() }
        : kit.contact.type === 'booking' ? { type: 'booking', blockId: kit.contact.blockId } : { type: 'none' },
      showStats: kit.showStats,
    },
  };
}

export function formatFollowers(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '';
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: number < 1_000_000 ? 1 : 2 }).format(number);
}

export function totalFollowers(platforms) {
  return (Array.isArray(platforms) ? platforms : []).reduce((sum, entry) => sum + (Number(entry?.followers) || 0), 0);
}

// Accent for text and highlights on the white, printable kit (4.5:1 like body text).
export const kitAccent = (accent) => qrColors(accent).dark;
