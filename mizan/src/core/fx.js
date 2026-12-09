// Exchange-rate math (SPEC §13.1). Pure functions: no Date, no I/O.
//
// Rates are "EGP per 1 unit of the currency" (EGP is the pivot), saved by the user in settings.fxRates as
// { date, currency, rate }. Which date converts what:
//   - stocks (balances, holding values, debts outstanding, net worth, liquidity, goals, zakat, portfolio,
//     allocation, snapshots) convert at the rate of `asOf`;
//   - flows (income, expenses, giving, profit, budgets, averages, reports) convert each transaction at the
//     rate of its own date.
// Treat settings.fxRates as immutable (the reducer replaces the array on every change): lookups are cached
// per array.

import { CURRENCIES, CURRENCY_CODES, FX_PIVOT, INDICATIVE_FX, FX_STALE_DAYS, FX_MAX_ENTRIES, isCurrencyCode } from './currencies.js';
import { roundMinor } from './money.js';
import { diffDays, isValidISO } from './dates.js';

const RATE_DECIMALS = 6;
const RATE_FACTOR = 10 ** RATE_DECIMALS;
/** Converted per-unit prices keep this many decimals of a minor unit (they are multiplied by a quantity before rounding). */
const PRICE_FACTOR = 10 ** 6;

/** The base (reporting) currency of the settings: settings.currency when valid, else EGP. */
export function baseCurrency(settings) {
  const code = settings && settings.currency;
  return isCurrencyCode(code) ? code : FX_PIVOT;
}

/**
 * The currency of an account, holding, debt, goal, zakat record or snapshot: item.currency when valid, else the
 * base currency (data saved before currencies existed is in the base currency).
 */
export function itemCurrency(item, settings) {
  const code = item && item.currency;
  return isCurrencyCode(code) ? code : baseCurrency(settings);
}

/** The currency settings.metalPrices are quoted in: settings.metalPricesCurrency when valid, else EGP. */
export function metalPricesCurrency(settings) {
  const code = settings && settings.metalPricesCurrency;
  return isCurrencyCode(code) ? code : FX_PIVOT;
}

/** A positive finite rate rounded to 6 decimals, or null when the input is not a usable rate. */
export function normalizeRate(rate) {
  const n = typeof rate === 'string' && rate.trim() !== '' ? Number(rate) : rate;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  const r = Math.round(n * RATE_FACTOR) / RATE_FACTOR;
  return r > 0 ? r : null;
}

/** True for a usable saved rate: { date (ISO), currency (a catalog code other than EGP), rate (> 0) }. */
export function isValidRateEntry(e) {
  return !!e && typeof e === 'object' && isCurrencyCode(e.currency) && e.currency !== FX_PIVOT
    && isValidISO(e.date) && normalizeRate(e.rate) !== null;
}

function compareEntries(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.currency !== b.currency) return a.currency < b.currency ? -1 : 1;
  return 0;
}

const entryCache = new WeakMap(); // fxRates array -> { length, byCode: Map(code -> entries oldest first) }

/** Valid saved entries of one currency, oldest first (malformed entries ignored, unsorted input tolerated). */
function entriesOf(settings, code) {
  const list = settings && Array.isArray(settings.fxRates) ? settings.fxRates : null;
  if (!list || list.length === 0) return [];
  let cached = entryCache.get(list);
  if (!cached || cached.length !== list.length) {
    const byCode = new Map();
    for (const e of list) {
      if (!isValidRateEntry(e)) continue;
      if (!byCode.has(e.currency)) byCode.set(e.currency, []);
      byCode.get(e.currency).push({ date: e.date, currency: e.currency, rate: normalizeRate(e.rate) });
    }
    // Stable sort: two entries with the same date keep their list order, so the later one wins a lookup.
    for (const entries of byCode.values()) entries.sort(compareEntries);
    cached = { length: list.length, byCode };
    entryCache.set(list, cached);
  }
  return cached.byCode.get(code) || [];
}

/**
 * The rate to use for `code` on `date`: { rate, date, estimated }.
 * - EGP: { rate: 1, date: null, estimated: false }.
 * - The latest saved entry with entry.date <= date (no date: the latest entry); if every entry is after `date`,
 *   the earliest one.
 * - No saved entry: the indicative placeholder, estimated: true.
 * - Unknown code: { rate: 0, date: null, estimated: true } (callers treat 0 as "cannot convert").
 */
export function rateFor(settings, code, date) {
  if (code === FX_PIVOT) return { rate: 1, date: null, estimated: false };
  const entries = entriesOf(settings, code);
  if (entries.length > 0) {
    let pick = entries[entries.length - 1];
    if (date != null && date !== '') {
      let lo = 0;
      let hi = entries.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (entries[mid].date <= date) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      pick = found >= 0 ? entries[found] : entries[0];
    }
    return { rate: pick.rate, date: pick.date, estimated: false };
  }
  const indicative = isCurrencyCode(code) ? INDICATIVE_FX[code] : undefined;
  if (typeof indicative === 'number' && indicative > 0) {
    return { rate: indicative, date: INDICATIVE_FX.asOf, estimated: true };
  }
  return { rate: 0, date: null, estimated: true };
}

/**
 * The exchange rate between two currencies on `date`, for labels ("1 ر.س = 14.33 ج.م", "1 ج.م = 0.0698 ر.س"):
 * { rate (units of `to` per 1 unit of `from`), date (the saved rate's date, null between the same currency or
 * EGP and EGP), estimated, ok }. Saved rates are EGP per unit, so a label in another base currency needs this cross
 * rate, never rateFor(code).rate alone. ok: false (rate 0) when a currency has no usable rate.
 */
export function crossRate(settings, from, to, date) {
  if (from === to) return { rate: 1, date: null, estimated: false, ok: true };
  const rf = rateFor(settings, from, date);
  const rt = rateFor(settings, to, date);
  if (!(rf.rate > 0) || !(rt.rate > 0)) return { rate: 0, date: null, estimated: true, ok: false };
  const when = rf.date && rt.date ? (rf.date < rt.date ? rf.date : rt.date) : rf.date || rt.date || null;
  return { rate: rf.rate / rt.rate, date: when, estimated: rf.estimated || rt.estimated, ok: true };
}

/**
 * Convert with details: { amount (integer minor of `to`), rate (units of `to` per unit of `from`), estimated, ok }.
 * ok: false (amount 0) when a currency has no usable rate.
 */
export function convertInfo(minor, from, to, settings, date) {
  const n = typeof minor === 'number' ? minor : Number(minor);
  const amount = Number.isFinite(n) ? n : 0; // never let NaN/Infinity into a sum, whatever the currencies
  if (from === to) return { amount, rate: 1, estimated: false, ok: true };
  const rf = rateFor(settings, from, date);
  const rt = rateFor(settings, to, date);
  if (!(rf.rate > 0) || !(rt.rate > 0)) return { amount: 0, rate: 0, estimated: true, ok: false };
  const scale = 10 ** ((CURRENCIES[to]?.decimals ?? 2) - (CURRENCIES[from]?.decimals ?? 2));
  const value = roundMinor(amount * rf.rate / rt.rate * scale);
  return { amount: value === 0 ? 0 : value, rate: rf.rate / rt.rate, estimated: rf.estimated || rt.estimated, ok: true };
}

/** Integer minor units of `to` for `minor` units of `from` at the rate of `date` (same currency: unchanged). */
export function convert(minor, from, to, settings, date) {
  return convertInfo(minor, from, to, settings, date).amount;
}

/**
 * A per-unit price (minor units of `from` per unit, may be fractional: a fund NAV, a gram of gold) in minor units
 * of `to` at the rate of `date`, kept to 6 decimals: a price is multiplied by a quantity before the value is
 * rounded, so rounding it to whole minor units first would lose up to half a minor unit per unit held.
 * Same currency: unchanged. null when the price is not a finite number >= 0 or a currency has no usable rate.
 */
export function convertPrice(price, from, to, settings, date) {
  const p = typeof price === 'number' ? price : Number(price);
  if (!Number.isFinite(p) || p < 0) return null;
  if (from === to) return p;
  const rf = rateFor(settings, from, date);
  const rt = rateFor(settings, to, date);
  if (!(rf.rate > 0) || !(rt.rate > 0)) return null;
  const scale = 10 ** ((CURRENCIES[to]?.decimals ?? 2) - (CURRENCIES[from]?.decimals ?? 2));
  return Math.round(p * rf.rate / rt.rate * scale * PRICE_FACTOR) / PRICE_FACTOR;
}

/** convert() into the base currency. A missing `from` (old data) means the base currency. */
export function toBase(minor, from, settings, date) {
  const base = baseCurrency(settings);
  return convert(minor, from || base, base, settings, date);
}

/** Sum of [{ amount, currency, date? }] in the base currency; an item's own date wins over `date`. */
export function sumInBase(items, settings, date) {
  const base = baseCurrency(settings);
  let total = 0;
  for (const item of items || []) {
    if (!item) continue;
    total += convert(Number(item.amount) || 0, item.currency || base, base, settings, item.date || date);
  }
  return total === 0 ? 0 : total;
}

/** Base first, then (catalog order) every currency of non-archived accounts, holdings and goals and open debts. */
export function currenciesInUse(state) {
  const base = baseCurrency(state && state.settings);
  const used = new Set();
  const add = (item) => { if (item && isCurrencyCode(item.currency)) used.add(item.currency); };
  for (const a of (state && state.accounts) || []) if (!a.archived) add(a);
  for (const h of (state && state.holdings) || []) if (!h.archived) add(h);
  for (const d of (state && state.debts) || []) if (!d.closed) add(d);
  for (const g of (state && state.goals) || []) if (!g.archived) add(g);
  return [base, ...CURRENCY_CODES.filter((c) => c !== base && used.has(c))];
}

/**
 * Rate status for the UI and insights:
 * { base, inUse, rates: [{ code, rate, date, estimated, ageDays, inUse, missing, stale }] } for every non-EGP currency.
 * missing: in use with no saved rate (the placeholder is used). stale: in use, saved rate older than FX_STALE_DAYS.
 */
export function fxStatus(state, today) {
  const settings = (state && state.settings) || {};
  const inUse = currenciesInUse(state);
  const rates = CURRENCY_CODES.filter((code) => code !== FX_PIVOT).map((code) => {
    const r = rateFor(settings, code, today);
    const used = inUse.includes(code);
    const ageDays = r.date && isValidISO(r.date) && isValidISO(today) ? Math.max(0, diffDays(r.date, today)) : null;
    return {
      code,
      rate: r.rate,
      date: r.date,
      estimated: r.estimated,
      ageDays,
      inUse: used,
      missing: used && r.estimated,
      stale: used && !r.estimated && ageDays != null && ageDays > FX_STALE_DAYS,
    };
  });
  return { base: baseCurrency(settings), inUse, rates };
}

/**
 * The EGP-per-unit rate implied by a cross-currency transfer (amount in fromCode -> toAmount in toCode), for the
 * non-EGP side; null when the inputs cannot give one (same currency, no EGP side, non-positive amounts).
 */
export function impliedRate(amount, fromCode, toAmount, toCode) {
  if (fromCode === toCode || !isCurrencyCode(fromCode) || !isCurrencyCode(toCode)) return null;
  if (!(Number(amount) > 0) || !(Number(toAmount) > 0)) return null;
  const df = CURRENCIES[fromCode].decimals;
  const dt = CURRENCIES[toCode].decimals;
  const majorFrom = Number(amount) / 10 ** df;
  const majorTo = Number(toAmount) / 10 ** dt;
  if (toCode === FX_PIVOT) return normalizeRate(majorTo / majorFrom);
  if (fromCode === FX_PIVOT) return normalizeRate(majorFrom / majorTo);
  return null;
}

/**
 * A clean fxRates list: valid entries only (rates normalized to 6 decimals), one entry per (currency, date) (the
 * later one in the list wins, as in rateFor), sorted by date then currency, and at most FX_MAX_ENTRIES entries
 * (the oldest pruned, never the latest entry of a currency). Pure: returns a new array.
 */
export function cleanRates(list) {
  const byKey = new Map(); // `${currency}|${date}` -> entry; a later duplicate replaces an earlier one
  for (const e of Array.isArray(list) ? list : []) {
    if (!isValidRateEntry(e)) continue;
    byKey.set(`${e.currency}|${e.date}`, { date: e.date, currency: e.currency, rate: normalizeRate(e.rate) });
  }
  return pruneRates([...byKey.values()].sort(compareEntries));
}

/**
 * New fxRates list with `entry` ({ date, currency, rate }) inserted or replacing the entry of the same
 * (currency, date); cleaned like cleanRates (sorted, one entry per (currency, date), capped at FX_MAX_ENTRIES).
 * Throws on an invalid entry (the reducer validates first).
 */
export function upsertRate(list, entry) {
  const rate = normalizeRate(entry && entry.rate);
  const clean = { date: entry && entry.date, currency: entry && entry.currency, rate };
  if (!isValidRateEntry(clean)) throw new Error('invalid fx rate entry');
  return cleanRates([...(Array.isArray(list) ? list : []), clean]); // last in the list: it wins its (currency, date)
}

/** New fxRates list without the entry of (currency, date). */
export function removeRate(list, currency, date) {
  return (Array.isArray(list) ? list : []).filter((e) => !(e && e.currency === currency && e.date === date));
}

function pruneRates(sorted) {
  if (sorted.length <= FX_MAX_ENTRIES) return sorted;
  const latest = new Map(); // currency -> index of its latest entry
  sorted.forEach((e, i) => latest.set(e.currency, i));
  const keep = new Set(latest.values());
  let excess = sorted.length - FX_MAX_ENTRIES;
  const drop = new Set();
  for (let i = 0; i < sorted.length && excess > 0; i++) {
    if (keep.has(i)) continue;
    drop.add(i);
    excess -= 1;
  }
  return sorted.filter((_, i) => !drop.has(i));
}
