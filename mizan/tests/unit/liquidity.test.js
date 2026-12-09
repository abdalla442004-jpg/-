import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { makeZakatRecord } from '../../src/core/schema.js';
import { addDays } from '../../src/core/dates.js';
import { resolveAccountBucket } from '../../src/domain/ledger.js';
import { hawlInfo, computeZakat } from '../../src/domain/zakat.js';
import { buildDemoState } from '../../src/data/demo.js';
import { computeLiquidity, payCycle, OBLIGATION_WINDOW_DAYS } from '../../src/domain/liquidity.js';

const TODAY = '2026-12-09';
const EARLY = '2025-01-01';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** Fixture with a known monthly spending estimate (10,000 EGP) and no payday by default. */
function setup(settings = {}, today = TODAY) {
  return fixture({ today, settings: { estimatedMonthlyExpenses: egp(10000), ...settings } });
}

const sum = (list, key = 'amount') => list.reduce((s, x) => s + x[key], 0);
const kinds = (l) => l.obligations.items.map((it) => it.kind);

// ---------------------------------------------------------------------------
// Empty state / needs estimate
// ---------------------------------------------------------------------------

test('empty state: everything is zero and the average is unknown', () => {
  const f = fixture();
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.needsEstimate, true);
  assert.deepEqual(l.avgExpenses, { amount: 0, monthsUsed: 0, source: 'none', months: [] });
  assert.deepEqual(l.operating, {
    accounts: [], available: 0, target: 0, minTarget: 0, daysToPayday: null, cycleFraction: 1, nextPayday: null,
  });
  assert.deepEqual(l.obligations, { items: [], total: 0 });
  assert.deepEqual(l.emergency, {
    accounts: [], holdings: [], current: 0, target: 0, gap: 0, targetMonths: 6, coverageMonths: 0, status: 'none',
  });
  assert.deepEqual(l.idle, {
    amount: 0, byAccount: [], referenceReturnPct: 17, lostMonthlyProfit: 0, lostYearlyProfit: 0, inflationMonthlyLoss: 0,
  });
  assert.equal(l.deficit, 0);
  assert.deepEqual(l.totals, { liquid: 0, earningLiquid: 0, nonEarningLiquid: 0, idleRatioPct: 0 });
});

test('a bare state object without collections does not crash', () => {
  const l = computeLiquidity({}, TODAY);
  assert.equal(l.needsEstimate, true);
  assert.equal(l.idle.amount, 0);
  assert.equal(l.emergency.targetMonths, 6);
});

test('needs estimate: money is never called idle before spending is known', () => {
  const f = fixture();
  f.account({ type: 'bank', openingBalance: egp(100000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.needsEstimate, true);
  assert.equal(l.operating.available, egp(100000));
  assert.equal(l.operating.target, 0);
  assert.equal(l.idle.amount, 0);
  assert.deepEqual(l.idle.byAccount, []);
  assert.equal(l.idle.lostMonthlyProfit, 0);
  assert.equal(l.deficit, 0);
  assert.equal(l.totals.idleRatioPct, 0);
});

test('spending recorded this month only ("partial" average) is enough to stop needing an estimate', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(50000), openingDate: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(3000), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-03' });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.avgExpenses.source, 'partial');
  assert.equal(l.needsEstimate, false);
  assert.ok(l.operating.target > 0);
  assert.equal(l.idle.amount, l.operating.available - l.operating.target);
});

// ---------------------------------------------------------------------------
// Operating target, payday cycle
// ---------------------------------------------------------------------------

test('no payday: target is a full month plus the buffer; idle and its cost are computed', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', name: 'البنك', openingBalance: egp(50000) });
  const cash = f.account({ type: 'cash', name: 'كاش', openingBalance: egp(3000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.needsEstimate, false);
  assert.equal(l.avgExpenses.source, 'estimate');
  assert.deepEqual(l.operating.accounts.map((r) => [r.account.id, r.balance]), [[bank.id, egp(50000)], [cash.id, egp(3000)]]);
  assert.equal(l.operating.available, egp(53000));
  assert.equal(l.operating.minTarget, egp(2500)); // 25% of 10,000
  assert.equal(l.operating.cycleFraction, 1);
  assert.equal(l.operating.daysToPayday, null);
  assert.equal(l.operating.nextPayday, null);
  assert.equal(l.operating.target, egp(11500)); // 10,000 x 1 x 1.15
  assert.equal(l.idle.amount, egp(41500));
  assert.deepEqual(l.idle.byAccount, [{ accountId: bank.id, amount: egp(41500) }]);
  assert.equal(l.idle.referenceReturnPct, 17);
  assert.equal(l.idle.lostMonthlyProfit, 58792); // 4,150,000 x 17% / 12 = 58,791.67
  assert.equal(l.idle.lostYearlyProfit, 705500); // 4,150,000 x 17%
  assert.equal(l.idle.inflationMonthlyLoss, 44958); // 4,150,000 x 13% / 12 = 44,958.33
  assert.equal(l.deficit, 0);
  assert.deepEqual(l.totals, {
    liquid: egp(53000), earningLiquid: 0, nonEarningLiquid: egp(53000), idleRatioPct: (egp(41500) * 100) / egp(53000),
  });
});

test('reference return and inflation follow the settings', () => {
  const f = setup({ inflationPct: 24, expectedReturns: { money_market: 12 } });
  f.account({ type: 'bank', openingBalance: egp(11500 + 12000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.idle.amount, egp(12000));
  assert.equal(l.idle.referenceReturnPct, 12);
  assert.equal(l.idle.lostMonthlyProfit, egp(120)); // 12,000 x 12% / 12
  assert.equal(l.idle.lostYearlyProfit, egp(1440));
  assert.equal(l.idle.inflationMonthlyLoss, egp(240)); // 12,000 x 24% / 12
});

test('payCycle: next payday strictly after asOf, previous on or before, clamped to short months', () => {
  assert.deepEqual(payCycle('2026-12-09', 1), {
    previous: '2026-12-01', next: '2027-01-01', daysInCycle: 31, daysToPayday: 23, cycleFraction: 23 / 31,
  });
  // payday 31 in February -> 28 (or 29 in a leap year)
  assert.deepEqual(payCycle('2027-02-10', 31), {
    previous: '2027-01-31', next: '2027-02-28', daysInCycle: 28, daysToPayday: 18, cycleFraction: 18 / 28,
  });
  assert.deepEqual(payCycle('2028-02-10', 31), {
    previous: '2028-01-31', next: '2028-02-29', daysInCycle: 29, daysToPayday: 19, cycleFraction: 19 / 29,
  });
  // on payday itself (clamped Feb 28): a whole new cycle lies ahead
  assert.deepEqual(payCycle('2027-02-28', 31), {
    previous: '2027-02-28', next: '2027-03-31', daysInCycle: 31, daysToPayday: 31, cycleFraction: 1,
  });
  assert.equal(payCycle('2026-12-31', 31).next, '2027-01-31');
  assert.equal(payCycle('2026-12-31', 31).cycleFraction, 1);
  // previous payday clamped into February
  assert.deepEqual(payCycle('2027-03-01', 30), {
    previous: '2027-02-28', next: '2027-03-30', daysInCycle: 30, daysToPayday: 29, cycleFraction: 29 / 30,
  });
  assert.deepEqual(payCycle('2027-01-31', 30), {
    previous: '2027-01-30', next: '2027-02-28', daysInCycle: 29, daysToPayday: 28, cycleFraction: 28 / 29,
  });
  // year boundary
  assert.deepEqual(payCycle('2026-12-20', 15), {
    previous: '2026-12-15', next: '2027-01-15', daysInCycle: 31, daysToPayday: 26, cycleFraction: 26 / 31,
  });
  // the day before payday
  assert.equal(payCycle('2026-12-09', 10).daysToPayday, 1);
  assert.equal(payCycle('2026-12-09', 10).previous, '2026-11-10');
});

test('payCycle: invalid or unknown payday -> null', () => {
  for (const p of [0, -1, 32, 1.5, null, undefined, 'x', Number.NaN]) assert.equal(payCycle(TODAY, p), null, String(p));
});

test('payday shrinks the target to the rest of the cycle', () => {
  const f = setup({ payday: 1 });
  f.account({ type: 'bank', openingBalance: egp(50000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.daysToPayday, 23);
  assert.equal(l.operating.nextPayday, '2027-01-01');
  assert.equal(l.operating.cycleFraction, 23 / 31);
  assert.equal(l.operating.target, 853226); // 1,000,000 x 23/31 x 1.15 = 853,225.8
  assert.equal(l.idle.amount, egp(50000) - 853226);
});

test('right before payday the minimum operating target applies', () => {
  const f = setup({ payday: 10 });
  f.account({ type: 'bank', openingBalance: egp(50000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.daysToPayday, 1);
  assert.equal(l.operating.minTarget, egp(2500));
  assert.equal(l.operating.target, egp(2500)); // 10,000 x 1/30 x 1.15 = 383 EGP < 2,500
});

test('payday 31 clamps in February (leap year too)', () => {
  const f = setup({ payday: 31 }, '2028-02-10');
  f.account({ type: 'bank', openingBalance: egp(50000), openingDate: EARLY });
  const l = computeLiquidity(f.state, '2028-02-10');
  assert.equal(l.operating.nextPayday, '2028-02-29');
  assert.equal(l.operating.daysToPayday, 19);
  assert.equal(l.operating.cycleFraction, 19 / 29);
  assert.equal(l.operating.target, Math.round((egp(10000) * 19 * 1.15) / 29));
});

test('buffer and minimum settings are respected; invalid values fall back to defaults', () => {
  const plain = setup({ operatingBufferPct: 0, minOperatingPct: 0 });
  plain.account({ type: 'bank', openingBalance: egp(20000) });
  assert.equal(computeLiquidity(plain.state, TODAY).operating.target, egp(10000));
  const high = setup({ minOperatingPct: 150 });
  high.account({ type: 'bank', openingBalance: egp(20000) });
  assert.equal(computeLiquidity(high.state, TODAY).operating.target, egp(15000));
  const broken = setup({ operatingBufferPct: -5, minOperatingPct: 'x', emergencyMonths: Number.NaN, payday: 99 });
  broken.account({ type: 'bank', openingBalance: egp(20000) });
  const l = computeLiquidity(broken.state, TODAY);
  assert.equal(l.operating.target, egp(11500));
  assert.equal(l.operating.minTarget, egp(2500));
  assert.equal(l.operating.daysToPayday, null);
  assert.equal(l.emergency.targetMonths, 6);
});

test('the average from history is used when it exists', () => {
  const f = fixture({ today: TODAY });
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2026-08-01' });
  // tracking starts on Aug 1, so September is a complete month (a late first month would be skipped)
  f.tx({ type: 'income', amount: egp(1000), accountId: bank.id, categoryId: 'inc_other', date: '2026-08-01' });
  for (const [date, amount] of [['2026-09-10', 9000], ['2026-10-10', 12000], ['2026-11-10', 9000]]) {
    f.tx({ type: 'expense', amount: egp(amount), accountId: bank.id, categoryId: 'exp_food', date });
  }
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.avgExpenses.source, 'history');
  assert.deepEqual(l.avgExpenses.months, ['2026-11', '2026-10', '2026-09']);
  assert.equal(l.avgExpenses.amount, egp(10000));
  assert.equal(l.operating.target, egp(11500));
  assert.equal(l.operating.available, egp(101000 - 30000));
});

// ---------------------------------------------------------------------------
// Obligations
// ---------------------------------------------------------------------------

test('debt obligations: unpaid i_owe installments due within 30 days or overdue, capped by the outstanding', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  const fridge = f.debt({
    direction: 'i_owe', person: 'معرض الأجهزة', kind: 'murabaha', openingAmount: egp(3000), date: '2026-10-01',
    installments: [
      { dueDate: '2026-11-20', amount: egp(1000) },
      { dueDate: '2026-12-20', amount: egp(1000) },
      { dueDate: '2027-01-20', amount: egp(1000) }, // beyond the 30-day window
    ],
  });
  f.tx({ type: 'repay_out', amount: egp(400), accountId: bank.id, debtId: fridge.id, date: '2026-11-25' });
  const friend = f.debt({ direction: 'i_owe', person: 'خالد', openingAmount: egp(2000), date: '2026-11-01', dueDate: '2026-12-30' });
  f.debt({ direction: 'i_owe', person: 'بدون موعد', openingAmount: egp(5000), date: '2026-11-01' });
  f.debt({ direction: 'i_owe', person: 'بعدين', openingAmount: egp(5000), date: '2026-11-01', dueDate: '2027-02-15' });
  f.debt({
    direction: 'i_owe', person: 'مقفول', openingAmount: egp(1000), date: '2026-10-01', closed: true,
    installments: [{ dueDate: '2026-11-01', amount: egp(1000) }],
  });
  f.debt({ direction: 'owed_to_me', person: 'أخويا', openingAmount: egp(4000), date: '2026-10-01', dueDate: '2026-12-15' });
  // schedule larger than the debt itself: never protect more than is owed
  const odd = f.debt({
    direction: 'i_owe', person: 'تقسيط', openingAmount: egp(1000), date: '2026-11-01',
    installments: [{ dueDate: '2026-12-25', amount: egp(800) }, { dueDate: '2027-01-05', amount: egp(800) }],
  });

  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items, [
    { kind: 'debt', label: 'قسط لـ معرض الأجهزة', amount: egp(600), dueDate: '2026-11-20', refId: fridge.id, overdue: true },
    { kind: 'debt', label: 'قسط لـ معرض الأجهزة', amount: egp(1000), dueDate: '2026-12-20', refId: fridge.id, overdue: false },
    { kind: 'debt', label: 'قسط لـ تقسيط', amount: egp(800), dueDate: '2026-12-25', refId: odd.id, overdue: false },
    { kind: 'debt', label: 'سداد دين لـ خالد', amount: egp(2000), dueDate: '2026-12-30', refId: friend.id, overdue: false },
    { kind: 'debt', label: 'قسط لـ تقسيط', amount: egp(200), dueDate: '2027-01-05', refId: odd.id, overdue: false },
  ]);
  assert.equal(l.obligations.total, egp(4600));
  assert.equal(l.operating.available, egp(100000 - 400));
  assert.equal(l.idle.amount, egp(100000 - 400 - 11500 - 4600));
});

test('the obligation window is inclusive of day 30 and excludes day 31', () => {
  assert.equal(OBLIGATION_WINDOW_DAYS, 30);
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(100000) });
  f.debt({ direction: 'i_owe', person: 'أ', openingAmount: egp(100), dueDate: addDays(TODAY, 30) });
  f.debt({ direction: 'i_owe', person: 'ب', openingAmount: egp(200), dueDate: addDays(TODAY, 31) });
  f.debt({ direction: 'i_owe', person: 'ج', openingAmount: egp(300), dueDate: TODAY });
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items.map((it) => [it.amount, it.overdue]), [[egp(300), false], [egp(100), false]]);
});

test('obligations reduce idle money and can turn it into a deficit', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(15000) });
  f.debt({ direction: 'i_owe', person: 'خالد', openingAmount: egp(5000), dueDate: addDays(TODAY, 10) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.target, egp(11500));
  assert.equal(l.obligations.total, egp(5000));
  assert.equal(l.idle.amount, 0);
  assert.equal(l.deficit, egp(1500)); // 11,500 + 5,000 - 15,000
  assert.deepEqual(l.idle.byAccount, []);
});

test('deficit without obligations: balances below the operating target', () => {
  const f = setup();
  f.account({ type: 'cash', openingBalance: egp(4000) });
  f.account({ type: 'bank', openingBalance: egp(-1000) }); // overdrawn: ignored, never offsets
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.available, egp(4000));
  assert.equal(l.deficit, egp(7500));
  assert.equal(l.idle.amount, 0);
});

/** Zakat setup: silver nisab (46,410 EGP), 100,000 EGP in the bank -> 2,500 EGP due. */
function zakatSetup(hawlOffsetDays) {
  const f = setup({
    nisabBasis: 'silver',
    metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: egp(78) },
    metalPricesUpdatedAt: TODAY,
    hawlStartDate: addDays(TODAY, hawlOffsetDays - 354),
  });
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  return { f, bank };
}

test('zakat of the current hawl is protected when its due date is within 30 days', () => {
  const { f } = zakatSetup(20);
  const hawl = hawlInfo(f.state, TODAY);
  assert.ok(hawl.daysLeft > 0 && hawl.daysLeft <= 30, `setup: days left ${hawl.daysLeft}`);
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items, [{
    kind: 'zakat', label: 'زكاة الحول الحالي', amount: egp(2500), dueDate: hawl.dueDate, refId: hawl.dueDate, overdue: false,
  }]);
  assert.equal(l.idle.amount, egp(100000 - 11500 - 2500));
});

test('zakat partly paid in advance: only the remaining part is protected', () => {
  const { f, bank } = zakatSetup(20);
  const hawl = hawlInfo(f.state, TODAY);
  f.tx({ type: 'zakat', amount: egp(1000), accountId: bank.id, hawlKey: hawl.dueDate, date: '2026-12-01' });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(computeZakat(f.state, TODAY).remainingCurrent, egp(1500));
  assert.deepEqual(l.obligations.items.map((it) => [it.kind, it.amount]), [['zakat', egp(1500)]]);
  assert.equal(l.idle.amount, egp(99000 - 11500 - 1500));
});

test('zakat far away is not an obligation yet; a due (overdue) hawl is', () => {
  const far = zakatSetup(90);
  assert.ok(hawlInfo(far.f.state, TODAY).daysLeft > 30);
  assert.deepEqual(computeLiquidity(far.f.state, TODAY).obligations.items, []);

  const due = zakatSetup(-10);
  const hawl = hawlInfo(due.f.state, TODAY);
  assert.equal(hawl.status, 'due');
  const l = computeLiquidity(due.f.state, TODAY);
  assert.equal(l.obligations.items.length, 1);
  const [item] = l.obligations.items;
  assert.equal(item.kind, 'zakat');
  assert.equal(item.amount, egp(2500));
  assert.equal(item.dueDate, hawl.dueDate);
  assert.equal(item.overdue, true);
  assert.match(item.label, /زكاة الحول الحالي/);
});

test('below the nisab no zakat is protected', () => {
  const f = setup({
    nisabBasis: 'silver', metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: egp(78) },
    metalPricesUpdatedAt: TODAY, hawlStartDate: addDays(TODAY, 20 - 354),
  });
  f.account({ type: 'bank', openingBalance: egp(30000), openingDate: EARLY });
  assert.deepEqual(computeLiquidity(f.state, TODAY).obligations.items, []);
});

test('unpaid zakat of closed hawls is protected (whatever its date)', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(50000), openingDate: EARLY });
  const record = makeZakatRecord({ hawlStart: '2025-01-10', hawlEnd: '2025-12-31', due: egp(3000) }, f.env());
  f.state.zakatRecords.push(record);
  const paid = makeZakatRecord({ hawlStart: '2024-01-10', hawlEnd: '2024-12-31', due: egp(500) }, f.env());
  f.state.zakatRecords.push(paid);
  f.tx({ type: 'zakat', amount: egp(1000), accountId: bank.id, hawlKey: '2025-12-31', date: '2026-01-15' });
  f.tx({ type: 'zakat', amount: egp(500), accountId: bank.id, hawlKey: '2024-12-31', date: '2025-01-15' });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.obligations.items.length, 1);
  const [item] = l.obligations.items;
  assert.equal(item.kind, 'zakat');
  assert.equal(item.amount, egp(2000));
  assert.equal(item.dueDate, '2025-12-31');
  assert.equal(item.refId, record.id);
  assert.equal(item.overdue, true);
  assert.match(item.label, /^باقي زكاة الحول المنتهي في .+هـ$/);
});

test('yearly recurring outflows due within 30 days are protected; monthly ones are already in the average', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  const base = { accountId: bank.id, categoryId: 'exp_other' };
  const rule = (name, type, amount, offset, extra = {}) => f.recurring({
    name, template: { ...base, type, amount: egp(amount) }, frequency: 'yearly',
    startDate: addDays(TODAY, offset), nextDate: addDays(TODAY, offset), ...extra,
  });
  const insurance = rule('تأمين العربية', 'expense', 6000, 15);
  const gift = rule('', 'charity', 1000, 20);
  const late = rule('رخصة العربية', 'expense', 800, -10); // fell due 10 days ago, not posted yet
  rule('اشتراك سنوي بعيد', 'expense', 9000, 45);
  rule('بونص', 'income', 20000, 10);
  rule('موقوف', 'expense', 7000, 5, { active: false });
  rule('منتهي', 'expense', 7000, 5, { endDate: addDays(TODAY, 1) });
  rule('قديم جدًا', 'expense', 7000, -40); // stale (older than the 30-day grace period)
  f.recurring({
    name: 'إيجار', template: { ...base, type: 'expense', amount: egp(6000) }, frequency: 'monthly',
    startDate: addDays(TODAY, 5), nextDate: addDays(TODAY, 5),
  });
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items, [
    { kind: 'recurring', label: 'رخصة العربية (سنوي)', amount: egp(800), dueDate: addDays(TODAY, -10), refId: late.id, overdue: true },
    { kind: 'recurring', label: 'تأمين العربية (سنوي)', amount: egp(6000), dueDate: addDays(TODAY, 15), refId: insurance.id, overdue: false },
    { kind: 'recurring', label: 'صدقة (سنوي)', amount: egp(1000), dueDate: addDays(TODAY, 20), refId: gift.id, overdue: false },
  ]);
  assert.equal(l.obligations.total, egp(7800));
});

test('a posted yearly occurrence (nextDate moved on) is no longer an obligation', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  f.recurring({
    name: 'تأمين', template: { type: 'expense', amount: egp(6000), accountId: bank.id, categoryId: 'exp_other' },
    frequency: 'yearly', startDate: addDays(TODAY, -5), nextDate: addDays(TODAY, 360),
  });
  assert.deepEqual(computeLiquidity(f.state, TODAY).obligations.items, []);
});

test('recurring repay_out and zakat rules are never double-counted', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  const scheduled = f.debt({
    direction: 'i_owe', person: 'مجدول', openingAmount: egp(3000), date: '2026-01-01',
    installments: [{ dueDate: addDays(TODAY, 10), amount: egp(3000) }],
  });
  const loose = f.debt({ direction: 'i_owe', person: 'سلفة', openingAmount: egp(1500), date: '2026-01-01' });
  const closed = f.debt({ direction: 'i_owe', person: 'خلصان', openingAmount: egp(1000), date: '2026-01-01', closed: true });
  const repay = (debtId, amount) => f.recurring({
    name: 'سداد سنوي', template: { type: 'repay_out', amount: egp(amount), accountId: bank.id, debtId },
    frequency: 'yearly', startDate: addDays(TODAY, 10), nextDate: addDays(TODAY, 10),
  });
  repay(scheduled.id, 3000); // already counted through the debt schedule
  const looseRule = repay(loose.id, 2000); // no schedule: counted, capped at the 1,500 outstanding
  repay(closed.id, 1000); // nothing left to pay
  const zakatRule = f.recurring({
    name: 'زكاة سنوية', template: { type: 'zakat', amount: egp(2500), accountId: bank.id },
    frequency: 'yearly', startDate: addDays(TODAY, 12), nextDate: addDays(TODAY, 12),
  });
  let l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items.map((it) => [it.kind, it.amount, it.refId]), [
    ['debt', egp(3000), scheduled.id],
    ['recurring', egp(1500), looseRule.id],
    ['recurring', egp(2500), zakatRule.id], // no hawl set: the rule is the only zakat signal
  ]);

  // Once the zakat module reports zakat due, the recurring zakat rule is skipped.
  Object.assign(f.state.settings, {
    nisabBasis: 'silver', metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: egp(78) },
    metalPricesUpdatedAt: TODAY, hawlStartDate: addDays(TODAY, 20 - 354),
  });
  l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(kinds(l), ['debt', 'recurring', 'zakat']);
  assert.equal(l.obligations.items.filter((it) => it.kind === 'zakat').length, 1);
  assert.notEqual(l.obligations.items[2].refId, zakatRule.id);
});

test('monthly and weekly repayment rules are reserved (repayments are not in the expense average)', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(15000), openingDate: EARLY });
  const qard = f.debt({ direction: 'i_owe', person: 'خالي', openingAmount: egp(40000), date: '2026-01-01' });
  const monthly = f.recurring({
    name: 'سداد خالي', template: { type: 'repay_out', amount: egp(5000), accountId: bank.id, debtId: qard.id },
    frequency: 'monthly', startDate: '2026-06-15', nextDate: '2026-12-15',
  });
  f.recurring({ // a monthly expense rule stays inside the average, never reserved twice
    name: 'إيجار', template: { type: 'expense', amount: egp(3000), accountId: bank.id, categoryId: 'exp_housing' },
    frequency: 'monthly', startDate: '2026-06-20', nextDate: '2026-12-20',
  });
  let l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items, [
    { kind: 'recurring', label: 'سداد خالي (شهري)', amount: egp(5000), dueDate: '2026-12-15', refId: monthly.id, overdue: false },
  ]);
  assert.equal(l.idle.amount, 0);
  assert.equal(l.deficit, egp(1500)); // 11,500 target + 5,000 due - 15,000

  // weekly occurrences of one debt never reserve more than what is still owed
  const g = setup();
  const b2 = g.account({ type: 'bank', openingBalance: egp(50000), openingDate: EARLY });
  const gam3eya = g.debt({ direction: 'i_owe', person: 'الجمعية', openingAmount: egp(2500), date: '2026-01-01' });
  g.recurring({
    name: 'قسط الجمعية', template: { type: 'repay_out', amount: egp(1000), accountId: b2.id, debtId: gam3eya.id },
    frequency: 'weekly', startDate: addDays(TODAY, 1), nextDate: addDays(TODAY, 1),
  });
  const zakatRule = g.recurring({ // no hawl set: a monthly zakat rule is the only zakat signal
    name: 'زكاة شهرية', template: { type: 'zakat', amount: egp(700), accountId: b2.id },
    frequency: 'monthly', startDate: addDays(TODAY, 4), nextDate: addDays(TODAY, 4),
  });
  l = computeLiquidity(g.state, TODAY);
  assert.deepEqual(l.obligations.items.map((it) => [it.label, it.amount, it.dueDate]), [
    ['قسط الجمعية (أسبوعي)', egp(1000), addDays(TODAY, 1)],
    ['زكاة شهرية (شهري)', egp(700), addDays(TODAY, 4)],
    ['قسط الجمعية (أسبوعي)', egp(1000), addDays(TODAY, 8)],
    ['قسط الجمعية (أسبوعي)', egp(500), addDays(TODAY, 15)],
  ]);
  assert.equal(l.obligations.items[1].refId, zakatRule.id);
});

test('money linked to an archived goal is not earmarked any more: it is counted in its own bucket', () => {
  const f = setup();
  const done = f.goal({ name: 'عمرة', archived: true });
  const live = f.goal({ name: 'عربية' });
  const bank = f.account({ type: 'bank', openingBalance: egp(12000), openingDate: EARLY });
  const box = f.account({ type: 'savings', goalId: done.id, isEmergencyFund: false, openingBalance: egp(40000), openingDate: EARLY });
  f.account({ type: 'savings', goalId: live.id, openingBalance: egp(30000), openingDate: EARLY });
  const fund = f.holding({
    assetClass: 'money_market', bucket: 'emergency', goalId: done.id, price: egp(100),
    openingQuantity: 50, openingCost: egp(5000), openingDate: EARLY,
  });
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.operating.accounts.map((r) => r.account.id), [bank.id, box.id]);
  assert.equal(l.operating.available, egp(52000));
  assert.equal(l.idle.amount, egp(52000 - 11500));
  assert.deepEqual(l.emergency.holdings.map((x) => x.holding.id), [fund.id]);
  assert.equal(l.emergency.current, egp(5000));
  assert.equal(l.totals.liquid, egp(57000), 'the active goal money stays earmarked');
});

test('a new user with a few days of spending: the average is unknown, nothing is idle yet', () => {
  const f = fixture({ today: '2026-12-02' });
  const bank = f.account({ type: 'bank', openingBalance: egp(80000), openingDate: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(150), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(90), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-02' });
  const l = computeLiquidity(f.state, '2026-12-02');
  assert.equal(l.avgExpenses.source, 'none');
  assert.equal(l.needsEstimate, true);
  assert.equal(l.idle.amount, 0);
  assert.equal(l.emergency.target, 0);
});

test('unpaid purification money is protected and never idle', () => {
  const f = setup();
  const old = f.account({ type: 'bank', name: 'بنك تقليدي', openingBalance: egp(20000), openingDate: EARLY });
  f.tx({ type: 'income', amount: egp(500), accountId: old.id, categoryId: 'inc_interest', date: '2026-11-30' });
  f.tx({ type: 'charity', amount: egp(200), accountId: old.id, purification: true, date: '2026-12-02' });
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items, [{
    kind: 'purification', label: l.obligations.items[0].label, amount: egp(300), dueDate: TODAY, refId: null, overdue: false,
  }]);
  assert.match(l.obligations.items[0].label, /تطهير/);
  assert.equal(l.idle.amount, egp(20000 + 500 - 200 - 11500 - 300));
});

test('obligations are sorted by due date, then kind', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: EARLY });
  const day = addDays(TODAY, 7);
  f.recurring({
    name: 'رسوم', template: { type: 'expense', amount: egp(100), accountId: bank.id, categoryId: 'exp_fees' },
    frequency: 'yearly', startDate: day, nextDate: day,
  });
  f.debt({ direction: 'i_owe', person: 'هاني', openingAmount: egp(200), dueDate: day });
  f.debt({ direction: 'i_owe', person: 'سامي', openingAmount: egp(300), dueDate: addDays(TODAY, 3) });
  const l = computeLiquidity(f.state, TODAY);
  assert.deepEqual(l.obligations.items.map((it) => [it.kind, it.amount]), [
    ['debt', egp(300)], ['debt', egp(200)], ['recurring', egp(100)],
  ]);
});

// ---------------------------------------------------------------------------
// Idle sources
// ---------------------------------------------------------------------------

test('idle money is taken from the largest operating balances first (bank, wallet, other, cash on ties)', () => {
  const f = setup();
  const cash = f.account({ type: 'cash', openingBalance: egp(20000) });
  const other = f.account({ type: 'other', openingBalance: egp(5000) });
  const wallet = f.account({ type: 'wallet', openingBalance: egp(20000) });
  const bank = f.account({ type: 'bank', openingBalance: egp(20000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.available, egp(65000));
  assert.equal(l.idle.amount, egp(53500));
  assert.deepEqual(l.idle.byAccount, [
    { accountId: bank.id, amount: egp(20000) },
    { accountId: wallet.id, amount: egp(20000) },
    { accountId: cash.id, amount: egp(13500) },
  ]);
  assert.ok(!l.idle.byAccount.some((s) => s.accountId === other.id));
});

test('ties among equal balances follow bank, wallet, other, cash; never more than a balance', () => {
  const f = setup();
  const cash = f.account({ type: 'cash', openingBalance: egp(10000) });
  const other = f.account({ type: 'other', openingBalance: egp(10000) });
  const wallet = f.account({ type: 'wallet', openingBalance: egp(10000) });
  const bank = f.account({ type: 'bank', openingBalance: egp(10000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.idle.amount, egp(28500));
  assert.deepEqual(l.idle.byAccount, [
    { accountId: bank.id, amount: egp(10000) },
    { accountId: wallet.id, amount: egp(10000) },
    { accountId: other.id, amount: egp(8500) },
  ]);
  assert.ok(!l.idle.byAccount.some((s) => s.accountId === cash.id));
  assert.equal(sum(l.idle.byAccount), l.idle.amount);
});

test('a savings account outside the emergency fund is operating money, used last on ties', () => {
  const f = setup();
  const savings = f.account({ type: 'savings', isEmergencyFund: false, openingBalance: egp(10000) });
  const cash = f.account({ type: 'cash', openingBalance: egp(10000) });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(resolveAccountBucket(savings), 'operating');
  assert.equal(l.operating.available, egp(20000));
  assert.deepEqual(l.idle.byAccount, [{ accountId: cash.id, amount: egp(8500) }]);
  assert.equal(l.totals.earningLiquid, egp(10000));
  assert.equal(l.totals.nonEarningLiquid, egp(10000));
});

test('archived, negative, goal and emergency accounts are never idle sources', () => {
  const f = setup();
  const goal = f.goal({ name: 'عمرة', targetAmount: egp(80000), targetDate: '2027-10-01' });
  const bank = f.account({ type: 'bank', openingBalance: egp(30000) });
  f.account({ type: 'bank', openingBalance: egp(90000), archived: true });
  f.account({ type: 'wallet', openingBalance: egp(-500) });
  f.account({ type: 'cash', openingBalance: egp(70000), goalId: goal.id });
  f.account({ type: 'savings', openingBalance: egp(80000) }); // emergency by default
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.accounts.length, 2);
  assert.equal(l.operating.available, egp(30000));
  assert.equal(l.idle.amount, egp(18500));
  assert.deepEqual(l.idle.byAccount, [{ accountId: bank.id, amount: egp(18500) }]);
  assert.equal(l.totals.liquid, egp(30000 + 80000)); // goal money is earmarked, not liquidity
});

test('future-dated transactions and accounts are ignored (asOf)', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(20000) });
  f.tx({ type: 'income', amount: egp(50000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-20' });
  f.account({ type: 'bank', openingBalance: egp(40000), openingDate: '2027-01-01' });
  const l = computeLiquidity(f.state, TODAY);
  assert.equal(l.operating.available, egp(20000));
  assert.equal(l.idle.amount, egp(8500));
  assert.equal(computeLiquidity(f.state, '2027-01-02').operating.available, egp(110000));
});

// ---------------------------------------------------------------------------
// Emergency fund
// ---------------------------------------------------------------------------

test('emergency fund: emergency accounts and held emergency holdings vs N months of spending', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(30000), openingDate: EARLY });
  const savings = f.account({ type: 'savings', openingBalance: egp(25000), openingDate: EARLY });
  f.account({ type: 'savings', openingBalance: egp(10000), openingDate: EARLY, archived: true });
  const goal = f.goal({ name: 'عربية', targetAmount: egp(400000), targetDate: '2029-06-01' });
  const fund = f.holding({
    name: 'صندوق نقدي', assetClass: 'money_market', bucket: 'emergency',
    openingQuantity: 1000, openingCost: egp(20000), openingDate: EARLY, price: egp(20),
  });
  f.holding({ assetClass: 'gold', goalId: goal.id, openingQuantity: 10, openingCost: egp(40000), openingDate: EARLY, price: egp(5000) });
  f.holding({ assetClass: 'equity_fund', openingQuantity: 100, openingCost: egp(10000), openingDate: EARLY, price: egp(100) });
  const soldOut = f.holding({
    assetClass: 'money_market', bucket: 'emergency', openingQuantity: 100, openingCost: egp(1000), openingDate: EARLY, price: egp(10),
  });
  f.tx({ type: 'sell', amount: egp(1000), accountId: bank.id, holdingId: soldOut.id, quantity: 100, date: '2026-06-01' });

  const l = computeLiquidity(f.state, TODAY);
  const e = l.emergency;
  assert.deepEqual(e.accounts.map((r) => [r.account.id, r.balance]), [[savings.id, egp(25000)]]);
  assert.deepEqual(e.holdings.map((r) => [r.holding.id, r.value]), [[fund.id, egp(20000)]]);
  assert.equal(e.current, egp(45000));
  assert.equal(e.targetMonths, 6);
  assert.equal(e.target, egp(60000));
  assert.equal(e.gap, egp(15000));
  assert.equal(e.coverageMonths, 4.5);
  assert.equal(e.status, 'building');
  assert.deepEqual(l.totals, {
    liquid: egp(31000 + 45000),
    earningLiquid: egp(45000),
    nonEarningLiquid: egp(31000),
    idleRatioPct: (l.idle.amount * 100) / egp(76000),
  });
});

test('emergency status: none, building, complete; zero months', () => {
  const none = setup();
  none.account({ type: 'bank', openingBalance: egp(30000) });
  assert.equal(computeLiquidity(none.state, TODAY).emergency.status, 'none');

  const complete = setup();
  complete.account({ type: 'savings', openingBalance: egp(70000) });
  const c = computeLiquidity(complete.state, TODAY).emergency;
  assert.equal(c.status, 'complete');
  assert.equal(c.gap, 0);
  assert.equal(c.coverageMonths, 7);

  const exact = setup({ emergencyMonths: 3 });
  exact.account({ type: 'savings', openingBalance: egp(30000) });
  const x = computeLiquidity(exact.state, TODAY).emergency;
  assert.deepEqual([x.target, x.gap, x.status], [egp(30000), 0, 'complete']);

  const zero = setup({ emergencyMonths: 0 });
  zero.account({ type: 'savings', openingBalance: egp(5000) });
  const z = computeLiquidity(zero.state, TODAY).emergency;
  assert.deepEqual([z.target, z.gap, z.status], [0, 0, 'building']);

  const unknown = fixture();
  unknown.account({ type: 'savings', openingBalance: egp(5000) });
  const u = computeLiquidity(unknown.state, TODAY).emergency;
  assert.deepEqual([u.target, u.coverageMonths, u.status], [0, 0, 'building']);
});

// ---------------------------------------------------------------------------
// Purity, invariants, demo
// ---------------------------------------------------------------------------

test('pure: never mutates the state and is deterministic', () => {
  const { f, bank } = zakatSetup(20);
  f.debt({ direction: 'i_owe', person: 'خالد', openingAmount: egp(2000), dueDate: addDays(TODAY, 5) });
  f.holding({ assetClass: 'money_market', bucket: 'emergency', openingQuantity: 10, openingCost: egp(100), openingDate: EARLY, price: egp(10) });
  f.recurring({
    name: 'تأمين', template: { type: 'expense', amount: egp(600), accountId: bank.id, categoryId: 'exp_other' },
    frequency: 'yearly', startDate: addDays(TODAY, 3), nextDate: addDays(TODAY, 3),
  });
  const snapshot = JSON.stringify(f.state);
  deepFreeze(f.state);
  const a = computeLiquidity(f.state, TODAY);
  const b = computeLiquidity(f.state, TODAY);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(f.state), snapshot);
  assert.deepEqual(kinds(a), ['recurring', 'debt', 'zakat']); // due in 3, 5 and ~20 days
});

test('demo household: idle money sits in the bank, the emergency fund is building, numbers add up', () => {
  const state = buildDemoState({ today: TODAY });
  const l = computeLiquidity(state, TODAY);
  assert.equal(l.needsEstimate, false);
  assert.ok(l.idle.amount > 0);
  assert.equal(sum(l.idle.byAccount), l.idle.amount);
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));
  assert.equal(accounts.get(l.idle.byAccount[0].accountId).type, 'bank');
  for (const s of l.idle.byAccount) assert.equal(resolveAccountBucket(accounts.get(s.accountId)), 'operating');
  assert.equal(l.idle.amount, Math.max(0, l.operating.available - l.operating.target - l.obligations.total));
  assert.equal(l.obligations.total, sum(l.obligations.items));
  assert.equal(l.emergency.status, 'building');
  assert.ok(l.emergency.gap > 0);
  assert.equal(l.emergency.current, sum(l.emergency.accounts, 'balance') + sum(l.emergency.holdings, 'value'));
  assert.equal(l.totals.liquid, l.operating.available + l.emergency.current);
  assert.equal(l.totals.liquid, l.totals.earningLiquid + l.totals.nonEarningLiquid);
});
