import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { ASSET_CLASSES, RISK_PROFILES } from '../../src/core/constants.js';
import { buildDemoState } from '../../src/data/demo.js';
import { computeLiquidity } from '../../src/domain/liquidity.js';
import { targetAllocation } from '../../src/domain/portfolio.js';
import { buildAllocationPlan, distributeLongTerm } from '../../src/domain/allocation.js';

const TODAY = '2026-12-09';
const EARLY = '2025-01-01';
const BALANCED = RISK_PROFILES.balanced.allocation; // deposit 20, money market 5, sukuk 20, gold 20, equity 35
const EMERGENCY_REASON = 'يكمّل صندوق الطوارئ (6 شهور مصاريف) في وعاء سائل بعائد حلال';
const LONG_REASON = 'استثمار طويل الأجل حسب ملفك الاستثماري (متوازن) ويقرّبك من التوزيع المستهدف';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/**
 * Spending estimate 10,000 EGP/month, no payday: operating target 11,500 EGP and an emergency
 * target of 60,000 EGP (6 months). Defaults: rounding step 10 EGP, minimum action 500 EGP.
 */
function setup(settings = {}) {
  return fixture({ today: TODAY, settings: { estimatedMonthlyExpenses: egp(10000), ...settings } });
}

/** Emergency fund already complete (60,000 EGP in an emergency savings account). */
function withFullEmergency(f) {
  return f.account({ type: 'savings', name: 'توفير الطوارئ', openingBalance: egp(60000), openingDate: EARLY });
}

const codes = (plan) => plan.warnings.map((w) => w.code);
const brief = (plan) => plan.actions.map((a) => [a.id, a.amount]);
const sumOf = (list, key = 'amount') => list.reduce((s, x) => s + x[key], 0);
/** A source row (idle.byAccount / fromAccounts) of a base-currency (EGP) account: its base value is its amount. */
const from = (accountId, amount) => ({ accountId, currency: 'EGP', amount, amountBase: amount });

// ---------------------------------------------------------------------------
// Empty / blocked plans
// ---------------------------------------------------------------------------

test('no data: an empty idle plan that asks for the spending estimate', () => {
  const f = fixture();
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.asOf, TODAY);
  assert.equal(plan.mode, 'idle');
  assert.equal(plan.available, 0);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.summary, {
    allocated: 0, leftover: 0, expectedAnnualProfit: 0, expectedMonthlyProfit: 0, blendedReturnPct: 0, currency: 'EGP',
  });
  assert.deepEqual(codes(plan), ['needs_estimate']);
  assert.match(plan.warnings[0].message, /مصاريفك/);
  assert.equal(plan.liquidity.needsEstimate, true);
});

test('needs estimate: plenty of money but nothing is called idle', () => {
  const f = fixture();
  f.account({ type: 'bank', openingBalance: egp(200000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, 0);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(codes(plan), ['needs_estimate']);
  assert.match(plan.warnings[0].message, /مش هنعتبر أي فلوس مركونة/);
});

test('deficit in idle mode: no actions and a deficit warning with the shortfall', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(5000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.liquidity.deficit, egp(6500));
  assert.equal(plan.available, 0);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(codes(plan), ['deficit']);
  assert.ok(plan.warnings[0].message.includes('6,500'), plan.warnings[0].message);
  assert.equal(plan.summary.leftover, 0);
});

test('exactly at target: nothing idle, nothing to do, no warnings', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(11500) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, 0);
  assert.equal(plan.liquidity.deficit, 0);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.warnings, []);
});

// ---------------------------------------------------------------------------
// Emergency step
// ---------------------------------------------------------------------------

test('emergency-only plan: the gap is filled 50/50 in liquid halal vehicles', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(40000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, egp(28500));
  assert.equal(plan.liquidity.emergency.gap, egp(60000));
  assert.deepEqual(plan.actions, [
    {
      id: 'emergency:islamic_savings',
      step: 'emergency',
      assetClass: 'islamic_savings',
      label: ASSET_CLASSES.islamic_savings.label,
      amount: egp(14250),
      target: 'account',
      fromAccounts: [from(bank.id, egp(14250))],
      expectedReturnPct: 12,
      expectedAnnualProfit: egp(1710),
      expectedMonthlyProfit: egp(142.5),
      vehicles: ASSET_CLASSES.islamic_savings.examples,
      conditions: ASSET_CLASSES.islamic_savings.conditions,
      conditionClaimIds: ASSET_CLASSES.islamic_savings.conditionClaimIds,
      conditionSourceIds: ASSET_CLASSES.islamic_savings.conditionSourceIds,
      reason: EMERGENCY_REASON,
    },
    {
      id: 'emergency:money_market',
      step: 'emergency',
      assetClass: 'money_market',
      label: ASSET_CLASSES.money_market.label,
      amount: egp(14250),
      target: 'holding',
      fromAccounts: [from(bank.id, egp(14250))],
      expectedReturnPct: 17,
      expectedAnnualProfit: egp(2422.5),
      expectedMonthlyProfit: 20188, // 1,425,000 x 17% / 12 = 20,187.5
      vehicles: ASSET_CLASSES.money_market.examples,
      conditions: ASSET_CLASSES.money_market.conditions,
      conditionClaimIds: ASSET_CLASSES.money_market.conditionClaimIds,
      conditionSourceIds: ASSET_CLASSES.money_market.conditionSourceIds,
      reason: EMERGENCY_REASON,
    },
  ]);
  assert.deepEqual(plan.summary, {
    allocated: egp(28500),
    leftover: 0,
    expectedAnnualProfit: egp(4132.5),
    expectedMonthlyProfit: egp(142.5) + 20188,
    blendedReturnPct: 14.5,
    currency: 'EGP',
  });
  assert.deepEqual(plan.warnings, []);
});

test('emergency reason follows the number of months (and the digits setting)', () => {
  const reasonFor = (settings) => {
    const f = setup(settings);
    f.account({ type: 'bank', openingBalance: egp(30000) });
    return buildAllocationPlan(f.state, TODAY).actions[0].reason;
  };
  assert.equal(reasonFor({ emergencyMonths: 1 }), 'يكمّل صندوق الطوارئ (شهر مصاريف) في وعاء سائل بعائد حلال');
  assert.equal(reasonFor({ emergencyMonths: 2 }), 'يكمّل صندوق الطوارئ (شهرين مصاريف) في وعاء سائل بعائد حلال');
  assert.equal(reasonFor({ emergencyMonths: 3 }), 'يكمّل صندوق الطوارئ (3 شهور مصاريف) في وعاء سائل بعائد حلال');
  assert.equal(reasonFor({ emergencyMonths: 12 }), 'يكمّل صندوق الطوارئ (12 شهر مصاريف) في وعاء سائل بعائد حلال');
  assert.equal(reasonFor({ digits: 'arab' }), 'يكمّل صندوق الطوارئ (٦ شهور مصاريف) في وعاء سائل بعائد حلال');
});

test('the emergency step never takes more than the gap; the rest flows on', () => {
  const f = setup();
  f.account({ type: 'savings', openingBalance: egp(50000), openingDate: EARLY }); // gap 10,000
  f.account({ type: 'bank', openingBalance: egp(11500 + 30000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  const emergency = plan.actions.filter((a) => a.step === 'emergency');
  assert.equal(sumOf(emergency), egp(10000));
  assert.equal(sumOf(plan.actions.filter((a) => a.step === 'long')), egp(20000));
  assert.equal(plan.summary.allocated, egp(30000));
});

// ---------------------------------------------------------------------------
// Goals step
// ---------------------------------------------------------------------------

function goalsFixture(bankPounds) {
  const f = setup();
  withFullEmergency(f);
  const done = f.goal({ name: 'خلصان', targetAmount: egp(5000), targetDate: '2027-01-01', priority: 1 });
  f.account({ type: 'cash', name: 'حصالة', openingBalance: egp(5000), goalId: done.id });
  f.goal({ name: 'بدون مبلغ', targetAmount: 0, priority: 1 });
  f.goal({ name: 'مؤرشف', targetAmount: egp(9000), targetDate: '2027-03-01', priority: 1, archived: true });
  const short = f.goal({ name: 'جهاز العروسة', targetAmount: egp(24000), targetDate: '2027-06-09', priority: 2 });
  const medium = f.goal({ name: 'دفعة شقة', targetAmount: egp(30000), targetDate: '2028-12-09', priority: 1 });
  const long = f.goal({ name: 'تعليم الأولاد', targetAmount: egp(100000), targetDate: '2031-12-09', priority: 3 });
  const bank = f.account({ type: 'bank', openingBalance: egp(bankPounds) });
  return { f, short, medium, long, bank };
}

test('goals: priority order, horizon splits, goal fields and reasons', () => {
  const { f, short, medium, long, bank } = goalsFixture(11500 + 74000);
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, egp(74000));
  assert.deepEqual(brief(plan), [
    // priority 1, medium horizon: islamic deposit 50 / sukuk 30 / gold 20
    [`goal:${medium.id}:islamic_deposit`, egp(15000)],
    [`goal:${medium.id}:sukuk`, egp(9000)],
    [`goal:${medium.id}:gold`, egp(6000)],
    // priority 2, short horizon: money market 60 / islamic savings 40
    [`goal:${short.id}:money_market`, egp(14400)],
    [`goal:${short.id}:islamic_savings`, egp(9600)],
    // priority 3, long horizon: the risk-profile allocation, only what is left (20,000 of 100,000)
    [`goal:${long.id}:equity_fund`, egp(7000)],
    [`goal:${long.id}:islamic_deposit`, egp(4000)],
    [`goal:${long.id}:sukuk`, egp(4000)],
    [`goal:${long.id}:gold`, egp(4000)],
    [`goal:${long.id}:money_market`, egp(1000)],
  ]);
  for (const a of plan.actions) {
    assert.equal(a.step, 'goal');
    assert.deepEqual(a.fromAccounts, [from(bank.id, a.amount)]);
  }
  const first = plan.actions[0];
  assert.equal(first.goalId, medium.id);
  assert.equal(first.goalName, 'دفعة شقة');
  assert.equal(first.horizon, 'medium');
  assert.equal(first.target, 'holding');
  assert.equal(first.reason, 'مخصص لهدف «دفعة شقة» — أفق متوسط');
  assert.equal(plan.actions[3].reason, 'مخصص لهدف «جهاز العروسة» — أفق قصير');
  assert.equal(plan.actions[4].target, 'account');
  assert.equal(plan.actions[5].reason, 'مخصص لهدف «تعليم الأولاد» — أفق طويل');
  assert.equal(plan.actions[5].horizon, 'long');
  assert.deepEqual(plan.summary.allocated, egp(74000));
  assert.equal(plan.summary.leftover, 0);
  assert.deepEqual(codes(plan), ['no_metal_price']); // gold actions, no gold price set
});

test('goals: the highest priority goal is funded first when money is short', () => {
  const { f, medium } = goalsFixture(11500 + 20000);
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(brief(plan), [
    [`goal:${medium.id}:islamic_deposit`, egp(10000)],
    [`goal:${medium.id}:sukuk`, egp(6000)],
    [`goal:${medium.id}:gold`, egp(4000)],
  ]);
});

test('goals: anything beyond every goal goes to the long-term portfolio', () => {
  const { f } = goalsFixture(11500 + 160000);
  const plan = buildAllocationPlan(f.state, TODAY);
  const goals = plan.actions.filter((a) => a.step === 'goal');
  const long = plan.actions.filter((a) => a.step === 'long');
  assert.equal(sumOf(goals), egp(154000)); // 30,000 + 24,000 + 100,000
  assert.equal(sumOf(long), egp(6000));
  assert.ok(long.every((a) => a.reason === LONG_REASON && !('goalId' in a)));
  assert.ok(plan.actions.findIndex((a) => a.step === 'long') > plan.actions.findLastIndex((a) => a.step === 'goal'));
});

test('goals: a goal without a date is long-term; an overdue goal is short-term', () => {
  const f = setup();
  withFullEmergency(f);
  const noDate = f.goal({ name: 'حلم', targetAmount: egp(10000), priority: 2 });
  const late = f.goal({ name: 'متأخر', targetAmount: egp(5000), targetDate: '2026-11-01', priority: 1 });
  f.account({ type: 'bank', openingBalance: egp(11500 + 15000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  const lateActions = plan.actions.filter((a) => a.goalId === late.id);
  const noDateActions = plan.actions.filter((a) => a.goalId === noDate.id);
  assert.deepEqual(lateActions.map((a) => [a.assetClass, a.horizon]), [['money_market', 'short'], ['islamic_savings', 'short']]);
  assert.equal(sumOf(lateActions), egp(5000));
  assert.ok(noDateActions.every((a) => a.horizon === 'long'));
  assert.equal(sumOf(noDateActions), egp(10000));
});

// ---------------------------------------------------------------------------
// Long-term rebalancing
// ---------------------------------------------------------------------------

test('distributeLongTerm: an empty portfolio is split by the target weights, exactly', () => {
  const parts = distributeLongTerm(egp(100000), {}, BALANCED);
  assert.deepEqual(parts, {
    islamic_deposit: egp(20000), money_market: egp(5000), sukuk: egp(20000), gold: egp(20000), equity_fund: egp(35000),
  });
});

test('distributeLongTerm: underweight classes are filled first, overweight ones get nothing', () => {
  // 100,000 already in gold (target 20% of the new 200,000 total = 40,000): gold is overweight.
  const parts = distributeLongTerm(egp(100000), { gold: egp(100000) }, BALANCED);
  // deficits: deposit 40k, money market 10k, sukuk 40k, equity 70k (sum 160k >= 100k) -> pro rata
  assert.deepEqual(parts, {
    islamic_deposit: egp(25000), money_market: egp(6250), sukuk: egp(25000), gold: 0, equity_fund: egp(43750),
  });
});

test('distributeLongTerm: when the deficits equal the amount every class lands exactly on target', () => {
  const current = { gold: egp(10000) };
  const parts = distributeLongTerm(egp(100000), current, BALANCED);
  assert.deepEqual(parts, {
    islamic_deposit: egp(22000), money_market: egp(5500), sukuk: egp(22000), gold: egp(12000), equity_fund: egp(38500),
  });
  const total = egp(110000);
  for (const [cls, pct] of Object.entries(BALANCED)) {
    assert.equal((current[cls] || 0) + parts[cls], (total * pct) / 100, cls);
  }
});

test('distributeLongTerm: classes outside the target count in the total but never receive money', () => {
  const parts = distributeLongTerm(egp(50000), { stock: egp(50000), equity_fund: egp(50000) }, BALANCED);
  assert.equal(parts.stock, undefined);
  // total 150,000: equity target 52,500 -> deficit 2,500; others full targets
  const deficits = { islamic_deposit: 30000, money_market: 7500, sukuk: 30000, gold: 30000, equity_fund: 2500 };
  const deficitSum = Object.values(deficits).reduce((s, v) => s + v, 0);
  for (const [cls, d] of Object.entries(deficits)) {
    assert.ok(Math.abs(parts[cls] - (egp(50000) * d) / deficitSum) <= 1, cls);
  }
  assert.equal(Object.values(parts).reduce((s, v) => s + v, 0), egp(50000));
});

test('distributeLongTerm: integer parts always sum exactly; odd amounts and weights', () => {
  const weights = { gold: 1, sukuk: 1, money_market: 1 };
  for (const amount of [1, 2, 7, 999, 1234567, 100000001]) {
    const parts = distributeLongTerm(amount, { gold: 12345 }, weights);
    const values = Object.values(parts);
    assert.ok(values.every((v) => Number.isInteger(v) && v >= 0));
    assert.equal(values.reduce((s, v) => s + v, 0), amount, String(amount));
  }
});

test('distributeLongTerm: unknown or non-compliant classes and empty input', () => {
  assert.deepEqual(distributeLongTerm(egp(1000), {}, { gold: 50, other: 50, crypto: 10 }), { gold: egp(1000) });
  assert.deepEqual(distributeLongTerm(0, {}, BALANCED), {
    islamic_deposit: 0, money_market: 0, sukuk: 0, gold: 0, equity_fund: 0,
  });
  assert.deepEqual(distributeLongTerm(-500, {}, { gold: 100 }), { gold: 0 });
  assert.deepEqual(distributeLongTerm(egp(1000), {}, {}), {});
  assert.deepEqual(distributeLongTerm(egp(1000), {}, null), {});
});

test('long-term step rebalances against the current long-bucket holdings', () => {
  const f = setup();
  withFullEmergency(f);
  f.holding({ name: 'سبائك', assetClass: 'gold', openingQuantity: 20, openingCost: egp(80000), openingDate: EARLY, price: egp(5000) });
  // emergency and goal holdings are not part of the long-term bucket
  f.holding({ assetClass: 'equity_fund', bucket: 'emergency', openingQuantity: 100, openingCost: egp(50000), openingDate: EARLY, price: egp(500) });
  const bank = f.account({ type: 'bank', openingBalance: egp(11500 + 100000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(brief(plan), [
    ['long:equity_fund', egp(43750)],
    ['long:islamic_deposit', egp(25000)],
    ['long:sukuk', egp(25000)],
    ['long:money_market', egp(6250)],
  ]);
  assert.ok(plan.actions.every((a) => a.reason === LONG_REASON));
  assert.ok(plan.actions.every((a) => a.fromAccounts.length === 1 && a.fromAccounts[0].accountId === bank.id));
  assert.deepEqual(codes(plan), []); // no gold action -> no metal price needed
});

test('custom allocation and other risk profiles drive the long-term step and its reason', () => {
  const custom = setup({ customAllocation: { gold: 1, equity_fund: 3, other: 5 }, metalPrices: { gold24: egp(6600), gold21: 0, gold18: 0, silver: 0 } });
  withFullEmergency(custom);
  custom.account({ type: 'bank', openingBalance: egp(11500 + 40000) });
  const plan = buildAllocationPlan(custom.state, TODAY);
  assert.deepEqual(brief(plan), [['long:equity_fund', egp(30000)], ['long:gold', egp(10000)]]);
  assert.equal(plan.actions[0].reason, 'استثمار طويل الأجل حسب توزيعك المخصص ويقرّبك من التوزيع المستهدف');
  assert.deepEqual(codes(plan), []); // the gold price is known

  const growth = setup({ riskProfile: 'growth' });
  withFullEmergency(growth);
  growth.account({ type: 'bank', openingBalance: egp(11500 + 40000) });
  const g = buildAllocationPlan(growth.state, TODAY);
  assert.ok(g.actions.every((a) => a.reason.includes('(نمو)')));
  assert.ok(!g.actions.some((a) => a.assetClass === 'money_market'));
  assert.deepEqual(Object.keys(targetAllocation(growth.state.settings)).sort(), g.actions.map((a) => a.assetClass).sort());
});

// ---------------------------------------------------------------------------
// Rounding, minimum action, leftover
// ---------------------------------------------------------------------------

test('amounts are rounded down to the rounding step; the remainder is leftover', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(40003.37) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, 2850337);
  assert.deepEqual(brief(plan), [['emergency:islamic_savings', egp(14250)], ['emergency:money_market', egp(14250)]]);
  assert.equal(plan.summary.allocated, egp(28500));
  assert.equal(plan.summary.leftover, 337);
});

test('custom rounding step; a zero minimum keeps every action', () => {
  const f = setup({ roundingStep: egp(100), minActionAmount: 0 });
  f.account({ type: 'bank', openingBalance: egp(11500 + 1234.56) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(brief(plan), [['emergency:islamic_savings', egp(600)], ['emergency:money_market', egp(600)]]);
  assert.equal(plan.summary.leftover, egp(34.56));
});

test('small parts below the minimum fold into the largest action of the same step', () => {
  const f = setup();
  withFullEmergency(f);
  f.account({ type: 'bank', openingBalance: egp(11500 + 600) });
  const plan = buildAllocationPlan(f.state, TODAY);
  // 600 EGP split by target would be 210/120/120/120/30 EGP: all below 500 -> one action
  assert.deepEqual(brief(plan), [['long:equity_fund', egp(600)]]);
  assert.equal(plan.summary.leftover, 0);
  assert.deepEqual(codes(plan), []);
});

test('a lone action below the minimum is dropped and its amount is left over', () => {
  const f = setup();
  f.account({ type: 'savings', openingBalance: egp(59600), openingDate: EARLY }); // gap 400 EGP
  f.account({ type: 'bank', openingBalance: egp(11500 + 400) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, egp(400));
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.summary.allocated, 0);
  assert.equal(plan.summary.leftover, egp(400));
});

test('goal money never moves to another goal when it is too small', () => {
  const f = setup();
  withFullEmergency(f);
  const tiny = f.goal({ name: 'هدية', targetAmount: egp(1300), targetDate: '2027-06-09', priority: 1 });
  f.account({ type: 'cash', openingBalance: egp(1000), goalId: tiny.id }); // 300 EGP remaining
  const big = f.goal({ name: 'سفر', targetAmount: egp(50000), targetDate: '2027-06-09', priority: 2 });
  f.account({ type: 'bank', openingBalance: egp(11500 + 10300) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(brief(plan), [[`goal:${big.id}:money_market`, egp(6000)], [`goal:${big.id}:islamic_savings`, egp(4000)]]);
  assert.equal(plan.summary.leftover, egp(300));
});

test('every action respects the step and the minimum; amounts add up', () => {
  const { f } = goalsFixture(11500 + 123456.78);
  const plan = buildAllocationPlan(f.state, TODAY);
  const { roundingStep, minActionAmount } = f.state.settings;
  for (const a of plan.actions) {
    assert.equal(a.amount % roundingStep, 0, a.id);
    assert.ok(a.amount >= minActionAmount, a.id);
    assert.equal(ASSET_CLASSES[a.assetClass].status, 'compliant', a.id);
  }
  assert.equal(new Set(plan.actions.map((a) => a.id)).size, plan.actions.length);
  assert.equal(plan.summary.allocated, sumOf(plan.actions));
  assert.equal(plan.summary.leftover, plan.available - plan.summary.allocated);
  assert.ok(plan.summary.leftover >= 0);
});

// ---------------------------------------------------------------------------
// Manual mode
// ---------------------------------------------------------------------------

test('manual mode plans the typed amount (no sources), and still warns about a deficit', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(5000) });
  const plan = buildAllocationPlan(f.state, TODAY, { amount: egp(100000) });
  assert.equal(plan.mode, 'manual');
  assert.equal(plan.available, egp(100000));
  assert.equal(plan.liquidity.idle.amount, 0);
  assert.deepEqual(brief(plan), [
    ['emergency:islamic_savings', egp(30000)],
    ['emergency:money_market', egp(30000)],
    ['long:equity_fund', egp(14000)],
    ['long:islamic_deposit', egp(8000)],
    ['long:sukuk', egp(8000)],
    ['long:gold', egp(8000)],
    ['long:money_market', egp(2000)],
  ]);
  assert.ok(plan.actions.every((a) => Array.isArray(a.fromAccounts) && a.fromAccounts.length === 0));
  assert.deepEqual(codes(plan), ['deficit', 'no_metal_price']);
  assert.ok(plan.warnings[0].message.includes('6,500'));
  assert.equal(plan.summary.allocated, egp(100000));
  assert.equal(plan.summary.leftover, 0);
});

test('manual mode without a spending estimate skips the emergency step and says why', () => {
  const f = fixture();
  const plan = buildAllocationPlan(f.state, TODAY, { amount: egp(50000) });
  assert.equal(plan.mode, 'manual');
  assert.ok(plan.actions.every((a) => a.step === 'long'));
  assert.equal(plan.summary.allocated, egp(50000));
  assert.equal(codes(plan)[0], 'needs_estimate');
  assert.ok(!plan.warnings[0].message.includes('مش هنعتبر'));
});

test('manual amounts: zero, negative and fractional input', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(50000) });
  const zero = buildAllocationPlan(f.state, TODAY, { amount: 0 });
  assert.equal(zero.mode, 'manual');
  assert.equal(zero.available, 0);
  assert.deepEqual(zero.actions, []);
  assert.equal(buildAllocationPlan(f.state, TODAY, { amount: -500 }).available, 0);
  assert.equal(buildAllocationPlan(f.state, TODAY, { amount: 12345.6 }).available, 12346);
  assert.equal(buildAllocationPlan(f.state, TODAY, { amount: 'x' }).available, 0);
  assert.equal(buildAllocationPlan(f.state, TODAY, { amount: undefined }).mode, 'idle');
  assert.equal(buildAllocationPlan(f.state, TODAY, {}).mode, 'idle');
});

// ---------------------------------------------------------------------------
// Sources (fromAccounts)
// ---------------------------------------------------------------------------

test('fromAccounts consume the idle sources in order across actions', () => {
  const f = setup();
  const cash = f.account({ type: 'cash', openingBalance: egp(5000) });
  const wallet = f.account({ type: 'wallet', openingBalance: egp(20000) });
  const bank = f.account({ type: 'bank', openingBalance: egp(30000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(plan.liquidity.idle.byAccount, [from(bank.id, egp(30000)), from(wallet.id, egp(13500))]);
  assert.deepEqual(plan.actions.map((a) => a.fromAccounts), [
    [from(bank.id, egp(21750))],
    [from(bank.id, egp(8250)), from(wallet.id, egp(13500))],
  ]);
  assert.ok(!plan.actions.some((a) => a.fromAccounts.some((s) => s.accountId === cash.id)));
});

test('fromAccounts always add up to each action and never exceed a source', () => {
  const f = setup();
  withFullEmergency(f);
  f.goal({ name: 'عمرة', targetAmount: egp(30000), targetDate: '2027-09-01', priority: 1 });
  f.account({ type: 'cash', openingBalance: egp(17777.77) });
  f.account({ type: 'wallet', openingBalance: egp(23456.78) });
  f.account({ type: 'bank', openingBalance: egp(41234.56) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.ok(plan.actions.length > 3);
  for (const a of plan.actions) assert.equal(sumOf(a.fromAccounts), a.amount, a.id);
  const used = new Map();
  for (const a of plan.actions) for (const s of a.fromAccounts) used.set(s.accountId, (used.get(s.accountId) || 0) + s.amount);
  for (const src of plan.liquidity.idle.byAccount) assert.ok((used.get(src.accountId) || 0) <= src.amount);
  assert.equal([...used.values()].reduce((s, v) => s + v, 0), plan.summary.allocated);
});

// ---------------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------------

test('noncompliant holdings still held are flagged by name', () => {
  const f = setup();
  f.account({ type: 'bank', openingBalance: egp(30000) });
  f.holding({ name: 'سهم بنك تقليدي', assetClass: 'stock', shariaStatus: 'noncompliant', openingQuantity: 100, openingCost: egp(5000), openingDate: EARLY, price: egp(50) });
  f.holding({ name: 'تحت المراجعة', assetClass: 'other', openingQuantity: 1, openingCost: egp(100), openingDate: EARLY, price: egp(100) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(codes(plan), ['noncompliant_holdings']);
  assert.ok(plan.warnings[0].message.includes('سهم بنك تقليدي'));
  assert.ok(plan.warnings[0].message.includes('اخرج منها في أقرب فرصة'), 'exiting is required, not a precaution');
  assert.ok(plan.warnings[0].message.includes('غير متوافقة حسب قواعد ميزان'), 'the same wording as every other screen');
  assert.ok(!plan.warnings[0].message.includes('الأحوط'));
  assert.ok(!plan.warnings[0].message.includes('الأحوط'));
  assert.ok(plan.warnings[0].message.endsWith('ولا جنيه.'), plan.warnings[0].message);
  assert.ok(!plan.warnings[0].message.includes('تحت المراجعة'));
  assert.ok(!plan.actions.some((a) => a.assetClass === 'stock' || a.assetClass === 'other'));
});

test('a noncompliant holding that was sold is no longer flagged', () => {
  const f = setup();
  const bank = f.account({ type: 'bank', openingBalance: egp(30000) });
  const h = f.holding({ name: 'سهم قديم', assetClass: 'stock', shariaStatus: 'noncompliant', openingQuantity: 10, openingCost: egp(1000), openingDate: EARLY, price: egp(100) });
  f.tx({ type: 'sell', amount: egp(1000), accountId: bank.id, holdingId: h.id, quantity: 10, date: '2026-12-01' });
  assert.deepEqual(codes(buildAllocationPlan(f.state, TODAY)), []);
});

test('no_metal_price only when a gold (or silver) action exists and its price is missing', () => {
  const base = { metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: 0 } };
  const run = (settings) => {
    const f = setup({ ...base, ...settings });
    withFullEmergency(f);
    f.account({ type: 'bank', openingBalance: egp(11500 + 50000) });
    return buildAllocationPlan(f.state, TODAY);
  };
  const missing = run({});
  assert.ok(missing.actions.some((a) => a.assetClass === 'gold'));
  assert.deepEqual(codes(missing), ['no_metal_price']);
  assert.match(missing.warnings[0].message, /سعر الذهب/);
  assert.deepEqual(codes(run({ metalPrices: { gold24: 0, gold21: egp(5775), gold18: 0, silver: 0 } })), []);
  const both = run({ customAllocation: { gold: 50, silver: 50 } });
  assert.match(both.warnings[0].message, /سعر الذهب والفضة/);
  const silverOnly = run({ customAllocation: { gold: 50, silver: 50 }, metalPrices: { gold24: egp(6600), gold21: 0, gold18: 0, silver: 0 } });
  assert.deepEqual(codes(silverOnly), ['no_metal_price']);
  assert.match(silverOnly.warnings[0].message, /سعر الفضة/);
  // emergency-only plan: no metal involved
  const f = setup(base);
  f.account({ type: 'bank', openingBalance: egp(30000) });
  assert.deepEqual(codes(buildAllocationPlan(f.state, TODAY)), []);
});

// ---------------------------------------------------------------------------
// Purity, reuse, demo
// ---------------------------------------------------------------------------

test('pure and deterministic; returned lists are copies of the catalog', () => {
  const { f } = goalsFixture(11500 + 90000);
  f.holding({ assetClass: 'gold', openingQuantity: 5, openingCost: egp(20000), openingDate: EARLY, price: egp(5000) });
  const snapshot = JSON.stringify(f.state);
  deepFreeze(f.state);
  const a = buildAllocationPlan(f.state, TODAY);
  const b = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(f.state), snapshot);
  const before = ASSET_CLASSES[a.actions[0].assetClass].examples.length;
  a.actions[0].vehicles.push('x');
  a.actions[0].conditions.push('y');
  assert.equal(ASSET_CLASSES[a.actions[0].assetClass].examples.length, before);
  assert.ok(!ASSET_CLASSES[a.actions[0].assetClass].conditions.includes('y'));
});

test('each action carries the verified sources of its conditions, aligned with them, as copies of the catalog', () => {
  const f = setup({ customAllocation: { gold: 1, sukuk: 1, equity_fund: 1 }, metalPrices: { gold24: egp(6600), gold21: 0, gold18: 0, silver: 0 } });
  withFullEmergency(f);
  f.account({ type: 'bank', openingBalance: egp(11500 + 30000) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.deepEqual(plan.actions.map((a) => a.assetClass).sort(), ['equity_fund', 'gold', 'sukuk']);
  for (const a of plan.actions) {
    const cls = ASSET_CLASSES[a.assetClass];
    assert.equal(a.conditionSourceIds.length, a.conditions.length, a.assetClass);
    assert.equal(a.conditionClaimIds.length, a.conditions.length, a.assetClass);
    assert.deepEqual(a.conditionSourceIds, cls.conditionSourceIds);
    assert.deepEqual(a.conditionClaimIds, cls.conditionClaimIds);
    a.conditionSourceIds.forEach((ids, i) => {
      assert.notEqual(ids, cls.conditionSourceIds[i], 'a fresh list, not the frozen catalog one');
      assert.equal(Object.isFrozen(ids), false);
    });
  }
  // the sukuk condition that cites AAOIFI SS 17 and the gold ones that cite IIFA 84 keep their sources
  const sukuk = plan.actions.find((a) => a.assetClass === 'sukuk');
  assert.deepEqual(sukuk.conditionSourceIds[2], ['aaoifi-ss17']);
  const gold = plan.actions.find((a) => a.assetClass === 'gold');
  assert.ok(gold.conditionSourceIds[0].includes('iifa-84'));
  assert.ok(gold.conditionSourceIds[2].includes('iifa-84'));
});

test('a precomputed liquidity can be reused', () => {
  const { f } = goalsFixture(11500 + 50000);
  const liquidity = computeLiquidity(f.state, TODAY);
  const reused = buildAllocationPlan(f.state, TODAY, { liquidity });
  assert.equal(reused.liquidity, liquidity);
  assert.deepEqual(reused, buildAllocationPlan(f.state, TODAY));
});

test('demo household: a sensible plan whose numbers add up', () => {
  const state = buildDemoState({ today: TODAY });
  const plan = buildAllocationPlan(state, TODAY);
  assert.equal(plan.mode, 'idle');
  assert.equal(plan.summary.currency, state.settings.currency);
  assert.equal(plan.available, plan.liquidity.idle.amount);
  assert.ok(plan.actions.length > 0);
  assert.equal(plan.actions[0].step, 'emergency'); // the demo emergency fund is only partly funded
  assert.equal(plan.summary.allocated, sumOf(plan.actions));
  assert.equal(plan.summary.leftover, plan.available - plan.summary.allocated);
  assert.ok(plan.summary.leftover >= 0 && plan.summary.leftover < state.settings.minActionAmount * 3);
  for (const a of plan.actions) {
    assert.equal(sumOf(a.fromAccounts, 'amountBase'), a.amount);
    assert.ok(a.fromAccounts.every((f) => f.amount > 0 && f.currency === state.accounts.find((x) => x.id === f.accountId).currency));
    assert.equal(a.amount % state.settings.roundingStep, 0);
    assert.ok(a.amount >= state.settings.minActionAmount);
    assert.ok(typeof a.reason === 'string' && a.reason.length > 10);
  }
  const steps = plan.actions.map((a) => a.step);
  assert.deepEqual(steps, [...steps].sort((x, y) => ['emergency', 'goal', 'long'].indexOf(x) - ['emergency', 'goal', 'long'].indexOf(y)));
});

// ---------------------------------------------------------------------------
// Currencies (SPEC §13.4): the plan is in the base currency; sources keep their own currency
// ---------------------------------------------------------------------------

/** Base SAR: spending estimate 3,000 SAR (operating target 3,450 SAR), 14.33 EGP per riyal on TODAY. */
const riyalBase = () => fixture({
  today: TODAY, settings: { currency: 'SAR', fxRates: sarRates(), estimatedMonthlyExpenses: sar(3000) },
});

/** What the actions take from each source account: Map accountId -> { native, base }. */
function takenBySource(plan) {
  const taken = new Map();
  for (const a of plan.actions) {
    for (const r of a.fromAccounts) {
      const t = taken.get(r.accountId) || { native: 0, base: 0 };
      taken.set(r.accountId, { native: t.native + r.amount, base: t.base + r.amountBase });
    }
  }
  return taken;
}

test('currencies: one action funded from an EGP account and an SAR one, each row in its own currency', () => {
  const f = setup({ fxRates: sarRates() }); // 14.33 EGP per riyal on TODAY
  const bank = f.account({ type: 'bank', currency: 'EGP', openingBalance: egp(30000), openingDate: EARLY });
  const riyal = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(2000), openingDate: EARLY }); // 28,660 EGP
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.summary.currency, 'EGP');
  assert.equal(plan.available, egp(47160)); // 30,000 + 28,660 - 11,500
  const riyals = { accountId: riyal.id, currency: 'SAR', amount: sar(1197.49), amountBase: egp(17160) }; // 17,160 / 14.33
  assert.deepEqual(plan.liquidity.idle.byAccount, [from(bank.id, egp(30000)), riyals]);
  // the emergency fund is empty: all of it goes there, half and half; the second action empties the bank first
  assert.deepEqual(plan.actions.map((a) => [a.id, a.amount, a.fromAccounts]), [
    ['emergency:islamic_savings', egp(23580), [from(bank.id, egp(23580))]],
    ['emergency:money_market', egp(23580), [from(bank.id, egp(6420)), riyals]],
  ]);
  assert.equal(plan.summary.leftover, 0);
});

test('currencies: a piece worth less than half a halala is not listed; riyals never go above what is idle', () => {
  const f = setup({ fxRates: [{ date: '2026-01-01', currency: 'SAR', rate: 14 }] });
  withFullEmergency(f);
  const goal = f.goal({ name: 'جهاز العروسة', targetAmount: egp(60000), targetDate: '2027-06-09', priority: 1 });
  const bank = f.account({ type: 'bank', currency: 'EGP', openingBalance: egp(35999.95), openingDate: EARLY });
  const riyal = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(2535.72), openingDate: EARLY }); // 35,500.08 EGP
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.available, egp(60000) + 3);
  // idle: all of the bank, then 24,000.08 EGP of riyals: 24,000.08 / 14 = 1,714.2914 SAR
  assert.deepEqual(plan.liquidity.idle.byAccount, [
    from(bank.id, egp(35999.95)),
    { accountId: riyal.id, currency: 'SAR', amount: sar(1714.29), amountBase: egp(24000) + 8 },
  ]);
  // short goal, money market 60% / islamic savings 40%. The money market action takes the whole bank and then
  // 5 piasters of riyals (0.36 halala: nothing to move, not listed); the islamic savings action takes 1,714.29 SAR,
  // exactly the idle riyals in all
  assert.deepEqual(plan.actions.map((a) => [a.id, a.amount, a.fromAccounts]), [
    [`goal:${goal.id}:money_market`, egp(36000), [from(bank.id, egp(35999.95))]],
    [`goal:${goal.id}:islamic_savings`, egp(24000), [
      { accountId: riyal.id, currency: 'SAR', amount: sar(1714.29), amountBase: egp(24000) },
    ]],
  ]);
  assert.equal(plan.summary.leftover, 3);
});

test('currencies: over many actions each source gives at most its idle amount, and all of it once used up', () => {
  const f = setup({ fxRates: sarRates() });
  withFullEmergency(f);
  f.goal({ name: 'جهاز العروسة', targetAmount: egp(24000), targetDate: '2027-06-09', priority: 2 });
  f.goal({ name: 'دفعة شقة', targetAmount: egp(30000), targetDate: '2028-12-09', priority: 1 });
  f.goal({ name: 'تعليم الأولاد', targetAmount: egp(100000), targetDate: '2031-12-09', priority: 3 });
  f.account({ type: 'bank', currency: 'EGP', openingBalance: egp(41234.56), openingDate: EARLY });
  f.account({ type: 'wallet', currency: 'SAR', openingBalance: sar(2500), openingDate: EARLY });
  f.account({ type: 'cash', currency: 'SAR', openingBalance: sar(1000.01), openingDate: EARLY });
  const plan = buildAllocationPlan(f.state, TODAY);
  const idle = plan.liquidity.idle.byAccount;
  assert.deepEqual(idle.map((s) => s.currency), ['EGP', 'SAR', 'SAR']);
  assert.ok(plan.actions.length >= 6, `${plan.actions.length} actions`);
  const accounts = new Map(f.state.accounts.map((a) => [a.id, a]));
  for (const a of plan.actions) {
    const base = sumOf(a.fromAccounts, 'amountBase');
    // funded to within one halala (14.33 piasters)
    assert.ok(base <= a.amount && a.amount - base < 15, `${a.id}: ${base} of ${a.amount}`);
    for (const r of a.fromAccounts) {
      assert.ok(Number.isInteger(r.amount) && r.amount > 0, `${a.id}: ${r.amount}`);
      assert.equal(r.currency, accounts.get(r.accountId).currency);
    }
  }
  const taken = takenBySource(plan);
  for (const s of idle) {
    const t = taken.get(s.accountId) || { native: 0, base: 0 };
    assert.ok(t.native <= s.amount && t.base <= s.amountBase, `${s.accountId}: ${t.native} of ${s.amount}`);
    if (t.base === s.amountBase) assert.equal(t.native, s.amount, s.accountId);
  }
  // the bank and the riyal wallet are used up; the riyal cash only in part (the plan leaves a little over)
  assert.deepEqual(idle.slice(0, 2).map((s) => taken.get(s.accountId).native), idle.slice(0, 2).map((s) => s.amount));
  assert.ok(taken.get(idle[2].accountId).native < idle[2].amount);
  assert.ok(plan.summary.leftover > 0);
});

test('currencies: base SAR — the summary, the deficit warning and the noncompliant note are in riyals', () => {
  const f = riyalBase();
  f.account({ type: 'bank', currency: 'EGP', openingBalance: egp(30000), openingDate: EARLY }); // 2,093.51 SAR
  f.account({ type: 'cash', openingBalance: sar(1000), openingDate: EARLY });
  f.holding({ name: 'سهم بنك تقليدي', assetClass: 'stock', shariaStatus: 'noncompliant', openingQuantity: 10, openingCost: sar(500), openingDate: EARLY, price: sar(50) });
  const plan = buildAllocationPlan(f.state, TODAY);
  assert.equal(plan.summary.currency, 'SAR');
  assert.equal(plan.liquidity.deficit, sar(356.49)); // 3,450 - 3,093.51 SAR
  assert.deepEqual(codes(plan), ['deficit', 'noncompliant_holdings']);
  assert.ok(plan.warnings[0].message.includes('356.49') && plan.warnings[0].message.includes('ر.س'), plan.warnings[0].message);
  assert.ok(plan.warnings[1].message.endsWith('ولا ريال.'), plan.warnings[1].message);
  assert.deepEqual(plan.actions, []);
});

test('currencies: with every account in the base currency the plan is the same, whatever the base', () => {
  const run = (currency) => {
    const f = fixture({ today: TODAY, settings: { currency, fxRates: sarRates(), estimatedMonthlyExpenses: 1000000 } });
    f.account({ type: 'savings', openingBalance: 2000000, openingDate: EARLY });
    f.goal({ name: 'دفعة شقة', targetAmount: 3000000, targetDate: '2028-12-09', priority: 1 });
    f.account({ type: 'bank', openingBalance: 9000000, openingDate: EARLY });
    f.account({ type: 'cash', openingBalance: 123456, openingDate: EARLY });
    return buildAllocationPlan(f.state, TODAY);
  };
  const inEgp = run('EGP');
  const inSar = run('SAR');
  assert.equal(inSar.summary.currency, 'SAR');
  assert.ok(inSar.actions.length > 3, `${inSar.actions.length} actions`);
  assert.ok(inSar.actions.every((a) => a.fromAccounts.every((r) => r.currency === 'SAR' && r.amountBase === r.amount)));
  assert.equal(JSON.stringify(inSar).replaceAll('"SAR"', '"EGP"'), JSON.stringify(inEgp));
});
