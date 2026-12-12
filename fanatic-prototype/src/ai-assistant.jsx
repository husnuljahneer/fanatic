// AI design assistant for Design → Style. Sends the current design and a short request to the
// ai-design Edge Function and shows the suggested patch as a before/after swatch. Nothing changes
// until Apply, which goes through the editor's onChange, so Undo reverses it.
// The summary is rendered as plain text only. The patch is re-checked here (known keys, hex
// colours, plain values) on top of the server's allowlist.
import { useState } from 'react';
import { FEATURES } from './features.js';
import { Icon } from './icons.jsx';
import { invokeFunction } from './studio-views.jsx';
import './styles/integrations.css';

const PROMPT_MAX = 500;
const CHIPS = ['Warmer', 'More premium', 'Bold and playful', 'Minimal'];
const HEX = /^#[0-9a-f]{6}$/i;

const KEY_LABELS = {
  background: 'Background', surface: 'Cards', text: 'Text', accent: 'Accent', font: 'Font', layout: 'Layout',
  buttonStyle: 'Buttons', corners: 'Corners', heroOverlay: 'Cover shade', heroAlignment: 'Header alignment',
  heroPosition: 'Cover focus', heroTextColor: 'Cover text', heroHeight: 'Cover size', avatarShape: 'Photo shape',
  socialStyle: 'Social links', sectionStyle: 'Sections', backgroundType: 'Background type', gradientTo: 'Gradient',
  gradientAngle: 'Gradient angle', texture: 'Texture', buttonVariant: 'Button style', buttonShape: 'Button shape',
  buttonColor: 'Button colour', buttonTextColor: 'Button text', titleColor: 'Title colour', fontHeading: 'Heading font',
  fontBody: 'Body font', fontScale: 'Text size',
};
const COLOR_KEYS = new Set(['background', 'surface', 'text', 'accent', 'gradientTo', 'buttonColor', 'buttonTextColor', 'titleColor']);

function cleanPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([key, value]) => {
    if (!Object.hasOwn(KEY_LABELS, key)) return false;
    if (COLOR_KEYS.has(key)) return typeof value === 'string' && HEX.test(value);
    return (typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value)) || (Number.isInteger(value) && value >= 0 && value <= 360);
  }));
}

const plainText = (value, max = 240) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const hex = (value, fallback) => (typeof value === 'string' && HEX.test(value) ? value : fallback);

function Swatch({ label, design }) {
  const background = hex(design.background, '#ffffff');
  const surface = hex(design.surface, '#ffffff');
  const text = hex(design.text, '#111111');
  const accent = hex(design.accent, '#111111');
  const buttonColor = hex(design.buttonColor, accent);
  const buttonText = hex(design.buttonTextColor, '#ffffff');
  const backgroundImage = design.backgroundType === 'gradient' && HEX.test(design.gradientTo || '')
    ? `linear-gradient(${Number(design.gradientAngle) || 180}deg, ${background}, ${design.gradientTo})`
    : undefined;
  const radius = design.corners === 'sharp' ? 3 : design.corners === 'pill' ? 999 : 8;
  return <div className="ai-swatch" style={{ background, backgroundImage, color: text }}>
    <small style={{ color: hex(design.titleColor, text) }}>{label}</small>
    <div className="ai-swatch-chips" aria-hidden="true">{[background, surface, text, accent].map((color, index) => <i key={`${color}-${index}`} style={{ background: color }} />)}</div>
    <span className="ai-swatch-sample" style={{ background: design.buttonStyle === 'outline' ? 'transparent' : design.buttonStyle === 'card' ? surface : buttonColor, color: design.buttonStyle === 'filled' ? buttonText : text, border: `1px solid ${design.buttonStyle === 'outline' ? text : 'transparent'}`, borderRadius: radius }}>Book a call</span>
  </div>;
}

export function AiDesignAssistant({ supabase, design, onApply }) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [result, setResult] = useState(null);

  if (!FEATURES.aiDesign) {
    return <div className="ai-assistant">
      <div className="ai-assistant-head"><Icon name="sparkles" size={16} /><h3>Design assistant</h3></div>
      <p className="field-help">AI design suggestions aren’t set up yet. The controls below work as usual.</p>
    </div>;
  }

  const ask = async (text) => {
    const request = plainText(text, PROMPT_MAX);
    if (request.length < 2 || busy) return;
    setBusy(true);
    setMessage(null);
    setResult(null);
    const { data, error } = await invokeFunction(supabase, 'ai-design', { prompt: request, design });
    setBusy(false);
    if (error) {
      setMessage({ kind: error.status === 503 || error.status === 429 ? 'notice' : 'error', text: error.message || 'The assistant didn’t respond. Try again.' });
      return;
    }
    const patch = cleanPatch(data?.patch);
    const changed = Object.keys(patch).filter((key) => patch[key] !== design?.[key]);
    if (changed.length === 0) {
      setMessage({ kind: 'notice', text: plainText(data?.summary) || 'No changes suggested. Try describing the look in other words.' });
      return;
    }
    setResult({
      patch: Object.fromEntries(changed.map((key) => [key, patch[key]])),
      changed,
      summary: plainText(data?.summary) || 'Updated your design.',
      before: design,
      remaining: Number.isInteger(data?.remaining) ? data.remaining : null,
    });
  };

  const apply = () => {
    onApply?.(result.patch);
    setMessage({ kind: 'notice', text: 'Applied. Use Undo to go back.' });
    setResult(null);
  };

  return <div className="ai-assistant">
    <div className="ai-assistant-head"><Icon name="sparkles" size={16} /><h3>Design assistant</h3></div>
    <form onSubmit={(event) => { event.preventDefault(); ask(prompt); }}>
      <label className="visually-hidden" htmlFor="ai-design-prompt">Describe the look you want</label>
      <textarea id="ai-design-prompt" rows="2" maxLength={PROMPT_MAX} value={prompt} disabled={busy} placeholder="Describe the look you want, like “calm and earthy for a yoga teacher”" onChange={(event) => setPrompt(event.target.value)} />
      <div className="ai-assistant-chips" role="group" aria-label="Quick suggestions">
        {CHIPS.map((chip) => <button key={chip} type="button" disabled={busy} onClick={() => { setPrompt(chip); ask(chip); }}>{chip}</button>)}
      </div>
      <div className="ai-assistant-row">
        <span className="field-help">{busy ? 'Thinking about your page…' : 'Only your design, name, bio and block titles are sent.'}</span>
        <button className="ghost" type="submit" disabled={busy || plainText(prompt).length < 2}>{busy ? 'Suggesting…' : 'Suggest'}</button>
      </div>
    </form>
    {message && <p className={message.kind === 'error' ? 'inline-error' : 'inline-notice'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    {result && <div className="ai-assistant-result" aria-live="polite">
      <p>{result.summary}</p>
      <div className="ai-swatches">
        <Swatch label="Before" design={result.before} />
        <Icon name="redo" size={16} />
        <Swatch label="After" design={{ ...result.before, ...result.patch }} />
      </div>
      <div className="ai-changes" aria-label="What changes">{result.changed.map((key) => <span key={key}>{KEY_LABELS[key]}</span>)}</div>
      <div className="ai-assistant-row">
        <span className="field-help">{result.remaining !== null ? `${result.remaining} ${result.remaining === 1 ? 'suggestion' : 'suggestions'} left today` : ''}</span>
        <div className="settings-actions">
          <button className="text-button" type="button" onClick={() => setResult(null)}>Discard</button>
          <button className="publish" type="button" onClick={apply}>Apply</button>
        </div>
      </div>
    </div>}
  </div>;
}
