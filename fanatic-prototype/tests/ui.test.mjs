import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIcs } from '../src/ics.js';
import { resolveRoute } from '../src/routes.js';

test('ics output folds long lines, escapes text, and adds an alarm', () => {
  const ics = buildIcs({ uid: 'abc', start: '2030-01-01T10:00:00Z', end: '2030-01-01T10:30:00Z', title: 'Call; with, me', description: 'x'.repeat(200), location: 'https://meet.example.com/a' });
  assert.match(ics, /SUMMARY:Call\\; with\\, me/);
  assert.match(ics, /DTSTART:20300101T100000Z/);
  assert.match(ics, /BEGIN:VALARM/);
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, `line too long: ${line.length}`);
});

test('routes map paths to pages and unknown paths to 404', () => {
  assert.deepEqual(resolveRoute('/s/Maya'), { name: 'storefront', handle: 'maya' });
  assert.deepEqual(resolveRoute('/p/maya/launch/'), { name: 'landing', handle: 'maya', slug: 'launch' });
  assert.equal(resolveRoute(`/m/${'a'.repeat(64)}`).name, 'manage');
  assert.equal(resolveRoute('/m/short').name, 'not-found');
  assert.deepEqual(resolveRoute('/privacy'), { name: 'policy', kind: 'privacy' });
  assert.equal(resolveRoute('/').name, 'studio');
  assert.equal(resolveRoute('/wp-admin').name, 'not-found');
});
