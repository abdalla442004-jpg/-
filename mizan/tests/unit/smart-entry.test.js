import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEntryPrompt, parseEntryDrafts, runSmartEntry, createDictation, MAX_DRAFTS } from '../../src/claude/smartEntry.js';
import { fixture } from './_helpers.js';

const TODAY = '2026-12-09';

function world() {
  const f = fixture({ today: TODAY });
  const bank = f.account({ name: 'بنك مصر', type: 'bank', openingBalance: 1000000 });
  const cash = f.account({ name: 'كاش', type: 'cash', openingBalance: 50000 });
  const rajhi = f.account({ name: 'الراجحي', type: 'bank', openingBalance: 500000 });
  rajhi.currency = 'SAR'; // SPEC 13: set directly so these tests do not depend on the schema change
  const ahly = f.account({ name: 'أهلي مصر', type: 'bank', openingBalance: 0 });
  const old = f.account({ name: 'قديم', type: 'bank', openingBalance: 0 });
  old.archived = true;
  // usage: bank is the most used EGP account, rajhi the SAR one
  for (let i = 0; i < 3; i += 1) f.tx({ type: 'expense', amount: 1000, accountId: bank.id, categoryId: 'exp_food', date: '2026-12-01' });
  f.tx({ type: 'expense', amount: 1000, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-02' });
  const hold = f.holding({ name: 'صندوق', assetClass: 'money_market', unit: 'unit', price: 1000, openingQuantity: 1, openingCost: 1000, openingDate: '2026-01-01' });
  const owed = f.debt({ direction: 'owed_to_me', person: 'محمد', openingAmount: 100000, date: '2026-10-01' });
  const iowe = f.debt({ direction: 'i_owe', person: 'المعرض', openingAmount: 100000, date: '2026-10-01' });
  return { f, state: f.state, bank, cash, rajhi, ahly, old, hold, owed, iowe };
}

const one = (json, w) => parseEntryDrafts(json, w.state, TODAY);

test('prompt: instructions in English, data compact, user text verbatim, only live ids', () => {
  const w = world();
  const text = 'صرفت 150 ريال بنزين "من" الراجحي\nسطر تاني';
  const p = buildEntryPrompt(w.state, text, TODAY);
  assert.match(p, /ONLY a JSON array/);
  assert.match(p, /MAJOR units/);
  assert.match(p, /\[\]/);
  assert.ok(p.includes(text), 'verbatim user text');
  assert.ok(p.includes(w.rajhi.id) && p.includes(w.bank.id));
  assert.ok(!p.includes(w.old.id), 'archived accounts are not offered');
  assert.ok(p.includes(`"today":"${TODAY}"`));
  assert.match(p, /riyal|ريال/);
});

test('parse: a plain expense in the right currency', () => {
  const w = world();
  const r = one([{ type: 'expense', amount: '150', currency: 'SAR', accountId: w.rajhi.id, categoryId: 'exp_transport', date: TODAY, note: 'بنزين' }], w);
  assert.equal(r.dropped.length, 0);
  assert.deepEqual(r.drafts[0].payload, { type: 'expense', amount: 15000, accountId: w.rajhi.id, date: TODAY, note: 'بنزين', categoryId: 'exp_transport' });
  assert.equal(r.drafts[0].currency, 'SAR');
  assert.deepEqual(r.drafts[0].warnings, []);
});

test('parse: amounts as numbers, strings, Arabic digits and 5k', () => {
  const w = world();
  const mk = (amount) => one([{ type: 'income', amount, accountId: w.bank.id, categoryId: 'inc_salary' }], w).drafts[0]?.payload.amount;
  assert.equal(mk(12000), 1200000);
  assert.equal(mk('12,000.50'), 1200050);
  assert.equal(mk('١٢٠٠'), 120000);
  assert.equal(mk('5k'), 500000);
  assert.equal(mk(0.1 + 0.2), 30);
});

test('parse: bad amounts are dropped (zero, negative, text, NaN, huge, missing)', () => {
  const w = world();
  for (const amount of [0, -5, '-5', 'abc', '', null, undefined, NaN, Infinity, {}, [], '1e99', 1e15]) {
    const r = one([{ type: 'expense', amount, accountId: w.bank.id }], w);
    assert.equal(r.drafts.length, 0, `amount ${String(amount)}`);
    assert.equal(r.dropped.length, 1);
    assert.equal(r.dropped[0].code, 'bad_amount');
  }
});

test('parse: unknown or unsupported types are dropped', () => {
  const w = world();
  for (const type of ['', 'buy', 'sell', 'adjust', 'gift', 5, null, undefined, 'EXPENSE']) {
    const r = one([{ type, amount: 10, accountId: w.bank.id }], w);
    assert.equal(r.drafts.length, 0, String(type));
    assert.equal(r.dropped[0].code, 'bad_type');
  }
});

test('parse: wrong container types never throw', () => {
  const w = world();
  for (const json of [null, undefined, 5, 'nope', '{', true, {}, { drafts: 'x' }, [null, 1, 'a', [], {}], '[]']) {
    const r = one(json, w);
    assert.deepEqual(r.drafts, []);
    assert.ok(Array.isArray(r.dropped));
  }
  assert.equal(one('[{"type":"expense","amount":5,"accountId":"' + w.bank.id + '"}]', w).drafts.length, 1, 'JSON string accepted');
  assert.equal(one({ drafts: [{ type: 'expense', amount: 5, accountId: w.bank.id }] }, w).drafts.length, 1, 'wrapped array accepted');
  assert.equal(one({ type: 'expense', amount: 5, accountId: w.bank.id }, w).drafts.length, 1, 'single object accepted');
});

test('parse: unknown / archived account falls back to the most used account with a warning', () => {
  const w = world();
  for (const accountId of ['acc_nope', w.old.id, 7, null, undefined]) {
    const r = one([{ type: 'expense', amount: 10, accountId, categoryId: 'exp_food' }], w);
    assert.equal(r.drafts[0].payload.accountId, w.bank.id, String(accountId));
    assert.ok(r.drafts[0].warnings.length >= 1);
  }
});

test('parse: with no account id the currency picks an account of that currency', () => {
  const w = world();
  const r = one([{ type: 'expense', amount: 10, currency: 'SAR', categoryId: 'exp_food' }], w);
  assert.equal(r.drafts[0].payload.accountId, w.rajhi.id);
});

test('parse: currency that does not match the account is dropped', () => {
  const w = world();
  const r = one([{ type: 'expense', amount: 10, currency: 'SAR', accountId: w.bank.id }], w);
  assert.equal(r.drafts.length, 0);
  assert.equal(r.dropped[0].code, 'currency_mismatch');
  // an unknown currency string is ignored, not fatal
  assert.equal(one([{ type: 'expense', amount: 10, currency: 'USD', accountId: w.bank.id }], w).drafts.length, 1);
});

test('parse: category must exist and match the type, else null with a warning', () => {
  const w = world();
  for (const categoryId of ['nope', 'inc_salary', undefined, 3]) {
    const r = one([{ type: 'expense', amount: 10, accountId: w.bank.id, categoryId }], w);
    assert.equal(r.drafts[0].payload.categoryId, null, String(categoryId));
    assert.ok(r.drafts[0].warnings.length);
  }
  assert.equal(one([{ type: 'income', amount: 10, accountId: w.bank.id, categoryId: 'inc_salary' }], w).drafts[0].payload.categoryId, 'inc_salary');
});

test('parse: dates (default today, bad date warns, +1 day ok, further future dropped, past ok)', () => {
  const w = world();
  const d = (date) => one([{ type: 'expense', amount: 10, accountId: w.bank.id, categoryId: 'exp_food', date }], w);
  assert.equal(d(undefined).drafts[0].payload.date, TODAY);
  assert.equal(d('امبارح').drafts[0].payload.date, TODAY);
  assert.ok(d('2026-02-30').drafts[0].warnings.length);
  assert.equal(d('2026-12-10').drafts[0].payload.date, '2026-12-10');
  assert.equal(d('2026-12-11').drafts.length, 0);
  assert.equal(d('2026-12-11').dropped[0].code, 'future_date');
  assert.equal(d('2026-11-30').drafts[0].payload.date, '2026-11-30');
});

test('parse: transfers (same account, unknown target, same currency, cross currency)', () => {
  const w = world();
  const t = (extra) => one([{ type: 'transfer', amount: 100, accountId: w.bank.id, ...extra }], w);
  assert.equal(t({ toAccountId: w.bank.id }).dropped[0].code, 'same_account');
  assert.equal(t({ toAccountId: 'nope' }).dropped[0].code, 'bad_to_account');
  assert.equal(t({}).dropped[0].code, 'bad_to_account');
  assert.equal(t({ toAccountId: w.old.id }).dropped[0].code, 'bad_to_account');
  const same = t({ toAccountId: w.cash.id, toAmount: 999 });
  assert.equal(same.drafts[0].payload.toAmount, undefined, 'toAmount is not kept for same-currency transfers');
  const cross = one([{ type: 'transfer', amount: 3000, currency: 'SAR', accountId: w.rajhi.id, toAccountId: w.ahly.id, toAmount: 42800 }], w);
  assert.equal(cross.drafts[0].payload.toAmount, 4280000);
  assert.deepEqual(cross.drafts[0].warnings, []);
});

test('parse: cross-currency transfer without toAmount is converted with a warning', () => {
  const w = world();
  const r = one([{ type: 'transfer', amount: 100, accountId: w.rajhi.id, toAccountId: w.ahly.id }], w);
  assert.equal(r.drafts[0].payload.toAmount, 143300 * 1, 'SAR 100.00 -> EGP at the indicative 14.33');
  assert.ok(r.drafts[0].warnings.length);
  const bad = one([{ type: 'transfer', amount: 100, accountId: w.rajhi.id, toAccountId: w.ahly.id, toAmount: -4 }], w);
  assert.ok(bad.drafts[0].payload.toAmount > 0 && bad.drafts[0].warnings.length);
});

test('parse: debts need an open debt with the right direction and currency; profit needs a holding', () => {
  const w = world();
  const dbt = (type, debtId, accountId = w.bank.id) => one([{ type, amount: 10, accountId, debtId }], w);
  assert.equal(dbt('repay_in', w.owed.id).drafts[0].payload.debtId, w.owed.id);
  assert.equal(dbt('lend', w.owed.id).drafts.length, 1);
  assert.equal(dbt('repay_out', w.iowe.id).drafts.length, 1);
  assert.equal(dbt('repay_in', w.iowe.id).dropped[0].code, 'debt_direction');
  assert.equal(dbt('repay_in', 'nope').dropped[0].code, 'bad_debt');
  assert.equal(dbt('repay_in', w.owed.id, w.rajhi.id).dropped[0].code, 'currency_mismatch');
  assert.equal(one([{ type: 'profit', amount: 10, accountId: w.bank.id, holdingId: w.hold.id }], w).drafts.length, 1);
  assert.equal(one([{ type: 'profit', amount: 10, accountId: w.bank.id, holdingId: 'x' }], w).dropped[0].code, 'bad_holding');
});

test('parse: notes are trimmed and capped; many drafts are capped; order is kept', () => {
  const w = world();
  const long = 'ن'.repeat(500);
  assert.equal(one([{ type: 'expense', amount: 1, accountId: w.bank.id, note: `  ${long}  ` }], w).drafts[0].payload.note.length, 140);
  assert.equal(one([{ type: 'expense', amount: 1, accountId: w.bank.id, note: 42 }], w).drafts[0].payload.note, '');
  const many = Array.from({ length: MAX_DRAFTS + 3 }, (_, i) => ({ type: 'expense', amount: i + 1, accountId: w.bank.id }));
  const r = one(many, w);
  assert.equal(r.drafts.length, MAX_DRAFTS);
  assert.equal(r.dropped.length, 3);
  assert.deepEqual(r.drafts.map((x) => x.payload.amount), many.slice(0, MAX_DRAFTS).map((x) => (x.amount) * 100));
});

test('parse: mixed batch keeps the good ones and reports the dropped index', () => {
  const w = world();
  const r = one([
    { type: 'expense', amount: 10, accountId: w.bank.id, categoryId: 'exp_food' },
    { type: 'expense', amount: -1, accountId: w.bank.id },
    'junk',
    { type: 'income', amount: 5, accountId: w.cash.id, categoryId: 'inc_salary' },
  ], w);
  assert.equal(r.drafts.length, 2);
  assert.deepEqual(r.dropped.map((x) => x.index), [1, 2]);
});

test('parse: pure (does not touch the state) and an empty state does not throw', () => {
  const w = world();
  const before = JSON.stringify(w.state);
  one([{ type: 'expense', amount: 10, accountId: w.bank.id }], w);
  assert.equal(JSON.stringify(w.state), before);
  const r = parseEntryDrafts([{ type: 'expense', amount: 10 }], { accounts: [], settings: {} }, TODAY);
  assert.equal(r.drafts.length, 0);
  assert.deepEqual(parseEntryDrafts([], null, TODAY), { drafts: [], dropped: [] });
});

test('runSmartEntry: quick tier, no cache, parsed drafts', async () => {
  const w = world();
  let seen;
  const sample = { json: async (prompt, opts) => { seen = { prompt, opts }; return [{ type: 'expense', amount: '150', currency: 'SAR', accountId: w.rajhi.id, categoryId: 'exp_transport' }]; } };
  const r = await runSmartEntry({ sample, state: w.state, text: 'صرفت 150 ريال بنزين', today: TODAY });
  assert.equal(r.drafts.length, 1);
  assert.equal(seen.opts.modelTier, 'quick');
  assert.equal(seen.opts.cache, false);
  assert.ok(seen.prompt.includes('صرفت 150 ريال بنزين'));
});

test('runSmartEntry: maps errors to Arabic copy and code; guards empty text', async () => {
  const w = world();
  const sample = { json: async () => { throw { code: 'rate_limited', message: 'x' }; } };
  const r = await runSmartEntry({ sample, state: w.state, text: 'x', today: TODAY });
  assert.equal(r.code, 'rate_limited');
  assert.match(r.error, /[؀-ۿ]/);
  assert.equal((await runSmartEntry({ sample, state: w.state, text: '   ', today: TODAY })).code, 'empty');
  assert.equal((await runSmartEntry({ sample: null, state: w.state, text: 'x', today: TODAY })).code, 'sampling_disabled');
  const weird = await runSmartEntry({ sample: { json: async () => { throw new Error('boom'); } }, state: w.state, text: 'x', today: TODAY });
  assert.ok(weird.error && weird.code);
});

test('dictation helper: real-style API (onFinal) and fake-style (start resolves text)', async () => {
  const finals = [];
  const states = [];
  let fire;
  const real = {
    onFinal: (fn) => { fire = fn; return () => { fire = null; }; },
    onPartial: () => () => {}, onState: () => () => {},
    start: async () => {}, stop: async () => {},
  };
  const a = createDictation(real, { onFinal: (t) => finals.push(t), onState: (on) => states.push(on) });
  a.toggle();
  await new Promise((r) => setTimeout(r, 0));
  fire({ text: 'مرحبا' });
  assert.deepEqual(finals, ['مرحبا']);
  a.dispose();
  assert.equal(fire, null);

  const got = [];
  const b = createDictation({ start: async () => 'قبضت المرتب', stop: async () => {} }, { onFinal: (t) => got.push(t) });
  b.toggle();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(got, ['قبضت المرتب']);
  assert.equal(b.listening, false);

  const errs = [];
  const c = createDictation({ start: async () => { throw { code: 'not_granted' }; }, stop: async () => {} }, { onError: (m) => errs.push(m) });
  c.toggle();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(errs.length, 1);
});
