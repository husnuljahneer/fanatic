import { useCallback, useEffect, useMemo, useState } from 'react';
import { FEATURES } from './features.js';
import { Icon } from './icons.jsx';
import { loadErrorMessage } from './ui.jsx';
// The same pure renderer email-dispatch uses, so the preview is exactly what gets sent.
import { renderEmail } from '../supabase/functions/_shared/email-templates.ts';
import './styles/email.css';

const SUBJECT_MAX = 150;
const BODY_MAX = 20000;

const STATUS_LABELS = {
  draft: ['Draft', 'is-draft'],
  queued: ['Queued', 'is-info'],
  sending: ['Sending', 'is-info'],
  sent: ['Sent', 'is-live'],
  cancelled: ['Cancelled', 'is-muted'],
};

const SERVICE_STATES = {
  ready: ['Sending is on', 'is-live', ''],
  not_configured: ['Email isn’t set up yet', 'is-draft', 'Emails are saved but not sent until email is set up for Fanatic. Confirmations still show on screen and on each customer’s manage page.'],
  stalled: ['Sending is paused', 'is-draft', 'The sender hasn’t run in the last 15 minutes. Emails are waiting and go out when it’s back.'],
};

const dateTime = (value) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
  } catch {
    return '';
  }
};

const count = (value) => new Intl.NumberFormat('en-IN').format(Number(value) || 0);
const plural = (value, one, many = `${one}s`) => `${count(value)} ${Number(value) === 1 ? one : many}`;

// Errors raised on purpose by the email RPCs (P0001) are written for creators; everything else is generic.
function actionMessage(error, fallback) {
  if (!error) return '';
  if (error.code === 'P0001' && error.message) return error.message;
  return loadErrorMessage('email', error).replace(/^Couldn’t load email\. /, `${fallback} `);
}

function NotSetUp({ compact = false }) {
  return <div className={`email-not-set-up ${compact ? 'compact' : ''}`} role="status">
    <span className="card-chip" aria-hidden="true"><Icon name="mail" size={15} /></span>
    <div>
      <b>Email isn’t set up yet</b>
      <p>When it is, customers get confirmations, receipts and reminders by email, you get sale and booking alerts, and you can email people who agreed to get updates.</p>
    </div>
  </div>;
}

function ServiceBanner({ service }) {
  const [label, tone, detail] = SERVICE_STATES[service?.state] || SERVICE_STATES.not_configured;
  if (service?.state === 'ready') return null;
  return <div className="email-service-banner" role="status"><span className={`status-pill ${tone}`}>{label}</span>{detail && <span>{detail}</span>}</div>;
}

function ConfirmInline({ message, confirmLabel, busy, onConfirm, onCancel, danger = false }) {
  return <span className="confirm-inline" role="group" aria-label="Confirm action">
    <span>{message}</span>
    <button className={danger ? 'danger' : 'publish'} type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : confirmLabel}</button>
    <button className="text-button" type="button" disabled={busy} onClick={onCancel}>Keep</button>
  </span>;
}

// ---------------------------------------------------------------------------
// Broadcasts
// ---------------------------------------------------------------------------

export function BroadcastsView(props) {
  if (!FEATURES.email) {
    return <section className="management-page email-page">
      <div className="management-heading"><div><h2>Broadcasts</h2><p>Email people who agreed to get updates from you.</p></div></div>
      <NotSetUp />
    </section>;
  }
  return <BroadcastsManager {...props} />;
}

const audienceLabel = (tag, audiences) => {
  const match = audiences.find((item) => (item.tag ?? null) === (tag ?? null));
  const size = match ? ` (${count(match.recipient_count)})` : '';
  return tag ? `Tagged “${tag}”${size}` : `Everyone who agreed to updates${size}`;
};

function BroadcastsManager({ supabase, userId }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [settings, setSettings] = useState(null);
  const [profile, setProfile] = useState(null);
  const [broadcasts, setBroadcasts] = useState([]);
  const [audiences, setAudiences] = useState([]);
  const [editing, setEditing] = useState(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoadError('');
    const [settingsResult, listResult, audienceResult, profileResult] = await Promise.all([
      supabase.rpc('get_email_settings'),
      supabase.from('email_broadcasts')
        .select('id,subject,body,audience_tag,status,recipient_count,sent_count,failed_count,skipped_count,created_at,queued_at,sent_at')
        .eq('creator_id', userId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase.rpc('get_broadcast_audiences'),
      supabase.from('creator_storefronts').select('display_name,handle,published').eq('id', userId).maybeSingle(),
    ]);
    const failed = [settingsResult, listResult, audienceResult].find((result) => result.error);
    if (failed) setLoadError(loadErrorMessage('broadcasts', failed.error));
    else {
      setSettings(settingsResult.data || null);
      setBroadcasts(Array.isArray(listResult.data) ? listResult.data : []);
      setAudiences(Array.isArray(audienceResult.data) ? audienceResult.data : []);
    }
    if (!profileResult.error) setProfile(profileResult.data || null);
    setLoading(false);
  }, [supabase, userId]);

  useEffect(() => {
    setLoading(true);
    load().catch((requestError) => {
      setLoadError(loadErrorMessage('broadcasts', requestError));
      setLoading(false);
    });
  }, [load]);

  const ready = settings?.service?.state === 'ready';
  const emailConfirmed = settings?.account_email?.confirmed !== false;
  const leftToday = settings?.limits?.broadcasts_left_today ?? 0;
  const maxRecipients = settings?.limits?.max_recipients ?? 5000;
  const selectedAudience = editing ? audiences.find((item) => (item.tag ?? null) === (editing.audience_tag || null)) : null;
  const recipients = selectedAudience?.recipient_count ?? 0;
  const dirty = Boolean(editing) && JSON.stringify([editing.subject, editing.body, editing.audience_tag || null]) !== savedSnapshot;

  const sendBlocker = !ready ? 'Email sending isn’t set up yet.'
    : !emailConfirmed ? 'Confirm your account email address first (Settings → Email address).'
      : profile && !profile.published ? 'Publish your page first.'
        : leftToday <= 0 ? 'You’ve sent 2 broadcasts in the last 24 hours. Try again later.'
          : recipients === 0 ? 'Nobody in this audience has agreed to get updates yet.'
            : recipients > maxRecipients ? `Broadcasts can go to up to ${count(maxRecipients)} people for now. Pick a tag.`
              : '';

  function startEditing(broadcast) {
    const draft = { id: broadcast?.status === 'draft' ? broadcast.id : null, subject: broadcast?.subject || '', body: broadcast?.body || '', audience_tag: broadcast?.audience_tag || '' };
    setEditing(draft);
    setSavedSnapshot(draft.id ? JSON.stringify([draft.subject, draft.body, draft.audience_tag || null]) : '');
    setPreview(false);
    setConfirm(null);
    setError('');
    setNotice('');
  }

  async function run(key, action) {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      return await action();
    } finally {
      setBusy('');
    }
  }

  // Saves the draft and returns its id (or null with the error shown).
  async function saveDraft() {
    if (!editing.subject.trim() || !editing.body.trim()) {
      setError('Add a subject and a message.');
      return null;
    }
    const { data, error: saveError } = await supabase.rpc('save_email_broadcast', {
      p_id: editing.id,
      p_subject: editing.subject,
      p_body: editing.body,
      p_audience_tag: editing.audience_tag || null,
    });
    if (saveError) {
      setError(actionMessage(saveError, 'Couldn’t save the draft.'));
      return null;
    }
    const row = Array.isArray(data) ? data[0] : data;
    setEditing((current) => ({ ...current, id: row.id }));
    setSavedSnapshot(JSON.stringify([row.subject, row.body, row.audience_tag || null]));
    setBroadcasts((current) => [row, ...current.filter((item) => item.id !== row.id)]);
    return row.id;
  }

  const onSave = () => run('save', async () => {
    if (await saveDraft()) setNotice('Draft saved.');
  });

  const onTest = () => run('test', async () => {
    const id = await saveDraft();
    if (!id) return;
    const { error: testError } = await supabase.rpc('send_email_broadcast_test', { p_id: id });
    if (testError) setError(actionMessage(testError, 'Couldn’t send the test.'));
    else setNotice('Test queued. It goes to your account email within a minute or two.');
  });

  const onSend = () => run('send', async () => {
    const id = await saveDraft();
    if (!id) return;
    const { data, error: queueError } = await supabase.rpc('queue_email_broadcast', { p_id: id });
    setConfirm(null);
    if (queueError) {
      setError(actionMessage(queueError, 'Couldn’t send the broadcast.'));
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    setEditing(null);
    setNotice(`Sending to ${plural(row?.recipient_count, 'person', 'people')}. It can take a while for large lists.`);
    await load();
  });

  const onCancel = (broadcast) => run(`cancel:${broadcast.id}`, async () => {
    const { error: cancelError } = await supabase.rpc('cancel_email_broadcast', { p_id: broadcast.id });
    setConfirm(null);
    if (cancelError) setError(actionMessage(cancelError, 'Couldn’t cancel the broadcast.'));
    else {
      setNotice('Cancelled. Emails already sent can’t be recalled.');
      await load();
    }
  });

  const onDelete = (broadcast) => run(`delete:${broadcast.id}`, async () => {
    const { error: deleteError } = await supabase.rpc('delete_email_broadcast', { p_id: broadcast.id });
    setConfirm(null);
    if (deleteError) setError(actionMessage(deleteError, 'Couldn’t delete the draft.'));
    else {
      setBroadcasts((current) => current.filter((item) => item.id !== broadcast.id));
      if (editing?.id === broadcast.id) setEditing(null);
      setNotice('Draft deleted.');
    }
  });

  const previewHtml = useMemo(() => {
    if (!preview || !editing) return '';
    try {
      const origin = window.location.origin;
      const { html } = renderEmail(
        { id: 'preview', creator_id: userId, kind: 'broadcast', to_email: 'you@example.com', payload: { broadcast_id: 'preview' }, created_at: new Date(0).toISOString() },
        {
          appUrl: origin,
          fromAddress: 'hello@example.com',
          creator: { display_name: profile?.display_name || 'You', handle: profile?.handle || null, timezone: null, email: null, reply_to_enabled: false },
          broadcast: { subject: editing.subject, body: editing.body },
          unsubscribe: { pageUrl: `${origin}/privacy`, oneClickUrl: `${origin}/privacy` },
        },
      );
      // Links open in a new tab instead of inside the preview frame.
      return html.replace('<head>', '<head><base target="_blank">');
    } catch {
      return '';
    }
  }, [preview, editing, profile, userId]);

  return <section className="management-page email-page">
    <div className="management-heading">
      <div><h2>Broadcasts</h2><p>Email people who agreed to get updates from you. Each email has an unsubscribe link.</p></div>
      {!editing && <button className="publish" type="button" onClick={() => startEditing(null)} disabled={loading || Boolean(loadError)}><Icon name="plus" size={15} />New broadcast</button>}
    </div>
    {settings && <ServiceBanner service={settings.service} />}
    {loadError && <p className="management-error" role="alert">{loadError} <button className="text-button" type="button" onClick={() => { setLoading(true); load(); }}>Try again</button></p>}
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}

    {editing && <section className="card email-composer" aria-label={editing.id ? 'Edit broadcast draft' : 'New broadcast'}>
      <div className="email-composer-head">
        <h3>{editing.id ? 'Edit draft' : 'New broadcast'}</h3>
        <button className="text-button" type="button" onClick={() => setEditing(null)} disabled={Boolean(busy)}>{dirty ? 'Discard changes' : 'Close'}</button>
      </div>
      <label>Send to
        <select value={editing.audience_tag || ''} onChange={(event) => setEditing({ ...editing, audience_tag: event.target.value })}>
          {(audiences.length ? audiences : [{ tag: null, recipient_count: 0 }]).map((item) => <option key={item.tag ?? '*'} value={item.tag ?? ''}>{audienceLabel(item.tag, audiences)}</option>)}
        </select>
      </label>
      <p className="settings-help">{plural(recipients, 'person', 'people')} will get this. Only contacts who agreed to updates and haven’t unsubscribed are included. Add tags in Contacts.</p>
      <label>Subject
        <input value={editing.subject} maxLength={SUBJECT_MAX} onChange={(event) => setEditing({ ...editing, subject: event.target.value })} placeholder="New workshop dates are out" />
        <span className="email-counter">{editing.subject.length}/{SUBJECT_MAX}</span>
      </label>
      <label>Message
        <textarea rows={12} value={editing.body} maxLength={BODY_MAX} onChange={(event) => setEditing({ ...editing, body: event.target.value })} placeholder={'Hi everyone,\n\nWrite your update here. Links like https://example.com become clickable.'} />
        <span className="email-counter">{count(editing.body.length)}/{count(BODY_MAX)}</span>
      </label>
      <p className="settings-help">Plain text. Leave a blank line between paragraphs. Replies go to your account email if you allow it in Settings.</p>
      <div className="email-composer-actions">
        <button className="ghost" type="button" disabled={Boolean(busy)} onClick={onSave}>{busy === 'save' ? 'Saving…' : 'Save draft'}</button>
        <button className="ghost" type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}><Icon name="eye" size={15} />{preview ? 'Hide preview' : 'Preview'}</button>
        <button className="ghost" type="button" disabled={Boolean(busy) || !ready} title={ready ? '' : 'Email sending isn’t set up yet.'} onClick={onTest}>{busy === 'test' ? 'Sending…' : 'Send test to me'}</button>
        {confirm?.type === 'send'
          ? <ConfirmInline message={`Send to ${plural(recipients, 'person', 'people')} now? You can’t edit it afterwards.`} confirmLabel="Send now" busy={busy === 'send'} onConfirm={onSend} onCancel={() => setConfirm(null)} />
          : <button className="publish" type="button" disabled={Boolean(busy) || Boolean(sendBlocker)} onClick={() => setConfirm({ type: 'send' })}><Icon name="mail" size={15} />Send…</button>}
      </div>
      {sendBlocker && <p className="settings-help email-blocker">{sendBlocker}</p>}
      {preview && (previewHtml
        ? <iframe className="email-preview-frame" title="Email preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={previewHtml} />
        : <p className="settings-help">Add a subject and a message to see the preview.</p>)}
    </section>}

    {loading ? <div className="management-loading">Loading broadcasts…</div>
      : loadError ? null
        : broadcasts.length === 0 && !editing ? <div className="management-empty">
          <p>No broadcasts yet</p>
          <span>Write to everyone who agreed to get updates from your downloads, webinars and purchases, or to a tag.</span>
          <button className="small-action" type="button" onClick={() => startEditing(null)}><Icon name="plus" size={14} />New broadcast</button>
        </div>
          : <ul className="email-broadcast-list">
            {broadcasts.map((broadcast) => {
              const [label, tone] = STATUS_LABELS[broadcast.status] || [broadcast.status, ''];
              const active = broadcast.status === 'queued' || broadcast.status === 'sending';
              return <li key={broadcast.id} className="email-broadcast-row">
                <div className="email-broadcast-main">
                  <b>{broadcast.subject}</b>
                  <span>{broadcast.audience_tag ? `Tagged “${broadcast.audience_tag}”` : 'Everyone who agreed to updates'} · {broadcast.status === 'draft' ? `Saved ${dateTime(broadcast.created_at)}` : `Sent ${dateTime(broadcast.queued_at)}`}</span>
                </div>
                <div className="email-broadcast-stats">
                  <span className={`status-pill ${tone}`}>{label}</span>
                  {broadcast.status !== 'draft' && <span>{count(broadcast.sent_count)} of {count(broadcast.recipient_count)} delivered{broadcast.failed_count ? ` · ${count(broadcast.failed_count)} failed` : ''}{broadcast.skipped_count ? ` · ${count(broadcast.skipped_count)} skipped` : ''}</span>}
                </div>
                <div className="email-broadcast-actions">
                  {confirm?.id === broadcast.id
                    ? <ConfirmInline danger message={confirm.type === 'cancel' ? 'Stop sending? People who already got it keep it.' : 'Delete this draft?'} confirmLabel={confirm.type === 'cancel' ? 'Stop sending' : 'Delete'} busy={busy === `${confirm.type}:${broadcast.id}`} onConfirm={() => (confirm.type === 'cancel' ? onCancel(broadcast) : onDelete(broadcast))} onCancel={() => setConfirm(null)} />
                    : <>
                      {broadcast.status === 'draft' && <button className="text-button" type="button" disabled={Boolean(busy)} onClick={() => startEditing(broadcast)}>Edit</button>}
                      {broadcast.status !== 'draft' && <button className="text-button" type="button" disabled={Boolean(busy)} onClick={() => startEditing({ ...broadcast, status: 'copy' })}>Copy to new draft</button>}
                      {active && <button className="text-button" type="button" disabled={Boolean(busy)} onClick={() => setConfirm({ id: broadcast.id, type: 'cancel' })}>Stop sending</button>}
                      {broadcast.status === 'draft' && <button className="remove-link" type="button" disabled={Boolean(busy)} onClick={() => setConfirm({ id: broadcast.id, type: 'delete' })}>Delete</button>}
                    </>}
                </div>
              </li>;
            })}
          </ul>}
    {settings && <p className="customer-privacy-note">You can send {plural(settings.limits?.broadcasts_per_day ?? 2, 'broadcast')} a day, to up to {count(maxRecipients)} people each. {settings.suppressed_count ? `${plural(settings.suppressed_count, 'person has', 'people have')} unsubscribed and won’t receive them.` : ''}</p>}
  </section>;
}

// ---------------------------------------------------------------------------
// Settings → Email
// ---------------------------------------------------------------------------

const CREATOR_TOGGLES = [
  ['notify_new_sale', 'New sale', 'When someone buys a paid offer.'],
  ['notify_new_booking', 'New booking', 'When someone books a call, and when a customer cancels.'],
  ['notify_new_lead', 'New signup', 'When someone signs up for a download or registers for a webinar.'],
];
const CUSTOMER_TOGGLES = [
  ['customer_reminders', 'Reminders', 'Remind customers a day and an hour before calls and webinars.'],
  ['customer_join_links', 'Meeting links in emails', 'Put the join link in confirmations and reminders. Off: customers open their manage page to get it.'],
  ['customer_reply_to', 'Let customers reply', 'Replies to customer emails and broadcasts go to your account email.'],
];

function ToggleRow({ id, label, detail, checked, disabled, onChange }) {
  return <div className="email-toggle-row">
    <div><b id={`${id}-label`}>{label}</b><span id={`${id}-detail`}>{detail}</span></div>
    <button className={`switch ${checked ? 'on' : ''}`} type="button" role="switch" aria-checked={checked} aria-labelledby={`${id}-label`} aria-describedby={`${id}-detail`} disabled={disabled} onClick={() => onChange(!checked)}><i /></button>
  </div>;
}

export function EmailSettingsPanel({ supabase, userId }) {
  if (!FEATURES.email) {
    return <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Email</h3><p>Confirmations, reminders and your alerts.</p></div>
      <div className="settings-form"><NotSetUp compact /></div>
    </section>;
  }
  return <EmailSettingsForm supabase={supabase} userId={userId} />;
}

function EmailSettingsForm({ supabase, userId }) {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    supabase.rpc('get_email_settings').then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(loadErrorMessage('email settings', readError));
      else setSettings(data || null);
      setLoading(false);
    }, (requestError) => {
      if (!active) return;
      setError(loadErrorMessage('email settings', requestError));
      setLoading(false);
    });
    return () => { active = false; };
  }, [supabase, userId]);

  async function toggle(key, value) {
    const previous = settings;
    setSettings({ ...settings, preferences: { ...settings.preferences, [key]: value } });
    setBusy(key);
    setError('');
    setNotice('');
    const { data, error: saveError } = await supabase.rpc('update_email_preferences', { p_preferences: { [key]: value } });
    setBusy('');
    if (saveError) {
      setSettings(previous);
      setError(actionMessage(saveError, 'Couldn’t save that setting.'));
    } else if (data) {
      setSettings(data);
    }
  }

  async function sendTest() {
    setBusy('test');
    setError('');
    setNotice('');
    const { error: testError } = await supabase.rpc('send_test_email');
    setBusy('');
    if (testError) setError(actionMessage(testError, 'Couldn’t send the test.'));
    else setNotice('Test queued. Check your account email in a minute or two.');
  }

  const service = settings?.service;
  const [stateLabel, stateTone, stateDetail] = SERVICE_STATES[service?.state] || SERVICE_STATES.not_configured;
  const delivery = settings?.delivery || {};
  const prefs = settings?.preferences || {};

  return <section className="settings-panel email-settings">
    <div className="settings-panel-heading"><h3>Email</h3><p>Choose the alerts you get and what customers receive. Confirmations and receipts always go to customers.</p></div>
    <div className="settings-form">
      {loading ? <div className="management-loading">Loading email settings…</div> : !settings ? (error && <p className="settings-error" role="alert">{error}</p>) : <>
        <div className="email-service-state">
          <span className={`status-pill ${stateTone}`}>{stateLabel}</span>
          {stateDetail && <p className="settings-help">{stateDetail}</p>}
          {settings.account_email?.confirmed === false && <p className="settings-help">Confirm your account email address to get alerts and send broadcasts.</p>}
        </div>
        <fieldset className="email-toggles">
          <legend>Email me about</legend>
          {CREATOR_TOGGLES.map(([key, label, detail]) => <ToggleRow key={key} id={`email-${key}`} label={label} detail={detail} checked={prefs[key] !== false} disabled={Boolean(busy)} onChange={(value) => toggle(key, value)} />)}
        </fieldset>
        <fieldset className="email-toggles">
          <legend>Customer emails</legend>
          {CUSTOMER_TOGGLES.map(([key, label, detail]) => <ToggleRow key={key} id={`email-${key}`} label={label} detail={detail} checked={prefs[key] !== false} disabled={Boolean(busy)} onChange={(value) => toggle(key, value)} />)}
        </fieldset>
        <dl className="email-delivery" aria-label="Delivery in the last 30 days">
          <div><dt>Last sent</dt><dd>{delivery.last_sent_at ? dateTime(delivery.last_sent_at) : '—'}</dd></div>
          <div><dt>Sent (30 days)</dt><dd>{count(delivery.sent_30d)}</dd></div>
          <div><dt>Failed</dt><dd>{count(delivery.failed_30d)}{delivery.last_failed_at ? <small>Last {dateTime(delivery.last_failed_at)}</small> : null}</dd></div>
          <div><dt>Waiting</dt><dd>{count(delivery.waiting)}</dd></div>
          <div><dt>Unsubscribed</dt><dd>{count(settings.suppressed_count)}</dd></div>
        </dl>
        <div className="settings-actions">
          <button className="ghost" type="button" disabled={Boolean(busy) || service?.state !== 'ready'} onClick={sendTest}>{busy === 'test' ? 'Sending…' : 'Send a test email to me'}</button>
        </div>
        {error && <p className="settings-error" role="alert">{error}</p>}
        {notice && <p className="settings-notice" role="status">{notice}</p>}
      </>}
    </div>
  </section>;
}
