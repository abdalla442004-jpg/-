import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { getBudgetAmount, computeBudget, suggestBudget, rule503020 } from '../../src/domain/budget.js';

function base(today = '2026-12-09') {
  const f = fixture({ today });
  const acc = f.account({ type: 'cash', openingBalance: egp(100000), openingDate: '2026-01-01' });
  const spend = (cat, amount, date) => f.tx({ type: 'expense', amount, accountId: acc.id, categoryId: cat, date });
  return { f, acc, spend };
}

test('getBudgetAmount: month override, default, null, zero override', () => {
  const { f } = base();
  f.state.budgets = { default: { exp_food: 100, exp_dining: 50 }, '2026-12': { exp_food: 200, exp_dining: 0 } };
  assert.equal(getBudgetAmount(f.state, '2026-12', 'exp_food'), 200);
  assert.equal(getBudgetAmount(f.state, '2026-11', 'exp_food'), 100);
  assert.equal(getBudgetAmount(f.state, '2026-12', 'exp_dining'), 0);
  assert.equal(getBudgetAmount(f.state, '2026-12', 'exp_none'), null);
  assert.equal(getBudgetAmount({ budgets: {} }, '2026-12', 'x'), null);
});

test('computeBudget with no budgets', () => {
  const { f, spend } = base();
  spend('exp_food', egp(100), '2026-12-02');
  const r = computeBudget(f.state, '2026-12', f.today);
  assert.deepEqual(r.items, []);
  assert.equal(r.totals.budget, 0);
  assert.equal(r.totals.pct, 0);
  assert.equal(r.unbudgetedSpent, egp(100));
  assert.equal(r.dailyAllowance, 0);
});

test('items, statuses, totals, unbudgeted and daily allowance', () => {
  const { f, spend } = base('2026-12-09');
  f.state.budgets = { default: { exp_food: egp(1000), exp_transport: egp(500), exp_dining: egp(300) } };
  spend('exp_food', egp(800), '2026-12-02');      // exactly 80% -> warning
  spend('exp_transport', egp(501), '2026-12-03'); // over
  spend('exp_dining', egp(100), '2026-12-04');       // ok
  spend('exp_housing', egp(70), '2026-12-05');    // unbudgeted
  spend('exp_food', egp(999), '2026-11-30');      // other month, ignored
  const r = computeBudget(f.state, '2026-12', f.today);
  const by = Object.fromEntries(r.items.map((i) => [i.category.id, i]));
  assert.equal(r.items.length, 3);
  assert.equal(by.exp_food.status, 'warning');
  assert.equal(by.exp_food.pct, 80);
  assert.equal(by.exp_transport.status, 'over');
  assert.equal(by.exp_transport.remaining, -egp(1));
  assert.equal(by.exp_dining.status, 'ok');
  assert.equal(r.totals.budget, egp(1800));
  assert.equal(r.totals.spent, egp(1401));
  assert.equal(r.totals.remaining, egp(399));
  assert.equal(r.unbudgetedSpent, egp(70));
  assert.equal(r.daysLeft, 23); // Dec 9..31 inclusive
  assert.equal(r.dailyAllowance, Math.round(egp(399) / 23));
});

test('over-budget total gives zero daily allowance', () => {
  const { f, spend } = base();
  f.state.budgets = { default: { exp_food: egp(100) } };
  spend('exp_food', egp(500), '2026-12-02');
  const r = computeBudget(f.state, '2026-12', f.today);
  assert.equal(r.totals.remaining, -egp(400));
  assert.equal(r.dailyAllowance, 0);
});

test('daysLeft: past month 0, future month full, last day 1', () => {
  const { f } = base();
  f.state.budgets = { default: { exp_food: egp(310) } };
  const past = computeBudget(f.state, '2026-11', f.today);
  assert.equal(past.daysLeft, 0);
  assert.equal(past.dailyAllowance, egp(310)); // divides by max(1, 0)
  const future = computeBudget(f.state, '2027-02', f.today);
  assert.equal(future.daysLeft, 28);
  assert.equal(future.dailyAllowance, Math.round(egp(310) / 28));
  assert.equal(computeBudget(f.state, '2026-12', '2026-12-31').daysLeft, 1);
  assert.equal(computeBudget(f.state, '2026-12', '2026-12-01').daysLeft, 31);
});

test('month override budget and zero budgets are not listed', () => {
  const { f, spend } = base();
  f.state.budgets = { default: { exp_food: egp(100), exp_dining: egp(50) }, '2026-12': { exp_food: egp(500), exp_dining: 0 } };
  spend('exp_dining', egp(20), '2026-12-02');
  const r = computeBudget(f.state, '2026-12', f.today);
  assert.deepEqual(r.items.map((i) => i.category.id), ['exp_food']);
  assert.equal(r.items[0].budget, egp(500));
  assert.equal(r.unbudgetedSpent, egp(20));
});

test('suggestBudget averages the last 3 complete months, rounds up to 50 EGP, omits zeros', () => {
  const { f, spend } = base('2026-12-09');
  spend('exp_food', egp(1000), '2026-09-10');
  spend('exp_food', egp(1010), '2026-10-10');
  spend('exp_food', egp(1000), '2026-11-10');   // avg 1003.33 -> 1050
  spend('exp_dining', egp(150), '2026-11-11');     // avg 50 -> 50
  spend('exp_transport', egp(1), '2026-11-12'); // avg 0.33 -> 50
  spend('exp_housing', egp(9999), '2026-12-02'); // current month ignored
  spend('exp_health', egp(9999), '2026-08-02');  // outside window
  const s = suggestBudget(f.state, f.today);
  assert.equal(s.exp_food, egp(1050));
  assert.equal(s.exp_dining, egp(50));
  assert.equal(s.exp_transport, egp(50));
  assert.equal(s.exp_housing, undefined);
  assert.equal(s.exp_health, undefined);
});

test('suggestBudget: empty state and months before tracking are not averaged in', () => {
  const e = fixture();
  assert.deepEqual(suggestBudget(e.state, e.today), {});
  const { f, spend } = base('2026-12-09');
  spend('exp_food', egp(300), '2026-11-02');
  assert.equal(suggestBudget(f.state, f.today).exp_food, egp(300));
});

test('suggestBudget leaves out a first month that tracking started after its 5th day', () => {
  const { f, spend } = base('2026-12-09');
  for (let d = 24; d <= 30; d += 1) spend('exp_food', egp(250), `2026-11-${d}`);
  for (let d = 1; d <= 31; d += 1) spend('exp_food', egp(250), `2026-12-${String(d).padStart(2, '0')}`);
  assert.deepEqual(suggestBudget(f.state, f.today), {}, 'only 7 days of November: no full month yet');
  // in January, December is the only full month (7,750); the partial November is not averaged in
  assert.deepEqual(suggestBudget(f.state, '2027-01-09'), { exp_food: egp(7750) });
});

test('rule503020 sums exactly', () => {
  assert.deepEqual(rule503020(egp(10000)), { needs: egp(5000), wants: egp(3000), savings: egp(2000) });
  for (const income of [0, 1, 7, 99, 100001, egp(12345.67)]) {
    const r = rule503020(income);
    assert.equal(r.needs + r.wants + r.savings, income);
  }
  assert.deepEqual(rule503020(-5), { needs: 0, wants: 0, savings: 0 });
  assert.deepEqual(rule503020(1), { needs: 1, wants: 0, savings: 0 });
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('budget is in the base currency; SAR expenses convert at the rate of their own date', () => {
  const f = fixture({ today: '2026-11-28', settings: { fxRates: sarRates() } });
  const acc = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: '2026-01-01' });
  f.state.budgets = { default: { exp_food: egp(500) } };
  f.tx({ type: 'expense', amount: sar(10), accountId: acc.id, categoryId: 'exp_food', date: '2026-11-05' }); // 14.2
  f.tx({ type: 'expense', amount: sar(10), accountId: acc.id, categoryId: 'exp_food', date: '2026-11-25' }); // 14.2
  const r = computeBudget(f.state, '2026-11', f.today);
  assert.equal(r.currency, 'EGP');
  assert.equal(r.items[0].spent, 2 * Math.round(sar(10) * 14.2));
  assert.equal(r.totals.spent, r.items[0].spent);
  // the same riyals one month earlier convert at 14, not at the current rate
  f.tx({ type: 'expense', amount: sar(10), accountId: acc.id, categoryId: 'exp_food', date: '2026-10-05' });
  assert.equal(computeBudget(f.state, '2026-10', f.today).items[0].spent, Math.round(sar(10) * 14));
});

test('suggestBudget works in base currency over SAR spending', () => {
  const f = fixture({ today: '2026-12-09', settings: { fxRates: sarRates() } });
  const acc = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: '2026-01-01' });
  f.tx({ type: 'expense', amount: sar(100), accountId: acc.id, categoryId: 'exp_food', date: '2026-10-05' });
  f.tx({ type: 'expense', amount: sar(100), accountId: acc.id, categoryId: 'exp_food', date: '2026-11-05' });
  f.tx({ type: 'expense', amount: sar(100), accountId: acc.id, categoryId: 'exp_food', date: '2026-09-05' });
  const out = suggestBudget(f.state, f.today);
  // (1400 + 1420 + 1400) / 3 = 1406.67 EGP, rounded up to 50
  assert.equal(out.exp_food, egp(1450));
});
