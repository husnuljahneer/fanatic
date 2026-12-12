// Visitor side of memberships: the join dialog (Razorpay Checkout with a subscription) and the member page
// at /ms/<token>. The server decides the price, the status and whether the community link is shown.
import { useEffect, useState } from 'react';
import { formatINR, membershipPerks, normalizeWebUrl, priceToPaise } from './storefront.js';
import { getAnalyticsSource } from './storefront-view.jsx';
import { CheckoutCancelled, loadRazorpay } from './checkout.js';
import { LoadingScreen, copyText, useDialog, usePageMeta } from './ui.jsx';
import { Icon, Logo } from './icons.jsx';
import './styles/memberships.css';

export const memberPageUrl = (token) => `${window.location.origin}/ms/${token}`;

// Same policy as friendlyError in public.jsx: intentional messages pass through, internals don't.
const INTERNAL_CODES = /^(42|PGRST|08|53|57|XX)/;
function friendly(error, fallback = 'Something went wrong on our side. Please try again in a moment.') {
  if (!error) return fallback;
  if (error.code && error.code !== 'P0001' && INTERNAL_CODES.test(error.code)) return fallback;
  if (error.status >= 500 && !error.message) return fallback;
  return error.message || fallback;
}

const money = (paise) => formatINR(Number(paise) || 0) || '₹0';
const per = (interval) => (interval === 'yearly' ? 'year' : 'month');
const formatDate = (value, options = { day: 'numeric', month: 'short', year: 'numeric' }) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', options).format(new Date(value));
  } catch {
    return '';
  }
};

// Starts the subscription on the server, opens Razorpay Checkout for it, then confirms the signature.
export async function joinMembership(client, request, { themeColor } = {}) {
  const { data: start, error: startError } = await client.functions.invoke('create-subscription', { body: request });
  if (startError) throw new Error(startError.status === 404 ? 'Memberships aren’t set up yet.' : startError.message);
  if (!start?.subscriptionId || !start?.keyId) throw new Error('Checkout could not start. Please try again.');

  const Razorpay = await loadRazorpay();
  const payment = await new Promise((resolve, reject) => {
    let lastFailure = '';
    const checkout = new Razorpay({
      key: start.keyId,
      subscription_id: start.subscriptionId,
      name: start.creatorName || 'Fanatic',
      description: `${start.title} · billed ${start.interval === 'yearly' ? 'yearly' : 'monthly'}`,
      prefill: { name: request.name, email: request.email, contact: request.phone || undefined },
      notes: { fanatic_membership: start.membershipId },
      theme: themeColor ? { color: themeColor } : undefined,
      retry: { enabled: true },
      modal: {
        ondismiss: () => reject(new CheckoutCancelled(lastFailure ? `Payment failed: ${lastFailure}` : 'Payment was cancelled.')),
      },
      handler: resolve,
    });
    checkout.on('payment.failed', (response) => {
      lastFailure = response?.error?.description || 'the payment was declined';
    });
    checkout.open();
  });

  const { data: confirmed, error: confirmError } = await client.functions.invoke('create-subscription', {
    body: {
      action: 'confirm',
      membershipId: start.membershipId,
      razorpayPaymentId: payment.razorpay_payment_id,
      razorpaySubscriptionId: payment.razorpay_subscription_id,
      razorpaySignature: payment.razorpay_signature,
    },
  });
  if (confirmError) {
    throw new Error(`${confirmError.message} If you were charged, keep your payment ID ${payment.razorpay_payment_id}; your membership is confirmed automatically once Razorpay reports it.`);
  }
  return { ...confirmed, paymentId: payment.razorpay_payment_id, amount: start.amount, interval: start.interval };
}

function DialogShell({ labelledBy, onClose, children }) {
  const ref = useDialog(onClose);
  return <div className="booking-backdrop" onClick={onClose}>
    <section ref={ref} className="booking-dialog membership-dialog" role="dialog" aria-modal="true" aria-labelledby={labelledBy} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grabber" aria-hidden="true" />
      <button className="booking-close" type="button" aria-label="Close membership dialog" onClick={onClose}><Icon name="x" size={18} /></button>
      {children}
    </section>
  </div>;
}

function MemberLinkNote({ token }) {
  const [copied, setCopied] = useState(false);
  const url = memberPageUrl(token);
  return <div className="manage-link-note">
    <p>Your <b>member page</b> has the community link, your receipts, and the cancel button. Save it: anyone with the link can manage this membership.</p>
    <div><a href={url} target="_blank" rel="noopener noreferrer">Open my member page</a><button type="button" onClick={async () => { setCopied(await copyText(url)); setTimeout(() => setCopied(false), 2000); }}>{copied ? 'Copied' : 'Copy link'}</button></div>
  </div>;
}

function PerkList({ perks }) {
  if (!perks.length) return null;
  return <ul className="ms-perks">{perks.map((perk) => <li key={perk}><Icon name="check" size={14} strokeWidth={2.4} />{perk}</li>)}</ul>;
}

export function MembershipDialog({ supabase, handle, block, creatorName, themeColor, onClose }) {
  const monthly = priceToPaise(block.price);
  const yearly = priceToPaise(block.yearlyPrice);
  const hasYearly = Boolean(yearly && yearly >= 100);
  const saving = hasYearly && monthly ? Math.round((1 - yearly / (monthly * 12)) * 100) : 0;
  const [billing, setBilling] = useState('monthly');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [joined, setJoined] = useState(null);
  const perks = membershipPerks(block.points);
  const amount = billing === 'yearly' ? yearly : monthly;
  const priceLabel = amount ? `${money(amount)}/${per(billing)}` : '';

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await joinMembership(supabase, {
        handle,
        blockId: block.id,
        interval: billing,
        name: String(form.get('customer_name') || ''),
        email: String(form.get('customer_email') || ''),
        phone: String(form.get('customer_phone') || ''),
        marketingConsent: form.get('marketing_consent') === 'on',
        source: getAnalyticsSource(),
      }, { themeColor });
      let member = null;
      if (result?.manageToken) {
        const { data } = await supabase.rpc('get_membership_by_token', { p_token: result.manageToken });
        member = Array.isArray(data) ? data[0] ?? null : data;
      }
      setJoined({ token: result?.manageToken || '', paymentId: result.paymentId, member });
    } catch (joinError) {
      setError(joinError instanceof CheckoutCancelled ? joinError.message : friendly(joinError));
    } finally {
      setBusy(false);
    }
  }

  if (joined) {
    const communityUrl = normalizeWebUrl(joined.member?.community_url);
    const active = Boolean(joined.member?.has_access);
    return <DialogShell labelledBy="membership-title" onClose={onClose}>
      <div className="booking-confirmation">
        <span className="confirm-badge" aria-hidden="true"><Icon name="check" size={26} strokeWidth={2.5} /></span>
        <span className="booking-eyebrow">{active ? 'Membership active' : 'Payment received'}</span>
        <h2 id="membership-title">Welcome to {block.title}</h2>
        <p>{active
          ? `You’re a member of ${creatorName}’s ${block.title}. It renews automatically; cancel anytime from your member page.`
          : 'Razorpay is confirming your first payment. Your member page shows the community link as soon as it’s done, usually within a minute.'}</p>
        {communityUrl && <a className="booking-submit" href={communityUrl} target="_blank" rel="noopener noreferrer">Join the community</a>}
        <p className="download-privacy-note">Payment ID {joined.paymentId}. Keep it for your records.</p>
        {joined.token && <MemberLinkNote token={joined.token} />}
      </div>
    </DialogShell>;
  }

  return <DialogShell labelledBy="membership-title" onClose={onClose}>
    <span className="booking-eyebrow">Membership{priceLabel ? ` · ${priceLabel}` : ''}</span>
    <h2 id="membership-title">{block.title}</h2>
    {block.copy && <p className="booking-description">{block.copy}</p>}
    <PerkList perks={perks} />
    {hasYearly && <div className="ms-intervals" role="radiogroup" aria-label="Billing">
      {[['monthly', `${money(monthly)}/month`, 'Billed monthly'], ['yearly', `${money(yearly)}/year`, saving >= 5 ? `Save ${saving}%` : 'Billed yearly']].map(([value, label, note]) => (
        <button key={value} type="button" role="radio" aria-checked={billing === value} onClick={() => setBilling(value)}>
          <b>{label}</b><small>{note}</small>
        </button>
      ))}
    </div>}
    <form className="booking-form" onSubmit={submit}>
      <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
      <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
      <label>Phone <span>(optional, for UPI Autopay)</span><input name="customer_phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={16} pattern="[+0-9 ]{8,16}" /></label>
      <label className="consent-field"><input type="checkbox" name="marketing_consent" /><span>Send me occasional updates from this creator. I can withdraw this anytime. <a href="/privacy" target="_blank" rel="noopener">Privacy notice</a></span></label>
      {error && <p className="booking-error" role="alert">{error}</p>}
      <button className="booking-submit" type="submit" disabled={busy || !amount}>{busy ? 'Opening checkout…' : `Join for ${priceLabel}`}</button>
      <p className="download-privacy-note">Renews every {per(billing)} until you cancel. Pay with UPI Autopay or a card through Razorpay. You share your details with {creatorName}.</p>
    </form>
  </DialogShell>;
}

// ---------------------------------------------------------------------------
// Member page: /ms/<token>
// ---------------------------------------------------------------------------

const STATUS = {
  authenticated: ['Activating', 'Razorpay is taking your first payment. The community link appears here once it goes through.'],
  active: ['Active', ''],
  pending: ['Renewal retrying', 'Your last renewal didn’t go through. Razorpay is retrying, and you keep access meanwhile.'],
  halted: ['Paused', 'Renewals failed, so your access is paused. Razorpay has emailed you how to update your payment method, or you can cancel.'],
  cancelled: ['Cancelled', ''],
  completed: ['Ended', 'All billing cycles are complete.'],
};

export function MemberPage({ supabase, token }) {
  const [member, setMember] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState('');
  const [erased, setErased] = useState(false);
  usePageMeta({ title: 'Your membership | Fanatic', description: 'Your membership, community link, receipts, and settings.' });

  const load = async () => {
    const { data, error: readError } = await supabase.rpc('get_membership_by_token', { p_token: token });
    if (readError) setError(friendly(readError));
    else setMember(Array.isArray(data) ? data[0] ?? null : data);
    setLoading(false);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [token]);

  async function run(action, task, successMessage) {
    setBusy(action);
    setError('');
    setNotice('');
    const failure = await task();
    setBusy('');
    setConfirm('');
    if (failure) {
      setError(friendly(failure));
      return false;
    }
    if (successMessage) setNotice(successMessage);
    return true;
  }

  const cancel = () => run('cancel', async () => {
    const { data, error: cancelError } = await supabase.functions.invoke('cancel-subscription', { body: { token } });
    if (cancelError) return cancelError;
    await load();
    setNotice(data?.cancelAtCycleEnd && data?.endsAt
      ? `Cancelled. You keep access until ${formatDate(data.endsAt)} and won’t be charged again.`
      : 'Cancelled. You won’t be charged again.');
    return null;
  });
  const withdraw = () => run('withdraw', async () => {
    const { error: rpcError } = await supabase.rpc('withdraw_membership_consent', { p_token: token });
    if (!rpcError) await load();
    return rpcError;
  }, 'You won’t receive marketing updates from this creator.');
  const erase = async () => {
    if (await run('erase', async () => (await supabase.rpc('erase_membership_by_token', { p_token: token })).error)) setErased(true);
  };

  if (loading) return <LoadingScreen label="Loading…" />;
  if (erased) return <MemberMessage title="Your details were deleted."><p>The creator no longer has the information you shared. Payment records are kept only where the law requires.</p></MemberMessage>;
  if (!member) return error
    ? <MemberMessage title="Your membership couldn’t load."><p>{error}</p></MemberMessage>
    : <MemberMessage title="This link isn’t valid."><p>It may have been mistyped, or the details it pointed to were deleted.</p></MemberMessage>;

  const [statusLabel, statusHelp] = STATUS[member.status] || [member.status, ''];
  const communityUrl = member.has_access ? normalizeWebUrl(member.community_url) : null;
  const perks = Array.isArray(member.perks) ? member.perks : [];
  const receipts = Array.isArray(member.receipts) ? member.receipts : [];
  const live = ['active', 'pending'].includes(member.status);
  const renewal = member.cancel_at_cycle_end
    ? (member.current_end ? `Ends on ${formatDate(member.current_end)}. You won’t be charged again.` : 'Cancelled. You won’t be charged again.')
    : live && member.charge_at ? `Renews on ${formatDate(member.charge_at)}` : '';
  const cancelMessage = member.status === 'active'
    ? `Cancel your membership? You keep access until ${formatDate(member.current_end) || 'the end of this billing period'}, then billing stops.`
    : 'Cancel your membership now? Billing stops right away.';

  return <main className="manage-page member-page">
    <a className="manage-logo" href="/" aria-label="Fanatic home"><Logo /></a>
    <section className="manage-card">
      <span className="eyebrow">Membership · <span className={`ms-status status-${member.status}`}>{statusLabel}</span></span>
      <h1>{member.title}</h1>
      <p>With <a href={`/s/${member.creator_handle}`}>{member.creator_name}</a> · {money(member.amount_paise)}/{per(member.billing_interval)}</p>
      {renewal && <p className="ms-renewal">{renewal}</p>}
      {statusHelp && <p className="manage-note">{statusHelp}</p>}
      <div className="manage-actions">
        {communityUrl && <a className="publish" href={communityUrl} target="_blank" rel="noopener noreferrer"><Icon name="users" size={16} />Open the community</a>}
        {member.can_cancel && (confirm === 'cancel'
          ? <span className="confirm-inline">{cancelMessage}
              <button className="danger" type="button" disabled={Boolean(busy)} onClick={cancel}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel membership'}</button>
              <button className="text-button" type="button" onClick={() => setConfirm('')}>Keep</button>
            </span>
          : <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => setConfirm('cancel')}>Cancel membership</button>)}
      </div>
      {member.has_access && !communityUrl && <p className="manage-note">{member.creator_name} hasn’t added a community link yet. Check back here later.</p>}
      {error && <div className="auth-error" role="alert">{error}</div>}
      {notice && <div className="auth-notice" role="status">{notice}</div>}

      {perks.length > 0 && <section className="ms-section"><h2>What’s included</h2><PerkList perks={perks} /></section>}

      <section className="ms-section">
        <h2>Receipts</h2>
        {receipts.length === 0
          ? <p className="manage-note">Payments appear here once Razorpay confirms them.</p>
          : <ul className="ms-receipts">{receipts.map((receipt) => <li key={receipt.payment_id}>
              <span><b>{formatDate(receipt.charged_at)}</b><small>{receipt.payment_id}</small></span>
              <span>{money(receipt.amount_paise)}{receipt.refunded_paise > 0 && <small>Refunded {money(receipt.refunded_paise)}</small>}</span>
            </li>)}</ul>}
        <p className="manage-note">Razorpay also emails a receipt for each payment.</p>
      </section>

      <section className="manage-privacy">
        <h2>Your details</h2>
        <dl><dt>Name</dt><dd>{member.customer_name}</dd><dt>Email</dt><dd>{member.customer_email}</dd><dt>Marketing updates</dt><dd>{member.marketing_consent ? 'You agreed to receive updates' : 'Not subscribed'}</dd></dl>
        <div className="manage-actions">
          {member.marketing_consent && <button className="ghost" type="button" disabled={Boolean(busy)} onClick={withdraw}>{busy === 'withdraw' ? 'Saving…' : 'Stop marketing updates'}</button>}
          {member.can_erase && (confirm === 'erase'
            ? <span className="confirm-inline">Delete everything {member.creator_name} holds about {member.customer_email}? This can’t be undone.
                <button className="danger" type="button" disabled={Boolean(busy)} onClick={erase}>{busy === 'erase' ? 'Deleting…' : 'Yes, delete'}</button>
                <button className="text-button" type="button" onClick={() => setConfirm('')}>Keep</button>
              </span>
            : <button className="remove-link" type="button" disabled={Boolean(busy)} onClick={() => setConfirm('erase')}>Delete my details</button>)}
        </div>
        {!member.can_erase && <p className="manage-note">To delete your details, cancel first. You can delete them once the membership has ended.</p>}
        <p className="manage-note">Anyone with this link can manage this membership. Don’t share it. <a href="/privacy">Privacy notice</a></p>
      </section>
    </section>
  </main>;
}

function MemberMessage({ title, children }) {
  return <main className="brand-screen"><section className="brand-card brand-message"><a href="/" aria-label="Fanatic home"><Logo /></a><h1>{title}</h1>{children}<a className="ghost" href="/">Go to Fanatic</a></section></main>;
}
