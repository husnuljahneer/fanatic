import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOCK_CATALOG, DEFAULT_DESIGN, DESIGN_TEMPLATES, STORE_FONTS, TEMPLATE_NICHES, buttonColors, contrastRatio,
  designFontIds, designVariables, fontStylesheetHref, isStructureBlock, isVisibleNow, normalizeDesign,
  readableTextColor, scheduleState, supportsLinkExtras, templateDesign, validateCreatorPage,
} from '../src/storefront.js';
import { DraftHistory, HISTORY_LIMIT, changeKey, historyShortcut, isTextEditable } from '../src/history.js';
import { extractDominantColors, hexToRgb, mixHex, proposePalettes, rgbToHex } from '../src/palette.js';

// ---------------------------------------------------------------- history

function manualClock() {
  const timers = new Map();
  let next = 1;
  return {
    schedule: (fn) => { const id = next++; timers.set(id, fn); return id; },
    cancel: (id) => timers.delete(id),
    run: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach((fn) => fn()); },
    get size() { return timers.size; },
  };
}

const block = (id, patch = {}) => ({ id, type: 'link', title: id, copy: '', active: true, ...patch });
const draft = (blocks, design = { background: '#ffffff' }, socialLinks = []) => ({ blocks, socialLinks, design });
const editBlock = (state, id, patch) => ({ ...state, blocks: state.blocks.map((item) => item.id === id ? { ...item, ...patch } : item) });

test('changeKey coalesces edits to one field and isolates structural changes', () => {
  const start = draft([block('a'), block('b')]);
  assert.equal(changeKey(start, editBlock(start, 'a', { title: 'x' })), 'block:a:title');
  assert.equal(changeKey(start, { ...start, design: { background: '#000000' } }), 'design:background');
  assert.equal(changeKey(start, { ...start, blocks: [...start.blocks, block('c')] }), null, 'add');
  assert.equal(changeKey(start, { ...start, blocks: [start.blocks[1], start.blocks[0]] }), null, 'reorder');
  assert.equal(changeKey(start, editBlock(start, 'a', { active: false })), null, 'show/hide');
  assert.equal(changeKey(start, { ...start, design: { background: '#ffffff', template: 'launch' } }), null, 'template');
  const both = editBlock({ ...start, design: { background: '#000000' } }, 'a', { title: 'x' });
  assert.equal(changeKey(start, both), null, 'blocks and design together');
});

test('typing coalesces into one undo step after the idle delay', () => {
  const clock = manualClock();
  let state = draft([block('a')]);
  const history = new DraftHistory(state, clock);
  for (const title of ['H', 'He', 'Hel', 'Hello']) {
    state = editBlock(state, 'a', { title });
    history.change(state);
  }
  assert.equal(history.canUndo, true, 'a pending edit is undoable');
  clock.run();
  assert.equal(history.past.length, 1);
  assert.equal(history.undo().blocks[0].title, 'a');
  assert.equal(history.redo().blocks[0].title, 'Hello');
  assert.equal(history.canRedo, false);
});

test('a different field commits the pending step first; undo flushes pending edits', () => {
  const clock = manualClock();
  let state = draft([block('a')]);
  const history = new DraftHistory(state, clock);
  state = editBlock(state, 'a', { title: 'New title' });
  history.change(state);
  state = editBlock(state, 'a', { copy: 'New copy' });
  history.change(state);
  assert.equal(history.past.length, 1, 'title step committed when copy started');
  const undone = history.undo();
  assert.equal(undone.blocks[0].copy, '', 'pending copy edit is its own step');
  assert.equal(undone.blocks[0].title, 'New title');
  assert.equal(history.undo().blocks[0].title, 'a');
  assert.equal(history.undo(), null);
});

test('structural changes commit immediately and new edits clear redo', () => {
  const clock = manualClock();
  let state = draft([block('a')]);
  const history = new DraftHistory(state, clock);
  state = { ...state, blocks: [...state.blocks, block('b')] };
  history.change(state);
  assert.equal(clock.size, 0);
  assert.equal(history.past.length, 1);
  history.undo();
  assert.equal(history.canRedo, true);
  history.change(editBlock(history.present, 'a', { title: 'z' }));
  assert.equal(history.canRedo, false);
});

test('restoring a snapshot is a no-op change, and the stack is capped', () => {
  const clock = manualClock();
  let state = draft([]);
  const history = new DraftHistory(state, clock);
  for (let index = 0; index < HISTORY_LIMIT + 15; index += 1) {
    state = { ...state, blocks: [...state.blocks, block(`b${index}`)] };
    history.change(state);
  }
  assert.equal(history.past.length, HISTORY_LIMIT);
  const restored = history.undo();
  history.change(restored); // the editor re-renders with the restored refs
  assert.equal(history.canRedo, true, 'restore did not clear redo');
  history.reset(draft([block('fresh')]));
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
});

test('onUpdate reports button state changes', () => {
  const clock = manualClock();
  const seen = [];
  const history = new DraftHistory(draft([]), { ...clock, onUpdate: (item) => seen.push(`${item.canUndo}/${item.canRedo}`) });
  history.change(draft([block('a')]));
  history.undo();
  assert.deepEqual(seen.slice(-2), ['true/false', 'false/true']);
});

test('keyboard shortcuts and text-field detection', () => {
  assert.equal(historyShortcut({ key: 'z', metaKey: true }), 'undo');
  assert.equal(historyShortcut({ key: 'Z', metaKey: true, shiftKey: true }), 'redo');
  assert.equal(historyShortcut({ key: 'z', ctrlKey: true }), 'undo');
  assert.equal(historyShortcut({ key: 'y', ctrlKey: true }), 'redo');
  assert.equal(historyShortcut({ key: 'y', metaKey: true }), null);
  assert.equal(historyShortcut({ key: 'z' }), null);
  assert.equal(historyShortcut({ key: 'z', metaKey: true, altKey: true }), null);
  assert.equal(isTextEditable({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(isTextEditable({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextEditable({ tagName: 'INPUT', type: 'color' }), false);
  assert.equal(isTextEditable({ tagName: 'INPUT', type: 'range' }), false);
  assert.equal(isTextEditable({ tagName: 'INPUT', type: 'text', readOnly: true }), false);
  assert.equal(isTextEditable({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextEditable({ tagName: 'BUTTON' }), false);
  assert.equal(isTextEditable(null), false);
});

// ---------------------------------------------------------------- palette

function pixelsOf(colors) {
  const data = [];
  for (const [hex, count] of colors) {
    const { r, g, b } = hexToRgb(hex);
    for (let index = 0; index < count; index += 1) data.push(r, g, b, 255);
  }
  return new Uint8ClampedArray(data);
}

test('extracts dominant colours by weight and skips transparent pixels', () => {
  const pixels = pixelsOf([['#1d4ed8', 300], ['#f59e0b', 120], ['#fefefe', 60]]);
  const colors = extractDominantColors(pixels);
  assert.ok(colors.length >= 2);
  assert.ok(contrastRatio(colors[0].hex, '#1d4ed8') < 1.3, `first colour ${colors[0].hex} is the blue`);
  assert.ok(colors[0].weight > colors[1].weight);
  assert.deepEqual(extractDominantColors(new Uint8ClampedArray([10, 20, 30, 0, 10, 20, 30, 50])), []);
  assert.equal(rgbToHex(hexToRgb('#a1b2c3')), '#a1b2c3');
  assert.equal(mixHex('#000000', '#ffffff', 0), '#000000');
  assert.equal(mixHex('#000000', '#ffffff', 1), '#ffffff');
});

test('every proposed palette passes text and button contrast', () => {
  const photos = [
    [['#1d4ed8', 300], ['#f59e0b', 120], ['#fefefe', 60]],
    [['#808080', 400], ['#7a7a7a', 100]], // grey photo
    [['#fafafa', 500]], // near white
    [['#050505', 500], ['#111111', 50]], // near black
    [['#ff0000', 200], ['#00ff00', 200], ['#0000ff', 200]],
    [['#f4c2c2', 300], ['#e8d5b7', 200]], // pastel
  ];
  for (const photo of photos) {
    const palettes = proposePalettes(extractDominantColors(pixelsOf(photo)));
    assert.equal(palettes.length, 3, JSON.stringify(photo));
    for (const palette of palettes) {
      assert.ok(contrastRatio(palette.text, palette.background) >= 4.5, `${palette.name} text ${palette.text} on ${palette.background}`);
      assert.ok(contrastRatio(palette.buttonText, palette.accent) >= 4.5, `${palette.name} button ${palette.buttonText} on ${palette.accent}`);
      // What visitors actually see once applied (cards get their own readable text colour).
      const variables = designVariables(normalizeDesign(palette));
      assert.ok(contrastRatio(variables['--store-card-text'], palette.surface) >= 4.5, `${palette.name} card text`);
      assert.ok(contrastRatio(variables['--store-action-text'], palette.accent) >= 4.5, `${palette.name} page buttons`);
      assert.ok(contrastRatio(variables['--store-card-accent-text'], variables['--store-card-accent']) >= 4.5, `${palette.name} card buttons`);
      for (const key of ['background', 'surface', 'text', 'accent']) assert.match(palette[key], /^#[0-9a-f]{6}$/);
    }
  }
  assert.deepEqual(proposePalettes([]), []);
});

// ---------------------------------------------------------------- design compatibility

const NEW_KEYS = {
  backgroundType: 'solid', gradientTo: '', gradientAngle: 180, backgroundImage: '', backgroundBlur: 0, backgroundDim: 0, texture: 'grain',
  buttonVariant: 'auto', buttonShape: 'auto', buttonColor: '', buttonTextColor: '', titleColor: '', fontHeading: '', fontBody: '', fontScale: 'm',
};
const NEW_VARIABLES = ['--store-bg-2', '--store-bg-angle', '--store-bg-image', '--store-bg-blur', '--store-bg-dim', '--store-title', '--store-button', '--store-button-text', '--store-heading-weight'];

test('designs saved before the studio rebuild normalize and render exactly as before', () => {
  const saved = { background: '#f5efe6', text: '#2b2b2b', surface: '#ffffff', accent: '#c2410c', font: 'editorial', template: 'launch', heroOverlay: 40 };
  const safe = normalizeDesign(saved);
  for (const [key, value] of Object.entries(NEW_KEYS)) assert.deepEqual(safe[key], value, key);
  assert.deepEqual(designVariables(safe), {
    '--store-bg': '#f5efe6', '--store-text': '#2b2b2b', '--store-surface': '#ffffff', '--store-accent': '#c2410c',
    '--store-action-text': '#f7f5f0', '--store-card-text': '#2b2b2b', '--store-card-accent': '#c2410c', '--store-card-accent-text': '#f7f5f0',
    '--store-font': "'Instrument Serif', Georgia, serif", '--store-display': "'Instrument Serif', Georgia, serif",
    '--store-body': "'Geist', 'Inter', system-ui, sans-serif", '--store-display-weight': 400, '--store-hero-image': 'none',
    '--store-hero-overlay': 0.4, '--store-hero-shade': '255 255 255', '--store-hero-copy': '#2b2b2b', '--store-hero-position': 'center',
  });
  // Contrast safety still repairs unreadable cards (black page, light text).
  const dark = designVariables(normalizeDesign({ background: '#000000', text: '#ffffff', accent: '#ffcc00', font: 'mono', layout: 'grid' }));
  assert.equal(dark['--store-card-text'], '#141414');
  assert.equal(dark['--store-body'], "'Geist Mono', ui-monospace, monospace");
  assert.equal(dark['--store-display-weight'], 560);
});

test('every template still normalizes to its own look with no new variables', () => {
  for (const template of DESIGN_TEMPLATES) {
    const safe = normalizeDesign({ ...DEFAULT_DESIGN, ...templateDesign(template), heroOverlay: template.heroOverlay ?? 58 });
    assert.equal(safe.template, template.id);
    for (const [key, value] of Object.entries(NEW_KEYS)) assert.deepEqual(safe[key], value, `${template.id} ${key}`);
    const variables = designVariables(safe);
    for (const name of NEW_VARIABLES) assert.equal(name in variables, false, `${template.id} ${name}`);
  }
});

test('legacy and junk values fall back safely', () => {
  const safe = normalizeDesign({
    font: 'nonsense', backgroundType: 'video', gradientAngle: 9999, backgroundBlur: -4, backgroundDim: '50', texture: 'wood',
    buttonVariant: 'neon', buttonColor: 'red', titleColor: '#12345', fontHeading: 'comic-sans', fontBody: 'bebas', fontScale: 'xl',
    backgroundImage: 'javascript:alert(1)',
  });
  assert.equal(safe.font, DEFAULT_DESIGN.font);
  assert.equal(safe.backgroundType, 'solid');
  assert.equal(safe.gradientAngle, 360);
  assert.equal(safe.backgroundBlur, 0);
  assert.equal(safe.backgroundDim, 50);
  assert.equal(safe.texture, 'grain');
  assert.equal(safe.buttonVariant, 'auto');
  assert.equal(safe.buttonColor, '');
  assert.equal(safe.titleColor, '');
  assert.equal(safe.fontHeading, '');
  assert.equal(safe.fontBody, '', 'display-only faces are not body fonts');
  assert.equal(safe.fontScale, 'm');
  assert.equal(safe.backgroundImage, '');
  for (const font of ['editorial', 'sans', 'grotesk', 'classic', 'playful', 'mono', 'system']) assert.equal(normalizeDesign({ font }).font, font);
});

test('new design keys produce their variables, keeping text readable', () => {
  const design = normalizeDesign({
    background: '#ffffff', text: '#111111', accent: '#2563eb', backgroundType: 'gradient', gradientTo: '#dbeafe', gradientAngle: 135,
    buttonColor: '#fde047', buttonTextColor: '#fefefe', titleColor: '#fafafa', fontHeading: 'playfair', fontBody: 'inter',
  });
  const variables = designVariables(design);
  assert.equal(variables['--store-bg-2'], '#dbeafe');
  assert.equal(variables['--store-bg-angle'], '135deg');
  assert.equal(variables['--store-button'], '#fde047');
  assert.ok(contrastRatio(variables['--store-button-text'], '#fde047') >= 4.5, 'unreadable button text is replaced');
  assert.equal('--store-title' in variables, false, 'a near-white title on white is ignored');
  assert.match(variables['--store-display'], /Playfair Display/);
  assert.match(variables['--store-body'], /Inter/);
  assert.equal(readableTextColor('#000000'), '#ffffff');
  assert.equal(readableTextColor('#ffffff'), '#141414');
  assert.equal(buttonColors(normalizeDesign({})), null);
  const image = designVariables(normalizeDesign({ backgroundType: 'image', backgroundImage: 'https://img.test/a.jpg', backgroundBlur: 8, backgroundDim: 40 }));
  assert.match(image['--store-bg-image'], /^url\("https:\/\/img\.test\/a\.jpg"\)$/);
});

test('applying a template resets style overrides but keeps images and text size', () => {
  const custom = normalizeDesign({ backgroundType: 'image', backgroundImage: 'https://img.test/a.jpg', buttonVariant: 'glass', buttonColor: '#ff0000', titleColor: '#000000', fontHeading: 'syne', fontScale: 'l' });
  const next = normalizeDesign({ ...custom, ...templateDesign(DESIGN_TEMPLATES[0]) });
  assert.equal(next.backgroundType, 'solid');
  assert.equal(next.buttonVariant, 'auto');
  assert.equal(next.buttonColor, '');
  assert.equal(next.titleColor, '');
  assert.equal(next.fontHeading, '');
  assert.equal(next.backgroundImage, 'https://img.test/a.jpg');
  assert.equal(next.fontScale, 'l');
});

test('templates keep their ids and carry niches for the gallery filter', () => {
  const ids = DESIGN_TEMPLATES.map((template) => template.id);
  assert.equal(new Set(ids).size, ids.length);
  const niches = new Set(TEMPLATE_NICHES.map((niche) => niche.id));
  for (const id of ['coach', 'fitness', 'food', 'tech', 'beauty', 'music', 'education']) assert.ok(niches.has(id), id);
  for (const template of DESIGN_TEMPLATES) {
    assert.ok(Array.isArray(template.niches), template.id);
    for (const niche of template.niches) assert.ok(niches.has(niche), `${template.id}: ${niche}`);
    if (!template.legacy) assert.ok(template.niches.length > 0, `${template.id} has a niche`);
  }
  for (const niche of TEMPLATE_NICHES) assert.ok(DESIGN_TEMPLATES.some((template) => template.niches.includes(niche.id)), `${niche.id} has a template`);
});

// ---------------------------------------------------------------- fonts

test('fonts load on demand from Google Fonts, except families index.html already loads', () => {
  assert.ok(STORE_FONTS.length >= 20);
  assert.equal(new Set(STORE_FONTS.map((font) => font.id)).size, STORE_FONTS.length);
  assert.equal(fontStylesheetHref('geist'), '');
  assert.equal(fontStylesheetHref('unknown'), '');
  assert.equal(fontStylesheetHref('inter'), 'https://fonts.googleapis.com/css2?family=Inter:wght@400..800&display=swap');
  for (const font of STORE_FONTS) {
    assert.ok(font.global || /^[A-Za-z+]+(:[a-z,]+@[0-9.;,]+)?$/.test(font.query), `${font.id} query`);
  }
  assert.deepEqual(designFontIds({}), []);
  assert.deepEqual(designFontIds({ fontHeading: 'playfair', fontBody: 'playfair' }), ['playfair']);
  assert.deepEqual(designFontIds({ fontHeading: 'fraunces', fontBody: 'inter' }), ['inter']);
});

// ---------------------------------------------------------------- blocks

test('schedule windows decide visibility', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  assert.equal(scheduleState({}, now), 'always');
  assert.equal(scheduleState({ visibleFrom: '2026-12-13T00:00:00Z' }, now), 'scheduled');
  assert.equal(scheduleState({ visibleUntil: '2026-12-12T11:59:59Z' }, now), 'expired');
  assert.equal(scheduleState({ visibleFrom: '2026-12-12T00:00:00Z', visibleUntil: '2026-12-13T00:00:00Z' }, now), 'live');
  assert.equal(scheduleState({ visibleUntil: '2026-12-12T12:00:00Z' }, now), 'expired', 'until is exclusive');
  assert.equal(scheduleState({ visibleFrom: 'not a date' }, now), 'always');
  assert.equal(isVisibleNow({ visibleFrom: '2026-12-13T00:00:00Z' }, now), false);
  assert.equal(isVisibleNow({ visibleUntil: '2026-12-13T00:00:00Z' }, now), true);
  assert.equal(supportsLinkExtras({ type: 'link' }), true);
  assert.equal(supportsLinkExtras({ type: 'hero' }), false);
  assert.equal(supportsLinkExtras({ type: 'heading' }), false);
});

test('structure blocks are in the catalog and validate their own fields', () => {
  for (const type of ['heading', 'text', 'divider']) {
    assert.ok(BLOCK_CATALOG.some((item) => item.type === type), type);
    assert.equal(isStructureBlock({ type }), true);
  }
  assert.equal(isStructureBlock({ type: 'link' }), false);
  const ok = [
    { id: 'h', type: 'heading', title: 'Shop', active: true },
    { id: 't', type: 'text', copy: 'Line one\nLine two', active: true },
    { id: 'd', type: 'divider', variant: 'dots', active: true },
    { id: 'd2', type: 'divider', active: true },
  ];
  assert.equal(validateCreatorPage(ok, []), '');
  assert.match(validateCreatorPage([{ type: 'heading', title: '  ', active: true }], []), /heading/i);
  assert.match(validateCreatorPage([{ type: 'heading', title: 'x'.repeat(81), active: true }], []), /80/);
  assert.match(validateCreatorPage([{ type: 'text', copy: '', active: true }], []), /text block/i);
  assert.match(validateCreatorPage([{ type: 'text', copy: 'x'.repeat(601), active: true }], []), /600/);
  assert.match(validateCreatorPage([{ type: 'divider', variant: 'zigzag', active: true }], []), /divider/i);
  assert.equal(validateCreatorPage([{ type: 'heading', title: '', active: false }], []), '', 'hidden blocks are not validated');
});

test('link schedule and spotlight are validated', () => {
  const link = { id: 'l', type: 'link', title: 'Shop', url: 'https://shop.test', active: true };
  assert.equal(validateCreatorPage([{ ...link, visibleFrom: '2026-12-01T00:00:00.000Z', visibleUntil: '2026-12-31T00:00:00.000Z', spotlight: 'pulse' }], []), '');
  assert.match(validateCreatorPage([{ ...link, visibleFrom: '2026-12-31T00:00:00.000Z', visibleUntil: '2026-12-01T00:00:00.000Z' }], []), /stop showing after/);
  assert.match(validateCreatorPage([{ ...link, visibleFrom: 'soon' }], []), /valid start time/);
  assert.match(validateCreatorPage([{ ...link, spotlight: 'explode' }], []), /animation/);
});
