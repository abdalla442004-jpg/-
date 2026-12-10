import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { makeZakatRecord } from '../../src/core/schema.js';
import { buildDemoState } from '../../src/data/demo.js';
import { computeInsights } from '../../src/domain/insights.js';
import { derive } from '../../src/domain/derive.js';
import { formatMoney } from '../../src/core/money.js';

const TODAY = '2026-12-09';
const SEVERITIES = ['danger', 'warning', 'info', 'success'];
const ROUTES = ['dashboard', 'transactions', 'plan', 'investments', 'accounts', 'budget', 'zakat', 'goals', 'debts', 'reports', 'learn', 'settings'];

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** A calm state: spending known (10,000/month), liquidity right-sized, emergency fund full, recent log + backup. */
function healthy(settings = {}) {
  const f = fixture({
    today: TODAY,
    settings: {
      estimatedMonthlyExpenses: egp(10000),
      metalPrices: { gold24: egp(3000), gold21: egp(2625), gold18: egp(2250), silver: egp(40) },
      metalPricesUpdatedAt: '2026-12-05',
      lastBackupAt: '2026-12-01T10:00:00.000Z',
      ...settings,
    },
  });
  const bank = f.account({ type: 'bank', name: 'بنك', openingBalance: egp(12000), openingDate: '2026-01-01' });
  const emergency = f.account({ type: 'savings', name: 'طوارئ', isEmergencyFund: true, openingBalance: egp(60000), openingDate: '2026-01-01' });
  f.tx({ type: 'expense', amount: egp(10), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-08' });
  return { f, bank, emergency };
}

const run = (f, asOf = TODAY) => computeInsights(f.state, asOf);
const byId = (list, id) => list.find((i) => i.id === id);
const ids = (list) => list.map((i) => i.id);

test('healthy state: only all-good, with a dashboard action', () => {
  const { f } = healthy();
  const list = run(f);
  assert.deepEqual(ids(list), ['all-good']);
  assert.equal(list[0].severity, 'success');
  assert.equal(list[0].action.route, 'dashboard');
});

test('empty state: no crash, no nagging, all-good', () => {
  const f = fixture();
  assert.deepEqual(ids(run(f)), ['all-good']);
});

test('idle money: title, concrete numbers and plan action; not shown at or below minActionAmount', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'income', amount: egp(25000), accountId: bank.id, categoryId: 'inc_freelance', date: '2026-12-08' });
  const list = run(f);
  const idle = byId(list, 'idle-money');
  assert.ok(idle);
  assert.equal(idle.title, 'عندك فلوس مركونة');
  assert.equal(idle.severity, 'warning');
  assert.ok(idle.message.includes('25,490'));
  assert.match(idle.message, /في الشهر/);
  assert.deepEqual(idle.action, { label: 'وزّع فلوسك', route: 'plan' });
  assert.equal(byId(run(healthy().f), 'idle-money'), undefined);
});

test('idle money is never claimed before spending is known', () => {
  const f = fixture({ today: TODAY });
  f.account({ type: 'bank', openingBalance: egp(500000), openingDate: '2026-01-01' });
  assert.equal(byId(run(f), 'idle-money'), undefined);
});

test('liquidity deficit: warning when short, danger when bills cannot be paid', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'expense', amount: egp(8000), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-08' });
  const warn = byId(run(f), 'liquidity-deficit');
  assert.ok(warn);
  assert.equal(warn.severity, 'warning');
  assert.equal(warn.action.route, 'accounts');
  assert.equal(byId(run(f), 'idle-money'), undefined);

  const d = healthy();
  const debt = d.f.debt({ direction: 'i_owe', person: 'البنك', openingAmount: egp(30000), date: '2026-10-01', dueDate: '2026-12-20', kind: 'murabaha' });
  assert.ok(debt);
  const danger = byId(run(d.f), 'liquidity-deficit');
  assert.equal(danger.severity, 'danger');
});

test('emergency fund: none, low coverage, partial coverage, complete', () => {
  const none = healthy();
  none.f.tx({ type: 'transfer', amount: egp(60000), accountId: none.emergency.id, toAccountId: none.bank.id, date: '2026-12-08' });
  none.f.tx({ type: 'expense', amount: egp(60000), accountId: none.bank.id, categoryId: 'exp_other', date: '2026-12-08' });
  const a = byId(run(none.f), 'emergency-fund');
  assert.equal(a.severity, 'warning');
  assert.equal(a.title, 'مفيش صندوق طوارئ');
  assert.ok(a.message.includes('60,000'));

  const low = healthy();
  low.f.tx({ type: 'expense', amount: egp(35000), accountId: low.emergency.id, categoryId: 'exp_other', date: '2026-12-08' });
  const b = byId(run(low.f), 'emergency-fund');
  assert.equal(b.severity, 'warning'); // 25,000 = 2.5 months < 3
  assert.ok(b.message.includes('2.5'));
  assert.ok(b.message.includes('35,000'));

  // 'كمّل الصندوق' opens the plan for exactly what is missing (35,000 here), in manual mode
  assert.deepEqual(b.action, { label: 'كمّل الصندوق', route: 'plan', params: { mode: 'manual', amount: egp(35000) } });

  const mid = healthy();
  mid.f.tx({ type: 'expense', amount: egp(20000), accountId: mid.emergency.id, categoryId: 'exp_other', date: '2026-12-08' });
  assert.equal(byId(run(mid.f), 'emergency-fund').severity, 'info');
  assert.deepEqual(byId(run(mid.f), 'emergency-fund').action.params, { mode: 'manual', amount: egp(20000) });

  assert.equal(byId(run(healthy().f), 'emergency-fund'), undefined);
});

test('savings rate: previous month before day 20, current month after; success when on target', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'income', amount: egp(10000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-11-01' });
  f.tx({ type: 'expense', amount: egp(9500), accountId: bank.id, categoryId: 'exp_food', date: '2026-11-10' });
  const low = byId(run(f), 'savings-rate');
  assert.equal(low.severity, 'info');
  assert.ok(low.message.includes('نوفمبر 2026'));
  assert.ok(low.message.includes('5%'));
  assert.ok(low.message.includes('20%'));
  assert.ok(low.message.includes('1,500')); // 20% of 10,000 = 2,000 target vs 500 saved

  // after day 20 the current month counts; November is ignored
  const later = run(f, '2026-12-21');
  assert.equal(byId(later, 'savings-rate'), undefined); // December has no income yet

  f.tx({ type: 'income', amount: egp(10000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-01' });
  f.tx({ type: 'expense', amount: egp(3000), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-05' });
  const good = byId(run(f, '2026-12-21'), 'savings-rate');
  assert.equal(good.severity, 'success');
  assert.ok(good.message.includes('70%'));

  const spender = healthy();
  spender.f.tx({ type: 'income', amount: egp(5000), accountId: spender.bank.id, categoryId: 'inc_salary', date: '2026-11-01' });
  spender.f.tx({ type: 'expense', amount: egp(6000), accountId: spender.bank.id, categoryId: 'exp_food', date: '2026-11-02' });
  assert.equal(byId(run(spender.f), 'savings-rate').severity, 'warning');
});

test('budget overruns: one warning per over-budget category with stable ids, worst first, max three', () => {
  const { f, bank } = healthy();
  f.state.budgets.default = { exp_food: egp(1000), exp_dining: egp(500), exp_shopping: egp(2000), exp_clothes: egp(100), exp_gifts: egp(100) };
  f.tx({ type: 'expense', amount: egp(1500), accountId: bank.id, categoryId: 'exp_food', date: '2026-12-02' });
  f.tx({ type: 'expense', amount: egp(900), accountId: bank.id, categoryId: 'exp_dining', date: '2026-12-02' });
  f.tx({ type: 'expense', amount: egp(1900), accountId: bank.id, categoryId: 'exp_shopping', date: '2026-12-02' }); // 95%: warning level, not over
  f.tx({ type: 'expense', amount: egp(150), accountId: bank.id, categoryId: 'exp_clothes', date: '2026-12-02' });
  f.tx({ type: 'expense', amount: egp(140), accountId: bank.id, categoryId: 'exp_gifts', date: '2026-12-02' });
  const over = run(f).filter((i) => i.id.startsWith('budget-over:'));
  assert.deepEqual(ids(over), ['budget-over:exp_food', 'budget-over:exp_dining', 'budget-over:exp_clothes']);
  assert.equal(over.length, 3);
  assert.ok(!ids(over).includes('budget-over:exp_shopping'));
  assert.ok(over.every((i) => i.severity === 'warning' && i.action.route === 'budget'));
  const food = byId(over, 'budget-over:exp_food');
  assert.ok(food.message.includes('1,510') && food.message.includes('1,000') && food.message.includes('510'));
});

test('zakat due: danger once the hawl is reached; paid zakat clears it', () => {
  const { f, bank } = healthy({ zakatCalendar: 'gregorian', hawlStartDate: '2025-12-01' });
  f.tx({ type: 'income', amount: egp(200000), accountId: bank.id, categoryId: 'inc_business', date: '2026-02-01' });
  // gregorian hawl ends 2026-12-01 (+ rate 2.577%) and the nisab (85 g of 21K at 2,625 = 223,125) is exceeded
  const due = byId(run(f), 'zakat-due');
  assert.ok(due);
  assert.equal(due.severity, 'danger');
  assert.equal(due.action.route, 'zakat');
  assert.match(due.message, /متأخرة 8 أيام/);
  f.tx({ type: 'zakat', amount: egp(100000), accountId: bank.id, hawlKey: '2026-12-01', date: '2026-12-08' });
  assert.equal(byId(run(f), 'zakat-due'), undefined);
});

test('zakat soon: within 30 days of the hawl and above nisab only', () => {
  const { f, bank } = healthy({ hawlStartDate: '2026-01-17' });
  f.tx({ type: 'income', amount: egp(200000), accountId: bank.id, categoryId: 'inc_business', date: '2026-02-01' });
  const soon = byId(run(f), 'zakat-soon');
  assert.ok(soon);
  assert.equal(soon.severity, 'warning');
  assert.match(soon.message, /باقي \d+ يوم/);

  const far = healthy({ hawlStartDate: '2026-09-01' });
  far.f.tx({ type: 'income', amount: egp(200000), accountId: far.bank.id, categoryId: 'inc_business', date: '2026-02-01' });
  assert.equal(byId(run(far.f), 'zakat-soon'), undefined);

  const below = healthy({ hawlStartDate: '2026-01-17' });
  assert.equal(byId(run(below.f), 'zakat-soon'), undefined);
  assert.equal(byId(run(below.f), 'zakat-due'), undefined);
});

test('unpaid zakat of a closed hawl keeps nagging even when no hawl is due', () => {
  const { f } = healthy({ hawlStartDate: '2026-09-01' });
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-09-01', hawlEnd: '2026-08-20', due: egp(4000), net: egp(160000), nisab: egp(100000), rate: 2.5 }, f.env()));
  const i = byId(run(f), 'zakat-due');
  assert.ok(i);
  assert.ok(i.message.includes('4,000'));
});

test('hawl not set: only once wealth passes the nisab', () => {
  const { f, bank } = healthy();
  assert.equal(byId(run(f), 'hawl-not-set'), undefined);
  f.tx({ type: 'income', amount: egp(300000), accountId: bank.id, categoryId: 'inc_business', date: '2026-12-08' });
  const i = byId(run(f), 'hawl-not-set');
  assert.ok(i);
  assert.equal(i.action.route, 'zakat');
});

test('metal prices: missing (only when there is wealth) and stale', () => {
  const none = healthy({ metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: 0 }, metalPricesUpdatedAt: null });
  const m = byId(run(none.f), 'metal-price-missing');
  assert.ok(m);
  assert.equal(m.action.route, 'settings');
  assert.equal(byId(run(none.f), 'metal-price-stale'), undefined);
  const silver = healthy({ nisabBasis: 'silver', metalPrices: { gold24: egp(3000), gold21: 0, gold18: 0, silver: 0 } });
  assert.ok(byId(run(silver.f), 'metal-price-missing').message.includes('الفضة'));
  // the message names the price the nisab is valued from: the 21K gram by default, the 24K one on request
  assert.match(m.message, /^سعر جرام الذهب عيار 21 مش متسجل، فمش هنعرف النصاب/);
  const pure = healthy({ nisabGoldKarat: 24, metalPrices: { gold24: 0, gold21: egp(2625), gold18: 0, silver: 0 } });
  assert.match(byId(run(pure.f), 'metal-price-missing').message, /^سعر جرام الذهب عيار 24 مش متسجل/);
  // with karat 21, a 24K price is enough (the 21K price is worked out from it): nothing is missing
  const from24 = healthy({ metalPrices: { gold24: egp(3000), gold21: 0, gold18: 0, silver: 0 } });
  assert.equal(byId(run(from24.f), 'metal-price-missing'), undefined);

  const fresh = fixture({ today: TODAY });
  assert.equal(byId(run(fresh), 'metal-price-missing'), undefined);

  const stale = healthy({ metalPricesUpdatedAt: '2026-11-01' });
  const s = byId(run(stale.f), 'metal-price-stale');
  assert.ok(s);
  assert.ok(s.message.includes('38'));
  assert.equal(byId(run(stale.f), 'metal-price-missing'), undefined);
});

test('maturity within 14 days (and overdue) per holding; far ones ignored', () => {
  const { f } = healthy();
  const dep = (name, maturityDate) => f.holding({
    name, assetClass: 'islamic_deposit', unit: 'egp', price: 100, openingQuantity: 20000, openingCost: egp(20000), openingDate: '2026-01-01', maturityDate,
  });
  const soon = dep('شهادة قريبة', '2026-12-16');
  const imminent = dep('شهادة بكرة', '2026-12-10');
  const late = dep('شهادة فاتت', '2026-12-05');
  dep('شهادة بعيدة', '2027-03-01');
  const list = run(f);
  const m = list.filter((i) => i.id.startsWith('maturity:'));
  assert.deepEqual(ids(m).sort(), [`maturity:${soon.id}`, `maturity:${imminent.id}`, `maturity:${late.id}`].sort());
  assert.equal(byId(m, `maturity:${soon.id}`).severity, 'info');
  assert.equal(byId(m, `maturity:${imminent.id}`).severity, 'warning');
  assert.equal(byId(m, `maturity:${late.id}`).severity, 'warning');
  assert.ok(byId(m, `maturity:${late.id}`).message.includes('استحق'));
  assert.ok(byId(m, `maturity:${soon.id}`).message.includes('20,000'));
  assert.equal(byId(m, `maturity:${soon.id}`).action.route, 'investments');
  assert.deepEqual(byId(m, `maturity:${soon.id}`).action.params, { holdingId: soon.id });
});

test('rebalance: shows the biggest drift when the long-term portfolio is off target', () => {
  const { f } = healthy();
  f.holding({ name: 'ذهب', assetClass: 'gold', unit: 'g', karat: 21, price: egp(2625), openingQuantity: 20, openingCost: egp(40000), openingDate: '2026-01-01', priceSource: 'manual' });
  const r = byId(run(f), 'rebalance');
  assert.ok(r);
  assert.equal(r.severity, 'info');
  assert.equal(r.action.route, 'plan');
  assert.match(r.message, /%/);
  assert.equal(byId(run(healthy().f), 'rebalance'), undefined);
});

test('noncompliant holdings: danger, advise exit and purification', () => {
  const { f } = healthy();
  const bad = f.holding({ name: 'سهم بنك تقليدي', assetClass: 'stock', shariaStatus: 'noncompliant', price: egp(50), openingQuantity: 100, openingCost: egp(4000), openingDate: '2026-01-01' });
  const i = byId(run(f), `noncompliant:${bad.id}`);
  assert.ok(i);
  assert.equal(i.severity, 'danger');
  assert.ok(i.title.includes('سهم بنك تقليدي'));
  assert.ok(i.message.includes('5,000'));
  assert.ok(i.message.includes('تخلّص من عائده المحرّم'));
  // one wording on every screen (holding form, investments, purification, advice): exit, not "better" or "safer"
  assert.ok(i.message.includes('اخرج منه في أقرب فرصة'), 'exiting is required, not just better');
  assert.ok(i.title.includes('غير متوافق حسب قواعد ميزان'));
  assert.ok(!i.message.includes('الأفضل') && !i.message.includes('الأحوط'));
  assert.equal(i.action.route, 'investments');
  // review status is not flagged here, and a sold-out noncompliant holding is ignored
  f.holding({ name: 'تحت المراجعة', assetClass: 'stock', shariaStatus: 'review', price: egp(50), openingQuantity: 10, openingCost: egp(400), openingDate: '2026-01-01' });
  assert.equal(run(f).filter((x) => x.id.startsWith('noncompliant:')).length, 1);
});

test('purification remaining', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-08' });
  const p = byId(run(f), 'purification');
  assert.ok(p);
  assert.ok(p.message.includes('500'));
  f.tx({ type: 'charity', amount: egp(500), accountId: bank.id, purification: true, date: '2026-12-08' });
  assert.equal(byId(run(f), 'purification'), undefined);
});

test('profits with an unknown purification percentage: an info insight asks for it', () => {
  const { f, bank } = healthy();
  const stock = f.holding({ name: 'سهم شركة أسمنت', assetClass: 'stock', price: egp(50) });
  stock.purificationPct = null; // unknown, not a declared 0%
  f.tx({ type: 'buy', amount: egp(5000), accountId: bank.id, holdingId: stock.id, quantity: 100, date: '2026-06-01' });
  f.tx({ type: 'profit', amount: egp(300), accountId: bank.id, holdingId: stock.id, date: '2026-12-08' });
  const i = byId(run(f), 'purification-pct-missing');
  assert.ok(i);
  assert.equal(i.severity, 'info');
  assert.ok(i.message.includes('سهم شركة أسمنت'));
  assert.deepEqual(i.action, { label: 'افتح الاستثمارات', route: 'investments', params: { holdingId: stock.id } });
  assert.equal(byId(run(f), 'purification'), undefined, 'nothing is owed until the percentage is known');
  stock.purificationPct = 0; // a declared 0% is respected
  assert.equal(byId(run(f), 'purification-pct-missing'), undefined);
});

test('debts: overdue (mine = danger, theirs = warning) and due within 7 days', () => {
  const { f } = healthy();
  const mine = f.debt({ direction: 'i_owe', person: 'عمرو', openingAmount: egp(1000), date: '2026-10-01', dueDate: '2026-12-01' });
  const theirs = f.debt({ direction: 'owed_to_me', person: 'خالد', openingAmount: egp(2000), date: '2026-10-01', dueDate: '2026-11-20', collectible: true });
  const soonMine = f.debt({ direction: 'i_owe', person: 'سمير', openingAmount: egp(700), date: '2026-12-01', dueDate: '2026-12-11' });
  const soonTheirs = f.debt({ direction: 'owed_to_me', person: 'منى', openingAmount: egp(300), date: '2026-12-01', dueDate: '2026-12-14' });
  f.debt({ direction: 'i_owe', person: 'بعيد', openingAmount: egp(300), date: '2026-12-01', dueDate: '2027-02-14' });
  f.debt({ direction: 'i_owe', person: 'مقفول', openingAmount: egp(300), date: '2026-10-01', dueDate: '2026-11-01', closed: true });
  const list = run(f);
  const d = list.filter((i) => /^debt-/.test(i.id));
  assert.deepEqual(ids(d).sort(), [`debt-overdue:${mine.id}`, `debt-overdue:${theirs.id}`, `debt-due:${soonMine.id}`, `debt-due:${soonTheirs.id}`].sort());
  assert.equal(byId(d, `debt-overdue:${mine.id}`).severity, 'danger');
  assert.equal(byId(d, `debt-overdue:${theirs.id}`).severity, 'warning');
  assert.equal(byId(d, `debt-due:${soonMine.id}`).severity, 'warning'); // 2 days
  assert.equal(byId(d, `debt-due:${soonTheirs.id}`).severity, 'info');
  assert.ok(byId(d, `debt-overdue:${mine.id}`).message.includes('1,000'));
  assert.ok(byId(d, `debt-due:${soonMine.id}`).message.includes('700'));
  assert.equal(byId(d, `debt-due:${soonMine.id}`).action.route, 'debts');
});

test('recurring pending names the rules', () => {
  const { f, bank } = healthy();
  f.recurring({
    name: 'إنترنت', template: { type: 'expense', amount: egp(300), accountId: bank.id, categoryId: 'exp_utilities' },
    frequency: 'monthly', interval: 1, startDate: '2026-12-05', nextDate: '2026-12-05',
  });
  const r = byId(run(f), 'recurring-pending');
  assert.ok(r);
  assert.ok(r.message.includes('إنترنت'));
  assert.equal(r.action.route, 'transactions');
});

test('backup reminder: stale, never with many transactions, never with few, and fresh', () => {
  const stale = healthy({ lastBackupAt: '2026-11-20T10:00:00.000Z' });
  const b = byId(run(stale.f), 'backup');
  assert.ok(b);
  assert.ok(b.message.includes('19'));
  assert.equal(b.action.route, 'settings');
  assert.equal(byId(run(healthy({ lastBackupAt: '2026-11-26T10:00:00.000Z' }).f), 'backup'), undefined);
  assert.ok(byId(run(healthy({ lastBackupAt: '2026-11-25T10:00:00.000Z' }).f), 'backup')); // exactly 14 days

  const never = healthy({ lastBackupAt: null });
  assert.equal(byId(run(never.f), 'backup'), undefined); // 1 transaction only
  for (let i = 0; i < 20; i += 1) never.f.tx({ type: 'expense', amount: egp(5), accountId: never.bank.id, categoryId: 'exp_food', date: '2026-12-08' });
  assert.ok(byId(run(never.f), 'backup'));
});

test('zakat al-fitr reminder only in Ramadan (Hijri month 9)', () => {
  const { f } = healthy();
  assert.equal(byId(run(f, '2026-12-09'), 'zakat-fitr'), undefined);
  // 2026-02-25 is 8 Ramadan 1447
  const ram = byId(computeInsights(f.state, '2026-02-25'), 'zakat-fitr');
  assert.ok(ram);
  assert.equal(ram.action.route, 'zakat');
  assert.ok(ram.message.includes('عنك وعن كل من تلزمك نفقته'), 'for oneself and those one supports');
  assert.ok(!ram.message.includes('كل فرد في بيتك'));
  assert.equal(byId(computeInsights(f.state, '2026-04-10'), 'zakat-fitr'), undefined);
});

test('log nudge: only when there were transactions but none in the last 3 days', () => {
  const { f } = healthy();
  assert.equal(byId(run(f), 'log-nudge'), undefined); // logged yesterday
  assert.equal(byId(run(f, '2026-12-10'), 'log-nudge'), undefined); // 2 days
  assert.equal(byId(run(f, '2026-12-11'), 'log-nudge').severity, 'info'); // 3 days
  assert.ok(byId(run(f, '2026-12-11'), 'log-nudge').message.includes('3'));
  const empty = fixture();
  assert.equal(byId(run(empty), 'log-nudge'), undefined);
  // future-dated entries are not "before"
  const future = fixture();
  const acc = future.account({ type: 'bank', openingBalance: 100, openingDate: '2026-01-01' });
  future.tx({ type: 'expense', amount: 100, accountId: acc.id, categoryId: 'exp_food', date: '2027-01-01' });
  assert.equal(byId(run(future), 'log-nudge'), undefined);
});

test('all-good disappears as soon as something needs attention', () => {
  const { f } = healthy({ lastBackupAt: null });
  assert.ok(byId(run(f), 'all-good'));
  const noBackup = healthy({ lastBackupAt: '2026-10-01T00:00:00.000Z' });
  const list = run(noBackup.f);
  assert.equal(byId(list, 'all-good'), undefined);
  assert.ok(byId(list, 'backup'));
});

test('sorting: danger, warning, info, success; then priority; deterministic', () => {
  const { f, bank } = healthy({ lastBackupAt: '2026-10-01T00:00:00.000Z' });
  f.holding({ name: 'سهم', assetClass: 'stock', shariaStatus: 'noncompliant', price: egp(50), openingQuantity: 100, openingCost: egp(4000), openingDate: '2026-01-01' });
  f.tx({ type: 'income', amount: egp(25000), accountId: bank.id, categoryId: 'inc_freelance', date: '2026-12-08' });
  f.tx({ type: 'income', amount: egp(10000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-11-01' });
  const list = run(f);
  const rank = list.map((i) => SEVERITIES.indexOf(i.severity));
  assert.deepEqual(rank, [...rank].sort((a, b) => a - b));
  for (let i = 1; i < list.length; i += 1) {
    if (list[i].severity === list[i - 1].severity) assert.ok(list[i].priority >= list[i - 1].priority);
  }
  assert.equal(list[0].severity, 'danger');
  assert.deepEqual(ids(run(f)), ids(list));
});

test('shape: ids are unique, routes valid, messages short Arabic with an icon, input is not mutated', () => {
  const s = deepFreeze(buildDemoState());
  const lists = [computeInsights(s, TODAY), computeInsights(s, '2026-02-25'), computeInsights(s, '2027-03-01')];
  for (const list of lists) {
    assert.equal(new Set(ids(list)).size, list.length);
    for (const i of list) {
      assert.ok(SEVERITIES.includes(i.severity), i.id);
      assert.ok(i.icon && i.title && i.message, i.id);
      assert.match(i.title + i.message, /[؀-ۿ]/);
      assert.ok(i.message.length <= 140, `${i.id}: ${i.message.length}`);
      assert.ok(Number.isFinite(i.priority));
      if (i.action) {
        assert.ok(i.action.label);
        assert.ok(ROUTES.includes(i.action.route), i.action.route);
      }
    }
  }
});

test('Arabic digits setting is honored in messages', () => {
  const { f, bank } = healthy({ digits: 'arab' });
  f.tx({ type: 'income', amount: egp(25000), accountId: bank.id, categoryId: 'inc_freelance', date: '2026-12-08' });
  const idle = byId(run(f), 'idle-money');
  assert.match(idle.message, /٢٥٬٤٩٠/);
  assert.doesNotMatch(idle.message, /[0-9]/);
});

test('demo state: sensible insights (zakat approaching, idle money, purification, emergency fund)', () => {
  const list = computeInsights(buildDemoState(), TODAY);
  const got = ids(list);
  for (const id of ['zakat-soon', 'idle-money', 'purification', 'emergency-fund']) assert.ok(got.includes(id), id);
  assert.ok(!got.includes('all-good'));
  assert.ok(list.every((i) => i.severity !== 'danger'));
  if (process.env.PRINT_INSIGHTS) for (const i of list) console.log(i.severity, i.id, '|', i.title, '|', i.message);
});

test('passing a derive() object gives identical results and reuses its computations', () => {
  const s = buildDemoState();
  const d = derive(s, TODAY);
  const viaD = computeInsights(s, TODAY, d);
  assert.deepEqual(viaD, computeInsights(s, TODAY));
  assert.deepEqual(d.insights, viaD);
});

// --- multi-currency (SPEC 13.4) -------------------------------------------------------------------------

test('a currency in use with no saved rate: warning pointing at the fx settings', () => {
  const { f } = healthy();
  f.account({ type: 'bank', currency: 'SAR', name: 'الراجحي', openingBalance: sar(100), openingDate: '2026-01-01' });
  const list = run(f);
  const it = byId(list, 'fx-missing:SAR');
  assert.ok(it);
  assert.equal(it.severity, 'warning');
  assert.ok(it.message.includes('حدد سعر الريال بالجنيه عشان الحسابات تبقى مظبوطة'));
  assert.deepEqual(it.action.route, 'settings');
  assert.deepEqual(it.action.params, { section: 'fx' });
  assert.equal(byId(list, 'fx-stale:SAR'), undefined);
  assert.equal(byId(list, 'all-good'), undefined);
});

test('a stale rate: info; a fresh rate or an unused currency: nothing', () => {
  const { f } = healthy({ fxRates: [{ date: '2026-11-01', currency: 'SAR', rate: 14.2 }] });
  f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(100), openingDate: '2026-01-01' });
  const it = byId(run(f), 'fx-stale:SAR');
  assert.ok(it);
  assert.equal(it.severity, 'info');
  assert.equal(it.action.route, 'settings');
  assert.deepEqual(it.action.params, { section: 'fx' });
  assert.equal(byId(run(f), 'fx-missing:SAR'), undefined);
  const fresh = healthy({ fxRates: [{ date: '2026-12-05', currency: 'SAR', rate: 14.3 }] });
  fresh.f.account({ type: 'bank', currency: 'SAR', openingBalance: sar(100), openingDate: '2026-01-01' });
  assert.deepEqual(ids(run(fresh.f)).filter((i) => i.startsWith('fx-')), []);
  const unused = healthy();
  assert.deepEqual(ids(run(unused.f)), ['all-good']);
});

test('idle money held in another currency is named in the idle insight', () => {
  const { f } = healthy({ fxRates: sarRates() });
  const riyal = f.account({ type: 'bank', currency: 'SAR', name: 'الراجحي', openingBalance: sar(2000), openingDate: '2026-01-01' });
  f.tx({ type: 'expense', amount: sar(1), accountId: riyal.id, categoryId: 'exp_food', date: '2026-12-08' });
  const idle = byId(run(f), 'idle-money');
  assert.ok(idle);
  assert.match(idle.message, /ر\.س/);
  assert.match(idle.message, /بـريال/);
});

test('single-currency idle copy is unchanged (no currency mention)', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'income', amount: egp(25000), accountId: bank.id, categoryId: 'inc_freelance', date: '2026-12-08' });
  assert.doesNotMatch(byId(run(f), 'idle-money').message, /منها|ر\.س/);
});

test('debts and holdings in another currency are named in their own currency, at their native amount (regression)', () => {
  const { f } = healthy({ fxRates: sarRates() });
  const owe = f.debt({ direction: 'i_owe', person: 'أبو فهد', currency: 'SAR', openingAmount: sar(1000), date: '2026-10-01', dueDate: '2026-12-01' });
  const lent = f.debt({ direction: 'owed_to_me', person: 'سعد', currency: 'SAR', openingAmount: sar(300), date: '2026-12-01', dueDate: '2026-12-11' });
  const pound = f.debt({ direction: 'i_owe', person: 'عمرو', openingAmount: egp(700), date: '2026-12-01', dueDate: '2026-12-12' });
  const dep = f.holding({
    name: 'صندوق نقدي بالريال', assetClass: 'islamic_deposit', currency: 'SAR', price: 100, openingQuantity: 5000, openingCost: sar(5000), openingDate: '2026-01-01', maturityDate: '2026-12-16',
  });
  const bad = f.holding({ name: 'سهم بنك ربوي', assetClass: 'stock', currency: 'SAR', shariaStatus: 'noncompliant', price: sar(40), openingQuantity: 50, openingCost: sar(1800), openingDate: '2026-01-01' });
  const list = run(f);
  const msg = (id) => byId(list, id).message;
  // riyal amounts were printed as pounds ("1,000 ج.م" for 1,000 riyals)
  assert.match(msg(`debt-overdue:${owe.id}`), /⁦1,000⁩ ر\.س/);
  assert.match(msg(`debt-due:${lent.id}`), /⁦300⁩ ر\.س/);
  assert.match(msg(`maturity:${dep.id}`), /⁦5,000⁩ ر\.س/);
  assert.match(msg(`noncompliant:${bad.id}`), /⁦2,000⁩ ر\.س/);
  for (const id of [`debt-overdue:${owe.id}`, `debt-due:${lent.id}`, `maturity:${dep.id}`, `noncompliant:${bad.id}`]) assert.doesNotMatch(msg(id), /ج\.م/, id);
  // a pound debt next to them keeps the pound
  assert.match(msg(`debt-due:${pound.id}`), /⁦700⁩ ج\.م/);
});

// ---------------------------------------------------------------------------
// final review
// ---------------------------------------------------------------------------

test('an amount under one pound keeps its piasters, so money still owed never reads as 0', () => {
  const { f, bank } = healthy();
  f.tx({ type: 'income', amount: egp(0.4), accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-08' });
  const p = byId(run(f), 'purification');
  assert.ok(p);
  assert.ok(p.message.includes('0.40'), p.message);
});

test('settings actions open their own section (metals, data)', () => {
  const stale = healthy({ metalPricesUpdatedAt: '2026-11-01', lastBackupAt: '2026-11-01T10:00:00.000Z' });
  const staleInsight = byId(run(stale.f), 'metal-price-stale');
  assert.deepEqual(staleInsight.action, { label: 'حدّث أسعار الذهب والفضة', route: 'settings', params: { section: 'metals' } });
  // the message says which prices, like the button: the gold and silver gram prices the nisab and zakat use
  assert.match(staleInsight.message, /^آخر تحديث من .+\. حدّث أسعار الذهب والفضة عشان النصاب والزكاة يبقوا دقيقين$/);
  assert.doesNotMatch(staleInsight.message, /حدّث الأسعار/);
  assert.deepEqual(byId(run(stale.f), 'backup').action.params, { section: 'data' });
  const none = healthy({ metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: 0 }, metalPricesUpdatedAt: null });
  assert.deepEqual(byId(run(none.f), 'metal-price-missing').action.params, { section: 'metals' });
});

test('zakat soon shows this hawl\'s estimate only; zakat still owed from a closed hawl is its own insight', () => {
  const { f, bank } = healthy({ hawlStartDate: '2026-01-17' });
  f.tx({ type: 'income', amount: egp(200000), accountId: bank.id, categoryId: 'inc_business', date: '2026-02-01' });
  f.state.zakatRecords.push(makeZakatRecord({ hawlStart: '2025-01-28', hawlEnd: '2026-01-17', due: egp(4000), net: egp(160000), nisab: egp(100000), rate: 2.5 }, f.env()));
  const list = run(f);
  const owed = byId(list, 'zakat-due');
  assert.equal(owed.title, 'عليك زكاة متبقية');
  assert.ok(owed.message.includes('4,000'), owed.message);
  const soon = byId(list, 'zakat-soon');
  const { zakat } = derive(f.state, TODAY);
  assert.ok(zakat.remainingCurrent > 0 && zakat.unpaidRecordsTotal === egp(4000));
  const pounds = (minor) => formatMoney(Math.round(minor / 100) * 100, { currency: 'EGP' });
  assert.ok(soon.message.includes(pounds(zakat.remainingCurrent)), soon.message);
  assert.ok(!soon.message.includes(pounds(zakat.remainingCurrent + egp(4000))), 'never folded into the next hawl');
});

test('a hawl that ended on a past day asks for the metal price of that day', () => {
  const { f } = healthy({ hawlStartDate: '2025-12-20', metalPricesUpdatedAt: '2026-12-19' }); // due 2026-12-09
  const s = byId(run(f, '2026-12-20'), 'metal-price-stale');
  assert.ok(s);
  assert.equal(s.title, 'محتاج سعر الذهب يوم الحول');
  assert.match(s.message, /\(9 ديسمبر 2026\)/);
  assert.match(s.message, /19 ديسمبر 2026/);
  assert.deepEqual(s.action.params, { section: 'metals' });
});

test('rebalance and non-target: the same holdings as the rebalancing plan', () => {
  const { f } = healthy();
  const add = (assetClass, pounds, more = {}) => f.holding({
    assetClass, unit: 'unit', openingQuantity: 1000, price: egp(pounds / 1000), openingCost: egp(pounds), openingDate: '2026-01-01',
    priceDate: '2026-12-01', purificationPct: 0, ...more,
  });
  // the balanced profile on target, plus a compliant stock outside the target
  add('islamic_deposit', 200000); add('money_market', 50000); add('sukuk', 200000); add('gold', 200000); add('equity_fund', 350000);
  add('stock', 70000, { name: 'سهم' });
  const list = run(f);
  assert.equal(byId(list, 'rebalance'), undefined, 'a class outside the target never counts as drift');
  const nt = byId(list, 'non-target');
  assert.ok(nt);
  assert.equal(nt.severity, 'info');
  assert.match(nt.message, /أسهم برا توزيعك المستهدف \(7% من محفظتك الطويلة\)/);
  assert.deepEqual(nt.action, { label: 'خصّص التوزيع', route: 'settings', params: { section: 'investing' } });
  // a small one (within the band) is not worth a hint
  const small = healthy();
  const addSmall = (assetClass, pounds) => small.f.holding({
    assetClass, unit: 'unit', openingQuantity: 1000, price: egp(pounds / 1000), openingCost: egp(pounds), openingDate: '2026-01-01', priceDate: '2026-12-01', purificationPct: 0,
  });
  addSmall('islamic_deposit', 200000); addSmall('money_market', 50000); addSmall('sukuk', 200000); addSmall('gold', 200000); addSmall('equity_fund', 350000);
  addSmall('stock', 30000);
  assert.equal(byId(run(small.f), 'non-target'), undefined);
});

test('counts read as Arabic: one, the dual alone, 3 to 10 plural, 11 and up singular', () => {
  // the zakat-due insight counts the days late; the recurring insight counts the pending operations
  const late = (days) => {
    const { f, bank } = healthy({ zakatCalendar: 'gregorian', hawlStartDate: '2025-12-01' }); // due 2026-12-01
    f.tx({ type: 'income', amount: egp(200000), accountId: bank.id, categoryId: 'inc_business', date: '2026-02-01' });
    return byId(run(f, `2026-12-${String(1 + days).padStart(2, '0')}`), 'zakat-due').message;
  };
  assert.match(late(1), /\(متأخرة يوم واحد\)/);
  assert.match(late(2), /\(متأخرة يومين\)/);
  assert.match(late(3), /\(متأخرة 3 أيام\)/);
  assert.match(late(12), /\(متأخرة 12 يوم\)/);
  const { f, bank } = healthy();
  const rule = (name) => f.recurring({
    name, frequency: 'monthly', startDate: '2026-12-01', template: { type: 'expense', amount: egp(100), accountId: bank.id, categoryId: 'exp_food' },
  });
  rule('نت');
  assert.match(byId(run(f), 'recurring-pending').message, /فيه عملية واحدة جه معادها/);
  rule('كهربا');
  assert.match(byId(run(f), 'recurring-pending').message, /فيه عمليتين جه معادها/);
  // an empty emergency fund names its target in months
  const empty = fixture({ today: TODAY, settings: { estimatedMonthlyExpenses: egp(10000), emergencyMonths: 2 } });
  empty.account({ type: 'bank', name: 'بنك', openingBalance: egp(12000), openingDate: '2026-01-01' });
  const em = run(empty).find((i) => i.id.startsWith('emergency'));
  assert.ok(em, ids(run(empty)).join());
  assert.match(em.message, /\(شهرين مصاريف\)/);
  // a part-filled fund counts whole months the same way; a fraction stays "1.5 شهر"
  const covers = (pounds) => {
    const { f, emergency } = healthy();
    emergency.openingBalance = egp(pounds);
    const it = byId(run(f), 'emergency-fund');
    assert.ok(it, `${pounds}: ${ids(run(f)).join()}`);
    return it.message;
  };
  assert.match(covers(10000), /^بيغطي شهر واحد من 6\./);
  assert.match(covers(20000), /^بيغطي شهرين من 6\./);
  assert.match(covers(30000), /^بيغطي 3 شهور من 6\./);
  assert.match(covers(15000), /^بيغطي 1\.5 شهر من 6\./);
});
