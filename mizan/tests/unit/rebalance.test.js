import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar } from './_helpers.js';
import { TODAY, addR, addF, moneyHolding, deepFreeze, OPENED } from './_investFixtures.js';
import {
  usesCustomAllocation, rebalancePlan, contributionPlan, concentrationChecks,
} from '../../src/domain/rebalance.js';
import { computeGoals } from '../../src/domain/goals.js';
import { computePortfolio } from '../../src/domain/portfolio.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { SOURCES, CLAIMS } from '../../src/core/sources.js';
import { ASSET_CLASSES } from '../../src/core/constants.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const amounts = (list) => list.map((x) => [x.assetClass, x.amount]);
const row = (rows, cls) => rows.find((r) => r.assetClass === cls);
const codes = (plan) => plan.notes.map((n) => n.code);
const near = (actual, expected, msg = '') => {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${msg} expected ${expected}, got ${actual}`);
};

function stateR(opts) {
  const f = fixture({ today: TODAY });
  const h = addR(f, opts);
  return { f, h, state: f.state };
}

/** Text the user sees (labels, reasons, notes) names no outside body and promises nothing. */
function assertCleanText(texts) {
  for (const t of texts) {
    assert.equal(typeof t, 'string');
    assert.deepEqual(findUnverifiedTerms(t, SOURCES).map(String), [], t);
    assert.equal(hasUnnegatedGuarantee(t), false, t);
  }
}

/** Provenance and citation invariants (verified ids only, whatever the registry holds). */
function assertProvenance(r) {
  assert.ok(PROVENANCES.includes(r.provenance), r.provenance);
  const sourceIds = new Set(SOURCES.map((s) => s.id));
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  for (const id of r.sourceIds) assert.ok(sourceIds.has(id), id);
  for (const id of r.claimIds) assert.ok(claimIds.has(id), id);
  for (const key of r.defaultsUsed) assert.ok(key in INVEST_DEFAULTS, key);
}

/** Shared invariants of every rebalancing plan. */
function assertPlan(p) {
  assertProvenance(p);
  assert.equal(p.provenance, 'mizan_default');
  assert.deepEqual(p.defaultsUsed, ['rebalanceBandPct']);
  assert.equal(p.cash.total, p.cash.newMoney + p.cash.fromExits + p.cash.fromSells);
  assert.equal(p.cash.fromSells, p.sells.reduce((s, x) => s + x.amount, 0));
  assert.equal(p.leftover, p.cash.total - p.buys.reduce((s, b) => s + b.amount, 0));
  assert.ok(p.leftover >= 0);
  for (const s of p.sells) {
    assert.equal(s.holdings.reduce((t, x) => t + x.amount, 0), s.amount);
    assert.ok(s.amount >= p.min && s.amount % p.step === 0);
  }
  for (const b of p.buys) {
    assert.equal(ASSET_CLASSES[b.assetClass].status, 'compliant', 'only compliant classes are bought');
    assert.ok(p.target[b.assetClass] > 0, 'only target classes are bought');
    assert.ok(b.amount >= p.min && b.amount % p.step === 0);
    assert.equal(b.label, ASSET_CLASSES[b.assetClass].short);
  }
  assertCleanText([
    ...p.notes.map((n) => n.message), ...p.sells.map((s) => s.reason), ...p.buys.map((b) => b.reason),
    ...p.before.drift.map((r) => r.label), ...p.after.drift.map((r) => r.label),
  ]);
}

// ---------------------------------------------------------------------------
// usesCustomAllocation
// ---------------------------------------------------------------------------

test('usesCustomAllocation: only a custom allocation that changes the target counts', () => {
  assert.equal(usesCustomAllocation({}), false);
  assert.equal(usesCustomAllocation(undefined), false);
  assert.equal(usesCustomAllocation({ riskProfile: 'growth' }), false);
  assert.equal(usesCustomAllocation({ customAllocation: { gold: 80, sukuk: 20 } }), true);
  // the same weights as the profile (even scaled) are not a custom allocation
  assert.equal(usesCustomAllocation({
    riskProfile: 'balanced', customAllocation: { islamic_deposit: 40, money_market: 10, sukuk: 40, gold: 40, equity_fund: 70 },
  }), false);
  // nothing usable: the profile wins
  assert.equal(usesCustomAllocation({ customAllocation: { other: 50, bogus: 50 } }), false);
});

// ---------------------------------------------------------------------------
// rebalancePlan: fixture R
// ---------------------------------------------------------------------------

test('R: values, drift and the classes outside the band', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY);
  assert.equal(p.asOf, TODAY);
  assert.equal(p.currency, 'EGP');
  assert.equal(p.bandPct, 5);
  assert.equal(p.step, 1000);
  assert.equal(p.min, 50000);
  assert.deepEqual(p.settingsUsed, ['roundingStep', 'minActionAmount', 'riskProfile']);
  assert.deepEqual(p.universe, {
    value: 10000000, byClass: { gold: 4000000, equity_fund: 3000000, sukuk: 2000000, islamic_deposit: 1000000 },
  });
  assert.equal(p.before.maxAbsDriftPct, 20);
  assert.deepEqual(p.before.outsideBand, ['islamic_deposit', 'gold']);
  assert.deepEqual(p.before.drift.map((r) => r.assetClass),
    ['equity_fund', 'islamic_deposit', 'sukuk', 'gold', 'money_market']);
  assert.deepEqual(row(p.before.drift, 'gold'), {
    assetClass: 'gold', label: 'ذهب', value: 4000000, currentPct: 40, targetPct: 20, diffPct: 20, inTarget: true,
  });
  assert.deepEqual(p.nonTarget, []);
  assert.deepEqual(p.exits, []);
  assertPlan(p);
});

test('R/A: new money only goes to underweight classes; gold stays above the band (partial)', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, { newMoney: egp(20000) });
  assert.deepEqual(p.sells, []);
  assert.deepEqual(amounts(p.buys), [
    ['islamic_deposit', 777000], ['equity_fund', 666000], ['money_market', 333000], ['sukuk', 222000],
  ]);
  assert.deepEqual(p.cash, { newMoney: 2000000, fromExits: 0, fromSells: 0, total: 2000000 });
  assert.equal(p.leftover, 2000);
  near(row(p.after.drift, 'gold').currentPct, 100 / 3, 'gold after');
  assert.equal(p.after.withinBand, false);
  assert.equal(p.status, 'partial');
  assert.equal(p.buys[0].reason, 'شهادة إسلامية ناقص عن المستهدف');
  assert.equal(p.buys[0].expectedReturnPct, ASSET_CLASSES.islamic_deposit.expectedReturn);
  assertPlan(p);
});

test('R/A2: with consent to sell, gold goes back to its target and the plan lands on target', () => {
  const { state, h } = stateR();
  const p = rebalancePlan(state, TODAY, { newMoney: egp(20000), allowSells: true });
  assert.equal(p.allowSells, true);
  assert.deepEqual(amounts(p.sells), [['gold', 1600000]]);
  assert.deepEqual(p.sells[0].holdings, [{
    holdingId: h.gold.id, name: 'ذهب', amount: 1600000, all: false, currency: 'EGP', nativeAmount: 1600000,
  }]);
  assert.equal(p.sells[0].reason, 'يرجّع ذهب للمستهدف (20%)');
  assert.deepEqual(amounts(p.buys), [
    ['islamic_deposit', 1400000], ['equity_fund', 1200000], ['money_market', 600000], ['sukuk', 400000],
  ]);
  assert.equal(p.leftover, 0);
  near(p.after.maxAbsDriftPct, 0);
  assert.equal(p.after.withinBand, true);
  assert.equal(p.status, 'plan');
  assertPlan(p);
});

test('R/B: selling gold alone funds the underweight classes, exactly on target', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, { allowSells: true });
  assert.deepEqual(amounts(p.sells), [['gold', 2000000]]);
  assert.equal(p.sells[0].holdings.length, 1);
  assert.equal(p.sells[0].holdings[0].all, false);
  assert.deepEqual(amounts(p.buys), [['islamic_deposit', 1000000], ['money_market', 500000], ['equity_fund', 500000]]);
  assert.equal(p.buys[2].reason, 'حسب نسبة المستهدف', 'equity is not underweight once gold is sold');
  assert.equal(p.leftover, 0);
  assert.equal(p.after.maxAbsDriftPct, 0);
  assert.equal(p.after.withinBand, true);
  assert.equal(p.status, 'plan');
  assertPlan(p);
});

test('R/C: nothing to invest and no consent: no trades, the plan needs sells', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, {});
  assert.deepEqual(p.sells, []);
  assert.deepEqual(p.buys, []);
  assert.deepEqual(p.skipped, []);
  assert.equal(p.leftover, 0);
  assert.equal(p.status, 'needs_sells');
  assertPlan(p);
});

test('R/E: new money below the minimum action buys nothing (below_min note)', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, { newMoney: egp(300) });
  assert.deepEqual(p.buys, []);
  assert.equal(p.leftover, 30000);
  const note = p.notes.find((n) => n.code === 'below_min');
  assert.ok(note);
  assert.equal(note.amount, 30000);
  assert.ok(note.message.includes('المبلغ أقل من أقل مبلغ للعملية'), note.message);
  assert.ok(note.message.includes('500'), note.message);
  assert.equal(p.status, 'needs_sells');
  assertPlan(p);
});

test('R/G: with enough new money gold sits exactly at the band and is not sold', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, { newMoney: egp(60000), allowSells: true });
  assert.deepEqual(p.sells, []);
  assert.deepEqual(amounts(p.buys), [
    ['equity_fund', 2294000], ['islamic_deposit', 1941000], ['sukuk', 1058000], ['money_market', 705000],
  ]);
  assert.equal(p.leftover, 2000);
  near(p.after.maxAbsDriftPct, 5);
  assert.equal(p.after.withinBand, true);
  assert.equal(p.status, 'plan');
  assertPlan(p);
});

test('R/D: a non-compliant stock is an exit whatever the consent; only its capital is reinvested', () => {
  const { f, state } = stateR();
  const stock = f.holding({
    ...OPENED, assetClass: 'stock', name: 'سهم بنك تقليدي', shariaStatus: 'noncompliant', unit: 'share',
    openingQuantity: 100, price: egp(100), openingCost: egp(8000),
  });
  const p = rebalancePlan(state, TODAY, {});
  assert.equal(p.exits.length, 1);
  assert.deepEqual(
    { ...p.exits[0] },
    {
      holdingId: stock.id, name: 'سهم بنك تقليدي', assetClass: 'stock', value: 1000000, capital: 800000,
      toPurify: 200000, locked: false, currency: 'EGP', toPurifyNative: 200000,
    },
  );
  assert.equal(p.universe.value, 10000000, 'the exit is not part of the universe');
  assert.equal(p.cash.fromExits, 800000);
  assert.deepEqual(amounts(p.buys), [['islamic_deposit', 399000], ['equity_fund', 236000], ['money_market', 163000]]);
  assert.equal(p.leftover, 2000);
  assert.equal(p.status, 'partial');
  assertPlan(p);

  const s = rebalancePlan(state, TODAY, { allowSells: true });
  assert.deepEqual(amounts(s.sells), [['gold', 1840000]]);
  assert.deepEqual(amounts(s.buys), [
    ['islamic_deposit', 1160000], ['equity_fund', 780000], ['money_market', 540000], ['sukuk', 160000],
  ]);
  assert.equal(s.leftover, 0);
  near(s.after.maxAbsDriftPct, 0);
  assert.equal(s.status, 'plan');
  assertPlan(s);
});

test('a locked non-compliant holding is still listed as an exit, adds exit_locked and funds nothing', () => {
  const { f, state } = stateR();
  f.holding({
    ...OPENED, assetClass: 'stock', name: 'سهم مقفول', shariaStatus: 'noncompliant', unit: 'share',
    openingQuantity: 100, price: egp(100), openingCost: egp(8000), liquidity: 'locked',
  });
  const p = rebalancePlan(state, TODAY, {});
  assert.equal(p.exits.length, 1);
  assert.equal(p.exits[0].locked, true);
  assert.equal(p.cash.fromExits, 0);
  const note = p.notes.find((n) => n.code === 'exit_locked');
  assert.ok(note);
  assert.equal(note.amount, 1000000);
  assert.equal(note.message, 'استثمار غير متوافق مقفول لحد ميعاد: اخرج منه أول ما يتاح');
  assert.equal(p.status, 'partial', 'the exit is a trade; the portfolio is still outside the band');
  assertPlan(p);
});

test('L: an overweight locked class cannot be sold: skipped, locked_overweight, needs cash', () => {
  const f = fixture({ today: TODAY });
  moneyHolding(f, 'islamic_deposit', 60000, { liquidity: 'locked' });
  moneyHolding(f, 'equity_fund', 40000);
  const p = rebalancePlan(f.state, TODAY, { allowSells: true });
  assert.deepEqual(p.sells, []);
  assert.deepEqual(p.skipped, [{ assetClass: 'islamic_deposit', amount: 4000000, reason: 'locked' }]);
  const note = p.notes.find((n) => n.code === 'locked_overweight');
  assert.ok(note);
  assert.equal(note.assetClass, 'islamic_deposit');
  assert.equal(note.message, 'جزء من شهادة إسلامية مقفول ومش هينفع يتباع دلوقتي');
  assert.equal(p.status, 'needs_cash');
  assertPlan(p);
});

test('N: a compliant class outside the target is counted, never traded, and noted', () => {
  const f = fixture({ today: TODAY });
  moneyHolding(f, 'islamic_deposit', 20000);
  moneyHolding(f, 'money_market', 5000);
  moneyHolding(f, 'sukuk', 20000);
  moneyHolding(f, 'gold', 20000);
  moneyHolding(f, 'equity_fund', 27000);
  f.holding({ ...OPENED, assetClass: 'stock', name: 'سهم', unit: 'share', openingQuantity: 80, price: egp(100), openingCost: egp(8000) });
  for (const opts of [{}, { allowSells: true }]) {
    const p = rebalancePlan(f.state, TODAY, opts);
    assert.deepEqual(p.before.outsideBand, ['equity_fund']);
    assert.equal(p.nonTarget.length, 1);
    assert.equal(p.nonTarget[0].assetClass, 'stock');
    assert.equal(p.nonTarget[0].label, 'أسهم');
    assert.equal(p.nonTarget[0].value, 800000);
    near(p.nonTarget[0].pct, 8);
    assert.equal(row(p.before.drift, 'stock').inTarget, false);
    assert.deepEqual(p.sells, []);
    assert.deepEqual(p.buys, []);
    assert.equal(p.status, 'needs_cash');
    const note = p.notes.find((n) => n.code === 'non_target_class');
    assert.ok(note);
    assert.ok(note.message.startsWith('أسهم برا توزيعك المستهدف'), note.message);
    assertPlan(p);
  }
});

test('S: a sale is taken from the largest holding first (state order breaks ties)', () => {
  const { state, h } = stateR({ splitGold: true });
  const p = rebalancePlan(state, TODAY, { allowSells: true });
  assert.deepEqual(amounts(p.sells), [['gold', 2000000]]);
  assert.equal(p.sells[0].holdings.length, 1);
  assert.equal(p.sells[0].holdings[0].holdingId, h.goldLarge.id);
  assert.equal(p.sells[0].holdings[0].amount, 2000000);
  assert.equal(p.sells[0].holdings[0].all, false);
  assertPlan(p);

  // a sale larger than one holding empties it (all: true) and takes the rest from the next one
  const { state: s2, h: h2 } = stateR({ splitGold: true });
  s2.settings.customAllocation = { islamic_deposit: 30, sukuk: 30, equity_fund: 30, gold: 10 };
  const q = rebalancePlan(s2, TODAY, { allowSells: true });
  const gold = q.sells.find((s) => s.assetClass === 'gold');
  assert.equal(gold.amount, 3000000);
  assert.deepEqual(gold.holdings.map((x) => [x.holdingId, x.amount, x.all]), [[h2.goldLarge.id, 3000000, true]]);
  assert.deepEqual(q.settingsUsed, ['roundingStep', 'minActionAmount', 'customAllocation']);
  assertPlan(q);
});

test('empty fixture: empty; new money alone is split by the target', () => {
  const f = fixture({ today: TODAY });
  const p = rebalancePlan(f.state, TODAY);
  assert.equal(p.status, 'empty');
  assert.equal(p.before.maxAbsDriftPct, 0);
  assert.deepEqual(p.before.outsideBand, []);
  assertPlan(p);

  const q = rebalancePlan(f.state, TODAY, { newMoney: egp(10000) });
  assert.deepEqual(amounts(q.buys), [
    ['equity_fund', 350000], ['islamic_deposit', 200000], ['sukuk', 200000], ['gold', 200000], ['money_market', 50000],
  ]);
  assert.equal(q.leftover, 0);
  assert.equal(q.status, 'plan');
  assertPlan(q);

  // nothing held and new money below the minimum: only more money helps
  const r = rebalancePlan(f.state, TODAY, { newMoney: egp(100) });
  assert.deepEqual(r.buys, []);
  assert.ok(codes(r).includes('below_min'));
  assert.equal(r.status, 'needs_cash');
});

test('bandPct 25 makes R balanced; invalid band and money options fall back', () => {
  const { state } = stateR();
  const p = rebalancePlan(state, TODAY, { bandPct: 25 });
  assert.equal(p.bandPct, 25);
  assert.deepEqual(p.before.outsideBand, []);
  assert.equal(p.status, 'balanced');
  for (const bandPct of [0, -5, 51, Number.NaN, Infinity, '10', null]) {
    assert.equal(rebalancePlan(state, TODAY, { bandPct }).bandPct, 5, String(bandPct));
  }
  for (const newMoney of [-100, Number.NaN, '20000', null]) {
    assert.equal(rebalancePlan(state, TODAY, { newMoney }).cash.newMoney, 0, String(newMoney));
  }
  assert.equal(rebalancePlan(state, TODAY, { newMoney: 123456.9 }).cash.newMoney, 123456);
  assert.equal(rebalancePlan(state, TODAY, { allowSells: 'yes' }).allowSells, false, 'consent must be true');
});

test('review holdings count and add a note; goal and emergency holdings are ignored; archived held ones count', () => {
  const { f, state, h } = stateR();
  moneyHolding(f, 'money_market', 5000, { bucket: 'emergency' });
  const goal = f.goal({ name: 'عربية', targetAmount: egp(100000), targetDate: '2028-01-01' });
  moneyHolding(f, 'sukuk', 7000, { goalId: goal.id });
  const before = rebalancePlan(state, TODAY);
  assert.equal(before.universe.value, 10000000, 'emergency and goal holdings are not in the universe');
  assert.ok(!codes(before).includes('review_holdings'));

  moneyHolding(f, 'equity_fund', 10000, { shariaStatus: 'review', name: 'صندوق تحت المراجعة' });
  h.gold.archived = true;
  const p = rebalancePlan(state, TODAY);
  assert.equal(p.universe.value, 11000000);
  assert.equal(p.universe.byClass.equity_fund, 4000000);
  assert.equal(p.universe.byClass.gold, 4000000, 'archived but still held');
  const note = p.notes.find((n) => n.code === 'review_holdings');
  assert.ok(note);
  assert.equal(note.message, 'فيه استثمارات تصنيفها «محتاج مراجعة»: افحصها');
  assertPlan(p);
});

test('a custom allocation with a class that is not compliant never buys it', () => {
  const f = fixture({ today: TODAY, settings: { customAllocation: { other: 50, gold: 50 } } });
  const p = rebalancePlan(f.state, TODAY, { newMoney: egp(10000) });
  assert.deepEqual(p.target, { gold: 100 });
  assert.deepEqual(amounts(p.buys), [['gold', 1000000]]);
  assertPlan(p);
});

test('a holding in another currency is valued in base money; its sale carries the native amount', () => {
  // 1 SAR = 10 EGP: 10 g of gold at 400 SAR is worth 40,000 EGP, the same as fixture R
  const f = fixture({ today: TODAY, settings: { fxRates: [{ date: '2026-01-01', currency: 'SAR', rate: 10 }] } });
  const h = addR(f, { gold: { currency: 'SAR', price: sar(400), openingCost: sar(3000) } });
  const p = rebalancePlan(f.state, TODAY, { allowSells: true });
  assert.equal(p.currency, 'EGP');
  assert.equal(p.universe.byClass.gold, 4000000);
  assert.deepEqual(amounts(p.sells), [['gold', 2000000]]);
  assert.deepEqual(p.sells[0].holdings, [{
    holdingId: h.gold.id, name: 'ذهب', amount: 2000000, all: false, currency: 'SAR', nativeAmount: 200000,
  }]);
  assert.deepEqual(amounts(p.buys), [['islamic_deposit', 1000000], ['money_market', 500000], ['equity_fund', 500000]]);
  assertPlan(p);
});

test('a portfolio passed in is reused', () => {
  const { state } = stateR();
  const P = computePortfolio(state, TODAY);
  assert.deepEqual(rebalancePlan(state, TODAY, { portfolio: P, allowSells: true }), rebalancePlan(state, TODAY, { allowSells: true }));
});

// ---------------------------------------------------------------------------
// contributionPlan: fixture F
// ---------------------------------------------------------------------------

test('F: the suggestion is the mean net of the last complete months; it all goes long term', () => {
  const f = fixture({ today: TODAY });
  addF(f);
  const c = contributionPlan(f.state, TODAY);
  assert.equal(c.asOf, TODAY);
  assert.equal(c.currency, 'EGP');
  assert.deepEqual(c.suggested, { amount: 600000, source: 'savings', months: 3, avgNet: 600000 });
  assert.equal(c.amount, 600000);
  assert.equal(c.plan.mode, 'manual');
  assert.deepEqual(c.byStep, { emergency: 0, goal: 0, long: 600000 });
  assert.deepEqual(c.longTermSplit.map((x) => [x.assetClass, x.amount]), [
    ['equity_fund', 240000], ['islamic_deposit', 120000], ['sukuk', 120000], ['gold', 120000],
  ]);
  assert.equal(c.longTermSplit[0].label, 'صندوق أسهم');
  assert.equal(c.monthsToBand.reason, 'empty');
  assert.equal(c.monthsToBand.months, null);
  assert.equal(c.provenance, 'data');
  assert.deepEqual(c.goals, { totalMonthlyRequired: 0, items: [] });
  assertProvenance(c);
  for (const key of ['savingsLookbackMonths', 'monthsToBandCap']) assert.ok(c.defaultsUsed.includes(key));
  assertCleanText(c.longTermSplit.map((x) => x.label));
});

test('F + R: the long-term part rebalances; months until the portfolio is within the band', () => {
  const f = fixture({ today: TODAY });
  addF(f);
  addR(f);
  const c = contributionPlan(f.state, TODAY);
  assert.equal(c.byStep.long, 598000);
  assert.deepEqual(c.longTermSplit.map((x) => [x.assetClass, x.amount]), [
    ['islamic_deposit', 299000], ['equity_fund', 171000], ['money_market', 128000],
  ]);
  assert.deepEqual(c.monthsToBand, { months: 11, monthly: 598000, reason: 'simulated' });

  const small = contributionPlan(f.state, TODAY, { amount: egp(2000) });
  assert.equal(small.amount, 200000);
  assert.equal(small.byStep.long, 198000);
  assert.equal(small.monthsToBand.months, 31);
  assert.equal(small.monthsToBand.reason, 'simulated');

  const tiny = contributionPlan(f.state, TODAY, { amount: egp(300) });
  assert.equal(tiny.byStep.long, 0);
  assert.deepEqual(tiny.monthsToBand, { months: null, monthly: 0, reason: 'no_long_money' });

  // already within a band: 0 months
  const balanced = fixture({ today: TODAY });
  addF(balanced);
  moneyHolding(balanced, 'islamic_deposit', 20000);
  moneyHolding(balanced, 'money_market', 5000);
  moneyHolding(balanced, 'sukuk', 20000);
  moneyHolding(balanced, 'gold', 20000);
  moneyHolding(balanced, 'equity_fund', 35000);
  assert.deepEqual(contributionPlan(balanced.state, TODAY).monthsToBand, { months: 0, monthly: 600000, reason: 'within' });
});

test('contributionPlan: estimated income, no data at all, goals and the cap', () => {
  const t = fixture({ today: TODAY, settings: { estimatedMonthlyIncome: egp(15000) } });
  const c = contributionPlan(t.state, TODAY);
  assert.deepEqual(c.suggested, { amount: 300000, source: 'target', months: 0, avgNet: null });
  assert.equal(c.amount, 300000);
  assert.equal(c.provenance, 'mizan_default');
  assert.ok(c.settingsUsed.includes('estimatedMonthlyIncome'));
  assert.ok(c.settingsUsed.includes('savingsTargetPct'));

  const e = fixture({ today: TODAY });
  const empty = contributionPlan(e.state, TODAY);
  assert.deepEqual(empty.suggested, { amount: 0, source: 'none', months: 0, avgNet: null });
  assert.equal(empty.amount, 0);
  assert.equal(empty.plan, null);
  assert.deepEqual(empty.byStep, { emergency: 0, goal: 0, long: 0 });
  assert.deepEqual(empty.longTermSplit, []);
  assert.equal(empty.monthsToBand.reason, 'empty');

  const g = fixture({ today: TODAY });
  addF(g);
  const goal = g.goal({ name: 'عربية', targetAmount: egp(120000), targetDate: '2027-12-01' });
  g.goal({ name: 'بدون ميعاد', targetAmount: egp(50000) });
  const row1 = computeGoals(g.state, TODAY).find((x) => x.goal.id === goal.id);
  const withGoal = contributionPlan(g.state, TODAY);
  assert.equal(withGoal.goals.items.length, 1, 'a goal with no date has no monthly pace');
  assert.equal(withGoal.goals.items[0].goalId, goal.id);
  assert.equal(withGoal.goals.items[0].monthlyRequired, row1.monthlyRequired);
  assert.equal(withGoal.goals.items[0].monthlyRequiredBase, row1.monthlyRequired);
  assert.equal(withGoal.goals.totalMonthlyRequired, row1.monthlyRequired);

  // a portfolio that the monthly amount cannot bring into the band within the cap
  const cap = fixture({ today: TODAY });
  addF(cap);
  moneyHolding(cap, 'gold', 10000000);
  const capped = contributionPlan(cap.state, TODAY);
  assert.deepEqual(capped.monthsToBand, { months: null, monthly: capped.byStep.long, reason: 'over_cap' });
});

// ---------------------------------------------------------------------------
// concentrationChecks
// ---------------------------------------------------------------------------

test('concentration: a volatile class and one company above their limits', () => {
  const f = fixture({ today: TODAY });
  const a = f.holding({ ...OPENED, assetClass: 'stock', name: 'A', unit: 'share', openingQuantity: 150, price: egp(100), openingCost: egp(15000) });
  f.holding({ ...OPENED, assetClass: 'stock', name: 'B', unit: 'share', openingQuantity: 50, price: egp(100), openingCost: egp(5000) });
  moneyHolding(f, 'gold', 60000);
  moneyHolding(f, 'equity_fund', 20000);
  const r = concentrationChecks(f.state, TODAY);
  assert.equal(r.currency, 'EGP');
  assert.equal(r.total, 10000000);
  assert.deepEqual(r.limits, { holdingPct: 10, classPct: 50 });
  assert.deepEqual(r.items.map((x) => [x.kind, x.id, x.pct, x.limitPct, x.severity]), [
    ['class', 'gold', 60, 50, 'warn'],
    ['holding', a.id, 15, 10, 'warn'],
  ]);
  assert.equal(r.items[0].label, 'ذهب');
  assert.equal(r.items[1].label, 'A');
  assert.equal(r.ok, false);
  assert.deepEqual(r.targetWarnings, []);
  assertProvenance(r);
  assert.equal(r.provenance, 'mizan_default');
});

test('concentration: the class limit follows a target above 50%', () => {
  const f = fixture({ today: TODAY, settings: { riskProfile: 'growth' } });
  const eq = moneyHolding(f, 'equity_fund', 58000);
  const sk = moneyHolding(f, 'sukuk', 42000);
  assert.deepEqual(concentrationChecks(f.state, TODAY).items, []);
  assert.equal(concentrationChecks(f.state, TODAY).ok, true);

  eq.openingQuantity = 61000;
  sk.openingQuantity = 39000;
  const r = concentrationChecks(f.state, TODAY);
  assert.deepEqual(r.items.map((x) => [x.kind, x.id, x.pct, x.limitPct]), [['class', 'equity_fund', 61, 60]]);
});

test('concentration: one small holding alone is info, and its class is not listed twice', () => {
  const f = fixture({ today: TODAY });
  const s = f.holding({ ...OPENED, assetClass: 'stock', name: 'سهم', unit: 'share', openingQuantity: 50, price: egp(100), openingCost: egp(5000) });
  const r = concentrationChecks(f.state, TODAY);
  assert.deepEqual(r.items.map((x) => [x.kind, x.id, x.pct, x.severity]), [['holding', s.id, 100, 'info']]);

  // a non-compliant holding counts in the total but is advised as an exit, not listed here
  const n = fixture({ today: TODAY });
  n.holding({ ...OPENED, assetClass: 'stock', name: 'سهم بنك', shariaStatus: 'noncompliant', unit: 'share', openingQuantity: 500, price: egp(100), openingCost: egp(50000) });
  moneyHolding(n, 'sukuk', 50000);
  const q = concentrationChecks(n.state, TODAY);
  assert.equal(q.total, 10000000);
  assert.deepEqual(q.items, []);

  assert.deepEqual(concentrationChecks(fixture({ today: TODAY }).state, TODAY).items, []);
});

test('concentration: a custom target with a volatile class above 50% is warned about', () => {
  const f = fixture({ today: TODAY, settings: { customAllocation: { gold: 80, sukuk: 20 } } });
  const r = concentrationChecks(f.state, TODAY);
  assert.deepEqual(r.targetWarnings, [{ assetClass: 'gold', label: 'ذهب', targetPct: 80 }]);
  assert.ok(r.settingsUsed.includes('customAllocation'));
  assert.deepEqual(concentrationChecks(fixture({ today: TODAY, settings: { riskProfile: 'growth' } }).state, TODAY).targetWarnings, []);
});

// ---------------------------------------------------------------------------
// Purity
// ---------------------------------------------------------------------------

test('purity: a deep-frozen state gives the same results and is not changed', () => {
  const build = () => {
    const f = fixture({ today: TODAY });
    addF(f);
    addR(f);
    f.holding({ ...OPENED, assetClass: 'stock', name: 'سهم بنك تقليدي', shariaStatus: 'noncompliant', unit: 'share', openingQuantity: 100, price: egp(100), openingCost: egp(8000) });
    return f.state;
  };
  const plain = build();
  const frozen = deepFreeze(build());
  const snapshot = JSON.stringify(frozen);
  for (const opts of [{}, { allowSells: true }, { newMoney: egp(20000), allowSells: true }]) {
    assert.deepEqual(rebalancePlan(frozen, TODAY, opts), rebalancePlan(plain, TODAY, opts));
  }
  assert.deepEqual(contributionPlan(frozen, TODAY), contributionPlan(plain, TODAY));
  assert.deepEqual(concentrationChecks(frozen, TODAY), concentrationChecks(plain, TODAY));
  assert.equal(JSON.stringify(frozen), snapshot);
});
