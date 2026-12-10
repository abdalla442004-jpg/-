import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { ASSET_CLASSES, DEFAULT_SETTINGS, RISK_PROFILES } from '../../src/core/constants.js';
import { diffDays } from '../../src/core/dates.js';
import {
  targetAllocation, expectedReturnFor, xirr, computePortfolio,
} from '../../src/domain/portfolio.js';
import { rebalancePlan } from '../../src/domain/rebalance.js';
import { migrate } from '../../src/core/schema.js';
import { readFileSync } from 'node:fs';

const near = (actual, expected, eps = 1e-9, msg = '') => {
  assert.ok(actual !== null && Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`);
};

const sumValues = (obj) => Object.values(obj).reduce((s, v) => s + v, 0);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** NPV of dated flows at an annual rate (days / 365), to check that a rate really is a root. */
function npvAt(flows, rate) {
  const first = flows.map((f) => f.date).sort()[0];
  return flows.reduce((s, f) => s + f.amount / (1 + rate) ** (diffDays(first, f.date) / 365), 0);
}

// ---------------------------------------------------------------------------
// targetAllocation / expectedReturnFor
// ---------------------------------------------------------------------------

test('targetAllocation uses the risk profile, normalized to 100', () => {
  assert.deepEqual(targetAllocation(DEFAULT_SETTINGS), RISK_PROFILES.balanced.allocation);
  assert.deepEqual(targetAllocation({ ...DEFAULT_SETTINGS, riskProfile: 'growth' }), RISK_PROFILES.growth.allocation);
  assert.deepEqual(targetAllocation({ riskProfile: 'conservative' }), RISK_PROFILES.conservative.allocation);
  for (const key of Object.keys(RISK_PROFILES)) near(sumValues(targetAllocation({ riskProfile: key })), 100);
});

test('targetAllocation falls back to the balanced profile for unknown or missing settings', () => {
  assert.deepEqual(targetAllocation({ riskProfile: 'yolo' }), RISK_PROFILES.balanced.allocation);
  assert.deepEqual(targetAllocation({ riskProfile: 'toString' }), RISK_PROFILES.balanced.allocation);
  assert.deepEqual(targetAllocation(undefined), RISK_PROFILES.balanced.allocation);
  assert.deepEqual(targetAllocation(null), RISK_PROFILES.balanced.allocation);
});

test('targetAllocation: a valid custom allocation wins and is normalized', () => {
  const t = targetAllocation({ riskProfile: 'growth', customAllocation: { gold: 1, equity_fund: 3 } });
  assert.deepEqual(t, { gold: 25, equity_fund: 75 });
  const odd = targetAllocation({ customAllocation: { gold: 1, sukuk: 1, money_market: 1 } });
  near(sumValues(odd), 100);
  near(odd.gold, 100 / 3);
});

test('targetAllocation ignores invalid custom entries and non-compliant classes', () => {
  // 'other' has Sharia status 'review': never part of a recommended allocation.
  const t = targetAllocation({
    customAllocation: { gold: 30, other: 50, crypto: 20, sukuk: -5, equity_fund: 'x', money_market: Number.NaN },
  });
  assert.deepEqual(t, { gold: 100 });
  // nothing usable -> the risk profile
  const fallback = [{ gold: 0 }, { other: 100 }, [], 'gold', 42, {}];
  for (const customAllocation of fallback) {
    assert.deepEqual(targetAllocation({ riskProfile: 'conservative', customAllocation }), RISK_PROFILES.conservative.allocation);
  }
});

test('targetAllocation returns a fresh object (constants stay untouched)', () => {
  const t = targetAllocation(DEFAULT_SETTINGS);
  t.gold = 99;
  assert.equal(RISK_PROFILES.balanced.allocation.gold, 20);
  assert.equal(targetAllocation(DEFAULT_SETTINGS).gold, 20);
});

test('expectedReturnFor: holding override, then settings, then the class default', () => {
  const settings = { ...DEFAULT_SETTINGS, expectedReturns: { ...DEFAULT_SETTINGS.expectedReturns, gold: 15 } };
  assert.equal(expectedReturnFor('gold', DEFAULT_SETTINGS), ASSET_CLASSES.gold.expectedReturn);
  assert.equal(expectedReturnFor('gold', settings), 15);
  assert.equal(expectedReturnFor('gold', settings, { expectedReturnPct: 9 }), 9);
  assert.equal(expectedReturnFor('gold', settings, { expectedReturnPct: 0 }), 0, '0% is a real override');
  assert.equal(expectedReturnFor('gold', settings, { expectedReturnPct: null }), 15);
  assert.equal(expectedReturnFor('gold', {}), 12, 'no settings value -> class default');
  assert.equal(expectedReturnFor('gold', { expectedReturns: { gold: 'abc' } }), 12, 'non-numeric settings ignored');
  assert.equal(expectedReturnFor('money_market', undefined), 17);
  assert.equal(expectedReturnFor('crypto', {}), 0, 'unknown class');
});

test('expectedReturnFor: foreign currency has no return of its own, whatever an older copy saved in settings', () => {
  // the published v1 state saved 6 for foreign currency (the old default); migrate keeps saved values
  const v1 = JSON.parse(readFileSync(new URL('../fixtures/published-v1/state-v1.json', import.meta.url), 'utf8'));
  assert.equal(v1.settings.expectedReturns.foreign_currency, 6);
  const { settings } = migrate(v1);
  assert.equal(settings.expectedReturns.foreign_currency, 6, 'the saved value is still there');
  assert.equal(ASSET_CLASSES.foreign_currency.fixedReturn, true);
  assert.equal(expectedReturnFor('foreign_currency', settings), 0, 'a fixed 0, not the stale 6');
  assert.equal(expectedReturnFor('foreign_currency', { expectedReturns: { foreign_currency: 9 } }), 0);
  assert.equal(expectedReturnFor('foreign_currency', settings, { expectedReturnPct: 3 }), 3, 'a holding\'s own value still wins');
  // every other class keeps the user's setting
  assert.equal(expectedReturnFor('sukuk', { ...settings, expectedReturns: { ...settings.expectedReturns, sukuk: 12 } }), 12);
  assert.deepEqual(Object.keys(ASSET_CLASSES).filter((k) => ASSET_CLASSES[k].fixedReturn), ['foreign_currency']);
});

// ---------------------------------------------------------------------------
// xirr
// ---------------------------------------------------------------------------

test('xirr: one year +10% and -10%', () => {
  near(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }]), 0.1);
  near(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 900 }]), -0.1);
  // two years: 1000 -> 1210 is 10% a year (730 days / 365)
  near(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2027-01-01', amount: 1210 }]), 0.1, 1e-9);
});

test('xirr: multi-flow reference value (Excel XIRR documentation example)', () => {
  const flows = [
    { date: '2008-01-01', amount: -10000 },
    { date: '2008-03-01', amount: 2750 },
    { date: '2008-10-30', amount: 4250 },
    { date: '2009-02-15', amount: 3250 },
    { date: '2009-04-01', amount: 2750 },
  ];
  near(xirr(flows), 0.373362535, 1e-8);
  // input order does not matter
  near(xirr([...flows].reverse()), 0.373362535, 1e-8);
  // the guess does not matter either (bisection takes over when Newton fails)
  for (const guess of [-0.99, -0.5, 0, 5, 50, 1e6, Number.NaN]) near(xirr(flows, guess), 0.373362535, 1e-8, `guess ${guess}`);
});

test('xirr: loss with several contributions', () => {
  const flows = [
    { date: '2025-01-01', amount: -5000 },
    { date: '2025-04-01', amount: -5000 },
    { date: '2025-10-01', amount: 1000 },
    { date: '2026-01-01', amount: 7000 },
  ];
  const r = xirr(flows);
  assert.ok(r < 0 && r > -0.5, `loss rate ${r}`);
  assert.ok(Math.abs(npvAt(flows, r)) < 1e-6);
  // near-total loss stays above -100%
  const wipe = xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1 }]);
  assert.ok(wipe > -1 && wipe < -0.99);
});

test('xirr returns null without a sign change, within one day, or without a root', () => {
  assert.equal(xirr([]), null);
  assert.equal(xirr(null), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: -100 }]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: 1000 }, { date: '2026-01-01', amount: 100 }]), null);
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2025-01-01', amount: 1100 }]), null, 'same day');
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 0 }]), null, 'zero flows ignored');
  // -100, +50, -100 a year apart: NPV < 0 for every rate, so there is no IRR
  assert.equal(xirr([
    { date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 50 }, { date: '2027-01-01', amount: -100 },
  ]), null);
});

test('xirr ignores malformed entries', () => {
  const r = xirr([
    { date: '2025-01-01', amount: -1000 },
    { date: 'not-a-date', amount: 5 },
    { date: '2025-06-01', amount: Number.NaN },
    null,
    { date: '2026-01-01', amount: 1100 },
  ]);
  near(r, 0.1);
});

// ---------------------------------------------------------------------------
// computePortfolio
// ---------------------------------------------------------------------------

function portfolioFixture() {
  const f = fixture({ today: '2026-12-09', settings: { metalPrices: { gold24: 0, gold21: egp(5000), gold18: 0, silver: 0 } } });
  const bank = f.account({ type: 'bank', openingBalance: egp(1000000), openingDate: '2025-01-01' });
  const gold = f.holding({
    name: 'ذهب 21', assetClass: 'gold', karat: 21, priceSource: 'gold21',
    openingQuantity: 10, openingCost: egp(40000), openingDate: '2025-12-09',
  });
  const fund = f.holding({ name: 'صندوق أسهم', assetClass: 'equity_fund', price: egp(12), expectedReturnPct: 20 });
  f.tx({ type: 'buy', amount: egp(10000), accountId: bank.id, holdingId: fund.id, quantity: 1000, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(6000), accountId: bank.id, holdingId: fund.id, quantity: 500, date: '2026-06-01' });
  f.tx({ type: 'profit', amount: egp(200), accountId: bank.id, holdingId: fund.id, date: '2026-09-01' });
  return { f, bank, gold, fund };
}

test('computePortfolio on an empty state', () => {
  const f = fixture();
  const p = computePortfolio(f.state, f.today);
  assert.deepEqual(p.items, []);
  assert.equal(p.totals.value, 0);
  assert.equal(p.totals.totalReturnPct, 0);
  assert.equal(p.totals.xirrPct, null);
  assert.equal(p.totals.weightedExpectedReturnPct, 0);
  assert.deepEqual(p.byClass, []);
  assert.deepEqual(p.byBucket, { emergency: 0, goal: 0, long: 0 });
  assert.equal(p.longTerm.value, 0);
  assert.deepEqual(p.longTerm.target, RISK_PROFILES.balanced.allocation);
  assert.equal(p.longTerm.drift.length, Object.keys(RISK_PROFILES.balanced.allocation).length);
  assert.ok(p.longTerm.drift.every((d) => d.currentPct === 0 && d.diffAmount === 0));
  assert.equal(p.longTerm.needsRebalance, false, 'nothing to rebalance with no money');
  assert.deepEqual(p.maturities, []);
  assert.deepEqual(p.noncompliant, []);
  assert.deepEqual(p.review, []);
});

test('computePortfolio: per-holding returns, XIRR and expected income', () => {
  const { f, gold, fund } = portfolioFixture();
  const p = computePortfolio(f.state, f.today);
  assert.deepEqual(p.items.map((it) => it.holding.id), [gold.id, fund.id], 'largest value first');

  const g = p.items[0];
  assert.equal(g.value, egp(50000));
  assert.equal(g.costBasis, egp(40000));
  assert.equal(g.unrealizedGain, egp(10000));
  near(g.unrealizedPct, 25);
  assert.equal(g.realizedGain, 0);
  assert.equal(g.income, 0);
  assert.equal(g.totalReturn, egp(10000));
  near(g.totalReturnPct, 25);
  near(g.xirrPct, 25, 1e-6, 'held exactly 365 days');
  assert.equal(g.expectedReturnPct, 12);
  assert.equal(g.expectedAnnualIncome, egp(6000));
  assert.equal(g.bucket, 'long');
  assert.equal(g.cls, ASSET_CLASSES.gold);
  assert.equal(g.assetClass, 'gold');
  assert.equal(g.daysToMaturity, null);

  const e = p.items[1];
  assert.equal(e.position.quantity, 500);
  assert.equal(e.value, egp(6000));
  assert.equal(e.costBasis, egp(5000));
  assert.equal(e.unrealizedGain, egp(1000));
  near(e.unrealizedPct, 20);
  assert.equal(e.realizedGain, egp(1000));
  assert.equal(e.income, egp(200));
  assert.equal(e.totalReturn, egp(2200));
  near(e.totalReturnPct, 22, 1e-9, 'total return / invested (10,000)');
  assert.equal(e.expectedReturnPct, 20, 'holding override');
  assert.equal(e.expectedAnnualIncome, egp(1200));
  const flows = [
    { date: '2026-01-01', amount: -egp(10000) }, { date: '2026-06-01', amount: egp(6000) },
    { date: '2026-09-01', amount: egp(200) }, { date: '2026-12-09', amount: egp(6000) },
  ];
  near(e.xirrPct, xirr(flows) * 100, 1e-9);
  assert.ok(Math.abs(npvAt(flows, e.xirrPct / 100)) < 1);
});

test('computePortfolio: totals, weights and weighted expected return', () => {
  const { f } = portfolioFixture();
  const { totals, items } = computePortfolio(f.state, f.today);
  assert.equal(totals.value, egp(56000));
  assert.equal(totals.costBasis, egp(45000));
  assert.equal(totals.invested, egp(50000));
  assert.equal(totals.unrealizedGain, egp(11000));
  assert.equal(totals.realizedGain, egp(1000));
  assert.equal(totals.income, egp(200));
  assert.equal(totals.totalReturn, egp(12200));
  near(totals.totalReturnPct, 24.4);
  assert.equal(totals.expectedAnnualIncome, egp(7200));
  near(totals.weightedExpectedReturnPct, (50000 * 12 + 6000 * 20) / 56000);
  near(items.reduce((s, it) => s + it.weightPct, 0), 100);
  near(items[0].weightPct, (50000 / 56000) * 100);
  const flows = [
    { date: '2025-12-09', amount: -egp(40000) }, { date: '2026-01-01', amount: -egp(10000) },
    { date: '2026-06-01', amount: egp(6000) }, { date: '2026-09-01', amount: egp(200) },
    { date: '2026-12-09', amount: egp(56000) },
  ];
  near(totals.xirrPct, xirr(flows) * 100, 1e-9);
});

test('computePortfolio: archived holdings show only while still held; exited ones stay until archived', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2025-01-01' });
  const archivedEmpty = f.holding({ name: 'قديم', assetClass: 'sukuk', price: egp(10), archived: true });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: archivedEmpty.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(1100), accountId: bank.id, holdingId: archivedEmpty.id, quantity: 100, date: '2026-03-01' });
  const archivedHeld = f.holding({
    name: 'مؤرشف لكن موجود', assetClass: 'gold', price: egp(100), archived: true,
    openingQuantity: 5, openingCost: egp(400), openingDate: '2026-01-01',
  });
  const exited = f.holding({ name: 'تم بيعه', assetClass: 'equity_fund', price: egp(10) });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: exited.id, quantity: 100, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(1200), accountId: bank.id, holdingId: exited.id, quantity: 100, date: '2026-07-01' });

  const p = computePortfolio(f.state, f.today);
  const ids = p.items.map((it) => it.holding.id);
  assert.ok(!ids.includes(archivedEmpty.id));
  assert.deepEqual(ids, [archivedHeld.id, exited.id]);
  const ex = p.items[1];
  assert.equal(ex.value, 0);
  assert.equal(ex.weightPct, 0);
  assert.equal(ex.realizedGain, egp(200));
  near(ex.totalReturnPct, 20);
  assert.ok(ex.xirrPct > 0, 'exited position still has a return');
  assert.equal(p.totals.realizedGain, egp(200), 'archived & exited holdings are out of the totals');
});

test('computePortfolio: byClass (desc) and byBucket', () => {
  const f = fixture({ settings: { metalPrices: { gold24: 0, gold21: egp(5000), gold18: 0, silver: 0 } } });
  const goal = f.goal({ name: 'عمرة', targetAmount: egp(80000), targetDate: '2027-10-01' });
  f.holding({ assetClass: 'gold', priceSource: 'gold21', openingQuantity: 2, openingCost: egp(9000), openingDate: '2026-01-01' });
  f.holding({ assetClass: 'gold', priceSource: 'gold21', openingQuantity: 1, openingCost: egp(4000), openingDate: '2026-01-01', goalId: goal.id });
  f.holding({ assetClass: 'money_market', price: egp(10), openingQuantity: 3000, openingCost: egp(30000), openingDate: '2026-01-01', bucket: 'emergency' });
  f.holding({ assetClass: 'sukuk', price: egp(100), openingQuantity: 50, openingCost: egp(5000), openingDate: '2026-01-01' });
  const p = computePortfolio(f.state, f.today);
  assert.deepEqual(p.byClass.map((c) => [c.assetClass, c.value]), [
    ['money_market', egp(30000)], ['gold', egp(15000)], ['sukuk', egp(5000)],
  ]);
  assert.equal(p.byClass[1].label, ASSET_CLASSES.gold.short);
  assert.equal(p.byClass[1].color, ASSET_CLASSES.gold.color);
  near(p.byClass[0].pct, 60);
  near(p.byClass.reduce((s, c) => s + c.pct, 0), 100);
  assert.deepEqual(p.byBucket, { emergency: egp(30000), goal: egp(5000), long: egp(15000) });
});

test('computePortfolio: long-term drift uses only long-bucket holdings', () => {
  const f = fixture({ settings: { customAllocation: { gold: 50, equity_fund: 50 } } });
  f.holding({ assetClass: 'gold', price: egp(100), openingQuantity: 50, openingCost: egp(5000), openingDate: '2026-01-01' });
  f.holding({ assetClass: 'equity_fund', price: egp(10), openingQuantity: 300, openingCost: egp(3000), openingDate: '2026-01-01' });
  f.holding({ assetClass: 'sukuk', price: egp(100), openingQuantity: 20, openingCost: egp(2000), openingDate: '2026-01-01' });
  // emergency and goal money never counts toward the long-term allocation
  f.holding({ assetClass: 'money_market', price: egp(10), openingQuantity: 9000, openingCost: egp(90000), openingDate: '2026-01-01', bucket: 'emergency' });
  const umra = f.goal({ name: 'عمرة' });
  f.holding({ assetClass: 'gold', price: egp(100), openingQuantity: 100, openingCost: egp(10000), openingDate: '2026-01-01', goalId: umra.id });

  const { longTerm } = computePortfolio(f.state, f.today);
  assert.equal(longTerm.value, egp(10000));
  assert.deepEqual(longTerm.byClass, { gold: egp(5000), equity_fund: egp(3000), sukuk: egp(2000) });
  assert.deepEqual(longTerm.target, { gold: 50, equity_fund: 50 });
  assert.deepEqual(longTerm.drift.map((d) => d.assetClass), ['gold', 'equity_fund', 'sukuk']);
  const [gold, eq, sukuk] = longTerm.drift;
  near(gold.currentPct, 50);
  near(gold.diffPct, 0);
  assert.equal(gold.diffAmount, 0);
  near(eq.currentPct, 30);
  near(eq.diffPct, -20, 1e-9, 'underweight is negative');
  assert.equal(eq.diffAmount, egp(2000), 'amount to add to reach the target');
  assert.equal(sukuk.targetPct, 0);
  near(sukuk.diffPct, 20);
  assert.equal(sukuk.diffAmount, -egp(2000));
  assert.equal(sukuk.label, ASSET_CLASSES.sukuk.short);
  assert.equal(longTerm.drift.reduce((s, d) => s + d.diffAmount, 0), 0);
  near(longTerm.maxAbsDriftPct, 20);
  assert.equal(longTerm.needsRebalance, true);
});

test('computePortfolio: a holding linked to an archived goal is long-term money again', () => {
  const f = fixture();
  const done = f.goal({ name: 'عمرة', archived: true });
  f.holding({ assetClass: 'gold', price: egp(6000), openingQuantity: 10, openingCost: egp(50000), openingDate: '2026-01-01', goalId: done.id });
  const p = computePortfolio(f.state, f.today);
  assert.equal(p.items[0].bucket, 'long');
  assert.deepEqual(p.byBucket, { emergency: 0, goal: 0, long: egp(60000) });
  assert.equal(p.longTerm.value, egp(60000));
});

test('computePortfolio: rebalance only when drift is strictly above 5 points', () => {
  const build = (goldUnits, eqUnits) => {
    const f = fixture({ settings: { customAllocation: { gold: 50, equity_fund: 50 } } });
    f.holding({ assetClass: 'gold', price: egp(100), openingQuantity: goldUnits, openingCost: egp(100) * goldUnits, openingDate: '2026-01-01' });
    f.holding({ assetClass: 'equity_fund', price: egp(100), openingQuantity: eqUnits, openingCost: egp(100) * eqUnits, openingDate: '2026-01-01' });
    return computePortfolio(f.state, f.today).longTerm;
  };
  const atLimit = build(55, 45);
  near(atLimit.maxAbsDriftPct, 5);
  assert.equal(atLimit.needsRebalance, false);
  const above = build(56, 44);
  near(above.maxAbsDriftPct, 6);
  assert.equal(above.needsRebalance, true);
});

test('computePortfolio: maturities within 60 days or overdue while still held', () => {
  const f = fixture({ today: '2026-12-09' });
  const bank = f.account({ type: 'bank', openingBalance: egp(1000000), openingDate: '2025-01-01' });
  const dep = (name, maturityDate, extra = {}) => f.holding({
    name, assetClass: 'islamic_deposit', unit: 'egp', price: 100, maturityDate,
    openingQuantity: 10000, openingCost: egp(10000), openingDate: '2025-01-01', ...extra,
  });
  const in60 = dep('بعد 60 يوم', '2027-02-07');
  dep('بعد 61 يوم', '2027-02-08');
  const overdue = dep('استحقت', '2026-11-30');
  const today = dep('تستحق اليوم', '2026-12-09');
  dep('بدون تاريخ', null);
  const redeemed = f.holding({ name: 'اتصرفت', assetClass: 'islamic_deposit', unit: 'egp', price: 100, maturityDate: '2026-11-01' });
  f.tx({ type: 'buy', amount: egp(5000), accountId: bank.id, holdingId: redeemed.id, quantity: 5000, date: '2025-11-01' });
  f.tx({ type: 'sell', amount: egp(5000), accountId: bank.id, holdingId: redeemed.id, quantity: 5000, date: '2026-11-01' });
  const soonButSold = f.holding({ name: 'هتستحق بس اتباعت', assetClass: 'sukuk', price: egp(100), maturityDate: '2027-01-01' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: soonButSold.id, quantity: 10, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(1000), accountId: bank.id, holdingId: soonButSold.id, quantity: 10, date: '2026-02-01' });

  const p = computePortfolio(f.state, f.today);
  assert.deepEqual(p.maturities.map((m) => m.holding.id), [overdue.id, today.id, in60.id]);
  assert.deepEqual(p.maturities.map((m) => m.daysLeft), [-9, 0, 60]);
  assert.equal(p.maturities[2].maturityDate, '2027-02-07');
  assert.equal(p.maturities[2].value, egp(10000));
  const item = p.items.find((it) => it.holding.id === in60.id);
  assert.equal(item.daysToMaturity, 60);
});

test('computePortfolio: noncompliant and review lists contain only holdings still held', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000), openingDate: '2025-01-01' });
  const bad = f.holding({ name: 'سهم بنك تقليدي', assetClass: 'stock', price: egp(10), shariaStatus: 'noncompliant', openingQuantity: 10, openingCost: egp(80), openingDate: '2026-01-01' });
  const unsure = f.holding({ name: 'استثمار غامض', assetClass: 'other', price: egp(10), openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01' });
  const exitedBad = f.holding({ name: 'خرجت منه', assetClass: 'stock', price: egp(10), shariaStatus: 'noncompliant' });
  f.tx({ type: 'buy', amount: egp(100), accountId: bank.id, holdingId: exitedBad.id, quantity: 10, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(100), accountId: bank.id, holdingId: exitedBad.id, quantity: 10, date: '2026-02-01' });
  f.holding({ name: 'سليم', assetClass: 'sukuk', price: egp(10), openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01' });
  const p = computePortfolio(f.state, f.today);
  assert.deepEqual(p.noncompliant.map((it) => it.holding.id), [bad.id]);
  assert.deepEqual(p.review.map((it) => it.holding.id), [unsure.id], "class 'other' defaults to review");
  assert.ok(p.items.some((it) => it.holding.id === exitedBad.id), 'still listed in items');
});

test('computePortfolio respects asOf', () => {
  const { f, gold, fund } = portfolioFixture();
  const p = computePortfolio(f.state, '2025-12-31');
  const g = p.items.find((it) => it.holding.id === gold.id);
  const e = p.items.find((it) => it.holding.id === fund.id);
  assert.equal(g.value, egp(50000));
  assert.equal(e.value, 0, 'fund bought later');
  assert.equal(e.position.quantity, 0);
  assert.equal(g.xirrPct, null, 'only 22 days held: not annualized');
  assert.equal(p.totals.value, egp(50000));
  const mid = computePortfolio(f.state, '2026-03-01').items.find((it) => it.holding.id === fund.id);
  assert.equal(mid.position.quantity, 1000);
  assert.equal(mid.realizedGain, 0);
});

test('computePortfolio does not annualize periods shorter than 30 days', () => {
  const f = fixture({ today: '2026-12-09' });
  const bank = f.account({ type: 'bank', openingBalance: egp(10000), openingDate: '2025-01-01' });
  const h = f.holding({ assetClass: 'equity_fund', price: egp(10.1) });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: h.id, quantity: 100, date: '2026-12-07' });
  const recent = computePortfolio(f.state, f.today);
  assert.equal(recent.items[0].xirrPct, null);
  assert.equal(recent.totals.xirrPct, null);
  near(recent.items[0].totalReturnPct, 1, 1e-9, 'the simple return is still reported');
  const later = computePortfolio(f.state, '2027-01-06');
  assert.ok(later.items[0].xirrPct !== null, '30 days held');
});

test('a position worth exactly its cost reports an exact 0% a year, never a signed zero', () => {
  // the solver lands on ±1e-17 for a flat position, which the screen showed as "-0%" or "+0%"
  for (const openingDate of ['2025-03-01', '2026-01-01', '2026-06-01']) {
    const f = fixture({ today: '2026-12-10' });
    f.holding({
      assetClass: 'stock', unit: 'unit', openingQuantity: 1000, price: egp(70), openingCost: egp(70000), openingDate, priceDate: '2026-12-01',
    });
    const p = computePortfolio(f.state, f.today);
    assert.ok(Object.is(p.items[0].xirrPct, 0), `${openingDate}: ${p.items[0].xirrPct}`);
    assert.ok(Object.is(p.totals.xirrPct, 0), `${openingDate}: totals ${p.totals.xirrPct}`);
  }
  // a real move is untouched
  const f = fixture({ today: '2026-12-10' });
  f.holding({ assetClass: 'stock', unit: 'unit', openingQuantity: 1000, price: egp(77), openingCost: egp(70000), openingDate: '2025-12-10', priceDate: '2026-12-01' });
  near(computePortfolio(f.state, f.today).items[0].xirrPct, 10, 1e-6);
});

test('computePortfolio uses the class defaults for unknown asset classes', () => {
  const f = fixture();
  const h = f.holding({ name: 'شيء', assetClass: 'gold', price: egp(10), openingQuantity: 1, openingCost: egp(10), openingDate: '2026-01-01' });
  h.assetClass = 'crypto'; // e.g. an imported backup with a class this version does not know
  const p = computePortfolio(f.state, f.today);
  assert.equal(p.items[0].assetClass, 'other');
  assert.equal(p.items[0].cls, ASSET_CLASSES.other);
  assert.equal(p.byClass[0].assetClass, 'other');
});

test('computePortfolio does not mutate the state', () => {
  const { f } = portfolioFixture();
  f.state.settings.customAllocation = { gold: 60, sukuk: 40 };
  const before = JSON.stringify(f.state);
  deepFreeze(f.state);
  const p = computePortfolio(f.state, f.today);
  assert.equal(JSON.stringify(f.state), before);
  assert.equal(p.items.length, 2);
});

// ---------------------------------------------------------------------------
// Currencies (SPEC §13.4): native rows plus base figures; totals and allocation in base
// ---------------------------------------------------------------------------

/**
 * Base EGP with saved riyal rates (14 from Oct, 14.2 from Nov, 14.33 from 7 Dec): the EGP gold of portfolioFixture
 * plus a riyal equity fund bought at 14, paid a profit and half sold at 14.2, valued at 14.33 on asOf.
 */
function riyalPortfolio() {
  const f = fixture({
    today: '2026-12-09',
    settings: { fxRates: sarRates(), metalPrices: { gold24: 0, gold21: egp(5000), gold18: 0, silver: 0 } },
  });
  f.account({ type: 'bank', openingBalance: egp(1000000), openingDate: '2025-01-01' });
  const rajhi = f.account({ type: 'bank', name: 'الراجحي', currency: 'SAR', openingBalance: sar(50000), openingDate: '2025-01-01' });
  const gold = f.holding({
    name: 'ذهب 21', assetClass: 'gold', karat: 21, priceSource: 'gold21',
    openingQuantity: 10, openingCost: egp(40000), openingDate: '2025-12-09',
  });
  const fund = f.holding({ name: 'صندوق الراجحي', assetClass: 'equity_fund', currency: 'SAR', price: sar(12), expectedReturnPct: 20 });
  f.tx({ type: 'buy', amount: sar(10000), accountId: rajhi.id, holdingId: fund.id, quantity: 1000, date: '2026-10-05' }); // x 14
  f.tx({ type: 'profit', amount: sar(200), accountId: rajhi.id, holdingId: fund.id, date: '2026-11-05' }); // x 14.2
  f.tx({ type: 'sell', amount: sar(6000), accountId: rajhi.id, holdingId: fund.id, quantity: 500, date: '2026-11-20' }); // x 14.2
  return { f, gold, fund };
}

const baseFigures = (it) => [
  it.valueBase, it.costBasisBase, it.investedBase, it.unrealizedGainBase, it.realizedGainBase, it.incomeBase,
  it.totalReturnBase, it.totalReturnPctBase, it.xirrPctBase, it.expectedAnnualIncomeBase,
];
const nativeFigures = (it) => [
  it.value, it.costBasis, it.position.invested, it.unrealizedGain, it.realizedGain, it.income,
  it.totalReturn, it.totalReturnPct, it.xirrPct, it.expectedAnnualIncome,
];

test('single currency: every base figure equals the native one', () => {
  const { f } = portfolioFixture();
  const p = computePortfolio(f.state, f.today);
  assert.equal(p.currency, 'EGP');
  assert.equal(p.totals.currency, 'EGP');
  for (const it of p.items) {
    assert.equal(it.currency, 'EGP');
    assert.deepEqual(baseFigures(it), nativeFigures(it));
  }
});

test('a portfolio with an SAR fund: native figures plus base figures (value at asOf, flows at their dates)', () => {
  const { f, gold, fund } = riyalPortfolio();
  const p = computePortfolio(f.state, f.today);
  assert.equal(p.currency, 'EGP');
  // sorted by base value: 6,000 riyals = 85,980 EGP comes before 50,000 EGP of gold
  assert.deepEqual(p.items.map((it) => it.holding.id), [fund.id, gold.id]);
  const e = p.items[0];
  // native figures, in riyals
  assert.equal(e.currency, 'SAR');
  assert.equal(e.value, sar(6000));
  assert.equal(e.costBasis, sar(5000));
  assert.equal(e.unrealizedGain, sar(1000));
  near(e.unrealizedPct, 20);
  assert.equal(e.realizedGain, sar(1000));
  assert.equal(e.income, sar(200));
  assert.equal(e.totalReturn, sar(2200));
  near(e.totalReturnPct, 22);
  assert.equal(e.expectedAnnualIncome, sar(1200));
  // base figures: the value at the asOf rate (14.33) ...
  assert.equal(e.valueBase, egp(85980));
  assert.equal(e.valueBase, e.position.valueBase, 'the ledger value at asOf');
  // ... the cost at the rate of the buy (14): selling half takes half of the base cost
  assert.equal(e.investedBase, egp(140000));
  assert.equal(e.costBasisBase, egp(70000));
  assert.equal(e.unrealizedGainBase, egp(15980), '1,000 riyals of gain plus the riyal rising from 14 to 14.33');
  // the sale and the profit at the rate of their own date (14.2): 85,200 of proceeds - 70,000 of base cost
  assert.equal(e.realizedGainBase, egp(15200));
  assert.equal(e.incomeBase, egp(2840));
  assert.equal(e.totalReturnBase, egp(15980 + 15200 + 2840));
  near(e.totalReturnPctBase, (34020 / 140000) * 100);
  assert.equal(e.expectedAnnualIncomeBase, egp(17196));
  const native = [
    { date: '2026-10-05', amount: -sar(10000) }, { date: '2026-11-05', amount: sar(200) },
    { date: '2026-11-20', amount: sar(6000) }, { date: '2026-12-09', amount: sar(6000) },
  ];
  near(e.xirrPct, xirr(native) * 100, 1e-9);
  const inBase = [
    { date: '2026-10-05', amount: -egp(140000) }, { date: '2026-11-05', amount: egp(2840) },
    { date: '2026-11-20', amount: egp(85200) }, { date: '2026-12-09', amount: egp(85980) },
  ];
  near(e.xirrPctBase, xirr(inBase) * 100, 1e-9);
  assert.ok(e.xirrPctBase > e.xirrPct, 'the riyal rose against the pound: the currency effect is part of the return');

  // an EGP holding keeps its own figures as base figures
  const g = p.items[1];
  assert.equal(g.currency, 'EGP');
  assert.deepEqual(baseFigures(g), nativeFigures(g));
});

test('a portfolio with an SAR fund: totals, weights, classes, buckets and drift are in the base currency', () => {
  const { f } = riyalPortfolio();
  const p = computePortfolio(f.state, f.today);
  const { totals } = p;
  assert.equal(totals.currency, 'EGP');
  assert.equal(totals.value, egp(50000 + 85980));
  assert.equal(totals.costBasis, egp(40000 + 70000));
  assert.equal(totals.invested, egp(40000 + 140000));
  assert.equal(totals.unrealizedGain, egp(10000 + 15980));
  assert.equal(totals.realizedGain, egp(15200));
  assert.equal(totals.income, egp(2840));
  assert.equal(totals.totalReturn, egp(10000 + 34020));
  near(totals.totalReturnPct, (44020 / 180000) * 100);
  assert.equal(totals.expectedAnnualIncome, egp(6000 + 17196));
  near(totals.weightedExpectedReturnPct, (50000 * 12 + 85980 * 20) / 135980);
  // portfolio XIRR: every event converted at its own date, the base value at asOf
  const flows = [
    { date: '2025-12-09', amount: -egp(40000) }, { date: '2026-10-05', amount: -egp(140000) },
    { date: '2026-11-05', amount: egp(2840) }, { date: '2026-11-20', amount: egp(85200) },
    { date: '2026-12-09', amount: egp(135980) },
  ];
  near(totals.xirrPct, xirr(flows) * 100, 1e-9);

  near(p.items[0].weightPct, (85980 / 135980) * 100);
  near(p.items.reduce((s, it) => s + it.weightPct, 0), 100);
  assert.deepEqual(p.byClass.map((c) => [c.assetClass, c.value]), [['equity_fund', egp(85980)], ['gold', egp(50000)]]);
  near(p.byClass[0].pct, (85980 / 135980) * 100);
  assert.deepEqual(p.byBucket, { emergency: 0, goal: 0, long: egp(135980) });
  assert.equal(p.longTerm.value, egp(135980));
  assert.deepEqual(p.longTerm.byClass, { equity_fund: egp(85980), gold: egp(50000) });
  // balanced profile: 35% equity funds, 20% gold of 135,980
  const drift = (cls) => p.longTerm.drift.find((d) => d.assetClass === cls);
  assert.equal(drift('equity_fund').currentValue, egp(85980));
  near(drift('equity_fund').currentPct, (85980 / 135980) * 100);
  assert.equal(drift('equity_fund').diffAmount, -egp(38387));
  assert.equal(drift('gold').diffAmount, -egp(22804));
  assert.equal(drift('sukuk').diffAmount, egp(27196));
});

test('base SAR: an EGP holding is valued in riyals; riyal holdings keep their own figures', () => {
  const { f, gold, fund } = riyalPortfolio();
  f.state.settings.currency = 'SAR';
  const p = computePortfolio(f.state, f.today);
  assert.equal(p.currency, 'SAR');
  assert.equal(p.totals.currency, 'SAR');
  const e = p.items.find((it) => it.holding.id === fund.id);
  assert.deepEqual(baseFigures(e), nativeFigures(e));
  const g = p.items.find((it) => it.holding.id === gold.id);
  assert.equal(g.valueBase, Math.round(egp(50000) / 14.33), 'at the asOf rate');
  assert.equal(g.costBasisBase, Math.round(egp(40000) / 14), 'opening cost on 2025-12-09: the earliest saved rate');
  assert.equal(p.totals.value, sar(6000) + g.valueBase);
  assert.deepEqual(p.items.map((it) => it.holding.id), [fund.id, gold.id]);
});

test('maturities carry the holding currency and the base value; an opening cost converts at its own date', () => {
  const f = fixture({ today: '2026-12-09', settings: { fxRates: sarRates() } });
  const sukuk = f.holding({
    name: 'صكوك سيادية سعودية', assetClass: 'sukuk', currency: 'SAR', price: sar(1050), maturityDate: '2027-01-15',
    openingQuantity: 5, openingCost: sar(5000), openingDate: '2026-10-01',
  });
  const p = computePortfolio(f.state, f.today);
  const [it] = p.items;
  assert.equal(it.value, sar(5250));
  assert.equal(it.valueBase, egp(75232.5), '5,250 riyals x 14.33');
  assert.equal(it.costBasisBase, egp(70000), 'opening cost at the opening date rate (14)');
  assert.equal(it.investedBase, egp(70000));
  assert.equal(it.unrealizedGainBase, egp(5232.5));
  assert.deepEqual(p.maturities, [{
    holding: sukuk, maturityDate: '2027-01-15', daysLeft: 37, value: sar(5250), currency: 'SAR', valueBase: egp(75232.5),
  }]);
});

test('computePortfolio: the long-term figures use the rebalancing plan\'s holdings (exits left out, other classes never drift)', () => {
  const build = (extra) => {
    const f = fixture({ today: '2026-12-09' });
    const add = (assetClass, pounds, more = {}) => f.holding({
      assetClass, unit: 'unit', openingQuantity: 1000, price: egp(pounds / 1000), openingCost: egp(pounds), openingDate: '2026-01-01',
      priceDate: '2026-12-01', purificationPct: 0, ...more,
    });
    // the balanced profile exactly on target
    add('islamic_deposit', 200000); add('money_market', 50000); add('sukuk', 200000); add('gold', 200000);
    const kept = extra(add);
    return { f, kept, p: computePortfolio(f.state, f.today) };
  };
  // A: a compliant stock outside the target is counted in the value but never drifts
  const a = build((add) => { add('equity_fund', 350000); return add('stock', 70000, { name: 'سهم' }); });
  const lt = a.p.longTerm;
  assert.equal(lt.value, egp(1070000));
  assert.equal(lt.byClass.stock, egp(70000));
  const stock = lt.drift.find((d) => d.assetClass === 'stock');
  assert.equal(stock.inTarget, false);
  near(stock.currentPct, 700 / 107, 1e-9);
  assert.ok(lt.drift.filter((d) => d.assetClass !== 'stock').every((d) => d.inTarget));
  near(lt.maxAbsDriftPct, 35 - 35000 / 1070, 1e-9, 'the largest drift among the target classes');
  assert.equal(lt.needsRebalance, false);
  assert.deepEqual(lt.excluded.noncompliant, []);
  assert.deepEqual(lt.excluded.nonTarget.map((x) => [x.assetClass, x.label, x.value]), [['stock', 'أسهم', egp(70000)]]);
  const planA = rebalancePlan(a.f.state, a.f.today, { portfolio: a.p });
  assert.deepEqual(planA.before.outsideBand, []);
  assert.equal(planA.before.maxAbsDriftPct, lt.maxAbsDriftPct, 'the same drift the dashboard and the plan screen show');

  // B: equity held only through a non-compliant fund: it is to be exited, so equity is missing from the target
  const b = build((add) => add('equity_fund', 350000, { name: 'صندوق أسهم تقليدي', shariaStatus: 'noncompliant' }));
  const ltB = b.p.longTerm;
  assert.equal(ltB.value, egp(650000), 'the exit is left out of the long-term value');
  assert.equal(ltB.byClass.equity_fund, undefined);
  assert.deepEqual(ltB.excluded.noncompliant, [{ holdingId: b.kept.id, name: 'صندوق أسهم تقليدي', assetClass: 'equity_fund', valueBase: egp(350000) }]);
  near(ltB.drift.find((d) => d.assetClass === 'equity_fund').diffPct, -35);
  assert.equal(ltB.needsRebalance, true);
  const planB = rebalancePlan(b.f.state, b.f.today, { portfolio: b.p });
  assert.ok(planB.before.outsideBand.includes('equity_fund'));
  assert.equal(planB.before.maxAbsDriftPct, ltB.maxAbsDriftPct);
});
