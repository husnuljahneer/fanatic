// Inline stroke icons (24px grid). No icon dependency: each path is a few primitives.
const PATHS = {
  home: <><path d="M3.5 10.5 12 3.5l8.5 7" /><path d="M5.5 9v10.5a1 1 0 0 0 1 1H10v-6h4v6h3.5a1 1 0 0 0 1-1V9" /></>,
  storefront: <><rect x="3" y="3" width="18" height="18" rx="3.5" /><path d="M3 9h18" /><path d="M9 21V9" /></>,
  calendar: <><rect x="3" y="4.5" width="18" height="16.5" rx="3" /><path d="M3 9.5h18M8 2.5v4M16 2.5v4" /></>,
  webinar: <><rect x="2.5" y="5.5" width="14" height="13" rx="3" /><path d="m16.5 10.2 5-3v9.6l-5-3" /></>,
  wallet: <><path d="M19 7.5V6a2 2 0 0 0-2-2H5.5A2.5 2.5 0 0 0 3 6.5v11A2.5 2.5 0 0 0 5.5 20h13a2.5 2.5 0 0 0 2.5-2.5v-7.5a2.5 2.5 0 0 0-2.5-2.5H5.5" /><circle cx="16.5" cy="13.75" r="1.3" fill="currentColor" stroke="none" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8" /><path d="M18 14.3a6.5 6.5 0 0 1 3.5 5.7" /></>,
  inbox: <><path d="M3 13.5 5.6 5h12.8L21 13.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M3 13.5h5l1.5 2.5h5l1.5-2.5h5" /></>,
  file: <><path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z" /><path d="M14 2.5V8h5.5" /><path d="M8.5 13h7M8.5 17h5" /></>,
  chart: <><path d="M3.5 3.5v17h17" /><path d="m7.5 14.5 3.5-4 3 3 5.5-6.5" /></>,
  settings: <><path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1" /><circle cx="15" cy="6.5" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="17.5" r="2" /></>,
  logout: <><path d="M9 20.5H5.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2H9" /><path d="m15.5 16.5 4.5-4.5-4.5-4.5" /><path d="M20 12H9" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  grip: <><circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none" /><circle cx="15" cy="6" r="1.3" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="9" cy="18" r="1.3" fill="currentColor" stroke="none" /><circle cx="15" cy="18" r="1.3" fill="currentColor" stroke="none" /></>,
  'chevron-up': <path d="m6 15 6-6 6 6" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  'chevron-left': <path d="m15 6-6 6 6 6" />,
  copy: <><rect x="8.5" y="8.5" width="12.5" height="12.5" rx="2.5" /><path d="M15.5 8.5v-3A2.5 2.5 0 0 0 13 3H5.5A2.5 2.5 0 0 0 3 5.5V13a2.5 2.5 0 0 0 2.5 2.5h3" /></>,
  external: <><path d="M14 3.5h6.5V10" /><path d="M20.5 3.5 11 13" /><path d="M18.5 14v4.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2H10" /></>,
  'arrow-up-right': <><path d="M7 17 17 7" /><path d="M8.5 7H17v8.5" /></>,
  'arrow-right': <><path d="M4.5 12h15" /><path d="m13.5 6 6 6-6 6" /></>,
  eye: <><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" /><circle cx="12" cy="12" r="3" /></>,
  'eye-off': <><path d="M3.5 3.5 20.5 20.5" /><path d="M10.6 5.1A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a16.8 16.8 0 0 1-3 3.9M6.6 6.6C4 8.4 2.5 12 2.5 12S6 19 12 19a9.4 9.4 0 0 0 5.2-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>,
  trash: <><path d="M3.5 6h17" /><path d="M8.5 6V4.5A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5V6" /><path d="m18.5 6-.8 13.1a2 2 0 0 1-2 1.9H8.3a2 2 0 0 1-2-1.9L5.5 6" /></>,
  check: <path d="m4.5 12.5 5 5 10-10.5" />,
  quote: <><path d="M9.5 6.5c-3 .8-5 3.3-5 6.6V18h5.5v-5.5H7c0-2 1-3.4 2.5-4z" /><path d="M19.5 6.5c-3 .8-5 3.3-5 6.6V18H20v-5.5h-3c0-2 1-3.4 2.5-4z" /></>,
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" />,
  'badge-check': <><path d="M12 2.8 14.3 4.6l2.9-.2.9 2.8 2.4 1.7-.9 2.8.9 2.8-2.4 1.7-.9 2.8-2.9-.2L12 21.2l-2.3-1.8-2.9.2-.9-2.8-2.4-1.7.9-2.8-.9-2.8 2.4-1.7.9-2.8 2.9.2z" /><path d="m8.6 12.2 2.3 2.3 4.6-4.8" /></>,
  zap: <path d="M13 2.5 4.5 13.5h6.5l-1 8 8.5-11h-6.5z" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" /></>,
  moon: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />,
  monitor: <><rect x="2.5" y="3.5" width="19" height="13" rx="2.5" /><path d="M8 20.5h8M12 16.5v4" /></>,
  phone: <><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M11 18.5h2" /></>,
  tablet: <><rect x="4" y="2.5" width="16" height="19" rx="2.5" /><path d="M11 18.5h2" /></>,
  sparkles: <><path d="M11 3.5 12.7 8l4.5 1.7-4.5 1.7L11 16l-1.7-4.6L4.8 9.7 9.3 8z" /><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" /></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="3.5" /><circle cx="9" cy="9" r="2" /><path d="m21 15.5-4.5-4.5L5.5 21" /></>,
  mic: <><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0" /><path d="M12 17.5v4" /></>,
  play: <><rect x="2.5" y="4.5" width="19" height="15" rx="3.5" /><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor" /></>,
  tag: <><path d="M3 12.2V4.5A1.5 1.5 0 0 1 4.5 3h7.7l8.8 8.8-9.2 9.2z" /><circle cx="7.75" cy="7.75" r="1.5" /></>,
  course: <><path d="m2 9 10-5 10 5-10 5z" /><path d="M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5" /><path d="M22 9v5" /></>,
  link: <><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" /></>,
  download: <><path d="M12 3.5v11.5" /><path d="m7 10.5 5 4.5 5-4.5" /><path d="M4 16.5v2a2.5 2.5 0 0 0 2.5 2.5h11a2.5 2.5 0 0 0 2.5-2.5v-2" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z" /></>,
  qr: <><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5" /><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5" /><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5" /><path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM14 19v1.5M20.5 14v1.5" /></>,
  lock: <><rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  share: <><path d="M12 3.5v12" /><path d="m7.5 8 4.5-4.5L16.5 8" /><path d="M6 12H5.5A1.5 1.5 0 0 0 4 13.5v5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-5a1.5 1.5 0 0 0-1.5-1.5H18" /></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18c1 0 1.6-.7 1.6-1.5 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.2 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5C21 6.3 17 3 12 3z" /><circle cx="7.5" cy="11" r="1.2" fill="currentColor" stroke="none" /><circle cx="10.5" cy="7" r="1.2" fill="currentColor" stroke="none" /><circle cx="15.3" cy="7.6" r="1.2" fill="currentColor" stroke="none" /></>,
  layers: <><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 12.5 9 5 9-5" /><path d="m3 16.5 9 5 9-5" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  mail: <><rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><path d="m3.5 6.5 8.5 6.5 8.5-6.5" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.8-4" /><path d="M4.5 3.5V7.5h4" /><path d="M4 13a8 8 0 0 0 14.8 4" /><path d="M19.5 20.5v-4h-4" /></>,
  pin: <><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></>,
  bolt: <path d="M13 2.5 4.5 13.5H11l-1 8 8.5-11H12z" />,
  upload: <><path d="M12 15.5V4" /><path d="m7 8.5 5-4.5 5 4.5" /><path d="M4 16.5v2A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-2" /></>,
  rocket: <><path d="M5 15c-1.5 1.3-2 4-2 6 2 0 4.7-.5 6-2" /><path d="M9.5 17.5 6.5 14.5c1-5.5 5.5-10.5 14-11-.5 8.5-5.5 13-11 14z" /><circle cx="15" cy="9" r="1.8" /></>,
  heart: <path d="M12 20.5S3.5 15.4 3.5 9.4A4.4 4.4 0 0 1 12 7.2a4.4 4.4 0 0 1 8.5 2.2c0 6-8.5 11.1-8.5 11.1z" />,
  bell: <><path d="M6 9.5a6 6 0 0 1 12 0c0 4.5 1.5 6.5 2.5 7.5h-17C4.5 16 6 14 6 9.5z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 9.5h18M3 14.5h18M9.5 9.5V20" /></>,
  'arrow-up': <><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></>,
  'arrow-down': <><path d="M12 5v14" /><path d="m6 13 6 6 6-6" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.8" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" /></>,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>,
  redo: <><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></>,
  heading: <><path d="M6 4v16M18 4v16M6 12h12" /></>,
  text: <><path d="M4 6h16M4 12h16M4 18h10" /></>,
  divider: <><path d="M3 12h18" /><path d="M8 6h8M8 18h8" opacity=".45" /></>,
  dots: <><circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
};

export const BLOCK_ICONS = {
  hero: 'user',
  booking: 'calendar',
  download: 'download',
  webinar: 'webinar',
  membership: 'users',
  question: 'mail',
  image: 'image',
  podcast: 'mic',
  video: 'play',
  affiliate: 'tag',
  course: 'course',
  link: 'link',
  testimonial: 'quote',
  product: 'tag',
  heading: 'heading',
  text: 'text',
  divider: 'divider',
};

export function Icon({ name, size = 18, strokeWidth = 1.75, className = '', title }) {
  const shape = PATHS[name] || PATHS.dots;
  return <svg
    className={`icon ${className}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden={title ? undefined : 'true'}
    role={title ? 'img' : undefined}
    focusable="false"
  >{title && <title>{title}</title>}{shape}</svg>;
}

export function BlockIcon({ type, size = 18 }) {
  return <Icon name={BLOCK_ICONS[type] || 'link'} size={size} />;
}

export function Logo({ compact = false, className = '' }) {
  return <span className={`logo ${className}`}>
    {/* Gradient comes from CSS (.logo-mark): SVG gradient ids break when the first logo on a page is hidden. */}
    <span className="logo-mark" aria-hidden="true"><svg viewBox="0 0 32 32" width="100%" height="100%"><path d="M19.6 8.2c-2.9-.6-5.2.8-5.6 3.9l-.3 2H11v2.6h2.3l-1.3 9.2h3.2l1.3-9.2h3.1v-2.6h-2.7l.2-1.5c.2-1.3 1.1-1.8 2.3-1.6z" fill="#fff" /></svg></span>
    {!compact && <span className="logo-word">fanatic</span>}
  </span>;
}
