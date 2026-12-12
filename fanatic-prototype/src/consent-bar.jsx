// Consent bar for creator tracking pixels on public pages. Renders nothing unless the creator set
// a Meta Pixel or GA4 ID. Pixels load only after "Allow"; closing the bar counts as "Decline".
import { useEffect, useRef, useState } from 'react';
import { configurePixels, pixelConsent, setPixelConsent, validPixelIds } from './pixels.js';
import './styles/platform-public.css';

export function PixelConsent({ supabase, handle }) {
  const [ids, setIds] = useState(null);
  const [choice, setChoice] = useState(null);
  const [reopened, setReopened] = useState(false);
  const allowRef = useRef(null);

  useEffect(() => {
    if (!supabase || !handle) return undefined;
    let active = true;
    supabase.rpc('get_published_tracking_pixels', { p_storefront_handle: handle }).then(({ data, error }) => {
      // No pixels, an older database, or an outage: the page works the same without them.
      if (!active || error) return;
      const found = validPixelIds(Array.isArray(data) ? data[0] : data);
      configurePixels(handle, found);
      setIds(found);
      setChoice(pixelConsent());
    });
    return () => { active = false; };
  }, [handle, supabase]);

  useEffect(() => {
    if (reopened) allowRef.current?.focus();
  }, [reopened]);

  if (!ids) return null;
  const decide = (granted) => {
    setPixelConsent(granted);
    setChoice(granted ? 'granted' : 'denied');
    setReopened(false);
  };
  const vendors = [ids.metaPixelId && 'Meta', ids.ga4MeasurementId && 'Google'].filter(Boolean).join(' and ');

  if (choice && !reopened) {
    return <div className="pixel-consent-footer">
      <button type="button" className="pixel-consent-link" onClick={() => setReopened(true)}>Cookie choices</button>
    </div>;
  }

  return <section className="pixel-consent" role="region" aria-label="Cookie choices" onKeyDown={(event) => { if (event.key === 'Escape') decide(false); }}>
    <p id="pixel-consent-text">
      This creator uses {vendors} cookies to measure visits and ads. They load only if you allow them.
      {choice && <> You chose to <b>{choice === 'granted' ? 'allow' : 'decline'}</b>.</>} <a href="/privacy" target="_blank" rel="noopener">Privacy notice</a>
    </p>
    <div className="pixel-consent-actions">
      <button type="button" className="pixel-consent-decline" onClick={() => decide(false)}>Decline</button>
      <button type="button" className="pixel-consent-allow" ref={allowRef} onClick={() => decide(true)} aria-describedby="pixel-consent-text">Allow</button>
    </div>
    <button type="button" className="pixel-consent-close" aria-label="Close and decline cookies" onClick={() => decide(false)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
    </button>
  </section>;
}
