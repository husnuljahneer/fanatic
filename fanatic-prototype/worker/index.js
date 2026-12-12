// Host worker: static assets, the SPA fallback, server-side link previews for public creator
// pages, and custom-domain routing.
//
// Link previews: WhatsApp, Instagram DMs, X, LinkedIn and Slack don't run JavaScript, so the
// worker writes the page's title, description and Open Graph tags into index.html for
// /s/<handle>, /p/<handle>/<slug> and /k/<handle>. Data comes from the public Supabase RPCs with
// the anon key (already public in the JS bundle). Any failure serves the plain index.html.
//
// Config: env.SUPABASE_URL / env.SUPABASE_ANON_KEY when set, otherwise the
// <meta name="fanatic:supabase-url|fanatic:supabase-anon-key"> tags that Vite fills in index.html.
// Optional: env.PLATFORM_HOSTS (comma list of the app's own hosts, never treated as custom
// domains) and env.CUSTOM_DOMAINS="0" to switch custom-domain lookups off.
//
// Self-contained on purpose: scripts/prepare-sites-build.mjs copies this file as-is.

const LOOKUP_TIMEOUT_MS = 1500;
const CACHE_TTL_SECONDS = 60;
const STALE_FOR_MS = 24 * 60 * 60 * 1000;
const MEMORY_LIMIT = 500;
const HTML_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

const HANDLE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const LOCAL_SUFFIX = /(^|\.)(localhost|local|test|example|invalid|internal|lan|home|arpa)$/;

// Control, zero-width and bidi-override characters (they can spoof how a preview reads).
const INVISIBLE = new RegExp(`[${[[0x0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]
  .map(([from, to]) => `${String.fromCodePoint(from)}-${String.fromCodePoint(to)}`).join('')}]`, 'gu');

// Tags the worker owns. Everything else in index.html (og:site_name, theme-color, fonts) is kept.
const MANAGED_META = new Set([
  'description', 'robots', 'fanatic:custom-domain-handle',
  'og:title', 'og:description', 'og:image', 'og:image:alt', 'og:url', 'og:type',
  'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image',
]);

// ---------------------------------------------------------------------------
// Pure helpers (exported on the default object as `internals` for tests)
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Plain one-line text: no control or bidi-override characters, collapsed whitespace, capped length.
function cleanText(value, max = 200) {
  const text = String(value ?? '')
    .replace(INVISIBLE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

function httpsUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) return '';
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function previewRoute(pathname) {
  let match = pathname.match(/^\/s\/([^/]+)\/?$/);
  if (match) return validRoute({ kind: 'storefront', handle: match[1] });
  match = pathname.match(/^\/p\/([^/]+)\/([^/]+)\/?$/);
  if (match) return validRoute({ kind: 'landing', handle: match[1], slug: match[2] });
  match = pathname.match(/^\/k\/([^/]+)\/?$/);
  if (match) return validRoute({ kind: 'media-kit', handle: match[1] });
  return null;
}

function validRoute(route) {
  const handle = safeDecode(route.handle).toLowerCase();
  const slug = route.slug === undefined ? undefined : safeDecode(route.slug).toLowerCase();
  // A malformed handle can't be published: answer with the generic page (and noindex).
  if (!HANDLE.test(handle) || (slug !== undefined && !SLUG.test(slug))) return { ...route, handle, slug, invalid: true };
  return { ...route, handle, slug };
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseAttributes(tag) {
  const attributes = {};
  for (const match of tag.matchAll(/([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attributes;
}

function decodeEntities(value) {
  return value.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (entity, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" })[name]);
}

function readMeta(html, name) {
  for (const [tag] of String(html).matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = parseAttributes(tag);
    if ((attributes.name || attributes.property) === name) return decodeEntities(attributes.content ?? '').trim();
  }
  return '';
}

// Vite leaves %VITE_...% in place when the variable is missing at build time.
const configured = (value) => (value && !value.includes('%') ? String(value).trim() : '');

function readConfig(html, env = {}) {
  const url = configured(env.SUPABASE_URL) || configured(readMeta(html, 'fanatic:supabase-url'));
  const anonKey = configured(env.SUPABASE_ANON_KEY) || configured(readMeta(html, 'fanatic:supabase-anon-key'));
  if (!url || !anonKey || !/^[A-Za-z0-9._-]{20,4096}$/.test(anonKey)) return null;
  try {
    const parsed = new URL(url);
    const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) return null;
    if (parsed.username || parsed.password) return null;
    return { supabaseUrl: parsed.origin, anonKey };
  } catch {
    return null;
  }
}

function isCustomDomainCandidate(hostname, env = {}) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (['0', 'off', 'false'].includes(String(env.CUSTOM_DOMAINS ?? '').toLowerCase())) return false;
  if (!HOSTNAME.test(host) || LOCAL_SUFFIX.test(host)) return false;
  const platformHosts = String(env.PLATFORM_HOSTS || '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return !platformHosts.some((platformHost) => host === platformHost || host.endsWith(`.${platformHost}`));
}

function storefrontPreview(row, canonicalUrl) {
  const design = row?.design && typeof row.design === 'object' ? row.design : {};
  const handle = cleanText(row?.handle, 30);
  const name = cleanText(row?.display_name, 80) || handle;
  return {
    title: `${name} (@${handle}) | Fanatic`,
    description: cleanText(row?.bio, 200) || `Sessions, downloads and links from ${name}.`,
    image: httpsUrl(design.heroImage) || httpsUrl(design.avatarUrl),
    imageAlt: name,
    url: canonicalUrl,
    type: 'profile',
  };
}

function landingPreview(row, canonicalUrl) {
  const design = row?.design && typeof row.design === 'object' ? row.design : {};
  const title = cleanText(row?.title, 100);
  const creator = cleanText(row?.creator_name, 80);
  return {
    title: creator ? `${title} | ${creator}` : title,
    description: cleanText(row?.description, 200) || (creator ? `From ${creator} on Fanatic.` : 'On Fanatic.'),
    image: httpsUrl(row?.image_url) || httpsUrl(design.heroImage),
    imageAlt: title,
    url: canonicalUrl,
    type: 'website',
  };
}

function mediaKitPreview(row, canonicalUrl) {
  const kit = row?.kit && typeof row.kit === 'object' ? row.kit : {};
  const name = cleanText(row?.display_name, 80) || cleanText(row?.handle, 30);
  const niche = cleanText(kit.niche, 80);
  return {
    title: `${name}: media kit${niche ? ` · ${niche}` : ''}`,
    description: cleanText(kit.headline, 200) || `Audience, rates and past collaborations for ${name}.`,
    image: httpsUrl(row?.avatar_url),
    imageAlt: name,
    url: canonicalUrl,
    type: 'profile',
  };
}

function buildHeadTags({ meta = null, noindex = false, customDomainHandle = '' } = {}) {
  const tags = [];
  if (meta) {
    const title = cleanText(meta.title, 140);
    const description = cleanText(meta.description, 300);
    const url = httpsUrl(meta.url) || '';
    const image = httpsUrl(meta.image);
    tags.push(`<title>${escapeHtml(title)}</title>`);
    tags.push(`<meta name="description" content="${escapeHtml(description)}" />`);
    if (url) tags.push(`<link rel="canonical" href="${escapeHtml(url)}" />`);
    tags.push(`<meta property="og:type" content="${escapeHtml(meta.type || 'website')}" />`);
    tags.push(`<meta property="og:title" content="${escapeHtml(title)}" />`);
    tags.push(`<meta property="og:description" content="${escapeHtml(description)}" />`);
    if (url) tags.push(`<meta property="og:url" content="${escapeHtml(url)}" />`);
    if (image) {
      tags.push(`<meta property="og:image" content="${escapeHtml(image)}" />`);
      if (meta.imageAlt) tags.push(`<meta property="og:image:alt" content="${escapeHtml(cleanText(meta.imageAlt, 120))}" />`);
    }
    tags.push(`<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}" />`);
    tags.push(`<meta name="twitter:title" content="${escapeHtml(title)}" />`);
    tags.push(`<meta name="twitter:description" content="${escapeHtml(description)}" />`);
    if (image) tags.push(`<meta name="twitter:image" content="${escapeHtml(image)}" />`);
  }
  if (noindex) tags.push('<meta name="robots" content="noindex" />');
  if (customDomainHandle && HANDLE.test(customDomainHandle)) {
    tags.push(`<meta name="fanatic:custom-domain-handle" content="${escapeHtml(customDomainHandle)}" />`);
  }
  return tags;
}

// String-based rewrite: drop the tags the worker owns, then add fresh ones before </head>.
function injectHead(html, options) {
  const tags = buildHeadTags(options);
  const headEnd = html.search(/<\/head\s*>/i);
  if (tags.length === 0 || headEnd === -1) return html;
  const replaceAll = Boolean(options?.meta);
  let head = html.slice(0, headEnd)
    .replace(/[ \t]*<meta\b[^>]*>[ \t]*(\r?\n)?/gi, (tag) => {
      const attributes = parseAttributes(tag);
      const key = attributes.name || attributes.property || '';
      if (!MANAGED_META.has(key)) return tag;
      return replaceAll || key === 'robots' || key === 'fanatic:custom-domain-handle' ? '' : tag;
    })
    .replace(/[ \t]*<link\b[^>]*>[ \t]*(\r?\n)?/gi, (tag) => (replaceAll && /^canonical$/i.test(parseAttributes(tag).rel || '') ? '' : tag));
  if (replaceAll) head = head.replace(/[ \t]*<title\b[^>]*>[\s\S]*?<\/title>[ \t]*(\r?\n)?/i, '');
  // Keep the file's indentation: tags line up with the other head tags, </head> keeps its own.
  const closingIndent = head.match(/[ \t]*$/)[0];
  let body = head.slice(0, head.length - closingIndent.length);
  const tagIndent = body.match(/\n([ \t]*)<[^\n]*\n$/)?.[1] ?? closingIndent;
  if (!body.endsWith('\n')) body += '\n';
  return `${body}${tags.map((tag) => `${tagIndent}${tag}`).join('\n')}\n${closingIndent}${html.slice(headEnd)}`;
}

// ---------------------------------------------------------------------------
// Data: Supabase RPCs with a timeout and a short cache
// ---------------------------------------------------------------------------

const memory = new Map();

function remember(key, value) {
  memory.delete(key);
  memory.set(key, { value, expires: Date.now() + CACHE_TTL_SECONDS * 1000 });
  while (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value);
}

function edgeCache() {
  try {
    return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
  } catch {
    return null;
  }
}

async function cachedLookup(key, origin, loader, ctx) {
  const hit = memory.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const cache = edgeCache();
  const cacheKey = cache ? new Request(`${origin}/__fanatic/preview-cache/${encodeURIComponent(key)}`) : null;
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const value = (await cached.json())?.value ?? null;
        remember(key, value);
        return value;
      }
    } catch {
      // cache unavailable: fall through to Supabase
    }
  }
  try {
    const value = await loader();
    remember(key, value);
    if (cache) {
      const put = cache.put(cacheKey, new Response(JSON.stringify({ value }), {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${CACHE_TTL_SECONDS}` },
      })).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(put);
      else await put;
    }
    return value;
  } catch (error) {
    // Stale-if-error: a known answer from the last day beats a generic page during an outage.
    if (hit && hit.expires > Date.now() - STALE_FOR_MS) return hit.value;
    throw error;
  }
}

async function rpc(config, name, params) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('lookup timed out'));
    }, LOOKUP_TIMEOUT_MS);
  });
  const request = (async () => {
    const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        authorization: `Bearer ${config.anonKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(params),
      signal: controller.signal,
    });
    // A missing function (migration not applied yet) means "nothing published here".
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`lookup failed (${response.status})`);
    const body = await response.json();
    const row = Array.isArray(body) ? body[0] : body;
    return row && typeof row === 'object' ? row : null;
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function loadRoute(config, route, origin, ctx) {
  if (route.kind === 'storefront') {
    return cachedLookup(`s:${route.handle}`, origin, () => rpc(config, 'get_published_storefront', { p_storefront_handle: route.handle }), ctx);
  }
  if (route.kind === 'landing') {
    return cachedLookup(`p:${route.handle}/${route.slug}`, origin, () => rpc(config, 'get_published_landing_page', { p_storefront_handle: route.handle, p_slug: route.slug }), ctx);
  }
  return cachedLookup(`k:${route.handle}`, origin, () => rpc(config, 'get_published_media_kit', { p_storefront_handle: route.handle }), ctx);
}

async function resolveDomain(config, host, origin, ctx) {
  const row = await cachedLookup(`d:${host}`, origin, () => rpc(config, 'resolve_custom_domain', { p_host: host }), ctx);
  return row && HANDLE.test(row.handle || '') ? row.handle : '';
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

function isPagePath(pathname) {
  return pathname === '/' || pathname === '/index.html' || previewRoute(pathname) !== null;
}

// Browsers send Accept: text/html for navigations. Link-preview bots often send */* or nothing,
// so public page paths accept those too. API paths keep answering 404, never the app shell.
function wantsHtml(request, pathname) {
  const accept = request.headers.get('accept') || '';
  if (accept.includes('text/html')) return true;
  return isPagePath(pathname) && (accept === '' || accept.includes('*/*'));
}

function htmlResponse(html, base, { noindex = false, status = 'skipped' } = {}) {
  const headers = new Headers(base.headers);
  for (const header of ['content-length', 'content-encoding', 'etag', 'last-modified']) headers.delete(header);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', HTML_CACHE_CONTROL);
  headers.set('x-fanatic-preview', status);
  if (noindex) headers.set('x-robots-tag', 'noindex');
  return new Response(html, { status: base.status, statusText: base.statusText, headers });
}

async function renderPage(request, html, shell, env, ctx) {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  const route = previewRoute(url.pathname);
  const config = readConfig(html, env);
  if (!config) return htmlResponse(html, shell, { status: 'unconfigured' });

  const domainLookup = isCustomDomainCandidate(host, env)
    ? resolveDomain(config, host, url.origin, ctx).catch(() => '')
    : Promise.resolve('');
  const routeLookup = route && !route.invalid ? loadRoute(config, route, url.origin, ctx) : Promise.resolve(null);
  const [customDomainHandle, routeResult] = await Promise.all([
    domainLookup,
    routeLookup.then((row) => ({ row }), () => ({ error: true })),
  ]);

  let pageRoute = route;
  let result = routeResult;
  if (customDomainHandle && (url.pathname === '/' || url.pathname === '/index.html')) {
    pageRoute = { kind: 'storefront', handle: customDomainHandle };
    result = await loadRoute(config, pageRoute, url.origin, ctx).then((row) => ({ row }), () => ({ error: true }));
  }

  if (!pageRoute) {
    if (!customDomainHandle) return htmlResponse(html, shell);
    return htmlResponse(injectHead(html, { customDomainHandle }), shell, { status: 'custom-domain' });
  }
  if (result.error) {
    return htmlResponse(injectHead(html, { customDomainHandle }), shell, { status: 'error' });
  }

  const row = result.row;
  // On a custom domain only that creator's pages exist (old handles included: the SPA shows
  // only the current one there, so the preview does too).
  const foreign = Boolean(customDomainHandle) && (pageRoute.handle !== customDomainHandle || (row && (row.handle || row.creator_handle) !== customDomainHandle));
  if (pageRoute.invalid || !row || foreign) {
    return htmlResponse(injectHead(html, { noindex: true, customDomainHandle }), shell, { noindex: true, status: 'not-found' });
  }

  const canonical = (path) => new URL(path, `https://${url.host}`).href;
  let meta;
  if (pageRoute.kind === 'storefront') {
    meta = storefrontPreview(row, canonical(customDomainHandle ? '/' : `/s/${row.handle}`));
  } else if (pageRoute.kind === 'landing') {
    meta = landingPreview(row, canonical(`/p/${row.creator_handle}/${row.slug}`));
  } else {
    meta = mediaKitPreview(row, canonical(`/k/${row.handle}`));
  }
  return htmlResponse(injectHead(html, { meta, customDomainHandle }), shell, { status: 'ok' });
}

export default {
  async fetch(request, env, ctx) {
    const response = await env.ASSETS.fetch(request);
    const url = new URL(request.url);

    if (!['GET', 'HEAD'].includes(request.method) || !wantsHtml(request, url.pathname)) {
      return response;
    }

    let shell;
    if (response.status === 404) {
      const indexUrl = new URL(request.url);
      indexUrl.pathname = '/index.html';
      indexUrl.search = '';
      shell = await env.ASSETS.fetch(new Request(indexUrl, request));
    } else if ((url.pathname === '/' || url.pathname === '/index.html') && response.ok
      && (response.headers.get('content-type') || '').includes('text/html')) {
      shell = response;
    } else {
      return response;
    }

    // Only GETs of public pages (or any page on a possible custom domain) are rewritten.
    const host = url.hostname.toLowerCase();
    if (request.method !== 'GET' || !shell.ok || (!previewRoute(url.pathname) && !isCustomDomainCandidate(host, env))) {
      return shell;
    }

    const html = await shell.text();
    try {
      return await renderPage(request, html, shell, env, ctx);
    } catch {
      return htmlResponse(html, shell, { status: 'error' });
    }
  },

  // Exposed for unit tests only; not a request handler.
  internals: {
    escapeHtml, cleanText, httpsUrl, previewRoute, readMeta, readConfig, isCustomDomainCandidate,
    storefrontPreview, landingPreview, mediaKitPreview, buildHeadTags, injectHead,
    resetCache: () => memory.clear(),
  },
};
