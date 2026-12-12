// Design studio v2: the storefront Design tab (templates gallery, colours, backgrounds, fonts, buttons,
// header), undo/redo for the editor draft, and the per-block display and structure fields.
// Studio only: visitors never download this module or its CSS.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DESIGN_FONTS, DESIGN_PRESETS, DESIGN_TEMPLATES, STORE_FONTS, TEMPLATE_NICHES, TEXT_BLOCK_MAX,
  buttonColors, contrastRatio, designVariables, normalizeDesign, normalizeWebUrl, readableTextColor,
  scheduleState, storeFont, templateDesign,
} from './storefront.js';
import { DraftHistory } from './history.js';
import { extractDominantColors, mixHex, proposePalettes } from './palette.js';
import { StorefrontPreview, loadStoreFonts, typeDetails } from './storefront-view.jsx';
import { ScaledScreen, useDialog } from './ui.jsx';
import { Icon } from './icons.jsx';
import { exampleContent } from './template-examples.js';
import './styles/design-studio.css';

// ---------------------------------------------------------------------------
// Shared editor controls (also re-exported from studio.jsx)
// ---------------------------------------------------------------------------

// Visual choice between a few named options (aria-pressed buttons in a labelled group).
export function Segmented({ label, value, options, onChange, hint }) {
  return <div className="field">
    <span className="field-label">{label}</span>
    <div className="segmented segmented-fill" role="group" aria-label={label}>{options.map(([optionValue, optionLabel]) => <button
      key={optionValue}
      type="button"
      aria-pressed={value === optionValue}
      className={value === optionValue ? 'active' : ''}
      onClick={() => onChange(optionValue)}
    >{optionLabel}</button>)}</div>
    {hint && <small className="field-help">{hint}</small>}
  </div>;
}

export function ImageInput({ label, value, onChange, supabase, userId }) {
  const fileInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const acceptedTypes = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/avif': 'avif',
  };
  const previewUrl = normalizeWebUrl(value);

  async function uploadImage(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!acceptedTypes[file.type]) {
      setError('Choose a JPG, PNG, WebP, or AVIF image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Images must be 5 MB or smaller.');
      return;
    }

    setUploading(true);
    setError('');
    const path = `${userId}/${crypto.randomUUID()}.${acceptedTypes[file.type]}`;
    try {
      const { data, error: uploadError } = await supabase.storage.from('creator-media').upload(path, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) {
        const message = uploadError.message || 'Storage request failed.';
        if (/bucket.*not found/i.test(message)) {
          setError('Creator image storage is not configured. Run supabase/migrations/20261211030000_creator_media_storage.sql in the Supabase SQL editor.');
        } else if (/row-level security|policy/i.test(message)) {
          setError('Supabase blocked this upload. Apply the creator media storage migration and make sure you are signed in.');
        } else {
          setError(`Could not upload this image: ${message}`);
        }
        return;
      }
      const publicUrl = supabase.storage.from('creator-media').getPublicUrl(data.path).data?.publicUrl;
      if (!publicUrl) {
        setError('The upload completed, but Fanatic could not get its public image URL.');
        return;
      }
      onChange(publicUrl);
    } catch (requestError) {
      setError(`Could not upload this image: ${requestError.message}`);
    } finally {
      setUploading(false);
    }
  }

  return <div className="image-input">
    <span className="field-label">{label}</span>
    <div className="image-input-row">
      <button type="button" className={`image-thumb ${previewUrl ? '' : 'is-empty'}`} disabled={uploading} aria-label={`Upload ${label.toLowerCase()}`} onClick={() => fileInput.current?.click()}>{previewUrl ? <img src={previewUrl} alt="" loading="lazy" /> : <Icon name={uploading ? 'refresh' : 'upload'} size={20} />}</button>
      <div className="image-input-fields">
        <input type="url" aria-label={`${label} URL`} placeholder="Paste an image link, or upload" value={value} onChange={(event) => { setError(''); onChange(event.target.value); }} />
        <div className="image-upload-row"><input ref={fileInput} className="image-file-input" type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={uploadImage} /><button type="button" className="small-action" disabled={uploading} onClick={() => fileInput.current?.click()}><Icon name="upload" size={14} />{uploading ? 'Uploading…' : 'Upload'}</button>{value && <button type="button" className="text-button" onClick={() => onChange('')}>Remove</button>}<span>JPG, PNG, WebP or AVIF · 5 MB · public once published</span></div>
      </div>
    </div>
    {error && <p className="image-input-error" role="alert">{error}</p>}
  </div>;
}

function RangeField({ label, value, min, max, step = 1, unit = '', onChange, hint }) {
  return <label className="range-field">
    <span className="field-label">{label} <output>{value}{unit}</output></span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    {hint && <small className="field-help">{hint}</small>}
  </label>;
}

// A colour with an optional "Auto" state ('' value): shows the automatic colour until one is picked.
function ColorField({ label, value, fallback, onChange, autoLabel = 'Auto', allowAuto = true }) {
  const shown = value || fallback;
  return <div className={`dz-color ${value ? '' : 'is-auto'}`}>
    <label className="dz-color-swatch" style={{ background: shown }}>
      <input type="color" value={shown} aria-label={`${label} colour`} onChange={(event) => onChange(event.target.value)} />
    </label>
    <span className="dz-color-meta"><b>{label}</b><code>{value || `${autoLabel} · ${fallback}`}</code></span>
    {value && allowAuto && <button type="button" className="text-button" onClick={() => onChange('')}>{autoLabel}</button>}
  </div>;
}

function ContrastNote({ foreground, background, minimum = 4.5, children }) {
  const ratio = contrastRatio(foreground, background);
  const ok = ratio >= minimum;
  return <p className={`dz-contrast ${ok ? 'is-ok' : 'is-low'}`} role={ok ? undefined : 'status'}>
    <Icon name={ok ? 'check' : 'help'} size={13} strokeWidth={2.2} />
    <span>Contrast {ratio.toFixed(1)}:1{ok ? '' : ` · below ${minimum}:1, hard to read`}</span>
    {!ok && children}
  </p>;
}

// ---------------------------------------------------------------------------
// Template previews
// ---------------------------------------------------------------------------

function templateExampleProps(template) {
  const example = exampleContent(template.id);
  const profile = { id: `preview-${template.id}-profile`, type: 'hero', title: example.name, copy: example.description, badge: example.badge, highlights: example.highlights, active: true };
  const blocks = example.blocks.map((block, index) => ({
    ...block,
    id: `preview-${template.id}-${index}`,
    label: typeDetails(block.type)?.label || block.type,
    active: true,
  }));
  const design = normalizeDesign({ ...templateDesign(template), avatarUrl: example.avatar, heroImage: example.cover });
  return { blocks: [profile, ...blocks], socialLinks: [], previewSocialPlatforms: example.socials, design, variables: designVariables(design), handle: example.name.toLowerCase().replace(/[^a-z]+/g, '') };
}

const hasOwnContent = (blocks) => Array.isArray(blocks) && blocks.some((block) => block.type !== 'hero' && block.active);

// The design a template gives this page: its look, the creator's photo and cover.
export function designWithTemplate(design, template) {
  return normalizeDesign({
    ...design,
    ...templateDesign(template),
    heroOverlay: template.heroOverlay ?? 58,
    avatarUrl: design?.avatarUrl,
    heroImage: design?.heroImage,
  });
}

// A template preview with the creator's own page. content: { blocks, socialLinks, handle, avatarUrl,
// heroImage } (no colours, so recolouring doesn't re-render every preview). An empty page borrows the
// template's example offers, under the creator's own name and photo when they have them.
function templatePreviewProps(template, content) {
  if (!content) return templateExampleProps(template);
  const example = templateExampleProps(template);
  const own = hasOwnContent(content.blocks);
  const hero = content.blocks?.find((block) => block.type === 'hero');
  const ownName = hero?.title?.trim();
  const blocks = own ? content.blocks : example.blocks.map((block) => (block.type === 'hero' && ownName ? { ...block, title: ownName, copy: hero.copy || '', badge: hero.badge || '', highlights: hero.highlights || [] } : block));
  // The example's face never appears under the creator's name; its cover (scenery) may.
  const base = own ? { avatarUrl: content.avatarUrl, heroImage: content.heroImage } : {
    avatarUrl: content.avatarUrl || (ownName ? '' : example.design.avatarUrl),
    heroImage: content.heroImage || example.design.heroImage,
  };
  const design = designWithTemplate(base, template);
  return {
    blocks,
    socialLinks: own ? content.socialLinks || [] : [],
    previewSocialPlatforms: own ? [] : example.previewSocialPlatforms,
    design,
    variables: designVariables(design),
    handle: content.handle || example.handle,
  };
}

export function TemplateExample({ id, preview = 'Mobile' }) {
  const template = DESIGN_TEMPLATES.find((item) => item.id === id) || DESIGN_TEMPLATES[0];
  return <StorefrontPreview {...templateExampleProps(template)} preview={preview} />;
}

export function TemplatePreviewCard({ template, selected, onSelect, content }) {
  const props = useMemo(() => templatePreviewProps(template, content), [template, content]);
  return <article className={`template-card ${selected ? 'selected' : ''}`} onClick={onSelect}>
    <div className="template-thumb" aria-hidden="true" inert><ScaledScreen width={390} height={640}><StorefrontPreview {...props} preview="Mobile" /></ScaledScreen>{selected && <span className="template-check"><Icon name="check" size={13} strokeWidth={3} /></span>}</div>
    <button className="template-caption" type="button" aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onSelect(); }}>
      <b>{template.name}</b><small>{template.description}</small>
    </button>
  </article>;
}

// ---------------------------------------------------------------------------
// Template gallery (full screen) and the "trying a template" bar
// ---------------------------------------------------------------------------

export function TemplateGallery({ templates, current, content, onApply, onTry, onClose }) {
  const ref = useDialog(onClose);
  const [niche, setNiche] = useState('all');
  const own = hasOwnContent(content?.blocks);
  const niches = TEMPLATE_NICHES.filter((item) => templates.some((template) => template.niches?.includes(item.id)));
  const shown = niche === 'all' ? templates : templates.filter((template) => template.niches?.includes(niche));
  const nicheLabel = (id) => TEMPLATE_NICHES.find((item) => item.id === id)?.label || id;

  return <div className="modal-backdrop dz-gallery-backdrop" onClick={onClose}>
    <section ref={ref} className="dz-gallery" role="dialog" aria-modal="true" aria-labelledby="dz-gallery-title" onClick={(event) => event.stopPropagation()}>
      <header className="dz-gallery-head">
        <div>
          <h2 id="dz-gallery-title">Templates</h2>
          <p>{own ? 'Every preview uses your own page. Your content stays when you switch.' : 'Previews use example content until you add your own. Your content stays when you switch.'}</p>
        </div>
        <button className="icon-button" type="button" aria-label="Close templates" onClick={onClose}><Icon name="x" /></button>
      </header>
      <div className="dz-chips" role="group" aria-label="Filter templates by niche">
        {[{ id: 'all', label: 'All' }, ...niches].map((item) => {
          const count = item.id === 'all' ? templates.length : templates.filter((template) => template.niches?.includes(item.id)).length;
          return <button key={item.id} type="button" aria-pressed={niche === item.id} className={niche === item.id ? 'active' : ''} onClick={() => setNiche(item.id)}>{item.label}<span>{count}</span></button>;
        })}
      </div>
      <p className="visually-hidden" aria-live="polite">{shown.length} templates</p>
      <div className="dz-gallery-grid">
        {shown.map((template) => <GalleryCard key={template.id} template={template} content={content} current={current === template.id} nicheLabel={nicheLabel} onApply={onApply} onTry={onTry} />)}
      </div>
    </section>
  </div>;
}

function GalleryCard({ template, content, current, nicheLabel, onApply, onTry }) {
  const props = useMemo(() => templatePreviewProps(template, content), [template, content]);
  const primary = onTry ? () => onTry(template) : () => onApply(template);
  return <article className={`dz-gallery-card ${current ? 'is-current' : ''}`}>
    <div className="dz-gallery-thumb" onClick={primary}>
      <div inert aria-hidden="true"><ScaledScreen width={390} height={720}><StorefrontPreview {...props} preview="Mobile" /></ScaledScreen></div>
      {current && <span className="dz-current-pill"><Icon name="check" size={12} strokeWidth={3} />Current</span>}
    </div>
    <div className="dz-gallery-caption">
      <b>{template.name}</b>
      <small>{template.description}</small>
      {template.niches?.length > 0 && <span className="dz-tags">{template.niches.slice(0, 3).map((id) => <i key={id}>{nicheLabel(id)}</i>)}</span>}
    </div>
    <div className="dz-gallery-actions">
      {onTry && <button className="ghost" type="button" onClick={() => onTry(template)} aria-label={`Try ${template.name} on your page`}><Icon name="eye" size={15} />Try</button>}
      <button className="publish" type="button" onClick={() => onApply(template)} aria-label={`Apply ${template.name}`}>{current ? 'Reapply' : 'Apply'}</button>
    </div>
  </article>;
}

function TryBar({ template, onApply, onCancel, onBrowse }) {
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.target?.closest?.('[aria-modal="true"]')) return;
      event.preventDefault();
      onCancelRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return <div className="dz-trybar" role="region" aria-label="Trying a template">
    <span className="dz-trybar-copy"><b>Trying {template.name}</b><small>Nothing changes until you apply. Esc to cancel.</small></span>
    <span className="dz-trybar-actions">
      <button className="text-button" type="button" onClick={onBrowse}>All templates</button>
      <button className="ghost" type="button" onClick={onCancel}>Cancel</button>
      <button className="publish" type="button" onClick={onApply} autoFocus>Apply</button>
    </span>
  </div>;
}

// ---------------------------------------------------------------------------
// Palette from photo
// ---------------------------------------------------------------------------

// Reads a small copy of an image into RGBA pixels. Rejects with code 'load' (missing, or the host
// sends no CORS headers) or 'tainted' (the canvas can't be read).
export function sampleImagePixels(url, size = 48) {
  return new Promise((resolve, reject) => {
    const fail = (code) => reject(Object.assign(new Error(code), { code }));
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    const timer = setTimeout(() => fail('load'), 12000);
    image.onload = () => {
      clearTimeout(timer);
      try {
        const scale = Math.min(1, size / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
        canvas.height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(context.getImageData(0, 0, canvas.width, canvas.height).data);
      } catch {
        fail('tainted');
      }
    };
    image.onerror = () => {
      clearTimeout(timer);
      fail('load');
    };
    image.src = url;
  });
}

function PaletteFromPhoto({ design, onApply }) {
  const sources = [design.avatarUrl, design.heroImage, design.backgroundType === 'image' ? design.backgroundImage : '']
    .map((url) => normalizeWebUrl(url))
    .filter(Boolean);
  const sourceKey = sources.join(' ');
  const [state, setState] = useState({ status: 'idle', palettes: [], error: '' });
  useEffect(() => setState({ status: 'idle', palettes: [], error: '' }), [sourceKey]);

  async function suggest() {
    setState({ status: 'loading', palettes: [], error: '' });
    const samples = [];
    let failure = '';
    for (const url of sources) {
      try {
        samples.push(await sampleImagePixels(url));
      } catch (error) {
        failure = error.code || 'load';
      }
    }
    if (samples.length === 0) {
      setState({ status: 'error', palettes: [], error: failure === 'tainted'
        ? 'Your photo’s host doesn’t allow reading its colours. Upload the photo to Fanatic, then try again.'
        : 'Couldn’t read your photo. Its host may block this, or the link is broken. Upload the photo to Fanatic, then try again.' });
      return;
    }
    const pixels = new Uint8ClampedArray(samples.reduce((sum, sample) => sum + sample.length, 0));
    let offset = 0;
    for (const sample of samples) {
      pixels.set(sample, offset);
      offset += sample.length;
    }
    const palettes = proposePalettes(extractDominantColors(pixels));
    setState(palettes.length
      ? { status: 'done', palettes, error: '' }
      : { status: 'error', palettes: [], error: 'Your photo is mostly transparent, so there are no colours to use.' });
  }

  return <div className="dz-photo-palette">
    <div className="dz-photo-palette-head">
      <span className="dz-photo-thumbs" aria-hidden="true">{sources.slice(0, 2).map((url) => <img key={url} src={url} alt="" loading="lazy" />)}{sources.length === 0 && <Icon name="image" size={16} />}</span>
      <span><b>Colours from your photo</b><small>{sources.length ? 'Three palettes that pass contrast checks.' : 'Add a profile photo or cover in Header first.'}</small></span>
      <button className="small-action" type="button" disabled={sources.length === 0 || state.status === 'loading'} onClick={suggest}><Icon name="sparkles" size={14} />{state.status === 'loading' ? 'Reading…' : state.status === 'done' ? 'Again' : 'Suggest'}</button>
    </div>
    {state.error && <p className="image-input-error" role="alert">{state.error}</p>}
    {state.palettes.length > 0 && <div className="dz-photo-options">{state.palettes.map((palette) => <button
      key={palette.name}
      type="button"
      className="dz-photo-option"
      onClick={() => onApply({ background: palette.background, surface: palette.surface, text: palette.text, accent: palette.accent, buttonColor: '', buttonTextColor: '', titleColor: '' })}
      aria-label={`Use the ${palette.name.toLowerCase()} palette`}
      style={{ '--p-bg': palette.background, '--p-surface': palette.surface, '--p-text': palette.text, '--p-accent': palette.accent, '--p-on-accent': palette.buttonText }}
    >
      <span className="dz-photo-sample"><i>Aa</i><em>Button</em></span>
      <b>{palette.name}</b>
    </button>)}</div>}
  </div>;
}

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

const FONT_CATEGORIES = ['Sans', 'Serif', 'Display', 'Handwritten', 'Mono'];
const PRESET_STACKS = {
  editorial: ["'Instrument Serif', Georgia, serif", "'Geist', system-ui, sans-serif"],
  sans: ["'Geist', system-ui, sans-serif", "'Geist', system-ui, sans-serif"],
  grotesk: ["'Space Grotesk', system-ui, sans-serif", "'Space Grotesk', system-ui, sans-serif"],
  classic: ["'Fraunces', Georgia, serif", "'Fraunces', Georgia, serif"],
  playful: ["'Bricolage Grotesque', system-ui, sans-serif", "'Bricolage Grotesque', system-ui, sans-serif"],
  mono: ["'Geist Mono', ui-monospace, monospace", "'Geist Mono', ui-monospace, monospace"],
  system: ['system-ui, sans-serif', 'system-ui, sans-serif'],
};

function FontPicker({ label, value, presetFont, body = false, onChange }) {
  const [open, setOpen] = useState(false);
  const fonts = STORE_FONTS.filter((font) => !body || font.body !== false);
  const current = storeFont(value);
  const presetLabel = DESIGN_FONTS.find((font) => font.value === presetFont)?.label || 'Style';
  const presetStack = PRESET_STACKS[presetFont]?.[body ? 1 : 0];
  // The whole picker set loads only once someone opens it.
  useEffect(() => {
    if (open) loadStoreFonts(STORE_FONTS.map((font) => font.id));
  }, [open]);
  const pick = (id) => {
    onChange(id);
    setOpen(false);
  };
  return <div className="dz-font-field">
    <span className="field-label">{label}</span>
    <button type="button" className="dz-font-current" aria-expanded={open} onClick={() => setOpen((state) => !state)}>
      <span style={{ fontFamily: current?.stack || presetStack, fontWeight: body ? 450 : current?.weight || 600 }}>{current ? current.label : `${presetLabel} preset`}</span>
      <Icon name="chevron-down" size={15} className={open ? 'is-open' : ''} />
    </button>
    {open && <div className="dz-font-panel" role="group" aria-label={label}>
      <button type="button" className={`dz-font-option ${!value ? 'active' : ''}`} aria-pressed={!value} onClick={() => pick('')}><span style={{ fontFamily: presetStack }}>Aa</span><small>Match preset</small></button>
      {FONT_CATEGORIES.map((category) => {
        const items = fonts.filter((font) => font.category === category);
        if (items.length === 0) return null;
        return <div className="dz-font-group" key={category}>
          <span className="dz-font-category">{category}</span>
          <div>{items.map((font) => <button key={font.id} type="button" className={`dz-font-option ${value === font.id ? 'active' : ''}`} aria-pressed={value === font.id} onClick={() => pick(font.id)}>
            <span style={{ fontFamily: font.stack, fontWeight: body ? 450 : font.weight }}>Aa</span><small>{font.label}</small>
          </button>)}</div>
        </div>;
      })}
    </div>}
  </div>;
}

// ---------------------------------------------------------------------------
// Design editor
// ---------------------------------------------------------------------------

const DESIGN_SECTIONS = [['templates', 'Templates'], ['style', 'Style'], ['header', 'Header']];
const STYLE_JUMPS = [['dz-colours', 'Colours'], ['dz-background', 'Background'], ['dz-fonts', 'Fonts'], ['dz-buttons', 'Buttons'], ['dz-layout', 'Layout']];
const BUTTON_STYLES = [['auto', 'Template'], ['filled', 'Filled'], ['outline', 'Outline'], ['soft-shadow', 'Soft shadow'], ['hard-shadow', 'Hard shadow'], ['glass', 'Glass']];

// Props: design, onChange(patch), onPreset(colours), onTemplate(template), supabase, userId.
// Optional: panel + onPanelChange (controlled panel), content { blocks, socialLinks, handle } for previews
// with the creator's own page, onPreview(design | null) to show a template being tried in the live
// preview, assistant (a node shown at the top of Style), onEditProfile (jump to name and bio).
export function DesignEditor({ design, supabase, userId, onChange, onPreset, onTemplate, panel: controlledPanel, onPanelChange, content, onPreview, assistant, onEditProfile }) {
  const [localPanel, setLocalPanel] = useState('templates');
  const panel = controlledPanel || localPanel;
  const setPanel = onPanelChange || setLocalPanel;
  // Retired templates stay pickable for pages that already use one, so trying a new look is reversible.
  const [openedWith] = useState(design.template);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [trial, setTrial] = useState(null);
  const [applied, setApplied] = useState(null);
  const templates = DESIGN_TEMPLATES.filter((template) => !template.legacy || template.id === design.template || template.id === openedWith);
  const previewContent = useMemo(
    () => (content ? { ...content, avatarUrl: normalizeWebUrl(design.avatarUrl), heroImage: normalizeWebUrl(design.heroImage) } : null),
    [content, design.avatarUrl, design.heroImage],
  );
  const variables = designVariables(design);
  const autoButton = variables['--store-card-accent'];
  const buttons = buttonColors(design);
  const controls = [
    { key: 'background', label: 'Background' },
    { key: 'surface', label: 'Cards' },
    { key: 'text', label: 'Text' },
    { key: 'accent', label: 'Accent' },
  ];

  // A template being tried shows in the live preview; leaving the Design tab ends the trial.
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;
  const trialDesign = trial ? designWithTemplate(design, trial) : null;
  const trialKey = trialDesign ? JSON.stringify(trialDesign) : '';
  useEffect(() => {
    onPreviewRef.current?.(trialDesign);
  }, [trialKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPreviewRef.current?.(null), []);
  useEffect(() => {
    if (applied && design.template !== applied.id) setApplied(null);
  }, [design.template, applied]);

  const applyTemplate = (template) => {
    setApplied({ id: template.id, name: template.name, previous: design });
    onTemplate(template);
    setTrial(null);
    setGalleryOpen(false);
  };
  const tryTemplate = onPreview ? (template) => {
    setTrial(template);
    setGalleryOpen(false);
    // On narrow screens the preview sits under the editor: bring it into view.
    window.requestAnimationFrame(() => {
      if (window.matchMedia?.('(max-width: 900px)').matches) document.getElementById('studio-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  } : null;
  const undoApply = () => {
    if (!applied) return;
    onChange(applied.previous);
    setApplied(null);
  };
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return <div className="design-editor">
    <div className="design-nav" role="group" aria-label="Design settings">{DESIGN_SECTIONS.map(([id, label]) => <button key={id} type="button" aria-pressed={panel === id} className={panel === id ? 'active' : ''} onClick={() => setPanel(id)}>{label}</button>)}</div>

    {panel === 'templates' && <section className="design-section">
      <div className="editor-panel-heading"><div><h3>Templates</h3><span>Your content stays. Fine-tune colours and fonts in Style.</span></div></div>
      <button className="dz-gallery-open" type="button" onClick={() => setGalleryOpen(true)}>
        <span className="dz-gallery-open-art" aria-hidden="true"><Icon name="layers" size={18} /></span>
        <span><b>Browse all templates</b><small>Big previews of your page, filtered by niche.</small></span>
        <Icon name="arrow-right" size={16} />
      </button>
      {applied && <p className="dz-applied" role="status"><Icon name="check" size={14} strokeWidth={2.4} /><span>Applied <b>{applied.name}</b></span><button className="text-button" type="button" onClick={undoApply}>Undo</button></p>}
      <div className="template-list">{templates.map((template) => <TemplatePreviewCard key={template.id} template={template} content={previewContent} selected={design.template === template.id} onSelect={() => applyTemplate(template)} />)}</div>
    </section>}

    {panel === 'style' && <>
      {assistant && <section className="design-section dz-assistant-slot">{assistant}</section>}
      <nav className="dz-jumps" aria-label="Style sections">{STYLE_JUMPS.map(([id, label]) => <button key={id} type="button" onClick={() => jump(id)}>{label}</button>)}</nav>
      <section className="design-section" id="dz-colours">
        <div className="editor-panel-heading"><div><h3>Colours</h3><span>One click recolours everything. Your layout stays.</span></div></div>
        <div className="preset-list">{DESIGN_PRESETS.map((preset) => <button key={preset.name} type="button" className="preset-option" onClick={() => onPreset(preset)} style={{ '--preset-bg': preset.background, '--preset-text': preset.text, '--preset-accent': preset.accent, '--preset-surface': preset.surface }}><span className="preset-sample"><i /><i /></span><b>{preset.name}</b></button>)}</div>
        <PaletteFromPhoto design={design} onApply={onChange} />
        <div className="color-grid">{controls.map((control) => <label className="color-control" key={control.key}><span className="color-swatch" style={{ background: design[control.key] }}><input type="color" value={design[control.key]} onChange={(event) => onChange({ [control.key]: event.target.value })} /></span><span><b>{control.label}</b><code>{design[control.key]}</code></span></label>)}</div>
        <ContrastNote foreground={design.text} background={design.background}><span>Text on background.</span></ContrastNote>
      </section>

      <section className="design-section" id="dz-background">
        <div className="editor-panel-heading"><div><h3>Background</h3><span>Behind everything on your page.</span></div></div>
        <Segmented label="Type" value={design.backgroundType} options={[['solid', 'Colour'], ['gradient', 'Gradient'], ['image', 'Photo'], ['texture', 'Texture']]} onChange={(backgroundType) => onChange({ backgroundType, ...(backgroundType === 'gradient' && !design.gradientTo ? { gradientTo: mixHex(design.background, design.accent, 0.35) } : {}) })} hint={design.backgroundType === 'solid' ? 'Your background colour, plus the template’s own backdrop.' : undefined} />
        {design.backgroundType === 'gradient' && <>
          <div className="dz-color-row">
            <ColorField label="From" value={design.background} fallback={design.background} allowAuto={false} onChange={(background) => background && onChange({ background })} />
            <ColorField label="To" value={design.gradientTo} fallback={mixHex(design.background, design.accent, 0.35)} onChange={(gradientTo) => onChange({ gradientTo })} />
          </div>
          <RangeField label="Angle" value={design.gradientAngle} min={0} max={360} step={15} unit="°" onChange={(gradientAngle) => onChange({ gradientAngle })} />
        </>}
        {design.backgroundType === 'image' && <>
          <ImageInput label="Background photo" value={design.backgroundImage} onChange={(backgroundImage) => onChange({ backgroundImage })} supabase={supabase} userId={userId} />
          <RangeField label="Blur" value={design.backgroundBlur} min={0} max={20} unit="px" onChange={(backgroundBlur) => onChange({ backgroundBlur })} />
          <RangeField label="Dim" value={design.backgroundDim} min={0} max={80} step={5} unit="%" onChange={(backgroundDim) => onChange({ backgroundDim })} hint="Blends the photo toward your background colour so text stays readable." />
        </>}
        {design.backgroundType === 'texture' && <Segmented label="Texture" value={design.texture} options={[['grain', 'Grain'], ['grid', 'Grid'], ['dots', 'Dots']]} onChange={(texture) => onChange({ texture })} hint="Drawn over your background colour." />}
      </section>

      <section className="design-section" id="dz-fonts">
        <div className="editor-panel-heading"><div><h3>Fonts</h3><span>Pick a preset, or set heading and body fonts separately.</span></div></div>
        <div className="font-list" role="group" aria-label="Font presets">{DESIGN_FONTS.map((font) => <button key={font.value} type="button" aria-pressed={design.font === font.value && !design.fontHeading && !design.fontBody} className={`font-option font-${font.value} ${design.font === font.value && !design.fontHeading && !design.fontBody ? 'active' : ''}`} onClick={() => onChange({ font: font.value, fontHeading: '', fontBody: '' })}><span className="font-sample">{font.sample}</span><small>{font.label}</small></button>)}</div>
        <FontPicker label="Heading font" value={design.fontHeading} presetFont={design.font} onChange={(fontHeading) => onChange({ fontHeading })} />
        <FontPicker label="Body font" value={design.fontBody} presetFont={design.font} body onChange={(fontBody) => onChange({ fontBody })} />
        <Segmented label="Text size" value={design.fontScale} options={[['s', 'Small'], ['m', 'Default'], ['l', 'Large']]} onChange={(fontScale) => onChange({ fontScale })} />
      </section>

      <section className="design-section" id="dz-buttons">
        <div className="editor-panel-heading"><div><h3>Buttons and titles</h3><span>The buttons on your offers and links.</span></div></div>
        <div className="field">
          <span className="field-label">Style</span>
          <div className="dz-button-styles" role="group" aria-label="Button style">{BUTTON_STYLES.map(([value, label]) => <button key={value} type="button" aria-pressed={design.buttonVariant === value} className={design.buttonVariant === value ? 'active' : ''} onClick={() => onChange({ buttonVariant: value })}
            style={{ '--b': buttons?.background || autoButton, '--t': buttons?.text || variables['--store-card-accent-text'], '--card': design.surface, '--card-text': variables['--store-card-text'] }}>
            <span className={`dz-btn-sample dz-btn-${value}`}>Buy</span><small>{label}</small>
          </button>)}</div>
          {design.buttonVariant === 'auto' && <small className="field-help">{design.buttonColor ? 'With your own colour, template buttons show as filled.' : 'Uses the template’s own button style.'}</small>}
        </div>
        <Segmented label="Shape" value={design.buttonShape} options={[['auto', 'Corners'], ['sharp', 'Square'], ['soft', 'Rounded'], ['pill', 'Pill']]} onChange={(buttonShape) => onChange({ buttonShape })} hint={design.buttonShape === 'auto' ? 'Follows the corner setting in Layout.' : undefined} />
        <div className="dz-color-row">
          <ColorField label="Button" value={design.buttonColor} fallback={autoButton} onChange={(buttonColor) => onChange({ buttonColor })} />
          <ColorField label="Button text" value={design.buttonTextColor} fallback={buttons ? readableTextColor(buttons.background) : variables['--store-card-accent-text']} onChange={(buttonTextColor) => onChange({ buttonTextColor })} />
        </div>
        {buttons && <ContrastNote foreground={design.buttonTextColor || buttons.text} background={buttons.background}>
          <button className="text-button" type="button" onClick={() => onChange({ buttonTextColor: readableTextColor(buttons.background) })}>Use {readableTextColor(buttons.background) === '#ffffff' ? 'white' : 'black'}</button>
        </ContrastNote>}
        {buttons && design.buttonTextColor && contrastRatio(design.buttonTextColor, buttons.background) < 3 && <p className="field-help">Visitors see {buttons.text === '#ffffff' ? 'white' : 'black'} text until the contrast is at least 3:1.</p>}
        <ColorField label="Titles" value={design.titleColor} fallback={design.text} onChange={(titleColor) => onChange({ titleColor })} />
        {design.titleColor && <ContrastNote foreground={design.titleColor} background={design.background} minimum={3}>
          <span>Titles are large, so 3:1 is enough. Below that, visitors see your text colour.</span>
        </ContrastNote>}
      </section>

      <section className="design-section" id="dz-layout">
        <div className="editor-panel-heading"><div><h3>Layout</h3><span>How your content is arranged.</span></div></div>
        <Segmented label="Content layout" value={design.layout} options={[['stack', 'Stack'], ['grid', 'Grid'], ['masonry', 'Masonry'], ['carousel', 'Carousel'], ['compact', 'Compact']]} onChange={(layout) => onChange({ layout })} />
        <Segmented label="Cards" value={design.buttonStyle} options={[['card', 'Surface'], ['filled', 'Filled'], ['outline', 'Outline']]} onChange={(buttonStyle) => onChange({ buttonStyle })} />
        <Segmented label="Corners" value={design.corners} options={[['sharp', 'Square'], ['soft', 'Soft'], ['pill', 'Round']]} onChange={(corners) => onChange({ corners })} />
        <Segmented label="Sections" value={design.sectionStyle} options={[['cards', 'Cards'], ['editorial', 'Editorial'], ['gallery', 'Gallery']]} onChange={(sectionStyle) => onChange({ sectionStyle })} hint="Gallery shows images large. Editorial numbers your items." />
        <Segmented label="Social links" value={design.socialStyle} options={[['icons', 'Icons'], ['pill', 'Buttons'], ['text', 'Text']]} onChange={(socialStyle) => onChange({ socialStyle })} />
      </section>
    </>}

    {panel === 'header' && <section className="design-section">
      <div className="editor-panel-heading"><div><h3>Photo and cover</h3><span>Your first impression.</span></div>{onEditProfile && <button className="small-action" type="button" onClick={onEditProfile}>Edit name and bio</button>}</div>
      <ImageInput label="Profile photo" value={design.avatarUrl} onChange={(avatarUrl) => onChange({ avatarUrl })} supabase={supabase} userId={userId} />
      <Segmented label="Photo shape" value={design.avatarShape} options={[['circle', 'Circle'], ['rounded', 'Rounded'], ['square', 'Square']]} onChange={(avatarShape) => onChange({ avatarShape })} />
      <ImageInput label="Cover image" value={design.heroImage} onChange={(heroImage) => onChange({ heroImage })} supabase={supabase} userId={userId} />
      <Segmented label="Cover style" value={design.heroHeight} options={[['compact', 'Slim'], ['regular', 'Banner'], ['tall', 'Full bleed']]} onChange={(heroHeight) => onChange({ heroHeight })} hint="Full bleed places your name over the photo." />
      <Segmented label="Image focus" value={design.heroPosition} options={[['top', 'Top'], ['center', 'Center'], ['bottom', 'Bottom']]} onChange={(heroPosition) => onChange({ heroPosition })} />
      <RangeField label="Cover shade" value={design.heroOverlay} min={0} max={90} step={5} unit="%" onChange={(heroOverlay) => onChange({ heroOverlay })} />
      <Segmented label="Text over the cover" value={design.heroTextColor} options={[['light', 'Light'], ['dark', 'Dark']]} onChange={(heroTextColor) => onChange({ heroTextColor })} />
      <Segmented label="Alignment" value={design.heroAlignment} options={[['left', 'Left'], ['center', 'Center']]} onChange={(heroAlignment) => onChange({ heroAlignment })} />
    </section>}

    {galleryOpen && <TemplateGallery templates={templates} current={design.template} content={previewContent} onApply={applyTemplate} onTry={tryTemplate} onClose={() => setGalleryOpen(false)} />}
    {trial && !galleryOpen && <TryBar template={trial} onApply={() => applyTemplate(trial)} onCancel={() => setTrial(null)} onBrowse={() => setGalleryOpen(true)} />}
  </div>;
}

// ---------------------------------------------------------------------------
// Undo / redo for the editor draft
// ---------------------------------------------------------------------------

// draft: { blocks, socialLinks, design } (the editor's own state objects); restore(snapshot) puts a
// snapshot back into that state. Returns undo/redo/reset/flush plus canUndo/canRedo.
export function useDraftHistory(draft, restore) {
  // Re-render only when the buttons' enabled state changes, not on every keystroke.
  const [, setFlags] = useState('');
  const historyRef = useRef(null);
  if (!historyRef.current) {
    historyRef.current = new DraftHistory(draft);
    historyRef.current.onUpdate = (history) => setFlags(`${history.canUndo ? 1 : 0}${history.canRedo ? 1 : 0}`);
  }
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  useEffect(() => {
    historyRef.current.change({ blocks: draft.blocks, socialLinks: draft.socialLinks, design: draft.design });
  }, [draft.blocks, draft.socialLinks, draft.design]);
  useEffect(() => () => historyRef.current.clearPending(), []);

  const undo = useCallback(() => {
    const snapshot = historyRef.current.undo();
    if (snapshot) restoreRef.current(snapshot);
    return Boolean(snapshot);
  }, []);
  const redo = useCallback(() => {
    const snapshot = historyRef.current.redo();
    if (snapshot) restoreRef.current(snapshot);
    return Boolean(snapshot);
  }, []);
  const reset = useCallback((snapshot) => historyRef.current.reset(snapshot), []);
  const flush = useCallback(() => historyRef.current.flush(), []);
  const history = historyRef.current;
  return { undo, redo, reset, flush, canUndo: history.canUndo, canRedo: history.canRedo };
}

export function HistoryTools({ history, canRevert, onRevert }) {
  const [message, setMessage] = useState('');
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const run = (action, done) => {
    if (action()) setMessage(done);
  };
  return <div className="dz-history" role="group" aria-label="Edit history">
    <button className="icon-button" type="button" disabled={!history.canUndo} aria-label="Undo" title={`Undo (${mac ? '⌘Z' : 'Ctrl+Z'})`} aria-keyshortcuts="Meta+Z Control+Z" onClick={() => run(history.undo, 'Undid the last change.')}><Icon name="undo" size={16} /></button>
    <button className="icon-button" type="button" disabled={!history.canRedo} aria-label="Redo" title={`Redo (${mac ? '⇧⌘Z' : 'Ctrl+Y'})`} aria-keyshortcuts="Shift+Meta+Z Control+Y" onClick={() => run(history.redo, 'Redid the change.')}><Icon name="redo" size={16} /></button>
    {canRevert && <button className="text-button dz-revert" type="button" onClick={onRevert}>Revert to live</button>}
    <span className="visually-hidden" aria-live="polite">{message}</span>
  </div>;
}

// ---------------------------------------------------------------------------
// Block editor parts: structure blocks and per-link display options
// ---------------------------------------------------------------------------

export function StructureFields({ block, onChange }) {
  if (block.type === 'heading') {
    return <>
      <label>Heading<input maxLength={80} placeholder="Shop, Free resources, Work with me…" value={block.title || ''} onChange={(event) => onChange({ title: event.target.value })} /></label>
      <p className="field-help">A title for the blocks below it, on your page background.</p>
    </>;
  }
  if (block.type === 'text') {
    const length = String(block.copy || '').length;
    return <label>Text<textarea rows={4} maxLength={TEXT_BLOCK_MAX} value={block.copy || ''} onChange={(event) => onChange({ copy: event.target.value })} /><small className="field-help">Plain text. Line breaks are kept. {length}/{TEXT_BLOCK_MAX}</small></label>;
  }
  return <Segmented label="Style" value={block.variant || 'line'} options={[['line', 'Line'], ['dots', 'Dots'], ['space', 'Space']]} onChange={(variant) => onChange({ variant })} />;
}

const toLocalInput = (iso) => {
  const timestamp = Date.parse(iso || '');
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = (value) => {
  if (!value) return '';
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
};
const formatWhen = (iso) => new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

export function LinkExtrasFields({ block, onChange }) {
  const state = scheduleState(block);
  const from = Date.parse(block.visibleFrom || '');
  const until = Date.parse(block.visibleUntil || '');
  const invalid = Number.isFinite(from) && Number.isFinite(until) && until <= from;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'your time zone';
  const status = invalid ? ''
    : state === 'scheduled' ? `Scheduled. Visitors see it from ${formatWhen(block.visibleFrom)}${Number.isFinite(until) ? ` until ${formatWhen(block.visibleUntil)}` : ''}.`
      : state === 'expired' ? `Expired. Hidden from visitors since ${formatWhen(block.visibleUntil)}.`
        : state === 'live' ? `Showing now${Number.isFinite(until) ? ` until ${formatWhen(block.visibleUntil)}` : ''}.`
          : 'Always shown.';
  return <section className="dz-extras">
    <div className="editor-panel-heading"><div><h3>Display</h3><span>Draw attention to this, or show it only for a while.</span></div></div>
    <Segmented label="Animation" value={block.spotlight || 'none'} options={[['none', 'None'], ['pulse', 'Pulse'], ['shine', 'Shine'], ['wiggle', 'Wiggle']]} onChange={(spotlight) => onChange({ spotlight })} hint={block.spotlight && block.spotlight !== 'none' ? 'Use it on one link at most. Visitors who turn off motion see a still outline.' : undefined} />
    <div className="dz-schedule">
      <label>Show from<input type="datetime-local" value={toLocalInput(block.visibleFrom)} onChange={(event) => onChange({ visibleFrom: fromLocalInput(event.target.value) })} /></label>
      <label>Hide after<input type="datetime-local" aria-invalid={invalid || undefined} value={toLocalInput(block.visibleUntil)} onChange={(event) => onChange({ visibleUntil: fromLocalInput(event.target.value) })} /></label>
    </div>
    {invalid
      ? <p className="field-error">The hide time must be after the show time.</p>
      : <p className="field-help">{status} Times are in {zone}.{(block.visibleFrom || block.visibleUntil) && <> <button className="text-button" type="button" onClick={() => onChange({ visibleFrom: '', visibleUntil: '' })}>Clear schedule</button></>}</p>}
  </section>;
}
