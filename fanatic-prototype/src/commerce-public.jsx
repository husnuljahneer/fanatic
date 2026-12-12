// Visitor side of commerce: discount codes, the order add-on, the GST state question, paid
// questions, the thank-you offer, and the extra sections of the buyer's manage page (add-ons,
// question and answer, printable invoice). Every server call degrades to "not shown" when the
// commerce migration isn't applied yet, so checkout keeps working as before.
import { useEffect, useRef, useState } from 'react';
import { NATIVE_PAID_TYPES, normalizeWebUrl } from './storefront.js';
import { getCheckoutOptions, previewDiscountCode, purchasedFileUrl } from './checkout.js';
import { BUYER_STATES, QUESTION_MAX, formatPaise, normalizeCode, pricePaise, replyWindow, stateName } from './commerce.js';
import { getAnalyticsSource } from './storefront-view.jsx';
import './styles/commerce.css';

const INTERNAL_CODES = /^(42|PGRST|08|53|57|XX)/;
const friendly = (error, fallback = 'Something went wrong on our side. Please try again in a moment.') => {
  if (!error) return fallback;
  if (error.code && error.code !== 'P0001' && INTERNAL_CODES.test(error.code)) return fallback;
  return error.message || fallback;
};

const formatDate = (value, options = { dateStyle: 'medium', timeStyle: 'short' }) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-IN', options).format(date);
};

// ---------------------------------------------------------------------------
// Checkout extras: used inside the booking, download, webinar and question dialogs.
// ---------------------------------------------------------------------------

// const extras = useCheckoutExtras({ supabase, handle, block, paid, blocks, onOpenOffer });
//   {extras.fields}                      inside the form, above the pay button
//   extras.payLabel('and book')          "Pay ₹450 and book", or the ₹0 wording
//   extras.request({ ...base })          adds discountCode, includeBump, buyerState
//   extras.keep(result)                  remember the purchase for the follow-up
//   {extras.followUp}                    on the success screen: add-on download, thank-you offer
export function useCheckoutExtras({ supabase, handle, block, paid, blocks = [], onOpenOffer }) {
  const [options, setOptions] = useState(null);
  const [codeOpen, setCodeOpen] = useState(Boolean(block.offerCode));
  const [codeText, setCodeText] = useState(block.offerCode || '');
  const [applied, setApplied] = useState(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeMessage, setCodeMessage] = useState(null);
  const [includeBump, setIncludeBump] = useState(false);
  const [buyerState, setBuyerState] = useState('');
  const [result, setResult] = useState(null);
  const autoApplied = useRef(false);

  useEffect(() => {
    if (!paid || !supabase) return undefined;
    let active = true;
    getCheckoutOptions(supabase, { handle, blockId: block.id }).then((row) => {
      if (!active) return;
      setOptions(row);
      if (row?.creator_state_code) setBuyerState(row.creator_state_code);
    });
    return () => { active = false; };
  }, [block.id, handle, paid, supabase]);

  async function applyCode(text = codeText) {
    const code = normalizeCode(text);
    if (!code) return;
    setCodeBusy(true);
    setCodeMessage(null);
    try {
      const preview = await previewDiscountCode(supabase, { handle, blockId: block.id, code });
      if (preview.valid) {
        setApplied(preview);
        setCodeMessage({ ok: true, text: preview.message || 'Code applied.' });
      } else {
        setApplied(null);
        setCodeMessage({ ok: false, text: preview.message || 'This code isn’t valid for this offer.' });
      }
    } catch (previewError) {
      setApplied(null);
      setCodeMessage({ ok: false, text: previewError.message });
    } finally {
      setCodeBusy(false);
    }
  }

  // A code handed over by a thank-you offer is applied once the offer is open.
  useEffect(() => {
    if (!paid || !block.offerCode || autoApplied.current) return;
    autoApplied.current = true;
    applyCode(block.offerCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paid, block.offerCode]);

  const listPrice = pricePaise(block.price) ?? 0;
  const offerTotal = applied ? applied.total : listPrice;
  const bump = options?.bump_block_id ? { title: options.bump_title, price: Number(options.bump_price_paise), listPrice: Number(options.bump_list_price_paise) } : null;
  const total = offerTotal + (bump && includeBump ? bump.price : 0);
  const showCode = Boolean(options?.accepts_codes || block.offerCode || applied);

  const fields = paid && options ? <div className="checkout-extras">
    {bump && <label className="checkout-bump">
      <input type="checkbox" checked={includeBump} onChange={(event) => setIncludeBump(event.target.checked)} />
      <span>
        <b>Add {bump.title} for {formatPaise(bump.price)}</b>
        {bump.listPrice > bump.price && <s><span className="visually-hidden">Usual price </span>{formatPaise(bump.listPrice)}</s>}
        <small>Delivered with this purchase. Download it right after paying.</small>
      </span>
    </label>}
    {options.gst_registered && <label>State <span>(for your GST invoice)</span>
      <select name="buyer_state" value={buyerState} onChange={(event) => setBuyerState(event.target.value)}>
        {BUYER_STATES.map((state) => <option key={state.code} value={state.code}>{state.name}</option>)}
      </select>
    </label>}
    {showCode && (applied ? <div className="checkout-code-applied" role="status">
      <span><b>{applied.code}</b> {applied.discount > 0 ? `· ${formatPaise(applied.discount)} off` : ''}</span>
      <button className="text-button" type="button" onClick={() => { setApplied(null); setCodeMessage(null); setCodeText(''); }}>Remove</button>
    </div> : codeOpen ? <div className="checkout-code">
      <label>Discount code
        <span className="checkout-code-row">
          <input value={codeText} maxLength={32} autoCapitalize="characters" autoComplete="off" spellCheck={false}
            onChange={(event) => setCodeText(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyCode(); } }} />
          <button className="booking-secondary" type="button" disabled={codeBusy || !codeText.trim()} onClick={() => applyCode()}>{codeBusy ? 'Checking…' : 'Apply'}</button>
        </span>
      </label>
    </div> : <button className="text-button checkout-code-toggle" type="button" onClick={() => setCodeOpen(true)}>Have a discount code?</button>)}
    {codeMessage && !codeMessage.ok && <p className="booking-error" role="alert">{codeMessage.text}</p>}
    {(applied || (bump && includeBump)) && <p className="checkout-total">
      <span>Total</span>
      <b>{total === 0 ? 'Free' : formatPaise(total)}</b>
      {applied && applied.discount > 0 && <s><span className="visually-hidden">Before discount </span>{formatPaise(listPrice + (bump && includeBump ? bump.price : 0))}</s>}
    </p>}
  </div> : null;

  return {
    total,
    fields,
    payLabel: (suffix) => (total === 0 && applied ? 'Confirm, free with your code' : `Pay ${formatPaise(total)} ${suffix}`),
    request: (base) => ({
      ...base,
      ...(applied?.code ? { discountCode: applied.code } : {}),
      ...(bump && includeBump ? { includeBump: true } : {}),
      ...(options?.gst_registered && buyerState ? { buyerState } : {}),
    }),
    keep: (purchase) => {
      if (purchase) setResult(purchase);
      return purchase;
    },
    followUp: result ? <PurchaseFollowUp supabase={supabase} result={result} blocks={blocks} onOpenOffer={onOpenOffer} /> : null,
  };
}

// After paying: the add-on download, the invoice number and the creator's next offer.
export function PurchaseFollowUp({ supabase, result, blocks = [], onOpenOffer }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = result.thankYouBlockId ? blocks.find((item) => item?.id === result.thankYouBlockId && item.active !== false) : null;

  async function downloadAddon() {
    setBusy(true);
    setError('');
    try {
      window.location.assign(await purchasedFileUrl(supabase, { token: result.manageToken, orderId: result.bumpOrderId }));
    } catch (downloadError) {
      setError(downloadError.message);
    } finally {
      setBusy(false);
    }
  }

  if (!result.bumpOrderId && !result.invoiceNumber && !next) return null;
  return <div className="purchase-follow-up">
    {result.bumpOrderId && result.manageToken && <div className="purchase-addon">
      <span><b>Your add-on</b>{result.bumpTitle}</span>
      <button className="booking-secondary" type="button" disabled={busy} onClick={downloadAddon}>{busy ? 'Preparing…' : 'Download'}</button>
    </div>}
    {error && <p className="booking-error" role="alert">{error}</p>}
    {result.invoiceNumber && <p className="download-privacy-note">GST invoice {result.invoiceNumber} is on your manage page.</p>}
    {next && <ThankYouOffer block={next} code={result.thankYouCode} onOpen={onOpenOffer} />}
  </div>;
}

export function ThankYouOffer({ block, code, onOpen }) {
  const native = (block.access === 'paid' && NATIVE_PAID_TYPES.includes(block.type)) || ['booking', 'download', 'webinar', 'membership'].includes(block.type);
  const url = native ? null : normalizeWebUrl(block.url);
  const price = block.access === 'paid' || block.type === 'product' ? pricePaise(block.price) : null;
  if (!native && !url) return null;
  return <aside className="thank-you-offer" aria-label="You might also like">
    <span className="booking-eyebrow">You might also like</span>
    <b>{block.title}</b>
    {block.copy && <p>{block.copy}</p>}
    {code && <p className="thank-you-code">Use code <b>{code}</b> for a discount.</p>}
    {native
      ? <button className="booking-secondary" type="button" onClick={() => onOpen?.({ ...block, offerCode: code || '' })}>{price ? `See offer · ${formatPaise(price)}` : 'See offer'}</button>
      : <a className="booking-secondary" href={url} target="_blank" rel="noopener noreferrer">{price ? `See offer · ${formatPaise(price)}` : 'See offer'}</a>}
  </aside>;
}

// ---------------------------------------------------------------------------
// Paid questions ("Priority DM")
// ---------------------------------------------------------------------------

// kit: { DialogShell, ManageLinkNote, ConsentField, runCheckout } from public.jsx, so this dialog
// looks and behaves like the others without a circular import.
export function QuestionDialog({ supabase, handle, block, creatorName, themeColor, onClose, blocks = [], onOpenOffer, kit }) {
  const { DialogShell, ManageLinkNote, ConsentField, runCheckout } = kit;
  const paid = block.access === 'paid';
  const extras = useCheckoutExtras({ supabase, handle, block, paid, blocks, onOpenOffer });
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(null);
  const window_ = replyWindow(block.replyWindow);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = question.trim();
    if (!text) {
      setError('Write your question first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = extras.keep(await runCheckout(supabase, extras.request({
        handle,
        blockId: block.id,
        name: String(form.get('customer_name') || ''),
        email: String(form.get('customer_email') || ''),
        phone: String(form.get('customer_phone') || ''),
        question: text,
        marketingConsent: form.get('marketing_consent') === 'on',
        source: getAnalyticsSource(),
      }), themeColor, setError));
      if (result) setSent(result);
    } finally {
      setBusy(false);
    }
  }

  if (!paid) {
    return <DialogShell labelledBy="question-title" closeLabel="Close question" onClose={onClose}>
      <h2 id="question-title">{block.title}</h2>
      <p className="booking-empty">Questions aren’t open right now.</p>
    </DialogShell>;
  }

  if (sent) {
    const due = sent.replyDueAt ? formatDate(sent.replyDueAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
    return <DialogShell labelledBy="question-title" closeLabel="Close question" onClose={onClose}>
      <div className="booking-confirmation">
        <span className="booking-eyebrow">Question sent</span>
        <h2 id="question-title">{block.title}</h2>
        <p>{creatorName} replies within {window_.label}{due ? `, by ${due}` : ''}. The answer appears on your private manage page.</p>
        {sent.paymentId && <p className="download-privacy-note">Payment ID {sent.paymentId}. Keep it for your records.</p>}
        <ManageLinkNote token={sent.manageToken} />
        {extras.followUp}
      </div>
    </DialogShell>;
  }

  return <DialogShell labelledBy="question-title" closeLabel="Close question" onClose={onClose}>
    <span className="booking-eyebrow">Priority DM · reply within {window_.label}</span>
    <h2 id="question-title">{block.title}</h2>
    {block.copy && <p className="booking-description">{block.copy}</p>}
    {error && <p className="booking-error" role="alert">{error}</p>}
    <form className="booking-form" onSubmit={submit}>
      <label>Your question
        <textarea name="question" rows="5" maxLength={QUESTION_MAX} required placeholder={block.prompt || `What would you like to ask ${creatorName}?`} value={question} onChange={(event) => setQuestion(event.target.value)} />
        <small className="question-count">{question.length.toLocaleString('en-IN')} / {QUESTION_MAX.toLocaleString('en-IN')}</small>
      </label>
      <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
      <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
      <label>Phone <span>(optional, for UPI)</span><input name="customer_phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={16} pattern="[+0-9 ]{8,16}" /></label>
      {extras.fields}
      <ConsentField />
      <p className="download-privacy-note">{creatorName} sees your question, name and email. If they don’t reply in time, they can refund you.</p>
      <button className="booking-submit" type="submit" disabled={busy}>{busy ? 'Opening checkout…' : extras.payLabel('and send')}</button>
    </form>
  </DialogShell>;
}

// ---------------------------------------------------------------------------
// Manage page (/m/<token>): add-ons, the question and answer, the invoice
// ---------------------------------------------------------------------------

export function PurchaseExtras({ supabase, token, record }) {
  const [items, setItems] = useState([]);
  const [question, setQuestion] = useState(null);
  const [invoice, setInvoice] = useState(null);
  const [showInvoice, setShowInvoice] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const first = ({ data, error: readError }) => (readError ? null : Array.isArray(data) ? data : data ? [data] : []);
    Promise.all([
      supabase.rpc('get_customer_order_items', { p_token: token }),
      supabase.rpc('get_customer_question', { p_token: token }),
      supabase.rpc('get_customer_invoice', { p_token: token }),
    ]).then(([itemResult, questionResult, invoiceResult]) => {
      if (!active) return;
      // Missing functions (commerce not deployed) mean "nothing extra to show".
      setItems(first(itemResult) || []);
      setQuestion(first(questionResult)?.[0] ?? null);
      setInvoice(first(invoiceResult)?.[0] ?? null);
    });
    return () => { active = false; };
  }, [supabase, token]);

  async function download(orderId) {
    setBusy(orderId);
    setError('');
    try {
      window.location.assign(await purchasedFileUrl(supabase, { token, orderId }));
    } catch (downloadError) {
      setError(friendly({ message: downloadError.message }, 'The file could not be prepared. Please try again.'));
    } finally {
      setBusy('');
    }
  }

  const showItems = items.length > 1 || items.some((item) => item.discount_paise > 0);
  // The main download already has "Download again" on its own manage page.
  const downloadable = (item) => item.can_download && (item.is_addon || record?.record_type !== 'order');
  if (!showItems && !question && !invoice && !items.some(downloadable)) return null;

  return <>
    {(showItems || items.some(downloadable)) && <section className="manage-privacy purchase-items">
      <h2>What you bought</h2>
      <ul>
        {items.map((item) => <li key={item.order_id}>
          <span>
            <b>{item.title}</b>
            <small>
              {item.is_addon ? 'Add-on · ' : ''}
              {item.amount_paise === 0 ? 'Free with code' : formatPaise(item.amount_paise)}
              {item.discount_paise > 0 && item.discount_code ? ` · code ${item.discount_code}` : ''}
              {item.status === 'refunded' ? ' · refunded' : item.status === 'partially_refunded' ? ` · ${formatPaise(item.refunded_paise)} refunded` : item.status === 'refund_pending' ? ' · refund on its way' : ''}
            </small>
          </span>
          {downloadable(item) && <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => download(item.order_id)}>{busy === item.order_id ? 'Preparing…' : 'Download'}</button>}
        </li>)}
      </ul>
      {error && <div className="auth-error" role="alert">{error}</div>}
    </section>}

    {question && <section className="manage-privacy purchase-question">
      <h2>Your question</h2>
      <p className="purchase-question-text">{question.question}</p>
      {question.answer ? <>
        <h2>Answer from {record?.creator_name || 'the creator'}</h2>
        <p className="purchase-question-text">{question.answer}</p>
        {question.answered_at && <p className="manage-note">Answered {formatDate(question.answered_at)}.</p>}
      </> : question.status === 'refunded' ? <p className="manage-note">This question was refunded.</p>
        : Date.parse(question.due_at) < Date.now() ? <p className="manage-note">The promised reply time ({formatDate(question.due_at)}) has passed. {record?.creator_name || 'The creator'} can still answer, or refund you.</p>
          : <p className="manage-note">Waiting for a reply. Promised by {formatDate(question.due_at)}.</p>}
    </section>}

    {invoice && <section className="manage-privacy purchase-invoice">
      <h2>GST invoice</h2>
      <p className="manage-note">Invoice {invoice.invoice_number}, issued {formatDate(invoice.issued_at, { dateStyle: 'medium' })} by {invoice.supplier_legal_name}.</p>
      <div className="manage-actions"><button className="ghost" type="button" onClick={() => setShowInvoice(true)}>View and print invoice</button></div>
    </section>}
    {showInvoice && invoice && <InvoiceSheet invoice={invoice} onClose={() => setShowInvoice(false)} />}
  </>;
}

// Printable invoice. React escapes every value; nothing is injected as HTML.
export function InvoiceSheet({ invoice, onClose }) {
  useEffect(() => {
    document.documentElement.classList.add('invoice-printing');
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      document.documentElement.classList.remove('invoice-printing');
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const rupees = (paise) => formatPaise(Number(paise || 0));
  const intra = Number(invoice.igst_paise) === 0;
  const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
  const rate = Number(invoice.tax_rate_bps || 1800) / 100;
  return <div className="invoice-overlay" role="dialog" aria-modal="true" aria-labelledby="invoice-title">
    <article className="invoice-sheet">
      <div className="invoice-actions">
        <button className="publish" type="button" onClick={() => window.print()}>Print or save as PDF</button>
        <button className="ghost" type="button" onClick={onClose}>Close</button>
      </div>
      <header>
        <h1 id="invoice-title">Tax invoice</h1>
        <dl>
          <dt>Invoice number</dt><dd>{invoice.invoice_number}</dd>
          <dt>Invoice date</dt><dd>{formatDate(invoice.issued_at, { dateStyle: 'medium' })}</dd>
        </dl>
      </header>
      <section className="invoice-parties">
        <div>
          <h2>Supplier</h2>
          <p><b>{invoice.supplier_legal_name}</b></p>
          <p className="invoice-address">{invoice.supplier_address}</p>
          <p>GSTIN {invoice.supplier_gstin}</p>
          <p>State {stateName(invoice.supplier_state_code)} ({invoice.supplier_state_code})</p>
        </div>
        <div>
          <h2>Billed to</h2>
          <p><b>{invoice.buyer_name}</b></p>
          <p>Place of supply {stateName(invoice.place_of_supply)} ({invoice.place_of_supply})</p>
        </div>
      </section>
      <table>
        <thead><tr><th>Description</th><th>SAC</th><th>Taxable value</th>{intra ? <><th>CGST {rate / 2}%</th><th>SGST {rate / 2}%</th></> : <th>IGST {rate}%</th>}<th>Total</th></tr></thead>
        <tbody>{lines.map((line) => <tr key={line.order_id}>
          <td>{line.title}</td>
          <td>{invoice.sac_code || ''}</td>
          <td>{rupees(line.taxable_paise)}</td>
          {intra ? <><td>{rupees(line.cgst_paise)}</td><td>{rupees(line.sgst_paise)}</td></> : <td>{rupees(line.igst_paise)}</td>}
          <td>{rupees(line.amount_paise)}</td>
        </tr>)}</tbody>
        <tfoot><tr>
          <th scope="row">Total</th><td />
          <td>{rupees(invoice.taxable_paise)}</td>
          {intra ? <><td>{rupees(invoice.cgst_paise)}</td><td>{rupees(invoice.sgst_paise)}</td></> : <td>{rupees(invoice.igst_paise)}</td>}
          <td><b>{rupees(invoice.total_paise)}</b></td>
        </tr></tfoot>
      </table>
      <p className="invoice-note">Prices include GST. Paid online{invoice.refunded_paise > 0 ? `; ${rupees(invoice.refunded_paise)} was refunded after this invoice was issued` : ''}.</p>
      <p className="invoice-note">Issued by the supplier above through Fanatic, using the tax details the supplier provided.</p>
    </article>
  </div>;
}
