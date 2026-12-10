// Debts: installment schedules, repayment application, due/overdue status. Pure functions.
import { addDays, addMonths, compareISO, parseISO } from '../core/dates.js';
import { allocateProportional } from '../core/money.js';
import { baseCurrency, itemCurrency, toBase } from '../core/fx.js';
import { debtBalances } from './ledger.js';
import { memoized } from './memo.js';

const DUE_SOON_DAYS = 30;

/**
 * Split `total` into `count` installments: the exact sum, amounts as equal as possible (within one
 * piaster of each other), the extra piasters on the last installments (1,000.00 / 3 -> 333.33,
 * 333.33, 333.34). Monthly dates anchor on the first due date's day; weekly dates are +7 days.
 */
export function buildInstallments({ total, count, firstDueDate, frequency = 'monthly' }, uid) {
  const t = Math.round(Number(total) || 0);
  let n = Math.floor(Number(count) || 0);
  if (t <= 0 || n < 1 || !firstDueDate) return [];
  n = Math.min(n, t); // never produce zero-amount installments
  // allocateProportional gives the extra piasters to the first slots: reverse to put them last.
  const amounts = allocateProportional(t, Array(n).fill(1)).reverse();
  const anchor = parseISO(firstDueDate).getUTCDate();
  return amounts.map((amount, i) => ({
    id: uid('inst'),
    dueDate: frequency === 'weekly' ? addDays(firstDueDate, 7 * i) : addMonths(firstDueDate, i, anchor),
    amount,
  }));
}

function byDueDate(a, b) {
  if (a.dueDate === b.dueDate) return 0;
  if (!a.dueDate) return 1;
  if (!b.dueDate) return -1;
  return compareISO(a.dueDate, b.dueDate);
}

function statusOf(entry, asOf, soonLimit) {
  if (entry.remaining <= 0) return 'paid';
  if (entry.dueDate) {
    if (entry.dueDate < asOf) return 'overdue';
    if (entry.dueDate <= soonLimit) return 'due_soon';
  }
  return entry.paid > 0 ? 'partial' : 'upcoming';
}

/**
 * Scheduled amounts (installments + unscheduled remainder), before applying repayments. The schedule
 * always adds up to the principal: a remainder entry covers what the installments leave out, and
 * installments that add up to more than the debt (amount edited down after a discount, or entered
 * with a markup the principal does not include) lose the excess from the last ones.
 */
function scheduledEntries(debt, principal) {
  const insts = [...(debt.installments || [])]
    .map((i) => ({ id: i.id, dueDate: i.dueDate, amount: i.amount }))
    .sort(byDueDate);
  if (!insts.length) {
    if (!debt.dueDate || principal <= 0) return [];
    return [{ id: `${debt.id}:due`, dueDate: debt.dueDate, amount: principal }];
  }
  const sum = insts.reduce((s, i) => s + i.amount, 0);
  if (principal > sum) {
    insts.push({ id: `${debt.id}:rest`, dueDate: debt.dueDate || null, amount: principal - sum });
    insts.sort(byDueDate);
  } else if (principal > 0 && sum > principal) {
    let excess = sum - principal;
    for (let i = insts.length - 1; i >= 0 && excess > 0; i -= 1) {
      const cut = Math.min(excess, insts[i].amount);
      insts[i].amount -= cut;
      excess -= cut;
    }
    return insts.filter((i) => i.amount > 0);
  }
  return insts;
}

// Per-debt figures stay in the debt currency; the *Base twins are in the base currency (stock rule: at the rate of asOf).
function buildItem(debt, bal, asOf, soonLimit, settings) {
  const { principal, repaid, outstanding } = bal;
  const currency = itemCurrency(debt, settings);
  const inBase = (minor) => toBase(minor, currency, settings, asOf);
  let pool = Math.max(0, repaid);
  const schedule = scheduledEntries(debt, principal).map((e) => {
    const paid = Math.min(pool, e.amount);
    pool -= paid;
    const entry = { ...e, paid, remaining: e.amount - paid };
    entry.status = statusOf(entry, asOf, soonLimit);
    return entry;
  });
  let overdueAmount = 0;
  let nextDue = null;
  if (!debt.closed) {
    for (const e of schedule) {
      if (e.status === 'overdue') overdueAmount += e.remaining;
      if (!nextDue && e.remaining > 0 && e.dueDate) nextDue = { date: e.dueDate, amount: e.remaining, currency, amountBase: inBase(e.remaining) };
    }
  }
  return {
    debt,
    currency,
    principal,
    repaid,
    outstanding,
    outstandingBase: inBase(outstanding),
    overdueAmountBase: inBase(overdueAmount),
    progressPct: principal > 0 ? Math.max(0, Math.min(100, (repaid / principal) * 100)) : 0,
    schedule,
    nextDue,
    overdueAmount,
    isOverdue: overdueAmount > 0,
  };
}

function nextDueOrder(a, b) {
  const da = a.nextDue?.date;
  const db = b.nextDue?.date;
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return compareISO(da, db);
  }
  return String(a.debt.person).localeCompare(String(b.debt.person), 'ar');
}

export function computeDebts(state, asOf) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computeDebts|${asOf}`, () => debtsAt(state, asOf));
}

function debtsAt(state, asOf) {
  const balances = debtBalances(state, asOf);
  const soonLimit = addDays(asOf, DUE_SOON_DAYS);
  const settings = state.settings;
  const items = (state.debts || []).map((d) => buildItem(d, balances[d.id], asOf, soonLimit, settings));
  const open = items.filter((it) => !it.debt.closed);
  const owedToMe = open.filter((it) => it.debt.direction === 'owed_to_me').sort(nextDueOrder);
  const iOwe = open.filter((it) => it.debt.direction === 'i_owe').sort(nextDueOrder);

  // totals are in the base currency: the sum of each debt's base value at asOf
  const pos = (it) => Math.max(0, it.outstandingBase);
  const sum = (arr, fn) => arr.reduce((s, it) => s + fn(it), 0);
  const totals = {
    receivable: sum(owedToMe, pos),
    payable: sum(iOwe, pos),
    collectibleReceivable: sum(owedToMe.filter((it) => it.debt.collectible), pos),
    overdueReceivable: sum(owedToMe, (it) => it.overdueAmountBase),
    overduePayable: sum(iOwe, (it) => it.overdueAmountBase),
  };

  const upcoming = [];
  for (const it of open) {
    for (const e of it.schedule) {
      if (e.remaining <= 0 || !e.dueDate) continue;
      if (e.dueDate <= soonLimit) {
        upcoming.push({
          debt: it.debt, date: e.dueDate, amount: e.remaining, currency: it.currency,
          amountBase: toBase(e.remaining, it.currency, settings, asOf), overdue: e.dueDate < asOf,
        });
      }
    }
  }
  upcoming.sort((a, b) => compareISO(a.date, b.date) || String(a.debt.person).localeCompare(String(b.debt.person), 'ar'));

  return { items, owedToMe, iOwe, totals, upcoming, currency: baseCurrency(settings) };
}
