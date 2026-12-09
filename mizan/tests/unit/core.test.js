import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAmount, parseQuantity, roundMinor, toMinor, fromMinor, percentOf, allocateProportional,
  formatMoney, normalizeDigits, floorToStep,
} from '../../src/core/money.js';
import {
  addDays, addMonths, diffDays, monthEnd, monthKeysBetween, addMonthKey, toHijri, addHijriYears,
  addZakatYear, formatDate, formatHijri, relativeDays, isValidISO, todayISO,
} from '../../src/core/dates.js';
import { createEmptyState, migrate, validateState, makeTransaction, makeHolding } from '../../src/core/schema.js';
import {
  DEFAULT_CATEGORIES, RISK_PROFILES, ASSET_CLASSES, EMERGENCY_ALLOCATION, HORIZONS, PROHIBITED_INSTRUMENTS,
} from '../../src/core/constants.js';

const strip = (s) => s.replace(/[⁦⁩]/g, '');

test('parseAmount handles western, arabic digits, separators and k', () => {
  assert.equal(parseAmount('1,250.50'), 125050);
  assert.equal(parseAmount('١٬٢٥٠٫٥'), 125050);
  assert.equal(parseAmount('1250'), 125000);
  assert.equal(parseAmount('5k'), 500000);
  assert.equal(parseAmount('0.005'), 1);
  assert.equal(parseAmount('1.005'), 101);
  assert.equal(parseAmount(' 12 500 '), 1250000);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('0', { allowZero: true }), 0);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount('-5', { allowNegative: true }), -500);
  assert.equal(parseAmount(12.345), 1235);
});

test('parseAmount: "k" shifts the decimal point before rounding to piasters', () => {
  assert.equal(parseAmount('1.255k'), 125500);
  assert.equal(parseAmount('1.2345k'), 123450);
  assert.equal(parseAmount('0.005k'), 500);
  assert.equal(parseAmount('12.755k'), 1275500);
  assert.equal(parseAmount('1.23456k'), 123456);
  assert.equal(parseAmount('1.234567k'), 123457, 'the 6th decimal (a tenth of a piaster) rounds');
  assert.equal(parseAmount('2.5k'), 250000);
  assert.equal(parseAmount('.5k'), 50000);
  assert.equal(parseAmount('١٫٢٥٥k'), 125500);
  assert.equal(parseAmount('-1.255k', { allowNegative: true }), -125500);
  assert.equal(parseAmount('k'), null);
});

test('parseQuantity, rounding and helpers', () => {
  assert.equal(parseQuantity('20.5'), 20.5);
  assert.equal(parseQuantity('٢٠٫٥'), 20.5);
  assert.equal(parseQuantity('0'), null);
  assert.equal(parseQuantity('x'), null);
  assert.equal(roundMinor(100.4), 100);
  assert.equal(roundMinor(1.005 * 100), 101);
  assert.equal(roundMinor(-2.5), -3);
  assert.equal(toMinor(19.99), 1999);
  assert.equal(fromMinor(1999), 19.99);
  assert.equal(percentOf(100000, 2.5), 2500);
  assert.equal(floorToStep(123456, 1000), 123000);
  assert.equal(normalizeDigits('١٢٣٫٤'), '123.4');
});

test('allocateProportional always sums to total', () => {
  assert.deepEqual(allocateProportional(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocateProportional(10, [0, 0]), [0, 0]);
  const parts = allocateProportional(99999, [35, 10, 25, 20, 10]);
  assert.equal(parts.reduce((a, b) => a + b, 0), 99999);
  assert.deepEqual(allocateProportional(7, [0, 3, 0]), [0, 7, 0]);
});

test('formatMoney', () => {
  assert.equal(strip(formatMoney(1250000)), '12,500 ج.م');
  assert.equal(strip(formatMoney(125050)), '1,250.50 ج.م');
  assert.equal(strip(formatMoney(-125000)), '-1,250 ج.م');
  assert.equal(strip(formatMoney(125000, { sign: true })), '+1,250 ج.م');
  assert.equal(strip(formatMoney(1250000, { currency: false })), '12,500');
  assert.equal(strip(formatMoney(1250000, { compact: true })), '12.5 ألف ج.م');
  assert.equal(strip(formatMoney(125000000, { compact: true })), '1.25 مليون ج.م');
  assert.equal(strip(formatMoney(1250000, { digits: 'arab' })), '١٢٬٥٠٠ ج.م');
});

test('gregorian date arithmetic', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(diffDays('2026-12-01', '2026-12-09'), 8);
  assert.equal(monthEnd('2026-02'), '2026-02-28');
  assert.deepEqual(monthKeysBetween('2026-11', '2027-02'), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.equal(addMonthKey('2026-01', -1), '2025-12');
  assert.ok(isValidISO('2026-02-28'));
  assert.ok(!isValidISO('2026-02-30'));
  assert.match(todayISO(new Date(2026, 11, 9)), /^2026-12-09$/);
});

test('hijri conversion and hijri year anniversary', () => {
  assert.deepEqual(toHijri('2026-12-09'), { year: 1448, month: 6, day: 29 });
  const next = addHijriYears('2026-12-09', 1);
  const h = toHijri(next);
  assert.equal(h.year, 1449);
  assert.equal(h.month, 6);
  assert.ok(h.day === 29 || h.day === 30 || h.day === 28);
  const d = diffDays('2026-12-09', next);
  assert.ok(d >= 353 && d <= 356, `hijri year length ${d}`);
  assert.equal(addZakatYear('2026-12-09', 'gregorian'), '2027-12-09');
  assert.equal(formatHijri('2026-12-09'), '29 جمادى الآخرة 1448 هـ');
});

test('arabic date formatting', () => {
  assert.equal(formatDate('2026-12-09'), '9 ديسمبر 2026');
  assert.equal(formatDate('2026-12-09', { weekday: true }), 'الأربعاء، 9 ديسمبر 2026');
  assert.equal(formatDate('2026-12-09', { style: 'short' }), '9 ديسمبر');
  assert.equal(relativeDays('2026-12-09', '2026-12-09'), 'اليوم');
  assert.equal(relativeDays('2026-12-08', '2026-12-09'), 'أمس');
  assert.equal(relativeDays('2026-12-14', '2026-12-09'), 'بعد 5 أيام');
  assert.equal(relativeDays('2026-11-09', '2026-12-09'), 'منذ 30 يومًا');
});

test('constants are consistent', () => {
  for (const p of Object.values(RISK_PROFILES)) {
    assert.equal(Object.values(p.allocation).reduce((a, b) => a + b, 0), 100);
    for (const k of Object.keys(p.allocation)) assert.ok(ASSET_CLASSES[k], k);
  }
  assert.equal(Object.values(EMERGENCY_ALLOCATION).reduce((a, b) => a + b, 0), 100);
  for (const h of Object.values(HORIZONS)) {
    if (h.allocation) assert.equal(Object.values(h.allocation).reduce((a, b) => a + b, 0), 100);
  }
  const ids = DEFAULT_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('Sharia texts: trade intent for real estate, IIFA 108 on credit cards, murabaha sukuk are not traded', () => {
  const estate = ASSET_CLASSES.real_estate.conditions.join(' ');
  assert.ok(!estate.includes('المعدّ للبيع'), 'the test is the intention of trade, not being listed for sale');
  assert.match(estate, /بنية التجارة/);
  assert.match(estate, /ولو لم تعرضه للبيع/);
  assert.match(estate, /لا يجعله عروض تجارة/);

  const card = PROHIBITED_INSTRUMENTS.find((p) => p.name.includes('بطاقات الائتمان'));
  assert.ok(card);
  assert.ok(!card.name.includes('تدوير'), 'not limited to revolving a balance');
  assert.match(card.reason, /108 \(2\/12\)/);
  assert.match(card.reason, /فترة السماح/);

  assert.ok(!ASSET_CLASSES.sukuk.contract.includes('مرابحة'));
  assert.ok(ASSET_CLASSES.sukuk.conditions.some((c) => /المرابحة/.test(c) && /القيمة الاسمية|قيمتها الاسمية/.test(c)));
});

test('schema: empty state validates, migrate fills defaults', () => {
  const s = createEmptyState({ now: '2026-12-09T00:00:00.000Z' });
  assert.equal(validateState(s).ok, true);
  const m = migrate({ settings: { emergencyMonths: 3 }, accounts: [] });
  assert.equal(m.settings.emergencyMonths, 3);
  assert.equal(m.settings.nisabBasis, 'gold');
  assert.ok(m.categories.length >= DEFAULT_CATEGORIES.length);
  assert.throws(() => migrate({ schemaVersion: 999 }));
  assert.throws(() => migrate(null));
});

test('schema: validateState catches broken references', () => {
  const s = createEmptyState({ now: '2026-12-09T00:00:00.000Z' });
  s.transactions.push(makeTransaction({ type: 'expense', amount: 100, accountId: 'nope', date: '2026-12-01' }, { now: 'x', today: '2026-12-01' }));
  const r = validateState(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.path.endsWith('accountId')));
});

test('schema: makeTransaction keeps only relevant fields; makeHolding defaults from class', () => {
  const t = makeTransaction({ type: 'income', amount: 5, accountId: 'a', categoryId: 'inc_salary', holdingId: 'h' }, { today: '2026-12-01', now: 'n' });
  assert.equal(t.categoryId, 'inc_salary');
  assert.equal('holdingId' in t, false);
  const h = makeHolding({ assetClass: 'gold', karat: 21, priceSource: 'gold21' }, { today: '2026-12-01', now: 'n' });
  assert.equal(h.unit, 'gram');
  assert.equal(h.karat, 21);
  assert.equal(h.zakatablePct, 100);
  const r = makeHolding({ assetClass: 'real_estate' }, { today: '2026-12-01', now: 'n' });
  assert.equal(r.zakatablePct, 0);
  assert.equal(r.liquidity, 'locked');
});

// ---------------- F9: validateState rejects semantically broken states ----------------

import { fixture as fx, egp as pounds } from './_helpers.js';
import { validateState as validate, ledgerViolations } from '../../src/core/schema.js';
import { parseBackup as parse, serializeBackup as serialize } from '../../src/data/backup.js';
import { buildDemoState } from '../../src/data/demo.js';

function goodState() {
  const f = fx();
  const cash = f.account({ name: 'كاش', type: 'cash', openingBalance: pounds(1000) });
  const gold = f.holding({ name: 'ذهب', assetClass: 'gold', openingQuantity: 10 });
  const owed = f.debt({ person: 'أحمد', direction: 'owed_to_me', openingAmount: 5000 });
  f.debt({ person: 'سعيد', direction: 'i_owe', openingAmount: 5000 });
  f.goal({ name: 'سيارة', targetAmount: pounds(50000) });
  f.tx({ type: 'sell', amount: 100, quantity: 4, holdingId: gold.id, accountId: cash.id, date: '2026-05-01' });
  f.tx({ type: 'repay_in', amount: 1000, debtId: owed.id, accountId: cash.id, date: '2026-05-01' });
  f.tx({ type: 'income', amount: 100, accountId: cash.id, categoryId: 'inc_salary', date: '2026-05-01' });
  return JSON.parse(JSON.stringify(f.state));
}

function rejects(mutate, pathPart) {
  const s = goodState();
  mutate(s);
  const r = validate(s);
  assert.equal(r.ok, false, `should be rejected: ${pathPart}`);
  assert.ok(r.errors.some((e) => e.path.includes(pathPart)), `${pathPart} in ${JSON.stringify(r.errors.map((e) => e.path))}`);
  assert.ok(r.errors.every((e) => /[؀-ۿ]/.test(e.message)));
  // parseBackup = migrate (which repairs a few shapes, e.g. settings.expectedReturns) + validateState
  assert.equal(parse(serialize(s, '2026-12-09T00:00:00.000Z')).ok, validate(migrate(s)).ok, 'parseBackup agrees');
}

test('F9: the baseline and the demo state are valid', () => {
  assert.equal(validate(goodState()).ok, true);
  assert.equal(validate(buildDemoState()).ok, true);
});

test('F9: ledger invariants are errors flagged ledger: true', () => {
  const s = goodState();
  s.transactions.find((t) => t.type === 'sell').quantity = 15; // sold 15 of 10
  let r = validate(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.every((e) => e.ledger === true));
  assert.deepEqual(ledgerViolations(s).holdings.length, 1);
  const s2 = goodState();
  s2.transactions.find((t) => t.type === 'repay_in').amount = 9000; // repaid 9000 of 5000
  r = validate(s2);
  assert.equal(r.ok, false);
  assert.equal(ledgerViolations(s2).debts.length, 1);
  assert.equal(parse(serialize(s, '2026-12-09T00:00:00.000Z')).ok, false);
});

test('F9: transactions: wrong debt direction, wrong category kind, bad adjust direction, bad amounts', () => {
  rejects((s) => { s.transactions.find((t) => t.type === 'repay_in').debtId = s.debts.find((d) => d.direction === 'i_owe').id; }, 'debtId');
  rejects((s) => { s.transactions.find((t) => t.type === 'income').categoryId = 'exp_food'; }, 'categoryId');
  rejects((s) => { s.transactions.push({ id: 'x1', type: 'adjust', direction: 'sideways', amount: 5, date: '2026-05-01', accountId: s.accounts[0].id }); }, 'direction');
  rejects((s) => { s.transactions.find((t) => t.type === 'sell').quantity = 1e308; }, 'quantity');
  rejects((s) => { s.transactions[0].amount = Number.MAX_SAFE_INTEGER; }, 'amount');
  rejects((s) => { s.transactions[0].goalId = 'ghost'; }, 'goalId');
});

test('F9: settings are validated with the same rules as settings/update', () => {
  rejects((s) => { s.settings.theme = 'x'; }, 'settings.theme');
  rejects((s) => { s.settings.payday = 'abc'; }, 'settings.payday');
  rejects((s) => { s.settings.expectedReturns = 'str'; }, 'settings.expectedReturns');
  rejects((s) => { s.settings.emergencyMonths = -4; }, 'settings.emergencyMonths');
  rejects((s) => { s.settings.hideAmounts = 'yes'; }, 'settings.hideAmounts');
  // unknown legacy keys are tolerated in a stored/imported state
  const s = goodState();
  s.settings.legacyThing = 1;
  assert.equal(validate(s).ok, true);
});

test('F9: entity shapes: debts, goals, accounts, holdings, snapshots, budgets, recurring, zakat', () => {
  rejects((s) => { s.debts[0].openingAmount = -500; }, 'openingAmount');
  rejects((s) => { s.debts[0].date = 'garbage'; }, 'date');
  rejects((s) => { s.debts[0].kind = 'weird'; }, 'kind');
  rejects((s) => { s.snapshots = [null]; }, 'snapshots[0]');
  rejects((s) => { s.snapshots = [{ month: 'bad' }]; }, 'month');
  rejects((s) => { s.holdings[0].price = 'abc'; }, 'price');
  rejects((s) => { s.holdings[0].prices = 'x'; }, 'prices');
  rejects((s) => { s.holdings[0].unit = 'parsec'; }, 'unit');
  rejects((s) => { s.holdings[0].zakatablePct = 500; }, 'zakatablePct');
  rejects((s) => { s.budgets = { default: 'x' }; }, 'budgets.default');
  rejects((s) => { s.budgets = { default: { exp_food: -1 } }; }, 'budgets.default.exp_food');
  rejects((s) => { s.budgets = { 'not-a-month': {} }; }, 'budgets');
  rejects((s) => { s.recurring.push({ id: 'r1', frequency: 'monthly', interval: 1, startDate: '2026-01-01', nextDate: '2026-01-01' }); }, 'template');
  rejects((s) => { s.goals[0].name = ''; }, 'goals[0].name');
  rejects((s) => { s.goals[0].targetAmount = -5; }, 'targetAmount');
  rejects((s) => { s.accounts[0].name = ''; }, 'accounts[0].name');
  rejects((s) => { s.accounts[0].goalId = 'ghost'; }, 'goalId');
  rejects((s) => { s.holdings[0].goalId = 'ghost'; }, 'goalId');
  rejects((s) => { s.zakatRecords.push({ id: 'z1', hawlEnd: 'x', nisab: 0, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5 }); }, 'hawlEnd');
  rejects((s) => { s.zakatRecords.push({ id: 'z1', hawlEnd: '2026-01-01', nisab: 1.5, zakatable: 0, deductions: 0, net: 0, due: 0, rate: 2.5 }); }, 'nisab');
  rejects((s) => { s.meta = 'x'; }, 'meta');
});

test('F9: warnings (not errors) for zakat payments without a hawl, missing recurring links and dangling templates', () => {
  const s = goodState();
  s.transactions.push({ id: 'z', type: 'zakat', amount: 10, date: '2026-05-01', accountId: s.accounts[0].id });
  s.transactions.push({ id: 'rr', type: 'expense', amount: 10, date: '2026-05-01', accountId: s.accounts[0].id, categoryId: 'exp_food', recurringId: 'gone' });
  const r = validate(s);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.length >= 2);
});

test('F10: validateState never throws on malformed items', () => {
  for (const patch of [{ transactions: [null] }, { debts: [null] }, { snapshots: [null] }, { accounts: [5] }, { recurring: [null] }, { holdings: ['x'] }]) {
    const s = { ...goodState(), ...patch };
    assert.doesNotThrow(() => validate(s));
    assert.equal(validate(s).ok, false, JSON.stringify(Object.keys(patch)));
  }
});
