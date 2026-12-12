import { useState } from 'react';
import { Logo } from './icons.jsx';
import { usePageMeta } from './ui.jsx';

// The address is encoded (not secret) in the first half of the token: show it so people know what they're
// unsubscribing. The server verifies the HMAC; this decode is display-only.
export function emailFromUnsubscribeToken(token) {
  try {
    const data = String(token).split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(data + '='.repeat((4 - (data.length % 4)) % 4)), (char) => char.charCodeAt(0));
    const email = new TextDecoder().decode(bytes).split('|')[1] || '';
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
  } catch {
    return '';
  }
}

// /u/<token>: confirm, then unsubscribe from one creator's updates. Never acts on page load,
// because mail scanners open links; mail clients' one-click unsubscribe goes straight to the function.
export function UnsubscribePage({ supabase, token }) {
  const [state, setState] = useState('ready');
  const [creatorName, setCreatorName] = useState('');
  const [error, setError] = useState('');
  const email = emailFromUnsubscribeToken(token);
  usePageMeta({ title: 'Unsubscribe | Fanatic', description: 'Stop update emails from a creator.' });

  async function unsubscribe() {
    setState('busy');
    setError('');
    const { data, error: requestError } = await supabase.functions.invoke('email-unsubscribe', { body: { token } });
    if (requestError) {
      setState('ready');
      setError(requestError.status === 503
        ? 'Email isn’t set up yet, so there’s nothing to unsubscribe from.'
        : requestError.status === 400 ? 'This unsubscribe link isn’t valid. Use the link from your most recent email.'
          : 'We couldn’t unsubscribe you just now. Please try again in a moment.');
      return;
    }
    setCreatorName(data?.creatorName || '');
    setState('done');
  }

  return <main className="brand-screen">
    <section className="brand-card brand-message" aria-live="polite">
      <a href="/" aria-label="Fanatic home"><Logo /></a>
      {state === 'done' ? <>
        <h1>You’re unsubscribed.</h1>
        <p>{creatorName ? `You won’t get update emails from ${creatorName} any more.` : 'You won’t get these update emails any more.'} Emails about things you book or buy, like confirmations and receipts, still arrive.</p>
        <p>Changed your mind? Tick “Send me updates” the next time you sign up on their page.</p>
      </> : <>
        <h1>Unsubscribe from updates</h1>
        <p>{email ? <>Stop update emails to <b>{email}</b> from this creator?</> : 'Stop update emails from this creator?'} Confirmations and receipts for things you book or buy still arrive.</p>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="publish" type="button" disabled={state === 'busy' || !supabase} onClick={unsubscribe}>{state === 'busy' ? 'Unsubscribing…' : 'Unsubscribe'}</button>
      </>}
      <p className="brand-footnote"><a href="/privacy">Privacy notice</a></p>
    </section>
  </main>;
}
