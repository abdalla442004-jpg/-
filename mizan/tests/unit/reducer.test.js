import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { reduce, ValidationError, ACTION_TYPES } from '../../src/state/reducer.js';
import { createEmptyState } from '../../src/core/schema.js';
import { debtBalances, accountBalance } from '../../src/domain/ledger.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const NOW = '2026-12-09T10:00:00.000Z';
function mk() {
  const f = fixture();
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  const run = (state, action) => reduce(deepFreeze(state), action, env());
  return { f, env, run };
}
const bad = (fn, field) => assert.throws(fn, (e) => e instanceof ValidationError && (field === undefined || e.field === field) && /[؀-ۿ]/.test(e.message));

function base() {
  const m = mk();
  const cash = m.f.account({ name: 'كاش', type: 'cash', openingBalance: egp(1000) });
  const bank = m.f.account({ name: 'بنك', type: 'bank', openingBalance: egp(5000) });
  return { ...m, cash, bank, state: m.f.state };
}

test('unknown action throws a plain Error; all spec actions are registered', () => {
  const { run, state } = base();
  assert.throws(() => run(state, { type: 'nope' }), (e) => !(e instanceof ValidationError) && e instanceof Error);
  assert.throws(() => run(state, null), Error);
  assert.equal(ACTION_TYPES.length, 33);
});

test('every action leaves the (deep-frozen) input untouched and sets meta.updatedAt', () => {
  const { run, state, cash } = base();
  const next = run(state, { type: 'account/add', account: { name: 'محفظة', type: 'wallet' } });
  assert.notEqual(next, state);
  assert.equal(next.meta.updatedAt, NOW);
  assert.equal(state.accounts.length, 2);
  assert.equal(next.accounts.length, 3);
  assert.equal(next.transactions, state.transactions); // untouched collections keep identity
  assert.equal(next.accounts[0], state.accounts[0]);
  assert.equal(cash.id, next.accounts[0].id);
});

// ---------------- settings / meta ----------------

test('settings/update merges, validates ranges and stamps metal prices', () => {
  const { run, state } = base();
  let s = run(state, { type: 'settings/update', patch: { emergencyMonths: 8, theme: 'dark', expectedReturns: { gold: 5 } } });
  assert.equal(s.settings.emergencyMonths, 8);
  assert.equal(s.settings.expectedReturns.gold, 5);
  assert.equal(s.settings.expectedReturns.sukuk, state.settings.expectedReturns.sukuk); // merged one level
  assert.equal(s.settings.metalPricesUpdatedAt, null);
  s = run(s, { type: 'settings/update', patch: { metalPrices: { gold21: 500000 } } });
  assert.equal(s.settings.metalPrices.gold21, 500000);
  assert.equal(s.settings.metalPrices.silver, 0);
  assert.equal(s.settings.metalPricesUpdatedAt, '2026-12-09');
  s = run(s, { type: 'settings/update', patch: { hawlStartDate: '2026-01-01', payday: 0, emergencyMonths: 24 } });
  assert.equal(s.settings.hawlStartDate, '2026-01-01');
  for (const patch of [
    { emergencyMonths: 25 }, { emergencyMonths: -1 }, { payday: 32 }, { payday: 1.5 }, { operatingBufferPct: 101 },
    { savingsTargetPct: -1 }, { digits: 'x' }, { theme: 'blue' }, { nisabBasis: 'bronze' }, { zakatCalendar: 'x' },
    { zakatJewelry: 'x' }, { riskProfile: 'wild' }, { expectedReturns: { gold: 101 } }, { metalPrices: { gold21: -1 } },
    { metalPrices: { platinum: 1 } }, { hawlStartDate: 'nope' }, { minActionAmount: 1.5 },
  ]) bad(() => run(state, { type: 'settings/update', patch }));
  bad(() => run(state, { type: 'settings/update' }), 'patch');
});

test('meta/update only accepts onboarded and demo booleans', () => {
  const { run, state } = base();
  const s = run(state, { type: 'meta/update', patch: { onboarded: true, demo: true, createdAt: 'x' } });
  assert.equal(s.meta.onboarded, true);
  assert.equal(s.meta.demo, true);
  assert.equal(s.meta.createdAt, state.meta.createdAt);
  bad(() => run(state, { type: 'meta/update', patch: { onboarded: 'yes' } }));
});

// ---------------- accounts ----------------

test('account add/update/delete with validation', () => {
  const { run, state, cash, bank } = base();
  bad(() => run(state, { type: 'account/add', account: { name: '  ' } }), 'name');
  bad(() => run(state, { type: 'account/add', account: { name: 'x', goalId: 'missing' } }), 'goalId');
  let s = run(state, { type: 'account/add', account: { name: ' توفير ', type: 'savings', expectedReturnPct: 5, id: 'hack' } });
  const added = s.accounts[2];
  assert.notEqual(added.id, 'hack');
  assert.equal(added.name, 'توفير');
  assert.equal(added.expectedReturnPct, 5);
  assert.equal(added.createdAt, NOW);

  s = run(s, { type: 'account/update', id: added.id, patch: { id: 'zzz', name: 'توفير 2', createdAt: 'x', archived: true } });
  const upd = s.accounts.find((a) => a.id === added.id);
  assert.equal(upd.name, 'توفير 2');
  assert.equal(upd.createdAt, NOW); // kept from the original (added at NOW)
  assert.equal(upd.archived, true);
  assert.equal(s.accounts.some((a) => a.id === 'zzz'), false);
  bad(() => run(s, { type: 'account/update', id: cash.id, patch: { name: '' } }), 'name');
  bad(() => run(s, { type: 'account/update', id: 'nope', patch: {} }), 'id');

  s = run(s, { type: 'account/delete', id: added.id });
  assert.equal(s.accounts.length, 2);
  // referenced -> refused
  s = run(s, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-01' } });
  bad(() => run(s, { type: 'account/delete', id: cash.id }), 'id');
  s = run(s, { type: 'tx/add', tx: { type: 'transfer', amount: 100, accountId: cash.id, toAccountId: bank.id, date: '2026-12-01' } });
  bad(() => run(s, { type: 'account/delete', id: bank.id }), 'id');
});

// ---------------- categories & budgets ----------------

test('category add/update/delete reassigns transactions and drops budgets', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'category/add', category: { name: '', kind: 'expense' } }), 'name');
  bad(() => run(state, { type: 'category/add', category: { name: 'x', kind: 'weird' } }), 'kind');
  let s = run(state, { type: 'category/add', category: { name: 'قهوة', kind: 'expense', system: true } });
  const cat = s.categories.at(-1);
  assert.equal(cat.system, false);
  assert.equal(cat.name, 'قهوة');
  s = run(s, { type: 'budget/set', month: 'default', categoryId: cat.id, amount: egp(300) });
  s = run(s, { type: 'budget/set', month: '2026-12', categoryId: cat.id, amount: egp(400) });
  s = run(s, { type: 'tx/add', tx: { type: 'expense', amount: 500, accountId: cash.id, categoryId: cat.id, date: '2026-12-01' } });
  // kind immutable once used; free to change otherwise
  bad(() => run(s, { type: 'category/update', id: cat.id, patch: { kind: 'income' } }), 'kind');
  const renamed = run(s, { type: 'category/update', id: cat.id, patch: { name: 'قهوة وشاي', icon: '☕' } });
  assert.equal(renamed.categories.find((c) => c.id === cat.id).name, 'قهوة وشاي');
  bad(() => run(s, { type: 'category/update', id: cat.id, patch: { name: ' ' } }), 'name');
  const unusedKind = run(state, { type: 'category/add', category: { name: 'ص', kind: 'expense' } });
  const flipped = run(unusedKind, { type: 'category/update', id: unusedKind.categories.at(-1).id, patch: { kind: 'income' } });
  assert.equal(flipped.categories.at(-1).kind, 'income');

  bad(() => run(s, { type: 'category/delete', id: 'exp_food' }), 'id'); // system
  const d = run(s, { type: 'category/delete', id: cat.id });
  assert.equal(d.categories.some((c) => c.id === cat.id), false);
  assert.equal(d.transactions.at(-1).categoryId, 'exp_other');
  assert.equal(cat.id in d.budgets.default, false);
  assert.equal(cat.id in (d.budgets['2026-12'] || {}), false);
});

test('budget/set and budget/copy', () => {
  const { run, state } = base();
  bad(() => run(state, { type: 'budget/set', month: '2026-13', categoryId: 'exp_food', amount: 1 }), 'month');
  bad(() => run(state, { type: 'budget/set', month: 'default', categoryId: 'nope', amount: 1 }), 'categoryId');
  bad(() => run(state, { type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: -5 }), 'amount');
  bad(() => run(state, { type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: 1.5 }), 'amount');
  let s = run(state, { type: 'budget/set', month: '2026-12', categoryId: 'exp_food', amount: egp(2000) });
  s = run(s, { type: 'budget/set', month: '2026-12', categoryId: 'exp_transport', amount: egp(500) });
  assert.deepEqual(s.budgets['2026-12'], { exp_food: 200000, exp_transport: 50000 });
  assert.deepEqual(state.budgets, { default: {} });
  s = run(s, { type: 'budget/set', month: '2026-12', categoryId: 'exp_food', amount: null });
  assert.deepEqual(s.budgets['2026-12'], { exp_transport: 50000 });
  s = run(s, { type: 'budget/set', month: '2026-12', categoryId: 'exp_transport', amount: null });
  assert.equal('2026-12' in s.budgets, false); // empty overrides removed
  assert.ok(s.budgets.default);

  s = run(s, { type: 'budget/set', month: '2026-11', categoryId: 'exp_food', amount: 100 });
  const c = run(s, { type: 'budget/copy', from: '2026-11', to: '2026-12' });
  assert.deepEqual(c.budgets['2026-12'], { exp_food: 100 });
  assert.notEqual(c.budgets['2026-12'], c.budgets['2026-11']);
  bad(() => run(s, { type: 'budget/copy', from: '2026-10', to: '2026-12' }), 'from');
  bad(() => run(s, { type: 'budget/copy', from: '2026-11', to: '2026-11' }), 'to');
  bad(() => run(s, { type: 'budget/copy', from: 'x', to: '2026-11' }), 'from');
});

// ---------------- transactions ----------------

test('tx/add happy paths and normalization', () => {
  const { run, state, cash, bank } = base();
  let s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: egp(50), accountId: cash.id, categoryId: 'exp_food', date: '2026-12-02', note: ' غدا ', tags: ['a'] } });
  const t = s.transactions[0];
  assert.match(t.id, /^tx_/);
  assert.equal(t.note, 'غدا');
  assert.equal(t.createdAt, NOW);
  assert.equal(t.updatedAt, NOW);
  assert.equal(accountBalance(s, cash.id), egp(950));
  // missing / unknown category -> fallback
  s = run(s, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-02' } });
  assert.equal(s.transactions[1].categoryId, 'exp_other');
  s = run(s, { type: 'tx/add', tx: { type: 'income', amount: 100, accountId: cash.id, categoryId: 'ghost', date: '2026-12-02' } });
  assert.equal(s.transactions[2].categoryId, 'inc_other');
  s = run(s, { type: 'tx/add', tx: { type: 'transfer', amount: egp(100), accountId: cash.id, toAccountId: bank.id, date: '2026-12-03', categoryId: 'exp_food' } });
  assert.equal('categoryId' in s.transactions[3], false);
  s = run(s, { type: 'tx/add', tx: { type: 'adjust', amount: 100, accountId: cash.id, direction: 'out', date: '2026-12-03' } });
  assert.equal(s.transactions[4].direction, 'out');
  s = run(s, { type: 'tx/add', tx: { type: 'zakat', amount: 100, accountId: cash.id, hawlKey: '2026-12-01', date: '2026-12-03' } });
  s = run(s, { type: 'tx/add', tx: { type: 'charity', amount: 100, accountId: cash.id, purification: true, date: '2026-12-03' } });
  assert.equal(s.transactions[6].purification, true);
  assert.equal(s.transactions.length, 7);
});

test('tx validation rules', () => {
  const { run, state, cash, bank } = base();
  const add = (tx) => run(state, { type: 'tx/add', tx });
  const ok = { type: 'expense', amount: 100, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-02' };
  bad(() => add({ ...ok, amount: 0 }), 'amount');
  bad(() => add({ ...ok, amount: -5 }), 'amount');
  bad(() => add({ ...ok, amount: 10.5 }), 'amount');
  bad(() => add({ ...ok, amount: '100' }), 'amount');
  bad(() => add({ ...ok, date: '2026-02-30' }), 'date');
  bad(() => add({ ...ok, date: undefined }), 'date');
  bad(() => add({ ...ok, type: 'weird' }), 'type');
  bad(() => add({ ...ok, accountId: 'ghost' }), 'accountId');
  bad(() => add({ ...ok, accountId: null }), 'accountId');
  bad(() => add({ ...ok, categoryId: 'inc_salary' }), 'categoryId'); // wrong kind
  bad(() => add({ ...ok, goalId: 'ghost' }), 'goalId');
  bad(() => add({ type: 'transfer', amount: 1, accountId: cash.id, toAccountId: cash.id, date: '2026-12-02' }), 'toAccountId');
  bad(() => add({ type: 'transfer', amount: 1, accountId: cash.id, toAccountId: 'ghost', date: '2026-12-02' }), 'toAccountId');
  bad(() => add({ type: 'transfer', amount: 1, accountId: cash.id, date: '2026-12-02' }), 'toAccountId');
  bad(() => add({ type: 'adjust', amount: 1, accountId: cash.id, direction: 'sideways', date: '2026-12-02' }), 'direction');
  bad(() => add({ type: 'buy', amount: 1, accountId: cash.id, holdingId: 'ghost', quantity: 1, date: '2026-12-02' }), 'holdingId');
  bad(() => add({ type: 'profit', amount: 1, accountId: cash.id, date: '2026-12-02' }), 'holdingId');
  // archived account
  const archived = run(state, { type: 'account/update', id: bank.id, patch: { archived: true } });
  bad(() => run(archived, { type: 'tx/add', tx: { ...ok, accountId: bank.id } }), 'accountId');
  bad(() => run(archived, { type: 'tx/add', tx: { type: 'transfer', amount: 1, accountId: cash.id, toAccountId: bank.id, date: '2026-12-02' } }), 'toAccountId');
  // state unchanged after a failure
  assert.equal(state.transactions.length, 0);
});

test('buy/sell quantity rules use the position as of the sale date', () => {
  const { run, f, cash } = base();
  const h = f.holding({ assetClass: 'equity_fund', price: egp(10), openingQuantity: 5, openingDate: '2026-01-01' });
  let s = f.state;
  const buy = (q, date) => ({ type: 'buy', amount: Math.max(1, Math.round(egp(10) * q)), accountId: cash.id, holdingId: h.id, quantity: q, date });
  const sell = (q, date) => ({ type: 'sell', amount: Math.max(1, Math.round(egp(10) * q)), accountId: cash.id, holdingId: h.id, quantity: q, date });
  bad(() => run(s, { type: 'tx/add', tx: buy(0, '2026-03-01') }), 'quantity');
  bad(() => run(s, { type: 'tx/add', tx: buy(-1, '2026-03-01') }), 'quantity');
  s = run(s, { type: 'tx/add', tx: buy(10, '2026-03-01') }); // 15 held from March
  bad(() => run(s, { type: 'tx/add', tx: sell(6, '2026-02-01') }), 'quantity'); // only 5 held in Feb
  s = run(s, { type: 'tx/add', tx: sell(5, '2026-02-01') });
  s = run(s, { type: 'tx/add', tx: sell(10, '2026-03-02') }); // 5 (opening) -5 +10 -10 = 0
  bad(() => run(s, { type: 'tx/add', tx: sell(0.5, '2026-03-03') }), 'quantity');
  // tolerance 1e-6 (fractional units)
  const f2 = fixture();
  const a2 = f2.account({ type: 'cash', openingBalance: 100 });
  const h2 = f2.holding({ assetClass: 'gold', karat: 21, openingQuantity: 1.1, openingDate: '2026-01-01' });
  const env2 = { uid: f2.uid, now: NOW, today: f2.today };
  const t = { type: 'sell', amount: 10, accountId: a2.id, holdingId: h2.id, quantity: 1.1 + 5e-7, date: '2026-12-01' };
  assert.equal(reduce(f2.state, { type: 'tx/add', tx: t }, env2).transactions.length, 1);
  bad(() => reduce(f2.state, { type: 'tx/add', tx: { ...t, quantity: 1.1 + 1e-3 } }, env2), 'quantity');
});

test('tx/update excludes the updated sale from the quantity check and keeps createdAt', () => {
  const { run, f, cash } = base();
  const h = f.holding({ assetClass: 'equity_fund', price: egp(10), openingQuantity: 10, openingDate: '2026-01-01' });
  let s = run(f.state, { type: 'tx/add', tx: { type: 'sell', amount: 1000, accountId: cash.id, holdingId: h.id, quantity: 10, date: '2026-03-01' } });
  const sale = s.transactions[0];
  // selling all 10 again would fail as a new tx, but updating the same tx to 10 (or editing its note) is fine
  bad(() => run(s, { type: 'tx/add', tx: { type: 'sell', amount: 1, accountId: cash.id, holdingId: h.id, quantity: 1, date: '2026-03-01' } }), 'quantity');
  const u = run(s, { type: 'tx/update', id: sale.id, patch: { note: 'تعديل', quantity: 10 } });
  assert.equal(u.transactions[0].note, 'تعديل');
  assert.equal(u.transactions[0].createdAt, sale.createdAt);
  assert.equal(u.transactions[0].updatedAt, NOW);
  assert.equal(u.transactions[0].id, sale.id);
  bad(() => run(s, { type: 'tx/update', id: sale.id, patch: { quantity: 11 } }), 'quantity');
  // moving the sale earlier than the opening date makes the position zero
  bad(() => run(s, { type: 'tx/update', id: sale.id, patch: { date: '2025-12-31' } }), 'quantity');
  bad(() => run(s, { type: 'tx/update', id: 'ghost', patch: {} }), 'id');
  bad(() => run(s, { type: 'tx/update', id: sale.id, patch: { amount: 0 } }), 'amount');
});

test('tx/update can change type and drops irrelevant fields', () => {
  const { run, state, cash, bank } = base();
  let s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-02', goalId: null } });
  const id = s.transactions[0].id;
  s = run(s, { type: 'tx/update', id, patch: { type: 'transfer', toAccountId: bank.id } });
  assert.equal(s.transactions[0].type, 'transfer');
  assert.equal(s.transactions[0].toAccountId, bank.id);
  assert.equal('categoryId' in s.transactions[0], false);
  s = run(s, { type: 'tx/update', id, patch: { type: 'income', categoryId: 'inc_salary' } });
  assert.equal('toAccountId' in s.transactions[0], false);
  assert.equal(s.transactions[0].categoryId, 'inc_salary');
  // an archived account that the tx already uses stays allowed when editing other fields
  s = run(s, { type: 'account/update', id: cash.id, patch: { archived: true } });
  s = run(s, { type: 'tx/update', id, patch: { note: 'ملاحظة' } });
  assert.equal(s.transactions[0].note, 'ملاحظة');
});

test('tx/delete removes and rejects unknown ids', () => {
  const { run, state, cash } = base();
  let s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-02' } });
  const id = s.transactions[0].id;
  s = run(s, { type: 'tx/delete', id });
  assert.equal(s.transactions.length, 0);
  bad(() => run(s, { type: 'tx/delete', id }), 'id');
});

// ---------------- debts ----------------

test('debt/add with cash adds lend/borrow atomically; repayment limits', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'debt/add', debt: { person: ' ' } }), 'person');
  bad(() => run(state, { type: 'debt/add', debt: { person: 'x', openingAmount: -1 } }), 'openingAmount');
  bad(() => run(state, { type: 'debt/add', debt: { person: 'x', direction: 'both' } }), 'direction');
  // failing cash leg rolls back the debt as well (pure function, nothing returned)
  bad(() => run(state, { type: 'debt/add', debt: { person: 'x' }, cash: { accountId: 'ghost', amount: 100, date: '2026-12-01' } }), 'accountId');
  bad(() => run(state, { type: 'debt/add', debt: { person: 'x' }, cash: { accountId: cash.id, amount: 0, date: '2026-12-01' } }), 'amount');

  let s = run(state, { type: 'debt/add', debt: { person: 'أحمد', direction: 'owed_to_me' }, cash: { accountId: cash.id, amount: egp(300), date: '2026-12-01' } });
  assert.equal(s.debts.length, 1);
  assert.equal(s.transactions[0].type, 'lend');
  assert.equal(s.transactions[0].debtId, s.debts[0].id);
  assert.equal(accountBalance(s, cash.id), egp(700));
  s = run(s, { type: 'debt/add', debt: { person: 'علي', direction: 'i_owe' }, cash: { accountId: cash.id, amount: egp(100), date: '2026-12-01' } });
  assert.equal(s.transactions[1].type, 'borrow');
  const noCash = run(s, { type: 'debt/add', debt: { person: 'سعيد', openingAmount: egp(50) } });
  assert.equal(noCash.transactions.length, 2);

  const [d1, d2] = s.debts;
  const rep = (type, debtId, amount) => ({ type: 'tx/add', tx: { type, debtId, amount, accountId: cash.id, date: '2026-12-05' } });
  bad(() => run(s, rep('repay_in', d1.id, egp(301))), 'amount');
  bad(() => run(s, rep('repay_out', d1.id, egp(10))), 'debtId'); // wrong direction
  bad(() => run(s, rep('lend', d2.id, egp(10))), 'debtId');
  bad(() => run(s, rep('repay_out', 'ghost', egp(10))), 'debtId');
  s = run(s, rep('repay_in', d1.id, egp(300)));
  assert.equal(debtBalances(s)[d1.id].outstanding, 0);
  bad(() => run(s, rep('repay_in', d1.id, 1)), 'amount');
  // updating a repayment: its own amount is excluded from the outstanding
  const r = s.transactions.at(-1);
  const u = run(s, { type: 'tx/update', id: r.id, patch: { amount: egp(250) } });
  assert.equal(debtBalances(u)[d1.id].outstanding, egp(50));
  bad(() => run(s, { type: 'tx/update', id: r.id, patch: { amount: egp(301) } }), 'amount');
});

test('debt update/delete', () => {
  const { run, state, cash } = base();
  let s = run(state, { type: 'debt/add', debt: { person: 'أحمد' }, cash: { accountId: cash.id, amount: 100, date: '2026-12-01' } });
  const id = s.debts[0].id;
  const u = run(s, { type: 'debt/update', id, patch: { person: 'أحمد علي', closed: true, id: 'zz' } });
  assert.equal(u.debts[0].person, 'أحمد علي');
  assert.equal(u.debts[0].closed, true);
  assert.equal(u.debts[0].id, id);
  bad(() => run(s, { type: 'debt/update', id, patch: { person: '' } }), 'person');
  bad(() => run(s, { type: 'debt/update', id, patch: { direction: 'i_owe' } }), 'direction');
  bad(() => run(s, { type: 'debt/update', id, patch: { openingAmount: -1 } }), 'openingAmount');
  bad(() => run(s, { type: 'debt/delete', id }), 'id');
  const e = run(state, { type: 'debt/add', debt: { person: 'x' } });
  assert.equal(run(e, { type: 'debt/delete', id: e.debts[0].id }).debts.length, 0);
});

// ---------------- holdings ----------------

test('holding add/update/delete/setPrice', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'holding/add', holding: { name: '' } }), 'name');
  bad(() => run(state, { type: 'holding/add', holding: { name: 'x', goalId: 'ghost' } }), 'goalId');
  let s = run(state, { type: 'holding/add', holding: { name: 'صندوق', assetClass: 'equity_fund', price: 1000 } });
  const h = s.holdings[0];
  s = run(s, { type: 'holding/update', id: h.id, patch: { name: 'صندوق 2', archived: true, createdAt: 'x' } });
  assert.equal(s.holdings[0].name, 'صندوق 2');
  assert.equal(s.holdings[0].createdAt, h.createdAt);
  bad(() => run(s, { type: 'holding/update', id: h.id, patch: { name: '' } }), 'name');

  bad(() => run(s, { type: 'holding/setPrice', id: h.id, price: 0, date: '2026-12-01' }), 'price');
  bad(() => run(s, { type: 'holding/setPrice', id: h.id, price: -1, date: '2026-12-01' }), 'price');
  bad(() => run(s, { type: 'holding/setPrice', id: h.id, price: 10, date: 'bad' }), 'date');
  s = run(s, { type: 'holding/setPrice', id: h.id, price: 1234.5, date: '2026-12-01' });
  assert.equal(s.holdings[0].price, 1234.5);
  assert.equal(s.holdings[0].priceDate, '2026-12-01');
  s = run(s, { type: 'holding/setPrice', id: h.id, price: 1300, date: '2026-12-01' }); // same date upserts
  assert.deepEqual(s.holdings[0].prices, [{ date: '2026-12-01', price: 1300 }]);
  s = run(s, { type: 'holding/setPrice', id: h.id, price: 900, date: '2026-11-01' }); // back-dated
  assert.equal(s.holdings[0].price, 1300);
  assert.equal(s.holdings[0].prices[0].date, '2026-11-01');

  // history is capped at 120 entries (newest kept)
  let big = s;
  for (let i = 0; i < 130; i += 1) {
    const d = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    big = run(big, { type: 'holding/setPrice', id: h.id, price: 100 + i, date: d });
  }
  assert.ok(big.holdings[0].prices.length <= 120);
  assert.equal(big.holdings[0].prices.at(-1).date, '2026-12-01');

  const used = run(s, { type: 'tx/add', tx: { type: 'buy', amount: 100, accountId: cash.id, holdingId: h.id, quantity: 1, date: '2026-12-02' } });
  bad(() => run(used, { type: 'holding/delete', id: h.id }), 'id');
  assert.equal(run(s, { type: 'holding/delete', id: h.id }).holdings.length, 0);
});

// ---------------- recurring ----------------

function ruleInput(cash, extra = {}) {
  return {
    name: 'إيجار', frequency: 'monthly', startDate: '2026-12-31', nextDate: '2026-12-31', autoPost: false,
    template: { type: 'expense', amount: egp(500), accountId: cash.id, categoryId: 'exp_housing' }, ...extra,
  };
}

test('recurring add/update/delete validation', () => {
  const { run, state, cash, bank } = base();
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { frequency: 'daily' }) }), 'frequency');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { interval: 0 }) }), 'interval');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { startDate: 'x' }) }), 'startDate');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { endDate: '2026-01-01' }) }), 'endDate');
  bad(() => run(state, { type: 'recurring/add', rule: { name: 'x' } }), 'template');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { template: { type: 'expense', amount: 0, accountId: cash.id } }) }), 'amount');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { template: { type: 'expense', amount: 5, accountId: 'ghost' } }) }), 'accountId');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { template: { type: 'transfer', amount: 5, accountId: cash.id } }) }), 'toAccountId');
  bad(() => run(state, { type: 'recurring/add', rule: ruleInput(cash, { template: { type: 'repay_out', amount: 5, accountId: cash.id, debtId: 'ghost' } }) }), 'debtId');

  let s = run(state, { type: 'recurring/add', rule: ruleInput(cash) });
  const r = s.recurring[0];
  assert.match(r.id, /^rec_/);
  assert.equal(r.nextDate, '2026-12-31');
  s = run(s, { type: 'recurring/update', id: r.id, patch: { template: { amount: egp(600) }, autoPost: true, name: 'إيجار الشقة' } });
  assert.equal(s.recurring[0].template.amount, egp(600));
  assert.equal(s.recurring[0].template.accountId, cash.id); // template merged
  assert.equal(s.recurring[0].autoPost, true);
  assert.equal(s.recurring[0].createdAt, r.createdAt);
  bad(() => run(s, { type: 'recurring/update', id: r.id, patch: { template: { toAccountId: bank.id, type: 'transfer', amount: 0 } } }), 'amount');
  const unnamed = run(state, { type: 'recurring/add', rule: ruleInput(cash, { name: '' }) });
  assert.ok(unnamed.recurring[0].name);
  s = run(s, { type: 'recurring/delete', id: r.id });
  assert.equal(s.recurring.length, 0);
  bad(() => run(s, { type: 'recurring/delete', id: r.id }), 'id');
});

test('recurring/post adds a tx and advances nextDate (month-end anchor); skip advances', () => {
  const { run, state, cash } = base();
  let s = run(state, { type: 'recurring/add', rule: ruleInput(cash, { startDate: '2026-01-31', nextDate: '2026-01-31' }) });
  const id = s.recurring[0].id;
  s = run(s, { type: 'recurring/post', id, date: '2026-01-31' });
  assert.equal(s.transactions.length, 1);
  assert.equal(s.transactions[0].recurringId, id);
  assert.equal(s.transactions[0].date, '2026-01-31');
  assert.equal(s.transactions[0].amount, egp(500));
  assert.equal(s.recurring[0].nextDate, '2026-02-28');
  s = run(s, { type: 'recurring/post', id, date: '2026-02-28', amount: egp(450) });
  assert.equal(s.transactions[1].amount, egp(450));
  assert.equal(s.recurring[0].nextDate, '2026-03-31');
  s = run(s, { type: 'recurring/skip', id });
  assert.equal(s.recurring[0].nextDate, '2026-04-30');
  assert.equal(s.transactions.length, 2);
  bad(() => run(s, { type: 'recurring/post', id, date: 'bad' }), 'date');
  bad(() => run(s, { type: 'recurring/post', id, amount: -1 }), 'amount');
  bad(() => run(s, { type: 'recurring/post', id: 'ghost' }), 'id');
  // default date = nextDate
  const d = run(s, { type: 'recurring/post', id });
  assert.equal(d.transactions[2].date, '2026-04-30');
});

test('recurring/post re-validates against the current ledger (repayment too large, archived account)', () => {
  const { run, state, cash } = base();
  let s = run(state, { type: 'debt/add', debt: { person: 'بنك', direction: 'i_owe', openingAmount: egp(100) } });
  const debtId = s.debts[0].id;
  s = run(s, { type: 'recurring/add', rule: { name: 'قسط', frequency: 'monthly', startDate: '2026-12-01', template: { type: 'repay_out', amount: egp(60), accountId: cash.id, debtId } } });
  const id = s.recurring[0].id;
  s = run(s, { type: 'recurring/post', id, date: '2026-12-01' });
  bad(() => run(s, { type: 'recurring/post', id, date: '2027-01-01' }), 'amount'); // only 40 left
  const archived = run(s, { type: 'account/update', id: cash.id, patch: { archived: true } });
  bad(() => run(archived, { type: 'recurring/post', id, date: '2026-12-02', amount: 1 }), 'accountId');
});

// ---------------- goals ----------------

test('goal add/update/delete clears references', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'goal/add', goal: { name: '', targetAmount: 100 } }), 'name');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'سيارة', targetAmount: 0 } }), 'targetAmount');
  let s = run(state, { type: 'goal/add', goal: { name: 'سيارة', targetAmount: egp(100000), priority: 1, targetDate: '2028-01-01' } });
  const g = s.goals[0];
  assert.match(g.id, /^goal_/);
  s = run(s, { type: 'goal/update', id: g.id, patch: { targetAmount: egp(120000) } });
  assert.equal(s.goals[0].targetAmount, egp(120000));
  assert.equal(s.goals[0].createdAt, g.createdAt);
  bad(() => run(s, { type: 'goal/update', id: g.id, patch: { targetAmount: 0 } }), 'targetAmount');
  bad(() => run(s, { type: 'goal/update', id: g.id, patch: { name: ' ' } }), 'name');
  s = run(s, { type: 'account/update', id: cash.id, patch: { goalId: g.id } });
  s = run(s, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold', goalId: g.id } });
  s = run(s, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, goalId: g.id, date: '2026-12-01' } });
  const d = run(s, { type: 'goal/delete', id: g.id });
  assert.equal(d.goals.length, 0);
  assert.equal(d.accounts.find((a) => a.id === cash.id).goalId, null);
  assert.equal(d.holdings[0].goalId, null);
  assert.equal('goalId' in d.transactions[0], false);
  assert.equal(d.accounts[1], s.accounts[1]); // unaffected items keep identity
  bad(() => run(state, { type: 'goal/delete', id: 'ghost' }), 'id');
});

// ---------------- zakat / snapshots ----------------

test('zakat closeHawl sets the next hawl start; deleteRecord', () => {
  const { run, state } = base();
  bad(() => run(state, { type: 'zakat/closeHawl', record: { hawlEnd: 'x' } }), 'hawlEnd');
  let s = run(state, { type: 'zakat/closeHawl', record: { hawlStart: '2025-12-01', hawlEnd: '2026-11-20', nisab: 1, zakatable: 10000, net: 10000, due: 250 } });
  assert.equal(s.zakatRecords.length, 1);
  assert.match(s.zakatRecords[0].id, /^zk_/);
  assert.equal(s.zakatRecords[0].due, 250);
  assert.equal(s.settings.hawlStartDate, '2026-11-20');
  assert.equal(state.settings.hawlStartDate, null);
  bad(() => run(s, { type: 'zakat/deleteRecord', id: 'ghost' }), 'id');
  s = run(s, { type: 'zakat/deleteRecord', id: s.zakatRecords[0].id });
  assert.equal(s.zakatRecords.length, 0);
});

test('snapshot/upsert replaces by month and keeps order', () => {
  const { run, state } = base();
  bad(() => run(state, { type: 'snapshot/upsert', snapshot: { netWorth: 1 } }), 'month');
  let s = run(state, { type: 'snapshot/upsert', snapshot: { month: '2026-12', date: '2026-12-09', netWorth: 100 } });
  s = run(s, { type: 'snapshot/upsert', snapshot: { month: '2026-11', date: '2026-11-30', netWorth: 50 } });
  s = run(s, { type: 'snapshot/upsert', snapshot: { month: '2026-12', date: '2026-12-10', netWorth: 200 } });
  assert.deepEqual(s.snapshots.map((x) => [x.month, x.netWorth]), [['2026-11', 50], ['2026-12', 200]]);
});

// ---------------- whole state ----------------

test('state/replace migrates and validates; state/reset empties', () => {
  const { run, state, f, cash } = base();
  let s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-01' } });
  const other = fixture();
  other.account({ name: 'جديد', openingBalance: 5 });
  const r = run(s, { type: 'state/replace', state: other.state });
  assert.equal(r.accounts[0].name, 'جديد');
  assert.equal(r.meta.updatedAt, NOW);
  assert.equal(other.state.meta.updatedAt === NOW, false); // input not touched
  // older / partial states are migrated
  const partial = run(s, { type: 'state/replace', state: { schemaVersion: 1, accounts: [] } });
  assert.ok(partial.categories.length > 0);
  assert.deepEqual(partial.budgets, { default: {} });

  const broken = structuredClone(other.state);
  broken.transactions.push({ id: 'x1', type: 'expense', date: 'bad', amount: -1, accountId: 'ghost' });
  broken.transactions.push({ id: 'x2', type: 'nope', date: '2026-01-01', amount: 1, accountId: 'ghost' });
  broken.accounts[0].type = 'zzz';
  broken.holdings.push({ id: 'h', assetClass: 'zzz', openingQuantity: 0, openingCost: 0 });
  try {
    run(s, { type: 'state/replace', state: broken });
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof ValidationError);
    assert.equal(e.field, 'state');
    assert.equal(e.message.split('، ').length, 3); // first three messages only
  }
  bad(() => run(s, { type: 'state/replace', state: 'junk' }), 'state');
  bad(() => run(s, { type: 'state/replace', state: { schemaVersion: 999 } }), 'state');

  const z = run(s, { type: 'state/reset' });
  assert.equal(z.accounts.length, 0);
  assert.equal(z.transactions.length, 0);
  assert.deepEqual(Object.keys(z), Object.keys(createEmptyState({ now: NOW })));
  assert.ok(f);
});

// ---------------- review fixes F7, F8, F12, F13 ----------------

const SELL_MSG = /كمية البيع أكبر من المتاح/;
const DEBT_MSG = /المبلغ المسدّد أكبر من الدين/;

function goldLedger() {
  const b = base();
  const { run, cash, env } = b;
  let s = run(b.state, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold', unit: 'gram', karat: 21 } });
  const h = s.holdings[0];
  const tx = (state, t) => run(state, { type: 'tx/add', tx: { accountId: cash.id, holdingId: h.id, ...t } });
  s = tx(s, { type: 'buy', amount: egp(100), quantity: 10, date: '2026-10-01' });
  s = tx(s, { type: 'sell', amount: egp(120), quantity: 10, date: '2026-11-01' });
  void env;
  return { ...b, s, h, tx };
}

test('F7: deleting or changing the buy that backs a later sell is refused', () => {
  const { run, s, h } = goldLedger();
  const buy = s.transactions.find((t) => t.type === 'buy');
  assert.throws(() => run(s, { type: 'tx/delete', id: buy.id }), (e) => e instanceof ValidationError && SELL_MSG.test(e.message));
  assert.throws(() => run(s, { type: 'tx/update', id: buy.id, patch: { quantity: 4 } }), SELL_MSG);
  assert.throws(() => run(s, { type: 'tx/update', id: buy.id, patch: { date: '2026-12-01' } }), SELL_MSG);
});

test('F7: inserting an earlier-dated sell that starves a later sell is refused', () => {
  const { run, s, h, cash, tx } = goldLedger();
  const s2 = tx(s, { type: 'buy', amount: egp(50), quantity: 5, date: '2026-10-15' }); // 15 bought, 10 sold on 11-01
  // selling 10 on 10-20 passes its own date check (15 held) but leaves the 11-01 sell 5 short
  assert.throws(() => tx(s2, { type: 'sell', amount: egp(1), quantity: 10, date: '2026-10-20' }), (e) => e instanceof ValidationError && SELL_MSG.test(e.message));
  // a sell that keeps every later sell covered is fine
  assert.doesNotThrow(() => tx(s2, { type: 'sell', amount: egp(1), quantity: 5, date: '2026-10-20' }));
  void h; void cash;
});

test('F7: lowering a holding opening quantity below what was sold is refused; repairing is allowed', () => {
  const b = base();
  const { run, cash } = b;
  let s = run(b.state, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold', openingQuantity: 10, openingCost: egp(1000), openingDate: '2026-01-01' } });
  const h = s.holdings[0];
  s = run(s, { type: 'tx/add', tx: { type: 'sell', amount: egp(100), quantity: 10, holdingId: h.id, accountId: cash.id, date: '2026-05-01' } });
  assert.throws(() => run(s, { type: 'holding/update', id: h.id, patch: { openingQuantity: 0 } }), SELL_MSG);
  assert.throws(() => run(s, { type: 'holding/update', id: h.id, patch: { openingQuantity: 9 } }), SELL_MSG);
  assert.doesNotThrow(() => run(s, { type: 'holding/update', id: h.id, patch: { openingQuantity: 12 } }));
});

test('F7: a same-day buy and sell is consistent regardless of entry order', () => {
  const b = base();
  const { run, cash } = b;
  let s = run(b.state, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold' } });
  const h = s.holdings[0];
  s = run(s, { type: 'tx/add', tx: { type: 'buy', amount: egp(100), quantity: 3, holdingId: h.id, accountId: cash.id, date: '2026-05-01' } });
  s = run(s, { type: 'tx/add', tx: { type: 'sell', amount: egp(100), quantity: 3, holdingId: h.id, accountId: cash.id, date: '2026-05-01' } });
  assert.equal(s.transactions.length, 2);
});

function debtLedger() {
  const b = base();
  const { run, cash } = b;
  let s = run(b.state, { type: 'debt/add', debt: { person: 'أحمد', direction: 'owed_to_me' }, cash: { accountId: cash.id, amount: 5000, date: '2026-10-01' } });
  const d = s.debts[0];
  s = run(s, { type: 'tx/add', tx: { type: 'repay_in', amount: 5000, debtId: d.id, accountId: cash.id, date: '2026-11-01' } });
  return { ...b, s, d };
}

test('F7: deleting or shrinking the lend behind a repayment, or the debt opening amount, is refused', () => {
  const { run, s, d } = debtLedger();
  const lend = s.transactions.find((t) => t.type === 'lend');
  assert.equal(debtBalances(s)[d.id].outstanding, 0);
  assert.throws(() => run(s, { type: 'tx/delete', id: lend.id }), (e) => e instanceof ValidationError && DEBT_MSG.test(e.message));
  assert.throws(() => run(s, { type: 'tx/update', id: lend.id, patch: { amount: 1 } }), DEBT_MSG);
  // a debt with an opening amount repaid in full cannot have the opening amount zeroed
  let s2 = run(base().state, { type: 'debt/add', debt: { person: 'سعيد', direction: 'i_owe', openingAmount: 5000 } });
  const d2 = s2.debts[0];
  s2 = run(s2, { type: 'tx/add', tx: { type: 'repay_out', amount: 5000, debtId: d2.id, accountId: s2.accounts[0]?.id || 'x', date: '2026-11-01' } });
  assert.throws(() => run(s2, { type: 'debt/update', id: d2.id, patch: { openingAmount: 0 } }), DEBT_MSG);
});

test('F7: ledger checks only block NEW inconsistencies (already inconsistent data can be repaired)', () => {
  const f = fixture();
  const cash = f.account({ name: 'كاش', type: 'cash', openingBalance: egp(1000) });
  const h = f.holding({ name: 'ذهب', assetClass: 'gold' });
  const sell = f.tx({ type: 'sell', amount: 100, quantity: 5, holdingId: h.id, accountId: cash.id, date: '2026-05-01' });
  const note = f.tx({ type: 'expense', amount: 100, accountId: cash.id, categoryId: 'exp_food', date: '2026-05-02' });
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  // unrelated edits keep working on legacy inconsistent data
  assert.doesNotThrow(() => reduce(f.state, { type: 'tx/delete', id: note.id }, env()));
  // and the user can fix it by deleting the orphan sell
  assert.doesNotThrow(() => reduce(f.state, { type: 'tx/delete', id: sell.id }, env()));
});

test('F8: account amounts and enums are validated, never silently coerced', () => {
  const { run, state, cash } = base();
  for (const bad of [123.45, '5000', null, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => run(state, { type: 'account/update', id: cash.id, patch: { openingBalance: bad } }), (e) => e instanceof ValidationError && e.field === 'openingBalance', String(bad));
    assert.throws(() => run(state, { type: 'account/add', account: { name: 'س', openingBalance: bad } }), (e) => e instanceof ValidationError && e.field === 'openingBalance');
  }
  bad(() => run(state, { type: 'account/add', account: { name: 'س', type: 'bogus' } }), 'type');
  bad(() => run(state, { type: 'account/add', account: { name: 'س', type: 'savings', expectedReturnPct: 150 } }), 'expectedReturnPct');
  bad(() => run(state, { type: 'account/add', account: { name: 'س', openingDate: '2026-13-45' } }), 'openingDate');
  // valid values (including omitted ones and negative balances) still work
  assert.equal(run(state, { type: 'account/update', id: cash.id, patch: { openingBalance: 12345 } }).accounts[0].openingBalance, 12345);
  assert.equal(run(state, { type: 'account/add', account: { name: 'س' } }).accounts.at(-1).openingBalance, 0);
  assert.equal(run(state, { type: 'account/add', account: { name: 'س', openingBalance: -500 } }).accounts.at(-1).openingBalance, -500);
});

test('F8: holding fields are validated', () => {
  const { run, state } = base();
  const add = (h) => run(state, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold', ...h } });
  bad(() => add({ openingQuantity: -5 }), 'openingQuantity');
  bad(() => add({ openingQuantity: '5' }), 'openingQuantity');
  bad(() => add({ openingCost: 12.5 }), 'openingCost');
  bad(() => add({ price: -3 }), 'price');
  bad(() => add({ assetClass: 'nope' }), 'assetClass');
  bad(() => add({ unit: 'parsec' }), 'unit');
  bad(() => add({ liquidity: 'sometimes' }), 'liquidity');
  bad(() => add({ shariaStatus: 'maybe' }), 'shariaStatus');
  bad(() => add({ zakatablePct: 150 }), 'zakatablePct');
  bad(() => add({ purificationPct: -1 }), 'purificationPct');
  bad(() => add({ expectedReturnPct: 101 }), 'expectedReturnPct');
  bad(() => add({ openingDate: 'garbage' }), 'openingDate');
  const ok = add({ openingQuantity: 2.5, openingCost: egp(100), price: 123.5, expectedReturnPct: null, maturityDate: null });
  assert.equal(ok.holdings[0].price, 123.5);
  assert.equal(ok.holdings[0].openingQuantity, 2.5);
  bad(() => run(ok, { type: 'holding/update', id: ok.holdings[0].id, patch: { price: -1 } }), 'price');
});

test('F8: debt and goal fields are validated', () => {
  const { run, state } = base();
  bad(() => run(state, { type: 'debt/add', debt: { person: 'أحمد', kind: 'weird' } }), 'kind');
  bad(() => run(state, { type: 'debt/add', debt: { person: 'أحمد', dueDate: 'soon' } }), 'dueDate');
  bad(() => run(state, { type: 'debt/add', debt: { person: 'أحمد', date: '2026-02-30' } }), 'date');
  const s = run(state, { type: 'debt/add', debt: { person: 'أحمد', openingAmount: 100 } });
  bad(() => run(s, { type: 'debt/update', id: s.debts[0].id, patch: { kind: 'x' } }), 'kind');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'هدف', targetAmount: 100.5 } }), 'targetAmount');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'هدف', targetAmount: '100' } }), 'targetAmount');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'هدف', targetAmount: 100, priority: 7 } }), 'priority');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'هدف', targetAmount: 100, targetDate: 'later' } }), 'targetDate');
  const g = run(state, { type: 'goal/add', goal: { name: 'هدف', targetAmount: 100 } });
  bad(() => run(g, { type: 'goal/update', id: g.goals[0].id, patch: { targetAmount: -5 } }), 'targetAmount');
});

test('F8: tx amounts and quantities above the sanity cap are refused', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'tx/add', tx: { type: 'income', amount: Number.MAX_SAFE_INTEGER, accountId: cash.id, categoryId: 'inc_salary', date: '2026-12-01' } }), 'amount');
  const s = run(state, { type: 'holding/add', holding: { name: 'ذهب', assetClass: 'gold' } });
  bad(() => run(s, { type: 'tx/add', tx: { type: 'buy', amount: 100, quantity: 1e308, holdingId: s.holdings[0].id, accountId: cash.id, date: '2026-12-01' } }), 'quantity');
  assert.doesNotThrow(() => run(state, { type: 'tx/add', tx: { type: 'income', amount: 1e13, accountId: cash.id, categoryId: 'inc_salary', date: '2026-12-01' } }));
});

test('F12: settings/update rejects unknown keys and wrong types', () => {
  const { run, state } = base();
  const patch = (p) => () => run(state, { type: 'settings/update', patch: p });
  bad(patch({ evil: { x: 1 } }), 'evil');
  bad(patch(JSON.parse('{"__proto__": {"polluted": true}}')), '__proto__');
  bad(patch({ currency: 123 }), 'currency');
  bad(patch({ hideAmounts: 'yes' }), 'hideAmounts');
  bad(patch({ zakatDeductDebts: null }), 'zakatDeductDebts');
  bad(patch({ purifyCapitalGains: 1 }), 'purifyCapitalGains');
  bad(patch({ metalPricesUpdatedAt: 'yesterday' }), 'metalPricesUpdatedAt');
  bad(patch({ riskAnswers: 'a' }), 'riskAnswers');
  bad(patch({ customAllocation: 'x' }), 'customAllocation');
  bad(patch({ customAllocation: { gold: 50, stocks: 20 } }), 'customAllocation');
  bad(patch({ customAllocation: { gold: 150 } }), 'customAllocation');
  bad(patch({ backupReminderDays: -1 }), 'backupReminderDays');
  bad(patch({ lastBackupAt: 'sometime' }), 'lastBackupAt');
  const s = run(state, { type: 'settings/update', patch: { hideAmounts: true, currency: 'EGP', zakatDeductDebts: false, customAllocation: { gold: 40, stocks: 60 }, lastBackupAt: '2026-12-09T10:00:00.000Z', riskAnswers: { q1: 2 } } });
  assert.equal(s.settings.hideAmounts, true);
  assert.equal(s.settings.customAllocation.stocks, 60);
  assert.equal(run(s, { type: 'settings/update', patch: { customAllocation: null, riskAnswers: null } }).settings.customAllocation, null);
  assert.equal('evil' in s.settings, false);
});

test('F13: zakat/closeHawl validates figures, rate, dates and refuses a duplicate hawl', () => {
  const { run, state } = base();
  const close = (st, record) => run(st, { type: 'zakat/closeHawl', record });
  const rec = { hawlStart: '2025-12-01', hawlEnd: '2026-12-01', nisab: 1000, zakatable: 5000, deductions: 0, net: 5000, due: 125, rate: 2.5 };
  bad(() => close(state, { ...rec, due: 12.5 }), 'due');
  bad(() => close(state, { ...rec, net: 'abc' }), 'net');
  bad(() => close(state, { ...rec, net: -1 }), 'net');
  bad(() => close(state, { ...rec, rate: -5 }), 'rate');
  bad(() => close(state, { ...rec, rate: 101 }), 'rate');
  bad(() => close(state, { ...rec, hawlStart: '2027-01-01' }), 'hawlStart');
  bad(() => close(state, { ...rec, hawlStart: 'x' }), 'hawlStart');
  const s = close(state, rec);
  assert.equal(s.zakatRecords[0].due, 125);
  assert.equal(s.settings.hawlStartDate, '2026-12-01');
  bad(() => close(s, rec), 'hawlEnd');
  // a different hawl is fine
  assert.equal(close(s, { ...rec, hawlStart: '2026-12-01', hawlEnd: '2027-11-20' }).zakatRecords.length, 2);
  // omitted figures still default (older callers)
  assert.equal(close(state, { hawlEnd: '2026-12-01' }).zakatRecords[0].net, 0);
});
