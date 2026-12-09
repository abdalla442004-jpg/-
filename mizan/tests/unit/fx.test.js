import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  baseCurrency, normalizeRate, rateFor, convert, convertInfo, toBase, sumInBase, currenciesInUse, fxStatus,
  impliedRate, upsertRate, removeRate, itemCurrency, metalPricesCurrency, isValidRateEntry, convertPrice, cleanRates, crossRate,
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

test('itemCurrency: the item currency when valid, else the base; metalPricesCurrency defaults to EGP', () => {
  assert.equal(itemCurrency({ currency: 'SAR' }, settings()), 'SAR');
  assert.equal(itemCurrency({ currency: 'EGP' }, settings({ currency: 'SAR' })), 'EGP');
  assert.equal(itemCurrency({}, settings({ currency: 'SAR' })), 'SAR', 'old data without a currency is in the base');
  assert.equal(itemCurrency({ currency: 'USD' }, settings()), 'EGP');
  assert.equal(itemCurrency(null, settings({ currency: 'SAR' })), 'SAR');
  assert.equal(itemCurrency(undefined, undefined), 'EGP');
  assert.equal(metalPricesCurrency({}), 'EGP');
  assert.equal(metalPricesCurrency(undefined), 'EGP');
  assert.equal(metalPricesCurrency({ metalPricesCurrency: 'SAR' }), 'SAR');
  assert.equal(metalPricesCurrency({ metalPricesCurrency: 'XAU' }), 'EGP');
});

test('isValidRateEntry: a catalog currency other than EGP, an ISO date and a positive rate', () => {
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'SAR', rate: 14.33 }), true);
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'SAR', rate: '14.33' }), true);
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'EGP', rate: 1 }), false, 'EGP is the pivot');
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'USD', rate: 50 }), false);
  assert.equal(isValidRateEntry({ date: '2026-02-30', currency: 'SAR', rate: 14 }), false);
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'SAR', rate: 0 }), false);
  assert.equal(isValidRateEntry({ date: '2026-12-07', currency: 'SAR' }), false);
  assert.equal(isValidRateEntry(null), false);
  assert.equal(isValidRateEntry('SAR'), false);
});

test('rateFor: an empty or missing date means the latest entry', () => {
  assert.equal(rateFor(settings(), 'SAR', '').rate, 14.33);
  assert.equal(rateFor(settings(), 'SAR', null).rate, 14.33);
  assert.equal(rateFor(settings(), 'SAR', undefined).rate, 14.33);
});

test('convert: non-finite amounts never leak into a sum, whatever the currencies (regression)', () => {
  assert.ok(Object.is(convert(Infinity, 'EGP', 'EGP', settings()), 0));
  assert.ok(Object.is(convert(NaN, 'SAR', 'SAR', settings()), 0));
  assert.equal(convert(-Infinity, 'SAR', 'EGP', settings()), 0);
  assert.equal(convert('abc', 'EGP', 'EGP', settings()), 0);
  assert.equal(convert(undefined, 'EGP', 'EGP', settings()), 0);
  assert.equal(convert('1500', 'EGP', 'EGP', settings()), 1500);
  assert.equal(convert('10000', 'SAR', 'EGP', settings(), '2026-12-09'), 143300);
  assert.equal(sumInBase([{ amount: Infinity, currency: 'EGP' }, { amount: 100 }, { amount: NaN, currency: 'SAR' }], settings()), 100);
});

test('convertInfo: rate = units of `to` per unit of `from`', () => {
  assert.equal(convertInfo(10000, 'SAR', 'EGP', settings(), '2026-12-09').rate, 14.33);
  assert.equal(convertInfo(10000, 'SAR', 'EGP', settings(), '2026-11-10').rate, 14.2);
  assert.equal(convertInfo(143300, 'EGP', 'SAR', settings(), '2026-12-09').rate, 1 / 14.33);
  assert.deepEqual(convertInfo(500, 'SAR', 'SAR', settings()), { amount: 500, rate: 1, estimated: false, ok: true });
});

test('base SAR: pounds convert into riyals at each date', () => {
  const s = settings({ currency: 'SAR' });
  assert.equal(baseCurrency(s), 'SAR');
  assert.equal(toBase(142000, 'EGP', s, '2026-11-10'), 10000);
  assert.equal(sumInBase([{ amount: 143300, currency: 'EGP', date: '2026-12-09' }, { amount: 100, currency: 'SAR' }, { amount: 50 }], s), 10000 + 100 + 50);
  assert.deepEqual(currenciesInUse({ settings: s, accounts: [{ currency: 'EGP' }, { currency: 'SAR' }] }), ['SAR', 'EGP']);
});

test('convertPrice: keeps 6 decimals of a minor unit; same currency unchanged; null when it cannot convert', () => {
  assert.equal(convertPrice(400000, 'EGP', 'SAR', settings(), '2026-12-09'), 27913.468248); // 4,000 EGP a gram in halalas
  assert.equal(convertPrice(400000, 'EGP', 'SAR', settings(), '2026-11-10'), 28169.014085); // the rate of that date
  assert.equal(convertPrice(30000, 'SAR', 'EGP', settings(), '2026-12-09'), 429900);
  assert.equal(convertPrice('1000', 'SAR', 'EGP', settings(), '2026-12-09'), 14330);
  assert.equal(convertPrice(12.5, 'EGP', 'EGP', settings()), 12.5, 'a fractional price stays as it is');
  assert.equal(convertPrice(0, 'SAR', 'EGP', settings()), 0);
  assert.equal(convertPrice(-1, 'SAR', 'EGP', settings()), null);
  assert.equal(convertPrice(NaN, 'EGP', 'EGP', settings()), null);
  assert.equal(convertPrice(Infinity, 'SAR', 'EGP', settings()), null);
  assert.equal(convertPrice(100, 'USD', 'EGP', settings()), null);
  // a converted price times a quantity, rounded once, matches converting the value itself
  const grams = 10;
  assert.equal(roundHalfAway(grams * convertPrice(400000, 'EGP', 'SAR', settings(), '2026-12-09')), convert(grams * 400000, 'EGP', 'SAR', settings(), '2026-12-09'));
});

const roundHalfAway = (x) => Math.sign(x) * Math.round(Math.abs(x));

test('cleanRates: valid entries only, one per (currency, date) with the later winning, sorted, capped', () => {
  const input = [
    { date: '2026-12-07', currency: 'SAR', rate: 14.33 },
    { date: 'bad', currency: 'SAR', rate: 99 },
    { date: '2026-11-01', currency: 'SAR', rate: -5 },
    { date: '2026-10-01', currency: 'EGP', rate: 3 },
    { date: '2026-10-01', currency: 'SAR', rate: '14.1' },
    null,
    { date: '2026-12-07', currency: 'SAR', rate: 14.3512345 },
  ];
  const before = JSON.stringify(input);
  assert.deepEqual(cleanRates(input), [
    { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
    { date: '2026-12-07', currency: 'SAR', rate: 14.351235 },
  ]);
  assert.equal(JSON.stringify(input), before, 'input not mutated');
  assert.deepEqual(cleanRates(undefined), []);
  assert.deepEqual(cleanRates('x'), []);
  const many = [];
  let date = '2025-01-01';
  for (let i = 0; i <= FX_MAX_ENTRIES; i++) { many.push({ date, currency: 'SAR', rate: 14 }); date = addDays(date, 1); }
  const capped = cleanRates(many);
  assert.equal(capped.length, FX_MAX_ENTRIES);
  assert.equal(capped[0].date, '2025-01-02');
  assert.equal(capped[capped.length - 1].date, many[many.length - 1].date, 'the latest entry is kept');
});

test('upsertRate: duplicates already in the list collapse to one entry (regression)', () => {
  const dup = [
    { date: '2026-12-07', currency: 'SAR', rate: 14.33 },
    { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
    { date: '2026-12-07', currency: 'SAR', rate: 14.35 },
  ];
  assert.equal(rateFor({ fxRates: dup }, 'SAR').rate, 14.35, 'rateFor: the later duplicate wins');
  const out = upsertRate(dup, { date: '2026-11-01', currency: 'SAR', rate: 14.2 });
  assert.deepEqual(out, [
    { date: '2026-10-01', currency: 'SAR', rate: 14.1 },
    { date: '2026-11-01', currency: 'SAR', rate: 14.2 },
    { date: '2026-12-07', currency: 'SAR', rate: 14.35 },
  ], 'upsertRate keeps the same winner as rateFor');
  assert.equal(dup.length, 3, 'input not mutated');
});


test('crossRate: units of `to` per unit of `from`, for rate labels in either base (regression: SAR base showed 14.33)', () => {
  // base EGP: 1 riyal = 14.33 pounds, the saved rate of 2026-12-07
  assert.deepEqual(crossRate(settings(), 'SAR', 'EGP', '2026-12-09'), { rate: 14.33, date: '2026-12-07', estimated: false, ok: true });
  // base SAR: 1 pound = 1 / 14.33 riyals (about 0.0698), never the stored 14.33 read as riyals per pound
  const sar = crossRate(settings({ currency: 'SAR' }), 'EGP', 'SAR', '2026-12-09');
  assert.equal(sar.rate, 1 / 14.33);
  assert.equal(sar.rate.toFixed(4), '0.0698');
  assert.equal(sar.date, '2026-12-07');
  assert.equal(sar.ok, true);
  // the rate of the date asked for
  assert.equal(crossRate(settings(), 'SAR', 'EGP', '2026-11-15').rate, 14.2);
  assert.equal(crossRate(settings(), 'SAR', 'EGP', '2026-11-15').date, '2026-11-01');
  // same currency: 1, no date; the placeholder rate is marked estimated; an unknown code cannot convert
  assert.deepEqual(crossRate(settings(), 'SAR', 'SAR', '2026-12-09'), { rate: 1, date: null, estimated: false, ok: true });
  assert.deepEqual(crossRate(settings({ fxRates: [] }), 'SAR', 'EGP', '2026-12-09'), { rate: INDICATIVE_FX.SAR, date: INDICATIVE_FX.asOf, estimated: true, ok: true });
  assert.deepEqual(crossRate(settings(), 'USD', 'EGP', '2026-12-09'), { rate: 0, date: null, estimated: true, ok: false });
  // agrees with convertInfo
  assert.equal(crossRate(settings(), 'EGP', 'SAR', '2026-12-09').rate, convertInfo(100, 'EGP', 'SAR', settings(), '2026-12-09').rate);
});
