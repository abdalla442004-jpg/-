import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  baseCurrency, normalizeRate, rateFor, convert, convertInfo, toBase, sumInBase, currenciesInUse, fxStatus,
  impliedRate, upsertRate, removeRate,
} from '../../src/core/fx.js';
import { CURRENCIES, CURRENCY_CODES, FX_PIVOT, INDICATIVE_FX, FX_MAX_ENTRIES, isCurrencyCode, currencyInfo } from '../../src/core/currencies.js';
import { addDays } from '../../src/core/dates.js';

const RATES = [
  { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
  { date: '2026-11-01', currency: 'SAR', rate: 14.2 },
  { date: '2026-12-07', currency: 'SAR', rate: 14.33 },
];
const settings = (over = {}) => ({ currency: 'EGP', fxRates: RATES, ...over });

test('catalog: two currencies, EGP pivot, indicative SAR placeholder', () => {
  assert.deepEqual([...CURRENCY_CODES], ['EGP', 'SAR']);
  assert.equal(FX_PIVOT, 'EGP');
  assert.equal(CURRENCIES.SAR.symbol, 'ر.س');
  assert.equal(CURRENCIES.EGP.minorName, 'قرش');
  assert.equal(CURRENCIES.SAR.minorName, 'هللة');
  assert.equal(INDICATIVE_FX.SAR, 14.33);
  assert.ok(isCurrencyCode('SAR') && !isCurrencyCode('USD') && !isCurrencyCode(undefined));
  assert.equal(currencyInfo('USD'), null);
  assert.equal(currencyInfo('EGP').short, 'جنيه');
});

test('baseCurrency: settings.currency when valid, else EGP', () => {
  assert.equal(baseCurrency({ currency: 'SAR' }), 'SAR');
  assert.equal(baseCurrency({ currency: 'XYZ' }), 'EGP');
  assert.equal(baseCurrency(undefined), 'EGP');
});

test('normalizeRate: positive, 6 decimals, else null', () => {
  assert.equal(normalizeRate(14.33), 14.33);
  assert.equal(normalizeRate('14.33'), 14.33);
  assert.equal(normalizeRate(14.3333333), 14.333333);
  assert.equal(normalizeRate(0), null);
  assert.equal(normalizeRate(-1), null);
  assert.equal(normalizeRate(NaN), null);
  assert.equal(normalizeRate(Infinity), null);
  assert.equal(normalizeRate(''), null);
  assert.equal(normalizeRate('abc'), null);
  assert.equal(normalizeRate(1e-7), null);
});

test('rateFor: pivot, latest, before first, between, exact, after last', () => {
  assert.deepEqual(rateFor(settings(), 'EGP', '2026-12-09'), { rate: 1, date: null, estimated: false });
  assert.deepEqual(rateFor(settings(), 'SAR'), { rate: 14.33, date: '2026-12-07', estimated: false });
  assert.equal(rateFor(settings(), 'SAR', '2026-09-15').rate, 14.1); // every entry is after: the earliest one
  assert.equal(rateFor(settings(), 'SAR', '2026-10-31').rate, 14.1);
  assert.equal(rateFor(settings(), 'SAR', '2026-11-01').rate, 14.2);
  assert.equal(rateFor(settings(), 'SAR', '2026-12-06').rate, 14.2);
  assert.equal(rateFor(settings(), 'SAR', '2026-12-07').rate, 14.33);
  assert.equal(rateFor(settings(), 'SAR', '2027-03-01').rate, 14.33);
});

test('rateFor: no saved rate -> indicative placeholder marked estimated; unknown code -> 0', () => {
  assert.deepEqual(rateFor({ fxRates: [] }, 'SAR', '2026-12-09'), { rate: 14.33, date: '2026-12-07', estimated: true });
  assert.deepEqual(rateFor({}, 'SAR'), { rate: 14.33, date: '2026-12-07', estimated: true });
  assert.deepEqual(rateFor(settings(), 'USD', '2026-12-09'), { rate: 0, date: null, estimated: true });
});

test('rateFor: tolerates unsorted lists, malformed entries and duplicates (the later entry wins)', () => {
  const s = {
    fxRates: [
      { date: '2026-12-07', currency: 'SAR', rate: 14.33 },
      { date: 'bad', currency: 'SAR', rate: 99 },
      { date: '2026-11-01', currency: 'SAR', rate: -5 },
      { date: '2026-10-01', currency: 'EGP', rate: 3 },
      { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
      null,
      { date: '2026-12-07', currency: 'SAR', rate: 14.35 },
    ],
  };
  assert.equal(rateFor(s, 'SAR', '2026-11-15').rate, 14.1);
  assert.equal(rateFor(s, 'SAR', '2026-12-08').rate, 14.35);
});

test('rateFor: cached per array, but sees a replaced or grown array', () => {
  const s = { fxRates: [{ date: '2026-12-01', currency: 'SAR', rate: 14 }] };
  assert.equal(rateFor(s, 'SAR').rate, 14);
  s.fxRates = [...s.fxRates, { date: '2026-12-08', currency: 'SAR', rate: 14.5 }];
  assert.equal(rateFor(s, 'SAR').rate, 14.5);
  s.fxRates.push({ date: '2026-12-09', currency: 'SAR', rate: 14.6 });
  assert.equal(rateFor(s, 'SAR').rate, 14.6);
});

test('convert: same currency unchanged, SAR <-> EGP at the date rate, exact float handling', () => {
  assert.equal(convert(12345, 'EGP', 'EGP', settings(), '2026-12-09'), 12345);
  assert.equal(convert(12345, 'SAR', 'SAR', settings(), '2026-12-09'), 12345);
  assert.equal(convert(10000, 'SAR', 'EGP', settings(), '2026-12-09'), 143300); // 100 riyal = 1,433 pounds
  assert.equal(convert(143300, 'EGP', 'SAR', settings(), '2026-12-09'), 10000);
  assert.equal(convert(10000, 'SAR', 'EGP', settings(), '2026-11-10'), 142000); // the rate of that date
  assert.equal(convert(1000, 'EGP', 'SAR', settings(), '2026-12-09'), 70); // 10 pounds = 69.78 halala -> 70
  assert.equal(convert(1, 'SAR', 'EGP', settings(), '2026-12-09'), 14); // 1 halala = 14.33 piasters -> 14
});

test('convert: halves round away from zero, negatives mirror, zero never negative', () => {
  const s = { fxRates: [{ date: '2026-01-01', currency: 'SAR', rate: 14.5 }] };
  assert.equal(convert(1, 'SAR', 'EGP', s), 15);
  assert.equal(convert(-1, 'SAR', 'EGP', s), -15);
  assert.equal(convert(-10000, 'SAR', 'EGP', settings()), -143300);
  assert.ok(Object.is(convert(0, 'SAR', 'EGP', settings()), 0));
  assert.ok(Object.is(convert(-0, 'SAR', 'EGP', settings()), 0));
  assert.ok(Object.is(convert(-1, 'EGP', 'SAR', { fxRates: [{ date: '2026-01-01', currency: 'SAR', rate: 14 }] }), 0));
});

test('convert: unknown currency cannot convert (0, ok false); estimated flag passes through', () => {
  assert.deepEqual(convertInfo(10000, 'USD', 'EGP', settings()), { amount: 0, rate: 0, estimated: true, ok: false });
  const est = convertInfo(10000, 'SAR', 'EGP', { fxRates: [] }, '2026-12-09');
  assert.equal(est.amount, 143300);
  assert.equal(est.estimated, true);
  assert.equal(est.ok, true);
  assert.equal(convertInfo(10000, 'SAR', 'EGP', settings()).estimated, false);
});

test('toBase: base EGP or SAR; a missing currency means the base', () => {
  assert.equal(toBase(10000, 'SAR', settings(), '2026-12-09'), 143300);
  assert.equal(toBase(143300, 'EGP', settings({ currency: 'SAR' }), '2026-12-09'), 10000);
  assert.equal(toBase(500, undefined, settings({ currency: 'SAR' }), '2026-12-09'), 500);
  assert.equal(toBase(500, null, settings(), '2026-12-09'), 500);
});

test('sumInBase: each item at its own date, else the given date', () => {
  const items = [
    { amount: 10000, currency: 'SAR', date: '2026-10-15' }, // 14.1 -> 141000
    { amount: 10000, currency: 'SAR' }, // date 2026-12-09 -> 14.33 -> 143300
    { amount: 5000, currency: 'EGP', date: '2026-10-15' },
    { amount: 700 }, // base
    null,
  ];
  assert.equal(sumInBase(items, settings(), '2026-12-09'), 141000 + 143300 + 5000 + 700);
  assert.equal(sumInBase([], settings()), 0);
});

test('currenciesInUse: base first, then catalog order; archived, closed and missing ignored', () => {
  const state = {
    settings: { currency: 'EGP' },
    accounts: [{ currency: 'EGP' }, { currency: 'SAR', archived: true }],
    holdings: [],
    debts: [{ currency: 'SAR', closed: true }],
    goals: [{ currency: 'SAR', archived: true }],
  };
  assert.deepEqual(currenciesInUse(state), ['EGP']);
  state.holdings.push({ currency: 'SAR' });
  assert.deepEqual(currenciesInUse(state), ['EGP', 'SAR']);
  assert.deepEqual(currenciesInUse({ settings: { currency: 'SAR' }, accounts: [{ currency: 'EGP' }] }), ['SAR', 'EGP']);
  assert.deepEqual(currenciesInUse({ settings: { currency: 'SAR' }, accounts: [] }), ['SAR']);
  assert.deepEqual(currenciesInUse({}), ['EGP']);
});

test('fxStatus: missing, fresh, stale (older than 14 days) and unused', () => {
  const state = { settings: { currency: 'EGP', fxRates: [] }, accounts: [{ currency: 'SAR' }] };
  let st = fxStatus(state, '2026-12-09');
  assert.equal(st.base, 'EGP');
  assert.deepEqual(st.inUse, ['EGP', 'SAR']);
  assert.equal(st.rates.length, 1);
  assert.equal(st.rates[0].code, 'SAR');
  assert.equal(st.rates[0].missing, true);
  assert.equal(st.rates[0].stale, false);

  state.settings.fxRates = [{ date: '2026-11-25', currency: 'SAR', rate: 14.3 }];
  st = fxStatus(state, '2026-12-09');
  assert.equal(st.rates[0].ageDays, 14);
  assert.equal(st.rates[0].missing, false);
  assert.equal(st.rates[0].stale, false);
  st = fxStatus(state, '2026-12-10');
  assert.equal(st.rates[0].stale, true);

  st = fxStatus({ settings: { fxRates: [] }, accounts: [] }, '2026-12-09');
  assert.equal(st.rates[0].inUse, false);
  assert.equal(st.rates[0].missing, false);
  assert.equal(st.rates[0].stale, false);
});

test('impliedRate: EGP per riyal from either direction; null when it cannot say', () => {
  assert.equal(impliedRate(100000, 'SAR', 1425000, 'EGP'), 14.25); // 1,000 riyal -> 14,250 pounds
  assert.equal(impliedRate(1425000, 'EGP', 100000, 'SAR'), 14.25);
  assert.equal(impliedRate(300000, 'SAR', 4280000, 'EGP'), 14.266667);
  assert.equal(impliedRate(100, 'EGP', 100, 'EGP'), null);
  assert.equal(impliedRate(0, 'SAR', 100, 'EGP'), null);
  assert.equal(impliedRate(100, 'SAR', -5, 'EGP'), null);
  assert.equal(impliedRate(100, 'USD', 100, 'EGP'), null);
});

test('upsertRate: inserts sorted, replaces the same (currency, date), validates', () => {
  let list = upsertRate([], { date: '2026-12-07', currency: 'SAR', rate: 14.33 });
  list = upsertRate(list, { date: '2026-10-01', currency: 'SAR', rate: '14.1' });
  list = upsertRate(list, { date: '2026-12-07', currency: 'SAR', rate: 14.35 });
  assert.deepEqual(list, [
    { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
    { date: '2026-12-07', currency: 'SAR', rate: 14.35 },
  ]);
  const before = JSON.stringify(list);
  upsertRate(list, { date: '2026-12-08', currency: 'SAR', rate: 14.4 });
  assert.equal(JSON.stringify(list), before, 'input not mutated');
  assert.throws(() => upsertRate(list, { date: '2026-12-08', currency: 'EGP', rate: 1 }));
  assert.throws(() => upsertRate(list, { date: '2026-13-01', currency: 'SAR', rate: 14 }));
  assert.throws(() => upsertRate(list, { date: '2026-12-08', currency: 'SAR', rate: 0 }));
  assert.throws(() => upsertRate(list, { date: '2026-12-08', currency: 'USD', rate: 50 }));
});

test('upsertRate: caps the list, dropping the oldest and keeping the latest', () => {
  let list = [];
  let date = '2025-01-01';
  for (let i = 0; i < FX_MAX_ENTRIES; i++) {
    list.push({ date, currency: 'SAR', rate: 14 + i / 1000 });
    date = addDays(date, 1);
  }
  list = upsertRate(list, { date, currency: 'SAR', rate: 15 });
  assert.equal(list.length, FX_MAX_ENTRIES);
  assert.equal(list[0].date, '2025-01-02');
  assert.deepEqual(list[list.length - 1], { date, currency: 'SAR', rate: 15 });
});

test('removeRate: removes only that entry and keeps the input intact', () => {
  const out = removeRate(RATES, 'SAR', '2026-11-01');
  assert.deepEqual(out.map((e) => e.date), ['2026-10-01', '2026-12-07']);
  assert.equal(RATES.length, 3);
  assert.deepEqual(removeRate(RATES, 'SAR', '1999-01-01'), RATES);
  assert.deepEqual(removeRate(undefined, 'SAR', '2026-11-01'), []);
});
