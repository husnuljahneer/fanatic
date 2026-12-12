// Studio side of commerce: discount codes, the paid-question inbox, GST tax details and invoices,
// and the add-on / thank-you / question fields inside the block editor. Exported for the lead to
// mount; each view shows a calm "not available yet" state until the commerce migration is applied.
import { useEffect, useMemo, useState } from 'react';
import { NATIVE_PAID_TYPES } from './storefront.js';
import {
  ANSWER_MAX, BUYER_STATES, CODE_STATUS_LABELS, PROMPT_MAX, REPLY_WINDOWS, bumpCandidates, codeStatus, discountDraftToRow,
  discountLabel, financialYear, formatInvoicesCsv, formatPaise, gstinProblem, normalizeGstin, pricePaise, questionState,
  rowToDiscountDraft, stateName, thankYouCandidates, timeLeft,
} from './commerce.js';
import { invokeFunction } from './studio-views.jsx';
import { copyText, downloadCsv, loadErrorMessage } from './ui.jsx';
import { Icon } from './icons.jsx';
import './styles/commerce.css';

const SCHEMA_MISSING = new Set(['42703', '42P01', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);
const notReady = (error) => SCHEMA_MISSING.has(error?.code);
const formatDate = (value, options = { day: 'numeric', month: 'short', year: 'numeric' }) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-IN', options).format(date);
};
// ISO timestamp -> value for <input type="datetime-local"> in the creator's time zone.
const toLocalInput = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const isPaidOffer = (block) => block?.access === 'paid' && NATIVE_PAID_TYPES.includes(block.type);

function Choice({ label, value, options, onChange }) {
  return <div className="field">
    <span className="field-label">{label}</span>
    <div className="segmented segmented-fill" role="group" aria-label={label}>{options.map(([optionValue, optionLabel]) => <button
      key={optionValue} type="button" aria-pressed={value === optionValue} className={value === optionValue ? 'active' : ''} onClick={() => onChange(optionValue)}
    >{optionLabel}</button>)}</div>
  </div>;
}

function Confirm({ message, label, busy, onConfirm, onCancel }) {
  return <span className="confirm-inline" role="group" aria-label="Confirm action">
    <span>{message}</span>
    <button className="danger" type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : label}</button>
    <button className="text-button" type="button" disabled={busy} onClick={onCancel}>Keep</button>
  </span>;
}

function NotReady({ what }) {
  return <div className="management-empty"><p>{what} isn’t available yet.</p><span>The database is missing a recent update. Apply the pending files in supabase/migrations, then reload.</span></div>;
}

// ---------------------------------------------------------------------------
// Discount codes
// ---------------------------------------------------------------------------

export function DiscountsView({ supabase, userId, blocks = [] }) {
  const [codes, setCodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirmDelete, setConfirmDelete] = useState('');
  const offers = useMemo(() => blocks.filter(isPaidOffer), [blocks]);
  const titles = useMemo(() => new Map(blocks.map((block) => [block.id, block.title || block.label])), [blocks]);

  async function load() {
    const { data, error: readError } = await supabase.from('discount_codes').select('*').eq('creator_id', userId).order('created_at', { ascending: false });
    if (readError) {
      setMissing(notReady(readError));
      setError(notReady(readError) ? '' : loadErrorMessage('discount codes', readError));
    } else setCodes(data || []);
    setLoading(false);
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [supabase, userId]);

  const startEdit = (row) => {
    const next = rowToDiscountDraft(row);
    setDraft({ ...next, startsAt: toLocalInput(next.startsAt), endsAt: toLocalInput(next.endsAt) });
    setEditing(row?.id || 'new');
    setError('');
    setNotice('');
  };
  const set = (patch) => setDraft((current) => ({ ...current, ...patch }));

  async function save(event) {
    event.preventDefault();
    const { row, error: draftError } = discountDraftToRow(draft);
    if (draftError) {
      setError(draftError);
      return;
    }
    setBusy('save');
    setError('');
    const request = editing === 'new'
      ? supabase.from('discount_codes').insert({ ...row, creator_id: userId })
      : supabase.from('discount_codes').update(row).eq('id', editing);
    const { error: saveError } = await request;
    setBusy('');
    if (saveError) {
      setError(saveError.code === '23505' ? `You already have a code called ${row.code}.` : saveError.code === '23514' ? 'Check the code’s values: a 100% code needs a usage limit.' : saveError.message);
      return;
    }
    setNotice(editing === 'new' ? `${row.code} is ready to share.` : `${row.code} saved.`);
    setEditing(null);
    load();
  }

  async function toggle(code) {
    setBusy(code.id);
    const { error: saveError } = await supabase.from('discount_codes').update({ active: !code.active }).eq('id', code.id);
    setBusy('');
    if (saveError) setError(saveError.message);
    else load();
  }

  async function remove(code) {
    setBusy(code.id);
    const { error: deleteError } = await supabase.from('discount_codes').delete().eq('id', code.id);
    setBusy('');
    setConfirmDelete('');
    if (deleteError) setError(deleteError.message);
    else load();
  }

  return <section className="management-page commerce-page">
    <div className="management-heading">
      <div><h2>Discount codes</h2><p>Codes buyers enter at checkout. Prices are always worked out on the server.</p></div>
      {!missing && !editing && <button className="publish" type="button" onClick={() => startEdit(null)}><Icon name="plus" size={16} />New code</button>}
    </div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {missing ? <NotReady what="Discount codes" /> : <>
      {editing && draft && <form className="card commerce-form" onSubmit={save}>
        <div className="card-heading"><div><h3>{editing === 'new' ? 'New discount code' : `Edit ${draft.code}`}</h3><p>Codes aren’t case-sensitive for buyers.</p></div></div>
        <div className="form-grid">
          <label>Code<input value={draft.code} maxLength={32} placeholder="DIWALI20" autoCapitalize="characters" spellCheck={false} onChange={(event) => set({ code: event.target.value.toUpperCase().replace(/\s/g, '') })} required /></label>
          <Choice label="Discount" value={draft.kind} options={[['percent', 'Percent off'], ['fixed', '₹ off']]} onChange={(kind) => set({ kind })} />
          <label>{draft.kind === 'percent' ? 'Percent off' : 'Amount off'}<div className="input-affix">{draft.kind === 'fixed' && <span>₹</span>}<input inputMode="decimal" value={draft.value} onChange={(event) => set({ value: event.target.value.replace(/[^0-9.]/g, '').slice(0, 10) })} required />{draft.kind === 'percent' && <span>%</span>}</div></label>
          <label>Total uses <span>(optional)</span><input inputMode="numeric" placeholder="Unlimited" value={draft.maxRedemptions} onChange={(event) => set({ maxRedemptions: event.target.value.replace(/\D/g, '').slice(0, 6) })} /></label>
          <label>Starts <span>(optional)</span><input type="datetime-local" value={draft.startsAt} onChange={(event) => set({ startsAt: event.target.value })} /></label>
          <label>Ends <span>(optional)</span><input type="datetime-local" value={draft.endsAt} onChange={(event) => set({ endsAt: event.target.value })} /></label>
        </div>
        <Choice label="Works on" value={draft.appliesTo} options={[['all', 'All paid offers'], ['blocks', 'Selected offers']]} onChange={(appliesTo) => set({ appliesTo })} />
        {draft.appliesTo === 'blocks' && (offers.length ? <fieldset className="commerce-checklist"><legend>Offers</legend>{offers.map((offer) => <label key={offer.id} className="consent-field">
          <input type="checkbox" checked={draft.blockIds.includes(offer.id)} onChange={(event) => set({ blockIds: event.target.checked ? [...draft.blockIds, offer.id] : draft.blockIds.filter((id) => id !== offer.id) })} />
          <span>{offer.title || offer.label} · {formatPaise(pricePaise(offer.price) ?? 0)}</span>
        </label>)}</fieldset> : <p className="field-help">Add a paid booking, download, webinar or question to your page first.</p>)}
        <label className="consent-field"><input type="checkbox" checked={draft.oncePerEmail} onChange={(event) => set({ oncePerEmail: event.target.checked })} /><span>One use per buyer email</span></label>
        <label className="consent-field"><input type="checkbox" checked={draft.active} onChange={(event) => set({ active: event.target.checked })} /><span>Active</span></label>
        {draft.kind === 'percent' && Number(draft.value) === 100 && <p className="field-help">A 100% code gives the offer away. Buyers skip payment, nothing is charged, and each use counts toward the limit you set.</p>}
        <div className="settings-actions">
          <button className="publish" type="submit" disabled={busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save code'}</button>
          <button className="ghost" type="button" onClick={() => { setEditing(null); setError(''); }}>Cancel</button>
        </div>
      </form>}
      {loading ? <div className="management-loading">Loading codes…</div> : codes.length === 0 ? (!editing && <div className="management-empty"><p>No discount codes yet.</p><span>Create a code for a launch, a festival sale, or a thank-you offer after purchase.</span></div>) : <div className="commerce-list" role="list">
        {codes.map((code) => {
          const status = codeStatus(code);
          return <article className="commerce-row" role="listitem" key={code.id}>
            <div className="commerce-row-main">
              <b className="commerce-code">{code.code}</b>
              <span>{discountLabel(code)} · {code.applies_to === 'all' ? 'all paid offers' : (code.block_ids || []).map((id) => titles.get(id) || 'removed offer').join(', ')}</span>
              <small>{code.redemption_count}{code.max_redemptions ? ` of ${code.max_redemptions}` : ''} used{code.once_per_email ? ' · once per email' : ''}{code.starts_at ? ` · from ${formatDate(code.starts_at)}` : ''}{code.ends_at ? ` · until ${formatDate(code.ends_at)}` : ''}</small>
            </div>
            <span className={`commerce-status is-${status}`}>{CODE_STATUS_LABELS[status]}</span>
            <div className="commerce-row-actions">
              {confirmDelete === code.id ? <Confirm message={`Delete ${code.code}?`} label="Delete" busy={busy === code.id} onConfirm={() => remove(code)} onCancel={() => setConfirmDelete('')} /> : <>
                <button className="small-action" type="button" onClick={() => copyText(code.code)}>Copy</button>
                <button className="small-action" type="button" onClick={() => startEdit(code)}>Edit</button>
                <button className="small-action" type="button" disabled={busy === code.id} onClick={() => toggle(code)}>{code.active ? 'Turn off' : 'Turn on'}</button>
                {code.redemption_count === 0 && <button className="remove-link" type="button" onClick={() => setConfirmDelete(code.id)}>Delete</button>}
              </>}
            </div>
          </article>;
        })}
      </div>}
      <p className="customer-privacy-note">Used codes can be turned off but not deleted, so your order history stays accurate.</p>
    </>}
  </section>;
}

// ---------------------------------------------------------------------------
// Paid questions inbox
// ---------------------------------------------------------------------------

const QUESTION_FILTERS = [['open', 'Open'], ['overdue', 'Overdue'], ['answered', 'Answered'], ['refunded', 'Refunded']];

export function QuestionsView({ supabase, userId }) {
  const [questions, setQuestions] = useState([]);
  const [orders, setOrders] = useState(new Map());
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('open');
  const [openId, setOpenId] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRefund, setConfirmRefund] = useState('');
  const [now, setNow] = useState(() => Date.now());

  async function load() {
    const { data, error: readError } = await supabase.from('creator_questions')
      .select('id,order_id,block_id,title,customer_name,customer_email,question,answer,status,reply_window_hours,asked_at,due_at,answered_at')
      .eq('creator_id', userId)
      .order('due_at', { ascending: true })
      .limit(500);
    if (readError) {
      setMissing(notReady(readError));
      setError(notReady(readError) ? '' : loadErrorMessage('questions', readError));
      setLoading(false);
      return;
    }
    setQuestions(data || []);
    const ids = (data || []).map((row) => row.order_id);
    if (ids.length) {
      const { data: orderRows } = await supabase.from('orders').select('id,amount_paise,refunded_paise,status').in('id', ids);
      setOrders(new Map((orderRows || []).map((row) => [row.id, row])));
    }
    setNow(Date.now());
    setLoading(false);
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [supabase, userId]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const counts = useMemo(() => {
    const result = { open: 0, overdue: 0, answered: 0, refunded: 0 };
    for (const question of questions) result[questionState(question, now)] += 1;
    return result;
  }, [now, questions]);
  const visible = questions.filter((question) => questionState(question, now) === filter);

  async function sendAnswer(question) {
    setBusy(`answer:${question.id}`);
    setError('');
    const { data, error: answerError } = await supabase.rpc('answer_creator_question', { p_question_id: question.id, p_answer: answer });
    setBusy('');
    if (answerError) {
      setError(answerError.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    setQuestions((current) => current.map((item) => (item.id === question.id ? { ...item, ...row } : item)));
    setNotice(`Answer saved. ${question.customer_name} can read it on their manage page${question.answered_at ? '' : ', and we email them when email is set up'}.`);
    setOpenId('');
    setAnswer('');
  }

  async function refund(question) {
    setBusy(`refund:${question.id}`);
    setError('');
    const { data, error: refundError } = await invokeFunction(supabase, 'refund-order', { orderId: question.order_id });
    setBusy('');
    setConfirmRefund('');
    if (refundError) {
      setError(refundError.message);
      return;
    }
    setNotice(data?.status === 'pending_record' ? 'Refund started. It will show here once Razorpay confirms it.' : `Refunded ${question.customer_name}. Razorpay returns the money in 5 to 7 working days.`);
    load();
  }

  return <section className="management-page commerce-page">
    <div className="management-heading"><div><h2>Questions</h2><p>Paid questions from your Priority DM offers. Reply before the promised time, or refund in one click.</p></div></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {missing ? <NotReady what="Questions" /> : <>
      <div className="segmented" role="tablist" aria-label="Filter questions">{QUESTION_FILTERS.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={filter === value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>
        {label}{counts[value] > 0 && <span className={`count-pill ${value === 'overdue' ? 'is-warning' : ''}`}>{counts[value]}</span>}
      </button>)}</div>
      {loading ? <div className="management-loading">Loading questions…</div> : visible.length === 0 ? <div className="management-empty compact"><p>{filter === 'open' ? 'No open questions.' : filter === 'overdue' ? 'Nothing overdue.' : filter === 'answered' ? 'No answered questions yet.' : 'No refunded questions.'}</p>{filter === 'open' && <span>Add a Priority DM block to your page to start taking paid questions.</span>}</div> : <div className="commerce-list" role="list">
        {visible.map((question) => {
          const state = questionState(question, now);
          const order = orders.get(question.order_id);
          const refundable = order && ['paid', 'partially_refunded'].includes(order.status) && order.amount_paise > order.refunded_paise;
          const expanded = openId === question.id;
          return <article className={`commerce-question is-${state}`} role="listitem" key={question.id}>
            <header>
              <div><b>{question.customer_name}</b><a href={`mailto:${encodeURIComponent(question.customer_email)}`}>{question.customer_email}</a></div>
              <span className={`commerce-status is-${state}`}>{state === 'open' ? timeLeft(question.due_at, now) : state === 'overdue' ? timeLeft(question.due_at, now) : state === 'answered' ? `Answered ${formatDate(question.answered_at)}` : 'Refunded'}</span>
            </header>
            <small>{question.title} · asked {formatDate(question.asked_at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{order ? ` · ${formatPaise(order.amount_paise)}` : ''}</small>
            <p className="commerce-question-text">{question.question}</p>
            {question.answer && !expanded && <div className="commerce-answer"><b>Your answer</b><p>{question.answer}</p></div>}
            {expanded ? <div className="commerce-reply">
              <label>Your answer<textarea rows="6" maxLength={ANSWER_MAX} value={answer} onChange={(event) => setAnswer(event.target.value)} /></label>
              <small className="field-help">{answer.length.toLocaleString('en-IN')} / {ANSWER_MAX.toLocaleString('en-IN')} characters. The buyer reads this on their manage page.</small>
              <div className="settings-actions">
                <button className="publish" type="button" disabled={!answer.trim() || busy === `answer:${question.id}`} onClick={() => sendAnswer(question)}>{busy === `answer:${question.id}` ? 'Saving…' : question.answer ? 'Save answer' : 'Send answer'}</button>
                <button className="ghost" type="button" onClick={() => { setOpenId(''); setAnswer(''); }}>Cancel</button>
              </div>
            </div> : <div className="commerce-row-actions">
              {state !== 'refunded' && <button className="small-action" type="button" onClick={() => { setOpenId(question.id); setAnswer(question.answer || ''); }}>{question.answer ? 'Edit answer' : 'Answer'}</button>}
              {refundable && (confirmRefund === question.id
                ? <Confirm message={`Refund ${formatPaise(order.amount_paise - order.refunded_paise)} to ${question.customer_name}?`} label="Refund" busy={busy === `refund:${question.id}`} onConfirm={() => refund(question)} onCancel={() => setConfirmRefund('')} />
                : <button className={state === 'overdue' ? 'small-action is-danger' : 'remove-link'} type="button" onClick={() => setConfirmRefund(question.id)}>Refund</button>)}
            </div>}
          </article>;
        })}
      </div>}
    </>}
  </section>;
}

// ---------------------------------------------------------------------------
// GST: tax details and invoices
// ---------------------------------------------------------------------------

const CA_NOTE = 'Fanatic fills invoices from the details below at 18% GST included in your price, split into CGST and SGST for buyers in your state and IGST for others. Confirm the rate, SAC code and invoice wording with your CA before turning this on. Fanatic doesn’t give tax advice.';

export function TaxSettingsPanel({ supabase, userId }) {
  const [form, setForm] = useState({ registered: false, gstin: '', legalName: '', address: '', stateCode: '', prefix: 'FAN', sac: '' });
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    supabase.from('creator_tax_profiles').select('*').eq('creator_id', userId).maybeSingle().then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) {
        setMissing(notReady(readError));
        if (!notReady(readError)) setError(loadErrorMessage('tax details', readError));
      } else if (data) {
        setForm({ registered: data.gst_registered, gstin: data.gstin || '', legalName: data.legal_name || '', address: data.address || '', stateCode: data.state_code || '', prefix: data.invoice_prefix || 'FAN', sac: data.sac_code || '' });
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [supabase, userId]);

  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const gstinError = gstinProblem(form.gstin);
  const gstin = normalizeGstin(form.gstin);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const { error: saveError } = await supabase.rpc('save_creator_tax_profile', {
      p_gst_registered: form.registered,
      p_gstin: gstin,
      p_legal_name: form.legalName,
      p_address: form.address,
      p_state_code: form.stateCode,
      p_invoice_prefix: form.prefix,
      p_sac_code: form.sac,
    });
    setBusy(false);
    if (saveError) setError(notReady(saveError) ? 'Tax details can’t be saved until the latest database update is applied.' : saveError.message);
    else setNotice(form.registered ? 'Saved. Paid orders from now on get a GST invoice.' : 'Saved. New orders won’t get GST invoices.');
  }

  return <section className="settings-panel commerce-tax">
    <div className="settings-panel-heading"><h3>GST invoices</h3><p>For creators registered under GST in India.</p></div>
    {missing ? <p className="management-empty">GST invoices aren’t available until the latest database update is applied.</p> : loading ? <div className="management-loading">Loading…</div> : <form className="settings-form" onSubmit={save}>
      <p className="commerce-ca-note" role="note"><Icon name="help" size={16} />{CA_NOTE}</p>
      <label className="consent-field"><input type="checkbox" checked={form.registered} onChange={(event) => set({ registered: event.target.checked })} /><span>I’m GST registered. Issue an invoice for every paid order.</span></label>
      <div className="form-grid">
        <label>GSTIN<input value={form.gstin} maxLength={20} spellCheck={false} autoCapitalize="characters" placeholder="27AAPFU0939F1ZV" aria-invalid={Boolean(gstinError)} onChange={(event) => {
          const value = event.target.value.toUpperCase();
          const next = normalizeGstin(value);
          set({ gstin: value, ...(next.length === 15 && !gstinProblem(next) ? { stateCode: next.slice(0, 2) } : {}) });
        }} />{gstinError && <small className="field-error">{gstinError}</small>}</label>
        <label>State<select value={form.stateCode} onChange={(event) => set({ stateCode: event.target.value })}>
          <option value="">Choose a state</option>
          {BUYER_STATES.map((state) => <option key={state.code} value={state.code}>{state.name} ({state.code})</option>)}
        </select></label>
        <label>Legal name<input value={form.legalName} maxLength={120} placeholder="As on your GST certificate" onChange={(event) => set({ legalName: event.target.value })} /></label>
        <label>Invoice prefix<input value={form.prefix} maxLength={3} onChange={(event) => set({ prefix: event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /><small className="field-help">Invoices are numbered {form.prefix || 'FAN'}/{financialYear(new Date()).short}/000001 and up, per financial year.</small></label>
        <label>SAC code <span>(optional)</span><input value={form.sac} maxLength={8} inputMode="numeric" placeholder="Ask your CA" onChange={(event) => set({ sac: event.target.value.replace(/\D/g, '') })} /></label>
      </div>
      <label>Registered address<textarea rows="3" maxLength={400} value={form.address} onChange={(event) => set({ address: event.target.value })} /></label>
      {error && <p className="settings-error" role="alert">{error}</p>}
      {notice && <p className="settings-notice" role="status">{notice}</p>}
      <div className="settings-actions"><button className="publish" type="submit" disabled={busy || Boolean(gstinError)}>{busy ? 'Saving…' : 'Save tax details'}</button></div>
      <p className="field-help">Invoices are issued when an order is paid and never renumbered. Refunds don’t create credit notes yet: issue those yourself if your CA asks for them.</p>
    </form>}
  </section>;
}

export function InvoicesPanel({ supabase, userId }) {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [year, setYear] = useState('');

  useEffect(() => {
    let active = true;
    supabase.from('order_invoices')
      .select('invoice_number,fy_start,issued_at,buyer_name,place_of_supply,supplier_gstin,tax_rate_bps,taxable_paise,cgst_paise,sgst_paise,igst_paise,total_paise,lines,order_id')
      .eq('creator_id', userId)
      .order('issued_at', { ascending: false })
      .limit(5000)
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) {
          setMissing(notReady(readError));
          if (!notReady(readError)) setError(loadErrorMessage('invoices', readError));
        } else {
          setInvoices(data || []);
          if (data?.length) setYear(String(data[0].fy_start));
        }
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  const years = [...new Set(invoices.map((invoice) => invoice.fy_start))].sort((a, b) => b - a);
  const shown = invoices.filter((invoice) => !year || String(invoice.fy_start) === year);
  const label = (start) => `FY ${start}-${String((Number(start) + 1) % 100).padStart(2, '0')}`;
  const totals = shown.reduce((sum, invoice) => ({ taxable: sum.taxable + invoice.taxable_paise, tax: sum.tax + invoice.cgst_paise + invoice.sgst_paise + invoice.igst_paise, total: sum.total + invoice.total_paise }), { taxable: 0, tax: 0, total: 0 });

  return <section className="settings-panel commerce-invoices">
    <div className="settings-panel-heading"><h3>Invoices</h3><p>GST invoices issued for your paid orders.</p></div>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {missing ? <p className="management-empty">Invoices aren’t available until the latest database update is applied.</p> : loading ? <div className="management-loading">Loading invoices…</div> : invoices.length === 0 ? <p className="management-empty">No invoices yet. Turn on GST invoices above, and paid orders get one automatically.</p> : <>
      <div className="customer-toolbar">
        <label>Financial year<select value={year} onChange={(event) => setYear(event.target.value)}>{years.map((start) => <option key={start} value={String(start)}>{label(start)}</option>)}<option value="">All years</option></select></label>
        <span>{shown.length} invoices · {formatPaise(totals.total)} incl. {formatPaise(totals.tax)} GST</span>
        <button className="ghost" type="button" disabled={!shown.length} onClick={() => downloadCsv(`fanatic-invoices-${year ? label(year).slice(3) : 'all'}.csv`, formatInvoicesCsv(shown))}>Export CSV</button>
      </div>
      <div className="table-scroll"><table className="data-table commerce-invoice-table">
        <thead><tr><th>Invoice</th><th>Date</th><th>Buyer</th><th>Place of supply</th><th>Taxable</th><th>GST</th><th>Total</th></tr></thead>
        <tbody>{shown.slice(0, 200).map((invoice) => <tr key={invoice.invoice_number}>
          <td className="commerce-code">{invoice.invoice_number}</td>
          <td>{formatDate(invoice.issued_at)}</td>
          <td>{invoice.buyer_name}</td>
          <td>{stateName(invoice.place_of_supply) || invoice.place_of_supply}</td>
          <td>{formatPaise(invoice.taxable_paise)}</td>
          <td>{formatPaise(invoice.cgst_paise + invoice.sgst_paise + invoice.igst_paise)}{invoice.igst_paise ? ' IGST' : ' CGST+SGST'}</td>
          <td>{formatPaise(invoice.total_paise)}</td>
        </tr>)}</tbody>
      </table></div>
      {shown.length > 200 && <p className="field-help">Showing the latest 200. The CSV has all {shown.length}.</p>}
    </>}
  </section>;
}

// ---------------------------------------------------------------------------
// Block editor fields: add-on, thank-you offer, question settings
// ---------------------------------------------------------------------------

export function CommerceBlockFields({ block, blocks = [], onChange, supabase, userId }) {
  const isQuestion = block.type === 'question';
  const paid = isPaidOffer(block);
  const [codes, setCodes] = useState([]);

  // Questions are always paid: the access switch has nothing else to offer.
  useEffect(() => {
    if (isQuestion && (block.access !== 'paid' || !block.replyWindow)) onChange({ access: 'paid', replyWindow: block.replyWindow || '48h' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.id, isQuestion]);

  useEffect(() => {
    if (!paid || !block.thankYouBlockId || !supabase || !userId) return undefined;
    let active = true;
    supabase.from('discount_codes').select('id,code,active').eq('creator_id', userId).order('code').then(({ data, error }) => {
      if (active && !error) setCodes(data || []);
    });
    return () => { active = false; };
  }, [block.thankYouBlockId, paid, supabase, userId]);

  if (!isQuestion && !paid) return null;
  const bumpTargets = bumpCandidates(block, blocks);
  const bumpTarget = bumpTargets.find((item) => item.id === block.bumpBlockId);
  const nextOffers = thankYouCandidates(block, blocks);

  return <section className="commerce-block-fields">
    {isQuestion && <>
      <label>Reply within<select value={block.replyWindow || '48h'} onChange={(event) => onChange({ replyWindow: event.target.value })}>
        {REPLY_WINDOWS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select><small className="field-help">Shown to buyers. Questions past this time are marked overdue so you can answer or refund.</small></label>
      <label>Prompt for buyers <span>(optional)</span><textarea rows="2" maxLength={PROMPT_MAX} placeholder="Share your portfolio link and what you want feedback on." value={block.prompt || ''} onChange={(event) => onChange({ prompt: event.target.value })} /></label>
    </>}
    {paid && <>
      <div className="editor-panel-heading"><div><h3>Add-on at checkout</h3><span>One paid download buyers can add with a tick.</span></div></div>
      {bumpTargets.length === 0 ? <p className="field-help">Add a paid download to your page to offer it here. You can hide it from the page and still sell it as an add-on.</p> : <div className="form-grid">
        <label>Add-on<select value={bumpTarget ? block.bumpBlockId : ''} onChange={(event) => onChange({ bumpBlockId: event.target.value, ...(event.target.value ? {} : { bumpPrice: '' }) })}>
          <option value="">No add-on</option>
          {bumpTargets.map((item) => <option key={item.id} value={item.id}>{item.title || 'Untitled download'}{item.active === false ? ' (hidden)' : ''}</option>)}
        </select></label>
        {bumpTarget && <label>Add-on price<div className="input-affix"><span>₹</span><input inputMode="decimal" placeholder={bumpTarget.price || ''} value={block.bumpPrice || ''} onChange={(event) => onChange({ bumpPrice: event.target.value.replace(/[^0-9.]/g, '').slice(0, 10) })} /></div></label>}
      </div>}
      {block.bumpBlockId && !bumpTarget && <p className="management-error">The add-on was removed or isn’t a paid download any more. <button className="text-button" type="button" onClick={() => onChange({ bumpBlockId: '', bumpPrice: '' })}>Remove add-on</button></p>}
      {bumpTarget && <p className="field-help">Checkout shows “Add {bumpTarget.title} for {formatPaise(pricePaise(block.bumpPrice) ?? pricePaise(bumpTarget.price) ?? 0)}”. Leave the price empty to use the download’s own price.</p>}

      <div className="editor-panel-heading"><div><h3>After purchase</h3><span>Suggest one more offer on the thank-you screen.</span></div></div>
      <div className="form-grid">
        <label>Next offer<select value={nextOffers.some((item) => item.id === block.thankYouBlockId) ? block.thankYouBlockId : ''} onChange={(event) => onChange({ thankYouBlockId: event.target.value, ...(event.target.value ? {} : { thankYouCodeId: '' }) })}>
          <option value="">Nothing</option>
          {nextOffers.map((item) => <option key={item.id} value={item.id}>{item.title || item.label}</option>)}
        </select></label>
        {block.thankYouBlockId && <label>With code <span>(optional)</span><select value={block.thankYouCodeId || ''} onChange={(event) => onChange({ thankYouCodeId: event.target.value })}>
          <option value="">No code</option>
          {codes.map((code) => <option key={code.id} value={code.id}>{code.code}{code.active ? '' : ' (off)'}</option>)}
        </select></label>}
      </div>
      {block.thankYouBlockId && !nextOffers.some((item) => item.id === block.thankYouBlockId) && <p className="management-error">The offer shown after purchase is hidden or was removed. <button className="text-button" type="button" onClick={() => onChange({ thankYouBlockId: '', thankYouCodeId: '' })}>Clear it</button></p>}
      {block.thankYouCodeId && <p className="field-help">The code is shown only to people who just bought, and only if it works on the next offer.</p>}
    </>}
  </section>;
}
