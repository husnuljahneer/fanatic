import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HANDLED_EVENTS,
  LIVE_STATUSES,
  MANAGE_TOKEN,
  PAYMENT_ID,
  SUBSCRIPTION_ID,
  cancelMode,
  canTransition,
  epochToIso,
  eventParams,
  findExistingTransfer,
  hasAccess,
  isTransient,
  knownStatus,
  planForInterval,
  planRequest,
  priceToPaise,
  siteOrigin,
  splitShare,
  statusFromEvent,
  subscriptionRequest,
  transferRequest,
} from '../supabase/functions/_shared/subscriptions.ts';
import { BLOCK_CATALOG, SELLABLE_TYPES, membershipPerks, offerPricing, sanitizePublishedBlocks, validateCreatorPage, validateMembershipBlock } from '../src/storefront.js';
import { resolveRoute } from '../src/routes.js';

test('lifecycle transitions mirror the database rules', () => {
  assert.equal(canTransition('created', 'authenticated'), true);
  assert.equal(canTransition('created', 'active'), true);
  assert.equal(canTransition('authenticated', 'active'), true);
  assert.equal(canTransition('active', 'pending'), true);
  assert.equal(canTransition('pending', 'active'), true);
  assert.equal(canTransition('halted', 'active'), true);
  assert.equal(canTransition('active', 'cancelled'), true);
  // Never backwards into the signup states, never out of a terminal state, never to the same state.
  assert.equal(canTransition('active', 'authenticated'), false);
  assert.equal(canTransition('halted', 'pending'), false);
  assert.equal(canTransition('cancelled', 'active'), false);
  assert.equal(canTransition('completed', 'active'), false);
  assert.equal(canTransition('active', 'active'), false);
  assert.equal(canTransition('active', 'created'), false);
  assert.equal(canTransition('active', 'paused'), false);
});

test('only active and pending (renewal retry) members have access', () => {
  assert.deepEqual(['created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed'].filter(hasAccess), ['active', 'pending']);
  assert.deepEqual([...LIVE_STATUSES], ['authenticated', 'active', 'pending', 'halted']);
});

test('webhook events map to statuses, with the entity status winning', () => {
  assert.equal(HANDLED_EVENTS.length, 7);
  assert.equal(statusFromEvent('subscription.activated', undefined), 'active');
  assert.equal(statusFromEvent('subscription.charged', 'active'), 'active');
  assert.equal(statusFromEvent('subscription.charged', 'cancelled'), 'cancelled');
  assert.equal(statusFromEvent('subscription.halted', ''), 'halted');
  assert.equal(statusFromEvent('subscription.paused', 'paused'), null);
  assert.equal(statusFromEvent('payment.captured', 'captured'), null);
  assert.equal(statusFromEvent('subscription.activated', 'paused'), null, 'untracked entity statuses are not applied');
  assert.equal(knownStatus('created'), null);
  assert.equal(knownStatus('completed'), 'completed');
  assert.equal(knownStatus(42), null);
});

test('eventParams converts epochs and validates ids', () => {
  const params = eventParams({ id: 'sub_ABC123456', current_start: 1765500000, current_end: '1768178400', charge_at: null, paid_count: 2, customer_id: 'cust_XYZ123456' }, 'active', '2026-12-12T00:00:00.000Z', 'https://fanatic.in');
  assert.equal(params.p_subscription_id, 'sub_ABC123456');
  assert.equal(params.p_current_start, new Date(1765500000 * 1000).toISOString());
  assert.equal(params.p_current_end, new Date(1768178400 * 1000).toISOString());
  assert.equal(params.p_charge_at, null);
  assert.equal(params.p_paid_count, 2);
  assert.equal(params.p_customer_id, 'cust_XYZ123456');
  assert.equal(params.p_event_at, '2026-12-12T00:00:00.000Z');
  const odd = eventParams({ id: 'sub_ABC123456', paid_count: -1, customer_id: 'evil' }, null, null, null);
  assert.equal(odd.p_paid_count, null);
  assert.equal(odd.p_customer_id, null);
  assert.equal(odd.p_status, null);
  assert.equal(epochToIso(0), null);
  assert.equal(epochToIso('abc'), null);
});

test('plans run for ten years: 120 monthly or 10 yearly cycles', () => {
  assert.deepEqual(planForInterval('monthly'), { period: 'monthly', interval: 1, totalCount: 120 });
  assert.deepEqual(planForInterval('yearly'), { period: 'yearly', interval: 1, totalCount: 10 });
  assert.equal(planForInterval('weekly'), null);
});

test('Razorpay request bodies', () => {
  const plan = planRequest({ interval: 'monthly', amountPaise: 19900, title: 'Inner\ncircle', creatorHandle: 'asha', blockId: 'b1' });
  assert.equal(plan.period, 'monthly');
  assert.equal(plan.item.amount, 19900);
  assert.equal(plan.item.currency, 'INR');
  assert.equal(plan.item.name, 'Inner circle');
  const subscription = subscriptionRequest({ planId: 'plan_X', interval: 'monthly', membershipId: 'm1', creatorHandle: 'asha', blockId: 'b1' });
  assert.equal(subscription.total_count, 120);
  assert.equal(subscription.customer_notify, 1);
  assert.equal(subscription.quantity, 1);
  assert.deepEqual(subscription.notes, { fanatic_membership: 'm1', fanatic_creator: 'asha', fanatic_block: 'b1' });
  assert.equal(subscriptionRequest({ planId: 'plan_X', interval: 'yearly', membershipId: 'm1', creatorHandle: 'a', blockId: 'b' }).total_count, 10);
  assert.throws(() => planRequest({ interval: 'daily', amountPaise: 100, title: 't', creatorHandle: 'a', blockId: 'b' }), RangeError);
  const transfer = transferRequest({ account: 'acc_1', amountPaise: 18905, membershipId: 'm1', paymentId: 'pay_1' });
  assert.deepEqual(transfer.transfers[0], { account: 'acc_1', amount: 18905, currency: 'INR', notes: { fanatic_membership: 'm1', fanatic_payment: 'pay_1' }, on_hold: false });
});

test('prices are whole paise between ₹1 and ₹5,00,000', () => {
  assert.equal(priceToPaise('199'), 19900);
  assert.equal(priceToPaise('199.5'), 19950);
  assert.equal(priceToPaise('0.99'), null);
  assert.equal(priceToPaise('500000'), 50000000);
  assert.equal(priceToPaise('500001'), null);
  assert.equal(priceToPaise('1e3'), null);
  assert.equal(priceToPaise(''), null);
});

test('fee split floors the platform fee', () => {
  assert.deepEqual(splitShare(19900, 500), { fee: 995, creator: 18905 });
  assert.deepEqual(splitShare(101, 500), { fee: 5, creator: 96 });
  assert.deepEqual(splitShare(100, 0), { fee: 0, creator: 100 });
  assert.throws(() => splitShare(0, 500), RangeError);
  assert.throws(() => splitShare(100, 6000), RangeError);
});

test('cancel mode: paid-up members keep the period, others stop now', () => {
  assert.equal(cancelMode('active'), 'cycle_end');
  for (const status of ['created', 'authenticated', 'pending', 'halted']) assert.equal(cancelMode(status), 'immediate');
  for (const status of ['cancelled', 'completed', 'unknown']) assert.equal(cancelMode(status), 'none');
});

test('transient errors are retried, 4xx are not', () => {
  assert.equal(isTransient(new Error('network')), true);
  assert.equal(isTransient({ status: 502 }), true);
  assert.equal(isTransient({ status: 429 }), true);
  assert.equal(isTransient({ status: 400 }), false);
  assert.equal(isTransient({ status: 404 }), false);
});

test('an existing transfer is found instead of paying twice', () => {
  const items = [
    { id: 'trf_old', recipient: 'acc_1', amount: 18905, status: 'reversed' },
    { id: 'trf_other', recipient: 'acc_2', amount: 18905, status: 'processed' },
    { id: 'trf_good', recipient: 'acc_1', amount: 18905, status: 'pending' },
  ];
  assert.equal(findExistingTransfer(items, 'acc_1', 18905), 'trf_good');
  assert.equal(findExistingTransfer(items, 'acc_1', 100), null);
  assert.equal(findExistingTransfer(null, 'acc_1', 18905), null);
  assert.equal(findExistingTransfer([{ id: 'bad id', recipient: 'acc_1', amount: 18905 }], 'acc_1', 18905), null);
});

test('site origin is an https origin only', () => {
  assert.equal(siteOrigin('https://fanatic.in/'), 'https://fanatic.in');
  assert.equal(siteOrigin('http://fanatic.in'), null);
  assert.equal(siteOrigin('https://fanatic.in/path'), null);
  assert.equal(siteOrigin('javascript:alert(1)'), null);
  assert.equal(siteOrigin(undefined), null);
});

test('id patterns', () => {
  assert.equal(SUBSCRIPTION_ID.test('sub_Abc123XYZ'), true);
  assert.equal(SUBSCRIPTION_ID.test('sub_../x'), false);
  assert.equal(PAYMENT_ID.test('pay_Abc123XYZ'), true);
  assert.equal(MANAGE_TOKEN.test('a'.repeat(64)), true);
  assert.equal(MANAGE_TOKEN.test('A'.repeat(64)), false);
});

test('membership is a sellable block in the catalog', () => {
  assert.ok(BLOCK_CATALOG.some((item) => item.type === 'membership'));
  assert.ok(SELLABLE_TYPES.includes('membership'));
  assert.deepEqual(
    { price: offerPricing({ type: 'membership', price: '199' }).price.replace(/\s/g, ''), per: offerPricing({ type: 'membership', price: '199' }).per },
    { price: '₹199', per: 'month' },
  );
  assert.equal(offerPricing({ type: 'membership', price: '' }).per, undefined);
  assert.equal(offerPricing({ type: 'download', access: 'paid', price: '199' }).per, undefined);
});

test('perks: bullets stripped, at most eight', () => {
  assert.deepEqual(membershipPerks('- Weekly Q&A\n\n• Private group\n✓ Templates'), ['Weekly Q&A', 'Private group', 'Templates']);
  assert.equal(membershipPerks(Array.from({ length: 12 }, (_, index) => `Perk ${index}`).join('\n')).length, 8);
  assert.deepEqual(membershipPerks(undefined), []);
});

test('membership block validation', () => {
  const block = { id: 'm1', type: 'membership', title: 'Inner circle', price: '199', active: true };
  assert.equal(validateMembershipBlock(block, { payoutsActive: true }), '');
  assert.match(validateMembershipBlock(block, { payoutsActive: false }), /payouts/i);
  assert.match(validateMembershipBlock({ ...block, price: '' }, { payoutsActive: true }), /monthly price/);
  assert.match(validateMembershipBlock({ ...block, price: '0.5' }, { payoutsActive: true }), /monthly price/);
  assert.equal(validateMembershipBlock({ ...block, yearlyPrice: '1999' }, { payoutsActive: true }), '');
  assert.match(validateMembershipBlock({ ...block, yearlyPrice: 'abc' }, { payoutsActive: true }), /yearly price/);
  assert.match(validateMembershipBlock({ ...block, points: Array.from({ length: 9 }, (_, index) => `Perk ${index}`).join('\n') }, { payoutsActive: true }), /up to 8 perks/);
  assert.match(validateMembershipBlock({ ...block, points: 'x'.repeat(81) }, { payoutsActive: true }), /80 characters/);
  assert.equal(validateMembershipBlock({ ...block, communityUrl: 'https://t.me/+abc' }, { payoutsActive: true }), '');
  assert.match(validateMembershipBlock({ ...block, communityUrl: 'http://t.me/+abc' }, { payoutsActive: true }), /https/);
  assert.match(validateMembershipBlock({ ...block, communityUrl: 'javascript:alert(1)' }, { payoutsActive: true }), /https/);
  assert.equal(validateMembershipBlock({ ...block, memberCap: 50 }, { payoutsActive: true }), '');
  assert.equal(validateMembershipBlock({ ...block, memberCap: '' }, { payoutsActive: true }), '');
  assert.match(validateMembershipBlock({ ...block, memberCap: 200000 }, { payoutsActive: true }), /member limit/);
  assert.match(validateMembershipBlock({ ...block, compareAtPrice: '99' }, { payoutsActive: true }), /original price/);
});

test('validateCreatorPage runs membership validation', () => {
  const hero = { id: 'hero', type: 'hero', title: 'Asha', copy: 'Hi', active: true };
  const membership = { id: 'm1', type: 'membership', title: 'Inner circle', copy: 'Join', price: '199', access: 'paid', active: true };
  assert.match(validateCreatorPage([hero, { ...membership, price: '' }], [], { payoutsActive: true }) || '', /monthly price/);
  assert.match(validateCreatorPage([hero, membership], [], { payoutsActive: false }) || '', /payouts/i);
  assert.equal(validateCreatorPage([hero, membership], [], { payoutsActive: true }), '');
});

test('the community link never ships in public blocks', () => {
  const [publicBlock] = sanitizePublishedBlocks([{ id: 'm1', type: 'membership', title: 'Inner circle', communityUrl: 'https://t.me/+secret' }]);
  assert.equal('communityUrl' in publicBlock, false);
});

test('/ms/<token> routes to the member page', () => {
  const token = 'ab'.repeat(32);
  assert.deepEqual(resolveRoute(`/ms/${token}`), { name: 'membership', token });
  assert.deepEqual(resolveRoute(`/ms/${token}/`), { name: 'membership', token });
  assert.equal(resolveRoute('/ms/xyz').name, 'not-found');
  assert.deepEqual(resolveRoute(`/m/${token}`), { name: 'manage', token });
});
