import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { fxStatus } from '../../src/core/fx.js';
import { buildDemoState } from '../../src/data/demo.js';
import { derive, getDerived } from '../../src/domain/derive.js';
import { accountBalances, netWorth, monthlySummary } from '../../src/domain/ledger.js';
import { computeInsights } from '../../src/domain/insights.js';
import { cashflowSeries } from '../../src/domain/reports.js';

const TODAY = '2026-12-09';
const KEYS = [
  'balances', 'positions', 'debtBalances', 'netWorth', 'month', 'avgExpenses', 'liquidity', 'plan', 'portfolio',
  'zakat', 'purification', 'debts', 'goals', 'budget', 'recurringPending', 'upcomingRecurring', 'insights', 'cashflow', 'fx',
];

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

test('every documented key is present and computes on the demo without throwing', () => {
  const s = deepFreeze(buildDemoState());
  const d = derive(s, TODAY);
  for (const k of KEYS) {
    assert.ok(k in d, k);
    assert.notEqual(d[k], undefined, k);
  }
  assert.equal(d.asOf, TODAY);
  assert.equal(d.cashflow.length, 12);
  assert.ok(d.insights.length > 0);
  assert.ok(d.plan.actions.length > 0);
});

test('values match the underlying domain functions', () => {
  const s = buildDemoState();
  const d = derive(s, TODAY);
  assert.deepEqual(d.balances, accountBalances(s, TODAY));
  assert.deepEqual(d.netWorth, netWorth(s, TODAY));
  assert.deepEqual(d.month, monthlySummary(s, '2026-12'));
  assert.deepEqual(d.insights, computeInsights(s, TODAY));
  assert.deepEqual(d.cashflow, cashflowSeries(s, TODAY, 12));
  assert.equal(d.budget.month, '2026-12');
  assert.equal(d.plan.available, d.liquidity.idle.amount);
});

test('getters are lazy: nothing is computed until first access, then cached', () => {
  const s = buildDemoState();
  let reads = 0;
  // transactions is read by nearly every computation: count how often it is touched
  const spy = new Proxy(s, {
    get(t, p, r) { if (p === 'transactions') reads += 1; return Reflect.get(t, p, r); },
  });
  const d = derive(spy, TODAY);
  assert.equal(reads, 0);
  const a = d.month;
  const afterFirst = reads;
  assert.ok(afterFirst > 0);
  assert.equal(d.month, a);
  assert.equal(reads, afterFirst);
  // other getters are still untouched until read
  d.balances;
  assert.ok(reads >= afterFirst);
});

test('cached value is the very same object on repeated reads; shared pieces are reused', () => {
  const s = buildDemoState();
  const d = derive(s, TODAY);
  assert.equal(d.liquidity, d.liquidity);
  assert.equal(d.zakat, d.zakat);
  assert.equal(d.plan.liquidity, d.liquidity);
  assert.equal(d.insights, d.insights);
  assert.ok(Object.keys(d).includes('insights'));
});

test('getDerived memoizes per (state identity, asOf)', () => {
  const s = buildDemoState();
  const a = getDerived(s, TODAY);
  assert.equal(getDerived(s, TODAY), a);
  const b = getDerived(s, '2026-12-10');
  assert.notEqual(b, a);
  assert.equal(b.asOf, '2026-12-10');
  assert.equal(getDerived(s, '2026-12-10'), b);
  assert.equal(getDerived(s, TODAY), a);
});

test('a new state object gets a fresh derive even when equal in content', () => {
  const s1 = buildDemoState();
  const s2 = structuredClone(s1);
  const a = getDerived(s1, TODAY);
  const b = getDerived(s2, TODAY);
  assert.notEqual(a, b);
  assert.deepEqual(a.netWorth, b.netWorth);
});

test('reflects state changes through a new state object (immutable update)', () => {
  const f = fixture({ today: TODAY, settings: { estimatedMonthlyExpenses: egp(5000) } });
  const bank = f.account({ type: 'bank', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const before = getDerived(f.state, TODAY);
  assert.equal(before.netWorth.total, egp(1000));
  const next = { ...f.state, transactions: [...f.state.transactions, f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-05' })] };
  const after = getDerived(next, TODAY);
  assert.equal(after.netWorth.total, egp(1500));
  assert.equal(before.netWorth.total, egp(1000));
});

test('empty state: every getter works', () => {
  const f = fixture({ today: TODAY });
  const d = derive(f.state, TODAY);
  for (const k of KEYS) assert.doesNotThrow(() => d[k], k);
  assert.equal(d.netWorth.total, 0);
  assert.deepEqual(d.insights.map((i) => i.id), ['all-good']);
  assert.deepEqual(d.goals, []);
  assert.deepEqual(d.recurringPending, []);
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('fx is a lazy getter returning fxStatus', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(100), openingDate: '2026-01-01' });
  const d = derive(f.state, TODAY);
  assert.ok('fx' in d);
  assert.deepEqual(d.fx, fxStatus(f.state, TODAY));
  const row = d.fx.rates.find((r) => r.code === 'SAR');
  assert.equal(row.rate, 14.33);
  assert.equal(row.inUse, true);
  assert.equal(row.missing, false);
});
