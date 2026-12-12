// Studio chrome: share links, activity feed, notifications, and the command menu.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildActivity, trackedLink } from './dashboard.js';
import { formatINR } from './storefront.js';
import { SocialIcon } from './storefront-view.jsx';
import { copyText, loadErrorMessage, useDialog } from './ui.jsx';
import { Icon } from './icons.jsx';

// ---------------------------------------------------------------------------
// Popover: click outside or Escape closes it and returns focus to the trigger.
// ---------------------------------------------------------------------------

export function usePopover() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      rootRef.current?.querySelector('[aria-haspopup]')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
  return { open, setOpen, rootRef };
}

// ---------------------------------------------------------------------------
// Share: tagged links per platform, so Traffic sources can credit them.
// ---------------------------------------------------------------------------

export const SHARE_TARGETS = [
  { platform: 'Instagram', source: 'instagram', hint: 'Bio link and story link stickers' },
  { platform: 'TikTok', source: 'tiktok', hint: 'Bio link' },
  { platform: 'YouTube', source: 'youtube', hint: 'Channel links and video descriptions' },
  { platform: 'WhatsApp', source: 'whatsapp', hint: 'Status, groups and chats' },
  { platform: 'X', source: 'x', hint: 'Bio and posts' },
];

function CopyRow({ icon, title, hint, text }) {
  const [copied, setCopied] = useState(false);
  return <li className="share-row">
    <span className="share-row-icon" aria-hidden="true">{icon}</span>
    <span className="share-row-copy"><b>{title}</b><small>{hint}</small></span>
    <button className={`small-action ${copied ? 'is-done' : ''}`} type="button" aria-label={copied ? `${title} link copied` : `Copy ${title} link`} onClick={async () => {
      if (await copyText(text)) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }
    }}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : 'Copy'}</button>
  </li>;
}

export function ShareLinks({ url, published, onPublish, targets = SHARE_TARGETS }) {
  return <div className="share-links">
    {!published && <p className="share-warning"><Icon name="eye-off" size={15} /><span>Your page isn’t published yet, so these links won’t open for visitors.{onPublish && <> <button className="text-button" type="button" onClick={onPublish}>Go to editor</button></>}</span></p>}
    <ul>
      <CopyRow icon={<Icon name="link" size={16} />} title="Page link" hint={url.replace(/^https?:\/\//, '')} text={url} />
      {targets.map((target) => <CopyRow key={target.source} icon={<SocialIcon platform={target.platform} size={15} />} title={target.platform} hint={target.hint} text={trackedLink(url, target.source)} />)}
    </ul>
    <p className="share-note">Each platform link is tagged, so Insights can show which platform sent the visit.</p>
  </div>;
}

export function ShareMenu({ url, published, onPublish }) {
  const { open, setOpen, rootRef } = usePopover();
  return <div className="popover-root" ref={rootRef}>
    <button className="ghost topbar-share" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}><Icon name="share" size={15} /><span>Share</span></button>
    {open && <div className="popover share-popover" role="dialog" aria-label="Share your page">
      <div className="popover-head is-row"><div><b>Share your page</b><span>Paste these where your audience is.</span></div>{published && <a className="small-action" href={url} target="_blank" rel="noreferrer"><Icon name="external" size={13} />Open</a>}</div>
      <ShareLinks url={url} published={published} onPublish={onPublish ? () => { setOpen(false); onPublish(); } : null} />
    </div>}
  </div>;
}

// ---------------------------------------------------------------------------
// Activity: sales, bookings and sign-ups, newest first.
// ---------------------------------------------------------------------------

const ACTIVITY_META = {
  sale: { icon: 'wallet', verb: 'bought', section: 'Income' },
  booking: { icon: 'calendar', verb: 'booked', section: 'Appointments' },
  lead: { icon: 'download', verb: 'downloaded', section: 'Leads' },
  webinar: { icon: 'webinar', verb: 'registered for', section: 'Webinars' },
};

export function timeAgo(value, now = Date.now()) {
  const seconds = Math.max(0, (now - new Date(value).getTime()) / 1000);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`;
  return new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function useActivity(supabase, userId, blocks) {
  const [state, setState] = useState({ items: [], loading: true, error: '' });
  const [raw, setRaw] = useState(null);
  const titles = useMemo(() => new Map(blocks.map((block) => [block.id, block.title || block.label])), [blocks]);

  const refresh = useCallback(async () => {
    if (!supabase || !userId) return;
    const recent = (query) => query.eq('creator_id', userId).order('created_at', { ascending: false }).limit(15);
    try {
      const [orders, appointments, leads, registrations] = await Promise.all([
        recent(supabase.from('orders').select('id,title,status,customer_name,amount_paise,refunded_paise,created_at,paid_at').in('status', ['paid', 'refunded', 'partially_refunded'])),
        recent(supabase.from('appointments').select('id,block_id,title,status,customer_name,starts_at,created_at').eq('status', 'confirmed')),
        recent(supabase.from('creator_leads').select('id,block_id,customer_name,created_at')),
        recent(supabase.from('creator_webinar_registrations').select('id,block_id,customer_name,created_at')),
      ]);
      const failed = [orders, appointments, leads, registrations].find((result) => result.error);
      setRaw({ orders: orders.data || [], appointments: appointments.data || [], leads: leads.data || [], registrations: registrations.data || [] });
      setState((current) => ({ ...current, loading: false, error: failed ? loadErrorMessage('recent activity', failed.error) : '' }));
    } catch (error) {
      setState((current) => ({ ...current, loading: false, error: loadErrorMessage('recent activity', error) }));
    }
  }, [supabase, userId]);

  useEffect(() => { refresh(); }, [refresh]);
  const items = useMemo(() => (raw ? buildActivity({ ...raw, titles }, 20) : []), [raw, titles]);
  return { ...state, items, refresh };
}

export function ActivityList({ items, limit = 8, onNavigate, now = Date.now(), seenAt = Infinity }) {
  return <ol className="activity-list">
    {items.slice(0, limit).map((item) => {
      const meta = ACTIVITY_META[item.type];
      const body = <>
        <span className={`activity-icon is-${item.type}`} aria-hidden="true"><Icon name={meta.icon} size={15} /></span>
        <span className="activity-copy">
          <span><b>{item.name || 'Someone'}</b> {meta.verb} <b>{item.title}</b></span>
          <small>{timeAgo(item.at, now)}{item.type === 'booking' && item.startsAt ? ` · for ${new Date(item.startsAt).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}` : ''}</small>
        </span>
        {item.type === 'sale' && <span className="activity-amount">{formatINR(item.amountPaise) || '₹0'}</span>}
      </>;
      return <li key={item.id} className={new Date(item.at).getTime() > seenAt ? 'is-unread' : ''}>{onNavigate ? <button type="button" onClick={() => onNavigate(meta.section)}>{body}</button> : <div>{body}</div>}</li>;
    })}
  </ol>;
}

const seenKey = (userId) => `fanatic:activity-seen:${userId}`;

export function NotificationsMenu({ userId, activity, onNavigate }) {
  const { open, setOpen, rootRef } = usePopover();
  const [seenAt, setSeenAt] = useState(() => {
    try { return Number(localStorage.getItem(seenKey(userId))) || 0; } catch { return 0; }
  });
  const unread = activity.items.filter((item) => new Date(item.at).getTime() > seenAt).length;
  const markSeen = () => {
    const now = Date.now();
    setSeenAt(now);
    try { localStorage.setItem(seenKey(userId), String(now)); } catch { /* storage unavailable */ }
  };
  const toggle = () => {
    if (!open) activity.refresh();
    setOpen((value) => !value);
  };
  return <div className="popover-root" ref={rootRef}>
    <button className="icon-button topbar-bell" type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} title="Notifications" onClick={toggle}>
      <Icon name="bell" size={17} />{unread > 0 && <span className="bell-count" aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
    </button>
    {open && <div className="popover notifications-popover" role="dialog" aria-label="Notifications">
      <div className="popover-head is-row"><b>Notifications</b>{unread > 0 && <button className="text-button" type="button" onClick={markSeen}>Mark all as read</button>}</div>
      {activity.error ? <p className="popover-empty">{activity.error}</p>
        : activity.loading && !activity.items.length ? <p className="popover-empty">Loading…</p>
        : !activity.items.length ? <div className="popover-empty"><b>You’re all caught up</b><span>Sales, bookings and sign-ups will show up here.</span></div>
        : <div className="notification-items">
          <ActivityList items={activity.items} limit={12} seenAt={seenAt} onNavigate={(section) => { setOpen(false); markSeen(); onNavigate(section); }} />
        </div>}
    </div>}
  </div>;
}

// ---------------------------------------------------------------------------
// Command menu (⌘K / Ctrl+K): jump anywhere, run common actions.
// ---------------------------------------------------------------------------

export function CommandMenu({ commands, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const dialogRef = useDialog(onClose);
  const listRef = useRef(null);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = commands.filter((command) => {
    const haystack = `${command.label} ${command.group} ${command.keywords || ''}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }).slice(0, 40);
  const groups = [...new Set(results.map((command) => command.group))];
  const ordered = groups.flatMap((group) => results.filter((command) => command.group === group));
  const activeIndex = Math.min(index, Math.max(0, ordered.length - 1));

  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const run = (command) => {
    onClose();
    command.run();
  };
  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((value) => Math.min(ordered.length - 1, value + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((value) => Math.max(0, value - 1)); }
    else if (event.key === 'Enter' && ordered[activeIndex]) { event.preventDefault(); run(ordered[activeIndex]); }
  };

  let position = -1;
  return <div className="modal-backdrop command-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="command-menu" role="dialog" aria-modal="true" aria-label="Search and commands" ref={dialogRef}>
      <label className="command-search">
        <Icon name="search" size={17} />
        <span className="visually-hidden">Search pages, content and actions</span>
        <input
          data-autofocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search pages, content and actions…"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-results"
          aria-activedescendant={ordered[activeIndex] ? `command-${ordered[activeIndex].id}` : undefined}
          autoComplete="off"
          spellCheck="false"
        />
        <kbd>Esc</kbd>
      </label>
      <div className="command-results" id="command-results" role="listbox" ref={listRef} aria-label="Results">
        {ordered.length === 0 && <p className="command-empty">No results for “{query}”.</p>}
        {groups.map((group) => <div key={group} role="group" aria-label={group}>
          <span className="command-group">{group}</span>
          {results.filter((command) => command.group === group).map((command) => {
            position += 1;
            const selected = position === activeIndex;
            const itemIndex = position;
            return <div
              key={command.id}
              id={`command-${command.id}`}
              role="option"
              aria-selected={selected}
              className={`command-item ${selected ? 'is-active' : ''}`}
              onMouseMove={() => setIndex(itemIndex)}
              onClick={() => run(command)}
            >
              <span className="command-icon" aria-hidden="true">{command.iconNode || <Icon name={command.icon || 'arrow-right'} size={16} />}</span>
              <span className="command-label">{command.label}</span>
              {command.hint && <span className="command-hint">{command.hint}</span>}
            </div>;
          })}
        </div>)}
      </div>
      <div className="command-footer"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>↵</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>
    </div>
  </div>;
}

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
