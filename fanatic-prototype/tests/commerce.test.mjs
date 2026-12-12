import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUYER_STATES, applyDiscount, bumpOffer, codeStatus, discountDraftToRow, financialYear, formatInvoiceNumber,
  formatInvoicesCsv, gstinCheckChar, gstinProblem, isValidGstin, normalizeGstin, pricePaise, questionState,
  rowToDiscountDraft, splitGst, thankYouOffer, timeLeft, validateCommerceFields,
} from '../src/commerce.js';

const A = 'cccccccc-0000-0000-0000-000000000001';
const percent = (value, extra = {}) => ({ kind: 'percent', percent_off: value, ...extra });
const fixed = (paise, extra = {}) => ({ kind: 'fixed', amount_off_paise: paise, ...extra });

test('discounts match the server: rounding, caps and the ₹1 minimum', () => {
  assert.deepEqual(applyDiscount(percent(10), 10000), { discount: 1000, total: 9000 });
  assert.deepEqual(applyDiscount(percent(33), 999), { discount: 330, total: 669 });
  assert.deepEqual(applyDiscount(fixed(5000), 10000), { discount: 5000, total: 5000 });
  assert.deepEqual(applyDiscount(fixed(100000), 10000), { discount: 10000, total: 0 }, 'fixed never goes below ₹0');
  assert.deepEqual(applyDiscount(percent(100), 49950), { discount: 49950, total: 0 });
  assert.deepEqual(applyDiscount(fixed(9950), 10000), { discount: 9900, total: 100 }, '₹0.50 left is raised to ₹1');
  assert.deepEqual(applyDiscount(percent(99), 10000), { discount: 9900, total: 100 });
  assert.deepEqual(applyDiscount(null, 10000), { discount: 0, total: 10000 });
});

test('discount form validation and round trip', () => {
  assert.match(discountDraftToRow({ code: 'a', kind: 'percent', value: '10' }).error, /3 to 32/);
  assert.match(discountDraftToRow({ code: 'save', kind: 'percent', value: '0' }).error, /1 to 100/);
  assert.match(discountDraftToRow({ code: 'save', kind: 'percent', value: '12.5' }).error, /whole percentage/);
  assert.match(discountDraftToRow({ code: 'save', kind: 'fixed', value: '0.5' }).error, /at least ₹1/);
  assert.match(discountDraftToRow({ code: 'free', kind: 'percent', value: '100' }).error, /set how many times/);
  assert.match(discountDraftToRow({ code: 'save', kind: 'percent', value: '10', appliesTo: 'blocks', blockIds: [] }).error, /at least one offer/);
  assert.match(discountDraftToRow({ code: 'save', kind: 'percent', value: '10', startsAt: '2026-12-10T10:00', endsAt: '2026-12-09T10:00' }).error, /after the start/);
  const { row } = discountDraftToRow({ code: ' diwali-24 ', kind: 'fixed', value: '49.50', appliesTo: 'blocks', blockIds: ['a', 'a', 'b'], maxRedemptions: '20', oncePerEmail: true });
  assert.deepEqual(row, { code: 'DIWALI-24', kind: 'fixed', percent_off: null, amount_off_paise: 4950, applies_to: 'blocks', block_ids: ['a', 'b'], max_redemptions: 20, once_per_email: true, starts_at: null, ends_at: null, active: true });
  const draft = rowToDiscountDraft(row);
  assert.equal(draft.value, '49.5');
  assert.equal(discountDraftToRow(draft).row.amount_off_paise, 4950);
  assert.equal(discountDraftToRow({ code: 'free', kind: 'percent', value: '100', maxRedemptions: '5' }).row.max_redemptions, 5);
});

test('code status', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  assert.equal(codeStatus({ active: true }, now), 'active');
  assert.equal(codeStatus({ active: false }, now), 'off');
  assert.equal(codeStatus({ active: true, ends_at: '2026-12-12T09:00:00Z' }, now), 'expired');
  assert.equal(codeStatus({ active: true, starts_at: '2026-12-13T09:00:00Z' }, now), 'scheduled');
  assert.equal(codeStatus({ active: true, max_redemptions: 2, redemption_count: 2 }, now), 'used_up');
});

test('GSTIN format and mod-36 check character', () => {
  for (const gstin of ['27AAPFU0939F1ZV', '29AAGCB7383J1Z4', '33AAACH7409R1Z8', '24AAACC1206D1ZM']) {
    assert.equal(isValidGstin(gstin), true, gstin);
    assert.equal(gstinCheckChar(gstin), gstin[14]);
  }
  assert.equal(isValidGstin('27AAPFU0939F1ZX'), false, 'wrong check character');
  assert.equal(isValidGstin('99AAPFU0939F1ZV'), false, 'unknown state');
  assert.equal(isValidGstin('27aapfu0939f1zv'), false, 'must be upper case');
  assert.equal(isValidGstin('27AAPFU0939F1AV'), false, '14th character must be Z');
  assert.equal(normalizeGstin(' 27aapfu 0939f1zv '), '27AAPFU0939F1ZV');
  assert.equal(gstinProblem(''), '');
  assert.match(gstinProblem('27AAPFU'), /15 characters/);
  assert.match(gstinProblem('27AAPFU0939F1ZX'), /last character/);
  assert.equal(gstinProblem('27aapfu0939f1zv'), '');
});

test('GST split on GST-inclusive prices', () => {
  assert.deepEqual(splitGst(9000, true), { taxable: 7627, cgst: 686, sgst: 687, igst: 0 });
  assert.deepEqual(splitGst(9000, false), { taxable: 7627, cgst: 0, sgst: 0, igst: 1373 });
  assert.deepEqual(splitGst(11800, true), { taxable: 10000, cgst: 900, sgst: 900, igst: 0 });
  for (const amount of [100, 101, 999, 49950, 50000000]) {
    for (const intra of [true, false]) {
      const split = splitGst(amount, intra);
      assert.equal(split.taxable + split.cgst + split.sgst + split.igst, amount, `${amount} adds up`);
    }
  }
});

test('financial year and invoice numbers', () => {
  assert.deepEqual(financialYear('2026-12-12T10:00:00Z'), { start: 2026, label: '2026-27', short: '26-27' });
  assert.equal(financialYear('2027-03-31T18:29:59Z').start, 2026, '31 March 23:59 IST');
  assert.equal(financialYear('2027-03-31T18:30:00Z').start, 2027, '1 April 00:00 IST');
  assert.equal(formatInvoiceNumber('FAN', 2026, 123), 'FAN/26-27/000123');
  assert.equal(formatInvoiceNumber('ABC', 2099, 1), 'ABC/99-00/000001');
  assert.ok(formatInvoiceNumber('ABC', 2026, 999999).length <= 16);
  assert.ok(BUYER_STATES.every((state) => !state.legacy));
});

test('invoice CSV: one row per line, formulas neutralised', () => {
  const csv = formatInvoicesCsv([{
    invoice_number: 'FAN/26-27/000002', issued_at: '2026-12-12T10:00:00Z', buyer_name: '=HYPERLINK("x")', place_of_supply: '29',
    supplier_gstin: '27AAPFU0939F1ZV', tax_rate_bps: 1800, total_paise: 15000,
    lines: [
      { order_id: 'o1', title: 'Notes', amount_paise: 10000, taxable_paise: 8475, cgst_paise: 0, sgst_paise: 0, igst_paise: 1525 },
      { order_id: 'o2', title: 'Templates', amount_paise: 5000, taxable_paise: 4237, cgst_paise: 0, sgst_paise: 0, igst_paise: 763 },
    ],
  }]);
  const rows = csv.split('\r\n');
  assert.equal(rows.length, 3);
  assert.match(rows[1], /"'=HYPERLINK\(""x""\)"/);
  assert.match(rows[1], /"29 Karnataka"/);
  assert.match(rows[2], /"Templates","42.37","0.00","0.00","7.63","50.00","18%"/);
});

const page = [
  { id: 'main', type: 'download', title: 'Notes', access: 'paid', price: '100', active: true, filePath: `${A}/n.pdf`, bumpBlockId: 'addon' },
  { id: 'addon', type: 'download', title: 'Templates', access: 'paid', price: '50', active: false, filePath: `${A}/t.zip` },
  { id: 'nofile', type: 'download', title: 'No file', access: 'paid', price: '50', active: true, filePath: '' },
  { id: 'freebie', type: 'download', title: 'Freebie', access: 'free', active: true, filePath: `${A}/f.pdf` },
  { id: 'call', type: 'booking', title: 'Call', access: 'paid', price: '500', active: true },
  { id: 'ask', type: 'question', title: 'Ask me', access: 'paid', price: '300', active: true, replyWindow: '24h' },
];

test('bump and thank-you offers', () => {
  assert.deepEqual(bumpOffer(page[0], page), { block: page[1], price: 5000, listPrice: 5000 });
  assert.equal(bumpOffer({ ...page[0], bumpPrice: '30' }, page).price, 3000);
  assert.equal(bumpOffer({ ...page[0], bumpBlockId: 'freebie' }, page), null, 'free downloads cannot be add-ons');
  assert.equal(bumpOffer({ ...page[0], bumpBlockId: 'main' }, page), null, 'no self bump');
  assert.equal(bumpOffer({ ...page[0], access: 'free' }, page), null, 'only paid offers get add-ons');
  assert.equal(thankYouOffer({ ...page[0], thankYouBlockId: 'call' }, page).id, 'call');
  assert.equal(thankYouOffer({ ...page[0], thankYouBlockId: 'addon' }, page), null, 'hidden offers are not shown');
  assert.equal(thankYouOffer({ ...page[0], thankYouBlockId: 'main' }, page), null);
});

test('publish validation of commerce fields', () => {
  assert.equal(validateCommerceFields(page[0], page), '');
  assert.equal(validateCommerceFields(page[5], page), '');
  assert.match(validateCommerceFields({ ...page[0], bumpBlockId: 'freebie' }, page), /another paid download/);
  assert.match(validateCommerceFields({ ...page[0], bumpBlockId: 'nofile' }, page), /Upload the file/);
  assert.match(validateCommerceFields({ ...page[0], bumpPrice: '0.5' }, page), /at least ₹1/);
  assert.match(validateCommerceFields({ ...page[0], thankYouBlockId: 'gone' }, page), /after buying/);
  assert.match(validateCommerceFields({ ...page[5], access: 'free' }, page), /paid question/);
  assert.match(validateCommerceFields({ ...page[5], replyWindow: '2h' }, page), /how fast/);
  assert.match(validateCommerceFields({ ...page[5], prompt: 'x'.repeat(301) }, page), /300 characters/);
  assert.equal(validateCommerceFields({ ...page[3], bumpBlockId: 'nope' }, page), '', 'free blocks ignore add-on fields');
});

test('question inbox states', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  assert.equal(questionState({ status: 'open', due_at: '2026-12-12T11:00:00Z' }, now), 'open');
  assert.equal(questionState({ status: 'open', due_at: '2026-12-12T09:00:00Z' }, now), 'overdue');
  assert.equal(questionState({ status: 'answered', due_at: '2026-12-12T09:00:00Z' }, now), 'answered');
  assert.equal(questionState({ status: 'refunded' }, now), 'refunded');
  assert.equal(timeLeft('2026-12-12T12:00:00Z', now), '2 h left');
  assert.equal(timeLeft('2026-12-12T09:30:00Z', now), '30 min overdue');
  assert.equal(timeLeft('2026-12-15T10:00:00Z', now), '3 days left');
});

test('price parsing', () => {
  assert.equal(pricePaise('499.5'), 49950);
  assert.equal(pricePaise('1'), 100);
  assert.equal(pricePaise('1.234'), null);
  assert.equal(pricePaise(''), null);
});
