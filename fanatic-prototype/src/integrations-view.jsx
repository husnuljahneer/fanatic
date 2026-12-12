// Studio views for the integrations: Google Calendar sync, Instagram AutoDM and the AI design
// assistant. Each is behind a feature flag (src/features.js) and degrades to a calm "not set up"
// state when its flag is off, its Edge Function answers 503, or its tables don't exist yet.
import { useEffect, useMemo, useState } from 'react';
import { FEATURES } from './features.js';
import { Icon } from './icons.jsx';
import { SocialIcon } from './storefront-view.jsx';
import { invokeFunction } from './studio-views.jsx';
import { loadErrorMessage } from './ui.jsx';
import './styles/integrations.css';

const PROVIDERS = ['google', 'instagram'];
const CONSENT_ORIGINS = { google: 'https://accounts.google.com/', instagram: 'https://www.instagram.com/' };
const FUNCTIONS = { google: 'google-oauth', instagram: 'instagram-oauth' };

const RETURN_MESSAGES = {
  google: {
    connected: 'Google Calendar is connected. Busy times in your calendar now hide matching booking slots.',
    denied: 'Google Calendar wasn’t connected because access was declined.',
    expired: 'That connection link expired. Start again.',
    missing_scope: 'Fanatic needs both calendar permissions. Connect again and leave both boxes ticked.',
    not_set_up: 'Google Calendar isn’t set up yet.',
    failed: 'Google Calendar didn’t connect. Try again.',
  },
  instagram: {
    connected: 'Instagram is connected. Add a rule to start sending AutoDMs.',
    denied: 'Instagram wasn’t connected because access was declined.',
    expired: 'That connection link expired. Start again.',
    missing_scope: 'AutoDM needs every permission Instagram asks for. Connect again and allow them all.',
    not_professional: 'AutoDM works with professional accounts. Switch to a creator or business account in Instagram settings, then connect again.',
    in_use: 'That Instagram account is already connected to another Fanatic page.',
    not_set_up: 'Instagram AutoDM isn’t set up yet.',
    failed: 'Instagram didn’t connect. Try again.',
  },
};

let returnState;

// After Google or Instagram sends the creator back (/?integration=google&result=connected), this
// reads the result once and removes it from the address bar. The studio can call it on load to
// open the Integrations view; the views call it too and show the message.
export function readIntegrationReturn() {
  if (returnState !== undefined) return returnState;
  returnState = null;
  if (typeof window === 'undefined') return returnState;
  const params = new URLSearchParams(window.location.search);
  const provider = params.get('integration');
  if (!PROVIDERS.includes(provider)) return returnState;
  const result = params.get('result') === 'connected' ? 'connected' : 'error';
  const reason = (params.get('reason') || 'failed').replace(/[^a-z_]/g, '').slice(0, 40);
  returnState = { provider, result, reason };
  for (const key of ['integration', 'result', 'reason']) params.delete(key);
  const query = params.toString();
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  return returnState;
}

function returnMessage(state, provider) {
  if (!state || state.provider !== provider || state.shown) return null;
  const messages = RETURN_MESSAGES[provider];
  if (state.result === 'connected') return { kind: 'notice', text: messages.connected };
  return { kind: 'error', text: messages[state.reason] || messages.failed };
}

const relativeTime = (value) => {
  if (!value) return '';
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) return '';
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const abs = Math.abs(seconds);
  if (abs < 60) return 'just now';
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86400), 'day');
};

function ConfirmInline({ message, confirmLabel, busy, onConfirm, onCancel }) {
  return <span className="confirm-inline" role="group" aria-label="Confirm action">
    <span>{message}</span>
    <button className="danger" type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : confirmLabel}</button>
    <button className="text-button" type="button" disabled={busy} onClick={onCancel}>Keep</button>
  </span>;
}

function NotSetUp({ title, children }) {
  return <div className="integration-off" role="status"><b>{title}</b><span>{children}</span></div>;
}

// Connection rows for this creator. Disabled (no query at all) when every flag is off.
function useConnections(supabase, userId, enabled) {
  const [rows, setRows] = useState({});
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled || !supabase || !userId) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    supabase.from('creator_integrations')
      .select('provider,status,account_label,last_synced_at,last_error,connected_at')
      .eq('creator_id', userId)
      .then(({ data, error: loadError }) => {
        if (!active) return;
        if (loadError) setError(loadErrorMessage('your connections', loadError));
        else {
          setError('');
          setRows(Object.fromEntries((data || []).map((row) => [row.provider, row])));
        }
        setLoading(false);
      }, (requestError) => {
        if (!active) return;
        setError(loadErrorMessage('your connections', requestError));
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId, enabled, version]);

  return { rows, loading, error, reload: () => setVersion((value) => value + 1) };
}

async function startConnection(supabase, provider) {
  const { data, error } = await invokeFunction(supabase, FUNCTIONS[provider], { action: 'start' });
  if (error) return { message: error.message, calm: error.status === 503 };
  const url = typeof data?.url === 'string' ? data.url : '';
  if (!url.startsWith(CONSENT_ORIGINS[provider])) return { message: 'Could not start the connection. Try again.' };
  window.location.assign(url);
  return null;
}

// Connect / reconnect / disconnect for one provider, plus extra actions (Google "Sync now").
function ConnectionControls({ supabase, provider, row, loading, onChange, connectLabel, describe, extra }) {
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState(() => returnMessage(readIntegrationReturn(), provider));
  // Shown once: later mounts (another view) don't repeat it.
  useEffect(() => {
    const state = readIntegrationReturn();
    if (state?.provider === provider) state.shown = true;
  }, [provider]);

  const connect = async () => {
    setBusy('connect');
    setMessage(null);
    const failure = await startConnection(supabase, provider);
    if (failure) {
      setMessage({ kind: failure.calm ? 'notice' : 'error', text: failure.message });
      setBusy('');
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    const { error } = await invokeFunction(supabase, FUNCTIONS[provider], { action: 'disconnect' });
    setBusy('');
    setConfirming(false);
    if (error) setMessage({ kind: 'error', text: error.message });
    else {
      setMessage({ kind: 'notice', text: provider === 'google' ? 'Google Calendar is disconnected and Fanatic’s access was revoked.' : 'Instagram is disconnected. Your rules are kept and stay paused.' });
      onChange?.();
    }
  };

  const runExtra = async (action) => {
    setBusy(action.id);
    setMessage(null);
    const result = await action.run();
    setBusy('');
    if (result) setMessage(result);
    onChange?.();
  };

  const needsReconnect = row?.status === 'needs_reconnect';
  return <div className="settings-form">
    {loading ? <p className="integration-meta">Checking connection…</p> : row ? <div className="integration-status">
      <b>{row.account_label || 'Connected account'}</b>
      <span className={`integration-pill ${needsReconnect ? 'is-warn' : 'is-on'}`}>{needsReconnect ? 'Needs reconnecting' : 'Connected'}</span>
    </div> : <p className="integration-meta">Not connected.</p>}
    {!loading && row && <p className="integration-meta">{describe(row)}</p>}
    {!loading && <div className="settings-actions">
      {(!row || needsReconnect) && <button className="publish" type="button" disabled={Boolean(busy)} onClick={connect}>{busy === 'connect' ? 'Opening…' : needsReconnect ? 'Reconnect' : connectLabel}</button>}
      {row && !needsReconnect && (extra || []).map((action) => <button key={action.id} className="ghost" type="button" disabled={Boolean(busy)} onClick={() => runExtra(action)}>{busy === action.id ? action.busyLabel : action.label}</button>)}
      {row && (confirming
        ? <ConfirmInline message={provider === 'google' ? 'Disconnect Google Calendar? Busy times stop hiding slots, and bookings already in your calendar stay there.' : 'Disconnect Instagram? AutoDMs stop until you connect again.'} confirmLabel="Disconnect" busy={busy === 'disconnect'} onConfirm={disconnect} onCancel={() => setConfirming(false)} />
        : <button className="text-button" type="button" disabled={Boolean(busy)} onClick={() => setConfirming(true)}>Disconnect</button>)}
    </div>}
    {message && <p className={message.kind === 'error' ? 'settings-error' : 'settings-notice'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
  </div>;
}

function describeGoogle(row) {
  if (row.status === 'needs_reconnect') return 'Google access was removed or expired, so busy times and new bookings aren’t syncing. Reconnect to fix it.';
  const synced = row.last_synced_at ? `Busy times updated ${relativeTime(row.last_synced_at)}.` : 'Busy times sync in a few minutes.';
  const failed = row.last_error ? ' The last update didn’t go through; Fanatic retries every few minutes.' : '';
  return `${synced}${failed} Confirmed bookings are added to this calendar.`;
}

function describeInstagram(row) {
  if (row.status === 'needs_reconnect') return 'Instagram access expired or was removed, so AutoDMs are paused. Reconnect to resume.';
  if (row.last_error === 'webhook_subscribe_failed') return 'Connected, but Instagram didn’t confirm comment notifications. Disconnect and connect again if AutoDMs don’t arrive.';
  return `Connected ${relativeTime(row.connected_at)}. Comments on your posts and reels are checked against your AutoDM rules.`;
}

function GoogleCalendarSection({ supabase, row, loading, onChange }) {
  const sync = {
    id: 'sync',
    label: 'Sync now',
    busyLabel: 'Syncing…',
    run: async () => {
      const { data, error } = await invokeFunction(supabase, 'google-oauth', { action: 'sync' });
      if (error) return { kind: error.status === 503 ? 'notice' : 'error', text: error.message };
      if (data?.recent) return { kind: 'notice', text: 'Busy times were updated less than a minute ago.' };
      const count = Number(data?.busyBlocks) || 0;
      return { kind: 'notice', text: `Busy times updated: ${count} busy ${count === 1 ? 'period' : 'periods'} in the next 60 days.` };
    },
  };
  return <section className="settings-panel">
    <div className="settings-panel-heading">
      <h3 className="integration-title"><span className="integration-mark" aria-hidden="true"><Icon name="calendar" size={15} /></span>Google Calendar</h3>
      <p>Busy times in your Google Calendar hide matching booking slots. Confirmed bookings are added to your calendar with the customer invited, and get a Google Meet link when the booking’s location is Google Meet.</p>
    </div>
    {FEATURES.googleCalendar
      ? <ConnectionControls supabase={supabase} provider="google" row={row} loading={loading} onChange={onChange} connectLabel="Connect Google Calendar" describe={describeGoogle} extra={[sync]} />
      : <NotSetUp title="Google Calendar sync isn’t set up yet.">Booking slots use only your availability for now. This turns on once Fanatic’s Google connection is approved.</NotSetUp>}
  </section>;
}

function InstagramSection({ supabase, row, loading, onChange, onOpenAutoDm }) {
  return <section className="settings-panel">
    <div className="settings-panel-heading">
      <h3 className="integration-title"><span className="integration-mark" aria-hidden="true"><SocialIcon platform="Instagram" size={14} /></span>Instagram AutoDM</h3>
      <p>When someone comments a keyword on your post or reel, Fanatic sends them a DM with a link to your page. Works with Instagram professional accounts.</p>
    </div>
    {FEATURES.instagramAutoDm
      ? <div className="settings-form">
        <ConnectionControls supabase={supabase} provider="instagram" row={row} loading={loading} onChange={onChange} connectLabel="Connect Instagram" describe={describeInstagram} />
        {row && onOpenAutoDm && <button className="ghost" type="button" onClick={onOpenAutoDm}>Manage AutoDM rules</button>}
      </div>
      : <NotSetUp title="Instagram AutoDM isn’t set up yet.">It turns on once Fanatic’s Instagram app is approved by Meta.</NotSetUp>}
  </section>;
}

function AiDesignSection({ supabase, userId }) {
  const [used, setUsed] = useState(null);
  useEffect(() => {
    if (!FEATURES.aiDesign || !supabase || !userId) return undefined;
    let active = true;
    const today = new Date().toISOString().slice(0, 10);
    supabase.from('ai_design_usage').select('request_count').eq('creator_id', userId).eq('usage_date', today).maybeSingle()
      .then(({ data, error }) => { if (active && !error) setUsed(Number(data?.request_count) || 0); }, () => {});
    return () => { active = false; };
  }, [supabase, userId]);

  return <section className="settings-panel">
    <div className="settings-panel-heading">
      <h3 className="integration-title"><span className="integration-mark" aria-hidden="true"><Icon name="sparkles" size={15} /></span>AI design assistant</h3>
      <p>Describe a look, like “warmer” or “more premium”, and get a suggested style for your page. You see it before anything changes, and Undo reverses it.</p>
    </div>
    <div className="settings-form">
      {FEATURES.aiDesign
        ? <>
          <p className="integration-meta">Open <b>Design → Style</b> in the editor to use it. Only your page’s design, name, bio and block titles are sent, never customer details.</p>
          {used !== null && <p className="integration-meta">{used === 0 ? 'No suggestions used today.' : `${used} ${used === 1 ? 'suggestion' : 'suggestions'} used today (resets at 05:30 IST).`}</p>}
        </>
        : <NotSetUp title="The AI design assistant isn’t set up yet.">Templates and the Style controls work as usual.</NotSetUp>}
    </div>
  </section>;
}

// Settings → Integrations. onOpenAutoDm (optional) shows a "Manage AutoDM rules" button.
export function IntegrationsView({ supabase, userId, onOpenAutoDm }) {
  const anyEnabled = FEATURES.googleCalendar || FEATURES.instagramAutoDm;
  const { rows, loading, error, reload } = useConnections(supabase, userId, anyEnabled);
  return <section className="settings-page integrations-page">
    <div className="management-heading"><div><h2>Integrations</h2><p>Connect the tools you already use. Nothing changes on your page until you connect.</p></div></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <GoogleCalendarSection supabase={supabase} row={rows.google} loading={loading} onChange={reload} />
    <InstagramSection supabase={supabase} row={rows.instagram} loading={loading} onChange={reload} onOpenAutoDm={onOpenAutoDm} />
    <AiDesignSection supabase={supabase} userId={userId} />
  </section>;
}

// ---------------------------------------------------------------------------
// Instagram AutoDM
// ---------------------------------------------------------------------------

const MAX_RULES = 25;
const DM_MAX = 900;
const REPLY_MAX = 150;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const OUTCOME_LABELS = {
  sent: 'Sent',
  queued: 'Waiting to send',
  deduped: 'Already messaged in the last 24 hours',
  rate_limited: 'Daily limit reached',
  expired: 'Comment older than 7 days',
  rule_off: 'Rule turned off',
  skipped: 'Skipped',
  failed: 'Failed',
};
const ERROR_LABELS = {
  reconnect: 'Instagram needs reconnecting',
  rule_off: 'the rule was turned off',
  expired: 'too late to reply (7-day limit)',
  not_connected: 'Instagram was disconnected',
  disconnected: 'Instagram was disconnected',
};

function parseKeywords(value) {
  const seen = [];
  for (const raw of String(value ?? '').split(/[,\n]/)) {
    const keyword = raw.normalize('NFC').toLowerCase().replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim();
    if (keyword && !seen.includes(keyword)) seen.push(keyword);
  }
  return seen;
}

const emptyRule = () => ({ id: null, name: '', keywordText: '', mediaId: '', mediaLabel: '', dmText: '', linkKind: 'page', linkSlug: '', replyText: '', enabled: true });

const ruleToForm = (rule) => ({
  id: rule.id,
  name: rule.name || '',
  keywordText: (rule.keywords || []).join(', '),
  mediaId: rule.media_id || '',
  mediaLabel: rule.media_label || '',
  dmText: rule.dm_text || '',
  linkKind: rule.link_kind || 'page',
  linkSlug: rule.link_slug || '',
  replyText: (rule.public_replies || []).join('\n'),
  enabled: rule.enabled !== false,
});

function validateRuleForm(form) {
  const keywords = parseKeywords(form.keywordText);
  const replies = String(form.replyText || '').split('\n').map((reply) => reply.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const dmText = String(form.dmText || '').replace(/\r\n?/g, '\n').trim();
  if (keywords.length === 0) return { error: 'Add at least one keyword.' };
  if (keywords.length > 10) return { error: 'Use up to 10 keywords per rule.' };
  if (!dmText) return { error: 'Write the message people get in their DMs.' };
  if (dmText.length > DM_MAX) return { error: `Keep the message under ${DM_MAX} characters.` };
  if (CONTROL.test(dmText)) return { error: 'The message contains characters that can’t be sent.' };
  if (replies.length > 5) return { error: 'Use up to 5 public replies.' };
  if (replies.some((reply) => reply.length > REPLY_MAX)) return { error: `Keep each public reply under ${REPLY_MAX} characters.` };
  if (form.linkKind === 'landing' && !form.linkSlug) return { error: 'Choose the landing page to link to.' };
  const name = String(form.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return {
    values: {
      name,
      keywords,
      media_id: form.mediaId || null,
      media_label: form.mediaId ? (String(form.mediaLabel || '').replace(/\s+/g, ' ').trim().slice(0, 120) || null) : null,
      dm_text: dmText,
      link_kind: ['none', 'page', 'landing'].includes(form.linkKind) ? form.linkKind : 'page',
      link_slug: form.linkKind === 'landing' ? form.linkSlug : null,
      public_replies: replies,
      enabled: Boolean(form.enabled),
    },
  };
}

function RuleEditor({ supabase, userId, initial, landingPages, onSaved, onCancel }) {
  const [form, setForm] = useState(initial);
  const [media, setMedia] = useState(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = (patch) => setForm((current) => ({ ...current, ...patch }));
  const publishedPages = landingPages.filter((page) => page.published);

  const loadMedia = async () => {
    setMediaBusy(true);
    setError('');
    const { data, error: mediaError } = await invokeFunction(supabase, 'instagram-oauth', { action: 'media' });
    setMediaBusy(false);
    if (mediaError) setError(mediaError.message);
    else setMedia(Array.isArray(data?.media) ? data.media : []);
  };

  const save = async (event) => {
    event.preventDefault();
    const { error: invalid, values } = validateRuleForm(form);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError('');
    const request = form.id
      ? supabase.from('instagram_autodm_rules').update(values).eq('id', form.id).eq('creator_id', userId).select().single()
      : supabase.from('instagram_autodm_rules').insert({ ...values, creator_id: userId }).select().single();
    const { data, error: saveError } = await request;
    setBusy(false);
    if (saveError) {
      setError(saveError.code === '23514' ? 'Check the keywords and messages: one of them isn’t allowed.' : saveError.message || 'Could not save the rule.');
      return;
    }
    onSaved(data);
  };

  const mediaLabel = (item) => {
    const date = item.timestamp ? new Date(item.timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
    const kind = item.mediaType === 'VIDEO' ? 'Reel' : item.mediaType === 'CAROUSEL_ALBUM' ? 'Carousel' : 'Post';
    return `${kind}${date ? ` · ${date}` : ''}${item.caption ? ` · ${item.caption.slice(0, 60)}` : ''}`;
  };

  return <form className="card autodm-form" onSubmit={save}>
    <div className="editor-panel-heading"><h3>{form.id ? 'Edit rule' : 'New rule'}</h3></div>
    <div className="autodm-form-row">
      <label>Keywords<input value={form.keywordText} onChange={(event) => update({ keywordText: event.target.value })} placeholder="link, guide, price" maxLength={400} required /></label>
      <label>Rule name (optional)<input value={form.name} onChange={(event) => update({ name: event.target.value })} placeholder="Free guide" maxLength={60} /></label>
    </div>
    <p className="field-help">Separate keywords with commas. They match whole words in any case, so “link” matches “Link please” but not “linkedin”.</p>
    <label>Applies to
      <select value={form.mediaId} onChange={(event) => {
        const item = (media || []).find((entry) => entry.id === event.target.value);
        update({ mediaId: event.target.value, mediaLabel: item ? mediaLabel(item) : event.target.value === form.mediaId ? form.mediaLabel : '' });
      }}>
        <option value="">Any post or reel</option>
        {form.mediaId && !(media || []).some((item) => item.id === form.mediaId) && <option value={form.mediaId}>{form.mediaLabel || 'Selected post'}</option>}
        {(media || []).map((item) => <option key={item.id} value={item.id}>{mediaLabel(item)}</option>)}
      </select>
    </label>
    {media === null && <button className="text-button" type="button" disabled={mediaBusy} onClick={loadMedia}>{mediaBusy ? 'Loading posts…' : 'Choose a specific post or reel'}</button>}
    {media !== null && media.length === 0 && <p className="field-help">No posts found on this account.</p>}
    <label>Message sent in DMs<textarea rows="4" value={form.dmText} maxLength={DM_MAX} onChange={(event) => update({ dmText: event.target.value })} placeholder="Thanks for commenting! Here’s the guide you asked for." required /></label>
    <span className="autodm-counter">{form.dmText.length}/{DM_MAX}</span>
    <div className="autodm-form-row">
      <label>Link added to the message
        <select value={form.linkKind} onChange={(event) => update({ linkKind: event.target.value })}>
          <option value="page">My Fanatic page</option>
          <option value="landing" disabled={publishedPages.length === 0}>A landing page{publishedPages.length === 0 ? ' (none published)' : ''}</option>
          <option value="none">No link</option>
        </select>
      </label>
      {form.linkKind === 'landing' && <label>Landing page
        <select value={form.linkSlug} onChange={(event) => update({ linkSlug: event.target.value })} required>
          <option value="">Choose a page</option>
          {publishedPages.map((page) => <option key={page.id} value={page.slug}>{page.title}</option>)}
        </select>
      </label>}
    </div>
    <label>Public reply to the comment (optional)<textarea rows="3" value={form.replyText} onChange={(event) => update({ replyText: event.target.value })} placeholder={'Sent you a DM!\nCheck your inbox 📩'} /></label>
    <p className="field-help">One reply per line, up to 5. Fanatic picks one for each comment so replies don’t all look the same.</p>
    <div className="autodm-switch-row">
      <button className={`switch${form.enabled ? ' on' : ''}`} type="button" role="switch" aria-checked={form.enabled} aria-label="Rule on" onClick={() => update({ enabled: !form.enabled })}><i /></button>
      <span>{form.enabled ? 'Rule is on' : 'Rule is off'}</span>
    </div>
    {error && <p className="settings-error" role="alert">{error}</p>}
    <div className="settings-actions">
      <button className="publish" type="submit" disabled={busy}>{busy ? 'Saving…' : form.id ? 'Save rule' : 'Add rule'}</button>
      <button className="text-button" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

// Its own studio section: connection, rules and the last 30 days of activity.
export function InstagramAutoDmView({ supabase, userId }) {
  const enabled = FEATURES.instagramAutoDm;
  const { rows, loading: connectionLoading, error: connectionError, reload } = useConnections(supabase, userId, enabled);
  const connection = rows.instagram;
  const [rules, setRules] = useState([]);
  const [activity, setActivity] = useState([]);
  const [landingPages, setLandingPages] = useState([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirmDelete, setConfirmDelete] = useState('');

  useEffect(() => {
    if (!enabled || !supabase || !userId) return undefined;
    let active = true;
    Promise.all([
      supabase.from('instagram_autodm_rules')
        .select('id,name,keywords,media_id,media_label,dm_text,link_kind,link_slug,public_replies,enabled,created_at')
        .eq('creator_id', userId)
        .order('created_at', { ascending: true }),
      supabase.rpc('get_instagram_autodm_activity', { p_days: 30 }),
      supabase.from('creator_landing_pages').select('id,slug,title,published').eq('creator_id', userId).order('title'),
    ]).then(([ruleResult, activityResult, pageResult]) => {
      if (!active) return;
      if (ruleResult.error) setError(loadErrorMessage('your AutoDM rules', ruleResult.error));
      else setRules(ruleResult.data || []);
      if (!activityResult.error) setActivity(activityResult.data || []);
      if (!pageResult.error) setLandingPages(pageResult.data || []);
      setLoading(false);
    }, (requestError) => {
      if (!active) return;
      setError(loadErrorMessage('your AutoDM rules', requestError));
      setLoading(false);
    });
    return () => { active = false; };
  }, [supabase, userId, enabled]);

  const totals = useMemo(() => {
    const sum = { sent: 0, failed: 0, skipped: 0, queued: 0 };
    const byRule = new Map();
    for (const row of activity) {
      const count = Number(row.events) || 0;
      const bucket = row.outcome === 'sent' ? 'sent' : row.outcome === 'failed' ? 'failed' : row.outcome === 'queued' ? 'queued' : 'skipped';
      sum[bucket] += count;
      const entry = byRule.get(row.rule_id) || { sent: 0, failed: 0, skipped: 0, queued: 0, lastError: null, lastErrorAt: null };
      entry[bucket] += count;
      if (row.outcome === 'failed' && row.last_error && (!entry.lastErrorAt || row.last_at > entry.lastErrorAt)) {
        entry.lastError = row.last_error;
        entry.lastErrorAt = row.last_at;
      }
      byRule.set(row.rule_id, entry);
    }
    return { sum, byRule };
  }, [activity]);

  const recentOutcomes = useMemo(() => {
    const byOutcome = new Map();
    for (const row of activity) {
      const entry = byOutcome.get(row.outcome) || { outcome: row.outcome, events: 0, lastAt: null };
      entry.events += Number(row.events) || 0;
      if (!entry.lastAt || row.last_at > entry.lastAt) entry.lastAt = row.last_at;
      byOutcome.set(row.outcome, entry);
    }
    return [...byOutcome.values()].sort((left, right) => right.events - left.events);
  }, [activity]);

  if (!enabled) {
    return <section className="autodm-page">
      <div className="management-heading"><div><h2>Instagram AutoDM</h2><p>Send a DM with your link when someone comments a keyword.</p></div></div>
      <div className="management-empty"><p>Instagram AutoDM isn’t set up yet.</p><span>It turns on once Fanatic’s Instagram app is approved by Meta. Nothing is sent until then.</span></div>
    </section>;
  }

  const toggleRule = async (rule) => {
    setBusy(rule.id);
    setError('');
    const { data, error: updateError } = await supabase.from('instagram_autodm_rules')
      .update({ enabled: !rule.enabled }).eq('id', rule.id).eq('creator_id', userId).select().single();
    setBusy('');
    if (updateError) setError(updateError.message || 'Could not update the rule.');
    else setRules((current) => current.map((item) => (item.id === rule.id ? data : item)));
  };

  const deleteRule = async (rule) => {
    setBusy(rule.id);
    const { error: deleteError } = await supabase.from('instagram_autodm_rules').delete().eq('id', rule.id).eq('creator_id', userId);
    setBusy('');
    setConfirmDelete('');
    if (deleteError) setError(deleteError.message || 'Could not delete the rule.');
    else {
      setRules((current) => current.filter((item) => item.id !== rule.id));
      setNotice('Rule deleted.');
    }
  };

  const saved = (rule) => {
    setRules((current) => (current.some((item) => item.id === rule.id) ? current.map((item) => (item.id === rule.id ? rule : item)) : [...current, rule]));
    setEditing(null);
    setNotice(rule.enabled ? 'Rule saved. New matching comments get the DM.' : 'Rule saved and turned off.');
  };

  const linkText = (rule) => (rule.link_kind === 'none' ? 'No link' : rule.link_kind === 'landing'
    ? `Links to ${landingPages.find((page) => page.slug === rule.link_slug)?.title || rule.link_slug}`
    : 'Links to your page');

  return <section className="autodm-page">
    <div className="management-heading">
      <div><h2>Instagram AutoDM</h2><p>When someone comments a keyword, they get a DM with your link. One DM per person per rule each day.</p></div>
      {connection && !editing && <button className="publish" type="button" disabled={loading || rules.length >= MAX_RULES} onClick={() => { setNotice(''); setEditing(emptyRule()); }}><Icon name="plus" size={15} /> New rule</button>}
    </div>
    {(connectionError || error) && <p className="management-error" role="alert">{connectionError || error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}

    <section className="settings-panel">
      <div className="settings-panel-heading">
        <h3 className="integration-title"><span className="integration-mark" aria-hidden="true"><SocialIcon platform="Instagram" size={14} /></span>Instagram account</h3>
        <p>Needs a professional (creator or business) account. Fanatic only reads comments on your posts and replies to the ones that match a rule.</p>
      </div>
      <ConnectionControls supabase={supabase} provider="instagram" row={connection} loading={connectionLoading} onChange={reload} connectLabel="Connect Instagram" describe={describeInstagram} />
    </section>

    {connection && <>
      <div className="autodm-stats" aria-label="Last 30 days">
        <article className="autodm-stat"><span>DMs sent, 30 days</span><strong>{loading ? '…' : totals.sum.sent}</strong></article>
        <article className="autodm-stat"><span>Waiting to send</span><strong>{loading ? '…' : totals.sum.queued}</strong></article>
        <article className="autodm-stat"><span>Skipped</span><strong>{loading ? '…' : totals.sum.skipped}</strong></article>
        <article className="autodm-stat"><span>Failed</span><strong>{loading ? '…' : totals.sum.failed}</strong></article>
      </div>

      {editing && <RuleEditor supabase={supabase} userId={userId} initial={editing} landingPages={landingPages} onSaved={saved} onCancel={() => setEditing(null)} />}

      <div className="appointment-group"><h3>Rules <span>{rules.length}</span></h3>
        {loading ? <div className="management-loading">Loading rules…</div> : rules.length === 0 ? <div className="management-empty"><p>No rules yet.</p><span>Add a keyword like “link” and the message people get when they comment it.</span></div> : <div className="autodm-rules">
          {rules.map((rule) => {
            const counts = totals.byRule.get(rule.id);
            return <article className={`autodm-rule${rule.enabled ? '' : ' is-off'}`} key={rule.id}>
              <div className="autodm-rule-main">
                <b>{rule.name || `Comments with “${rule.keywords?.[0] || ''}”`}</b>
                <div className="autodm-keywords">{(rule.keywords || []).map((keyword) => <span key={keyword}>{keyword}</span>)}</div>
                <p>{rule.dm_text}</p>
                <span className="integration-meta">{rule.media_id ? (rule.media_label || 'One post') : 'Any post or reel'} · {linkText(rule)}{rule.public_replies?.length ? ` · ${rule.public_replies.length} public ${rule.public_replies.length === 1 ? 'reply' : 'replies'}` : ''}</span>
              </div>
              <div className="autodm-rule-side">
                <button className={`switch${rule.enabled ? ' on' : ''}`} type="button" role="switch" aria-checked={rule.enabled} aria-label={`${rule.enabled ? 'Turn off' : 'Turn on'} rule`} disabled={busy === rule.id} onClick={() => toggleRule(rule)}><i /></button>
                <button className="small-action" type="button" disabled={Boolean(editing)} onClick={() => { setNotice(''); setEditing(ruleToForm(rule)); }}>Edit</button>
                {confirmDelete === rule.id
                  ? <ConfirmInline message="Delete this rule?" confirmLabel="Delete" busy={busy === rule.id} onConfirm={() => deleteRule(rule)} onCancel={() => setConfirmDelete('')} />
                  : <button className="text-button" type="button" onClick={() => setConfirmDelete(rule.id)}>Delete</button>}
              </div>
              {counts && <span className="autodm-rule-counts">Last 30 days: {counts.sent} sent{counts.queued ? `, ${counts.queued} waiting` : ''}{counts.skipped ? `, ${counts.skipped} skipped` : ''}{counts.failed ? <span className="is-bad">, {counts.failed} failed{counts.lastError ? ` (${ERROR_LABELS[counts.lastError] || counts.lastError})` : ''}</span> : ''}</span>}
            </article>;
          })}
        </div>}
        {rules.length >= MAX_RULES && <p className="field-help">You can have up to {MAX_RULES} rules.</p>}
      </div>

      {recentOutcomes.length > 0 && <section className="card">
        <div className="card-heading"><div><h3>Recent activity</h3><p>Matching comments in the last 30 days. Comment text and names aren’t stored.</p></div></div>
        <ul className="autodm-activity">
          {recentOutcomes.map((entry) => <li key={entry.outcome}><span>{OUTCOME_LABELS[entry.outcome] || entry.outcome}<br /><small>Last {relativeTime(entry.lastAt)}</small></span><b>{entry.events}</b></li>)}
        </ul>
      </section>}
    </>}
  </section>;
}
