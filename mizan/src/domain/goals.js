// Savings goals: progress, required monthly saving, horizon and pacing status. Pure functions.
import { diffDays, diffMonths } from '../core/dates.js';
import { roundMinor } from '../core/money.js';
import { baseCurrency, convert, itemCurrency, toBase } from '../core/fx.js';
import { accountBalances, holdingPositions } from './ledger.js';
import { memoized } from './memo.js';

export function horizonFor(monthsLeft) {
  if (monthsLeft <= 12) return 'short';
  if (monthsLeft <= 36) return 'medium';
  return 'long';
}

function statusFor(goal, current, remaining, asOf) {
  if (remaining <= 0) return 'done';
  if (!goal.targetDate) return 'no_date';
  if (asOf > goal.targetDate) return 'overdue';
  const start = String(goal.createdAt || '').slice(0, 10) || asOf;
  const total = diffDays(start, goal.targetDate);
  // createdAt is a UTC timestamp and asOf a local date, so a goal made today can start "yesterday" (00:00-02:00 in
  // Cairo): the first day never counts as time elapsed.
  const sinceStart = diffDays(start, asOf);
  const elapsed = total > 0 ? Math.min(total, sinceStart <= 1 ? 0 : sinceStart) : 0;
  const fraction = total > 0 ? elapsed / total : 1;
  return current >= goal.targetAmount * fraction * 0.9 ? 'on_track' : 'behind';
}

function cmpGoals(a, b) {
  const pa = a.goal.priority;
  const pb = b.goal.priority;
  if (pa !== pb) return pa - pb;
  const da = a.goal.targetDate;
  const db = b.goal.targetDate;
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  return String(a.goal.createdAt).localeCompare(String(b.goal.createdAt));
}

/**
 * Progress is in the goal's own currency (`currency`): linked accounts and holdings convert into it at the rate of
 * asOf (stock rule). Linked rows keep their native `balance` / `value` and add `currency` and `balanceInGoal` /
 * `valueInGoal`. currentBase / remainingBase / targetBase are the same figures in the base currency.
 */
export function computeGoals(state, asOf) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computeGoals|${asOf}`, () => goalsAt(state, asOf));
}

function goalsAt(state, asOf) {
  const settings = state.settings;
  const balances = accountBalances(state, asOf);
  const positions = holdingPositions(state, asOf);
  const out = [];
  for (const goal of state.goals || []) {
    if (goal.archived) continue;
    const currency = itemCurrency(goal, settings);
    const inGoal = (minor, from) => convert(minor, from, currency, settings, asOf);
    const linkedAccounts = (state.accounts || [])
      .filter((a) => a.goalId === goal.id)
      .map((account) => {
        const balance = balances[account.id] || 0;
        const accCurrency = itemCurrency(account, settings);
        return { account, balance, currency: accCurrency, balanceInGoal: inGoal(balance, accCurrency) };
      });
    const linkedHoldings = (state.holdings || [])
      .filter((h) => h.goalId === goal.id)
      .map((holding) => {
        const value = positions[holding.id]?.value || 0;
        const holdCurrency = positions[holding.id]?.currency || itemCurrency(holding, settings);
        return { holding, value, currency: holdCurrency, valueInGoal: inGoal(value, holdCurrency) };
      });
    const current = linkedAccounts.reduce((s, x) => s + x.balanceInGoal, 0)
      + linkedHoldings.reduce((s, x) => s + x.valueInGoal, 0);
    const target = goal.targetAmount || 0;
    const remaining = Math.max(0, target - current);
    const progressPct = target > 0 ? Math.max(0, Math.min(100, (current / target) * 100)) : 100;
    const monthsLeft = goal.targetDate ? Math.max(0, diffMonths(asOf, goal.targetDate)) : null;
    // No target date: there is no monthly pace to keep (null), not the whole remaining amount.
    let monthlyRequired = 0;
    if (remaining > 0) monthlyRequired = monthsLeft === null ? null : roundMinor(remaining / Math.max(1, monthsLeft));
    const inBase = (minor) => toBase(minor, currency, settings, asOf);
    out.push({
      goal,
      currency,
      baseCurrency: baseCurrency(settings),
      current,
      currentBase: inBase(current),
      targetBase: inBase(target),
      remainingBase: inBase(remaining),
      monthlyRequiredBase: monthlyRequired === null ? null : inBase(monthlyRequired),
      remaining,
      progressPct,
      monthsLeft,
      monthlyRequired,
      horizon: monthsLeft === null ? 'long' : horizonFor(monthsLeft),
      status: statusFor(goal, current, remaining, asOf),
      linkedAccounts,
      linkedHoldings,
    });
  }
  return out.sort(cmpGoals);
}
