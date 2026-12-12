import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultAvailability, dateTimeInputToISOString, formatCalendarDate, formatDateTimeInput, getCalendarDateKeys, validateAvailability } from '../src/appointments.js';
import { BLOCK_CATALOG, DESIGN_TEMPLATES, SOCIAL_PLATFORMS, designVariables, getVideoEmbedUrl, normalizeDesign, normalizeSocialLinks, normalizeWebUrl, sanitizePublishedBlocks, validateCreatorPage } from '../src/storefront.js';

test('only accepts HTTP and HTTPS destinations', () => {
  assert.equal(normalizeWebUrl('https://example.com/offer'), 'https://example.com/offer');
  assert.equal(normalizeWebUrl('javascript:alert(1)'), null);
  assert.equal(normalizeWebUrl('not a url'), null);
});

test('keeps only valid supported profile links from signup metadata', () => {
  assert.deepEqual(normalizeSocialLinks([
    { id: 'ig-link', platform: 'Instagram', url: 'https://instagram.com/creator' },
    { id: 'bad-link', platform: 'Instagram', url: 'javascript:alert(1)' },
    { id: 'unsupported', platform: 'Email', url: 'https://example.com' },
    { platform: 'YouTube', url: 'https://youtube.com/@creator' },
  ]), [
    { id: 'ig-link', platform: 'Instagram', url: 'https://instagram.com/creator' },
    { id: 'social-4', platform: 'YouTube', url: 'https://youtube.com/@creator' },
  ]);
  assert.deepEqual(normalizeSocialLinks(null), []);
});

test('normalizes YouTube and Vimeo links to trusted embed hosts', () => {
  assert.equal(getVideoEmbedUrl('https://youtu.be/abc123?t=20'), 'https://www.youtube-nocookie.com/embed/abc123');
  assert.equal(getVideoEmbedUrl('https://www.youtube.com/watch?v=abc123'), 'https://www.youtube-nocookie.com/embed/abc123');
  assert.equal(getVideoEmbedUrl('https://vimeo.com/123456'), 'https://player.vimeo.com/video/123456');
  assert.equal(getVideoEmbedUrl('https://example.com/video'), null);
});

test('falls back to safe design values for invalid stored options', () => {
  const design = normalizeDesign({
    background: 'url(javascript:alert(1))',
    font: 'remote-font',
    avatarUrl: 'javascript:alert(1)',
    heroImage: 'javascript:alert(1)',
    template: 'untrusted-template',
    layout: 'untrusted-layout',
  });

  assert.equal(design.background, '#f0e9de');
  assert.equal(design.font, 'editorial');
  assert.equal(design.avatarUrl, '');
  assert.equal(design.heroImage, '');
  assert.equal(design.template, 'paper-editorial');
  assert.equal(design.layout, 'stack');
});

test('chooses a readable foreground for filled accent buttons', () => {
  assert.equal(designVariables({ accent: '#a46f54' })['--store-action-text'], '#202019');
  assert.equal(designVariables({ accent: '#547552' })['--store-action-text'], '#f7f5f0');
});

test('normalizes template, hero, and gallery design settings', () => {
  const design = normalizeDesign({
    template: 'blue-hour',
    heroImage: 'https://images.example.com/cover.jpg',
    heroOverlay: 120,
    heroPosition: 'top',
    heroTextColor: 'light',
    avatarShape: 'square',
    layout: 'carousel',
  });

  assert.equal(design.template, 'blue-hour');
  assert.equal(design.heroImage, 'https://images.example.com/cover.jpg');
  assert.equal(design.heroOverlay, 90);
  assert.equal(design.heroPosition, 'top');
  assert.equal(design.avatarShape, 'square');
  assert.equal(design.layout, 'carousel');
  assert.equal(designVariables(design)['--store-hero-copy'], '#fff');
});

test('supports the premium image-led templates and icon social links', () => {
  const templateIds = DESIGN_TEMPLATES.map((template) => template.id);
  assert.equal(new Set(templateIds).size, templateIds.length);
  for (const id of ['portrait-stage', 'atelier-objects', 'listening-room', 'field-journal', 'afterglow', 'voltage', 'petal-press', 'open-folio']) {
    assert.ok(templateIds.includes(id));
    assert.equal(normalizeDesign({ template: id }).template, id);
  }
  assert.equal(normalizeDesign({ socialStyle: 'icons' }).socialStyle, 'icons');
  assert.ok(SOCIAL_PLATFORMS.includes('Facebook'));
});

test('keeps ecommerce product links out of the creator content picker', () => {
  assert.equal(BLOCK_CATALOG.some((block) => block.type === 'product'), false);
  assert.ok(BLOCK_CATALOG.some((block) => block.type === 'download'));
  assert.ok(BLOCK_CATALOG.some((block) => block.type === 'webinar'));
});

test('validates booking availability and external paid offer links before publish', () => {
  assert.match(validateCreatorPage([{ type: 'booking', active: true, title: 'Book a call', url: '' }], []), /valid timezone/);
  assert.equal(validateCreatorPage([{ type: 'booking', active: true, title: 'Book a call', availability: createDefaultAvailability() }], []), '');
  // Paid bookings are sold natively: they need active payouts and a price.
  assert.match(validateCreatorPage([{ type: 'booking', active: true, access: 'paid', availability: createDefaultAvailability() }], []), /Connect payouts/);
  assert.match(validateCreatorPage([{ type: 'booking', active: true, access: 'paid', availability: createDefaultAvailability() }], [], { payoutsActive: true }), /price of at least/);
  assert.equal(validateCreatorPage([{ type: 'booking', active: true, access: 'paid', price: '999', availability: createDefaultAvailability() }], [], { payoutsActive: true }), '');
  assert.match(validateCreatorPage([{ type: 'podcast', active: true, access: 'paid', url: 'https://example.com/access', price: '' }], []), /price in INR/);
  assert.equal(validateCreatorPage([{ type: 'podcast', active: true, access: 'paid', url: 'https://example.com/access', price: '499' }], []), '');
  assert.equal(validateCreatorPage([{ type: 'image', active: true, title: 'Gallery', imageUrl: 'https://images.example.com/photo.jpg' }], []), '');
  assert.match(validateCreatorPage([{ type: 'image', active: true, title: 'Gallery', imageUrl: 'javascript:alert(1)' }], []), /valid image address/);
  assert.match(validateCreatorPage([{ type: 'affiliate', active: true, title: 'Tool', url: 'https://example.com' }], []), /affiliate disclosure/);
  assert.equal(validateCreatorPage([{ type: 'video', active: true, title: 'Video', url: 'https://youtu.be/abc' }], []), '');
  assert.match(validateCreatorPage([{ type: 'product', active: true, title: 'Product', url: 'https://example.com', price: 'free!' }], []), /product price/);
  assert.match(validateCreatorPage([], [{ platform: 'Instagram', url: 'javascript:alert(1)' }]), /social link/);
});

test('requires a valid uploaded file and signup mode for downloadable content', () => {
  const file = {
    type: 'download',
    id: 'resource-1',
    title: 'Field guide',
    active: true,
    access: 'lead',
    filePath: '123e4567-e89b-12d3-a456-426614174000/9b7c3d21-guide.pdf',
    fileName: 'guide.pdf',
  };
  assert.equal(validateCreatorPage([file], []), '');
  assert.match(validateCreatorPage([{ ...file, filePath: '../guide.pdf' }], []), /uploaded file/);
  assert.match(validateCreatorPage([{ ...file, access: 'paid', price: '199' }], []), /Connect payouts/);
  assert.equal(validateCreatorPage([{ ...file, access: 'paid', price: '199' }], [], { payoutsActive: true }), '');
  assert.match(validateCreatorPage([{ ...file, access: 'gift' }], []), /free, require an email signup, or be paid/);
});

test('validates webinar details and removes meeting URLs from published blocks', () => {
  const webinar = {
    type: 'webinar',
    id: 'session-1',
    title: 'Open studio',
    active: true,
    startsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    timezone: 'Asia/Kolkata',
    capacity: 45,
    meetingUrl: 'https://meet.google.com/abc-defg-hij',
  };
  assert.equal(validateCreatorPage([webinar], []), '');
  assert.match(validateCreatorPage([{ ...webinar, capacity: 501 }], []), /capacity between 1 and 500/);
  // Past sessions remain publishable (shown as ended, with the replay if set).
  assert.equal(validateCreatorPage([{ ...webinar, startsAt: '2020-01-01T00:00:00.000Z' }], []), '');
  assert.match(validateCreatorPage([{ ...webinar, startsAt: '' }], []), /start time/);
  assert.deepEqual(sanitizePublishedBlocks([webinar]), [{
    type: 'webinar',
    id: 'session-1',
    title: 'Open studio',
    active: true,
    startsAt: webinar.startsAt,
    timezone: 'Asia/Kolkata',
    capacity: 45,
  }]);
});

test('creates timezone-aware calendar days and rejects invalid availability', () => {
  const days = getCalendarDateKeys('Asia/Kolkata', 2, new Date('2026-01-01T20:00:00.000Z'));
  assert.deepEqual(days, ['2026-01-02', '2026-01-03']);
  assert.equal(formatCalendarDate('2026-01-02', { weekday: 'short' }), 'Fri');
  const availability = createDefaultAvailability('Asia/Kolkata');
  assert.equal(validateAvailability(availability), '');
  assert.match(validateAvailability({ ...availability, timezone: 'Not/A_Timezone' }), /valid timezone/);
  assert.match(validateAvailability({ ...availability, weekly: availability.weekly.map((day) => ({ ...day, enabled: false })) }), /at least one day/);
});

test('converts webinar local times using its selected timezone and rejects DST gaps', () => {
  const startsAt = dateTimeInputToISOString('2026-03-01T10:30', 'Asia/Kolkata');
  assert.equal(startsAt, '2026-03-01T05:00:00.000Z');
  assert.equal(formatDateTimeInput(startsAt, 'Asia/Kolkata'), '2026-03-01T10:30');
  assert.equal(dateTimeInputToISOString('2026-03-08T02:30', 'America/New_York'), '');
  assert.equal(dateTimeInputToISOString('2026-03-08T03:30', 'America/New_York'), '2026-03-08T07:30:00.000Z');
});

test('slugifies handles and keeps hyphens while typing', async () => {
  const { slugify, sanitizeSlugInput, HANDLE_PATTERN } = await import('../src/storefront.js');
  assert.equal(slugify('Fanatic Test'), 'fanatic-test');
  assert.equal(slugify('  --Maya   Sen!!-- '), 'maya-sen');
  assert.equal(slugify('a'.repeat(29) + '-b'), 'a'.repeat(29), 'truncation never leaves a trailing hyphen');
  assert.equal(slugify('summer-guide-' + 'x'.repeat(60), 50).length, 50);
  assert.equal(sanitizeSlugInput('fanatic-'), 'fanatic-', 'trailing hyphen survives typing');
  assert.equal(sanitizeSlugInput('Fanatic--Test 1212'), 'fanatic-test-1212');
  assert.equal(sanitizeSlugInput('-lead'), 'lead');
  assert.ok(HANDLE_PATTERN.test(slugify(sanitizeSlugInput('fanatic-test-'))));
  assert.ok(!HANDLE_PATTERN.test('ab'));
});
