// Liquidity (SPEC §6.9): the cash the user must keep at hand for the current pay cycle, what falls
// due in the next 30 days, how complete the emergency fund is, and how much money sits idle
// ("الفلوس المركونة"). Conservative by design: the pay-cycle target and near-term obligations are
// protected first, and nothing is called idle before the user's monthly spending is known.
// Pure functions over the state; amounts in minor units, percentages as numbers (12.5 = 12.5%).
//
// Currencies (SPEC §13.4): every figure is in the base currency (settings.currency, `currency` on the result).
// Balances, holding values and obligations are stocks: they convert at the rate of asOf. Per-item rows keep their
// native amount with its `currency` and add the base value (balanceBase, valueBase, amountBase). With every
// account in the base currency the conversions are identities and every figure is unchanged.
import {
  ACCOUNT_TYPES, DEFAULT_SETTINGS, RECURRING_FREQUENCIES, TX_TYPES,
} from '../core/constants.js';
import { CURRENCY_CODES, isCurrencyCode } from '../core/currencies.js';
import {
  baseCurrency, convert, currenciesInUse, itemCurrency, toBase,
} from '../core/fx.js';
import { percentOf, roundMinor } from '../core/money.js';
import { addDays, addMonths, diffDays, formatHijri, isValidISO, monthStart } from '../core/dates.js';
import {
  accountBalances, accountCurrencies, activeGoalIds, averageMonthlyExpenses, holdingPositions, resolveAccountBucket,
  resolveHoldingBucket,
} from './ledger.js';
import { computeDebts } from './debts.js';
import { computeZakat } from './zakat.js';
import { computePurification } from './purification.js';
import { upcomingRecurring } from './recurring.js';
import { expectedReturnFor } from './portfolio.js';
import { memoized } from './memo.js';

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
const PURIFICATION_LABEL = 'فلوس تطهير لازم تتخلّص منها (فوائد أو أرباح غير مشروعة)';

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

/** What every part of one computeLiquidity call shares. */
function makeContext(state, asOf) {
  const settings = state?.settings || {};
  return { state, asOf, settings, base: baseCurrency(settings), goals: activeGoalIds(state) };
}

/** A native amount in the base currency. Stock rule (SPEC §13.1): converted at the rate of asOf. */
const inBase = (ctx, amount, currency) => toBase(amount, currency, ctx.settings, ctx.asOf);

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
 * An obligation item: `amount` in its own `currency` (the debt's, the account's, the zakat record's...) plus
 * `amountBase`, its value in the base currency (stock rule: an amount owed converts at the rate of asOf).
 */
function obligation(ctx, item) {
  return { ...item, amountBase: inBase(ctx, item.amount, item.currency) };
}

/**
 * Unpaid installments / due amounts of open debts the user owes, due by `limit` (overdue included), in the
 * debt currency. Repayments are already applied in due-date order by computeDebts; a debt never contributes
 * more than its outstanding balance (protects against schedules that add up to more than the debt).
 */
function debtObligations(ctx, debts, limit) {
  const items = [];
  for (const it of debts.iOwe) {
    const currency = itemCurrency(it.debt, ctx.settings); // the outstanding and the schedule are in it
    let cap = positive(it.outstanding);
    for (const e of it.schedule) {
      if (cap <= 0) break;
      if (!(e.remaining > 0) || !e.dueDate || e.dueDate > limit) continue;
      const amount = Math.min(e.remaining, cap);
      cap -= amount;
      const isInstallment = (it.debt.installments || []).some((inst) => inst.id === e.id);
      items.push(obligation(ctx, {
        kind: 'debt',
        label: isInstallment ? `قسط لـ ${personOf(it.debt)}` : `سداد دين لـ ${personOf(it.debt)}`,
        amount,
        currency,
        dueDate: e.dueDate,
        refId: it.debt.id,
        overdue: e.dueDate < ctx.asOf,
      }));
    }
  }
  return items;
}

/**
 * Accounts (not archived) with a balance below zero, in any bucket: an overdraft or a credit card balance is money
 * owed now, so it is reserved like a debt due today (never netted silently against the other accounts). One item
 * per account, in the account currency.
 */
function negativeBalanceObligations(ctx, accounts, balances) {
  const items = [];
  for (const account of accounts) {
    const balance = balances[account.id] || 0;
    if (!(balance < 0)) continue;
    const name = String(account.name || '').trim() || ACCOUNT_TYPES[account.type]?.label || 'حساب';
    items.push(obligation(ctx, {
      kind: 'debt',
      label: `رصيد بالسالب في ${name} (سحب على المكشوف أو بطاقة ائتمان)`,
      amount: -balance,
      currency: itemCurrency(account, ctx.settings),
      dueDate: ctx.asOf,
      refId: account.id,
      overdue: false,
    }));
  }
  return items;
}

/**
 * What is still owed of one hawl's zakat, [{ currency, amount (native) }], base currency first: zakat is owed per
 * currency (SPEC §13.4), so computeZakat reports it per currency (byCurrency[code].remaining). A result without
 * byCurrency falls back to its single amount in its own currency.
 */
function zakatOwed(byCurrency, base, fallbackAmount, fallbackCurrency) {
  if (byCurrency && typeof byCurrency === 'object') {
    return [base, ...CURRENCY_CODES.filter((c) => c !== base)]
      .filter((code) => Number.isFinite(byCurrency[code]?.remaining) && byCurrency[code].remaining > 0)
      .map((code) => ({ currency: code, amount: byCurrency[code].remaining }));
  }
  return fallbackAmount > 0 ? [{ currency: fallbackCurrency, amount: fallbackAmount }] : [];
}

/**
 * The current hawl's remaining zakat when the hawl is due or falls due within the window, plus what is still unpaid
 * on every closed (saved) hawl: one item per currency the zakat is owed in (native amount and its currency).
 */
function zakatObligations(ctx, limit) {
  const z = computeZakat(ctx.state, ctx.asOf);
  const items = [];
  if (z.hawl.dueDate && z.hawl.dueDate <= limit && z.remainingCurrent > 0) {
    const currency = isCurrencyCode(z.currency) ? z.currency : ctx.base;
    for (const owed of zakatOwed(z.currentByCurrency, ctx.base, z.remainingCurrent, currency)) {
      items.push(obligation(ctx, {
        kind: 'zakat',
        label: z.hawl.status === 'due' ? 'زكاة الحول الحالي (حلّ موعدها)' : 'زكاة الحول الحالي',
        amount: owed.amount,
        currency: owed.currency,
        dueDate: z.hawl.dueDate,
        refId: z.currentHawlKey,
        overdue: z.hawl.dueDate < ctx.asOf,
      }));
    }
  }
  const seen = new Set(); // two records of one hawl share its payments (computeZakat): protected once
  for (const { record, remaining, byCurrency } of z.records) {
    const end = isValidISO(record.hawlEnd) ? record.hawlEnd : null;
    if (end && seen.has(end)) continue;
    if (end) seen.add(end);
    for (const owed of zakatOwed(byCurrency, ctx.base, remaining, itemCurrency(record, ctx.settings))) {
      items.push(obligation(ctx, {
        kind: 'zakat',
        label: end ? `باقي زكاة الحول المنتهي في ${formatHijri(end, { digits: digitsOf(ctx.settings) })}` : 'باقي زكاة حول سابق',
        amount: owed.amount,
        currency: owed.currency,
        dueDate: end,
        refId: record.id,
        overdue: !!end && end < ctx.asOf,
      }));
    }
  }
  return items;
}

/**
 * What is left to give away, [{ currency, amount (native) }], base currency first. Purification is owed in the
 * currency it was earned in (SPEC §13.4): computePurification(...).byCurrency[code].remaining (native, after a
 * disposal in one currency settled the others) when it reports one, else its base-currency remainingBase
 * (or remaining).
 */
function purificationDue(p, base) {
  const byCurrency = p && p.byCurrency && typeof p.byCurrency === 'object' ? p.byCurrency : null;
  if (byCurrency) {
    const rows = [base, ...CURRENCY_CODES.filter((c) => c !== base)]
      .filter((code) => Number.isFinite(byCurrency[code]?.remaining))
      .map((code) => ({ currency: code, amount: byCurrency[code].remaining }));
    if (rows.length) return rows;
  }
  const remaining = Number.isFinite(p?.remainingBase) ? p.remainingBase : Number(p?.remaining) || 0;
  return [{ currency: base, amount: remaining }];
}

/**
 * Riba interest / impermissible profit not yet given away (one item per currency). It is not the user's
 * money, so it must never be counted as idle or invested (SPEC §11): due immediately.
 */
function purificationObligations(ctx) {
  return purificationDue(computePurification(ctx.state, ctx.asOf), ctx.base)
    .filter((due) => due.amount > 0)
    .map((due) => obligation(ctx, {
      kind: 'purification',
      label: PURIFICATION_LABEL,
      amount: due.amount,
      currency: due.currency,
      dueDate: ctx.asOf,
      refId: null,
      overdue: false,
    }));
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
 * average; repayments and zakat never are. Amounts are in the currency of the template account.
 * Never double-counted: zakat rules are skipped when the zakat module already reports zakat due;
 * a repay_out rule is skipped when its debt has a dated schedule (counted above) or nothing left,
 * and all the occurrences of one debt together never reserve more than its outstanding balance.
 */
function recurringObligations(ctx, debts, skipZakat) {
  const { state, settings, asOf } = ctx;
  const debtItems = new Map(debts.items.map((it) => [it.debt.id, it]));
  const debtLeft = new Map(); // debtId -> outstanding not reserved yet, in the debt currency
  const accountCurrency = accountCurrencies(state);
  const from = addDays(asOf, -(RECURRING_GRACE_DAYS + 1));
  const span = RECURRING_GRACE_DAYS + 1 + OBLIGATION_WINDOW_DAYS;
  const items = [];
  for (const occurrence of upcomingRecurring(state, from, span)) {
    const { rule, date, amount } = occurrence;
    const type = rule.template?.type;
    if (!RECURRING_OUTFLOWS.has(type) || !(amount > 0)) continue;
    if (rule.frequency !== 'yearly' && IN_AVERAGE.has(type)) continue;
    if (type === 'zakat' && skipZakat) continue;
    const currency = isCurrencyCode(occurrence.currency)
      ? occurrence.currency
      : accountCurrency.get(rule.template.accountId) || ctx.base;
    let value = amount;
    const debtItem = type === 'repay_out' && rule.template.debtId ? debtItems.get(rule.template.debtId) : null;
    if (debtItem) {
      if (debtItem.debt.closed || !(debtItem.outstanding > 0)) continue;
      if (debtItem.schedule.some((e) => e.dueDate)) continue;
      const id = debtItem.debt.id;
      const debtCurrency = itemCurrency(debtItem.debt, settings); // the same as the account's in consistent data
      const left = debtLeft.has(id) ? debtLeft.get(id) : debtItem.outstanding;
      // stock rule: what is still owed compares at the rate of asOf
      let reserved = convert(value, currency, debtCurrency, settings, asOf);
      if (reserved >= left) {
        value = convert(left, debtCurrency, currency, settings, asOf);
        reserved = left;
      }
      if (!(value > 0)) continue;
      debtLeft.set(id, left - reserved);
    }
    items.push(obligation(ctx, {
      kind: 'recurring',
      label: recurringLabel(rule),
      amount: value,
      currency,
      dueDate: date,
      refId: rule.id,
      overdue: date < asOf,
    }));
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
 * { items: [{ kind: 'debt'|'zakat'|'recurring'|'purification', label, amount, currency, dueDate, refId, overdue,
 *   amountBase }], total } sorted by due date (then kind); total = sum of amountBase (base currency).
 * `accounts` (not archived) and `balances` give the negative balances, due now (kind 'debt', refId the account).
 */
function computeObligations(ctx, accounts, balances) {
  const limit = addDays(ctx.asOf, OBLIGATION_WINDOW_DAYS);
  const debts = computeDebts(ctx.state, ctx.asOf);
  const debtItems = [...negativeBalanceObligations(ctx, accounts, balances), ...debtObligations(ctx, debts, limit)];
  const zakatItems = zakatObligations(ctx, limit);
  const recurringItems = recurringObligations(ctx, debts, zakatItems.length > 0);
  const items = [...purificationObligations(ctx), ...debtItems, ...zakatItems, ...recurringItems].sort(byDueDate);
  return { items, total: items.reduce((s, it) => s + it.amountBase, 0) };
}

// ---------------------------------------------------------------------------
// Accounts, emergency fund, idle money
// ---------------------------------------------------------------------------

/** Rows of the accounts in a bucket: { account, balance (native), currency, balanceBase }. */
function accountRows(ctx, accounts, bucket, balances) {
  return accounts
    .filter((a) => resolveAccountBucket(a, ctx.goals) === bucket)
    .map((account) => {
      const balance = balances[account.id] || 0;
      const currency = itemCurrency(account, ctx.settings);
      return { account, balance, currency, balanceBase: inBase(ctx, balance, currency) };
    });
}

/** Sum of the positive balances, in the base currency. */
const positiveBase = (rows) => rows.reduce((s, r) => s + positive(r.balanceBase), 0);
const earns = (account) => !!ACCOUNT_TYPES[account.type]?.earns;
const sourceRank = (account) => SOURCE_TYPE_ORDER[account.type] ?? SOURCE_TYPE_ORDER.other;

/**
 * Where the idle amount (base currency) is taken from: operating accounts with the largest base balances first
 * (bank, wallet, other, cash, savings on ties, then state order). Rows are
 * { accountId, currency, amount (native), amountBase }: amountBase is the part of the idle amount taken from
 * the account (never more than its balance); amount is the whole balance when all of it is idle, else amountBase
 * converted back at the rate of asOf, never more than the balance. A piece worth less than half a minor unit of
 * the account currency (its native amount rounds to 0) is left out: there is nothing to move.
 */
function idleSources(ctx, operatingRows, idleAmount) {
  const sources = operatingRows
    .map((row, index) => ({ ...row, index }))
    .filter((row) => row.balanceBase > 0)
    .sort((a, b) => b.balanceBase - a.balanceBase || sourceRank(a.account) - sourceRank(b.account) || a.index - b.index);
  const out = [];
  let left = idleAmount;
  for (const row of sources) {
    if (left <= 0) break;
    const amountBase = Math.min(left, row.balanceBase);
    left -= amountBase;
    const amount = amountBase === row.balanceBase
      ? row.balance
      // stock rule: the base amount converts back at the rate of asOf
      : Math.min(row.balance, convert(amountBase, ctx.base, row.currency, ctx.settings, ctx.asOf));
    if (amount > 0) out.push({ accountId: row.account.id, currency: row.currency, amount, amountBase });
  }
  return out;
}

/** { holding, value (native), currency, valueBase }: the ledger values the position at the rate of asOf. */
function holdingRow(ctx, holding, position) {
  const currency = isCurrencyCode(position.currency) ? position.currency : itemCurrency(holding, ctx.settings);
  const valueBase = Number.isFinite(position.valueBase) ? position.valueBase : inBase(ctx, position.value, currency);
  return { holding, value: position.value, currency, valueBase };
}

/**
 * The emergency fund's rounding allowance (SPEC §6.9): money in another currency is valued at a rate and moves in
 * whole halalas (or piasters), so a fund filled from a riyal account can end a few piasters short of its target
 * (2,697.84 ر.س is 37,499.98 ج.م at 13.90). amount = the base value at asOf of one minor unit of the costliest other
 * currency in use (floored, at least 1); currency = the one whose minor unit bounds it (the base when the other
 * currency's minor unit is worth less than the base's). { amount: 0, currency: null } with one currency in use, where
 * every amount is exact.
 */
function roundingAllowance(ctx) {
  let amount = 0;
  let currency = null;
  for (const code of currenciesInUse(ctx.state)) {
    if (code === ctx.base) continue;
    const perUnit = convert(100, code, ctx.base, ctx.settings, ctx.asOf) / 100; // base minor units in one minor unit
    const t = Math.max(1, Math.floor(perUnit));
    if (Number.isFinite(t) && t > amount) { amount = t; currency = perUnit >= 1 ? code : ctx.base; }
  }
  return { amount, currency };
}

function emergencyFund(ctx, accounts, balances, avg) {
  const accountList = accountRows(ctx, accounts, 'emergency', balances);
  const positions = holdingPositions(ctx.state, ctx.asOf);
  const holdings = (ctx.state.holdings || [])
    .filter((h) => resolveHoldingBucket(h, ctx.goals) === 'emergency' && positions[h.id]?.quantity > 0)
    .map((holding) => holdingRow(ctx, holding, positions[holding.id]));
  const current = positiveBase(accountList) + holdings.reduce((s, x) => s + positive(x.valueBase), 0);
  const targetMonths = settingNumber(ctx.settings, 'emergencyMonths');
  const target = roundMinor(avg * targetMonths);
  const shortBy = Math.max(0, target - current);
  // a shortfall within the rounding allowance is currency rounding, not money still to put aside: the fund is complete
  const allowance = shortBy > 0 && current > 0 && target > 0 ? roundingAllowance(ctx) : { amount: 0, currency: null };
  const residue = shortBy > 0 && shortBy <= allowance.amount ? shortBy : 0;
  const gap = shortBy - residue;
  let status = 'building';
  if (current <= 0) status = 'none';
  else if (gap === 0 && target > 0) status = 'complete';
  return {
    accounts: accountList,
    holdings,
    current,
    target,
    gap,
    residue,
    residueCurrency: residue > 0 ? allowance.currency : null,
    targetMonths,
    coverageMonths: avg > 0 ? current / avg : 0,
    status,
  };
}

/**
 * Liquidity picture as of a date (SPEC §6.9), in the base currency (`currency`; stocks at the rate of asOf).
 * - operating: non-archived accounts in the 'operating' bucket; available = sum of positive balances;
 *   target = max(minTarget, avg x cycleFraction x (1 + buffer)), minTarget = avg x minOperatingPct.
 * - obligations: see computeObligations (negative account balances (overdraft, card) due now, debts, zakat,
 *   recurring outflows outside the average, unpaid purification).
 * - emergency: 'emergency' bucket accounts (non-archived) and held holdings; target = avg x months;
 *   gap = target - current (>= 0), except that a shortfall within the rounding allowance (one minor unit of another
 *   currency in use, valued at asOf) is reported as residue (with residueCurrency) and the fund counts as complete.
 * - idle = available - target - obligations (>= 0; always 0 while the average is unknown);
 *   deficit = target + obligations - available (>= 0).
 * - totals.liquid = operating available + emergency fund; earningLiquid = savings-type accounts and
 *   emergency holdings; idleRatioPct = idle / liquid x 100. Goal money is earmarked, not liquidity;
 *   money linked to an archived goal is not earmarked any more and falls back to its own bucket.
 * Account and holding rows keep their native balance/value and `currency` and add balanceBase/valueBase;
 * obligation items and idle.byAccount rows keep their native `amount` and add amountBase.
 */
export function computeLiquidity(state, asOf) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computeLiquidity|${asOf}`, () => liquidityAt(state, asOf));
}

function liquidityAt(state, asOf) {
  const ctx = makeContext(state, asOf);
  const { settings } = ctx;
  const avgExpenses = averageMonthlyExpenses(state, asOf); // base currency: flows at their own dates
  const avg = positive(avgExpenses.amount);
  const needsEstimate = avgExpenses.source === 'none';
  const balances = accountBalances(state, asOf);
  const live = (state?.accounts || []).filter((a) => !a.archived);

  const operatingRows = accountRows(ctx, live, 'operating', balances);
  const available = positiveBase(operatingRows);
  const cycle = payCycle(asOf, paydayOf(settings));
  const cycleFraction = cycle ? cycle.cycleFraction : 1;
  const minTarget = percentOf(avg, settingNumber(settings, 'minOperatingPct'));
  const buffer = 1 + settingNumber(settings, 'operatingBufferPct') / 100;
  const target = Math.max(minTarget, roundMinor(avg * cycleFraction * buffer));

  const obligations = computeObligations(ctx, live, balances);
  const emergency = emergencyFund(ctx, live, balances, avg);

  const idleAmount = needsEstimate ? 0 : Math.max(0, available - target - obligations.total);
  const deficit = Math.max(0, target + obligations.total - available);
  const referenceReturnPct = expectedReturnFor(REFERENCE_CLASS, settings);
  const inflationPct = settingNumber(settings, 'inflationPct');

  const liquid = available + emergency.current;
  const earningLiquid = positiveBase(operatingRows.filter((r) => earns(r.account)))
    + positiveBase(emergency.accounts.filter((r) => earns(r.account)))
    + emergency.holdings.reduce((s, x) => s + positive(x.valueBase), 0);

  return {
    currency: ctx.base,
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
      byAccount: idleSources(ctx, operatingRows, idleAmount),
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
