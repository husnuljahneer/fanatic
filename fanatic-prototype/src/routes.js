// Path -> page. Unknown paths render a 404 page (the host serves index.html for them).
export function resolveRoute(pathname) {
  let match = pathname.match(/^\/s\/([a-z0-9-]+)\/?$/i);
  if (match) return { name: 'storefront', handle: match[1].toLowerCase() };
  match = pathname.match(/^\/p\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/i);
  if (match) return { name: 'landing', handle: match[1].toLowerCase(), slug: match[2].toLowerCase() };
  match = pathname.match(/^\/k\/([a-z0-9-]+)\/?$/i);
  if (match) return { name: 'media-kit', handle: match[1].toLowerCase() };
  match = pathname.match(/^\/m\/([0-9a-f]{64})\/?$/);
  if (match) return { name: 'manage', token: match[1] };
  match = pathname.match(/^\/ms\/([0-9a-f]{64})\/?$/);
  if (match) return { name: 'membership', token: match[1] };
  // Email unsubscribe: <base64url(creator|email)>.<base64url(HMAC)> (see supabase/functions/_shared/email.ts).
  match = pathname.match(/^\/u\/([A-Za-z0-9_-]{16,400}\.[A-Za-z0-9_-]{43})\/?$/);
  if (match) return { name: 'unsubscribe', token: match[1] };
  if (/^\/(privacy|terms)\/?$/.test(pathname)) return { name: 'policy', kind: pathname.replaceAll('/', '') };
  if (pathname === '/' || pathname === '') return { name: 'studio' };
  return { name: 'not-found' };
}

// On a creator's verified custom domain the host worker adds
// <meta name="fanatic:custom-domain-handle">. There, "/" is that creator's storefront, other
// creators' pages don't exist, and the studio never renders.
export function resolveDomainRoute(pathname, customDomainHandle = '') {
  const route = resolveRoute(pathname);
  if (!customDomainHandle) return route;
  if (route.name === 'studio') return { name: 'storefront', handle: customDomainHandle, customDomain: true };
  if (['storefront', 'landing', 'media-kit'].includes(route.name) && route.handle !== customDomainHandle) return { name: 'not-found' };
  return route;
}

export function readCustomDomainHandle(doc = globalThis.document) {
  const value = doc?.querySelector?.('meta[name="fanatic:custom-domain-handle"]')?.getAttribute('content') || '';
  return /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(value) ? value : '';
}
