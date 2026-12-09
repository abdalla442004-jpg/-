// Savings goals: progress, required monthly saving, horizon and pacing status. Pure functions.
import { diffDays, diffMonths } from '../core/dates.js';
import { roundMinor } from '../core/money.js';
import { accountBalances, holdingPositions } from './ledger.js';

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
  const elapsed = total > 0 ? Math.min(total, Math.max(0, diffDays(start, asOf))) : 0;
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

export function computeGoals(state, asOf) {
  const balances = accountBalances(state, asOf);
  const positions = holdingPositions(state, asOf);
  const out = [];
  for (const goal of state.goals || []) {
    if (goal.archived) continue;
    const linkedAccounts = (state.accounts || [])
      .filter((a) => a.goalId === goal.id)
      .map((account) => ({ account, balance: balances[account.id] || 0 }));
    const linkedHoldings = (state.holdings || [])
      .filter((h) => h.goalId === goal.id)
      .map((holding) => ({ holding, value: positions[holding.id]?.value || 0 }));
    const current = linkedAccounts.reduce((s, x) => s + x.balance, 0)
      + linkedHoldings.reduce((s, x) => s + x.value, 0);
    const target = goal.targetAmount || 0;
    const remaining = Math.max(0, target - current);
    const progressPct = target > 0 ? Math.max(0, Math.min(100, (current / target) * 100)) : 100;
    const monthsLeft = goal.targetDate ? Math.max(0, diffMonths(asOf, goal.targetDate)) : null;
    // No target date: there is no monthly pace to keep (null), not the whole remaining amount.
    let monthlyRequired = 0;
    if (remaining > 0) monthlyRequired = monthsLeft === null ? null : roundMinor(remaining / Math.max(1, monthsLeft));
    out.push({
      goal,
      current,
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
