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
import { DEFAULT_CATEGORIES, RISK_PROFILES, ASSET_CLASSES, EMERGENCY_ALLOCATION, HORIZONS } from '../../src/core/constants.js';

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
