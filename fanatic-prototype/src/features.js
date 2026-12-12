// Feature flags for features that need an external account, key or approval.
// Off unless the build sets the env var to "1" (e.g. VITE_FEATURE_EMAIL=1 in .env.local).
// The server is the source of truth: each Edge Function also answers 503 "not configured"
// when its secrets are missing, so a flag only decides whether the UI is shown.
const env = (typeof import.meta !== 'undefined' && import.meta.env) || {};
const on = (value) => String(value ?? '').trim() === '1';

export const FEATURES = Object.freeze({
  email: on(env.VITE_FEATURE_EMAIL),
  customDomains: on(env.VITE_FEATURE_CUSTOM_DOMAINS),
  memberships: on(env.VITE_FEATURE_MEMBERSHIPS),
  googleCalendar: on(env.VITE_FEATURE_GOOGLE_CALENDAR),
  instagramAutoDm: on(env.VITE_FEATURE_INSTAGRAM_AUTODM),
  aiDesign: on(env.VITE_FEATURE_AI_DESIGN),
});
