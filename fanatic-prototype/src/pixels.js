// Creator tracking pixels (Meta Pixel, GA4) for public pages.
//
// Rules:
// - Nothing loads, and no event is sent, until the visitor allows it in the consent bar.
//   The choice is stored per creator handle; dismissing the bar counts as "decline".
// - Events carry offer data only (block id, title, price in INR). The API takes an offer
//   object, never customer details, so names, emails and phones can't reach a pixel.
// - Meta's automatic configuration (which can read form fields and button text) is switched off.

export const META_PIXEL_PATTERN = /^[0-9]{15,16}$/;
export const GA4_PATTERN = /^G-[A-Z0-9]{6,15}$/;
export const PIXEL_EVENTS = ['PageView', 'ViewContent', 'InitiateCheckout', 'Lead', 'Purchase'];
const CONSENT_PREFIX = 'fanatic:pixel-consent:';

// Settings form input -> stored values (null = not used) and per-field errors.
export function normalizePixelIds({ metaPixelId = '', ga4MeasurementId = '' } = {}) {
  const meta = String(metaPixelId ?? '').replace(/\s+/g, '');
  const ga4 = String(ga4MeasurementId ?? '').trim().toUpperCase();
  const errors = {};
  if (meta && !META_PIXEL_PATTERN.test(meta)) errors.metaPixelId = 'A Meta Pixel ID is 15 or 16 digits. Find it in Meta Events Manager → Data sources.';
  if (ga4 && !GA4_PATTERN.test(ga4)) errors.ga4MeasurementId = 'A GA4 Measurement ID looks like G-XXXXXXXXXX. Find it in Google Analytics → Admin → Data streams.';
  return { metaPixelId: meta || null, ga4MeasurementId: ga4 || null, errors };
}

// Public RPC row -> IDs that are safe to put in script URLs and calls.
export function validPixelIds(row) {
  const metaPixelId = META_PIXEL_PATTERN.test(row?.meta_pixel_id || '') ? row.meta_pixel_id : null;
  const ga4MeasurementId = GA4_PATTERN.test(row?.ga4_measurement_id || '') ? row.ga4_measurement_id : null;
  return metaPixelId || ga4MeasurementId ? { metaPixelId, ga4MeasurementId } : null;
}

export const consentKey = (handle) => `${CONSENT_PREFIX}${String(handle || '').toLowerCase()}`;

export function readConsent(handle, storage = safeStorage()) {
  try {
    const value = storage?.getItem(consentKey(handle));
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null;
  }
}

export function writeConsent(handle, choice, storage = safeStorage()) {
  try {
    storage?.setItem(consentKey(handle), choice === 'granted' ? 'granted' : 'denied');
  } catch {
    // storage blocked: the choice lasts for this page view only
  }
}

function safeStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

// The offer fields a pixel may see. Anything else on the block is ignored.
export function offerParams(block, { valueInr } = {}) {
  const id = String(block?.id ?? '').slice(0, 80);
  const title = String(block?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const price = valueInr ?? (block?.access === 'paid' ? Number(String(block?.price ?? '').replace(/[^0-9.]/g, '')) : 0);
  return { id, title, value: Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : 0 };
}

// Event name + offer -> the [Meta, GA4] calls. Pure, so the mapping is unit tested.
export function pixelCalls(name, offer = {}) {
  const id = offer.id ? [String(offer.id)] : [];
  const value = Number(offer.value) > 0 ? Number(offer.value) : 0;
  const money = value > 0 ? { value, currency: 'INR' } : {};
  const items = offer.id ? [{ item_id: String(offer.id), item_name: String(offer.title || '') }] : [];
  switch (name) {
    case 'PageView':
      return { meta: ['track', 'PageView'], ga4: null }; // GA4 sends page_view from its config
    case 'ViewContent':
      return { meta: ['track', 'ViewContent', { content_ids: id, content_name: offer.title || '', content_type: 'product', ...money }], ga4: ['event', 'view_item', { items, ...money }] };
    case 'InitiateCheckout':
      return { meta: ['track', 'InitiateCheckout', { content_ids: id, content_type: 'product', ...money }], ga4: ['event', 'begin_checkout', { items, ...money }] };
    case 'Lead':
      return { meta: ['track', 'Lead', { content_ids: id, content_name: offer.title || '' }], ga4: ['event', 'generate_lead', { items }] };
    case 'Purchase':
      return { meta: ['track', 'Purchase', { content_ids: id, content_type: 'product', value, currency: 'INR' }], ga4: ['event', 'purchase', { items, value, currency: 'INR' }] };
    default:
      return null;
  }
}

// One tracker per page. `win`/`doc` are injectable for tests.
export function createPixelTracker({ win = globalThis.window, doc = globalThis.document, storage = safeStorage() } = {}) {
  const state = { handle: '', ids: null, consent: null, loaded: false, offers: new Map() };

  function appendScript(src) {
    const script = doc.createElement('script');
    script.async = true;
    script.src = src;
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    doc.head.append(script);
  }

  function load() {
    if (state.loaded || !state.ids || state.consent !== 'granted' || !win || !doc) return;
    state.loaded = true;
    const { metaPixelId, ga4MeasurementId } = state.ids;
    if (metaPixelId) {
      if (!win.fbq) {
        const fbq = function fbq(...args) {
          if (fbq.callMethod) fbq.callMethod(...args);
          else fbq.queue.push(args);
        };
        fbq.push = fbq;
        fbq.loaded = true;
        fbq.version = '2.0';
        fbq.queue = [];
        win.fbq = fbq;
        win._fbq ??= fbq;
        appendScript('https://connect.facebook.net/en_US/fbevents.js');
      }
      win.fbq('consent', 'grant');
      win.fbq('set', 'autoConfig', false, metaPixelId);
      win.fbq('init', metaPixelId);
      win.fbq('track', 'PageView');
    }
    if (ga4MeasurementId) {
      win.dataLayer = win.dataLayer || [];
      // gtag.js expects the arguments object itself, not an array.
      win.gtag ??= function gtag() {
        // eslint-disable-next-line prefer-rest-params
        win.dataLayer.push(arguments);
      };
      win.gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'denied' });
      win.gtag('js', new Date());
      win.gtag('config', ga4MeasurementId, { send_page_view: true, allow_google_signals: false, allow_ad_personalization_signals: false });
      appendScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4MeasurementId)}`);
    }
  }

  return {
    // Called when the public page knows its creator and pixel IDs (null = none set).
    configure(handle, ids) {
      state.handle = String(handle || '').toLowerCase();
      state.ids = ids || null;
      state.consent = readConsent(state.handle, storage);
      load();
    },
    consent: () => state.consent,
    setConsent(granted) {
      state.consent = granted ? 'granted' : 'denied';
      if (state.handle) writeConsent(state.handle, state.consent, storage);
      if (granted) {
        load();
      } else if (state.loaded) {
        // Scripts can't be unloaded; stop sending and tell both vendors consent was withdrawn.
        win.fbq?.('consent', 'revoke');
        win.gtag?.('consent', 'update', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
      }
    },
    // Fire an event for an offer. Returns true when something was sent.
    track(name, offer) {
      if (!PIXEL_EVENTS.includes(name)) return false;
      const params = offer && typeof offer === 'object' ? offerParams(offer, { valueInr: offer.valueInr }) : {};
      // Checkout starts know only the block id: reuse the price from the offer the visitor opened.
      if (params.id && !params.value && state.offers.has(params.id)) params.value = state.offers.get(params.id).value;
      if (params.id && params.value) state.offers.set(params.id, params);
      if (!state.loaded || state.consent !== 'granted') return false;
      const calls = pixelCalls(name, params);
      if (!calls) return false;
      if (state.ids?.metaPixelId && calls.meta) win.fbq?.(...calls.meta);
      if (state.ids?.ga4MeasurementId && calls.ga4) win.gtag?.(...calls.ga4);
      return true;
    },
  };
}

let pageTracker;
const tracker = () => (pageTracker ??= createPixelTracker());

// Page-level API used by src/public.jsx and the consent bar.
export const configurePixels = (handle, ids) => tracker().configure(handle, ids);
export const setPixelConsent = (granted) => tracker().setConsent(granted);
export const pixelConsent = () => tracker().consent();
export const pixelEvent = (name, offer) => {
  try {
    return tracker().track(name, offer);
  } catch {
    return false; // a pixel must never break checkout or booking
  }
};
