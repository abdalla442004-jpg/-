import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { netWorth } from '../../src/domain/ledger.js';
import { makeSnapshot } from '../../src/core/schema.js';
import { buildDemoState } from '../../src/data/demo.js';
import {
  cashflowSeries, categoryBreakdown, netWorthSeries, topExpenses, periodTotals, makeMonthSnapshot, givingSummary,
} from '../../src/domain/reports.js';

const TODAY = '2026-12-09';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function setup() {
  const f = fixture({ today: TODAY });
  const bank = f.account({ type: 'bank', openingBalance: egp(10000), openingDate: '2026-09-01' });
  f.tx({ type: 'income', amount: egp(20000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-10-01' });
  f.tx({ type: 'expense', amount: egp(5000), accountId: bank.id, categoryId: 'exp_housing', date: '2026-10-02' });
  f.tx({ type: 'expense', amount: egp(1000), accountId: bank.id, categoryId: 'exp_food', date: '2026-10-15' });
  f.tx({ type: 'zakat', amount: egp(500), accountId: bank.id, date: '2026-10-20' });
  f.tx({ type: 'income', amount: egp(20000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(3000), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-05' });
  f.tx({ type: 'expense', amount: egp(9999), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-20' }); // future
  return { f, bank };
}

test('cashflowSeries: oldest first, includes the partial current month, Arabic labels', () => {
  const { f } = setup();
  const s = cashflowSeries(f.state, TODAY, 4);
  assert.deepEqual(s.map((r) => r.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(s[3].label, 'ديسمبر 2026');
  assert.equal(s[1].income, egp(20000));
  assert.equal(s[1].expenses, egp(6000));
  assert.equal(s[1].giving, egp(500));
  assert.equal(s[1].net, egp(20000 - 6000 - 500));
  assert.ok(Math.abs(s[1].savingsRate - 67.5) < 1e-9);
  // current month stops at asOf: the 20th (future) expense is not counted
  assert.equal(s[3].expenses, egp(3000));
  // empty month
  assert.deepEqual([s[2].income, s[2].expenses, s[2].net, s[2].savingsRate], [0, 0, 0, 0]);
});

test('cashflowSeries: default 12 months, crosses year boundary, Arabic digits setting', () => {
  const f = fixture({ today: '2026-02-10', settings: { digits: 'arab' } });
  const s = cashflowSeries(f.state, '2026-02-10');
  assert.equal(s.length, 12);
  assert.equal(s[0].month, '2025-03');
  assert.equal(s[11].month, '2026-02');
  assert.equal(s[11].label, 'فبراير ٢٠٢٦');
  assert.equal(cashflowSeries(f.state, '2026-02-10', 1).length, 1);
});

test('cashflowSeries: investment income is separate; purification is not giving', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(1000), openingDate: '2026-01-01' });
  const h = f.holding({ assetClass: 'equity_fund', price: egp(10) });
  f.tx({ type: 'profit', amount: egp(200), accountId: bank.id, holdingId: h.id, date: '2026-12-02' });
  f.tx({ type: 'charity', amount: egp(100), accountId: bank.id, date: '2026-12-03' });
  f.tx({ type: 'charity', amount: egp(40), accountId: bank.id, purification: true, date: '2026-12-04' });
  const [cur] = cashflowSeries(f.state, TODAY, 1);
  assert.equal(cur.investIncome, egp(200));
  assert.equal(cur.income, 0);
  assert.equal(cur.giving, egp(100));
  assert.equal(cur.net, egp(100));
});

test('categoryBreakdown: sorted desc, pct sums to 100, counts, riba interest excluded from income', () => {
  const { f, bank } = setup();
  const rows = categoryBreakdown(f.state, '2026-10-01', '2026-12-31', 'expense');
  assert.deepEqual(rows.map((r) => r.category.id), ['exp_food', 'exp_housing']);
  const food = rows[0];
  assert.equal(food.amount, egp(1000 + 3000 + 9999));
  assert.equal(food.count, 3);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  assert.ok(Math.abs(rows.reduce((s, r) => s + r.pct, 0) - 100) < 1e-9);
  assert.ok(Math.abs(food.pct - (food.amount / total) * 100) < 1e-9);

  f.tx({ type: 'income', amount: egp(77), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-02' });
  const inc = categoryBreakdown(f.state, '2026-12-01', '2026-12-31', 'income');
  assert.deepEqual(inc.map((r) => r.category.id), ['inc_salary']);
  assert.equal(inc[0].pct, 100);
});

test('categoryBreakdown: empty range, missing category falls back, unknown category stub', () => {
  const { f, bank } = setup();
  assert.deepEqual(categoryBreakdown(f.state, '2020-01-01', '2020-01-31'), []);
  f.state.transactions.push({ ...f.state.transactions[1], id: 'x1', categoryId: 'gone', date: '2026-12-03' });
  const rows = categoryBreakdown(f.state, '2026-12-01', '2026-12-04');
  assert.ok(rows.some((r) => r.category.id === 'gone' && r.category.name));
  assert.ok(bank);
});

test('netWorthSeries: snapshot wins for past months, ledger otherwise, current month is live', () => {
  const { f } = setup();
  f.state.snapshots.push({ month: '2026-10', date: '2026-10-31', netWorth: 123456, cash: 100000, investments: 23456, receivables: 0, liabilities: 0 });
  // a stale snapshot for the current month must be ignored
  f.state.snapshots.push({ month: '2026-12', date: '2026-12-01', netWorth: 1, cash: 1, investments: 0, receivables: 0, liabilities: 0 });
  const s = netWorthSeries(f.state, TODAY, 4);
  assert.deepEqual(s.map((r) => r.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(s[1].netWorth, 123456);
  assert.equal(s[1].cash, 100000);
  assert.equal(s[0].netWorth, netWorth(f.state, '2026-09-30').total);
  assert.equal(s[0].netWorth, egp(10000));
  assert.equal(s[2].netWorth, netWorth(f.state, '2026-11-30').total);
  assert.equal(s[3].netWorth, netWorth(f.state, TODAY).total);
  assert.equal(s[3].netWorth, egp(10000 + 40000 - 6000 - 500 - 3000));
});

test('netWorthSeries: months before any activity are zero and nothing throws on empty state', () => {
  const f = fixture();
  const s = netWorthSeries(f.state, TODAY, 3);
  assert.deepEqual(s.map((r) => r.netWorth), [0, 0, 0]);
  assert.equal(netWorthSeries(buildDemoState(), TODAY).length, 12);
});

test('topExpenses: largest first, range-bound, n respected', () => {
  const { f } = setup();
  const top = topExpenses(f.state, '2026-10-01', '2026-12-10', 2);
  assert.deepEqual(top.map((t) => t.amount), [egp(5000), egp(3000)]);
  assert.equal(topExpenses(f.state, '2026-10-01', '2026-12-31').length, 4);
  assert.deepEqual(topExpenses(f.state, '2030-01-01', '2030-02-01'), []);
  assert.deepEqual(topExpenses(f.state, '2026-10-01', '2026-12-31', 0), []);
});

test('periodTotals mirrors summarizeRange', () => {
  const { f } = setup();
  const t = periodTotals(f.state, '2026-10-01', '2026-10-31');
  assert.equal(t.income, egp(20000));
  assert.equal(t.expenses, egp(6000));
  assert.equal(t.zakat, egp(500));
});

test('makeMonthSnapshot: month of asOf, values at asOf', () => {
  const { f } = setup();
  const snap = makeMonthSnapshot(f.state, TODAY);
  const nw = netWorth(f.state, TODAY);
  assert.deepEqual(snap, {
    month: '2026-12', date: TODAY, currency: 'EGP', netWorth: nw.total, cash: nw.cash,
    investments: nw.investments, receivables: nw.receivables, liabilities: nw.liabilities,
  });
});

test('givingSummary splits zakat, charity and purification', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(5000), openingDate: '2026-01-01' });
  f.tx({ type: 'zakat', amount: egp(300), accountId: bank.id, date: '2026-12-01' });
  f.tx({ type: 'charity', amount: egp(100), accountId: bank.id, date: '2026-12-02' });
  f.tx({ type: 'charity', amount: egp(50), accountId: bank.id, purification: true, date: '2026-12-03' });
  f.tx({ type: 'charity', amount: egp(999), accountId: bank.id, date: '2027-01-03' });
  assert.deepEqual(givingSummary(f.state, '2026-12-01', '2026-12-31'), { currency: 'EGP', zakat: egp(300), charity: egp(100), purification: egp(50), total: egp(450) });
  assert.deepEqual(givingSummary(f.state, '2020-01-01', '2020-12-31'), { currency: 'EGP', zakat: 0, charity: 0, purification: 0, total: 0 });
});

test('reports never mutate the state and work on the demo', () => {
  const s = deepFreeze(buildDemoState());
  const cf = cashflowSeries(s, TODAY);
  assert.equal(cf.length, 12);
  assert.equal(cf[11].month, '2026-12');
  assert.ok(cf.some((r) => r.income > 0));
  assert.ok(categoryBreakdown(s, '2026-11-01', '2026-11-30').length > 3);
  assert.equal(topExpenses(s, '2026-11-01', '2026-11-30', 5).length, 5);
  const nw = netWorthSeries(s, TODAY);
  assert.equal(nw[11].netWorth, netWorth(s, TODAY).total);
  assert.ok(makeMonthSnapshot(s, TODAY).netWorth > 0);
  assert.ok(givingSummary(s, '2026-01-01', '2026-12-31').total > 0);
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

function sarSetup() {
  const f = fixture({ today: TODAY, settings: { fxRates: sarRates() } });
  const acc = f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(10000), openingDate: '2026-01-01' });
  f.tx({ type: 'expense', amount: sar(100), accountId: acc.id, categoryId: 'exp_food', date: '2026-10-05' }); // 14
  f.tx({ type: 'expense', amount: sar(100), accountId: acc.id, categoryId: 'exp_food', date: '2026-11-05' }); // 14.2
  f.tx({ type: 'expense', amount: sar(300), accountId: acc.id, categoryId: 'exp_housing', date: '2026-11-06' }); // 14.2
  return { f, acc };
}

test('cashflowSeries, categoryBreakdown and topExpenses convert each transaction at its own date', () => {
  const { f } = sarSetup();
  const cf = cashflowSeries(f.state, TODAY, 3);
  assert.equal(cf[0].currency, 'EGP');
  assert.equal(cf[0].expenses, Math.round(sar(100) * 14));
  assert.equal(cf[1].expenses, Math.round(sar(100) * 14.2) + Math.round(sar(300) * 14.2));
  const rows = categoryBreakdown(f.state, '2026-10-01', '2026-11-30');
  assert.equal(rows[0].category.id, 'exp_housing');
  assert.equal(rows[0].amount, Math.round(sar(300) * 14.2));
  assert.equal(rows[0].currency, 'EGP');
  const food = rows.find((r) => r.category.id === 'exp_food');
  assert.equal(food.amount, Math.round(sar(100) * 14) + Math.round(sar(100) * 14.2));
  assert.equal(rows.reduce((s, r) => s + r.pct, 0).toFixed(6), '100.000000');
  const top = topExpenses(f.state, '2026-10-01', '2026-11-30', 2);
  assert.deepEqual(top.map((t) => t.amount), [sar(300), sar(100)]); // native amounts kept
  assert.equal(top[0].currency, 'SAR');
  assert.equal(top[0].amountBase, Math.round(sar(300) * 14.2));
  assert.equal(periodTotals(f.state, '2026-11-01', '2026-11-30').currency, 'EGP');
  assert.equal(givingSummary(f.state, '2026-11-01', '2026-11-30').currency, 'EGP');
});

test('topExpenses ranks by base value: a smaller SAR amount can beat a larger EGP one', () => {
  const { f } = sarSetup();
  const cash = f.account({ type: 'cash', openingBalance: egp(10000), openingDate: '2026-01-01' });
  f.tx({ type: 'expense', amount: egp(1500), accountId: cash.id, categoryId: 'exp_food', date: '2026-11-07' });
  const top = topExpenses(f.state, '2026-11-01', '2026-11-30', 3);
  assert.equal(top[0].amount, sar(300)); // 4,260 EGP
  assert.equal(top[1].amount, egp(1500)); // 1,500 > 100 SAR (1,420)
});

test('netWorthSeries converts a snapshot made in another currency at the snapshot date', () => {
  const { f } = sarSetup();
  f.state.snapshots.push(makeSnapshot({ month: '2026-10', date: '2026-10-31', currency: 'SAR', netWorth: sar(1000), cash: sar(800), investments: sar(200) }));
  f.state.snapshots.push(makeSnapshot({ month: '2026-11', date: '2026-11-30', currency: 'EGP', netWorth: egp(5000), cash: egp(5000), investments: 0 }));
  const s = netWorthSeries(f.state, TODAY, 3);
  assert.equal(s[0].currency, 'EGP');
  assert.equal(s[0].netWorth, Math.round(sar(1000) * 14)); // 10/31 -> the 10/01 rate
  assert.equal(s[0].cash, Math.round(sar(800) * 14));
  assert.equal(s[1].netWorth, egp(5000));
  assert.equal(s[2].netWorth, netWorth(f.state, TODAY).total); // live month
  assert.equal(makeMonthSnapshot(f.state, TODAY).currency, 'EGP');
});

test('netWorthSeries: hasData tells a month not tracked yet from a real zero', () => {
  const f = fixture({ today: TODAY });
  // tracking started on 2026-11-15
  f.account({ type: 'bank', openingBalance: egp(1000), openingDate: '2026-11-15' });
  const s = netWorthSeries(f.state, TODAY, 3);
  assert.deepEqual(s.map((r) => [r.month, r.netWorth, r.hasData]), [
    ['2026-10', 0, false],
    ['2026-11', egp(1000), true],
    ['2026-12', egp(1000), true],
  ]);
  // a snapshot is data, and an undated opening balance counts from the start
  f.state.snapshots.push({ month: '2026-10', date: '2026-10-31', netWorth: 500, cash: 500, investments: 0, receivables: 0, liabilities: 0 });
  assert.equal(netWorthSeries(f.state, TODAY, 3)[0].hasData, true);
  const g = fixture({ today: TODAY });
  g.account({ type: 'cash', openingBalance: egp(10), openingDate: '2026-12-01' }).openingDate = ''; // imported data
  assert.ok(netWorthSeries(g.state, TODAY, 3).every((r) => r.hasData));
  assert.ok(netWorthSeries(fixture({ today: TODAY }).state, TODAY, 3).every((r) => !r.hasData), 'nothing recorded at all');
});
