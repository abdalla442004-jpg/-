// Caps and repair (final review): no accepted action may leave a state that validateState rejects, and stored
// out-of-range values are repaired instead of making the whole state unusable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { reduce, ValidationError } from '../../src/state/reducer.js';
import {
  validateState, repairState, loadableState, migrate, makeHolding, makeRecurring, normalizePrices, makeAccount,
  makeCategory, makeGoal, isValidIcon, isValidColor,
  MAX_MINOR, MAX_INTERVAL, MAX_PRICE_HISTORY, MAX_NAME_LENGTH, MAX_NOTE_LENGTH, MAX_ICON_GRAPHEMES,
} from '../../src/core/schema.js';
import { nextOccurrence, pendingRecurring, upcomingRecurring, firstOccurrenceFrom } from '../../src/domain/recurring.js';
import { getDerived } from '../../src/domain/derive.js';
import { DEFAULT_SETTINGS } from '../../src/core/constants.js';

const NOW = '2026-12-09T10:00:00.000Z';
const bad = (fn, field) => assert.throws(fn, (e) => e instanceof ValidationError && (field === undefined || e.field === field) && /[؀-ۿ]/.test(e.message));

function base() {
  const f = fixture();
  const cash = f.account({ name: 'كاش', type: 'cash', openingBalance: egp(1000) });
  const env = () => ({ uid: f.uid, now: NOW, today: f.today });
  const run = (state, action) => reduce(state, action, env());
  const hold = f.holding({ name: 'صندوق', assetClass: 'equity_fund', openingQuantity: 10, openingCost: egp(1000), price: egp(100) });
  return { f, cash, hold, run, state: f.state };
}

const nonLedger = (s) => validateState(s).errors.filter((e) => !e.ledger);

test('the inbox fuzz cases that used to brick the next load are refused with an Arabic reason', () => {
  const { run, state, hold, cash } = base();
  const tpl = { type: 'expense', amount: 100, accountId: cash.id, categoryId: 'exp_food' };
  const cases = [
    [{ type: 'holding/setPrice', id: hold.id, price: MAX_MINOR + 1, date: '2026-12-01' }, 'price'],
    [{ type: 'holding/setPrice', id: hold.id, price: 1e20, date: '2026-12-01' }, 'price'],
    [{ type: 'holding/setPrice', id: hold.id, price: 1e300, date: '2026-12-01' }, 'price'],
    [{ type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: MAX_MINOR + 1 }, 'amount'],
    [{ type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: 1e15 }, 'amount'],
    [{ type: 'holding/add', holding: { name: 'x', prices: [{ date: '2026-12-01', price: 1e20 }] } }, 'prices'],
    [{ type: 'holding/add', holding: { name: 'x', prices: [{ date: 'nope', price: 1 }] } }, 'prices'],
    [{ type: 'holding/add', holding: { name: 'x', prices: 'nope' } }, 'prices'],
    [{ type: 'holding/update', id: hold.id, patch: { prices: [{ date: '2026-12-01', price: 1e20 }] } }, 'prices'],
    [{ type: 'recurring/add', rule: { frequency: 'yearly', interval: 9000, startDate: '2026-12-20', template: tpl } }, 'interval'],
    [{ type: 'recurring/add', rule: { interval: 100000, template: tpl } }, 'interval'],
    [{ type: 'recurring/add', rule: { interval: MAX_INTERVAL + 1, template: tpl } }, 'interval'],
    [{ type: 'recurring/add', rule: { interval: 0, template: tpl } }, 'interval'],
  ];
  for (const [action, field] of cases) bad(() => run(state, action), field);
  // the limits themselves are accepted, and the result is valid
  let s = run(state, { type: 'holding/setPrice', id: hold.id, price: MAX_MINOR, date: '2026-12-01' });
  s = run(s, { type: 'budget/set', month: 'default', categoryId: 'exp_food', amount: MAX_MINOR });
  s = run(s, { type: 'recurring/add', rule: { frequency: 'yearly', interval: MAX_INTERVAL, startDate: '2026-12-20', template: tpl } });
  assert.deepEqual(nonLedger(s), []);
  const rule = s.recurring.at(-1);
  s = run(s, { type: 'recurring/skip', id: rule.id });
  assert.equal(s.recurring.at(-1).nextDate, '2146-12-20');
  assert.deepEqual(nonLedger(s), []);
});

test('a holding price history is validated, sorted, one point per date and capped at the newest 120', () => {
  const { run, state, hold } = base();
  const prices = Array.from({ length: 150 }, (_, i) => ({ date: `2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, price: 1000 + i }));
  prices.push({ date: '2026-01-01', price: 7 }); // a second point for a date: the last one wins
  const s = run(state, { type: 'holding/update', id: hold.id, patch: { prices: [...prices].reverse() } });
  const kept = s.holdings[0].prices;
  assert.equal(kept.length, MAX_PRICE_HISTORY);
  assert.deepEqual(kept.map((p) => p.date), [...kept.map((p) => p.date)].sort());
  assert.equal(kept.at(-1).price, 1149);
  assert.deepEqual(nonLedger(s), []);
  assert.deepEqual(normalizePrices([{ date: '2026-01-02', price: 2 }, { date: '2026-01-01', price: 1 }, { date: '2026-01-01', price: 3 }, null, { date: 'x', price: 1 }]),
    [{ date: '2026-01-01', price: 3 }, { date: '2026-01-02', price: 2 }]);
  assert.equal(makeHolding({ prices: [{ date: '2026-01-01', price: 1e20 }] }).prices.length, 0);
  // setPrice keeps the cap too
  let t = s;
  for (let i = 0; i < 5; i += 1) t = run(t, { type: 'holding/setPrice', id: hold.id, price: 2000 + i, date: `2026-12-0${i + 1}` });
  assert.equal(t.holdings[0].prices.length, MAX_PRICE_HISTORY);
  assert.equal(t.holdings[0].price, 2004);
});

test('free text is capped so no stored item approaches the storage limit of one document', () => {
  const { run, state, cash, hold } = base();
  const long = (n) => 'م'.repeat(n);
  bad(() => run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-01', note: long(MAX_NOTE_LENGTH + 1) } }), 'note');
  bad(() => run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-01', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) } }), 'tags');
  bad(() => run(state, { type: 'account/add', account: { name: long(MAX_NAME_LENGTH + 1) } }), 'name');
  bad(() => run(state, { type: 'account/update', id: cash.id, patch: { notes: long(MAX_NOTE_LENGTH + 1) } }), 'notes');
  bad(() => run(state, { type: 'holding/update', id: hold.id, patch: { institution: long(MAX_NAME_LENGTH + 1) } }), 'institution');
  bad(() => run(state, { type: 'debt/add', debt: { person: long(MAX_NAME_LENGTH + 1), direction: 'i_owe', openingAmount: 100 } }), 'person');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'عمرة', targetAmount: 100, notes: long(MAX_NOTE_LENGTH + 1) } }), 'notes');
  bad(() => run(state, { type: 'category/add', category: { name: long(MAX_NAME_LENGTH + 1), kind: 'expense' } }), 'name');
  bad(() => run(state, { type: 'recurring/add', rule: { name: 'نت', template: { type: 'expense', amount: 1, accountId: cash.id, note: long(MAX_NOTE_LENGTH + 1) } } }), 'note');
  // at the limit: fine
  const s = run(state, { type: 'tx/add', tx: { type: 'expense', amount: 100, accountId: cash.id, date: '2026-12-01', note: long(MAX_NOTE_LENGTH) } });
  assert.equal(s.transactions.at(-1).note.length, MAX_NOTE_LENGTH);
});

test('metal prices keep the date they were read on (e.g. the hawl due date), never a future one', () => {
  const { run, state } = base();
  let s = run(state, { type: 'settings/update', patch: { metalPrices: { gold24: 500000 }, metalPricesUpdatedAt: '2026-10-21' } });
  assert.equal(s.settings.metalPricesUpdatedAt, '2026-10-21');
  s = run(s, { type: 'settings/update', patch: { metalPrices: { gold24: 510000 } } });
  assert.equal(s.settings.metalPricesUpdatedAt, '2026-12-09'); // no date sent: today
  bad(() => run(state, { type: 'settings/update', patch: { metalPrices: { gold24: 1 }, metalPricesUpdatedAt: '2026-12-10' } }), 'metalPricesUpdatedAt');
});

test('recurring dates never leave 4-digit years: no next occurrence -> null, posting pauses the rule', () => {
  const rule = makeRecurring({ frequency: 'yearly', interval: 120, startDate: '9950-01-01', template: { type: 'expense', amount: 1 } });
  assert.equal(nextOccurrence('9950-01-01', rule), null);
  assert.equal(nextOccurrence('nope', rule), null);
  assert.equal(nextOccurrence('2026-01-31', { frequency: 'monthly', interval: 1, startDate: '2026-01-31', nextDate: '2026-01-31' }), '2026-02-28');
  assert.equal(makeRecurring({ interval: 9000 }).interval, MAX_INTERVAL);
  const { run, state, cash } = base();
  let s = run(state, { type: 'recurring/add', rule: { frequency: 'yearly', interval: 120, startDate: '9950-01-01', template: { type: 'expense', amount: 1, accountId: cash.id } } });
  const id = s.recurring.at(-1).id;
  s = run(s, { type: 'recurring/post', id, date: '9950-01-01' });
  const r = s.recurring.find((x) => x.id === id);
  assert.equal(r.active, false);
  assert.equal(r.nextDate, '9950-01-01');
  assert.deepEqual(nonLedger(s), []);
  // first occurrence on or after a date (where a rule that fell behind continues)
  const rent = makeRecurring({ frequency: 'monthly', startDate: '2020-01-15', template: { type: 'expense', amount: 1 } });
  assert.equal(firstOccurrenceFrom(rent, '2026-12-09'), '2026-12-15');
  assert.equal(firstOccurrenceFrom(rent, '2026-12-15'), '2026-12-15');
});

test('a stored rule with a broken next date never breaks the screens', () => {
  const { f, cash } = base();
  f.recurring({ id: 'r_ok', name: 'نت', frequency: 'monthly', startDate: '2026-12-15', template: { type: 'expense', amount: 100, accountId: cash.id } });
  const broken = f.recurring({ id: 'r_bad', name: 'كل 9000 سنة', frequency: 'yearly', startDate: '2026-12-20', template: { type: 'expense', amount: 100, accountId: cash.id } });
  broken.interval = 9000;
  broken.nextDate = '11026-12-20';
  const noTemplate = f.recurring({ id: 'r_tpl', name: 'بدون قالب', startDate: '2026-12-01', template: { type: 'expense', amount: 1, accountId: cash.id } });
  delete noTemplate.template;
  assert.deepEqual(pendingRecurring(f.state, '2026-12-31').map((p) => p.rule.id), ['r_ok']);
  assert.deepEqual(upcomingRecurring(f.state, '2026-12-09').map((p) => p.rule.id), ['r_ok']);
  const d = getDerived(f.state, '2026-12-09');
  assert.ok(d.liquidity && Array.isArray(d.insights));
});

test('repairState fixes out-of-range values and leaves everything else (and the input) untouched', () => {
  const { f } = base();
  const s = JSON.parse(JSON.stringify(f.state));
  s.holdings[0].price = 2e13;
  s.holdings[0].prices = [{ date: '2026-11-01', price: 5000 }, { date: '2026-12-01', price: 1e20 }];
  s.budgets = { default: { exp_food: 9e15, exp_transport: 100 }, '2026-12': { exp_food: -5 } };
  s.recurring.push(makeRecurring({ id: 'r1', interval: 3, template: { type: 'expense', amount: 1 } }));
  s.recurring[0].interval = 1e6;
  s.settings.metalPrices = { ...s.settings.metalPrices, gold24: 1e20, platinum: 5 };
  s.settings.emergencyMonths = 99;
  const frozen = JSON.stringify(s);
  assert.ok(nonLedger(s).length > 0);
  const { state: fixed, fixes } = repairState(s);
  assert.equal(JSON.stringify(s), frozen); // pure
  assert.deepEqual(nonLedger(fixed), []);
  assert.equal(fixed.holdings[0].price, 5000);
  assert.deepEqual(fixed.budgets, { default: { exp_transport: 100 }, '2026-12': {} });
  assert.equal(fixed.recurring[0].interval, MAX_INTERVAL);
  assert.equal(fixed.settings.metalPrices.gold24, 0);
  assert.equal('platinum' in fixed.settings.metalPrices, false);
  assert.equal(fixed.settings.emergencyMonths, DEFAULT_SETTINGS.emergencyMonths);
  assert.equal(fixed.accounts, s.accounts);
  assert.ok(fixes.length >= 6 && fixes.every((x) => /[؀-ۿ]/.test(x.message)));
  // nothing to fix: the same object
  const clean = repairState(f.state);
  assert.equal(clean.state, f.state);
  assert.deepEqual(clean.fixes, []);
});

test('state/replace restores a backup with out-of-range values (repaired) but still refuses broken structure', () => {
  const { f, run, state } = base();
  const backup = JSON.parse(JSON.stringify(f.state));
  backup.holdings[0].price = 2e13;
  backup.budgets = { default: { exp_food: 9e15 } };
  const s = run(state, { type: 'state/replace', state: backup });
  assert.equal(s.holdings[0].price, 0);
  assert.deepEqual(s.budgets.default, {});
  assert.deepEqual(nonLedger(s), []);
  const broken = { ...backup, accounts: [{ id: 'a' }] };
  bad(() => run(state, { type: 'state/replace', state: broken }), 'state');
  assert.equal(loadableState(broken).state, null);
});

// --- icons, colors, names and notes (safety: they reach every screen and inline styles) ---------------------------

test('factories keep an icon only as a short emoji text and a color only as #rrggbb', () => {
  const env = { uid: (p) => `${p}_1`, now: NOW, today: '2026-12-09' };
  assert.equal(makeGoal({ name: 'حج', icon: { toString: () => '<b>' } }, env).icon, '🎯');
  assert.equal(makeGoal({ name: 'حج', icon: 42 }, env).icon, '🎯');
  assert.equal(makeGoal({ name: 'حج', icon: 'مش إيموجي خالص' }, env).icon, '🎯'); // more than 8 characters
  assert.equal(makeGoal({ name: 'حج', icon: ' 🕋 ' }, env).icon, '🕋');
  assert.equal(makeGoal({ name: 'حج', icon: '👨‍👩‍👧' }, env).icon, '👨‍👩‍👧'); // one family emoji is one character
  assert.equal(makeCategory({ name: 'x', icon: ['🛒'] }, env).icon, '📦');
  assert.equal(makeCategory({ name: 'x', kind: 'income', icon: {} }, env).icon, '➕');
  assert.equal(makeCategory({ name: 'x', color: 'red;background:url(https://example.com/x)' }, env).color, '#64748b');
  assert.equal(makeCategory({ name: 'x', color: { a: 1 } }, env).color, '#64748b');
  assert.equal(makeCategory({ name: 'x', color: '#0F766E' }, env).color, '#0F766E');
  assert.equal(makeAccount({ name: 'x', color: 'url(javascript:alert(1))' }, env).color, null);
  assert.equal(makeAccount({ name: 'x', color: '#fff' }, env).color, null); // 3 digits: not the stored form
  assert.equal(makeAccount({ name: 'x', color: '#0ea5e9' }, env).color, '#0ea5e9');
  // names and notes are text: a number becomes its text, an object or a list is not shown as "[object Object]"
  assert.equal(makeAccount({ name: 1234, notes: { a: 1 } }, env).name, '1234');
  assert.equal(makeAccount({ name: 1234, notes: { a: 1 } }, env).notes, '');
  assert.equal(makeGoal({ name: { a: 1 }, notes: ['x'] }, env).name, 'هدف');
  assert.equal(makeGoal({ name: '  عربية  ', notes: 7 }, env).notes, '7');
  assert.equal(isValidIcon('👨‍👩‍👧'.repeat(MAX_ICON_GRAPHEMES)), true);
  assert.equal(isValidIcon('👨‍👩‍👧'.repeat(MAX_ICON_GRAPHEMES + 1)), false);
  assert.equal(isValidIcon(`a${'́'.repeat(MAX_NAME_LENGTH)}`), false); // one character, but far too long
  assert.equal(isValidIcon(''), false);
  assert.equal(isValidColor('#abcdef'), true);
  assert.equal(isValidColor('#abcdeg'), false);
});

test('the reducer refuses an icon that is not text and stores only safe looks', () => {
  const { run, state, cash } = base();
  bad(() => run(state, { type: 'goal/add', goal: { name: 'عربية', targetAmount: egp(1000), icon: { evil: true } } }), 'icon');
  bad(() => run(state, { type: 'goal/add', goal: { name: 'عربية', targetAmount: egp(1000), icon: 7 } }), 'icon');
  bad(() => run(state, { type: 'category/add', category: { name: 'نادي', kind: 'expense', icon: ['⚽'] } }), 'icon');
  let s = run(state, { type: 'goal/add', goal: { name: 'عربية', targetAmount: egp(1000), icon: '🚗' } });
  const goal = s.goals.at(-1);
  assert.equal(goal.icon, '🚗');
  bad(() => run(s, { type: 'goal/update', id: goal.id, patch: { icon: { evil: true } } }), 'icon');
  s = run(s, { type: 'goal/update', id: goal.id, patch: { icon: 'نص طويل مش أيقونة' } });
  assert.equal(s.goals.at(-1).icon, '🎯'); // a long text is not an icon: the default instead
  s = run(s, { type: 'category/add', category: { name: 'نادي', kind: 'expense', icon: '⚽', color: 'red' } });
  const cat = s.categories.at(-1);
  assert.equal(cat.icon, '⚽');
  assert.equal(cat.color, '#64748b');
  bad(() => run(s, { type: 'category/update', id: cat.id, patch: { icon: { evil: true } } }), 'icon');
  s = run(s, { type: 'category/update', id: cat.id, patch: { color: 'expression(alert(1))' } });
  assert.equal(s.categories.at(-1).color, '#64748b');
  s = run(s, { type: 'account/update', id: cash.id, patch: { color: '"><img src=x>' } });
  assert.equal(s.accounts.find((a) => a.id === cash.id).color, null);
  assert.deepEqual(nonLedger(s), []);
});

test('stored icons, colors, names and notes of any type are repaired on load', () => {
  const { f } = base();
  f.goal({ name: 'حج', targetAmount: egp(50000) });
  const stored = JSON.parse(JSON.stringify(f.state));
  stored.goals[0].icon = { evil: '<img src=x onerror=alert(1)>' };
  stored.goals[0].notes = ['x'];
  const ci = stored.categories.findIndex((c) => c.id === 'exp_food');
  stored.categories[ci].icon = 42;
  stored.categories[ci].color = 'red;background:url(https://example.com/x)';
  stored.accounts[0].color = { a: 1 };
  stored.accounts[0].name = 1234;
  const frozen = JSON.stringify(stored);
  // as stored (before migrate), validateState rejects them and repairState lists every fix
  const errors = nonLedger(stored).map((e) => e.path);
  for (const path of ['goals[0].icon', 'goals[0].notes', `categories[${ci}].icon`, `categories[${ci}].color`, 'accounts[0].color', 'accounts[0].name']) {
    assert.ok(errors.includes(path), path);
  }
  const { state: fixed, fixes } = repairState(stored);
  assert.equal(JSON.stringify(stored), frozen); // pure
  assert.deepEqual(nonLedger(fixed), []);
  assert.equal(fixes.length, 6);
  assert.ok(fixes.every((x) => /[؀-ۿ]/.test(x.message)));
  assert.equal(fixed.goals[0].icon, '🎯');
  assert.equal(fixed.goals[0].notes, '');
  assert.equal(fixed.categories[ci].icon, '📦');
  assert.equal(fixed.categories[ci].color, '#64748b');
  assert.equal(fixed.accounts[0].color, null);
  assert.equal(fixed.accounts[0].name, '1234');
  assert.equal(fixed.holdings, stored.holdings); // untouched collections keep their identity
  // the load path (migrate on every load) gives the same values, and loading twice changes nothing more
  const loaded = loadableState(stored);
  assert.ok(loaded.state);
  for (const k of ['goals', 'categories', 'accounts']) assert.deepEqual(loaded.state[k], fixed[k]);
  assert.deepEqual(migrate(loaded.state), loaded.state);
  assert.equal(JSON.stringify(stored), frozen);
});
