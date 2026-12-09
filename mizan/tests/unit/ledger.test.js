import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import {
  accountBalances, holdingPositions, debtBalances, netWorth, summarizeRange, monthlySummary,
  averageMonthlyExpenses, filterTransactions, resolveHoldingPrice, resolveAccountBucket, resolveHoldingBucket,
  activeGoalIds,
} from '../../src/domain/ledger.js';

test('account balances apply every flow type and respect asOf', () => {
  const f = fixture();
  const cash = f.account({ type: 'cash', openingBalance: egp(1000), openingDate: '2026-11-01' });
  const bank = f.account({ type: 'bank', openingBalance: egp(5000), openingDate: '2026-11-01' });
  const h = f.holding({ assetClass: 'money_market', price: egp(10) });
  const d = f.debt({ direction: 'owed_to_me', person: 'أحمد' });
  f.tx({ type: 'income', amount: egp(2000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-11-25' });
  f.tx({ type: 'expense', amount: egp(150), accountId: cash.id, categoryId: 'exp_food', date: '2026-11-26' });
  f.tx({ type: 'transfer', amount: egp(500), accountId: bank.id, toAccountId: cash.id, date: '2026-11-27' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: h.id, quantity: 100, date: '2026-11-28' });
  f.tx({ type: 'profit', amount: egp(20), accountId: bank.id, holdingId: h.id, date: '2026-11-30' });
  f.tx({ type: 'lend', amount: egp(300), accountId: cash.id, debtId: d.id, date: '2026-12-01' });
  f.tx({ type: 'repay_in', amount: egp(100), accountId: cash.id, debtId: d.id, date: '2026-12-02' });
  f.tx({ type: 'zakat', amount: egp(50), accountId: bank.id, date: '2026-12-03' });
  f.tx({ type: 'adjust', amount: egp(5), accountId: cash.id, direction: 'out', date: '2026-12-04' });
  f.tx({ type: 'expense', amount: egp(999), accountId: cash.id, categoryId: 'exp_food', date: '2027-01-05' });

  const all = accountBalances(f.state, '2026-12-31');
  assert.equal(all[cash.id], egp(1000 - 150 + 500 - 300 + 100 - 5));
  assert.equal(all[bank.id], egp(5000 + 2000 - 500 - 1000 + 20 - 50));
  const early = accountBalances(f.state, '2026-11-26');
  assert.equal(early[bank.id], egp(7000));
  const beforeOpen = accountBalances(f.state, '2026-10-01');
  assert.equal(beforeOpen[cash.id], 0);
});

test('holding positions use average cost; value uses price; metal price from settings', () => {
  const f = fixture({ settings: { metalPrices: { gold24: 0, gold21: egp(5000), gold18: 0, silver: 0 } } });
  const bank = f.account({ type: 'bank', openingBalance: egp(100000) });
  const fund = f.holding({ assetClass: 'equity_fund', price: egp(12), openingQuantity: 100, openingCost: egp(1000), openingDate: '2026-01-01' });
  f.tx({ type: 'buy', amount: egp(2200), accountId: bank.id, holdingId: fund.id, quantity: 200, date: '2026-02-01' });
  f.tx({ type: 'sell', amount: egp(1500), accountId: bank.id, holdingId: fund.id, quantity: 150, date: '2026-03-01' });
  f.tx({ type: 'profit', amount: egp(40), accountId: bank.id, holdingId: fund.id, date: '2026-04-01' });
  const gold = f.holding({ assetClass: 'gold', karat: 21, priceSource: 'gold21', price: egp(4000) });
  f.tx({ type: 'buy', amount: egp(40000), accountId: bank.id, holdingId: gold.id, quantity: 10, date: '2026-05-01' });

  const pos = holdingPositions(f.state);
  const p = pos[fund.id];
  // 300 units cost 3200 -> avg 10.666.. ; sell 150 -> cost portion 1600 ; realized 1500-1600 = -100
  assert.equal(p.quantity, 150);
  assert.equal(p.costBasis, egp(1600));
  assert.equal(p.realizedGain, egp(-100));
  assert.equal(p.income, egp(40));
  assert.equal(p.value, egp(1800));
  assert.equal(p.unrealizedGain, egp(200));
  assert.equal(p.events.length, 4);
  assert.equal(pos[gold.id].value, egp(50000));
  assert.equal(resolveHoldingPrice(gold, f.state.settings), egp(5000));
});

test('full exit zeroes cost basis; unknown price falls back to cost', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000) });
  const h = f.holding({ assetClass: 'sukuk' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: h.id, quantity: 3, date: '2026-02-01' });
  assert.equal(holdingPositions(f.state)[h.id].value, egp(1000));
  f.tx({ type: 'sell', amount: egp(1100), accountId: bank.id, holdingId: h.id, quantity: 3, date: '2026-03-01' });
  const p = holdingPositions(f.state)[h.id];
  assert.equal(p.quantity, 0);
  assert.equal(p.costBasis, 0);
  assert.equal(p.realizedGain, egp(100));
  assert.equal(p.value, 0);
});

test('price history is used for past valuations', () => {
  const f = fixture();
  const h = f.holding({
    assetClass: 'equity_fund', openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01',
    price: egp(15), prices: [{ date: '2026-03-01', price: egp(11) }, { date: '2026-06-01', price: egp(13) }],
  });
  assert.equal(holdingPositions(f.state, '2026-04-01')[h.id].value, egp(110));
  assert.equal(holdingPositions(f.state)[h.id].value, egp(150));
});

test('debts and net worth', () => {
  const f = fixture();
  const cash = f.account({ type: 'cash', openingBalance: egp(1000) });
  const mine = f.debt({ direction: 'owed_to_me', person: 'خالد', openingAmount: egp(500) });
  const owe = f.debt({ direction: 'i_owe', person: 'محل الأجهزة', kind: 'murabaha', openingAmount: egp(1200) });
  f.tx({ type: 'repay_out', amount: egp(200), accountId: cash.id, debtId: owe.id, date: '2026-12-01' });
  f.tx({ type: 'borrow', amount: egp(100), accountId: cash.id, debtId: owe.id, date: '2026-12-02' });
  const db = debtBalances(f.state);
  assert.equal(db[mine.id].outstanding, egp(500));
  assert.equal(db[owe.id].outstanding, egp(1100));
  const nw = netWorth(f.state);
  assert.equal(nw.cash, egp(900));
  assert.equal(nw.receivables, egp(500));
  assert.equal(nw.liabilities, egp(1100));
  assert.equal(nw.total, egp(900 + 500 - 1100));
});

test('summaries exclude riba income and purification from personal totals', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: 0 });
  f.tx({ type: 'income', amount: egp(10000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-11-01' });
  f.tx({ type: 'income', amount: egp(300), accountId: bank.id, categoryId: 'inc_interest', date: '2026-11-02' });
  f.tx({ type: 'charity', amount: egp(300), accountId: bank.id, purification: true, date: '2026-11-03' });
  f.tx({ type: 'charity', amount: egp(100), accountId: bank.id, date: '2026-11-03' });
  f.tx({ type: 'expense', amount: egp(4000), accountId: bank.id, categoryId: 'exp_housing', date: '2026-11-04' });
  f.tx({ type: 'expense', amount: egp(1000), accountId: bank.id, categoryId: 'exp_food', date: '2026-11-05' });
  f.tx({ type: 'zakat', amount: egp(400), accountId: bank.id, date: '2026-11-06' });
  const s = monthlySummary(f.state, '2026-11');
  assert.equal(s.income, egp(10000));
  assert.equal(s.disposeIncome, egp(300));
  assert.equal(s.purification, egp(300));
  assert.equal(s.charity, egp(100));
  assert.equal(s.expenses, egp(5000));
  assert.equal(s.totalOut, egp(5500));
  assert.equal(s.net, egp(4500));
  assert.equal(Math.round(s.savingsRate), 45);
  assert.equal(s.byCategory.exp_housing, egp(4000));
});

test('average monthly expenses: history, partial first month, estimate fallback', () => {
  const f = fixture({ today: '2026-12-09', settings: { avgMonthsWindow: 3 } });
  const cash = f.account({ type: 'cash', openingBalance: egp(100000), openingDate: '2026-08-01' });
  // first activity on Aug 20 -> August is partial and skipped
  f.tx({ type: 'expense', amount: egp(500), accountId: cash.id, categoryId: 'exp_food', date: '2026-08-20' });
  f.tx({ type: 'expense', amount: egp(9000), accountId: cash.id, categoryId: 'exp_food', date: '2026-09-10' });
  f.tx({ type: 'expense', amount: egp(11000), accountId: cash.id, categoryId: 'exp_food', date: '2026-10-10' });
  f.tx({ type: 'charity', amount: egp(1000), accountId: cash.id, date: '2026-10-11' });
  f.tx({ type: 'expense', amount: egp(10000), accountId: cash.id, categoryId: 'exp_food', date: '2026-11-10' });
  f.tx({ type: 'zakat', amount: egp(5000), accountId: cash.id, date: '2026-11-11' });
  const avg = averageMonthlyExpenses(f.state, f.today);
  assert.equal(avg.source, 'history');
  assert.equal(avg.monthsUsed, 3);
  assert.equal(avg.amount, egp(31000 / 3));

  const g = fixture({ settings: { estimatedMonthlyExpenses: egp(12000) } });
  const c2 = g.account({ type: 'cash', openingBalance: egp(1000) });
  assert.equal(averageMonthlyExpenses(g.state, g.today).source, 'estimate');
  g.tx({ type: 'expense', amount: egp(8000), accountId: c2.id, categoryId: 'exp_food', date: '2026-11-03' });
  const a2 = averageMonthlyExpenses(g.state, g.today);
  assert.equal(a2.source, 'history');
  assert.equal(a2.amount, egp(12000), 'short history uses the larger estimate');

  const e = fixture();
  assert.equal(averageMonthlyExpenses(e.state, e.today).source, 'none');
});

test('filterTransactions filters and sorts newest first', () => {
  const f = fixture();
  const a = f.account({ type: 'cash', openingBalance: 0 });
  const b = f.account({ type: 'bank', openingBalance: 0 });
  f.tx({ type: 'expense', amount: egp(10), accountId: a.id, categoryId: 'exp_food', date: '2026-12-01', note: 'خبز' });
  f.tx({ type: 'expense', amount: egp(20), accountId: a.id, categoryId: 'exp_dining', date: '2026-12-03' });
  f.tx({ type: 'transfer', amount: egp(30), accountId: b.id, toAccountId: a.id, date: '2026-12-02' });
  assert.deepEqual(filterTransactions(f.state).map((t) => t.amount), [egp(20), egp(30), egp(10)]);
  assert.equal(filterTransactions(f.state, { accountId: a.id }).length, 3);
  assert.equal(filterTransactions(f.state, { search: 'خبز' }).length, 1);
  assert.equal(filterTransactions(f.state, { search: 'مطاعم' }).length, 1);
  assert.equal(filterTransactions(f.state, { types: ['transfer'] }).length, 1);
});

test('bucket resolution', () => {
  assert.equal(resolveAccountBucket({ isEmergencyFund: true }), 'emergency');
  assert.equal(resolveAccountBucket({ goalId: 'g', isEmergencyFund: true }), 'goal');
  assert.equal(resolveAccountBucket({}), 'operating');
  assert.equal(resolveHoldingBucket({ bucket: 'emergency' }), 'emergency');
  assert.equal(resolveHoldingBucket({ goalId: 'g' }), 'goal');
  assert.equal(resolveHoldingBucket({ bucket: null }), 'long');
});

test('a back-dated quote never overrides a newer current price', () => {
  const f = fixture();
  const h = f.holding({
    assetClass: 'equity_fund', openingQuantity: 100, openingCost: egp(10000), openingDate: '2026-01-01',
    price: egp(150), priceDate: '2026-12-08', prices: [{ date: '2026-11-01', price: egp(120) }],
  });
  assert.equal(resolveHoldingPrice(h, f.state.settings, '2026-12-09'), egp(150));
  assert.equal(resolveHoldingPrice(h, f.state.settings), egp(150));
  assert.equal(resolveHoldingPrice(h, f.state.settings, '2026-11-15'), egp(120), 'history still values the past');
  assert.equal(resolveHoldingPrice(h, f.state.settings, '2026-12-08'), egp(150), 'the current price is valid from its own date');
  assert.equal(holdingPositions(f.state, '2026-12-09')[h.id].value, egp(15000));
  assert.equal(netWorth(f.state, '2026-12-09').investments, netWorth(f.state).investments, 'every screen agrees');
  // a newer history quote still wins over an older current price
  const g = f.holding({
    assetClass: 'equity_fund', openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01',
    price: egp(11), priceDate: '2026-03-01', prices: [{ date: '2026-06-01', price: egp(13) }],
  });
  assert.equal(resolveHoldingPrice(g, f.state.settings, '2026-12-09'), egp(13));
  // no priceDate: the history is used for dated valuations, the price otherwise (unchanged behaviour)
  const legacy = f.holding({
    assetClass: 'equity_fund', openingQuantity: 10, openingCost: egp(100), openingDate: '2026-01-01',
    price: egp(15), prices: [{ date: '2026-03-01', price: egp(11) }],
  });
  assert.equal(resolveHoldingPrice(legacy, f.state.settings, '2026-04-01'), egp(11));
  assert.equal(resolveHoldingPrice(legacy, f.state.settings, '2026-02-01'), egp(15));
});

test('same-day trades replay buys before sells, like the reducer validation', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(100000) });
  const h = f.holding({ assetClass: 'equity_fund', price: egp(1100) });
  // the sell was recorded (createdAt) before the same-day buy that funds it
  f.tx({ type: 'sell', amount: egp(12000), accountId: bank.id, holdingId: h.id, quantity: 10, date: '2026-12-05' });
  f.tx({ type: 'buy', amount: egp(10000), accountId: bank.id, holdingId: h.id, quantity: 10, date: '2026-12-05' });
  const p = holdingPositions(f.state, '2026-12-09')[h.id];
  assert.equal(p.quantity, 0);
  assert.equal(p.costBasis, 0);
  assert.equal(p.realizedGain, egp(2000));
  assert.equal(p.value, 0);
  assert.equal(netWorth(f.state, '2026-12-09').investments, 0);
});

test('realizedGainGross adds up each profitable sale; losses never offset it', () => {
  const f = fixture();
  const bank = f.account({ type: 'bank', openingBalance: egp(300000) });
  const h = f.holding({ assetClass: 'stock', price: egp(500) });
  f.tx({ type: 'buy', amount: egp(200000), accountId: bank.id, holdingId: h.id, quantity: 200, date: '2026-01-01' });
  f.tx({ type: 'sell', amount: egp(140000), accountId: bank.id, holdingId: h.id, quantity: 100, date: '2026-05-01' }); // +40,000
  let p = holdingPositions(f.state, '2026-06-01')[h.id];
  assert.equal(p.realizedGain, egp(40000));
  assert.equal(p.realizedGainGross, egp(40000));
  f.tx({ type: 'sell', amount: egp(60000), accountId: bank.id, holdingId: h.id, quantity: 100, date: '2026-09-01' }); // -40,000
  p = holdingPositions(f.state, '2026-12-01')[h.id];
  assert.equal(p.realizedGain, 0);
  assert.equal(p.realizedGainGross, egp(40000));
  const gold = f.holding({ assetClass: 'gold' });
  assert.equal(holdingPositions(f.state)[gold.id].realizedGainGross, 0);
});

test('average monthly expenses: a few days of spending are not a monthly average yet', () => {
  // new user: bank opened Dec 1, two expenses -> 2 days tracked (< 7): still unknown
  const f = fixture({ today: '2026-12-02' });
  const bank = f.account({ type: 'bank', openingBalance: egp(80000), openingDate: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(150), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(90), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-02' });
  assert.deepEqual(averageMonthlyExpenses(f.state, '2026-12-02'), { amount: 0, monthsUsed: 0, source: 'none', months: [] });
  assert.equal(averageMonthlyExpenses(f.state, '2026-12-06').source, 'none', '6 days tracked');
  const seven = averageMonthlyExpenses(f.state, '2026-12-07');
  assert.equal(seven.source, 'partial');
  assert.equal(seven.amount, Math.round((egp(240) * 31) / 7));

  // tracking started mid-month: scale by the days actually tracked, not by the day of the month
  const g = fixture({ today: '2026-12-27' });
  const cash = g.account({ type: 'cash', openingBalance: egp(100000), openingDate: '2026-12-20' });
  for (let d = 20; d <= 27; d += 1) {
    g.tx({ type: 'expense', amount: egp(250), accountId: cash.id, categoryId: 'exp_food', date: `2026-12-${d}` });
  }
  const mid = averageMonthlyExpenses(g.state, '2026-12-27');
  assert.equal(mid.source, 'partial');
  assert.equal(mid.amount, egp(7750)); // 2,000 over 8 days x 31
});

test('average monthly expenses leave out spending paid from goal money', () => {
  const f = fixture({ today: '2026-12-10' });
  const umra = f.goal({ name: 'عمرة', targetAmount: egp(80000), targetDate: '2026-10-15' });
  const bank = f.account({ type: 'bank', openingBalance: egp(150000), openingDate: '2026-08-01' });
  const box = f.account({ type: 'savings', name: 'حصّالة العمرة', goalId: umra.id, openingBalance: egp(90000), openingDate: '2026-08-01' });
  for (const m of ['09', '10', '11']) {
    f.tx({ type: 'expense', amount: egp(10000), accountId: bank.id, categoryId: 'exp_food', date: `2026-${m}-03` });
  }
  // the trip, paid from the goal account; a gift paid from the bank but tagged with the goal
  f.tx({ type: 'expense', amount: egp(80000), accountId: box.id, categoryId: 'exp_travel', date: '2026-10-15' });
  f.tx({ type: 'charity', amount: egp(2000), accountId: bank.id, goalId: umra.id, date: '2026-10-16' });
  f.tx({ type: 'charity', amount: egp(500), accountId: bank.id, date: '2026-10-17' }); // regular sadaqa still counts
  const avg = averageMonthlyExpenses(f.state, f.today);
  assert.equal(avg.source, 'history');
  assert.deepEqual(avg.months, ['2026-11', '2026-10', '2026-09']);
  assert.equal(avg.amount, egp(30500 / 3));

  // a month whose only spending came from goal money has no regular expense: it is not used
  const g = fixture({ today: '2026-12-10' });
  const goal = g.goal({ name: 'جهاز', targetAmount: egp(50000), targetDate: '2026-11-01' });
  const b2 = g.account({ type: 'bank', openingBalance: egp(50000), openingDate: '2026-08-01' });
  const box2 = g.account({ type: 'savings', goalId: goal.id, openingBalance: egp(50000), openingDate: '2026-08-01' });
  g.tx({ type: 'expense', amount: egp(8000), accountId: b2.id, categoryId: 'exp_food', date: '2026-09-03' });
  g.tx({ type: 'expense', amount: egp(40000), accountId: box2.id, categoryId: 'exp_shopping', date: '2026-10-20' });
  g.tx({ type: 'expense', amount: egp(9000), accountId: b2.id, categoryId: 'exp_food', date: '2026-11-03' });
  const a2 = averageMonthlyExpenses(g.state, g.today);
  assert.deepEqual(a2.months, ['2026-11', '2026-09']);
  assert.equal(a2.amount, egp(8500));

  // the partial current month leaves goal money out too
  const p = fixture({ today: '2026-12-20' });
  const goal3 = p.goal({ name: 'عربية', targetAmount: egp(400000) });
  const b3 = p.account({ type: 'bank', openingBalance: egp(50000), openingDate: '2026-12-01' });
  p.tx({ type: 'expense', amount: egp(2000), accountId: b3.id, categoryId: 'exp_food', date: '2026-12-01' });
  p.tx({ type: 'expense', amount: egp(30000), accountId: b3.id, categoryId: 'exp_shopping', goalId: goal3.id, date: '2026-12-05' });
  const a3 = averageMonthlyExpenses(p.state, p.today);
  assert.equal(a3.source, 'partial');
  assert.equal(a3.amount, Math.round((egp(2000) * 31) / 20));
});

test('bucket resolution: only an active goal earmarks money', () => {
  const active = new Set(['g1']);
  assert.equal(resolveAccountBucket({ goalId: 'g1' }, active), 'goal');
  assert.equal(resolveAccountBucket({ goalId: 'archived' }, active), 'operating');
  assert.equal(resolveAccountBucket({ goalId: 'archived', isEmergencyFund: true }, active), 'emergency');
  assert.equal(resolveHoldingBucket({ goalId: 'g1' }, active), 'goal');
  assert.equal(resolveHoldingBucket({ goalId: 'archived' }, active), 'long');
  assert.equal(resolveHoldingBucket({ goalId: 'archived', bucket: 'emergency' }, active), 'emergency');
  // without the set, any goalId counts (backward compatible)
  assert.equal(resolveAccountBucket({ goalId: 'archived' }), 'goal');
  const f = fixture();
  f.goal({ name: 'نشط' });
  f.goal({ name: 'مؤرشف', archived: true });
  assert.deepEqual([...activeGoalIds(f.state)], [f.state.goals[0].id]);
  assert.deepEqual([...activeGoalIds({})], []);
});
