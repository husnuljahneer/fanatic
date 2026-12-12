// Studio side of memberships: the Members view and the membership block fields.
// Everything is behind FEATURES.memberships (Razorpay Subscriptions must be enabled on the platform account).
import { useEffect, useMemo, useState } from 'react';
import { FEATURES } from './features.js';
import { MEMBERSHIP_PERKS_MAX, MEMBER_CAP_MAX, formatINR, normalizeWebUrl, priceToPaise } from './storefront.js';
import { escapeCsvCell } from './dashboard.js';
import { invokeFunction } from './studio-views.jsx';
import { downloadCsv, loadErrorMessage } from './ui.jsx';
import { Icon } from './icons.jsx';
import './styles/memberships.css';

// For PICKER_GROUPS in studio.jsx: the block type is offered only when the feature is on.
export const MEMBERSHIP_PICKER_TYPES = FEATURES.memberships ? ['membership'] : [];

const SCHEMA_MISSING = new Set(['42703', '42P01', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);
const money = (paise) => formatINR(Math.round(Number(paise) || 0)) || '₹0';
const priceInput = (value) => value.replace(/[^0-9.]/g, '').slice(0, 10);
const dateLabel = (value) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));
  } catch {
    return '';
  }
};

const STATUS_LABELS = {
  authenticated: 'Activating',
  active: 'Active',
  pending: 'Retrying',
  halted: 'Paused',
  cancelled: 'Cancelled',
  completed: 'Ended',
};
const STATUS_FILTERS = [['all', 'All statuses'], ['active', 'Active'], ['pending', 'Retrying payment'], ['halted', 'Paused'], ['cancelled', 'Cancelled'], ['completed', 'Ended']];

function NotSetUp({ title = 'Memberships aren’t set up yet' }) {
  return <div className="management-empty members-not-set-up">
    <span className="members-empty-icon" aria-hidden="true"><Icon name="users" size={20} /></span>
    <p>{title}</p>
    <span>Recurring memberships need Razorpay Subscriptions on Fanatic’s payment account. Once they’re switched on, you can sell monthly or yearly access to a private community from your page.</span>
  </div>;
}

function memberRenewal(member) {
  if (member.status === 'cancelled' || member.status === 'completed') return member.ended_at ? `Ended ${dateLabel(member.ended_at)}` : 'Ended';
  if (member.cancel_at_cycle_end) return member.current_end ? `Ends ${dateLabel(member.current_end)}` : 'Cancelling';
  if (member.status === 'halted') return 'Renewal failed';
  return member.charge_at ? `Renews ${dateLabel(member.charge_at)}` : '';
}

export function formatMembersCsv(members) {
  const rows = [
    ['Name', 'Email', 'Membership', 'Billing', 'Price (INR)', 'Status', 'Member since', 'Renews or ends', 'Paid to date (INR)', 'Marketing consent'],
    ...members.map((member) => [
      member.customer_name,
      member.customer_email,
      member.title,
      member.billing_interval === 'yearly' ? 'Yearly' : 'Monthly',
      (member.amount_paise / 100).toFixed(2),
      member.cancel_at_cycle_end && ['active', 'pending'].includes(member.status) ? 'Cancelling' : STATUS_LABELS[member.status] || member.status,
      member.activated_at || member.created_at,
      member.status === 'cancelled' || member.status === 'completed' ? member.ended_at || '' : member.cancel_at_cycle_end ? member.current_end || '' : member.charge_at || '',
      (Number(member.paid_paise || 0) / 100).toFixed(2),
      member.marketing_consent ? 'Yes' : 'No',
    ]),
  ];
  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

export function MembersView({ supabase, userId, blocks = [] }) {
  const [members, setMembers] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(FEATURES.memberships);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [confirmId, setConfirmId] = useState('');
  const [busyId, setBusyId] = useState('');
  const membershipBlocks = blocks.filter((block) => block.type === 'membership');

  const load = async () => {
    const [statsResult, membersResult] = await Promise.all([
      supabase.rpc('get_creator_membership_stats'),
      supabase.rpc('get_creator_members'),
    ]);
    if (statsResult.error || membersResult.error) {
      setError(loadErrorMessage('members', statsResult.error || membersResult.error));
    } else {
      setError('');
      setStats(Array.isArray(statsResult.data) ? statsResult.data[0] ?? null : statsResult.data);
      setMembers(Array.isArray(membersResult.data) ? membersResult.data : []);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (!FEATURES.memberships) return;
    setLoading(true);
    load().catch((requestError) => {
      setError(loadErrorMessage('members', requestError));
      setLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, userId]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return members.filter((member) => (status === 'all' || member.status === status)
      && (!query || [member.customer_name, member.customer_email, member.title].some((value) => String(value || '').toLowerCase().includes(query))));
  }, [members, search, status]);

  async function cancelMember(member) {
    setBusyId(member.membership_id);
    setError('');
    setNotice('');
    const { data, error: cancelError } = await invokeFunction(supabase, 'cancel-subscription', { membershipId: member.membership_id });
    setBusyId('');
    setConfirmId('');
    if (cancelError) {
      setError(cancelError.message);
      return;
    }
    setNotice(data?.cancelAtCycleEnd && data?.endsAt
      ? `${member.customer_name}’s membership ends on ${dateLabel(data.endsAt)}. They won’t be charged again.`
      : `${member.customer_name}’s membership is cancelled.`);
    load();
  }

  if (!FEATURES.memberships) {
    return <section className="management-page members-page">
      <div className="management-heading"><div><h2>Members</h2><p>Recurring memberships for your community.</p></div></div>
      <NotSetUp />
    </section>;
  }

  const churnBase = Number(stats?.active_at_month_start || 0) + Number(stats?.new_this_month || 0);
  const churnRate = churnBase > 0 ? Math.round((Number(stats?.churned_this_month || 0) / churnBase) * 1000) / 10 : 0;
  const schemaMissing = /missing a recent update/.test(error);

  return <section className="management-page members-page">
    <div className="management-heading">
      <div><h2>Members</h2><p>People paying monthly or yearly for your memberships. Razorpay renews them automatically.</p></div>
      <button className="ghost" type="button" disabled={loading || filtered.length === 0} onClick={() => downloadCsv('fanatic-members.csv', formatMembersCsv(filtered))}>Export CSV</button>
    </div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {stats && !stats.payout_ready && (membershipBlocks.length > 0 || members.length > 0) && <p className="members-warning" role="status"><Icon name="wallet" size={16} />Payouts aren’t active, so new members can’t join and renewals can’t be paid out to you. Finish payout setup in Income.</p>}
    {Number(stats?.failed_transfer_count) > 0 && <p className="members-warning" role="status"><Icon name="help" size={16} />{Number(stats.failed_transfer_count)} payout{Number(stats.failed_transfer_count) === 1 ? '' : 's'} to your bank didn’t go through. Fanatic retries on the member’s next renewal; contact support if this stays.</p>}

    {!schemaMissing && <div className="insight-metrics members-metrics">
      <article className="insight-metric"><span>Active members</span><strong>{loading ? '…' : Number(stats?.active_count || 0) + Number(stats?.pending_count || 0)}</strong><small>{stats ? `${Number(stats.new_this_month)} new this month${Number(stats.pending_count) ? ` · ${Number(stats.pending_count)} retrying` : ''}` : ''}</small></article>
      <article className="insight-metric"><span>Monthly recurring revenue</span><strong>{loading ? '…' : money(stats?.mrr_paise)}</strong><small>{stats ? (Number(stats.cancelling_count) ? `${Number(stats.cancelling_count)} cancelling, not counted` : 'Yearly plans count as 1/12') : ''}</small></article>
      <article className="insight-metric"><span>Churn this month</span><strong>{loading ? '…' : `${churnRate}%`}</strong><small>{stats ? `${Number(stats.churned_this_month)} left${Number(stats.halted_count) ? ` · ${Number(stats.halted_count)} paused` : ''}` : ''}</small></article>
      <article className="insight-metric"><span>Your share, last 30 days</span><strong>{loading ? '…' : money(stats?.creator_30d_paise)}</strong><small>{stats ? `${money(stats.gross_30d_paise)} paid by members` : ''}</small></article>
    </div>}

    <div className="customer-toolbar">
      <label>Search members<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, or membership" /></label>
      <label>Status<select value={status} onChange={(event) => setStatus(event.target.value)}>{STATUS_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <span>{loading ? 'Loading…' : `${filtered.length} ${filtered.length === 1 ? 'member' : 'members'}`}</span>
    </div>

    {loading ? <div className="management-loading">Loading your members…</div>
      : error ? <div className="management-empty"><p>Member data is unavailable.</p><span>{schemaMissing ? 'Apply the memberships migration, then reload.' : 'Try again after the connection is restored.'}</span></div>
        : members.length === 0 ? <div className="management-empty"><p>No members yet.</p><span>{membershipBlocks.length ? 'Share your page. People who join appear here.' : 'Add a Membership block to your page, set a monthly price, and publish.'}</span></div>
          : filtered.length === 0 ? <div className="management-empty"><p>No matching members.</p><span>Try another name, email, or status.</span></div>
            : <div className="appointment-list members-list" role="list">{filtered.map((member) => {
              const cancellable = !member.cancel_at_cycle_end && ['authenticated', 'active', 'pending', 'halted'].includes(member.status);
              const label = member.cancel_at_cycle_end && ['active', 'pending'].includes(member.status) ? 'Cancelling' : STATUS_LABELS[member.status] || member.status;
              return <article className="appointment-row member-row" role="listitem" key={member.membership_id}>
                <div className="appointment-person">
                  <b>{member.erased ? 'Erased member' : member.customer_name}</b>
                  {member.erased ? <span className="member-erased">Details deleted at the member’s request</span> : <a href={`mailto:${encodeURIComponent(member.customer_email)}`}>{member.customer_email}</a>}
                  <p>{member.title} · {money(member.amount_paise)}/{member.billing_interval === 'yearly' ? 'year' : 'month'}{member.transfer_issue ? ' · payout to you pending' : ''}</p>
                </div>
                <div className="member-dates"><span>{memberRenewal(member)}</span><small>Since {dateLabel(member.activated_at || member.created_at)} · {money(member.paid_paise)} paid</small></div>
                <div className="appointment-actions">
                  <span className={`member-status status-${member.cancel_at_cycle_end && ['active', 'pending'].includes(member.status) ? 'cancelling' : member.status}`}>{label}</span>
                  {cancellable && (confirmId === member.membership_id
                    ? <span className="confirm-inline" role="group" aria-label="Confirm cancellation">
                        <span>{member.status === 'active' ? 'Cancel at the end of their paid period?' : 'Cancel now? Billing stops right away.'}</span>
                        <button className="danger" type="button" disabled={busyId === member.membership_id} onClick={() => cancelMember(member)}>{busyId === member.membership_id ? 'Working…' : 'Cancel membership'}</button>
                        <button className="text-button" type="button" disabled={busyId === member.membership_id} onClick={() => setConfirmId('')}>Keep</button>
                      </span>
                    : <button className="small-action" type="button" onClick={() => setConfirmId(member.membership_id)}>Cancel</button>)}
                </div>
              </article>;
            })}</div>}
    <p className="customer-privacy-note">Members also appear in Contacts. Members cancel and see their receipts from the link in their welcome email. Refunds for membership payments aren’t available in Fanatic yet; contact support.</p>
  </section>;
}

// Block editor fields for type "membership". Rendered by BlockEditor in studio.jsx.
// `media` is an optional cover image input (ImageInput from studio.jsx), passed in to avoid an import cycle.
export function MembershipBlockFields({ block, onChange, supabase, payoutsActive = true, onGoToIncome, media = null }) {
  const [schemaReady, setSchemaReady] = useState(true);

  // Memberships are always paid: this keeps offer cards and pricing consistent.
  useEffect(() => {
    if (FEATURES.memberships && block.access !== 'paid') onChange({ access: 'paid' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.id]);

  // Without the migration the community link would not be kept private on publish: don't offer the field.
  useEffect(() => {
    if (!FEATURES.memberships || !supabase) return undefined;
    let active = true;
    supabase.rpc('get_creator_membership_stats').then(({ error }) => {
      if (active) setSchemaReady(!SCHEMA_MISSING.has(error?.code));
    });
    return () => { active = false; };
  }, [supabase]);

  if (!FEATURES.memberships) {
    return <section className="membership-editor"><p className="management-notice">Memberships aren’t set up yet, so visitors can’t join this one. Hide it for now, or remove it.</p></section>;
  }
  if (!schemaReady) {
    return <section className="membership-editor"><p className="management-error">Memberships need a database update before you can use them. Apply the pending files in supabase/migrations, then reload.</p></section>;
  }

  const monthly = priceToPaise(block.price);
  const yearlyText = String(block.yearlyPrice || '').trim();
  const yearly = priceToPaise(yearlyText);
  const yearlySaving = monthly && yearly ? Math.round((1 - yearly / (monthly * 12)) * 100) : 0;
  const perkLines = String(block.points || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const community = String(block.communityUrl || '').trim();
  const communityInvalid = Boolean(community) && (!/^https:\/\//i.test(community) || !normalizeWebUrl(community));
  const cap = String(block.memberCap ?? '');

  return <section className="membership-editor access-editor">
    <div className="editor-panel-heading"><div><h3>Membership</h3><span>Members pay by UPI Autopay or card through Razorpay. It renews until they cancel.</span></div></div>
    <div className="form-grid">
      <label>Monthly price<div className="input-affix"><span>₹</span><input inputMode="decimal" placeholder="199" value={block.price || ''} onChange={(event) => onChange({ price: priceInput(event.target.value) })} /></div></label>
      <label>Yearly price (optional)<div className="input-affix"><span>₹</span><input inputMode="decimal" placeholder={monthly ? String(Math.round((monthly * 10) / 100)) : '1999'} aria-invalid={Boolean(yearlyText) && !yearly} value={block.yearlyPrice || ''} onChange={(event) => onChange({ yearlyPrice: priceInput(event.target.value) })} /></div>
        <small className={yearlyText && !yearly ? 'field-error' : 'field-help'}>{yearlyText && !yearly ? 'Enter a price of at least ₹1.' : yearlySaving >= 5 ? `Members save ${yearlySaving}% by paying yearly.` : 'Leave empty to offer monthly only.'}</small>
      </label>
    </div>
    {!payoutsActive && <p className="management-error">Memberships need active payouts before you can publish. {onGoToIncome && <button className="text-button" type="button" onClick={onGoToIncome}>Set up payouts</button>}</p>}
    <label>Perks<textarea rows="4" maxLength={700} placeholder={'One per line, up to eight\nWeekly live Q&A\nPrivate Telegram group'} value={block.points || ''} onChange={(event) => onChange({ points: event.target.value })} />
      <small className={perkLines.length > MEMBERSHIP_PERKS_MAX ? 'field-error' : 'field-help'}>{perkLines.length} of {MEMBERSHIP_PERKS_MAX} perks. Shown in the join window and on the member page.</small>
    </label>
    <label>Private community link<input type="url" placeholder="https://t.me/+… or https://chat.whatsapp.com/…" aria-invalid={communityInvalid} value={block.communityUrl || ''} onChange={(event) => onChange({ communityUrl: event.target.value })} />
      <small className={communityInvalid ? 'field-error' : 'field-help'}>{communityInvalid ? 'Use a full https:// link.' : 'Telegram, WhatsApp, Discord, or any https link. Only active members see it, on their member page. Changes apply when you publish.'}</small>
    </label>
    <label>Member limit (optional)<input type="number" min="1" max={MEMBER_CAP_MAX} step="1" placeholder="No limit" value={cap === '0' ? '' : cap} onChange={(event) => onChange({ memberCap: event.target.value === '' ? '' : Math.max(0, Math.min(MEMBER_CAP_MAX, Math.floor(Number(event.target.value) || 0))) })} />
      <small className="field-help">When it’s full, the join button tells visitors to check back later.</small>
    </label>
    {media}
    <p>Fanatic’s fee is deducted from each payment and your share settles to your bank. Members cancel from their member page and keep access until the end of the period they paid for.</p>
  </section>;
}
