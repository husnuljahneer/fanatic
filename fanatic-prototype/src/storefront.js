import { validateAvailability } from './appointments.js';
import { validateCommerceFields } from './commerce.js';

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
  // Design studio v2 (2026-12). Every default keeps the look a page had before these keys existed.
  backgroundType: 'solid',
  gradientTo: '',
  gradientAngle: 180,
  backgroundImage: '',
  backgroundBlur: 0,
  backgroundDim: 0,
  texture: 'grain',
  buttonVariant: 'auto',
  buttonShape: 'auto',
  buttonColor: '',
  buttonTextColor: '',
  titleColor: '',
  fontHeading: '',
  fontBody: '',
  fontScale: 'm',
};

export const BACKGROUND_TYPES = ['solid', 'gradient', 'image', 'texture'];
export const TEXTURES = ['grain', 'grid', 'dots'];
export const BUTTON_VARIANTS = ['auto', 'filled', 'outline', 'soft-shadow', 'hard-shadow', 'glass'];
export const BUTTON_SHAPES = ['auto', 'sharp', 'soft', 'pill'];
export const FONT_SCALES = ['s', 'm', 'l'];

export const DESIGN_PRESETS = [
  { name: 'Paper', background: '#f4efe6', text: '#1d1a15', surface: '#fffaf2', accent: '#b3462a' },
  { name: 'Ink', background: '#0e0e10', text: '#f4f3f0', surface: '#1a1a1d', accent: '#b69bff' },
  { name: 'Forest', background: '#dfe6d8', text: '#1f2d22', surface: '#f5f8f1', accent: '#3f6b46' },
  { name: 'Coast', background: '#e3ecf2', text: '#18293a', surface: '#f8fbfd', accent: '#2f6f9a' },
  { name: 'Rose', background: '#f9e6ee', text: '#3d2633', surface: '#fff7fa', accent: '#c9577f' },
  { name: 'Citrus', background: '#fff5d6', text: '#2a2414', surface: '#fffdf3', accent: '#e86a17' },
  { name: 'Mint', background: '#e5f6ef', text: '#14352b', surface: '#f7fdfa', accent: '#0f9b6c' },
  { name: 'Night', background: '#0b1633', text: '#eef3ff', surface: '#1a2a57', accent: '#7cc4ff' },
  { name: 'Lime', background: '#0a0a0a', text: '#f2f2f2', surface: '#151515', accent: '#d4ff3a' },
  { name: 'Clay', background: '#ebe5dc', text: '#2b241d', surface: '#f7f3ed', accent: '#8c6a4b' },
];

// Each template is a starting set of design values plus a `tpl-<id>` class for its signature look.
// Ids are stored in creators' designs: rename or remove one only with a migration.
// The first templates, kept so saved pages keep rendering. Hidden from the picker.
const LEGACY_TEMPLATES = [
  {
    id: 'after-hours',
    name: 'After hours',
    description: 'Aurora glow and frosted glass for DJs and late-night creators.',
    background: '#08060f',
    text: '#f3f0ff',
    surface: '#1d1633',
    accent: '#b69bff',
    font: 'sans',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'pill',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 45,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'afterglow',
    name: 'Afterglow',
    description: 'A warm sunset gradient that glows behind everything you share.',
    background: '#ff6f5b',
    text: '#ffffff',
    surface: '#ffffff',
    accent: '#ffffff',
    font: 'playful',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'pill',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 30,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'paper-editorial',
    name: 'Sunday editorial',
    description: 'Warm paper, a big serif masthead, and numbered stories.',
    background: '#f4efe6',
    text: '#1d1a15',
    surface: '#fffaf2',
    accent: '#b3462a',
    font: 'editorial',
    layout: 'stack',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 10,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'text',
    sectionStyle: 'editorial',
  },
  {
    id: 'studio-orange',
    name: 'Studio orange',
    description: 'Bold color, chunky outlines, and hard shadows that pop.',
    background: '#ff6a2b',
    text: '#141414',
    surface: '#fff6ec',
    accent: '#141414',
    font: 'playful',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'center',
    heroTextColor: 'dark',
    heroOverlay: 0,
    heroHeight: 'compact',
    avatarShape: 'rounded',
    socialStyle: 'pill',
    sectionStyle: 'cards',
  },
  {
    id: 'portrait-stage',
    name: 'Portrait stage',
    description: 'A cinematic full-bleed portrait for coaches and performers.',
    background: '#0b0b0c',
    text: '#f6f3ee',
    surface: '#19191b',
    accent: '#ffcf5c',
    font: 'grotesk',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 30,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'soft-focus',
    name: 'Soft focus',
    description: 'Blush gradients, glassy cards, and gentle serif type.',
    background: '#f9e6ee',
    text: '#3d2633',
    surface: '#fff7fa',
    accent: '#c9577f',
    font: 'classic',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'pill',
    heroAlignment: 'center',
    heroTextColor: 'dark',
    heroOverlay: 10,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'cards',
  },
  {
    id: 'blue-hour',
    name: 'Blue hour',
    description: 'Twilight gradients and glass for musicians and night owls.',
    background: '#0b1633',
    text: '#eef3ff',
    surface: '#1a2a57',
    accent: '#7cc4ff',
    font: 'sans',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 35,
    heroHeight: 'tall',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'voltage',
    name: 'Voltage',
    description: 'Acid lime on black, mono labels, and a tech-forward grid.',
    background: '#0a0a0a',
    text: '#f2f2f2',
    surface: '#151515',
    accent: '#d4ff3a',
    font: 'mono',
    layout: 'grid',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 50,
    heroHeight: 'regular',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'cards',
  },
  {
    id: 'atelier-objects',
    name: 'Atelier',
    description: 'Gallery-warm stone, arched imagery, and objects in a grid.',
    background: '#ebe5dc',
    text: '#2b241d',
    surface: '#f7f3ed',
    accent: '#8c6a4b',
    font: 'classic',
    layout: 'grid',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'center',
    heroTextColor: 'dark',
    heroOverlay: 0,
    heroHeight: 'regular',
    avatarShape: 'rounded',
    socialStyle: 'pill',
    sectionStyle: 'gallery',
  },
  {
    id: 'listening-room',
    name: 'Listening room',
    description: 'Velvet tones and a spinning record for musicians and podcasters.',
    background: '#1a1020',
    text: '#f5ebe6',
    surface: '#2a1b30',
    accent: '#ff8a5b',
    font: 'sans',
    layout: 'stack',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'center',
    heroTextColor: 'light',
    heroOverlay: 45,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'icons',
    sectionStyle: 'cards',
  },
  {
    id: 'gallery-noir',
    name: 'Gallery noir',
    description: 'Pitch black, crisp type, and an image-first portfolio grid.',
    background: '#000000',
    text: '#ffffff',
    surface: '#121212',
    accent: '#ffffff',
    font: 'grotesk',
    layout: 'grid',
    buttonStyle: 'card',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'light',
    heroOverlay: 35,
    heroHeight: 'tall',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'gallery',
  },
  {
    id: 'petal-press',
    name: 'Petal press',
    description: 'Cream paper, organic shapes, and a florist’s palette.',
    background: '#fff3ea',
    text: '#5b1f30',
    surface: '#ffffff',
    accent: '#e0567a',
    font: 'classic',
    layout: 'grid',
    buttonStyle: 'card',
    corners: 'pill',
    heroAlignment: 'center',
    heroTextColor: 'dark',
    heroOverlay: 0,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'pill',
    sectionStyle: 'gallery',
  },
  {
    id: 'field-journal',
    name: 'Field journal',
    description: 'Sage paper and print-style photos for travel and nature stories.',
    background: '#e4e7d8',
    text: '#25301f',
    surface: '#f6f7ef',
    accent: '#56703d',
    font: 'classic',
    layout: 'masonry',
    buttonStyle: 'card',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 10,
    heroHeight: 'regular',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'gallery',
  },
  {
    id: 'field-notes',
    name: 'Field notes',
    description: 'A dotted notebook with monospaced labels and red-pen accents.',
    background: '#faf8f1',
    text: '#1f2c46',
    surface: '#ffffff',
    accent: '#d6452b',
    font: 'mono',
    layout: 'compact',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 10,
    heroHeight: 'regular',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'editorial',
  },
  {
    id: 'clean-mono',
    name: 'Clean mono',
    description: 'Swiss minimal: white space, sharp type, nothing extra.',
    background: '#ffffff',
    text: '#0b0b0b',
    surface: '#f3f3f2',
    accent: '#0b0b0b',
    font: 'sans',
    layout: 'compact',
    buttonStyle: 'card',
    corners: 'soft',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 10,
    heroHeight: 'regular',
    avatarShape: 'circle',
    socialStyle: 'text',
    sectionStyle: 'editorial',
  },
  {
    id: 'open-folio',
    name: 'Open folio',
    description: 'A crisp monochrome portfolio with generous breathing room.',
    background: '#f2f2ef',
    text: '#161614',
    surface: '#ffffff',
    accent: '#161614',
    font: 'grotesk',
    layout: 'grid',
    buttonStyle: 'outline',
    corners: 'sharp',
    heroAlignment: 'left',
    heroTextColor: 'dark',
    heroOverlay: 18,
    heroHeight: 'regular',
    avatarShape: 'square',
    socialStyle: 'text',
    sectionStyle: 'editorial',
  },
];

// Conversion-first templates: featured offer, prices with savings, social proof, and a
// sticky buy bar on phones. Each has a signature look in storefront.css (tpl-<id>).
const SELL_TEMPLATES = [
  {
    id: 'launch', name: 'Launch', description: 'Clean, high-trust commerce. A big featured offer and crisp product cards.',
    background: '#f3f3f6', text: '#0f0f14', surface: '#ffffff', accent: '#4f46e5',
    font: 'sans', layout: 'stack', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 40, heroHeight: 'regular', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'icons', sectionStyle: 'cards',
  },
  {
    id: 'mentor', name: 'Mentor', description: 'For coaches and mentors. Ratings up top, sessions with duration and price.',
    background: '#ffffff', text: '#0f172a', surface: '#ffffff', accent: '#0f766e',
    font: 'sans', layout: 'stack', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'left', heroTextColor: 'light', heroOverlay: 30, heroHeight: 'compact', heroPosition: 'center',
    avatarShape: 'rounded', socialStyle: 'pill', sectionStyle: 'cards',
  },
  {
    id: 'arena', name: 'Arena', description: 'Bold and dark for fitness and sports. Full-bleed photo, loud prices.',
    background: '#0a0a0b', text: '#f5f5f4', surface: '#17171a', accent: '#ff4d1f',
    font: 'grotesk', layout: 'stack', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'left', heroTextColor: 'light', heroOverlay: 55, heroHeight: 'tall', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'icons', sectionStyle: 'cards',
  },
  {
    id: 'masterclass', name: 'Masterclass', description: 'Editorial and premium for courses and cohorts. Serif headlines, curriculum cards.',
    background: '#f5efe4', text: '#1c1917', surface: '#fffbf3', accent: '#1e4d3a',
    font: 'editorial', layout: 'stack', buttonStyle: 'card', corners: 'sharp',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 35, heroHeight: 'regular', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'text', sectionStyle: 'editorial',
  },
  {
    id: 'shelf', name: 'Shelf', description: 'A product shop for presets, templates, and ebooks. Image-first grid with price tags.',
    background: '#f6f5f1', text: '#141414', surface: '#ffffff', accent: '#ff5a36',
    font: 'playful', layout: 'grid', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 30, heroHeight: 'compact', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'icons', sectionStyle: 'cards',
  },
  {
    id: 'bloom', name: 'Bloom', description: 'Soft and calm for yoga, wellness, and therapy. Live classes front and center.',
    background: '#f4eefa', text: '#2e2340', surface: '#ffffff', accent: '#7c4dcc',
    font: 'classic', layout: 'stack', buttonStyle: 'card', corners: 'pill',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 25, heroHeight: 'regular', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'pill', sectionStyle: 'cards',
  },
  {
    id: 'spotlight', name: 'Spotlight', description: 'Loud gradient for influencers. Big stats, sticker badges, presets and collabs.',
    background: '#d92d63', text: '#ffffff', surface: '#ffffff', accent: '#111111',
    font: 'playful', layout: 'stack', buttonStyle: 'card', corners: 'pill',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 30, heroHeight: 'regular', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'icons', sectionStyle: 'cards',
  },
  {
    id: 'terminal', name: 'Build', description: 'Dark, technical, and precise for developers and tech educators.',
    background: '#0d1117', text: '#e6edf3', surface: '#161b22', accent: '#3fb950',
    font: 'mono', layout: 'stack', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'left', heroTextColor: 'light', heroOverlay: 40, heroHeight: 'compact', heroPosition: 'center',
    avatarShape: 'rounded', socialStyle: 'text', sectionStyle: 'cards',
  },
  {
    id: 'kitchen', name: 'Kitchen table', description: 'Warm and appetizing for food creators. Cookbooks and live classes in a recipe grid.',
    background: '#fbf3e6', text: '#2a1d14', surface: '#fffaf2', accent: '#c2410c',
    font: 'classic', layout: 'grid', buttonStyle: 'card', corners: 'soft',
    heroAlignment: 'center', heroTextColor: 'light', heroOverlay: 30, heroHeight: 'regular', heroPosition: 'center',
    avatarShape: 'circle', socialStyle: 'pill', sectionStyle: 'cards',
  },
];

// Niche tags for the template gallery filter. Display only: never copied into a design.
export const TEMPLATE_NICHES = [
  { id: 'coach', label: 'Coach' },
  { id: 'fitness', label: 'Fitness' },
  { id: 'food', label: 'Food' },
  { id: 'tech', label: 'Tech' },
  { id: 'beauty', label: 'Beauty' },
  { id: 'music', label: 'Music' },
  { id: 'education', label: 'Education' },
  { id: 'wellness', label: 'Wellness' },
  { id: 'shop', label: 'Shop' },
  { id: 'art', label: 'Art & photo' },
];
const NICHES_BY_TEMPLATE = {
  launch: ['coach', 'education', 'tech', 'shop'],
  mentor: ['coach', 'education'],
  arena: ['fitness', 'coach'],
  masterclass: ['education', 'coach'],
  shelf: ['shop', 'art', 'tech', 'beauty'],
  bloom: ['wellness', 'fitness', 'beauty'],
  spotlight: ['beauty', 'music', 'shop'],
  terminal: ['tech', 'education'],
  kitchen: ['food', 'education'],
  'after-hours': ['music'],
  afterglow: ['beauty', 'music'],
  'paper-editorial': ['education', 'art'],
  'studio-orange': ['art', 'shop'],
  'portrait-stage': ['coach', 'music', 'fitness'],
  'soft-focus': ['beauty', 'wellness'],
  'blue-hour': ['music'],
  voltage: ['tech', 'music'],
  'atelier-objects': ['art', 'shop'],
  'listening-room': ['music'],
  'gallery-noir': ['art'],
  'petal-press': ['beauty', 'art', 'shop'],
  'field-journal': ['art'],
  'field-notes': ['education', 'tech'],
  'clean-mono': ['coach', 'tech'],
  'open-folio': ['art'],
};

export const DESIGN_TEMPLATES = [...SELL_TEMPLATES, ...LEGACY_TEMPLATES.map((template) => ({ ...template, legacy: true }))]
  .map((template) => ({ ...template, niches: NICHES_BY_TEMPLATE[template.id] || [] }));

// Picking a template copies its look into the design; the creator's photo and cover stay.
const TEMPLATE_KEYS = ['background', 'text', 'surface', 'accent', 'font', 'layout', 'buttonStyle', 'corners', 'heroAlignment', 'heroTextColor', 'heroOverlay', 'heroHeight', 'heroPosition', 'avatarShape', 'socialStyle', 'sectionStyle'];
// A template also resets the style overrides a creator layered on top, so it looks like its preview.
// Images, gradient stops and the text size stay, ready if the creator switches them back on.
const TEMPLATE_STYLE_RESET = { backgroundType: 'solid', buttonVariant: 'auto', buttonShape: 'auto', buttonColor: '', buttonTextColor: '', titleColor: '', fontHeading: '', fontBody: '' };
export function templateDesign(template) {
  return Object.fromEntries([['template', template.id], ...Object.entries(TEMPLATE_STYLE_RESET), ...TEMPLATE_KEYS.filter((key) => key in template).map((key) => [key, template[key]])]);
}

export const DESIGN_FONTS = [
  { value: 'editorial', label: 'Editorial', sample: 'Aa' },
  { value: 'sans', label: 'Modern', sample: 'Aa' },
  { value: 'grotesk', label: 'Grotesk', sample: 'Aa' },
  { value: 'classic', label: 'Classic', sample: 'Aa' },
  { value: 'playful', label: 'Playful', sample: 'Aa' },
  { value: 'mono', label: 'Mono', sample: 'Aa' },
  { value: 'system', label: 'System', sample: 'Aa' },
];

// Curated Google Fonts for separate heading and body fonts. `global` families already load from
// index.html (they back the DESIGN_FONTS presets); the rest load on demand, one stylesheet per family,
// when a page uses them or the font picker opens. `weight` is the heading weight that looks right
// (single-weight families must not be faked bold). `body: false` keeps display faces out of body text.
export const STORE_FONTS = [
  { id: 'geist', label: 'Geist', category: 'Sans', stack: "'Geist', 'Inter', system-ui, sans-serif", weight: 640, global: true },
  { id: 'inter', label: 'Inter', category: 'Sans', stack: "'Inter', system-ui, sans-serif", weight: 650, query: 'Inter:wght@400..800' },
  { id: 'dm-sans', label: 'DM Sans', category: 'Sans', stack: "'DM Sans', system-ui, sans-serif", weight: 650, query: 'DM+Sans:opsz,wght@9..40,400..800' },
  { id: 'manrope', label: 'Manrope', category: 'Sans', stack: "'Manrope', system-ui, sans-serif", weight: 700, query: 'Manrope:wght@400..800' },
  { id: 'outfit', label: 'Outfit', category: 'Sans', stack: "'Outfit', system-ui, sans-serif", weight: 600, query: 'Outfit:wght@400..800' },
  { id: 'poppins', label: 'Poppins', category: 'Sans', stack: "'Poppins', system-ui, sans-serif", weight: 600, query: 'Poppins:wght@400;500;600;700;800' },
  { id: 'sora', label: 'Sora', category: 'Sans', stack: "'Sora', system-ui, sans-serif", weight: 600, query: 'Sora:wght@400..800' },
  { id: 'space-grotesk', label: 'Space Grotesk', category: 'Sans', stack: "'Space Grotesk', system-ui, sans-serif", weight: 650, global: true },
  { id: 'bricolage', label: 'Bricolage', category: 'Sans', stack: "'Bricolage Grotesque', system-ui, sans-serif", weight: 760, global: true },
  { id: 'system', label: 'System', category: 'Sans', stack: "system-ui, -apple-system, 'Segoe UI', sans-serif", weight: 700, global: true },
  { id: 'syne', label: 'Syne', category: 'Display', stack: "'Syne', system-ui, sans-serif", weight: 700, query: 'Syne:wght@400..800' },
  { id: 'unbounded', label: 'Unbounded', category: 'Display', stack: "'Unbounded', system-ui, sans-serif", weight: 600, query: 'Unbounded:wght@400..800', body: false },
  { id: 'bebas', label: 'Bebas Neue', category: 'Display', stack: "'Bebas Neue', Impact, sans-serif", weight: 400, query: 'Bebas+Neue', body: false },
  { id: 'fraunces', label: 'Fraunces', category: 'Serif', stack: "'Fraunces', Georgia, serif", weight: 520, global: true },
  { id: 'instrument-serif', label: 'Instrument Serif', category: 'Serif', stack: "'Instrument Serif', Georgia, serif", weight: 400, global: true, body: false },
  { id: 'playfair', label: 'Playfair Display', category: 'Serif', stack: "'Playfair Display', Georgia, serif", weight: 600, query: 'Playfair+Display:ital,wght@0,400..800;1,400..800' },
  { id: 'dm-serif', label: 'DM Serif Display', category: 'Serif', stack: "'DM Serif Display', Georgia, serif", weight: 400, query: 'DM+Serif+Display:ital@0;1', body: false },
  { id: 'lora', label: 'Lora', category: 'Serif', stack: "'Lora', Georgia, serif", weight: 600, query: 'Lora:ital,wght@0,400..700;1,400..700' },
  { id: 'cormorant', label: 'Cormorant', category: 'Serif', stack: "'Cormorant Garamond', Georgia, serif", weight: 600, query: 'Cormorant+Garamond:ital,wght@0,400..700;1,400..700' },
  { id: 'eb-garamond', label: 'EB Garamond', category: 'Serif', stack: "'EB Garamond', Georgia, serif", weight: 500, query: 'EB+Garamond:ital,wght@0,400..800;1,400..800' },
  { id: 'caveat', label: 'Caveat', category: 'Handwritten', stack: "'Caveat', cursive", weight: 700, query: 'Caveat:wght@400..700', body: false },
  { id: 'pacifico', label: 'Pacifico', category: 'Handwritten', stack: "'Pacifico', cursive", weight: 400, query: 'Pacifico', body: false },
  { id: 'geist-mono', label: 'Geist Mono', category: 'Mono', stack: "'Geist Mono', ui-monospace, monospace", weight: 560, global: true },
  { id: 'jetbrains-mono', label: 'JetBrains Mono', category: 'Mono', stack: "'JetBrains Mono', ui-monospace, monospace", weight: 600, query: 'JetBrains+Mono:wght@400..700' },
  { id: 'space-mono', label: 'Space Mono', category: 'Mono', stack: "'Space Mono', ui-monospace, monospace", weight: 700, query: 'Space+Mono:wght@400;700' },
];
const STORE_FONT_IDS = STORE_FONTS.map((font) => font.id);
const BODY_FONT_IDS = STORE_FONTS.filter((font) => font.body !== false).map((font) => font.id);
export const storeFont = (id) => STORE_FONTS.find((font) => font.id === id) || null;

// Google Fonts stylesheet for one on-demand family, or '' for families index.html already loads.
export function fontStylesheetHref(id) {
  const font = storeFont(id);
  return font?.query ? `https://fonts.googleapis.com/css2?family=${font.query}&display=swap` : '';
}

// On-demand families a design needs (heading and body overrides only; presets load globally).
export function designFontIds(design) {
  const safe = normalizeDesign(design);
  return [...new Set([safe.fontHeading, safe.fontBody])].filter((id) => fontStylesheetHref(id));
}

export const BLOCK_CATALOG = [
  { type: 'booking', label: 'Calendar invite', detail: 'Let visitors book a call with you.', title: 'Book a call', copy: 'Choose a time that works for you.' },
  { type: 'download', label: 'Digital download', detail: 'Share a free file or collect emails before delivery.', title: 'Get the free guide', copy: 'Download a resource I made for you.' },
  { type: 'webinar', label: 'Webinar', detail: 'Schedule a free session and collect registrations.', title: 'Join the webinar', copy: 'Register to save your place.' },
  { type: 'membership', label: 'Membership', detail: 'A monthly paid community. Members pay by UPI Autopay or card.', title: 'Join my inner circle', copy: 'Members get the private community and monthly perks.' },
  { type: 'question', label: 'Priority DM', detail: 'Paid questions you answer by a promised time.', title: 'Ask me anything', copy: 'Send me your question and get a personal reply.' },
  { type: 'image', label: 'Image / gallery', detail: 'Show a photo or add a gallery tile.', title: 'A recent project', copy: 'A little more about this image.' },
  { type: 'podcast', label: 'Podcast', detail: 'Link to an episode or your show.', title: 'Listen to the podcast', copy: 'Find the show on your favorite platform.' },
  { type: 'video', label: 'Video', detail: 'Embed a YouTube or Vimeo video.', title: 'Watch the video', copy: 'A video from my channel.' },
  { type: 'affiliate', label: 'Affiliate link', detail: 'Recommend a product and disclose the link.', title: 'A tool I recommend', copy: 'A product I use and recommend.' },
  { type: 'course', label: 'Course', detail: 'Share a class, workshop, or learning series.', title: 'Learn with me', copy: 'Explore the course.' },
  { type: 'link', label: 'Website link', detail: 'Add any other useful destination.', title: 'Visit my website', copy: 'More from my work.' },
  { type: 'testimonial', label: 'Testimonial', detail: 'Show what a client or student said about you.', title: 'Client name', copy: 'What they loved about working with you.' },
  { type: 'heading', label: 'Heading', detail: 'A section title to group what follows.', title: 'Section title', copy: '' },
  { type: 'text', label: 'Text', detail: 'A short note. Line breaks are kept.', title: '', copy: 'A short note for your visitors.' },
  { type: 'divider', label: 'Divider', detail: 'A line or space between parts of your page.', title: '', copy: '' },
];

// Layout blocks: rendered on the page background, never clickable, no analytics, no offer fields.
export const STRUCTURE_TYPES = ['heading', 'text', 'divider'];
export const isStructureBlock = (block) => STRUCTURE_TYPES.includes(block?.type);
export const DIVIDER_VARIANTS = ['line', 'dots', 'space'];
export const TEXT_BLOCK_MAX = 600;

// Per-link extras: any block a visitor can click (not structure, not testimonials, not the profile).
export const SPOTLIGHTS = ['none', 'pulse', 'shine', 'wiggle'];
export const supportsLinkExtras = (block) => Boolean(block?.type) && block.type !== 'hero' && block.type !== 'testimonial' && !isStructureBlock(block);

// visibleFrom / visibleUntil are ISO datetimes. 'always' when neither is set.
export function scheduleState(block, now = Date.now()) {
  const from = Date.parse(block?.visibleFrom || '');
  const until = Date.parse(block?.visibleUntil || '');
  if (!Number.isFinite(from) && !Number.isFinite(until)) return 'always';
  if (Number.isFinite(from) && now < from) return 'scheduled';
  if (Number.isFinite(until) && now >= until) return 'expired';
  return 'live';
}
export const isVisibleNow = (block, now = Date.now()) => ['always', 'live'].includes(scheduleState(block, now));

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
  'WhatsApp',
  'Telegram',
  'Threads',
  'Website',
];

// Known hosts per platform: catches typos like "instgram.com" before they go live.
export const SOCIAL_HOSTS = {
  Instagram: ['instagram.com', 'instagr.am'],
  TikTok: ['tiktok.com'],
  YouTube: ['youtube.com', 'youtu.be'],
  Spotify: ['spotify.com', 'spotify.link'],
  'Apple Podcasts': ['podcasts.apple.com', 'apple.co'],
  Facebook: ['facebook.com', 'fb.com', 'fb.me'],
  X: ['x.com', 'twitter.com'],
  LinkedIn: ['linkedin.com', 'lnkd.in'],
  Twitch: ['twitch.tv'],
  Substack: ['substack.com'],
  WhatsApp: ['wa.me', 'whatsapp.com'],
  Telegram: ['t.me', 'telegram.me', 'telegram.org'],
  Threads: ['threads.net', 'threads.com'],
};

export function socialUrlMatchesPlatform(platform, value) {
  const url = normalizeWebUrl(value);
  if (!url) return false;
  const hosts = SOCIAL_HOSTS[platform];
  if (!hosts) return true;
  const hostname = new URL(url).hostname.toLowerCase();
  // Substack publications live on their own subdomains; other platforms may use www./m. prefixes.
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

// Offers Fanatic can sell natively through Razorpay. Other "paid" blocks link to an external checkout.
export const NATIVE_PAID_TYPES = ['booking', 'download', 'webinar', 'question'];

export const PRICE_PATTERN = /^\d{1,7}(?:\.\d{1,2})?$/;

// Blocks that are offers: they get a price row, badges, and can be featured.
export const SELLABLE_TYPES = ['booking', 'download', 'webinar', 'question', 'course', 'product', 'membership'];
export const OFFER_BADGES = ['Bestseller', 'Most popular', 'New', 'Limited seats', 'Early bird', 'Last few spots'];
export const BADGE_MAX = 24;

const priceNumber = (value) => {
  const text = String(value ?? '').trim();
  return PRICE_PATTERN.test(text) && Number(text) > 0 ? Number(text) : 0;
};

// What a card shows for price: the price, an optional higher original price, and the saving.
// Display only: checkout always charges block.price on the server.
export function offerPricing(block) {
  const priced = block?.access === 'paid' || block?.type === 'product' || block?.type === 'membership';
  const price = priced ? priceNumber(block.price) : 0;
  const compare = price ? priceNumber(block.compareAtPrice) : 0;
  const hasCompare = compare > price;
  return {
    free: !priced && ['booking', 'download', 'webinar', 'course'].includes(block?.type),
    price: price ? formatINR(String(block.price).trim()) : '',
    compareAt: hasCompare ? formatINR(String(block.compareAtPrice).trim()) : '',
    saving: hasCompare ? Math.round((1 - price / compare) * 100) : 0,
    // Memberships bill monthly: the card shows "₹199/month". Other offers have no `per` key.
    ...(price && block?.type === 'membership' ? { per: 'month' } : {}),
  };
}

// Memberships (Razorpay Subscriptions). `price` is monthly, `yearlyPrice` optional; perks are `points`,
// one per line. `communityUrl` is private: the server strips it on publish and shows it only to members.
export const MEMBERSHIP_PERKS_MAX = 8;
export const MEMBER_CAP_MAX = 100000;

export function membershipPerks(value) {
  return String(value || '').split('\n')
    .map((line) => line.replace(/^\s*[-•*✓]\s*/, '').trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, MEMBERSHIP_PERKS_MAX);
}

export function validateMembershipBlock(block, { payoutsActive = false } = {}) {
  const name = block.title?.trim() || 'Your membership';
  if (!payoutsActive) return `${name} is paid. Connect payouts in Income before publishing a membership.`;
  const monthly = priceToPaise(block.price);
  if (monthly === null || monthly < 100) return `Enter a monthly price of at least ₹1 for ${name}, with up to two decimal places.`;
  const yearlyText = String(block.yearlyPrice ?? '').trim();
  if (yearlyText) {
    const yearly = priceToPaise(yearlyText);
    if (yearly === null || yearly < 100) return `Enter a valid yearly price for ${name}, or leave it empty.`;
  }
  const lines = String(block.points || '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > MEMBERSHIP_PERKS_MAX) return `${name} can list up to ${MEMBERSHIP_PERKS_MAX} perks.`;
  if (lines.some((line) => line.length > 80)) return `Keep each perk for ${name} to 80 characters.`;
  const community = String(block.communityUrl ?? '').trim();
  if (community && (!/^https:\/\//i.test(community) || !normalizeWebUrl(community) || community.length > 500)) {
    return `The community link for ${name} must be a full https:// link (Telegram, WhatsApp, Discord, or any site).`;
  }
  const cap = String(block.memberCap ?? '').trim();
  if (cap && cap !== '0' && (!/^\d{1,6}$/.test(cap) || Number(cap) < 1 || Number(cap) > MEMBER_CAP_MAX)) {
    return `Set a member limit for ${name} between 1 and ${MEMBER_CAP_MAX.toLocaleString('en-IN')}, or leave it empty.`;
  }
  const compare = String(block.compareAtPrice ?? '').trim();
  if (compare && (!PRICE_PATTERN.test(compare) || !(Number(compare) > Number(block.price)))) {
    return `The original price for ${name} must be higher than its price. Clear it if there’s no discount.`;
  }
  return '';
}

// "What's included" lines: one per line, bullets stripped, at most five.
export function offerPoints(value) {
  return String(value || '').split('\n')
    .map((line) => line.replace(/^\s*[-•*✓]\s*/, '').trim().slice(0, 90))
    .filter(Boolean)
    .slice(0, 5);
}

export const cleanBadge = (value) => String(value || '').trim().slice(0, BADGE_MAX);

// Profile proof: up to three short stats such as 48k followers or 4.9★ rating.
export function profileHighlights(value) {
  return (Array.isArray(value) ? value : [])
    .map((item) => ({ value: String(item?.value || '').trim().slice(0, 14), label: String(item?.label || '').trim().slice(0, 28) }))
    .filter((item) => item.value && item.label)
    .slice(0, 3);
}

export function priceToPaise(value) {
  const text = String(value ?? '').trim();
  if (!PRICE_PATTERN.test(text)) return null;
  const [rupees, paise = ''] = text.split('.');
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
}

export function formatINR(value) {
  const paise = typeof value === 'number' ? value : priceToPaise(value);
  if (paise === null || !Number.isFinite(paise)) return '';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

const isOption = (value, options) => options.includes(value);

export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

// Final form of a handle or slug: lowercase, single hyphens, no leading or trailing hyphen.
export function slugify(value, maxLength = 30) {
  return String(value ?? '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
}

// While typing: same rules, but keep a trailing hyphen so "my-" can become "my-page".
export function sanitizeSlugInput(value, maxLength = 30) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, maxLength);
}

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
    font: isOption(design.font, DESIGN_FONTS.map((font) => font.value)) ? design.font : DEFAULT_DESIGN.font,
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
    backgroundType: isOption(design.backgroundType, BACKGROUND_TYPES) ? design.backgroundType : DEFAULT_DESIGN.backgroundType,
    gradientTo: isHex(design.gradientTo) ? design.gradientTo : '',
    gradientAngle: clampNumber(design.gradientAngle, 0, 360, DEFAULT_DESIGN.gradientAngle),
    backgroundImage: normalizeWebUrl(design.backgroundImage) || '',
    backgroundBlur: clampNumber(design.backgroundBlur, 0, 20, DEFAULT_DESIGN.backgroundBlur),
    backgroundDim: clampNumber(design.backgroundDim, 0, 80, DEFAULT_DESIGN.backgroundDim),
    texture: isOption(design.texture, TEXTURES) ? design.texture : DEFAULT_DESIGN.texture,
    buttonVariant: isOption(design.buttonVariant, BUTTON_VARIANTS) ? design.buttonVariant : DEFAULT_DESIGN.buttonVariant,
    buttonShape: isOption(design.buttonShape, BUTTON_SHAPES) ? design.buttonShape : DEFAULT_DESIGN.buttonShape,
    buttonColor: isHex(design.buttonColor) ? design.buttonColor : '',
    buttonTextColor: isHex(design.buttonTextColor) ? design.buttonTextColor : '',
    titleColor: isHex(design.titleColor) ? design.titleColor : '',
    fontHeading: isOption(design.fontHeading, STORE_FONT_IDS) ? design.fontHeading : '',
    fontBody: isOption(design.fontBody, BODY_FONT_IDS) ? design.fontBody : '',
    fontScale: isOption(design.fontScale, FONT_SCALES) ? design.fontScale : DEFAULT_DESIGN.fontScale,
  };
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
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

// Publish-time validation. Drafts are saved without it so unfinished blocks never block saving.
export function validateCreatorPage(blocks, socialLinks, { payoutsActive = false } = {}) {
  for (const block of blocks.filter((item) => item.active && item.type !== 'hero')) {
    const name = block.title || block.label || 'This offer';
    const nativePaid = NATIVE_PAID_TYPES.includes(block.type) && block.access === 'paid';
    if (block.type === 'testimonial') {
      if (!block.title?.trim()) return 'Add the person’s name to each testimonial.';
      if (!block.copy?.trim()) return `Add what ${block.title.trim()} said, or remove that testimonial.`;
      if (block.imageUrl && !normalizeWebUrl(block.imageUrl)) return `The photo for ${block.title.trim()}’s testimonial needs a valid image address.`;
      continue;
    }
    const structureError = validateStructureBlock(block);
    if (structureError !== null) {
      if (structureError) return structureError;
      continue;
    }
    const scheduleError = validateSchedule(block, name);
    if (scheduleError) return scheduleError;

    if (nativePaid) {
      if (!payoutsActive) return `${name} is paid. Connect payouts in Income before publishing paid offers.`;
      const paise = priceToPaise(block.price);
      if (paise === null || paise < 100) return `Enter a price of at least ₹1 for ${name}, with up to two decimal places.`;
    }

    const compareText = String(block.compareAtPrice ?? '').trim();
    if (compareText && (block.access === 'paid' || block.type === 'product')) {
      if (!PRICE_PATTERN.test(compareText) || !(Number(compareText) > Number(block.price))) {
        return `The original price for ${name} must be higher than its price. Clear it if there’s no discount.`;
      }
    }
    if (String(block.badge || '').trim().length > BADGE_MAX) return `Keep the badge on ${name} to ${BADGE_MAX} characters.`;
    const commerceError = validateCommerceFields(block, blocks);
    if (commerceError) return commerceError;
    if (block.type === 'question') continue;

    if (block.type === 'membership') {
      const membershipError = validateMembershipBlock(block, { payoutsActive });
      if (membershipError) return membershipError;
      continue;
    }

    if (block.type === 'booking') {
      const availabilityError = validateAvailability(block.availability);
      if (availabilityError) return availabilityError;
      if (block.meetingUrl && !normalizeWebUrl(block.meetingUrl)) return `${name} needs a full https:// meeting link, or leave it empty.`;
      continue;
    }

    if (block.type === 'download') {
      if (!['free', 'lead', 'paid'].includes(block.access)) return 'Downloads can be free, require an email signup, or be paid.';
      if (!/^[a-f0-9-]{36}\/[a-zA-Z0-9._-]{1,180}$/i.test(block.filePath || '')) return `${name} needs an uploaded file.`;
      if (!block.fileName?.trim() || block.fileName.length > 180) return 'Add a valid filename for this download.';
      continue;
    }

    if (block.type === 'webinar') {
      if (!normalizeWebUrl(block.meetingUrl)) return `${name} needs a valid meeting link.`;
      if (block.replayUrl && !normalizeWebUrl(block.replayUrl)) return `${name} needs a full https:// replay link, or leave it empty.`;
      if (!Number.isInteger(Number(block.capacity)) || Number(block.capacity) < 1 || Number(block.capacity) > 500) return 'Set a webinar capacity between 1 and 500.';
      // Past sessions stay publishable: the page shows them as ended, with the replay if there is one.
      if (!Number.isFinite(Date.parse(block.startsAt))) return `Choose a start time for ${name}.`;
      try {
        new Intl.DateTimeFormat('en', { timeZone: block.timezone }).format();
      } catch {
        return 'Choose a valid timezone for this webinar.';
      }
      continue;
    }

    if (block.type === 'image' && !normalizeWebUrl(block.imageUrl)) return `${name} needs a valid image address.`;
    if (block.imageUrl && !normalizeWebUrl(block.imageUrl)) return `${name} needs a valid image address.`;

    if (block.access === 'paid') {
      if (!normalizeWebUrl(block.url)) return `${name} needs an external checkout or access link.`;
      if (!PRICE_PATTERN.test(String(block.price || '').trim()) || Number(block.price) <= 0) {
        return 'Enter a paid offer price in INR with up to two decimal places.';
      }
    } else if (block.type !== 'image' && !normalizeWebUrl(block.url)) {
      return `${name} needs a valid web address.`;
    }
    if (block.type === 'image' && block.url && !normalizeWebUrl(block.url)) return `${name} needs a valid web address.`;

    if (block.type === 'video' && block.access !== 'paid' && !getVideoEmbedUrl(block.url)) return 'Video blocks need a YouTube or Vimeo link.';
    if (block.type === 'product' && block.price && (typeof block.price !== 'string' || !PRICE_PATTERN.test(block.price.trim()))) return 'Enter a product price with up to two decimal places.';
    if (block.type === 'affiliate' && !block.disclosure?.trim()) return 'Add an affiliate disclosure or remove that block.';
  }

  for (const social of socialLinks) {
    if (!social.platform || !normalizeWebUrl(social.url)) return 'Complete or remove each social link before publishing.';
    if (!socialUrlMatchesPlatform(social.platform, social.url)) return `Your ${social.platform} link doesn’t point to ${social.platform}. Check it for typos.`;
  }

  return '';
}

// null for blocks that aren't structure blocks; '' when a structure block is fine.
function validateStructureBlock(block) {
  if (!isStructureBlock(block)) return null;
  if (block.type === 'heading') {
    const title = String(block.title || '').trim();
    if (!title) return 'Add text to each heading, or remove the empty heading.';
    if (title.length > 80) return 'Keep headings to 80 characters.';
  }
  if (block.type === 'text') {
    const copy = String(block.copy || '').trim();
    if (!copy) return 'Add words to each text block, or remove the empty one.';
    if (copy.length > TEXT_BLOCK_MAX) return `Keep text blocks to ${TEXT_BLOCK_MAX} characters.`;
  }
  if (block.type === 'divider' && block.variant && !DIVIDER_VARIANTS.includes(block.variant)) return 'Choose a divider style.';
  return '';
}

function validateSchedule(block, name) {
  const fromText = String(block.visibleFrom || '').trim();
  const untilText = String(block.visibleUntil || '').trim();
  const from = Date.parse(fromText);
  const until = Date.parse(untilText);
  if (fromText && !Number.isFinite(from)) return `Choose a valid start time for ${name}, or clear it.`;
  if (untilText && !Number.isFinite(until)) return `Choose a valid end time for ${name}, or clear it.`;
  if (fromText && untilText && until <= from) return `${name} must stop showing after it starts showing.`;
  if (block.spotlight && !SPOTLIGHTS.includes(block.spotlight)) return `Choose an animation for ${name}.`;
  return '';
}

export function sanitizePublishedBlocks(blocks) {
  return blocks.map((block) => {
    if (block.type === 'membership') {
      const { communityUrl, ...publicMembership } = block;
      return publicMembership;
    }
    if (block.type !== 'webinar') return block;
    const { meetingUrl, ...publicBlock } = block;
    return publicBlock;
  });
}

// WCAG relative luminance of a #rrggbb color (0 = black, 1 = white).
export function colorLuminance(hex) {
  const parts = String(hex || '').match(/[0-9a-f]{2}/gi);
  if (!parts || parts.length < 3) return 1;
  return parts.slice(0, 3)
    .map((part) => parseInt(part, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

export const isDarkColor = (hex) => colorLuminance(hex) <= 0.179;

export function contrastRatio(a, b) {
  const [light, dark] = [colorLuminance(a), colorLuminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// Whichever of white or near-black reads better on a color (for text on buttons and fills).
export const readableTextColor = (background) => contrastRatio(background, '#ffffff') >= contrastRatio(background, '#141414') ? '#ffffff' : '#141414';

// The button colors visitors see: an explicit text color is kept only when it stays legible (3:1);
// the studio warns below 4.5:1. Returns null when the template's own button colors apply.
export function buttonColors(design) {
  const safe = normalizeDesign(design);
  if (!safe.buttonColor) return null;
  const text = safe.buttonTextColor && contrastRatio(safe.buttonColor, safe.buttonTextColor) >= 3 ? safe.buttonTextColor : readableTextColor(safe.buttonColor);
  return { background: safe.buttonColor, text, ratio: contrastRatio(safe.buttonColor, text) };
}

// Variables for the design studio v2 keys. Empty for designs that don't use them, so older pages
// get exactly the variables they had before.
function designExtraVariables(safe, headingFont) {
  const extra = {};
  if (safe.backgroundType === 'gradient') {
    extra['--store-bg-2'] = safe.gradientTo || `color-mix(in srgb, ${safe.background} 55%, ${safe.accent})`;
    extra['--store-bg-angle'] = `${safe.gradientAngle}deg`;
  }
  if (safe.backgroundType === 'image' && safe.backgroundImage) {
    extra['--store-bg-image'] = `url("${safe.backgroundImage}")`;
    extra['--store-bg-blur'] = `${safe.backgroundBlur}px`;
    extra['--store-bg-dim'] = safe.backgroundDim / 100;
  }
  // Titles sit on the page background: keep a chosen color only while it stays legible as large text.
  if (safe.titleColor && contrastRatio(safe.background, safe.titleColor) >= 3) extra['--store-title'] = safe.titleColor;
  const buttons = buttonColors(safe);
  if (buttons) {
    extra['--store-button'] = buttons.background;
    extra['--store-button-text'] = buttons.text;
  }
  if (headingFont) extra['--store-heading-weight'] = headingFont.weight;
  return extra;
}

// Keep the creator's color when it reads on the background; otherwise fall back to near-black or white.
const readableOn = (background, preferred) => contrastRatio(background, preferred) >= 3
  ? preferred
  : isDarkColor(background) ? '#ffffff' : '#141414';

export function designVariables(design) {
  const safe = normalizeDesign(design);
  const luminance = colorLuminance(safe.accent);
  const cardText = readableOn(safe.surface, safe.text);
  const cardAccent = contrastRatio(safe.surface, safe.accent) >= 1.6 ? safe.accent : cardText;
  // [display, body]. Families load from Google Fonts; @font-face files download only when used.
  const fonts = {
    sans: ["'Geist', 'Inter', system-ui, sans-serif", "'Geist', 'Inter', system-ui, sans-serif"],
    editorial: ["'Instrument Serif', Georgia, serif", "'Geist', 'Inter', system-ui, sans-serif"],
    system: ["system-ui, -apple-system, 'Segoe UI', sans-serif", "system-ui, -apple-system, 'Segoe UI', sans-serif"],
    grotesk: ["'Space Grotesk', system-ui, sans-serif", "'Space Grotesk', system-ui, sans-serif"],
    classic: ["'Fraunces', Georgia, serif", "'Fraunces', Georgia, serif"],
    playful: ["'Bricolage Grotesque', system-ui, sans-serif", "'Bricolage Grotesque', system-ui, sans-serif"],
    mono: ["'Geist Mono', ui-monospace, monospace", "'Geist Mono', ui-monospace, monospace"],
  };
  const [presetDisplay, presetBody] = fonts[safe.font];
  const headingFont = storeFont(safe.fontHeading);
  const bodyFont = storeFont(safe.fontBody);
  const display = headingFont ? headingFont.stack : presetDisplay;
  const body = bodyFont ? bodyFont.stack : presetBody;

  return {
    ...designExtraVariables(safe, headingFont),
    '--store-bg': safe.background,
    '--store-text': safe.text,
    '--store-surface': safe.surface,
    '--store-accent': safe.accent,
    '--store-action-text': luminance > 0.179 ? '#202019' : '#f7f5f0',
    // Cards sit on the surface color, so their text and buttons must read against it, not the page.
    '--store-card-text': cardText,
    '--store-card-accent': cardAccent,
    '--store-card-accent-text': isDarkColor(cardAccent) ? '#f7f5f0' : '#202019',
    '--store-font': display,
    '--store-display': display,
    '--store-body': body,
    // Instrument Serif ships one weight; asking for bold would make the browser fake it.
    '--store-display-weight': headingFont ? headingFont.weight : { editorial: 400, classic: 520, playful: 760, mono: 560, system: 700 }[safe.font] || 640,
    '--store-hero-image': safe.heroImage ? `url("${safe.heroImage}")` : 'none',
    '--store-hero-overlay': safe.heroOverlay / 100,
    '--store-hero-shade': safe.heroTextColor === 'light' ? '0 0 0' : '255 255 255',
    '--store-hero-copy': safe.heroTextColor === 'light' ? '#fff' : safe.text,
    '--store-hero-position': safe.heroPosition,
  };
}
