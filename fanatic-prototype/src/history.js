// Undo/redo for the storefront editor draft: { blocks, socialLinks, design }.
// Snapshots are the editor's own immutable state objects, so history shares structure and stays cheap.
// Rapid edits to the same field (typing, colour drags, sliders) are coalesced into one step: a step is
// committed once the field has been idle for `delay` ms, or as soon as a different field changes.
// Structural edits (add, remove, reorder, show/hide, template) commit immediately.

export const HISTORY_LIMIT = 50;
export const HISTORY_DELAY = 700;

const DRAFT_KEYS = ['blocks', 'socialLinks', 'design'];

export const sameDraft = (a, b) => Boolean(a && b) && DRAFT_KEYS.every((key) => a[key] === b[key]);

const changedKeys = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .filter((key) => a[key] !== b[key])
  .sort();

// What a change touched, as a string, or null for a structural change that is its own step.
export function changeKey(prev, next) {
  if (!prev || !next) return null;
  const parts = DRAFT_KEYS.filter((key) => prev[key] !== next[key]);
  if (parts.length !== 1) return null;
  const [part] = parts;
  if (part === 'design') {
    const keys = changedKeys(prev.design, next.design);
    if (keys.length === 0 || keys.includes('template')) return null;
    return `design:${keys.join(',')}`;
  }
  const before = Array.isArray(prev[part]) ? prev[part] : [];
  const after = Array.isArray(next[part]) ? next[part] : [];
  if (before.length !== after.length || before.some((item, index) => item?.id !== after[index]?.id)) return null;
  const edited = after.filter((item, index) => item !== before[index]);
  if (edited.length !== 1) return null;
  const index = after.indexOf(edited[0]);
  const keys = changedKeys(before[index], after[index]);
  if (keys.length === 0 || keys.includes('active')) return null;
  return `${part === 'blocks' ? 'block' : 'social'}:${edited[0].id}:${keys.join(',')}`;
}

export class DraftHistory {
  constructor(initial, { limit = HISTORY_LIMIT, delay = HISTORY_DELAY, schedule = (fn, ms) => setTimeout(fn, ms), cancel = (handle) => clearTimeout(handle), onUpdate } = {}) {
    this.limit = limit;
    this.delay = delay;
    this.schedule = schedule;
    this.cancel = cancel;
    this.onUpdate = onUpdate;
    this.reset(initial);
  }

  reset(snapshot) {
    this.clearPending();
    this.past = [];
    this.future = [];
    this.present = snapshot;
    this.latest = snapshot;
    this.notify();
  }

  // Call with every new draft. Returns nothing; read canUndo/canRedo after.
  change(next) {
    const prev = this.latest;
    if (sameDraft(prev, next)) return;
    this.latest = next;
    this.future = [];
    const key = changeKey(prev, next);
    if (this.pendingKey !== null && key !== this.pendingKey) {
      this.clearPending();
      this.commit(prev);
    }
    if (key === null) {
      this.clearPending();
      this.commit(next);
    } else {
      this.clearPending();
      this.pendingKey = key;
      this.timer = this.schedule(() => {
        this.timer = null;
        this.pendingKey = null;
        this.commit(this.latest);
        this.notify();
      }, this.delay);
    }
    this.notify();
  }

  // Commit a pending (still coalescing) edit now, e.g. before saving.
  flush() {
    if (this.pendingKey === null) return;
    this.clearPending();
    this.commit(this.latest);
    this.notify();
  }

  undo() {
    this.flush();
    if (this.past.length === 0) return null;
    this.future = [this.present, ...this.future].slice(0, this.limit);
    this.present = this.past[this.past.length - 1];
    this.past = this.past.slice(0, -1);
    this.latest = this.present;
    this.notify();
    return this.present;
  }

  redo() {
    this.flush();
    if (this.future.length === 0) return null;
    this.past = [...this.past, this.present].slice(-this.limit);
    [this.present, ...this.future] = this.future;
    this.latest = this.present;
    this.notify();
    return this.present;
  }

  get canUndo() {
    return this.past.length > 0 || (this.pendingKey !== null && !sameDraft(this.latest, this.present));
  }

  get canRedo() {
    return this.future.length > 0;
  }

  commit(snapshot) {
    if (sameDraft(snapshot, this.present)) return;
    this.past = [...this.past, this.present].slice(-this.limit);
    this.present = snapshot;
  }

  clearPending() {
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
    this.pendingKey = null;
  }

  notify() {
    this.onUpdate?.(this);
  }
}

// True when keyboard focus is somewhere the browser's own undo should win (typing in a field).
export function isTextEditable(element) {
  if (!element || typeof element !== 'object') return false;
  if (element.isContentEditable) return true;
  const tag = String(element.tagName || '').toLowerCase();
  if (tag === 'textarea') return !element.readOnly && !element.disabled;
  if (tag !== 'input') return false;
  const type = String(element.type || 'text').toLowerCase();
  return ['text', 'search', 'url', 'email', 'tel', 'password', 'number', 'date', 'datetime-local', 'time', 'month', 'week'].includes(type)
    && !element.readOnly && !element.disabled;
}

// ⌘Z / Ctrl+Z → 'undo'; ⇧⌘Z, Ctrl+Shift+Z, Ctrl+Y → 'redo'; anything else → null.
export function historyShortcut(event) {
  if (!event || event.altKey || !(event.metaKey || event.ctrlKey)) return null;
  const key = String(event.key || '').toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo';
  return null;
}
