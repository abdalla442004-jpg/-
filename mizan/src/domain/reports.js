// Reports (SPEC §6.11): monthly cash-flow series, category breakdowns, net-worth history and
// giving totals. Pure functions over the state; amounts in minor units, percentages as numbers.
// Everything is in the base currency (rows and results carry `currency`): flows convert each transaction at the
// rate of its own date, net-worth snapshots at the snapshot date.
import { addMonthKey, formatMonthKey, monthEnd, monthKeysBetween, monthKey, monthStart, minISO } from '../core/dates.js';
import { makeSnapshot } from '../core/schema.js';
import { baseCurrency, convert, itemCurrency } from '../core/fx.js';
import {
  accountCurrencies, firstRecordedDate, indexById, netWorth, summarizeRange, txAmountBase, txCurrency,
} from './ledger.js';

const digitsOf = (state) => (state?.settings?.digits === 'arab' ? 'arab' : 'latn');

/** Month keys, oldest first, ending with asOf's month. */
function lastMonthKeys(asOf, months) {
  const n = Math.max(1, Math.floor(months) || 1);
  const cur = monthKey(asOf);
  return monthKeysBetween(addMonthKey(cur, -(n - 1)), cur);
}

/**
 * Month-by-month cash flow, oldest first. The current month is partial: it only counts activity
 * up to asOf. giving = zakat + regular charity (purification is disposal, not giving).
 */
export function cashflowSeries(state, asOf, months = 12) {
  const digits = digitsOf(state);
  return lastMonthKeys(asOf, months).map((key) => {
    const s = summarizeRange(state, monthStart(key), minISO(monthEnd(key), asOf));
    return {
      month: key,
      currency: s.currency,
      label: formatMonthKey(key, { digits }),
      income: s.income,
      investIncome: s.investIncome,
      expenses: s.expenses,
      giving: s.giving,
      net: s.net,
      savingsRate: s.savingsRate,
    };
  });
}

/**
 * Spending (or income) per category in a date range, largest first.
 * Income from `dispose` (riba interest) categories is excluded: it is not income.
 * Amounts are in the base currency, each transaction converted at the rate of its own date (flow rule).
 */
export function categoryBreakdown(state, from, to, kind = 'expense') {
  const type = kind === 'income' ? 'income' : 'expense';
  const cats = indexById(state.categories);
  const fallbackId = type === 'income' ? 'inc_other' : 'exp_other';
  const groups = new Map();
  const currencies = accountCurrencies(state);
  const currency = baseCurrency(state.settings);
  let total = 0;
  for (const tx of state.transactions || []) {
    if (tx.type !== type || tx.date < from || tx.date > to) continue;
    const id = tx.categoryId || fallbackId;
    if (type === 'income' && cats.get(id)?.dispose) continue;
    const g = groups.get(id) || { amount: 0, count: 0 };
    const amount = txAmountBase(state, tx, currencies);
    g.amount += amount;
    g.count += 1;
    groups.set(id, g);
    total += amount;
  }
  const rows = [...groups.entries()].map(([id, g]) => ({
    category: cats.get(id) || { id, name: 'غير مصنّف', kind: type, icon: '📦', color: '#6b7280' },
    amount: g.amount,
    currency,
    pct: total > 0 ? (g.amount / total) * 100 : 0,
    count: g.count,
  }));
  rows.sort((a, b) => b.amount - a.amount || String(a.category.id).localeCompare(String(b.category.id)));
  return rows;
}

/**
 * Net worth per month, oldest first. Past months use the stored snapshot when there is one,
 * otherwise the ledger value at the month end; the current month is computed live at asOf. Values are in the base
 * currency (`currency` on each row); a snapshot made in another currency converts at the snapshot's own date.
 * `hasData` is false for a month that ended before anything was recorded (its 0 is "not tracked yet", not a
 * net worth of 0: a change against it, e.g. right after onboarding, is no change at all).
 */
export function netWorthSeries(state, asOf, months = 12) {
  const digits = digitsOf(state);
  const curKey = monthKey(asOf);
  const settings = state.settings;
  const base = baseCurrency(settings);
  const snaps = new Map((state.snapshots || []).map((s) => [s.month, s]));
  const first = firstRecordedDate(state);
  return lastMonthKeys(asOf, months).map((key) => {
    const label = formatMonthKey(key, { digits });
    const snap = key === curKey ? null : snaps.get(key);
    if (snap) {
      const from = itemCurrency(snap, settings);
      const at = snap.date || monthEnd(key);
      const inBase = (minor) => (from === base ? minor : convert(minor, from, base, settings, at));
      return {
        month: key, currency: base, label, netWorth: inBase(snap.netWorth), cash: inBase(snap.cash), investments: inBase(snap.investments),
        hasData: true,
      };
    }
    const at = key === curKey ? asOf : monthEnd(key);
    const nw = netWorth(state, at);
    return {
      month: key, currency: base, label, netWorth: nw.total, cash: nw.cash, investments: nw.investments,
      hasData: first !== null && first <= at,
    };
  });
}

/**
 * Biggest expense transactions in a range (base value desc, then newest first). Rows are the transactions with
 * `amount` kept native and `currency` + `amountBase` added (flow rule: at the rate of the transaction's date).
 */
export function topExpenses(state, from, to, n = 5) {
  const currencies = accountCurrencies(state);
  return (state.transactions || [])
    .filter((tx) => tx.type === 'expense' && tx.date >= from && tx.date <= to)
    .map((tx) => ({ ...tx, currency: txCurrency(state, tx, currencies), amountBase: txAmountBase(state, tx, currencies) }))
    .sort((a, b) => b.amountBase - a.amountBase || b.date.localeCompare(a.date) || String(a.id).localeCompare(String(b.id)))
    .slice(0, Math.max(0, n));
}

export function periodTotals(state, from, to) {
  return summarizeRange(state, from, to);
}

/** Snapshot for the month of asOf (values at asOf). */
export function makeMonthSnapshot(state, asOf) {
  const nw = netWorth(state, asOf);
  return makeSnapshot({
    month: monthKey(asOf),
    date: asOf,
    currency: nw.currency,
    netWorth: nw.total,
    cash: nw.cash,
    investments: nw.investments,
    receivables: nw.receivables,
    liabilities: nw.liabilities,
  });
}

/** Zakat, regular charity and purification (disposal) paid in a range. */
export function givingSummary(state, from, to) {
  const s = summarizeRange(state, from, to);
  return { currency: s.currency, zakat: s.zakat, charity: s.charity, purification: s.purification, total: s.zakat + s.charity + s.purification };
}
