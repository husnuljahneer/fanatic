import assert from 'node:assert/strict';
import test from 'node:test';
import QRCode from 'qrcode';
import {
  domainRecords, formatFollowers, isApexDomain, kitAccent, kitUrl, normalizeCustomDomain, normalizeMediaKit,
  prepareMediaKit, qrColors, qrFileName, qrGeometry, qrOptions, qrSvg, totalFollowers,
} from '../src/platform.js';
import {
  consentKey, createPixelTracker, normalizePixelIds, offerParams, pixelCalls, readConsent, validPixelIds, writeConsent,
} from '../src/pixels.js';
import { readCustomDomainHandle, resolveDomainRoute, resolveRoute } from '../src/routes.js';
import { contrastRatio } from '../src/storefront.js';
import {
  cnameTargets, describeTxtMiss, dohUrl, normalizeTarget, parseTxtData, txtMatches, txtRecordName, txtValues,
} from '../supabase/functions/verify-domain/dns.ts';

// ---------------------------------------------------------------------------
// Custom domains
// ---------------------------------------------------------------------------

test('custom domain input is normalised to lower-case ASCII', () => {
  assert.deepEqual(normalizeCustomDomain('Links.Priya.IN'), { domain: 'links.priya.in', error: '' });
  assert.equal(normalizeCustomDomain('https://links.priya.in/').domain, 'links.priya.in');
  assert.equal(normalizeCustomDomain(' links.priya.in. ').domain, 'links.priya.in');
  assert.equal(normalizeCustomDomain('priya.in').domain, 'priya.in');
  // IDNs become punycode, which is what DNS and the database store.
  assert.match(normalizeCustomDomain('लिंक.भारत').domain, /^xn--[a-z0-9-]+\.xn--[a-z0-9-]+$/);
  assert.equal(normalizeCustomDomain('bücher.example.in').domain, 'xn--bcher-kva.example.in');
});

test('custom domain input rejects paths, ports, IPs, platform and reserved domains', () => {
  for (const input of [
    '', 'links.priya.in/shop', 'links.priya.in:8443', 'https://user:pw@links.priya.in', 'links.priya.in?x=1',
    '192.168.1.10', '[::1]', 'localhost', 'intranet', 'printer.local', 'my.test',
    'fanatic.page', 'shop.fanatic.page', 'proj.supabase.co', 'ab--cd.in', '-x.priya.in', 'a..b.in',
    `${'a'.repeat(64)}.in`, 'ftp://links.priya.in', 'javascript:alert(1)',
  ]) {
    const result = normalizeCustomDomain(input);
    assert.equal(result.domain, '', input);
    assert.ok(result.error, input);
  }
});

test('DNS records and apex detection', () => {
  assert.equal(isApexDomain('priya.in'), true);
  assert.equal(isApexDomain('priya.co.in'), true);
  assert.equal(isApexDomain('links.priya.in'), false);
  assert.equal(isApexDomain('links.priya.co.in'), false);
  const [txt, cname] = domainRecords('links.priya.in', 'fanatic-verify-abc', 'domains.fanatic.page');
  assert.deepEqual([txt.type, txt.name, txt.value], ['TXT', '_fanatic.links.priya.in', 'fanatic-verify-abc']);
  assert.deepEqual([cname.type, cname.name, cname.value], ['CNAME', 'links.priya.in', 'domains.fanatic.page']);
  assert.equal(domainRecords('priya.in', 't', 'x.y')[1].type, 'ALIAS / ANAME');
});

test('DoH helpers parse TXT answers and match the token exactly', () => {
  const token = 'fanatic-verify-0123456789abcdef0123456789abcdef';
  const ok = { Status: 0, Answer: [{ type: 5, data: 'x.example.' }, { type: 16, data: '"v=spf1 -all"' }, { type: 16, data: `"${token}"` }] };
  assert.equal(txtRecordName('links.priya.in'), '_fanatic.links.priya.in');
  assert.equal(dohUrl('_fanatic.links.priya.in', 'TXT'), 'https://cloudflare-dns.com/dns-query?name=_fanatic.links.priya.in&type=TXT');
  assert.equal(txtMatches(ok, token), true);
  assert.equal(txtMatches(ok, `${token}x`), false);
  assert.equal(txtMatches(ok, ''), false);
  assert.equal(txtMatches({ Status: 0, Answer: [{ type: 16, data: `"${token.slice(0, 20)}" "${token.slice(20)}"` }] }, token), true, 'split strings are joined');
  assert.equal(parseTxtData('"say \\"hi\\""'), 'say "hi"');
  assert.deepEqual(txtValues({ Status: 3 }), []);
  assert.equal(txtMatches({ Status: 2, Answer: [{ type: 16, data: `"${token}"` }] }, token), false, 'SERVFAIL never verifies');
  assert.deepEqual(cnameTargets({ Status: 0, Answer: [{ type: 5, data: 'Domains.Fanatic.page.' }] }), ['domains.fanatic.page']);
  assert.match(describeTxtMiss({ Status: 3 }, '_fanatic.x.in'), /No DNS record/);
  assert.match(describeTxtMiss({ Status: 0, Answer: [{ type: 16, data: '"other"' }] }, '_fanatic.x.in'), /not the one shown/);
  assert.match(describeTxtMiss(null, '_fanatic.x.in'), /Couldn't reach DNS/);
  assert.equal(normalizeTarget('https://Domains.Fanatic.page/'), 'domains.fanatic.page');
  assert.equal(normalizeTarget('not a host'), '');
  assert.equal(normalizeTarget(''), '');
});

test('custom-domain routing in the SPA', () => {
  assert.deepEqual(resolveRoute('/k/Priya'), { name: 'media-kit', handle: 'priya' });
  assert.deepEqual(resolveDomainRoute('/', ''), { name: 'studio' });
  assert.deepEqual(resolveDomainRoute('/', 'priya'), { name: 'storefront', handle: 'priya', customDomain: true });
  assert.deepEqual(resolveDomainRoute('/s/priya', 'priya'), { name: 'storefront', handle: 'priya' });
  assert.equal(resolveDomainRoute('/s/someone', 'priya').name, 'not-found');
  assert.equal(resolveDomainRoute('/p/someone/launch', 'priya').name, 'not-found');
  assert.equal(resolveDomainRoute('/k/someone', 'priya').name, 'not-found');
  assert.equal(resolveDomainRoute('/k/priya', 'priya').name, 'media-kit');
  assert.equal(resolveDomainRoute(`/m/${'a'.repeat(64)}`, 'priya').name, 'manage');
  const doc = (content) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) });
  assert.equal(readCustomDomainHandle(doc('priya')), 'priya');
  assert.equal(readCustomDomainHandle(doc('"><x')), '');
  assert.equal(readCustomDomainHandle(doc(null)), '');
  assert.equal(readCustomDomainHandle(undefined), '');
});

// ---------------------------------------------------------------------------
// QR codes
// ---------------------------------------------------------------------------

test('QR colours stay dark on light so phones can scan them', () => {
  assert.deepEqual(qrColors('#141414'), { dark: '#141414', light: '#ffffff', adjusted: false });
  for (const accent of ['#ffde59', '#a6e35a', '#ff8fb1', '#ffffff', '#2f7d18', '#6cc644', 'not-a-colour', '']) {
    const { dark, light } = qrColors(accent);
    assert.ok(contrastRatio(dark, light) >= 4.5, `${accent} -> ${dark}`);
    assert.equal(light, '#ffffff');
  }
  assert.equal(qrColors('#ffde59').adjusted, true);
  assert.equal(qrColors('#2f7d18').dark, '#2f7d18');
  assert.ok(contrastRatio(kitAccent('#ffde59'), '#ffffff') >= 4.5);
});

test('a logo forces error correction H and stays well under its recovery limit', () => {
  assert.deepEqual(qrOptions(), { errorCorrectionLevel: 'M', margin: 4 });
  assert.deepEqual(qrOptions({ logo: true }), { errorCorrectionLevel: 'H', margin: 4 });
  const qr = QRCode.create('https://fanatic.page/s/priya', qrOptions({ logo: true }));
  assert.equal(qr.errorCorrectionLevel.bit, QRCode.create('x', { errorCorrectionLevel: 'H' }).errorCorrectionLevel.bit);
  const geometry = qrGeometry(qr, { logo: true });
  const covered = (geometry.logoBox.size + 2) ** 2;
  assert.ok(covered / qr.modules.size ** 2 < 0.12, `logo covers ${covered} of ${qr.modules.size ** 2} modules`);
  assert.equal(geometry.logoBox.size % 2, 1);
  assert.equal(geometry.total, qr.modules.size + 8);
});

test('QR geometry draws exactly the dark modules (minus the logo box)', () => {
  const qr = QRCode.create('https://links.priya.in/', qrOptions());
  const { path, logoBox } = qrGeometry(qr);
  assert.equal(logoBox, null);
  let painted = 0;
  for (const [, width] of path.matchAll(/h(\d+)v1/g)) painted += Number(width);
  let dark = 0;
  for (let row = 0; row < qr.modules.size; row += 1) for (let col = 0; col < qr.modules.size; col += 1) dark += qr.modules.get(row, col) ? 1 : 0;
  assert.equal(painted, dark);
});

test('QR SVG export is standalone and escaped', () => {
  const qr = QRCode.create('https://fanatic.page/k/priya', qrOptions({ logo: true }));
  const logo = 'data:image/png;base64,iVBORw0KGgo=';
  const svg = qrSvg(qr, { dark: '#2f7d18', logoDataUrl: logo, title: 'QR code for <Priya> & "co"' });
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /<title>QR code for &lt;Priya&gt; &amp; &quot;co&quot;<\/title>/);
  assert.match(svg, /fill="#2f7d18"/);
  assert.match(svg, /<image href="data:image\/png;base64,iVBORw0KGgo="/);
  // Remote or script URLs never end up in the file.
  for (const bad of ['https://cdn.example.com/a.png', 'javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=']) {
    assert.doesNotMatch(qrSvg(qr, { logoDataUrl: bad }), /<image/);
  }
  assert.doesNotMatch(qrSvg(qr, { dark: 'red"/><script>' }), /script/);
  assert.equal(qrFileName('Meal plan: Week 1!'), 'fanatic-qr-meal-plan-week-1');
  assert.equal(qrFileName(''), 'fanatic-qr-page');
});

// ---------------------------------------------------------------------------
// Tracking pixels
// ---------------------------------------------------------------------------

test('pixel ID formats', () => {
  assert.deepEqual(normalizePixelIds({ metaPixelId: ' 1234 5678 9012 345 ', ga4MeasurementId: 'g-abc123def4' }), { metaPixelId: '123456789012345', ga4MeasurementId: 'G-ABC123DEF4', errors: {} });
  assert.deepEqual(normalizePixelIds({}), { metaPixelId: null, ga4MeasurementId: null, errors: {} });
  for (const metaPixelId of ['abc', '12345678901234', '12345678901234567', '1234567890123x5', '<script>']) {
    assert.ok(normalizePixelIds({ metaPixelId }).errors.metaPixelId, metaPixelId);
  }
  for (const ga4MeasurementId of ['UA-12345-1', 'GTM-ABC123', 'G-12', 'G-ABC 123', 'G-ABC123DEF4"><']) {
    assert.ok(normalizePixelIds({ ga4MeasurementId }).errors.ga4MeasurementId, ga4MeasurementId);
  }
  assert.equal(validPixelIds({ meta_pixel_id: '1234567890123456', ga4_measurement_id: 'bad' }).ga4MeasurementId, null);
  assert.equal(validPixelIds({ meta_pixel_id: 'x', ga4_measurement_id: null }), null);
  assert.equal(validPixelIds(null), null);
});

function memoryStorage() {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), map };
}

function fakeBrowser() {
  const scripts = [];
  const win = {};
  const doc = { createElement: () => ({}), head: { append: (node) => scripts.push(node.src) } };
  return { win, doc, scripts };
}

test('consent is stored per handle and defaults to undecided', () => {
  const storage = memoryStorage();
  assert.equal(consentKey('Priya'), 'fanatic:pixel-consent:priya');
  assert.equal(readConsent('priya', storage), null);
  writeConsent('priya', 'granted', storage);
  writeConsent('other', 'anything', storage);
  assert.equal(readConsent('priya', storage), 'granted');
  assert.equal(readConsent('other', storage), 'denied');
  assert.equal(readConsent('third', storage), null);
  assert.equal(readConsent('x', { getItem: () => { throw new Error('blocked'); } }), null);
});

test('nothing loads or fires before consent; declining keeps it that way', () => {
  const { win, doc, scripts } = fakeBrowser();
  const storage = memoryStorage();
  const tracker = createPixelTracker({ win, doc, storage });
  tracker.configure('priya', { metaPixelId: '123456789012345', ga4MeasurementId: 'G-ABC123DEF4' });
  assert.equal(tracker.track('ViewContent', { id: 'b1', title: 'Call', access: 'paid', price: '499' }), false);
  assert.deepEqual(scripts, []);
  assert.equal(win.fbq, undefined);
  tracker.setConsent(false);
  assert.equal(storage.map.get('fanatic:pixel-consent:priya'), 'denied');
  assert.equal(tracker.track('PageView'), false);
  assert.deepEqual(scripts, []);
});

test('after consent: scripts load once, PageView fires, events carry offer data only', () => {
  const { win, doc, scripts } = fakeBrowser();
  const storage = memoryStorage();
  const tracker = createPixelTracker({ win, doc, storage });
  tracker.configure('priya', { metaPixelId: '123456789012345', ga4MeasurementId: 'G-ABC123DEF4' });
  tracker.setConsent(true);
  assert.deepEqual(scripts, ['https://connect.facebook.net/en_US/fbevents.js', 'https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4']);
  const metaCalls = win.fbq.queue.map((args) => [...args]);
  assert.deepEqual(metaCalls.slice(0, 4), [['consent', 'grant'], ['set', 'autoConfig', false, '123456789012345'], ['init', '123456789012345'], ['track', 'PageView']]);
  const gaConfig = win.dataLayer.map((args) => [...args]).find((args) => args[0] === 'config');
  assert.deepEqual(gaConfig, ['config', 'G-ABC123DEF4', { send_page_view: true, allow_google_signals: false, allow_ad_personalization_signals: false }]);

  // The visitor's details are on the object, but only offer fields are sent.
  const block = { id: 'call', title: 'Strategy call', access: 'paid', price: '1,499.50', customer_email: 'buyer@example.com', customer_name: 'Asha', phone: '+91 98765 43210' };
  assert.equal(tracker.track('ViewContent', block), true);
  tracker.track('InitiateCheckout', { id: 'call' });
  tracker.track('Purchase', { id: 'call', valueInr: 1499.5 });
  tracker.track('Lead', { id: 'guide', title: 'Free guide' });
  assert.equal(tracker.track('Subscribe', block), false, 'unknown events are dropped');
  const sent = JSON.stringify([win.fbq.queue.map((args) => [...args]), win.dataLayer.map((args) => [...args])]);
  for (const secret of ['buyer@example.com', 'Asha', '98765']) assert.ok(!sent.includes(secret), secret);
  const track = win.fbq.queue.map((args) => [...args]).filter((args) => args[0] === 'track');
  assert.deepEqual(track.map((args) => args[1]), ['PageView', 'ViewContent', 'InitiateCheckout', 'Purchase', 'Lead']);
  assert.deepEqual(track[2][2], { content_ids: ['call'], content_type: 'product', value: 1499.5, currency: 'INR' }, 'checkout reuses the viewed price');
  assert.deepEqual(track[3][2], { content_ids: ['call'], content_type: 'product', value: 1499.5, currency: 'INR' });
  const gaEvents = win.dataLayer.map((args) => [...args]).filter((args) => args[0] === 'event').map((args) => args[1]);
  assert.deepEqual(gaEvents, ['view_item', 'begin_checkout', 'purchase', 'generate_lead']);

  // Same page, consent withdrawn: vendors are told, nothing else is sent.
  tracker.setConsent(false);
  const before = win.fbq.queue.length;
  assert.equal(tracker.track('Lead', { id: 'guide' }), false);
  assert.deepEqual([...win.fbq.queue.at(-1)], ['consent', 'revoke']);
  assert.equal(win.fbq.queue.length, before);

  // A returning visitor who allowed it before: loads on configure.
  const again = fakeBrowser();
  createPixelTracker({ win: again.win, doc: again.doc, storage }).configure('priya', { metaPixelId: '123456789012345', ga4MeasurementId: null });
  assert.equal(again.scripts.length, 0, 'the earlier decline is remembered');
});

test('only the configured vendor loads', () => {
  const { win, doc, scripts } = fakeBrowser();
  const storage = memoryStorage();
  writeConsent('priya', 'granted', storage);
  const tracker = createPixelTracker({ win, doc, storage });
  tracker.configure('priya', { metaPixelId: null, ga4MeasurementId: 'G-ABC123DEF4' });
  assert.deepEqual(scripts, ['https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4']);
  assert.equal(win.fbq, undefined);
  tracker.configure('priya', null);
  assert.equal(scripts.length, 1);
});

test('pixel event mapping', () => {
  assert.deepEqual(offerParams({ id: 'x'.repeat(100), title: '  A   title ', access: 'free', price: '99' }), { id: 'x'.repeat(80), title: 'A title', value: 0 });
  assert.deepEqual(offerParams({ id: 'b', access: 'paid', price: '₹2,500' }), { id: 'b', title: '', value: 2500 });
  assert.deepEqual(pixelCalls('PageView'), { meta: ['track', 'PageView'], ga4: null });
  assert.deepEqual(pixelCalls('Lead', { id: 'g', title: 'Guide', value: 0 }).ga4, ['event', 'generate_lead', { items: [{ item_id: 'g', item_name: 'Guide' }] }]);
  assert.equal(pixelCalls('Nope'), null);
});

// ---------------------------------------------------------------------------
// Media kit
// ---------------------------------------------------------------------------

test('media kit editor state has defaults for every field', () => {
  const kit = normalizeMediaKit(null);
  assert.equal(kit.platforms.length, 5);
  assert.deepEqual(kit.platforms.map((entry) => entry.platform), ['instagram', 'youtube', 'tiktok', 'x', 'linkedin']);
  assert.deepEqual(kit.contact, { type: 'none', email: '', blockId: '' });
  assert.equal(kit.showStats, true);
  assert.equal(normalizeMediaKit({ showStats: false }).showStats, false);
  assert.equal(normalizeMediaKit({ platforms: [{ platform: 'youtube', followers: 1200 }] }).platforms[1].followers, '1200');
});

test('media kit validation mirrors the server rules', () => {
  const ok = prepareMediaKit({
    headline: '  Food for busy people ',
    platforms: [{ platform: 'instagram', followers: '45,000', url: 'https://Instagram.com/priya' }, { platform: 'x', followers: '' }],
    collaborations: [{ name: 'Spice Co', url: '' }, { name: '  ', url: 'https://x.example.com' }],
    packages: [{ name: 'Reel', priceInr: '₹25,000', description: '' }, { name: 'Story', priceInr: '' }],
    contact: { type: 'booking', blockId: 'call' },
    asOf: '2026-12-01',
  }, { bookingBlockIds: ['call'], today: new Date('2026-12-12T00:00:00Z') });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.kit.headline, 'Food for busy people');
  assert.deepEqual(ok.kit.platforms, [{ platform: 'instagram', followers: '45000', url: 'https://instagram.com/priya' }]);
  assert.deepEqual(ok.kit.collaborations, [{ name: 'Spice Co', url: '' }]);
  assert.deepEqual(ok.kit.packages.map((item) => item.priceInr), ['25000', '']);
  assert.deepEqual(ok.kit.contact, { type: 'booking', blockId: 'call' });

  const bad = prepareMediaKit({
    headline: '',
    platforms: [{ platform: 'youtube', followers: '12.5' }, { platform: 'instagram', followers: '1', url: 'http://insecure.example.com' }],
    collaborations: [{ name: 'X', url: 'javascript:alert(1)' }],
    packages: [{ name: 'Big', priceInr: '100000001' }],
    contact: { type: 'email', email: 'nope' },
    asOf: '2026-02-30',
  });
  assert.equal(bad.errors.length, 7, bad.errors.join('\n'));
  assert.ok(prepareMediaKit({ headline: 'H', asOf: '2999-01-01' }).errors.some((message) => message.includes('future')));
  assert.ok(prepareMediaKit({ headline: 'H', contact: { type: 'booking', blockId: 'gone' } }, { bookingBlockIds: ['call'] }).errors.length === 1);
  assert.equal(kitUrl('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(kitUrl('https://example.com/"><script>'), 'https://example.com/%22%3E%3Cscript%3E');
  assert.equal(kitUrl('ftp://example.com'), null);
  assert.equal(kitUrl(''), '');
});

test('follower formatting', () => {
  assert.equal(formatFollowers(950), '950');
  assert.equal(formatFollowers(45_000), '45K');
  assert.equal(formatFollowers(1_250_000), '1.25M');
  assert.equal(formatFollowers('abc'), '');
  assert.equal(totalFollowers([{ followers: 10 }, { followers: '5' }, { followers: null }]), 15);
});
