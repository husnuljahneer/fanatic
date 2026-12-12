import { Component, useEffect, useRef, useState } from 'react';
import { buildIcs } from './ics.js';
import { Icon, Logo } from './icons.jsx';

// ---------------------------------------------------------------------------
// Dialog accessibility: initial focus, focus trap, Escape to close, focus restore.
// ---------------------------------------------------------------------------

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialog(onClose) {
  const ref = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const node = ref.current;
    const focusables = () => [...(node?.querySelectorAll(FOCUSABLE) ?? [])].filter((element) => element.offsetParent !== null || element === document.activeElement);
    const first = node?.querySelector('[data-autofocus]') || focusables().find((element) => !element.classList.contains('booking-close')) || focusables()[0];
    first?.focus({ preventScroll: true });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items.at(-1);
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    }

    node?.addEventListener('keydown', onKeyDown);
    return () => {
      node?.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') previouslyFocused.focus({ preventScroll: true });
    };
  }, []);

  return ref;
}

// ---------------------------------------------------------------------------
// Files: CSV and calendar downloads.
// ---------------------------------------------------------------------------

export function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const downloadCsv = (filename, csv) => downloadFile(filename, `﻿${csv}`, 'text/csv;charset=utf-8');

export const downloadIcs = (filename, event) => downloadFile(filename, buildIcs(event), 'text/calendar;charset=utf-8');

export function manageUrl(token) {
  return `${window.location.origin}/m/${token}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function shareOrCopy({ title, url }) {
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return 'shared';
    } catch (shareError) {
      if (shareError?.name === 'AbortError') return 'cancelled';
    }
  }
  return (await copyText(url)) ? 'copied' : 'failed';
}

// ---------------------------------------------------------------------------
// Page metadata for public pages (title, description, Open Graph).
// Crawlers that do not run JavaScript still see index.html; see README for edge rendering.
// ---------------------------------------------------------------------------

function setMeta(attribute, key, value) {
  let element = document.head.querySelector(`meta[${attribute}="${key}"]`);
  if (!value) {
    element?.remove();
    return;
  }
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.append(element);
  }
  element.setAttribute('content', value);
}

export function usePageMeta({ title, description, image, url }) {
  useEffect(() => {
    if (!title) return undefined;
    const previousTitle = document.title;
    const previousDescription = document.head.querySelector('meta[name="description"]')?.getAttribute('content');
    document.title = title;
    setMeta('name', 'description', description);
    setMeta('property', 'og:title', title);
    setMeta('property', 'og:description', description);
    setMeta('property', 'og:image', image);
    setMeta('property', 'og:url', url);
    setMeta('property', 'og:type', 'profile');
    setMeta('name', 'twitter:card', image ? 'summary_large_image' : 'summary');
    return () => {
      document.title = previousTitle;
      setMeta('name', 'description', previousDescription);
      for (const key of ['og:title', 'og:description', 'og:image', 'og:url', 'og:type']) setMeta('property', key, '');
      setMeta('name', 'twitter:card', '');
    };
  }, [title, description, image, url]);
}

// ---------------------------------------------------------------------------
// Error boundary: one broken view should not blank the whole app.
// ---------------------------------------------------------------------------

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Unhandled UI error', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.inline) {
      return <div className="inline-error" role="alert">This section hit an unexpected error. <button className="text-button" type="button" onClick={() => this.setState({ error: null })}>Try again</button></div>;
    }
    return <main className="brand-screen"><section className="brand-card"><Logo /><h1>Something went wrong.</h1><p>Reload the page to try again. If it keeps happening, contact support.</p><button className="publish" type="button" onClick={() => window.location.reload()}>Reload</button></section></main>;
  }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function TimezoneSelect({ value, onChange, zones, label = 'Timezone', ...props }) {
  const options = zones.includes(value) || !value ? zones : [value, ...zones];
  return <label>{label}<select value={value || ''} onChange={(event) => onChange(event.target.value)} {...props}>
    {!value && <option value="">Choose a timezone</option>}
    {options.map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
  </select></label>;
}

// ---------------------------------------------------------------------------
// Studio theme: system (default), light, or dark. Public pages use their own design.
// ---------------------------------------------------------------------------

const THEME_KEY = 'fanatic:theme';

// Postgres/PostgREST codes for "this table, column, or function does not exist yet": the
// hosted database is behind the app's migrations. Say so instead of echoing the raw error.
const SCHEMA_MISSING_CODES = new Set(['42703', '42P01', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);

export const isSchemaMissing = (error) => SCHEMA_MISSING_CODES.has(error?.code);
export function loadErrorMessage(what, error) {
  if (SCHEMA_MISSING_CODES.has(error?.code)) return `Couldn’t load ${what}: the database is missing a recent update. Apply the pending files in supabase/migrations.`;
  return `Couldn’t load ${what}. ${error?.message || 'Check your connection and try again.'}`;
}

export function applyStoredTheme() {
  try {
    const theme = localStorage.getItem(THEME_KEY);
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  } catch {
    // storage unavailable: follow the system setting
  }
}

export function useTheme() {
  const [theme, setThemeState] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) || 'system';
    } catch {
      return 'system';
    }
  });
  const setTheme = (next) => {
    setThemeState(next);
    try {
      if (next === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
    applyStoredTheme();
  };
  return [theme, setTheme];
}

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

export function LoadingScreen({ label = 'Loading…' }) {
  return <div className="screen-loading" role="status"><span className="loader-mark"><Logo compact /></span><span>{label}</span></div>;
}

export function CopyButton({ text, label = 'Copy link', className = 'icon-button' }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className={className} aria-label={copied ? 'Copied' : label} title={copied ? 'Copied' : label} onClick={async () => {
    if (await copyText(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  }}><Icon name={copied ? 'check' : 'copy'} size={16} /></button>;
}

// Renders children at a fixed design width and scales them to fit the available width.
export function ScaledScreen({ width = 390, height = 760, children, className = '' }) {
  const ref = useRef(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / width));
    observer.observe(node);
    return () => observer.disconnect();
  }, [width]);
  return <div ref={ref} className={`scaled-screen ${className}`} style={{ height: scale ? height * scale : undefined, aspectRatio: scale ? undefined : `${width} / ${height}` }}>
    <div className="scaled-screen-inner" style={{ width, height, transform: `scale(${scale || 0.0001})` }}>{children}</div>
  </div>;
}
