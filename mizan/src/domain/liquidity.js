// Liquidity (SPEC §6.9): the cash the user must keep at hand for the current pay cycle, what falls
// due in the next 30 days, how complete the emergency fund is, and how much money sits idle
// ("الفلوس المركونة"). Conservative by design: the pay-cycle target and near-term obligations are
// protected first, and nothing is called idle before the user's monthly spending is known.
// Pure functions over the state; amounts in minor units, percentages as numbers (12.5 = 12.5%).
import {
  ACCOUNT_TYPES, DEFAULT_SETTINGS, RECURRING_FREQUENCIES, TX_TYPES,
} from '../core/constants.js';
import { percentOf, roundMinor } from '../core/money.js';
import { addDays, addMonths, diffDays, formatHijri, isValidISO, monthStart } from '../core/dates.js';
import {
  accountBalances, activeGoalIds, averageMonthlyExpenses, holdingPositions, resolveAccountBucket, resolveHoldingBucket,
} from './ledger.js';
import { computeDebts } from './debts.js';
import { computeZakat } from './zakat.js';
import { computePurification } from './purification.js';
import { upcomingRecurring } from './recurring.js';
import { expectedReturnFor } from './portfolio.js';

/** Obligations due within this many days of asOf (or already overdue) are protected. */
export const OBLIGATION_WINDOW_DAYS = 30;
/** An unposted recurring outflow that fell due up to this many days ago still counts. */
const RECURRING_GRACE_DAYS = 30;
/** Recurring template types that take money out. */
const RECURRING_OUTFLOWS = new Set(['expense', 'charity', 'zakat', 'repay_out']);
/** Outflow types already inside the monthly expense average: only their yearly rules are reserved. */
const IN_AVERAGE = new Set(['expense', 'charity']);
const KIND_ORDER = { purification: 0, debt: 1, zakat: 2, recurring: 3 };
/** Tie-break when two operating accounts hold the same balance: idle money leaves bank first, cash last. */
const SOURCE_TYPE_ORDER = { bank: 0, wallet: 1, other: 2, cash: 3, savings: 4 };
const REFERENCE_CLASS = 'money_market';

const digitsOf = (settings) => (settings?.digits === 'arab' ? 'arab' : 'latn');
const personOf = (debt) => String(debt?.person || '').trim() || 'شخص';
const positive = (n) => Math.max(0, Number(n) || 0);

/** A non-negative numeric setting, falling back to DEFAULT_SETTINGS when missing or invalid. */
function settingNumber(settings, key) {
  const v = settings?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTINGS[key];
}

/** settings.payday as a day of month 1..31, or 0 when irregular/unknown. */
function paydayOf(settings) {
  const n = Number(settings?.payday);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : 0;
}

// ---------------------------------------------------------------------------
// Pay cycle
// ---------------------------------------------------------------------------

/**
 * Pay cycle around asOf for a day-of-month payday. A payday past the month's end is clamped to its
 * last day (payday 31 -> Feb 28/29, Apr 30). next = first payday strictly after asOf;
 * previous = last payday on or before asOf. On payday itself a whole new cycle lies ahead (fraction 1).
 * Returns { previous, next, daysInCycle, daysToPayday, cycleFraction } or null for an invalid payday.
 */
export function payCycle(asOf, payday) {
  const day = Number(payday);
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const first = monthStart(asOf);
  const thisMonth = addMonths(first, 0, day);
  const upcoming = thisMonth > asOf;
  const next = upcoming ? thisMonth : addMonths(first, 1, day);
  const previous = upcoming ? addMonths(first, -1, day) : thisMonth;
  const daysInCycle = diffDays(previous, next);
  const daysToPayday = diffDays(asOf, next);
  return { previous, next, daysInCycle, daysToPayday, cycleFraction: daysToPayday / daysInCycle };
}

// ---------------------------------------------------------------------------
// Obligations (due within 30 days, or overdue)
// ---------------------------------------------------------------------------

/**
 * Unpaid installments / due amounts of open debts the user owes, due by `limit` (overdue included).
 * Repayments are already applied in due-date order by computeDebts; a debt never contributes more
 * than its outstanding balance (protects against schedules that add up to more than the debt).
 */
function debtObligations(debts, asOf, limit) {
  const items = [];
  for (const it of debts.iOwe) {
    let cap = positive(it.outstanding);
    for (const e of it.schedule) {
      if (cap <= 0) break;
      if (!(e.remaining > 0) || !e.dueDate || e.dueDate > limit) continue;
      const amount = Math.min(e.remaining, cap);
      cap -= amount;
      const isInstallment = (it.debt.installments || []).some((inst) => inst.id === e.id);
      items.push({
        kind: 'debt',
        label: isInstallment ? `قسط لـ ${personOf(it.debt)}` : `سداد دين لـ ${personOf(it.debt)}`,
        amount,
        dueDate: e.dueDate,
        refId: it.debt.id,
        overdue: e.dueDate < asOf,
      });
    }
  }
  return items;
}

/**
 * The current hawl's remaining zakat when the hawl is due or falls due within the window,
 * plus what is still unpaid on every closed (saved) hawl.
 */
function zakatObligations(state, asOf, limit, digits) {
  const z = computeZakat(state, asOf);
  const items = [];
  if (z.hawl.dueDate && z.hawl.dueDate <= limit && z.remainingCurrent > 0) {
    items.push({
      kind: 'zakat',
      label: z.hawl.status === 'due' ? 'زكاة الحول الحالي (حلّ موعدها)' : 'زكاة الحول الحالي',
      amount: z.remainingCurrent,
      dueDate: z.hawl.dueDate,
      refId: z.currentHawlKey,
      overdue: z.hawl.dueDate < asOf,
    });
  }
  for (const { record, remaining } of z.records) {
    if (!(remaining > 0)) continue;
    const end = isValidISO(record.hawlEnd) ? record.hawlEnd : null;
    items.push({
      kind: 'zakat',
      label: end ? `باقي زكاة الحول المنتهي في ${formatHijri(end, { digits })}` : 'باقي زكاة حول سابق',
      amount: remaining,
      dueDate: end,
      refId: record.id,
      overdue: !!end && end < asOf,
    });
  }
  return items;
}

/**
 * Riba interest / impermissible profit not yet given away (computePurification.remaining). It is not
 * the user's money, so it must never be counted as idle or invested (SPEC §11): due immediately.
 */
function purificationObligations(state, asOf) {
  const { remaining } = computePurification(state, asOf);
  if (!(remaining > 0)) return [];
  return [{
    kind: 'purification',
    label: 'فلوس تطهير لازم تتخلّص منها (فوائد أو أرباح غير مشروعة)',
    amount: remaining,
    dueDate: asOf,
    refId: null,
    overdue: false,
  }];
}

function recurringLabel(rule) {
  const type = rule.template?.type;
  const name = String(rule.name || rule.template?.note || '').trim() || TX_TYPES[type]?.label || 'مصروف';
  const freq = RECURRING_FREQUENCIES[rule.frequency]?.label || RECURRING_FREQUENCIES.yearly.label;
  return `${name} (${freq})`;
}

/**
 * Outflow rules with an unposted occurrence due within the window, or overdue by up to
 * RECURRING_GRACE_DAYS (older unposted ones are stale and are shown as pending recurring elsewhere):
 * yearly rules of every outflow type (expense, charity, zakat, repay_out), and monthly/weekly rules
 * of repay_out and zakat. Monthly/weekly expense and charity rules are already inside the expense
 * average; repayments and zakat never are.
 * Never double-counted: zakat rules are skipped when the zakat module already reports zakat due;
 * a repay_out rule is skipped when its debt has a dated schedule (counted above) or nothing left,
 * and all the occurrences of one debt together never reserve more than its outstanding balance.
 */
function recurringObligations(state, asOf, debts, skipZakat) {
  const debtItems = new Map(debts.items.map((it) => [it.debt.id, it]));
  const debtLeft = new Map(); // debtId -> outstanding not reserved yet
  const from = addDays(asOf, -(RECURRING_GRACE_DAYS + 1));
  const span = RECURRING_GRACE_DAYS + 1 + OBLIGATION_WINDOW_DAYS;
  const items = [];
  for (const { rule, date, amount } of upcomingRecurring(state, from, span)) {
    const type = rule.template?.type;
    if (!RECURRING_OUTFLOWS.has(type) || !(amount > 0)) continue;
    if (rule.frequency !== 'yearly' && IN_AVERAGE.has(type)) continue;
    if (type === 'zakat' && skipZakat) continue;
    let value = amount;
    const debtItem = type === 'repay_out' && rule.template.debtId ? debtItems.get(rule.template.debtId) : null;
    if (debtItem) {
      if (debtItem.debt.closed || !(debtItem.outstanding > 0)) continue;
      if (debtItem.schedule.some((e) => e.dueDate)) continue;
      const id = debtItem.debt.id;
      const left = debtLeft.has(id) ? debtLeft.get(id) : debtItem.outstanding;
      value = Math.min(value, left);
      if (!(value > 0)) continue;
      debtLeft.set(id, left - value);
    }
    items.push({
      kind: 'recurring',
      label: recurringLabel(rule),
      amount: value,
      dueDate: date,
      refId: rule.id,
      overdue: date < asOf,
    });
  }
  return items;
}

function byDueDate(a, b) {
  if (a.dueDate !== b.dueDate) {
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label, 'ar');
}

/**
 * { items: [{ kind: 'debt'|'zakat'|'recurring'|'purification', label, amount, dueDate, refId, overdue }],
 *   total } sorted by due date (then kind).
 */
function computeObligations(state, asOf, settings) {
  const limit = addDays(asOf, OBLIGATION_WINDOW_DAYS);
  const debts = computeDebts(state, asOf);
  const debtItems = debtObligations(debts, asOf, limit);
  const zakatItems = zakatObligations(state, asOf, limit, digitsOf(settings));
  const recurringItems = recurringObligations(state, asOf, debts, zakatItems.length > 0);
  const items = [...purificationObligations(state, asOf), ...debtItems, ...zakatItems, ...recurringItems]
    .sort(byDueDate);
  return { items, total: items.reduce((s, it) => s + it.amount, 0) };
}

// ---------------------------------------------------------------------------
// Accounts, emergency fund, idle money
// ---------------------------------------------------------------------------

function accountRows(accounts, bucket, balances, goals) {
  return accounts
    .filter((a) => resolveAccountBucket(a, goals) === bucket)
    .map((account) => ({ account, balance: balances[account.id] || 0 }));
}

const positiveBalances = (rows) => rows.reduce((s, r) => s + positive(r.balance), 0);
const earns = (account) => !!ACCOUNT_TYPES[account.type]?.earns;
const sourceRank = (account) => SOURCE_TYPE_ORDER[account.type] ?? SOURCE_TYPE_ORDER.other;

/**
 * Where the idle amount is taken from: operating accounts with the largest balances first
 * (bank, wallet, other, cash, savings on ties, then state order), never more than a balance.
 */
function idleSources(operatingRows, idleAmount) {
  const sources = operatingRows
    .map((row, index) => ({ ...row, index }))
    .filter((row) => row.balance > 0)
    .sort((a, b) => b.balance - a.balance || sourceRank(a.account) - sourceRank(b.account) || a.index - b.index);
  const out = [];
  let left = idleAmount;
  for (const row of sources) {
    if (left <= 0) break;
    const amount = Math.min(left, row.balance);
    out.push({ accountId: row.account.id, amount });
    left -= amount;
  }
  return out;
}

function emergencyFund(state, accounts, balances, asOf, avg, settings, goals) {
  const accountList = accountRows(accounts, 'emergency', balances, goals);
  const positions = holdingPositions(state, asOf);
  const holdings = (state.holdings || [])
    .filter((h) => resolveHoldingBucket(h, goals) === 'emergency' && positions[h.id]?.quantity > 0)
    .map((holding) => ({ holding, value: positions[holding.id].value }));
  const current = positiveBalances(accountList) + holdings.reduce((s, x) => s + positive(x.value), 0);
  const targetMonths = settingNumber(settings, 'emergencyMonths');
  const target = roundMinor(avg * targetMonths);
  const gap = Math.max(0, target - current);
  let status = 'building';
  if (current <= 0) status = 'none';
  else if (gap === 0 && target > 0) status = 'complete';
  return {
    accounts: accountList,
    holdings,
    current,
    target,
    gap,
    targetMonths,
    coverageMonths: avg > 0 ? current / avg : 0,
    status,
  };
}

/**
 * Liquidity picture as of a date (SPEC §6.9).
 * - operating: non-archived accounts in the 'operating' bucket; available = sum of positive balances;
 *   target = max(minTarget, avg x cycleFraction x (1 + buffer)), minTarget = avg x minOperatingPct.
 * - obligations: see computeObligations (debts, zakat, recurring outflows outside the average, unpaid
 *   purification).
 * - emergency: 'emergency' bucket accounts (non-archived) and held holdings; target = avg x months.
 * - idle = available - target - obligations (>= 0; always 0 while the average is unknown);
 *   deficit = target + obligations - available (>= 0).
 * - totals.liquid = operating available + emergency fund; earningLiquid = savings-type accounts and
 *   emergency holdings; idleRatioPct = idle / liquid x 100. Goal money is earmarked, not liquidity;
 *   money linked to an archived goal is not earmarked any more and falls back to its own bucket.
 */
export function computeLiquidity(state, asOf) {
  const settings = state?.settings || {};
  const avgExpenses = averageMonthlyExpenses(state, asOf);
  const avg = positive(avgExpenses.amount);
  const needsEstimate = avgExpenses.source === 'none';
  const balances = accountBalances(state, asOf);
  const live = (state?.accounts || []).filter((a) => !a.archived);
  const goals = activeGoalIds(state);

  const operatingRows = accountRows(live, 'operating', balances, goals);
  const available = positiveBalances(operatingRows);
  const cycle = payCycle(asOf, paydayOf(settings));
  const cycleFraction = cycle ? cycle.cycleFraction : 1;
  const minTarget = percentOf(avg, settingNumber(settings, 'minOperatingPct'));
  const buffer = 1 + settingNumber(settings, 'operatingBufferPct') / 100;
  const target = Math.max(minTarget, roundMinor(avg * cycleFraction * buffer));

  const obligations = computeObligations(state, asOf, settings);
  const emergency = emergencyFund(state, live, balances, asOf, avg, settings, goals);

  const idleAmount = needsEstimate ? 0 : Math.max(0, available - target - obligations.total);
  const deficit = Math.max(0, target + obligations.total - available);
  const referenceReturnPct = expectedReturnFor(REFERENCE_CLASS, settings);
  const inflationPct = settingNumber(settings, 'inflationPct');

  const liquid = available + emergency.current;
  const earningLiquid = positiveBalances(operatingRows.filter((r) => earns(r.account)))
    + positiveBalances(emergency.accounts.filter((r) => earns(r.account)))
    + emergency.holdings.reduce((s, x) => s + positive(x.value), 0);

  return {
    avgExpenses,
    needsEstimate,
    operating: {
      accounts: operatingRows,
      available,
      target,
      minTarget,
      daysToPayday: cycle ? cycle.daysToPayday : null,
      cycleFraction,
      nextPayday: cycle ? cycle.next : null,
    },
    obligations,
    emergency,
    idle: {
      amount: idleAmount,
      byAccount: idleSources(operatingRows, idleAmount),
      referenceReturnPct,
      lostMonthlyProfit: roundMinor((idleAmount * referenceReturnPct) / 1200),
      lostYearlyProfit: percentOf(idleAmount, referenceReturnPct),
      inflationMonthlyLoss: roundMinor((idleAmount * inflationPct) / 1200),
    },
    deficit,
    totals: {
      liquid,
      earningLiquid,
      nonEarningLiquid: liquid - earningLiquid,
      idleRatioPct: liquid > 0 ? (idleAmount * 100) / liquid : 0,
    },
  };
}
