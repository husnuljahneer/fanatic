import { validateAvailability } from './appointments.js';

export const DEFAULT_DESIGN = {
  template: 'paper-editorial',
  background: '#f0e9de',
  text: '#243128',
  surface: '#fffdf9',
  accent: '#a46f54',
  font: 'editorial',
  layout: 'stack',
  buttonStyle: 'card',
  corners: 'soft',
  avatarUrl: '',
  heroImage: '',
  heroOverlay: 58,
  heroAlignment: 'center',
  heroPosition: 'center',
  heroTextColor: 'dark',
  heroHeight: 'regular',
  avatarShape: 'circle',
  socialStyle: 'pill',
  sectionStyle: 'cards',
};

export const DESIGN_PRESETS = [
  { name: 'Paper', background: '#f0e9de', text: '#243128', surface: '#fffdf9', accent: '#a46f54' },
  { name: 'Ink', background: '#26332d', text: '#f5f2e9', surface: '#334139', accent: '#dc9a71' },
  { name: 'Forest', background: '#dce4d6', text: '#233228', surface: '#f5f7f1', accent: '#547552' },
  { name: 'Coast', background: '#e1eaf0', text: '#243341', surface: '#f7fafb', accent: '#527b93' },
  { name: 'Rose', background: '#f0e3e1', text: '#392b2b', surface: '#fff9f7', accent: '#a75d64' },
];

export const DESIGN_TEMPLATES = [
  {
    id: 'paper-editorial',
    name: 'Sunday editorial',
    description: 'Warm paper, expressive type, and open sections.',
    background: '#f2eee5',
    text: '#28251f',
    surface: '#fffdf8',
    accent: '#a5634e',
    font: 'editorial',
    layout: 'stack',
    buttonStyle: 'outline',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 42,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'editorial',
  },
  {
    id: 'portrait-stage',
    name: 'Portrait stage',
    description: 'A cinematic, photo-led home for coaches and performers.',
    background: '#171817',
    text: '#f5f2eb',
    surface: '#272926',
    accent: '#c28d6b',
    font: 'sans',
    layout: 'carousel',
    buttonStyle: 'outline',
    corners: 'soft',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 44,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'editorial',
  },
  {
    id: 'atelier-objects',
    name: 'Atelier objects',
    description: 'Warm gallery tones for makers and small collections.',
    background: '#eee7dc',
    text: '#302b27',
    surface: '#faf8f3',
    accent: '#a5634e',
    font: 'editorial',
    layout: 'masonry',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 42,
    heroHeight: 'regular',
    avatarShape: 'rounded',
    socialStyle: 'icons',
    sectionStyle: 'gallery',
  },
  {
    id: 'listening-room',
    name: 'Listening room',
    description: 'Deep green, considered type, and an artist-first layout.',
    background: '#1f2623',
    text: '#f5f1e8',
    surface: '#2c3430',
    accent: '#c78d61',
    font: 'sans',
    layout: 'compact',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 44,
    heroHeight: 'tall',
    avatarShape: 'square',
    socialStyle: 'icons',
    sectionStyle: 'editorial',
  },
  {
    id: 'field-journal',
    name: 'Field journal',
    description: 'A quiet, image-rich portfolio for the outdoors.',
    background: '#dfe6dc',
    text: '#25352d',
    surface: '#f6f7f1',
    accent: '#667957',
    font: 'editorial',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 44,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'gallery',
  },
  {
    id: 'after-hours',
    name: 'After hours',
    description: 'Dark cover, bright accents, and rounded links.',
    background: '#180e25',
    text: '#fbf6ff',
    surface: '#29183a',
    accent: '#ec3f83',
    font: 'sans',
    layout: 'stack',
    buttonStyle: 'filled',
    corners: 'pill',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 52,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'cards',
  },
  {
    id: 'gallery-noir',
    name: 'Gallery noir',
    description: 'Black canvas, crisp type, and a portfolio grid.',
    background: '#111111',
    text: '#f7f5f0',
    surface: '#202020',
    accent: '#d9c58f',
    font: 'sans',
    layout: 'grid',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 54,
    heroHeight: 'tall',
    avatarShape: 'square',
    socialStyle: 'pill',
    sectionStyle: 'gallery',
  },
  {
    id: 'studio-orange',
    name: 'Studio orange',
    description: 'A vivid color field with high-contrast links.',
    background: '#ff5c2e',
    text: '#171512',
    surface: '#fff8ed',
    accent: '#171512',
    font: 'sans',
    layout: 'grid',
    buttonStyle: 'filled',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 20,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'gallery',
  },
  {
    id: 'soft-focus',
    name: 'Soft focus',
    description: 'Blush surfaces, graceful type, and soft corners.',
    background: '#f2ded8',
    text: '#56383a',
    surface: '#f9eae4',
    accent: '#bd6176',
    font: 'editorial',
    layout: 'stack',
    buttonStyle: 'filled',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 22,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'cards',
  },
  {
    id: 'field-notes',
    name: 'Field notes',
    description: 'Quiet greens, natural tones, and roomy images.',
    background: '#dfe6d9',
    text: '#26372a',
    surface: '#f4f6ef',
    accent: '#416d4d',
    font: 'editorial',
    layout: 'masonry',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 46,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'text',
    sectionStyle: 'gallery',
  },
  {
    id: 'blue-hour',
    name: 'Blue hour',
    description: 'Cool blue color, pale type, and modern buttons.',
    background: '#172d61',
    text: '#f5f7ff',
    surface: '#243f7b',
    accent: '#63a6ff',
    font: 'sans',
    layout: 'grid',
    buttonStyle: 'filled',
    corners: 'pill',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 50,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'cards',
  },
  {
    id: 'clean-mono',
    name: 'Clean mono',
    description: 'A quiet monochrome layout with compact details.',
    background: '#f0f0ee',
    text: '#1e1e1d',
    surface: '#ffffff',
    accent: '#1e1e1d',
    font: 'system',
    layout: 'compact',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 18,
    heroHeight: 'compact',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'editorial',
  },
  {
    id: 'afterglow',
    name: 'Afterglow',
    description: 'Immersive photography with a bold, open introduction.',
    background: '#17171b',
    text: '#f6f4f1',
    surface: '#27272b',
    accent: '#e6a56d',
    font: 'sans',
    layout: 'grid',
    buttonStyle: 'filled',
    corners: 'pill',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 48,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'gallery',
  },
  {
    id: 'voltage',
    name: 'Voltage',
    description: 'Electric color, confident type, and graphic link buttons.',
    background: '#1e1230',
    text: '#fbf7ff',
    surface: '#302044',
    accent: '#a44df0',
    font: 'sans',
    layout: 'grid',
    buttonStyle: 'filled',
    corners: 'pill',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 52,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'petal-press',
    name: 'Petal press',
    description: 'Expressive type, soft color, and a bright image gallery.',
    background: '#f4dce5',
    text: '#54283a',
    surface: '#fff5f7',
    accent: '#c34d77',
    font: 'editorial',
    layout: 'masonry',
    buttonStyle: 'filled',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 18,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'gallery',
  },
  {
    id: 'open-folio',
    name: 'Open folio',
    description: 'A crisp monochrome portfolio with generous breathing room.',
    background: '#f2f2ef',
    text: '#191917',
    surface: '#ffffff',
    accent: '#191917',
    font: 'system',
    layout: 'compact',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 18,
    heroHeight: 'tall',
    avatarShape: 'square',
    socialStyle: 'icons',
    sectionStyle: 'editorial',
  },
];

export const BLOCK_CATALOG = [
  { type: 'booking', label: 'Calendar invite', detail: 'Let visitors book a call with you.', title: 'Book a call', copy: 'Choose a time that works for you.' },
  { type: 'download', label: 'Digital download', detail: 'Share a free file or collect emails before delivery.', title: 'Get the free guide', copy: 'Download a resource I made for you.' },
  { type: 'webinar', label: 'Webinar', detail: 'Schedule a free session and collect registrations.', title: 'Join the webinar', copy: 'Register to save your place.' },
  { type: 'image', label: 'Image / gallery', detail: 'Show a photo or add a gallery tile.', title: 'A recent project', copy: 'A little more about this image.' },
  { type: 'podcast', label: 'Podcast', detail: 'Link to an episode or your show.', title: 'Listen to the podcast', copy: 'Find the show on your favorite platform.' },
  { type: 'video', label: 'Video', detail: 'Embed a YouTube or Vimeo video.', title: 'Watch the video', copy: 'A video from my channel.' },
  { type: 'affiliate', label: 'Affiliate link', detail: 'Recommend a product and disclose the link.', title: 'A tool I recommend', copy: 'A product I use and recommend.' },
  { type: 'course', label: 'Course', detail: 'Share a class, workshop, or learning series.', title: 'Learn with me', copy: 'Explore the course.' },
  { type: 'link', label: 'Website link', detail: 'Add any other useful destination.', title: 'Visit my website', copy: 'More from my work.' },
];

export const SOCIAL_PLATFORMS = [
  'Instagram',
  'TikTok',
  'YouTube',
  'Spotify',
  'Apple Podcasts',
  'Facebook',
  'X',
  'LinkedIn',
  'Twitch',
  'Substack',
  'Website',
];

const isOption = (value, options) => options.includes(value);

export function normalizeWebUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function normalizeSocialLinks(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((social, index) => {
    const platform = typeof social?.platform === 'string' ? social.platform.trim() : '';
    const url = normalizeWebUrl(social?.url);
    if (!SOCIAL_PLATFORMS.includes(platform) || !url) return [];
    return [{
      id: typeof social.id === 'string' && social.id.trim() ? social.id : `social-${index + 1}`,
      platform,
      url,
    }];
  });
}

export function normalizeDesign(value = {}) {
  const design = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const isHex = (color) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
  const templateIds = DESIGN_TEMPLATES.map((template) => template.id);
  const overlay = Number(design.heroOverlay);
  return {
    template: isOption(design.template, templateIds) ? design.template : DEFAULT_DESIGN.template,
    background: isHex(design.background) ? design.background : DEFAULT_DESIGN.background,
    text: isHex(design.text) ? design.text : DEFAULT_DESIGN.text,
    surface: isHex(design.surface) ? design.surface : DEFAULT_DESIGN.surface,
    accent: isHex(design.accent) ? design.accent : DEFAULT_DESIGN.accent,
    font: isOption(design.font, ['sans', 'editorial', 'system']) ? design.font : DEFAULT_DESIGN.font,
    layout: isOption(design.layout, ['stack', 'grid', 'compact', 'masonry', 'carousel']) ? design.layout : DEFAULT_DESIGN.layout,
    buttonStyle: isOption(design.buttonStyle, ['card', 'filled', 'outline']) ? design.buttonStyle : DEFAULT_DESIGN.buttonStyle,
    corners: isOption(design.corners, ['soft', 'sharp', 'pill']) ? design.corners : DEFAULT_DESIGN.corners,
    avatarUrl: normalizeWebUrl(design.avatarUrl) || '',
    heroImage: normalizeWebUrl(design.heroImage) || '',
    heroOverlay: Number.isFinite(overlay) ? Math.min(90, Math.max(0, overlay)) : DEFAULT_DESIGN.heroOverlay,
    heroAlignment: isOption(design.heroAlignment, ['left', 'center']) ? design.heroAlignment : DEFAULT_DESIGN.heroAlignment,
    heroPosition: isOption(design.heroPosition, ['top', 'center', 'bottom']) ? design.heroPosition : DEFAULT_DESIGN.heroPosition,
    heroTextColor: isOption(design.heroTextColor, ['light', 'dark']) ? design.heroTextColor : DEFAULT_DESIGN.heroTextColor,
    heroHeight: isOption(design.heroHeight, ['compact', 'regular', 'tall']) ? design.heroHeight : DEFAULT_DESIGN.heroHeight,
    avatarShape: isOption(design.avatarShape, ['circle', 'rounded', 'square']) ? design.avatarShape : DEFAULT_DESIGN.avatarShape,
    socialStyle: isOption(design.socialStyle, ['pill', 'text', 'icons']) ? design.socialStyle : DEFAULT_DESIGN.socialStyle,
    sectionStyle: isOption(design.sectionStyle, ['cards', 'editorial', 'gallery']) ? design.sectionStyle : DEFAULT_DESIGN.sectionStyle,
  };
}

export function getVideoEmbedUrl(value) {
  const normalized = normalizeWebUrl(value);
  if (!normalized) return null;
  const url = new URL(normalized);
  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}` : null;
  }

  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    const id = url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts)\/([^/]+)/)?.[1];
    return id ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}` : null;
  }

  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = url.pathname.match(/\/(?:video\/)?(\d+)/)?.[1];
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }

  return null;
}

export function validateCreatorPage(blocks, socialLinks) {
  for (const block of blocks.filter((item) => item.active && item.type !== 'hero')) {
    if (block.type === 'booking') {
      if (block.access === 'paid') return 'Paid appointments will be available when checkout is connected. Keep this booking free for now.';
      const availabilityError = validateAvailability(block.availability);
      if (availabilityError) return availabilityError;
      continue;
    }

    if (block.type === 'download') {
      if (!['free', 'lead'].includes(block.access)) return 'Downloads can be free or require an email signup. Paid downloads are not available yet.';
      if (!/^[a-f0-9-]{36}\/[a-zA-Z0-9._-]{1,180}$/i.test(block.filePath || '')) return `${block.title || block.label} needs an uploaded file.`;
      if (!block.fileName?.trim() || block.fileName.length > 180) return 'Add a valid filename for this download.';
      continue;
    }

    if (block.type === 'webinar') {
      if (block.access === 'paid') return 'Paid webinars will be available when checkout is connected. Keep this registration free for now.';
      if (!normalizeWebUrl(block.meetingUrl)) return `${block.title || block.label} needs a valid meeting link.`;
      if (!Number.isInteger(Number(block.capacity)) || Number(block.capacity) < 1 || Number(block.capacity) > 500) return 'Set a webinar capacity between 1 and 500.';
      const startTime = Date.parse(block.startsAt);
      if (!Number.isFinite(startTime) || startTime <= Date.now()) return 'Choose a webinar start time in the future.';
      try {
        new Intl.DateTimeFormat('en', { timeZone: block.timezone }).format();
      } catch {
        return 'Choose a valid timezone for this webinar.';
      }
      continue;
    }

    if (block.type === 'image' && !normalizeWebUrl(block.imageUrl)) return `${block.title || block.label} needs a valid image address.`;
    if (block.imageUrl && !normalizeWebUrl(block.imageUrl)) return `${block.title || block.label} needs a valid image address.`;

    if (block.access === 'paid') {
      if (!normalizeWebUrl(block.url)) return `${block.title || block.label} needs an external checkout or access link.`;
      if (!/^\d+(?:\.\d{1,2})?$/.test(String(block.price || '').trim()) || Number(block.price) <= 0) {
        return 'Enter a paid offer price in INR with up to two decimal places.';
      }
    } else if (block.type !== 'image' && !normalizeWebUrl(block.url)) {
      return `${block.title || block.label} needs a valid web address.`;
    }
    if (block.type === 'image' && block.url && !normalizeWebUrl(block.url)) return `${block.title || block.label} needs a valid web address.`;

    if (block.type === 'video' && block.access !== 'paid' && !getVideoEmbedUrl(block.url)) return 'Video blocks need a YouTube or Vimeo link.';
    if (block.type === 'product' && block.price && (typeof block.price !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(block.price.trim()))) return 'Enter a product price with up to two decimal places.';
    if (block.type === 'affiliate' && !block.disclosure?.trim()) return 'Add an affiliate disclosure or remove that block.';
  }

  for (const social of socialLinks) {
    if (!social.platform || !normalizeWebUrl(social.url)) return 'Complete or remove each social link before saving.';
  }

  return '';
}

export function sanitizePublishedBlocks(blocks) {
  return blocks.map((block) => {
    if (block.type !== 'webinar') return block;
    const { meetingUrl, ...publicBlock } = block;
    return publicBlock;
  });
}

export function designVariables(design) {
  const safe = normalizeDesign(design);
  const accentRgb = safe.accent.match(/[0-9a-f]{2}/gi).map((part) => parseInt(part, 16) / 255);
  const luminance = accentRgb
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const fonts = {
    sans: "'DM Sans', Arial, sans-serif",
    editorial: "'Playfair Display', Georgia, serif",
    system: "system-ui, sans-serif",
  };

  return {
    '--store-bg': safe.background,
    '--store-text': safe.text,
    '--store-surface': safe.surface,
    '--store-accent': safe.accent,
    '--store-action-text': luminance > 0.179 ? '#202019' : '#f7f5f0',
    '--store-font': fonts[safe.font],
    '--store-hero-image': safe.heroImage ? `url("${safe.heroImage}")` : 'none',
    '--store-hero-overlay': safe.heroOverlay / 100,
    '--store-hero-shade': safe.heroTextColor === 'light' ? '0 0 0' : '255 255 255',
    '--store-hero-copy': safe.heroTextColor === 'light' ? '#fff' : safe.text,
    '--store-hero-position': safe.heroPosition,
  };
}
