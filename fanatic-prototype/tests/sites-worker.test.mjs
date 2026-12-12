import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import worker from "../worker/index.js";

test("serves existing static assets without a fallback", async () => {
  const calls = [];
  const response = await worker.fetch(new Request("https://example.test/assets/app.js"), {
    ASSETS: {
      fetch: async (request) => {
        calls.push(new URL(request.url).pathname);
        return new Response("asset", { status: 200 });
      },
    },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["/assets/app.js"]);
});

test("falls back to index.html for an unknown app route", async () => {
  const calls = [];
  const response = await worker.fetch(
    new Request("https://example.test/flow/step-two?source=share", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async (request) => {
          const url = new URL(request.url);
          calls.push(url.pathname + url.search);
          return new Response(url.pathname === "/index.html" ? "app" : "missing", {
            status: url.pathname === "/index.html" ? 200 : 404,
          });
        },
      },
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["/flow/step-two?source=share", "/index.html"]);
});

test("does not turn missing API or write requests into the app shell", async () => {
  for (const request of [
    new Request("https://example.test/api/missing", { headers: { accept: "application/json" } }),
    new Request("https://example.test/flow", { method: "POST", headers: { accept: "text/html" } }),
  ]) {
    let calls = 0;
    const response = await worker.fetch(request, {
      ASSETS: {
        fetch: async () => {
          calls += 1;
          return new Response("missing", { status: 404 });
        },
      },
    });

    assert.equal(response.status, 404);
    assert.equal(calls, 1);
  }
});

test("emits the files required by Sites packaging", async () => {
  await access(new URL("../dist/client/index.html", import.meta.url));
  await access(new URL("../dist/server/index.js", import.meta.url));
  await access(new URL("../dist/.openai/hosting.json", import.meta.url));
});

// ---------------------------------------------------------------------------
// Link previews and custom domains
// ---------------------------------------------------------------------------

const { internals } = worker;
const SUPABASE = 'https://proj.supabase.co';
const ANON_KEY = 'eyJhbGciOiJIUzI1NiJ9.public-anon-key.signature';
const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="description" content="One page for your sessions." />
    <meta property="og:site_name" content="Fanatic" />
    <meta property="og:title" content="Fanatic — Your creator studio" />
    <meta property="og:description" content="One page for your sessions." />
    <meta name="fanatic:supabase-url" content="${SUPABASE}" />
    <meta name="fanatic:supabase-anon-key" content="${ANON_KEY}" />
    <title>Fanatic — Your creator studio</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

function assets(html = INDEX_HTML) {
  const calls = [];
  return {
    calls,
    fetch: async (request) => {
      const url = new URL(request.url);
      calls.push(`${request.method} ${url.pathname}`);
      if (url.pathname === '/index.html' || url.pathname === '/') {
        return new Response(html, { status: 200, headers: { 'content-type': 'text/html', etag: '"abc"' } });
      }
      if (url.pathname.startsWith('/assets/')) return new Response('asset', { status: 200, headers: { 'content-type': 'text/javascript' } });
      return new Response('missing', { status: 404 });
    },
  };
}

// Replaces global fetch (Supabase) for one test. `routes` maps an RPC name to a row, an array,
// a status number, or a function.
function stubSupabase(t, routes) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const name = url.pathname.replace('/rest/v1/rpc/', '');
    calls.push({ url: url.href, name, init, params: JSON.parse(init.body || '{}') });
    const route = routes[name];
    if (typeof route === 'function') return route(init);
    if (typeof route === 'number') return new Response('{"message":"nope"}', { status: route });
    return Response.json(route === undefined ? [] : Array.isArray(route) ? route : [route]);
  };
  internals.resetCache();
  t.after(() => { globalThis.fetch = original; internals.resetCache(); });
  return calls;
}

const page = (path, { host = 'fanatic.page', accept = 'text/html,application/xhtml+xml', method = 'GET' } = {}) =>
  new Request(`https://${host}${path}`, { method, headers: accept === null ? {} : { accept } });

// Right-to-left override: renders text backwards, so previews must drop it.
const RLO = String.fromCodePoint(0x202e);
const count = (html, needle) => html.split(needle).length - 1;

const STORE = {
  handle: 'priya',
  display_name: 'Priya Rao',
  bio: 'Recipes for busy weeknights.',
  design: { heroImage: 'https://cdn.example.com/cover.jpg', avatarUrl: 'https://cdn.example.com/a.png' },
};

test('injects storefront preview tags for /s/<handle>', async (t) => {
  const calls = stubSupabase(t, { get_published_storefront: STORE });
  const env = { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' };
  const response = await worker.fetch(page('/s/Priya'), env);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-fanatic-preview'), 'ok');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  assert.equal(response.headers.get('etag'), null);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${SUPABASE}/rest/v1/rpc/get_published_storefront`);
  assert.deepEqual(calls[0].params, { p_storefront_handle: 'priya' });
  assert.equal(calls[0].init.headers.apikey, ANON_KEY);
  assert.match(html, /<title>Priya Rao \(@priya\) \| Fanatic<\/title>/);
  assert.match(html, /<meta name="description" content="Recipes for busy weeknights." \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/cdn.example.com\/cover.jpg" \/>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/fanatic.page\/s\/priya" \/>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/fanatic.page\/s\/priya" \/>/);
  assert.match(html, /<meta property="og:type" content="profile" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /og:site_name/);
  for (const tag of ['<title>', 'property="og:title"', 'property="og:description"', 'name="description"']) assert.equal(count(html, tag), 1, tag);
  assert.ok(html.indexOf('og:title') < html.indexOf('</head>'));
  assert.doesNotMatch(html, /noindex/);
});

test('escapes creator content in every tag', async (t) => {
  stubSupabase(t, {
    get_published_storefront: {
      handle: 'evil',
      display_name: '"><script>alert(1)</script>',
      bio: `Tom & Jerry's <b>"best"</b>${RLO}\u0000 page`,
      design: { heroImage: 'javascript:alert(1)', avatarUrl: 'https://cdn.example.com/x.png?a="b"&c=<d>' },
    },
  });
  const response = await worker.fetch(page('/s/evil'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  const html = await response.text();
  const head = html.slice(0, html.indexOf('</head>'));
  assert.doesNotMatch(head, /<script>/);
  assert.match(head, /<title>&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt; \(@evil\) \| Fanatic<\/title>/);
  assert.match(head, /content="Tom &amp; Jerry&#39;s &lt;b&gt;&quot;best&quot;&lt;\/b&gt; page"/);
  assert.doesNotMatch(head, /javascript:/);
  assert.match(head, /og:image" content="https:\/\/cdn.example.com\/x.png\?a=%22b%22&amp;c=%3Cd%3E"/);
});

test('link-preview bots that send */* or no Accept header get the preview', async (t) => {
  stubSupabase(t, { get_published_storefront: STORE });
  for (const accept of ['*/*', null]) {
    const response = await worker.fetch(page('/s/priya', { accept }), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /og:image/);
  }
});

test('landing pages and media kits get their own previews', async (t) => {
  const calls = stubSupabase(t, {
    get_published_landing_page: { creator_handle: 'priya', creator_name: 'Priya Rao', slug: 'meal-plan', title: 'Meal plan', description: 'Four weeks of dinners.', image_url: '', design: { heroImage: 'https://cdn.example.com/lp.jpg' } },
    get_published_media_kit: { handle: 'priya', display_name: 'Priya Rao', avatar_url: 'https://cdn.example.com/a.png', kit: { headline: 'Food for busy people', niche: 'Food' } },
  });
  let html = await (await worker.fetch(page('/p/old-handle/meal-plan'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' })).text();
  assert.match(html, /<title>Meal plan \| Priya Rao<\/title>/);
  assert.match(html, /og:image" content="https:\/\/cdn.example.com\/lp.jpg"/);
  assert.match(html, /canonical" href="https:\/\/fanatic.page\/p\/priya\/meal-plan"/);
  assert.match(html, /og:type" content="website"/);
  html = await (await worker.fetch(page('/k/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' })).text();
  assert.match(html, /<title>Priya Rao: media kit · Food<\/title>/);
  assert.match(html, /name="description" content="Food for busy people"/);
  assert.match(html, /canonical" href="https:\/\/fanatic.page\/k\/priya"/);
  assert.deepEqual(calls.map((call) => call.params), [{ p_storefront_handle: 'old-handle', p_slug: 'meal-plan' }, { p_storefront_handle: 'priya' }]);
});

test('unknown or unpublished handles keep the generic tags and get noindex', async (t) => {
  stubSupabase(t, { get_published_storefront: [] });
  const response = await worker.fetch(page('/s/nobody'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.match(html, /<title>Fanatic — Your creator studio<\/title>/);
  assert.equal(count(html, 'og:title'), 1);
});

test('malformed handles never reach Supabase', async (t) => {
  const calls = stubSupabase(t, {});
  const response = await worker.fetch(page('/s/a%22%3E%3Cscript%3E'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  assert.equal(calls.length, 0);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
});

test('Supabase errors and timeouts serve the plain index.html', async (t) => {
  stubSupabase(t, { get_published_storefront: 500 });
  let response = await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  let html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-fanatic-preview'), 'error');
  assert.equal(response.headers.get('x-robots-tag'), null);
  assert.match(html, /<title>Fanatic — Your creator studio<\/title>/);
  assert.doesNotMatch(html, /noindex/);

  stubSupabase(t, { get_published_storefront: (init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  const started = Date.now();
  response = await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  html = await response.text();
  assert.ok(Date.now() - started < 3000, 'gave up after the timeout');
  assert.equal(response.headers.get('x-fanatic-preview'), 'error');
  assert.match(html, /<title>Fanatic — Your creator studio<\/title>/);

  stubSupabase(t, { get_published_storefront: () => { throw new TypeError('network down'); } });
  response = await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<div id="root">/);
});

test('missing config (unreplaced Vite placeholders) serves the plain page without lookups', async (t) => {
  const calls = stubSupabase(t, { get_published_storefront: STORE });
  const html = INDEX_HTML.replace(SUPABASE, '%VITE_SUPABASE_URL%').replace(ANON_KEY, '%VITE_SUPABASE_ANON_KEY%');
  const response = await worker.fetch(page('/s/priya'), { ASSETS: assets(html), PLATFORM_HOSTS: 'fanatic.page' });
  assert.equal(calls.length, 0);
  assert.equal(response.headers.get('x-fanatic-preview'), 'unconfigured');
  assert.equal(await response.text(), html);
});

test('env config wins over the meta tags', async (t) => {
  const calls = stubSupabase(t, { get_published_storefront: STORE });
  await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page', SUPABASE_URL: 'https://other.supabase.co/', SUPABASE_ANON_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz' });
  assert.equal(calls[0].url, 'https://other.supabase.co/rest/v1/rpc/get_published_storefront');
  assert.equal(calls[0].init.headers.apikey, 'sb_publishable_abcdefghijklmnopqrstuvwxyz');
});

test('non-HTML and non-GET requests pass through untouched', async (t) => {
  const calls = stubSupabase(t, { get_published_storefront: STORE });
  const env = { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' };
  let response = await worker.fetch(page('/assets/app.js', { accept: '*/*' }), env);
  assert.equal(await response.text(), 'asset');
  response = await worker.fetch(page('/api/thing', { accept: '*/*' }), env);
  assert.equal(response.status, 404);
  response = await worker.fetch(page('/s/priya', { accept: 'application/json' }), env);
  assert.equal(response.status, 404);
  response = await worker.fetch(page('/s/priya', { method: 'POST' }), env);
  assert.equal(response.status, 404);
  response = await worker.fetch(page('/s/priya', { method: 'HEAD' }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-fanatic-preview'), null);
  assert.equal(calls.length, 0);
});

test('lookups are cached (memory and caches.default)', async (t) => {
  const calls = stubSupabase(t, { get_published_storefront: STORE });
  const store = new Map();
  const originalCaches = globalThis.caches;
  globalThis.caches = { default: {
    match: async (request) => store.get(request.url)?.clone(),
    put: async (request, response) => { store.set(request.url, response); },
  } };
  t.after(() => { globalThis.caches = originalCaches; });
  await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  assert.equal(calls.length, 1, 'memory cache');
  assert.equal(store.size, 1);
  const [cacheKey] = store.keys();
  assert.match(cacheKey, /^https:\/\/fanatic.page\/__fanatic\/preview-cache\//);
  assert.match(store.get(cacheKey).headers.get('cache-control'), /max-age=60/);
  internals.resetCache();
  const html = await (await worker.fetch(page('/s/priya'), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' })).text();
  assert.equal(calls.length, 1, 'edge cache');
  assert.match(html, /Priya Rao/);
});

test('custom domain: / serves the creator storefront with the handle for the SPA', async (t) => {
  const calls = stubSupabase(t, { resolve_custom_domain: { handle: 'priya' }, get_published_storefront: STORE });
  const env = { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' };
  const response = await worker.fetch(page('/', { host: 'links.priya.in' }), env);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<meta name="fanatic:custom-domain-handle" content="priya" \/>/);
  assert.match(html, /canonical" href="https:\/\/links.priya.in\/"/);
  assert.match(html, /<title>Priya Rao \(@priya\) \| Fanatic<\/title>/);
  assert.deepEqual(calls.map((call) => [call.name, call.params]), [
    ['resolve_custom_domain', { p_host: 'links.priya.in' }],
    ['get_published_storefront', { p_storefront_handle: 'priya' }],
  ]);

  // Other creators' pages don't exist on this domain.
  stubSupabase(t, { resolve_custom_domain: { handle: 'priya' }, get_published_storefront: { ...STORE, handle: 'someone' } });
  const foreign = await worker.fetch(page('/s/someone', { host: 'links.priya.in' }), env);
  assert.equal(foreign.headers.get('x-robots-tag'), 'noindex');
  assert.match(await foreign.text(), /custom-domain-handle" content="priya"/);

  // Manage links made on the custom domain keep working there.
  stubSupabase(t, { resolve_custom_domain: { handle: 'priya' } });
  const manage = await worker.fetch(page(`/m/${'a'.repeat(64)}`, { host: 'links.priya.in' }), env);
  assert.match(await manage.text(), /custom-domain-handle" content="priya"/);
});

test('custom domain: platform hosts, local hosts and unknown domains serve the app as before', async (t) => {
  const calls = stubSupabase(t, { resolve_custom_domain: [] });
  const env = { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page, app.fanatic.page' };
  for (const host of ['fanatic.page', 'app.fanatic.page', 'localhost:8787', '127.0.0.1', 'example.test']) {
    const response = await worker.fetch(page('/', { host }), env);
    assert.equal(await response.text(), INDEX_HTML, host);
  }
  assert.equal(calls.length, 0);

  const response = await worker.fetch(page('/', { host: 'unknown.example.org' }), env);
  const html = await response.text();
  assert.equal(calls.length, 1);
  assert.doesNotMatch(html, /custom-domain-handle/);
  assert.doesNotMatch(html, /noindex/);

  const disabled = stubSupabase(t, { resolve_custom_domain: { handle: 'priya' } });
  await worker.fetch(page('/', { host: 'links.priya.in' }), { ...env, CUSTOM_DOMAINS: '0' });
  assert.equal(disabled.length, 0);
});

test('custom domain: a failed lookup falls back to the plain page', async (t) => {
  stubSupabase(t, { resolve_custom_domain: 503 });
  const response = await worker.fetch(page('/', { host: 'links.priya.in' }), { ASSETS: assets(), PLATFORM_HOSTS: 'fanatic.page' });
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /custom-domain-handle/);
});

test('preview helpers', () => {
  assert.equal(internals.escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(internals.cleanText(`  a\n\tb\u0007c${RLO}d  `), 'a b c d');
  assert.equal(internals.cleanText('x'.repeat(10), 5), 'xxxx…');
  assert.equal(internals.cleanText('😀😀😀', 2), '😀…');
  assert.equal(internals.httpsUrl('http://cdn.example.com/a.png'), '');
  assert.equal(internals.httpsUrl('javascript:alert(1)'), '');
  assert.equal(internals.httpsUrl('https://user:pw@cdn.example.com/a.png'), '');
  assert.equal(internals.httpsUrl('https://cdn.example.com/a b.png'), 'https://cdn.example.com/a%20b.png');
  assert.deepEqual(internals.previewRoute('/s/Maya/'), { kind: 'storefront', handle: 'maya', slug: undefined });
  assert.equal(internals.previewRoute('/p/maya/x').invalid, true);
  assert.equal(internals.previewRoute('/s/maya/extra'), null);
  assert.equal(internals.previewRoute('/'), null);
  assert.equal(internals.readMeta('<meta content="a&amp;b" name="x">', 'x'), 'a&b');
  assert.equal(internals.readConfig('<meta name="fanatic:supabase-url" content="javascript:alert(1)"><meta name="fanatic:supabase-anon-key" content="aaaaaaaaaaaaaaaaaaaaaaaa">'), null);
  assert.equal(internals.readConfig('<meta name="fanatic:supabase-url" content="http://evil.example.com"><meta name="fanatic:supabase-anon-key" content="aaaaaaaaaaaaaaaaaaaaaaaa">'), null);
  assert.deepEqual(internals.readConfig('', { SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_ANON_KEY: 'aaaaaaaaaaaaaaaaaaaaaaaa' }), { supabaseUrl: 'http://127.0.0.1:54321', anonKey: 'aaaaaaaaaaaaaaaaaaaaaaaa' });
  assert.equal(internals.isCustomDomainCandidate('links.priya.in'), true);
  assert.equal(internals.isCustomDomainCandidate('[::1]'), false);
  assert.equal(internals.isCustomDomainCandidate('10.0.0.1'), false);
  assert.equal(internals.isCustomDomainCandidate('priya.local'), false);

  // Re-injecting replaces, never duplicates, and keeps tags the worker doesn't own.
  const meta = internals.storefrontPreview(STORE, 'https://fanatic.page/s/priya');
  const once = internals.injectHead(INDEX_HTML, { meta });
  const twice = internals.injectHead(once, { meta, noindex: true });
  for (const tag of ['<title>', 'og:title', 'og:image"', 'twitter:card', 'rel="canonical"', 'name="description"']) assert.equal(count(twice, tag), 1, tag);
  assert.equal(count(twice, 'noindex'), 1);
  assert.match(twice, /og:site_name/);
  assert.match(twice, /fanatic:supabase-url/);
  assert.equal(internals.injectHead('<html><body>no head</body></html>', { meta }), '<html><body>no head</body></html>');
  assert.equal(internals.storefrontPreview({ handle: 'a-b', display_name: '', bio: '', design: null }, '').title, 'a-b (@a-b) | Fanatic');
  assert.equal(internals.buildHeadTags({ meta: { ...meta, image: '' } }).find((tag) => tag.includes('twitter:card')), '<meta name="twitter:card" content="summary" />');
});
