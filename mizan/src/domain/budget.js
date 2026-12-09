// Monthly budget: limits vs spending, daily allowance, suggestions, 50/30/20 split. Pure functions.
import { addMonthKey, daysInMonth, monthEnd, monthKey, monthStart } from '../core/dates.js';
import { allocateProportional, roundMinor } from '../core/money.js';
import { baseCurrency } from '../core/fx.js';
import { firstActivityDate, monthlySummary, summarizeRange } from './ledger.js';

const SUGGEST_STEP = 5000; // 50 EGP
const WARNING_PCT = 80;

/** Month override ?? default ?? null. */
export function getBudgetAmount(state, month, categoryId) {
  const b = state.budgets || {};
  return b[month]?.[categoryId] ?? b.default?.[categoryId] ?? null;
}

function daysLeftIn(month, asOf) {
  const cur = monthKey(asOf);
  if (month < cur) return 0;
  const [y, m] = month.split('-').map(Number);
  const total = daysInMonth(y, m);
  if (month > cur) return total;
  return total - Number(asOf.slice(8, 10)) + 1;
}

/**
 * Budgets are limits in the base currency; spending comes from monthlySummary, which converts each expense at the
 * rate of its own date (flow rule). The result carries `currency` (the base currency).
 */
export function computeBudget(state, month, asOf) {
  const summary = monthlySummary(state, month);
  const spentBy = summary.byCategory;
  const items = [];
  const budgeted = new Set();
  for (const category of state.categories || []) {
    const budget = getBudgetAmount(state, month, category.id);
    if (!(budget > 0)) continue;
    budgeted.add(category.id);
    const spent = spentBy[category.id] || 0;
    const pct = (spent / budget) * 100;
    items.push({
      category,
      budget,
      spent,
      remaining: budget - spent,
      pct,
      status: spent > budget ? 'over' : pct >= WARNING_PCT ? 'warning' : 'ok',
    });
  }
  const tBudget = items.reduce((s, i) => s + i.budget, 0);
  const tSpent = items.reduce((s, i) => s + i.spent, 0);
  const remaining = tBudget - tSpent;
  let unbudgetedSpent = 0;
  for (const [id, amount] of Object.entries(spentBy)) if (!budgeted.has(id)) unbudgetedSpent += amount;
  const daysLeft = daysLeftIn(month, asOf);
  return {
    month,
    currency: baseCurrency(state.settings),
    items,
    totals: { budget: tBudget, spent: tSpent, remaining, pct: tBudget > 0 ? (tSpent / tBudget) * 100 : 0 },
    unbudgetedSpent,
    daysLeft,
    dailyAllowance: roundMinor(Math.max(0, remaining) / Math.max(1, daysLeft)),
  };
}

/**
 * Average of the last 3 complete months per expense category (base currency, flows at their own dates), rounded
 * up to 50 units of it; zeros omitted.
 * Months before tracking are left out, and so is the first tracked month when tracking started
 * after its 5th day (a partial month), like averageMonthlyExpenses. {} until a full month exists.
 */
export function suggestBudget(state, asOf) {
  const first = firstActivityDate(state);
  if (!first) return {};
  const cur = monthKey(asOf);
  const firstKey = monthKey(first);
  const skipFirst = Number(first.slice(8, 10)) > 5;
  const keys = [1, 2, 3].map((i) => addMonthKey(cur, -i))
    .filter((k) => k > firstKey || (k === firstKey && !skipFirst));
  if (!keys.length) return {};
  const totals = {};
  for (const k of keys) {
    const s = summarizeRange(state, monthStart(k), monthEnd(k));
    for (const [id, amount] of Object.entries(s.byCategory)) totals[id] = (totals[id] || 0) + amount;
  }
  const out = {};
  for (const [id, total] of Object.entries(totals)) {
    const avg = total / keys.length;
    if (avg <= 0) continue;
    out[id] = Math.ceil(Math.round(avg) / SUGGEST_STEP) * SUGGEST_STEP;
  }
  return out;
}

/** Needs 50% / wants 30% / savings 20%; parts sum exactly to the income. */
export function rule503020(incomeMinor) {
  const income = Math.max(0, Math.round(Number(incomeMinor) || 0));
  const [needs, wants, savings] = allocateProportional(income, [50, 30, 20]);
  return { needs, wants, savings };
}
