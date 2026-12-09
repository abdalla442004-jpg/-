// Reports (SPEC §6.11): monthly cash-flow series, category breakdowns, net-worth history and
// giving totals. Pure functions over the state; amounts in minor units, percentages as numbers.
import { addMonthKey, formatMonthKey, monthEnd, monthKeysBetween, monthKey, monthStart, minISO } from '../core/dates.js';
import { makeSnapshot } from '../core/schema.js';
import { indexById, netWorth, summarizeRange } from './ledger.js';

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
 */
export function categoryBreakdown(state, from, to, kind = 'expense') {
  const type = kind === 'income' ? 'income' : 'expense';
  const cats = indexById(state.categories);
  const fallbackId = type === 'income' ? 'inc_other' : 'exp_other';
  const groups = new Map();
  let total = 0;
  for (const tx of state.transactions || []) {
    if (tx.type !== type || tx.date < from || tx.date > to) continue;
    const id = tx.categoryId || fallbackId;
    if (type === 'income' && cats.get(id)?.dispose) continue;
    const g = groups.get(id) || { amount: 0, count: 0 };
    g.amount += tx.amount;
    g.count += 1;
    groups.set(id, g);
    total += tx.amount;
  }
  const rows = [...groups.entries()].map(([id, g]) => ({
    category: cats.get(id) || { id, name: 'غير مصنّف', kind: type, icon: '📦', color: '#6b7280' },
    amount: g.amount,
    pct: total > 0 ? (g.amount / total) * 100 : 0,
    count: g.count,
  }));
  rows.sort((a, b) => b.amount - a.amount || String(a.category.id).localeCompare(String(b.category.id)));
  return rows;
}

/**
 * Net worth per month, oldest first. Past months use the stored snapshot when there is one,
 * otherwise the ledger value at the month end; the current month is computed live at asOf.
 */
export function netWorthSeries(state, asOf, months = 12) {
  const digits = digitsOf(state);
  const curKey = monthKey(asOf);
  const snaps = new Map((state.snapshots || []).map((s) => [s.month, s]));
  return lastMonthKeys(asOf, months).map((key) => {
    const label = formatMonthKey(key, { digits });
    const snap = key === curKey ? null : snaps.get(key);
    if (snap) return { month: key, label, netWorth: snap.netWorth, cash: snap.cash, investments: snap.investments };
    const nw = netWorth(state, key === curKey ? asOf : monthEnd(key));
    return { month: key, label, netWorth: nw.total, cash: nw.cash, investments: nw.investments };
  });
}

/** Biggest expense transactions in a range (amount desc, then newest first). */
export function topExpenses(state, from, to, n = 5) {
  return (state.transactions || [])
    .filter((tx) => tx.type === 'expense' && tx.date >= from && tx.date <= to)
    .sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date) || String(a.id).localeCompare(String(b.id)))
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
  return { zakat: s.zakat, charity: s.charity, purification: s.purification, total: s.zakat + s.charity + s.purification };
}
