import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { reduce, ValidationError, ACTION_TYPES } from '../../src/state/reducer.js';
import { createEmptyState, validateState } from '../../src/core/schema.js';
import { debtBalances, accountBalance } from '../../src/domain/ledger.js';
import { buildZakatRecord, nisabInfo } from '../../src/domain/zakat.js';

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
  assert.equal(ACTION_TYPES.length, 37);
  for (const type of ['settings/setBaseCurrency', 'fx/setRate', 'fx/deleteRate', 'budget/setMany']) assert.ok(ACTION_TYPES.includes(type), type);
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

test('budget/setMany sets several budgets of a month in one change; one bad entry refuses them all', () => {
  const { run, state } = base();
  let s = run(state, { type: 'budget/set', month: 'default', categoryId: 'exp_gifts', amount: egp(100) });
  s = run(s, { type: 'budget/setMany', month: 'default', amounts: { exp_food: egp(2000), exp_transport: egp(500), exp_gifts: null } });
  assert.deepEqual(s.budgets.default, { exp_food: 200000, exp_transport: 50000 });
  assert.equal(s.meta.updatedAt, NOW);
  const m = run(s, { type: 'budget/setMany', month: '2026-12', amounts: { exp_food: egp(1500) } });
  assert.deepEqual(m.budgets['2026-12'], { exp_food: 150000 });
  assert.equal(m.budgets.default, s.budgets.default, 'other months keep their identity');
  // validated like budget/set, all or nothing
  bad(() => run(s, { type: 'budget/setMany', month: 'default', amounts: { exp_food: egp(1), nope: egp(1) } }), 'categoryId');
  bad(() => run(s, { type: 'budget/setMany', month: 'default', amounts: { exp_food: egp(1), exp_transport: -5 } }), 'amount');
  bad(() => run(s, { type: 'budget/setMany', month: 'default', amounts: { exp_food: 1e14 } }), 'amount');
  bad(() => run(s, { type: 'budget/setMany', month: '2026-13', amounts: { exp_food: egp(1) } }), 'month');
  bad(() => run(s, { type: 'budget/setMany', month: 'default', amounts: {} }), 'amounts');
  bad(() => run(s, { type: 'budget/setMany', month: 'default', amounts: [egp(1)] }), 'amounts');
  bad(() => run(s, { type: 'budget/setMany', month: 'default' }), 'amounts');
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

test('zakat closeHawl sets the next hawl start at or above the nisab; below it the hawl lapses; deleteRecord', () => {
  const { run, state } = base();
  bad(() => run(state, { type: 'zakat/closeHawl', record: { hawlEnd: 'x' } }), 'hawlEnd');
  let s = run(state, { type: 'zakat/closeHawl', record: { hawlStart: '2025-12-01', hawlEnd: '2026-11-20', nisab: 1, zakatable: 10000, net: 10000, due: 250 } });
  assert.equal(s.zakatRecords.length, 1);
  assert.match(s.zakatRecords[0].id, /^zk_/);
  assert.equal(s.zakatRecords[0].due, 250);
  assert.equal(s.zakatRecords[0].currency, 'EGP');
  assert.equal(s.settings.hawlStartDate, '2026-11-20');
  assert.equal(state.settings.hawlStartDate, null);
  // net exactly at the nisab: zakat is due and the next hawl starts at the end of this one
  const atNisab = run(state, { type: 'zakat/closeHawl', record: { hawlEnd: '2026-11-20', nisab: 10000, zakatable: 10000, net: 10000, due: 250 } });
  assert.equal(atNisab.settings.hawlStartDate, '2026-11-20');
  // below the nisab (AAOIFI Shari'ah Standard No. 35): the record is kept, no next hawl start is set
  const started = run(state, { type: 'settings/update', patch: { hawlStartDate: '2025-12-01' } });
  const below = run(started, { type: 'zakat/closeHawl', record: { hawlStart: '2025-12-01', hawlEnd: '2026-11-20', nisab: 10001, zakatable: 10000, net: 10000, due: 0 } });
  assert.equal(below.zakatRecords.length, 1);
  assert.equal(below.zakatRecords[0].net, 10000);
  assert.equal(below.settings.hawlStartDate, null);
  bad(() => run(s, { type: 'zakat/deleteRecord', id: 'ghost' }), 'id');
  s = run(s, { type: 'zakat/deleteRecord', id: s.zakatRecords[0].id });
  assert.equal(s.zakatRecords.length, 0);
});

const MSG_NISAB = 'أدخل سعر الذهب أو الفضة قبل إقفال الحول: من غير السعر مش هنعرف أموالك بلغت النصاب ولا لأ';

test('zakat closeHawl is refused without a nisab (no gold/silver price), with the exact Arabic message', () => {
  const { run, state } = base();
  const isNisabError = (e) => e instanceof ValidationError && e.field === 'nisab' && e.message === MSG_NISAB;
  const rec = { hawlStart: '2025-12-01', hawlEnd: '2026-11-20', zakatable: 10000, net: 10000, due: 250 };
  assert.throws(() => run(state, { type: 'zakat/closeHawl', record: { ...rec, nisab: 0 } }), isNisabError);
  assert.throws(() => run(state, { type: 'zakat/closeHawl', record: rec }), isNisabError); // omitted = 0
  // a duplicate hawl is reported as such before the nisab
  const s = run(state, { type: 'zakat/closeHawl', record: { ...rec, nisab: 1 } });
  bad(() => run(s, { type: 'zakat/closeHawl', record: { ...rec, nisab: 0 } }), 'hawlEnd');
});

test('zakat closeHawl with buildZakatRecord: no metal price refused, below the nisab lapses, above it rolls over', () => {
  const { f, run, env } = mk();
  f.account({ name: 'كاش', type: 'cash', openingBalance: egp(1000), openingDate: '2025-01-01' });
  f.account({ name: 'بنك', type: 'bank', openingBalance: egp(5000), openingDate: '2025-01-01' }); // 6,000 EGP all hawl
  const s0 = run(f.state, { type: 'settings/update', patch: { hawlStartDate: '2025-12-01' } });
  const close = (s) => run(s, { type: 'zakat/closeHawl', record: buildZakatRecord(s, '2026-12-09', env()) });
  assert.throws(() => close(s0), (e) => e instanceof ValidationError && e.field === 'nisab' && e.message === MSG_NISAB);
  // gold nisab, 85 g of 21K by default: only a 24K price is saved, so the 21K gram is 4,000 x 21 / 24 = 3,500 EGP and
  // the nisab 85 x 3,500 = 297,500 EGP: 6,000 EGP is below it
  const gold = run(s0, { type: 'settings/update', patch: { nisabBasis: 'gold', metalPrices: { gold24: egp(4000) } } });
  const lapsed = close(gold);
  const rec = lapsed.zakatRecords[0];
  assert.equal(rec.nisab, 85 * egp(3500));
  assert.ok(rec.net < rec.nisab);
  assert.equal(rec.due, 0);
  assert.equal(lapsed.settings.hawlStartDate, null);
  // 85 g of 24K gold on request: 85 x 4,000 = 340,000 EGP
  const gold24 = run(gold, { type: 'settings/update', patch: { nisabGoldKarat: 24 } });
  assert.equal(close(gold24).zakatRecords[0].nisab, 85 * egp(4000));
  // silver nisab 595 g x 5 EGP = 2,975 EGP: 6,000 EGP reaches it, the next hawl starts at this hawl's end
  const silver = run(s0, { type: 'settings/update', patch: { nisabBasis: 'silver', metalPrices: { silver: egp(5) } } });
  const rolled = close(silver);
  assert.ok(rolled.zakatRecords[0].net >= rolled.zakatRecords[0].nisab);
  assert.ok(rolled.zakatRecords[0].due > 0);
  assert.equal(rolled.settings.hawlStartDate, rolled.zakatRecords[0].hawlEnd);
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
  bad(patch({ currency: 'EGP' }), 'currency'); // only settings/setBaseCurrency changes the base
  bad(patch({ fxRates: [] }), 'fxRates'); // only fx/setRate and fx/deleteRate change rates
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
  const s = run(state, { type: 'settings/update', patch: { hideAmounts: true, zakatDeductDebts: false, customAllocation: { gold: 40, stocks: 60 }, lastBackupAt: '2026-12-09T10:00:00.000Z', riskAnswers: { q1: 2 } } });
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
  // omitted figures still default (older callers), but closing needs a nisab
  bad(() => close(state, { hawlEnd: '2026-12-01' }), 'nisab');
  const defaults = close(state, { hawlEnd: '2026-12-01', nisab: 1 });
  assert.equal(defaults.zakatRecords[0].net, 0);
  assert.equal(defaults.settings.hawlStartDate, null); // 0 < nisab: the hawl lapses
});

// ---------------- currencies (SPEC §13.5) ----------------

/** SAR rates (14 / 14.2 / 14.33 from 2026-12-07), two EGP accounts and an SAR one; `currency` = the base. */
function fxBase(currency = 'EGP') {
  const f = fixture({ settings: { currency, fxRates: sarRates() } });
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  const run = (state, action) => reduce(deepFreeze(state), action, env());
  const cash = f.account({ name: 'كاش', type: 'cash', currency: 'EGP', openingBalance: egp(1000) });
  const bank = f.account({ name: 'بنك', type: 'bank', currency: 'EGP', openingBalance: egp(5000) });
  const rajhi = f.account({ name: 'الراجحي', type: 'bank', currency: 'SAR', openingBalance: sar(2000) });
  return { f, env, run, cash, bank, rajhi, state: f.state };
}
const MSG_CURRENCY = /العملة لازم تكون جنيه مصري أو ريال سعودي/;

test('currency: new entities default to the base currency; unknown or null codes are refused', () => {
  for (const baseCur of ['EGP', 'SAR']) {
    const { run, state } = fxBase(baseCur);
    let s = run(state, { type: 'account/add', account: { name: 'محفظة', type: 'wallet' } });
    assert.equal(s.accounts.at(-1).currency, baseCur);
    s = run(s, { type: 'holding/add', holding: { name: 'صكوك', assetClass: 'sukuk' } });
    assert.equal(s.holdings.at(-1).currency, baseCur);
    s = run(s, { type: 'debt/add', debt: { person: 'أحمد', openingAmount: 100 } });
    assert.equal(s.debts.at(-1).currency, baseCur);
    s = run(s, { type: 'goal/add', goal: { name: 'عمرة', targetAmount: 100 } });
    assert.equal(s.goals.at(-1).currency, baseCur);
    s = run(s, { type: 'zakat/closeHawl', record: { hawlEnd: '2026-11-20', nisab: 1, net: 0 } });
    assert.equal(s.zakatRecords.at(-1).currency, baseCur);
    s = run(s, { type: 'snapshot/upsert', snapshot: { month: '2026-12', date: '2026-12-09', netWorth: 1 } });
    assert.equal(s.snapshots.at(-1).currency, baseCur);
    // an explicit code wins
    const other = baseCur === 'EGP' ? 'SAR' : 'EGP';
    assert.equal(run(state, { type: 'account/add', account: { name: 'س', currency: other } }).accounts.at(-1).currency, other);
    assert.equal(run(state, { type: 'goal/add', goal: { name: 'س', targetAmount: 1, currency: other } }).goals.at(-1).currency, other);
  }
  const { run, state, cash } = fxBase();
  const refuse = (action) => assert.throws(() => run(state, action),
    (e) => e instanceof ValidationError && e.field === 'currency' && MSG_CURRENCY.test(e.message), JSON.stringify(action));
  for (const currency of ['USD', 'sar', null, 1, '']) {
    refuse({ type: 'account/add', account: { name: 'س', currency } });
    refuse({ type: 'account/update', id: cash.id, patch: { currency } });
    refuse({ type: 'holding/add', holding: { name: 'س', currency } });
    refuse({ type: 'debt/add', debt: { person: 'س', currency } });
    refuse({ type: 'goal/add', goal: { name: 'س', targetAmount: 1, currency } });
    refuse({ type: 'zakat/closeHawl', record: { hawlEnd: '2026-11-20', nisab: 1, currency } });
    refuse({ type: 'snapshot/upsert', snapshot: { month: '2026-12', currency } });
  }
});

test('currency: an account, holding or debt keeps its currency once used; a goal may change', () => {
  const { run, state, cash, bank, rajhi } = fxBase();
  const lockErr = (re) => (e) => e instanceof ValidationError && e.field === 'currency' && re.test(e.message);
  // unused: free to change
  let s = run(state, { type: 'account/update', id: bank.id, patch: { currency: 'SAR' } });
  assert.equal(s.accounts.find((a) => a.id === bank.id).currency, 'SAR');
  // used as accountId / toAccountId / by a recurring template: locked (repeating the same currency is no change)
  s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-01' } });
  assert.throws(() => run(s, { type: 'account/update', id: cash.id, patch: { currency: 'SAR' } }), lockErr(/عملة الحساب/));
  assert.equal(run(s, { type: 'account/update', id: cash.id, patch: { currency: 'EGP', name: 'كاش 2' } }).accounts[0].name, 'كاش 2');
  s = run(state, { type: 'tx/add', tx: { type: 'transfer', amount: 100, accountId: cash.id, toAccountId: bank.id, date: '2026-12-01' } });
  assert.throws(() => run(s, { type: 'account/update', id: bank.id, patch: { currency: 'SAR' } }), lockErr(/عملة الحساب/));
  s = run(state, { type: 'recurring/add', rule: ruleInput(cash) });
  assert.throws(() => run(s, { type: 'account/update', id: cash.id, patch: { currency: 'SAR' } }), lockErr(/معاملة متكررة/));

  // holding: locked once a transaction uses it
  s = run(state, { type: 'holding/add', holding: { name: 'أسهم', assetClass: 'stock', currency: 'SAR' } });
  const h = s.holdings[0];
  assert.equal(run(s, { type: 'holding/update', id: h.id, patch: { currency: 'EGP' } }).holdings[0].currency, 'EGP');
  s = run(s, { type: 'tx/add', tx: { type: 'buy', amount: sar(100), quantity: 1, accountId: rajhi.id, holdingId: h.id, date: '2026-12-01' } });
  assert.throws(() => run(s, { type: 'holding/update', id: h.id, patch: { currency: 'EGP' } }), lockErr(/عملة الاستثمار/));

  // debt: locked once a transaction or a recurring template uses it
  s = run(state, { type: 'debt/add', debt: { person: 'أحمد', direction: 'i_owe', openingAmount: egp(100) } });
  const d = s.debts[0];
  assert.equal(run(s, { type: 'debt/update', id: d.id, patch: { currency: 'SAR' } }).debts[0].currency, 'SAR');
  const withTx = run(s, { type: 'tx/add', tx: { type: 'repay_out', amount: egp(10), debtId: d.id, accountId: cash.id, date: '2026-12-01' } });
  assert.throws(() => run(withTx, { type: 'debt/update', id: d.id, patch: { currency: 'SAR' } }), lockErr(/عملة الدين/));
  const withRule = run(s, { type: 'recurring/add', rule: { name: 'قسط', frequency: 'monthly', startDate: '2026-12-15', template: { type: 'repay_out', amount: egp(10), accountId: cash.id, debtId: d.id } } });
  assert.throws(() => run(withRule, { type: 'debt/update', id: d.id, patch: { currency: 'SAR' } }), lockErr(/معاملة متكررة/));

  // goal: may change at any time, even when linked
  s = run(state, { type: 'goal/add', goal: { name: 'عمرة', targetAmount: egp(50000) } });
  s = run(s, { type: 'account/update', id: cash.id, patch: { goalId: s.goals[0].id } });
  assert.equal(run(s, { type: 'goal/update', id: s.goals[0].id, patch: { currency: 'SAR', targetAmount: sar(4000) } }).goals[0].currency, 'SAR');
});

test('currency: a transfer between currencies needs toAmount; between the same currency it is dropped', () => {
  const { run, state, cash, bank, rajhi } = fxBase();
  const add = (tx) => run(state, { type: 'tx/add', tx: { type: 'transfer', amount: egp(1433), accountId: cash.id, toAccountId: rajhi.id, date: '2026-12-08', ...tx } });
  assert.throws(() => add({}), (e) => e instanceof ValidationError && e.field === 'toAmount' && /عملتين مختلفتين/.test(e.message));
  bad(() => add({ toAmount: null }), 'toAmount');
  for (const toAmount of [0, -100, 10.5, '10000', NaN, Number.MAX_SAFE_INTEGER]) bad(() => add({ toAmount }), 'toAmount');
  let s = add({ toAmount: sar(100) });
  const t = s.transactions[0];
  assert.equal(t.toAmount, sar(100));
  assert.equal(accountBalance(s, cash.id), egp(1000) - egp(1433));
  assert.equal(accountBalance(s, rajhi.id), sar(2000) + sar(100));
  // SAR -> EGP works the same way
  const back = run(s, { type: 'tx/add', tx: { type: 'transfer', amount: sar(50), toAmount: egp(716.5), accountId: rajhi.id, toAccountId: bank.id, date: '2026-12-09' } });
  assert.equal(accountBalance(back, bank.id), egp(5000) + egp(716.5));
  // same currency: toAmount is dropped (the amount received is the amount sent)
  const same = run(state, { type: 'tx/add', tx: { type: 'transfer', amount: egp(100), toAmount: egp(99), accountId: cash.id, toAccountId: bank.id, date: '2026-12-08' } });
  assert.equal('toAmount' in same.transactions[0], false);
  assert.equal(accountBalance(same, bank.id), egp(5100));
  // tx/update: a same-currency destination drops toAmount; back to SAR needs it again
  s = run(s, { type: 'tx/update', id: t.id, patch: { toAccountId: bank.id } });
  assert.equal('toAmount' in s.transactions[0], false);
  bad(() => run(s, { type: 'tx/update', id: t.id, patch: { toAccountId: rajhi.id } }), 'toAmount');
  s = run(s, { type: 'tx/update', id: t.id, patch: { toAccountId: rajhi.id, toAmount: sar(101) } });
  assert.equal(s.transactions[0].toAmount, sar(101));
  // unrelated edits keep it
  s = run(s, { type: 'tx/update', id: t.id, patch: { note: 'تحويل للسعودية' } });
  assert.equal(s.transactions[0].toAmount, sar(101));
});

test('currency: buy/sell/profit use an account in the holding currency, debt transactions one in the debt currency', () => {
  const { run, state, cash, rajhi } = fxBase();
  let s = run(state, { type: 'holding/add', holding: { name: 'أسهم الراجحي', assetClass: 'stock', currency: 'SAR' } });
  const h = s.holdings[0];
  const inv = (type, accountId, extra = {}) => ({ type: 'tx/add', tx: { type, amount: sar(100), accountId, holdingId: h.id, date: '2026-12-01', ...extra } });
  const holdingErr = (e) => e instanceof ValidationError && e.field === 'accountId' && /عملة الاستثمار/.test(e.message);
  assert.throws(() => run(s, inv('buy', cash.id, { quantity: 1 })), holdingErr);
  s = run(s, inv('buy', rajhi.id, { quantity: 2 }));
  assert.throws(() => run(s, inv('sell', cash.id, { quantity: 1 })), holdingErr);
  assert.throws(() => run(s, inv('profit', cash.id)), holdingErr);
  s = run(s, inv('sell', rajhi.id, { quantity: 1 }));
  s = run(s, inv('profit', rajhi.id));
  assert.equal(s.transactions.length, 3);
  bad(() => run(s, { type: 'tx/update', id: s.transactions[0].id, patch: { accountId: cash.id } }), 'accountId');

  const debtErr = (e) => e instanceof ValidationError && e.field === 'accountId' && /عملة الدين/.test(e.message);
  const lend = (accountId) => ({ type: 'debt/add', debt: { person: 'خالد', currency: 'SAR' }, cash: { accountId, amount: sar(500), date: '2026-12-01' } });
  assert.throws(() => run(state, lend(cash.id)), debtErr); // the debt is not added either
  let d = run(state, lend(rajhi.id));
  const debt = d.debts[0];
  assert.equal(d.transactions[0].type, 'lend');
  const repay = (accountId) => ({ type: 'tx/add', tx: { type: 'repay_in', amount: sar(100), debtId: debt.id, accountId, date: '2026-12-05' } });
  assert.throws(() => run(d, repay(cash.id)), debtErr);
  d = run(d, repay(rajhi.id));
  assert.equal(debtBalances(d)[debt.id].outstanding, sar(400));

  // income, expense, zakat and charity may use an account in any currency
  for (const tx of [
    { type: 'income', amount: sar(10), accountId: rajhi.id, categoryId: 'inc_salary' },
    { type: 'expense', amount: sar(10), accountId: rajhi.id, categoryId: 'exp_food' },
    { type: 'zakat', amount: sar(10), accountId: rajhi.id },
    { type: 'charity', amount: sar(10), accountId: rajhi.id },
  ]) assert.doesNotThrow(() => run(state, { type: 'tx/add', tx: { ...tx, date: '2026-12-02' } }));
});

test('currency: a currency sent with a transaction must be its account currency', () => {
  const { run, state, cash, rajhi } = fxBase();
  const add = (tx) => run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, categoryId: 'exp_food', date: '2026-12-02', ...tx } });
  assert.equal('currency' in add({ accountId: cash.id, currency: 'EGP' }).transactions[0], false);
  assert.equal(add({ accountId: rajhi.id, currency: 'SAR' }).transactions.length, 1);
  bad(() => add({ accountId: cash.id, currency: 'SAR' }), 'currency');
  bad(() => add({ accountId: rajhi.id, currency: 'EGP' }), 'currency');
  bad(() => add({ accountId: cash.id, currency: 'USD' }), 'currency');
});

test('currency: recurring templates follow the transfer and debt rules; posting fills toAmount', () => {
  const { run, state, cash, bank, rajhi } = fxBase();
  const rule = (template) => ({ type: 'recurring/add', rule: { name: 'تحويل شهري', frequency: 'monthly', startDate: '2026-12-31', template: { type: 'transfer', amount: egp(1433), accountId: cash.id, toAccountId: rajhi.id, ...template } } });
  // a cross-currency template may omit toAmount; a given one must be valid
  const s = run(state, rule({}));
  assert.equal('toAmount' in s.recurring[0].template, false);
  for (const toAmount of [0, -5, 1.5, 'x']) bad(() => run(state, rule({ toAmount })), 'toAmount');
  const fixed = run(state, rule({ toAmount: sar(99) }));
  assert.equal(fixed.recurring[0].template.toAmount, sar(99));
  assert.equal('toAmount' in run(state, rule({ toAccountId: bank.id, toAmount: 5 })).recurring[0].template, false);
  bad(() => run(state, rule({ currency: 'SAR' })), 'currency');
  // a repayment template uses an account in the debt currency
  const withDebt = run(state, { type: 'debt/add', debt: { person: 'بنك', direction: 'i_owe', currency: 'SAR', openingAmount: sar(1000) } });
  const debtId = withDebt.debts[0].id;
  const repay = (accountId) => ({ type: 'recurring/add', rule: { name: 'قسط', frequency: 'monthly', startDate: '2026-12-31', template: { type: 'repay_out', amount: sar(100), accountId, debtId } } });
  bad(() => run(withDebt, repay(cash.id)), 'accountId');
  assert.equal(run(withDebt, repay(rajhi.id)).recurring.length, 1);

  // posting without a toAmount converts at the posting date's rate (a flow converts at its own date)
  const id = s.recurring[0].id;
  assert.equal(run(s, { type: 'recurring/post', id }).transactions[0].toAmount, sar(100)); // 2026-12-31: 14.33
  assert.equal(run(s, { type: 'recurring/post', id, date: '2026-11-15' }).transactions[0].toAmount, Math.round(egp(1433) / 14.2));
  // an explicit toAmount wins and must be valid
  assert.equal(run(s, { type: 'recurring/post', id, toAmount: sar(98) }).transactions[0].toAmount, sar(98));
  bad(() => run(s, { type: 'recurring/post', id, toAmount: -1 }), 'toAmount');
  // a template toAmount goes with the template amount only; another amount converts at the date
  const fid = fixed.recurring[0].id;
  assert.equal(run(fixed, { type: 'recurring/post', id: fid }).transactions[0].toAmount, sar(99));
  assert.equal(run(fixed, { type: 'recurring/post', id: fid, amount: egp(2866) }).transactions[0].toAmount, sar(200));
  // recurring/update: toAmount null clears it; a same-currency destination drops it
  assert.equal('toAmount' in run(fixed, { type: 'recurring/update', id: fid, patch: { template: { toAmount: null } } }).recurring[0].template, false);
  assert.equal('toAmount' in run(fixed, { type: 'recurring/update', id: fid, patch: { template: { toAccountId: bank.id } } }).recurring[0].template, false);
});

test('recurring/post moves the schedule one step past the posted occurrence, whatever the posting date', () => {
  const { run, state, cash } = base();
  const post = (ruleExtra, date) => {
    const s = run(state, { type: 'recurring/add', rule: ruleInput(cash, ruleExtra) });
    return run(s, { type: 'recurring/post', id: s.recurring[0].id, date });
  };
  // weekly, posted 3 days early: a week after the scheduled date, not after the posting date
  let p = post({ frequency: 'weekly', startDate: '2026-12-12', nextDate: '2026-12-12' }, '2026-12-09');
  assert.equal(p.transactions[0].date, '2026-12-09');
  assert.equal(p.recurring[0].nextDate, '2026-12-19');
  // monthly, posted early in the previous month: the January occurrence does not come due again
  p = post({ startDate: '2027-01-05', nextDate: '2027-01-05' }, '2026-12-09');
  assert.equal(p.recurring[0].nextDate, '2027-02-05');
  // monthly, posted late: next month's occurrence is not skipped
  p = post({ startDate: '2026-11-15', nextDate: '2026-11-15' }, '2026-12-09');
  assert.equal(p.recurring[0].nextDate, '2026-12-15');
});

test('settings/update refuses currency and fxRates and points to their own actions', () => {
  const { run, state } = fxBase();
  assert.throws(() => run(state, { type: 'settings/update', patch: { currency: 'SAR' } }),
    (e) => e instanceof ValidationError && e.field === 'currency' && /settings\/setBaseCurrency/.test(e.message));
  assert.throws(() => run(state, { type: 'settings/update', patch: { fxRates: sarRates() } }),
    (e) => e instanceof ValidationError && e.field === 'fxRates' && /fx\/setRate/.test(e.message));
  // an undefined value is "not sent"; the metal prices currency is an ordinary setting
  const s = run(state, { type: 'settings/update', patch: { currency: undefined, theme: 'dark', metalPricesCurrency: 'SAR' } });
  assert.equal(s.settings.theme, 'dark');
  assert.equal(s.settings.currency, 'EGP');
  assert.equal(s.settings.metalPricesCurrency, 'SAR');
  bad(() => run(state, { type: 'settings/update', patch: { metalPricesCurrency: 'USD' } }), 'metalPricesCurrency');
});

test('settings/update: a new metalPricesCurrency converts the saved metal prices at today\'s rate (the nisab stays the same)', () => {
  const { run, state } = fxBase();
  state.settings.metalPrices = { gold24: egp(6600), gold21: egp(5775), gold18: 0, silver: egp(80) };
  state.settings.metalPricesUpdatedAt = '2026-12-01';
  state.settings.nisabBasis = 'silver';
  const nisab = (st) => nisabInfo(st.settings, '2026-12-09').value;
  assert.equal(nisab(state), 595 * egp(80));
  // EGP -> SAR at 14.33 (the rate of 2026-12-07): 6,600 / 14.33 = 460.5722261 riyals, 6 decimals of a halala kept
  const s = run(state, { type: 'settings/update', patch: { metalPricesCurrency: 'SAR' } });
  assert.equal(s.settings.metalPricesCurrency, 'SAR');
  assert.deepEqual(s.settings.metalPrices, { gold24: 46057.22261, gold21: 40300.069784, gold18: 0, silver: 558.269365 });
  assert.deepEqual(Object.keys(s.settings.metalPrices), ['gold24', 'gold21', 'gold18', 'silver']);
  assert.equal(s.settings.metalPricesUpdatedAt, '2026-12-01'); // converting is not a new price
  assert.equal(nisab(s), nisab(state)); // before the fix the EGP numbers were re-read as riyals: 14.33 times the nisab
  // the gold nisab too: 85 g of 21K by default (the 21K price), 85 g of 24K on request
  assert.equal(nisabInfo({ ...s.settings, nisabBasis: 'gold' }, '2026-12-09').value, 85 * egp(5775));
  assert.equal(nisabInfo({ ...s.settings, nisabBasis: 'gold', nisabGoldKarat: 24 }, '2026-12-09').value, 85 * egp(6600));
  assert.deepEqual(state.settings.metalPrices, { gold24: egp(6600), gold21: egp(5775), gold18: 0, silver: egp(80) }); // input untouched
  // a price sent with the new currency is taken as typed (already in that currency) and stamps the date
  const typed = run(state, { type: 'settings/update', patch: { metalPricesCurrency: 'SAR', metalPrices: { gold24: sar(470) } } });
  assert.equal(typed.settings.metalPrices.gold24, sar(470));
  assert.equal(typed.settings.metalPrices.silver, 558.269365);
  assert.equal(typed.settings.metalPricesUpdatedAt, '2026-12-09');
  // the same currency again, or prices alone: nothing is converted (as before)
  assert.deepEqual(run(state, { type: 'settings/update', patch: { metalPricesCurrency: 'EGP' } }).settings.metalPrices, state.settings.metalPrices);
  const priced = run(state, { type: 'settings/update', patch: { metalPrices: { silver: egp(85) } } });
  assert.deepEqual(priced.settings.metalPrices, { gold24: egp(6600), gold21: egp(5775), gold18: 0, silver: egp(85) });
  // and back to pounds: the original prices to the piastre
  const back = run(s, { type: 'settings/update', patch: { metalPricesCurrency: 'EGP' } });
  for (const metal of ['gold24', 'gold21', 'gold18', 'silver']) assert.equal(Math.round(back.settings.metalPrices[metal]), state.settings.metalPrices[metal], metal);
});

test('zakat/closeHawl keeps dueByCurrency and valuationDate from buildZakatRecord and refuses malformed ones', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  const run = (st, action) => reduce(deepFreeze(st), action, env());
  f.account({ name: 'بنك', type: 'bank', currency: 'EGP', openingBalance: egp(6000), openingDate: '2025-01-01' });
  f.account({ name: 'الراجحي', type: 'bank', currency: 'SAR', openingBalance: sar(2000), openingDate: '2025-01-01' });
  const s0 = run(f.state, { type: 'settings/update', patch: { hawlStartDate: '2025-12-01', nisabBasis: 'silver', metalPrices: { silver: egp(5) } } });
  const rec = buildZakatRecord(s0, '2026-12-09', env());
  assert.equal(rec.valuationDate, rec.hawlEnd); // the hawl ended before today: valued on its last day
  assert.deepEqual(Object.keys(rec.dueByCurrency).sort(), ['EGP', 'SAR']);
  assert.equal(rec.dueByCurrency.SAR, sar(50)); // 2.5% of 2,000 riyals, owed in riyals
  const closed = run(s0, { type: 'zakat/closeHawl', record: rec });
  assert.deepEqual(closed.zakatRecords[0].dueByCurrency, rec.dueByCurrency);
  assert.equal(closed.zakatRecords[0].valuationDate, rec.valuationDate);
  assert.deepEqual(validateState(closed).errors, []);
  const close = (record) => run(s0, { type: 'zakat/closeHawl', record: { ...rec, ...record } });
  for (const dueByCurrency of ['x', [], { USD: 100 }, { SAR: -1 }, { SAR: 1.5 }, { SAR: '100' }, { SAR: 2e15 }]) bad(() => close({ dueByCurrency }), 'dueByCurrency');
  for (const valuationDate of ['x', '2026-13-01', 20261120]) bad(() => close({ valuationDate }), 'valuationDate');
  bad(() => close({ valuationDate: '2026-12-09' }), 'valuationDate'); // after the hawl end
  // both are optional (older callers): not stored when absent or null
  const plain = close({ dueByCurrency: null, valuationDate: undefined }).zakatRecords[0];
  assert.equal('dueByCurrency' in plain, false);
  assert.equal('valuationDate' in plain, false);
  assert.equal(close({ valuationDate: '2026-11-01' }).zakatRecords[0].valuationDate, '2026-11-01');
});

test('fx/setRate upserts a rate per (currency, date); fx/deleteRate removes one', () => {
  const { run, state } = fxBase();
  let s = run(state, { type: 'fx/setRate', currency: 'SAR', rate: 14.4, date: '2026-12-09' });
  assert.deepEqual(s.settings.fxRates.at(-1), { date: '2026-12-09', currency: 'SAR', rate: 14.4 });
  assert.equal(s.settings.fxRates.length, 4);
  assert.equal(s.meta.updatedAt, NOW);
  assert.equal(state.settings.fxRates.length, 3); // input untouched
  // same (currency, date) replaces; 6 decimals kept; sorted by date
  s = run(s, { type: 'fx/setRate', currency: 'SAR', rate: 14.1234567, date: '2026-12-09' });
  assert.equal(s.settings.fxRates.length, 4);
  assert.equal(s.settings.fxRates.at(-1).rate, 14.123457);
  s = run(s, { type: 'fx/setRate', currency: 'SAR', rate: 13.9, date: '2026-09-01' });
  assert.deepEqual(s.settings.fxRates.map((e) => e.date), ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-07', '2026-12-09']);
  const set = (a) => () => run(state, { type: 'fx/setRate', currency: 'SAR', rate: 14.4, date: '2026-12-09', ...a });
  for (const currency of ['EGP', 'USD', undefined, null]) bad(set({ currency }), 'currency');
  for (const rate of [0, -1, '14.4', NaN, Infinity, 1000000, 2e6, 1e-7, null, undefined]) bad(set({ rate }), 'rate');
  for (const date of ['2026-13-01', 'today', undefined, null]) bad(set({ date }), 'date');
  assert.equal(set({ rate: 999999.5 })().settings.fxRates.at(-1).rate, 999999.5);
  // delete
  s = run(s, { type: 'fx/deleteRate', currency: 'SAR', date: '2026-12-09' });
  assert.equal(s.settings.fxRates.some((e) => e.date === '2026-12-09'), false);
  assert.equal(s.settings.fxRates.length, 4);
  bad(() => run(s, { type: 'fx/deleteRate', currency: 'SAR', date: '2026-12-09' }), 'date');
  bad(() => run(s, { type: 'fx/deleteRate', currency: 'EGP', date: '2026-10-01' }), 'currency');
  bad(() => run(s, { type: 'fx/deleteRate', currency: 'SAR', date: 'x' }), 'date');
});

test('settings/setBaseCurrency converts budgets and money settings at today\'s rate; same currency is a no-op', () => {
  const f = fixture({ settings: { fxRates: sarRates(), estimatedMonthlyIncome: egp(20000), estimatedMonthlyExpenses: 0, minActionAmount: egp(500), roundingStep: egp(10), metalPrices: { gold24: egp(4000), gold21: 0, gold18: 0, silver: 0 } } });
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  const run = (st, action) => reduce(deepFreeze(st), action, env());
  f.account({ name: 'كاش', openingBalance: egp(1000) });
  f.state.budgets = { default: { exp_food: egp(6000), exp_transport: egp(5), exp_other: 0 }, '2026-12': { exp_food: egp(7000) } };
  const state = f.state;
  const s = run(state, { type: 'settings/setBaseCurrency', currency: 'SAR' }); // 14.33 EGP per SAR on 2026-12-09
  assert.equal(s.settings.currency, 'SAR');
  assert.equal(s.settings.estimatedMonthlyIncome, sar(1396)); // 20,000 / 14.33 = 1,395.67 -> whole riyals
  assert.equal(s.settings.estimatedMonthlyExpenses, 0);
  assert.equal(s.settings.minActionAmount, sar(30)); // 34.89 -> tens of riyals
  assert.equal(s.settings.roundingStep, sar(1)); // 0.70 -> at least 1 riyal
  assert.deepEqual(s.budgets, { default: { exp_food: sar(419), exp_transport: sar(1), exp_other: 0 }, '2026-12': { exp_food: sar(488) } });
  // values in their own currency are untouched
  assert.deepEqual(s.settings.fxRates, state.settings.fxRates);
  assert.deepEqual(s.settings.metalPrices, state.settings.metalPrices);
  assert.equal(s.accounts, state.accounts);
  assert.equal(s.meta.updatedAt, NOW);
  // new entities now default to SAR
  assert.equal(run(s, { type: 'account/add', account: { name: 'الراجحي' } }).accounts.at(-1).currency, 'SAR');
  // and back to EGP: the round trip is lossless (meta.baseSwitch restores every value not changed meanwhile)
  const e = run(s, { type: 'settings/setBaseCurrency', currency: 'EGP' });
  assert.equal(e.settings.currency, 'EGP');
  assert.equal(e.settings.estimatedMonthlyIncome, egp(20000));
  assert.equal(e.settings.minActionAmount, egp(500));
  assert.equal(e.settings.roundingStep, egp(10));
  assert.deepEqual(e.budgets, state.budgets);
  assert.equal(e.meta.baseSwitch, undefined);
  // a value changed while the base was SAR converts at today's rate; the untouched ones are restored
  const changed = run(run(s, { type: 'settings/update', patch: { estimatedMonthlyIncome: sar(1500) } }),
    { type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: sar(500) });
  const e2 = run(changed, { type: 'settings/setBaseCurrency', currency: 'EGP' });
  assert.equal(e2.settings.estimatedMonthlyIncome, egp(21495)); // 1,500 x 14.33
  assert.equal(e2.budgets.default.exp_food, egp(7165)); // 500 x 14.33
  assert.equal(e2.budgets.default.exp_transport, egp(5)); // restored, not 14.33
  assert.equal(e2.settings.minActionAmount, egp(500));
  // without a recorded switch (or to another direction) values convert as before
  const noMemo = run({ ...s, meta: { ...s.meta, baseSwitch: undefined } }, { type: 'settings/setBaseCurrency', currency: 'EGP' });
  assert.equal(noMemo.settings.estimatedMonthlyIncome, egp(20005)); // 1,396 x 14.33 = 20,004.68
  assert.equal(noMemo.settings.minActionAmount, egp(430)); // 30 x 14.33 = 429.9 -> tens of pounds
  assert.equal(noMemo.settings.roundingStep, egp(14)); // 14.33 -> whole pounds
  // same currency: the very same state; unknown codes are refused
  assert.equal(run(state, { type: 'settings/setBaseCurrency', currency: 'EGP' }), state);
  for (const currency of ['USD', undefined, null, 'egp']) bad(() => run(state, { type: 'settings/setBaseCurrency', currency }), 'currency');
});

test('holding purificationPct accepts null (unknown) as well as 0-100', () => {
  const { run, state } = base();
  let s = run(state, { type: 'holding/add', holding: { name: 'أسهم', assetClass: 'stock' } });
  const id = s.holdings[0].id;
  assert.equal(s.holdings[0].purificationPct, null); // stocks start unknown
  s = run(s, { type: 'holding/update', id, patch: { name: 'أسهم 2' } }); // the stored null re-validates
  assert.equal(s.holdings[0].purificationPct, null);
  s = run(s, { type: 'holding/update', id, patch: { purificationPct: 3.5 } });
  assert.equal(s.holdings[0].purificationPct, 3.5);
  s = run(s, { type: 'holding/update', id, patch: { purificationPct: null } });
  assert.equal(s.holdings[0].purificationPct, null);
  // an explicit null stays null for any asset class; omitted keeps the class default
  assert.equal(run(state, { type: 'holding/add', holding: { name: 'صكوك', assetClass: 'sukuk', purificationPct: null } }).holdings[0].purificationPct, null);
  assert.equal(run(state, { type: 'holding/add', holding: { name: 'صكوك', assetClass: 'sukuk' } }).holdings[0].purificationPct, 0);
  assert.equal(run(state, { type: 'holding/add', holding: { name: 'صندوق', assetClass: 'equity_fund', purificationPct: 0 } }).holdings[0].purificationPct, 0);
  for (const purificationPct of [-1, 101, '5', NaN]) {
    bad(() => run(state, { type: 'holding/add', holding: { name: 'س', assetClass: 'stock', purificationPct } }), 'purificationPct');
  }
});

test('EGP-only data behaves as before: no toAmount, no currency rule, base EGP', () => {
  const { run, state, cash, bank } = base();
  let s = run(state, { type: 'tx/add', tx: { type: 'transfer', amount: egp(100), accountId: cash.id, toAccountId: bank.id, date: '2026-12-02' } });
  assert.deepEqual(Object.keys(s.transactions[0]).sort(), ['accountId', 'amount', 'createdAt', 'date', 'id', 'note', 'toAccountId', 'type', 'updatedAt']);
  s = run(s, { type: 'recurring/add', rule: ruleInput(cash, { template: { type: 'transfer', amount: egp(50), accountId: cash.id, toAccountId: bank.id } }) });
  s = run(s, { type: 'recurring/post', id: s.recurring[0].id });
  assert.equal('toAmount' in s.transactions[1], false);
  assert.equal(accountBalance(s, bank.id), egp(5150));
  assert.equal(s.settings.currency, 'EGP');
  assert.equal(s.accounts.every((a) => a.currency === 'EGP'), true);
});

// ---------------- onboarding (the order src/ui/views/onboarding.js dispatches) ----------------

function onboard(actions) {
  const f = fixture();
  const env = { uid: f.uid, now: NOW, today: f.today };
  return actions.reduce((s, action) => reduce(deepFreeze(s), action, env), createEmptyState(env));
}

test('onboarding: an SAR base (base change, rate, settings, SAR accounts, onboarded)', () => {
  const today = '2026-12-09';
  const s = onboard([
    { type: 'settings/setBaseCurrency', currency: 'SAR' },
    { type: 'fx/setRate', currency: 'SAR', rate: 14.4, date: today },
    { type: 'settings/update', patch: { estimatedMonthlyIncome: sar(12000), estimatedMonthlyExpenses: sar(8000), payday: 27, riskProfile: 'balanced', nisabBasis: 'gold', hawlStartDate: today, metalPrices: { gold24: egp(4000) } } },
    { type: 'account/add', account: { name: 'حساب الراجحي', type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: today, isEmergencyFund: false } },
    { type: 'account/add', account: { name: 'كاش', type: 'cash', currency: 'SAR', openingBalance: sar(300), openingDate: today, isEmergencyFund: true } },
    { type: 'meta/update', patch: { onboarded: true } },
  ]);
  assert.equal(s.meta.onboarded, true);
  assert.equal(s.settings.currency, 'SAR');
  assert.deepEqual(s.settings.fxRates, [{ date: today, currency: 'SAR', rate: 14.4 }]);
  assert.equal(s.settings.estimatedMonthlyIncome, sar(12000)); // entered after the base change: kept as is
  assert.equal(s.settings.minActionAmount, sar(30)); // the 500 EGP default converted at the placeholder 14.33
  assert.equal(s.settings.roundingStep, sar(1));
  assert.deepEqual(s.accounts.map((a) => [a.currency, a.openingBalance, a.isEmergencyFund]), [['SAR', sar(5000), false], ['SAR', sar(300), true]]);
  assert.equal(validateState(s).ok, true);
});

test('onboarding: an EGP base with an SAR account', () => {
  const today = '2026-12-09';
  const s = onboard([
    { type: 'fx/setRate', currency: 'SAR', rate: 14.4, date: today },
    { type: 'settings/update', patch: { estimatedMonthlyIncome: egp(20000), payday: 0, nisabBasis: 'gold', hawlStartDate: null } },
    { type: 'account/add', account: { name: 'حساب الراجحي (ريال)', type: 'bank', currency: 'SAR', openingBalance: sar(5000), openingDate: today, isEmergencyFund: false } },
    { type: 'account/add', account: { name: 'كاش', type: 'cash', currency: 'EGP', openingBalance: egp(1000), openingDate: today, isEmergencyFund: true } },
    { type: 'meta/update', patch: { onboarded: true } },
  ]);
  assert.equal(s.meta.onboarded, true);
  assert.equal(s.settings.currency, 'EGP');
  assert.deepEqual(s.settings.fxRates, [{ date: today, currency: 'SAR', rate: 14.4 }]);
  assert.equal(s.settings.minActionAmount, egp(500)); // no base change: untouched
  assert.deepEqual(s.accounts.map((a) => [a.name, a.currency, a.openingBalance]), [['حساب الراجحي (ريال)', 'SAR', 500000], ['كاش', 'EGP', 100000]]);
  assert.equal(validateState(s).ok, true);
});
