import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_DESIGN, DESIGN_TEMPLATES, offerPoints, offerPricing, profileHighlights, templateDesign, validateCreatorPage } from '../src/storefront.js';
import { TEMPLATE_EXAMPLES, exampleContent } from '../src/template-examples.js';

const LEGACY_IDS = ['after-hours', 'afterglow', 'paper-editorial', 'studio-orange', 'portrait-stage', 'soft-focus', 'blue-hour', 'voltage', 'atelier-objects', 'listening-room', 'gallery-noir', 'petal-press', 'field-journal', 'field-notes', 'clean-mono', 'open-folio'];

test('keeps every saved template id and hides the first set from the picker', () => {
  const ids = DESIGN_TEMPLATES.map((template) => template.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of LEGACY_IDS) {
    const template = DESIGN_TEMPLATES.find((item) => item.id === id);
    assert.ok(template, `${id} must stay: creators' saved designs reference it`);
    assert.equal(template.legacy, true);
  }
  assert.ok(DESIGN_TEMPLATES.filter((template) => !template.legacy).length >= 8);
  // Saved pages without a template keep the original default.
  assert.equal(DEFAULT_DESIGN.template, 'paper-editorial');
});

test('every template has example content with offers, and new ones show proof', () => {
  for (const template of DESIGN_TEMPLATES) {
    const example = exampleContent(template.id);
    assert.ok(example, `${template.id} needs an example`);
    assert.ok(example.blocks.some((block) => ['booking', 'download', 'webinar', 'course'].includes(block.type)), `${template.id} example should sell something`);
    if (template.legacy) continue;
    assert.ok(example.badge && example.highlights?.length === 3, `${template.id} example needs a badge and three highlights`);
    assert.ok(example.blocks.some((block) => block.type === 'testimonial'), `${template.id} example needs a testimonial`);
    assert.equal(validateCreatorPage(example.blocks.filter((block) => block.type === 'testimonial').map((block, index) => ({ ...block, id: `t${index}`, active: true })), []), '');
  }
  assert.equal(Object.keys(TEMPLATE_EXAMPLES).length, DESIGN_TEMPLATES.length);
});

test('templateDesign copies only design settings', () => {
  const design = templateDesign(DESIGN_TEMPLATES.find((template) => template.id === 'launch'));
  assert.equal(design.template, 'launch');
  assert.equal('name' in design || 'description' in design || 'legacy' in design || 'id' in design, false);
});

test('prices show a saving only when the original price is higher', () => {
  assert.deepEqual(offerPricing({ type: 'download', access: 'paid', price: '999', compareAtPrice: '1499' }), { free: false, price: '₹999', compareAt: '₹1,499', saving: 33 });
  assert.equal(offerPricing({ type: 'download', access: 'paid', price: '999', compareAtPrice: '500' }).compareAt, '');
  assert.equal(offerPricing({ type: 'download', access: 'paid', price: '999', compareAtPrice: 'abc' }).saving, 0);
  assert.equal(offerPricing({ type: 'booking', access: 'free', price: '999' }).price, '');
  assert.equal(offerPricing({ type: 'booking', access: 'free' }).free, true);
  assert.equal(offerPricing({ type: 'link', access: 'free' }).free, false);
  assert.equal(offerPricing({ type: 'product', price: '1250.50' }).price, '₹1,250.50');
});

test('parses included points and profile highlights defensively', () => {
  assert.deepEqual(offerPoints('- One\n• Two\n\n✓ Three\n4\n5\n6'), ['One', 'Two', 'Three', '4', '5']);
  assert.deepEqual(offerPoints(undefined), []);
  assert.deepEqual(profileHighlights([{ value: '48k', label: 'followers' }, { value: '', label: 'empty' }, null, { value: '4.9★', label: 'rating' }, { value: 'x', label: 'y' }, { value: 'z', label: 'w' }]),
    [{ value: '48k', label: 'followers' }, { value: '4.9★', label: 'rating' }, { value: 'x', label: 'y' }]);
  assert.deepEqual(profileHighlights('not a list'), []);
});

test('validates original prices, badges, and testimonials before publish', () => {
  const paid = { id: 'p', type: 'course', active: true, title: 'Course', url: 'https://example.com', access: 'paid', price: '999' };
  assert.equal(validateCreatorPage([{ ...paid, compareAtPrice: '1499' }], []), '');
  assert.match(validateCreatorPage([{ ...paid, compareAtPrice: '999' }], []), /original price/);
  assert.match(validateCreatorPage([{ ...paid, compareAtPrice: '12abc' }], []), /original price/);
  assert.equal(validateCreatorPage([{ ...paid, access: 'free', compareAtPrice: '1' }], []), '');
  assert.match(validateCreatorPage([{ ...paid, badge: 'x'.repeat(25) }], []), /badge/);
  assert.match(validateCreatorPage([{ id: 't', type: 'testimonial', active: true, title: '', copy: 'Great' }], []), /name/);
  assert.match(validateCreatorPage([{ id: 't', type: 'testimonial', active: true, title: 'Riya', copy: ' ' }], []), /Riya/);
  assert.match(validateCreatorPage([{ id: 't', type: 'testimonial', active: true, title: 'Riya', copy: 'Great', imageUrl: 'javascript:alert(1)' }], []), /photo/);
  assert.equal(validateCreatorPage([{ id: 't', type: 'testimonial', active: true, title: 'Riya', copy: 'Great' }], []), '');
});
