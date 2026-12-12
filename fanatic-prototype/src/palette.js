// Colour maths for "palette from photo": pure functions, no DOM. The studio samples a small copy of
// the creator's photo into RGBA pixels and passes them to extractDominantColors(), then proposes
// palettes that pass contrast with the same rules designVariables() uses on the live page.
import { contrastRatio, isDarkColor } from './storefront.js';

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

export const rgbToHex = ({ r, g, b }) => `#${[r, g, b].map((channel) => Math.round(clamp(channel, 0, 255)).toString(16).padStart(2, '0')).join('')}`;

export function rgbToHsl({ r, g, b }) {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === red ? (green - blue) / d + (green < blue ? 6 : 0) : max === green ? (blue - red) / d + 2 : (red - green) / d + 4;
  return { h: h * 60, s, l };
}

export function hslToRgb({ h, s, l }) {
  const hue = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return { r: channel(hue + 1 / 3) * 255, g: channel(hue) * 255, b: channel(hue - 1 / 3) * 255 };
}

export const hsl = (h, s, l) => rgbToHex(hslToRgb({ h, s: clamp(s), l: clamp(l) }));

// Mix two hex colours: t = 0 gives a, t = 1 gives b.
export function mixHex(a, b, t = 0.5) {
  const from = hexToRgb(a);
  const to = hexToRgb(b);
  if (!from || !to) return a;
  const weight = clamp(t);
  return rgbToHex({ r: from.r + (to.r - from.r) * weight, g: from.g + (to.g - from.g) * weight, b: from.b + (to.b - from.b) * weight });
}
export const hexToHsl = (hex) => rgbToHsl(hexToRgb(hex) || { r: 0, g: 0, b: 0 });

// Perceptual-ish RGB distance ("redmean"), good enough to keep distinct colours apart.
function distance(a, b) {
  const mean = (a.r + b.r) / 2;
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt((2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db);
}

// Dominant colours of RGBA pixel data, most common first. Transparent pixels are skipped.
// Returns [{ hex, weight (0-1 share of pixels), h, s, l }].
export function extractDominantColors(pixels, { maxColors = 6, minDistance = 60 } = {}) {
  const buckets = new Map();
  let total = 0;
  for (let index = 0; index + 3 < (pixels?.length || 0); index += 4) {
    if (pixels[index + 3] < 128) continue;
    const r = pixels[index];
    const g = pixels[index + 1];
    const b = pixels[index + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, count: 0 };
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    bucket.count += 1;
    buckets.set(key, bucket);
    total += 1;
  }
  if (total === 0) return [];
  const ranked = [...buckets.values()]
    .map((bucket) => ({ r: bucket.r / bucket.count, g: bucket.g / bucket.count, b: bucket.b / bucket.count, count: bucket.count }))
    .sort((a, b) => b.count - a.count);
  const chosen = [];
  for (const color of ranked) {
    const near = chosen.find((item) => distance(item, color) < minDistance);
    if (near) {
      near.count += color.count;
      continue;
    }
    if (chosen.length < maxColors) chosen.push({ ...color });
  }
  return chosen
    .sort((a, b) => b.count - a.count)
    .map((color) => {
      const hex = rgbToHex(color);
      return { hex, weight: color.count / total, ...rgbToHsl(hexToRgb(hex)) };
    });
}

// Move a colour's lightness until it reaches the contrast target against `background`.
export function ensureContrast(color, background, target = 4.5) {
  if (contrastRatio(color, background) >= target) return color;
  const { h, s, l } = hexToHsl(color);
  const direction = isDarkColor(background) ? 1 : -1;
  for (let step = 1; step <= 50; step += 1) {
    const candidate = hsl(h, s, l + direction * step * 0.02);
    if (contrastRatio(candidate, background) >= target) return candidate;
  }
  return direction > 0 ? '#ffffff' : '#000000';
}

// The text colour the page puts on a filled accent button (same rule as designVariables).
export const actionTextFor = (accent) => (isDarkColor(accent) ? '#f7f5f0' : '#202019');

// Nudge an accent away from mid-lightness until its button text reaches 4.5:1.
export function fitButtonColor(accent, target = 4.5) {
  if (contrastRatio(accent, actionTextFor(accent)) >= target) return accent;
  const { h, s, l } = hexToHsl(accent);
  const direction = isDarkColor(accent) ? -1 : 1;
  for (let step = 1; step <= 50; step += 1) {
    const candidate = hsl(h, s, l + direction * step * 0.02);
    if (contrastRatio(candidate, actionTextFor(candidate)) >= target) return candidate;
  }
  return direction < 0 ? '#111111' : '#f5f5f5';
}

// The most colourful colour that still covers a real part of the photo.
function vividColor(colors) {
  const candidates = colors.filter((color) => color.weight >= 0.02);
  const score = (color) => color.s * (1 - Math.abs(color.l - 0.5) * 1.3) * Math.sqrt(color.weight);
  return [...(candidates.length ? candidates : colors)].sort((a, b) => score(b) - score(a))[0];
}

function finish(name, palette) {
  const text = ensureContrast(palette.text, palette.background, 4.5);
  const accent = fitButtonColor(palette.accent);
  const buttonText = actionTextFor(accent);
  return {
    name,
    background: palette.background,
    surface: palette.surface,
    text,
    accent,
    buttonText,
    textContrast: contrastRatio(text, palette.background),
    buttonContrast: contrastRatio(accent, buttonText),
  };
}

// Three palettes (light, dark, bold) built from a photo's dominant colours.
export function proposePalettes(colors) {
  if (!Array.isArray(colors) || colors.length === 0) return [];
  const base = colors[0];
  const vivid = vividColor(colors) || base;
  const neutral = vivid.s < 0.12;
  const hue = neutral ? base.h : vivid.h;
  const tint = neutral ? Math.min(base.s, 0.06) : Math.min(base.s, 0.32);
  const accentSat = neutral ? vivid.s : Math.max(0.45, Math.min(vivid.s, 0.85));

  const light = finish('Light', {
    background: hsl(base.h, tint, 0.955),
    surface: hsl(base.h, tint * 0.6, 0.99),
    text: hsl(base.h, Math.min(tint, 0.3), 0.14),
    accent: hsl(hue, accentSat, Math.min(vivid.l, 0.42)),
  });
  const dark = finish('Dark', {
    background: hsl(base.h, Math.min(tint + 0.05, 0.35), 0.085),
    surface: hsl(base.h, Math.min(tint + 0.05, 0.3), 0.15),
    text: hsl(base.h, Math.min(tint, 0.2), 0.94),
    accent: hsl(hue, accentSat, Math.max(vivid.l, 0.66)),
  });
  // Bold: the photo's strongest colour is the page; cards stay light so content reads easily.
  let boldBackground = hsl(hue, neutral ? vivid.s : Math.min(vivid.s + 0.1, 0.8), clamp(vivid.l, 0.3, 0.55));
  const boldText = contrastRatio(boldBackground, '#ffffff') >= contrastRatio(boldBackground, '#121212') ? '#ffffff' : '#121212';
  boldBackground = ensureContrast(boldBackground, boldText, 4.5);
  const bold = finish('Bold', {
    background: boldBackground,
    surface: hsl(hue, neutral ? tint : 0.3, 0.975),
    text: boldText,
    accent: hsl(hue, Math.min(accentSat + 0.1, 0.9), 0.22),
  });
  return [light, dark, bold];
}
