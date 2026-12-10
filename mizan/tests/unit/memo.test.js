// The derive-pass memo (src/domain/memo.js) and how derive() and the ledger use it (F73): shared results within one
// pass, the same values as plain calls, and nothing kept between passes or outside one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { buildDemoState } from '../../src/data/demo.js';
import { createMemo, inMemo, memoized, withMemo } from '../../src/domain/memo.js';
import { derive } from '../../src/domain/derive.js';
import {
  accountBalances, averageMonthlyExpenses, debtBalances, firstActivityDate, firstRecordedDate, holdingPositions,
  monthlySummary, netWorth, summarizeRange,
} from '../../src/domain/ledger.js';
import { computeZakat } from '../../src/domain/zakat.js';
import { computeLiquidity } from '../../src/domain/liquidity.js';
import { computePortfolio } from '../../src/domain/portfolio.js';
import { computePurification } from '../../src/domain/purification.js';
import { computeDebts } from '../../src/domain/debts.js';
import { computeGoals } from '../../src/domain/goals.js';
import { buildAllocationPlan } from '../../src/domain/allocation.js';
import { computeInsights } from '../../src/domain/insights.js';
import { cashflowSeries } from '../../src/domain/reports.js';

const TODAY = '2026-12-09';
const GETTERS = [
  'balances', 'positions', 'debtBalances', 'netWorth', 'month', 'avgExpenses', 'liquidity', 'plan', 'portfolio',
  'zakat', 'purification', 'debts', 'goals', 'budget', 'recurringPending', 'upcomingRecurring', 'insights', 'cashflow', 'fx',
];

/** A proxy of `state` that counts reads of state.transactions (nearly every computation starts there). */
function spied(state) {
  const counter = { reads: 0 };
  const proxy = new Proxy(state, {
    get(t, p, r) {
      if (p === 'transactions') counter.reads += 1;
      return Reflect.get(t, p, r);
    },
  });
  return { proxy, counter };
}

// --- memo.js --------------------------------------------------------------------------------------------

test('memoized computes every time outside a scope', () => {
  const state = {};
  let runs = 0;
  const compute = () => { runs += 1; return { runs }; };
  assert.equal(inMemo(state), false);
  const a = memoized(state, 'k', compute);
  const b = memoized(state, 'k', compute);
  assert.equal(runs, 2);
  assert.notEqual(a, b);
});

test('inside a scope: once per key for the scope\'s own state object, never for another object', () => {
  const state = {};
  const other = { ...state };
  const memo = createMemo(state);
  let runs = 0;
  const compute = () => { runs += 1; return { runs }; };
  withMemo(memo, () => {
    assert.equal(inMemo(state), true);
    assert.equal(inMemo(other), false);
    const a = memoized(state, 'k', compute);
    assert.equal(memoized(state, 'k', compute), a);
    assert.equal(runs, 1);
    memoized(state, 'k2', compute); // another key computes
    assert.equal(runs, 2);
    memoized(other, 'k', compute); // another state object (a filtered copy...) is never shared
    memoized(other, 'k', compute);
    assert.equal(runs, 4);
  });
  // the memo keeps its values for the next getter of the same pass
  const again = withMemo(memo, () => memoized(state, 'k', compute));
  assert.equal(again.runs, 1);
  assert.equal(runs, 4);
  // a fresh memo (a new derive) starts empty
  const fresh = withMemo(createMemo(state), () => memoized(state, 'k', compute));
  assert.equal(fresh.runs, 5);
});

test('nested scopes restore the outer one, also after an error', () => {
  const s1 = {};
  const s2 = {};
  const m1 = createMemo(s1);
  const m2 = createMemo(s2);
  withMemo(m1, () => {
    withMemo(m2, () => {
      assert.equal(inMemo(s2), true);
      assert.equal(inMemo(s1), false);
    });
    assert.equal(inMemo(s1), true);
    assert.throws(() => withMemo(m2, () => { throw new Error('boom'); }), /boom/);
    assert.equal(inMemo(s1), true);
    assert.equal(inMemo(s2), false);
  });
  assert.equal(inMemo(s1), false);
  assert.throws(() => withMemo(m1, () => { throw new Error('boom'); }), /boom/);
  assert.equal(inMemo(s1), false);
  // a value whose compute threw is not stored: the next call computes again
  let runs = 0;
  withMemo(m1, () => {
    assert.throws(() => memoized(s1, 'x', () => { runs += 1; throw new Error('once'); }), /once/);
    assert.equal(memoized(s1, 'x', () => { runs += 1; return 'ok'; }), 'ok');
  });
  assert.equal(runs, 2);
});

// --- derive and the ledger --------------------------------------------------------------------------------

test('every derive getter equals the plain domain call (also read in reverse order)', () => {
  for (const reverse of [false, true]) {
    const s = buildDemoState({ today: TODAY });
    const d = derive(s, TODAY);
    const keys = reverse ? [...GETTERS].reverse() : GETTERS;
    for (const k of keys) void d[k];
    assert.deepEqual(d.balances, accountBalances(s, TODAY));
    assert.deepEqual(d.positions, holdingPositions(s, TODAY));
    assert.deepEqual(d.debtBalances, debtBalances(s, TODAY));
    assert.deepEqual(d.netWorth, netWorth(s, TODAY));
    assert.deepEqual(d.month, monthlySummary(s, '2026-12'));
    assert.deepEqual(d.avgExpenses, averageMonthlyExpenses(s, TODAY));
    assert.deepEqual(d.liquidity, computeLiquidity(s, TODAY));
    assert.deepEqual(d.plan, buildAllocationPlan(s, TODAY));
    assert.deepEqual(d.portfolio, computePortfolio(s, TODAY));
    assert.deepEqual(d.zakat, computeZakat(s, TODAY));
    assert.deepEqual(d.purification, computePurification(s, TODAY));
    assert.deepEqual(d.debts, computeDebts(s, TODAY));
    assert.deepEqual(d.goals, computeGoals(s, TODAY));
    assert.deepEqual(d.insights, computeInsights(s, TODAY));
    assert.deepEqual(d.cashflow, cashflowSeries(s, TODAY, 12));
    // the same key order as well (summaries list their categories in the order they were met)
    assert.equal(JSON.stringify(d.month), JSON.stringify(monthlySummary(s, '2026-12')));
    assert.equal(JSON.stringify(d.cashflow), JSON.stringify(cashflowSeries(s, TODAY, 12)));
  }
});

test('one derive pass shares balances, positions, zakat, debts and purification instead of computing them again', () => {
  const { proxy, counter } = spied(buildDemoState({ today: TODAY }));
  const d = derive(proxy, TODAY);
  void d.liquidity; // reads the balances, positions, average expenses, zakat, debts and purification of asOf
  assert.ok(counter.reads > 0);
  const after = counter.reads;
  for (const k of ['balances', 'positions', 'avgExpenses', 'zakat', 'debts', 'purification']) void d[k];
  assert.equal(counter.reads, after, 'already computed in this pass');
  void d.plan; // reuses the liquidity, and computes the portfolio and goals once
  void d.portfolio;
  void d.goals;
  const afterPlan = counter.reads;
  void d.portfolio;
  void d.goals;
  assert.equal(counter.reads, afterPlan);
  // a plain call after the getters ran is outside the pass: it reads the state again and builds its own object
  const plain = accountBalances(proxy, TODAY);
  assert.ok(counter.reads > afterPlan);
  assert.notEqual(plain, d.balances);
  assert.deepEqual(plain, d.balances);
});

test('outside a derive getter, and in a new derive, everything is computed from the state as it is now', () => {
  const f = fixture({ today: TODAY, settings: { estimatedMonthlyExpenses: egp(5000) } });
  const bank = f.account({ type: 'bank', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const d1 = derive(f.state, TODAY);
  assert.equal(d1.balances[bank.id], egp(1000));
  assert.equal(d1.month.income, 0);
  // an in-place change (as tests do): plain calls see it at once, a new derive of the same object sees it too
  f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-05' });
  assert.equal(accountBalances(f.state, TODAY)[bank.id], egp(1500));
  assert.equal(firstActivityDate(f.state), '2026-12-05');
  const d2 = derive(f.state, TODAY);
  assert.equal(d2.balances[bank.id], egp(1500));
  assert.equal(d2.month.income, egp(500));
  assert.equal(d2.netWorth.total, egp(1500));
  assert.equal(d2.liquidity.operating.available, egp(1500));
  // the first derive keeps the values it already read (it is a snapshot of the state it was made for)
  assert.equal(d1.balances[bank.id], egp(1000));
  assert.equal(firstRecordedDate(f.state), '2026-01-01');
});

test('month summaries inside a pass match a full scan: one-month, cross-month and odd ranges and dates', () => {
  const s = buildDemoState({ today: TODAY });
  const t0 = s.transactions.find((t) => t.type === 'expense');
  // a date with a time part still sorts inside its month, like before
  s.transactions.push({ ...t0, id: 'late', date: '2026-12-05T10:00', createdAt: t0.createdAt });
  const ranges = [
    ['2026-12-01', '2026-12-31'], ['2026-12-01', TODAY], ['2026-11-15', '2026-12-05'], ['2026-01-01', '2026-12-31'],
    ['2026-12-10', '2026-12-01'], ['bad', '2026-12-31'], ['2026-12-01', '2026-12'],
  ];
  const plain = ranges.map(([from, to]) => JSON.stringify(summarizeRange(s, from, to)));
  const memo = createMemo(s);
  const inPass = withMemo(memo, () => ranges.map(([from, to]) => JSON.stringify(summarizeRange(s, from, to))));
  assert.deepEqual(inPass, plain);
  // a transaction without a string date (bad data) turns the month buckets off: still the same totals as a scan
  const odd = structuredClone(s);
  odd.transactions.push({ ...t0, id: 'nodate', date: null });
  const plainOdd = ranges.map(([from, to]) => JSON.stringify(summarizeRange(odd, from, to)));
  const inPassOdd = withMemo(createMemo(odd), () => ranges.map(([from, to]) => JSON.stringify(summarizeRange(odd, from, to))));
  assert.deepEqual(inPassOdd, plainOdd);
  const d = derive(odd, TODAY);
  assert.deepEqual(d.month, monthlySummary(odd, '2026-12'));
  assert.deepEqual(d.avgExpenses, averageMonthlyExpenses(odd, TODAY));
});

test('the average of monthly expenses is the same through month buckets, goal money left out as before', () => {
  const f = fixture({ today: TODAY });
  const bank = f.account({ type: 'bank', openingBalance: egp(50000), openingDate: '2026-01-01' });
  const goal = f.goal({ name: 'عربية', targetAmount: egp(100000) });
  const saving = f.account({ type: 'savings', openingBalance: 0, openingDate: '2026-01-01', goalId: goal.id });
  for (const [date, pounds] of [['2026-09-03', 3000], ['2026-10-03', 4000], ['2026-11-20', 5000], ['2026-12-02', 900]]) {
    f.tx({ type: 'expense', amount: egp(pounds), accountId: bank.id, categoryId: 'exp_food', date });
  }
  f.tx({ type: 'expense', amount: egp(7000), accountId: saving.id, categoryId: 'exp_food', date: '2026-11-21' });
  f.tx({ type: 'expense', amount: egp(800), accountId: bank.id, categoryId: 'exp_food', date: '2026-10-04', goalId: goal.id });
  const plain = averageMonthlyExpenses(f.state, TODAY);
  assert.equal(plain.source, 'history');
  assert.equal(plain.amount, egp(4000)); // (3000 + 4000 + 5000) / 3: the goal-linked spending is not counted
  assert.deepEqual(derive(f.state, TODAY).avgExpenses, plain);
});
