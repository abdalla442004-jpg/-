// Ledger: the single source of truth for every derived number.
// Pure functions over the state. `asOf` (ISO date, inclusive) ignores anything dated later.
//
// Currencies (SPEC §13): balances, positions and debt balances stay in each entity's own currency (accounts,
// holdings and debts carry `currency`; a missing one means the base currency). Anything that adds amounts of
// different currencies converts them into the base currency (settings.currency) through core/fx.js:
//   - stocks (balances, holding values, debts outstanding, net worth) at the rate of `asOf`;
//   - flows (income, expenses, giving, profit, averages) at the rate of each transaction's own date.
// A transaction's `amount` is in the currency of its account (accountId); a transfer's `toAmount` in the currency
// of toAccountId.
//
// Within one derive pass (memo.js) the balances, positions, debt balances, net worth, first dates and the average
// expenses of the derive's state are computed once per date and shared by every module that asks for them, and a
// one-month summary reads only that month's transactions (bucketed once per pass). Results are the same as a plain
// call; outside a derive pass every call computes from scratch.

import { TX_TYPES, PRICE_SOURCES } from '../core/constants.js';
import { CURRENCY_CODES } from '../core/currencies.js';
import { baseCurrency, itemCurrency, metalPricesCurrency, toBase, convertPrice } from '../core/fx.js';
import { roundMinor, roundQty } from '../core/money.js';
import {
  monthKey, monthStart, monthEnd, addMonthKey, daysInMonth, diffDays, isValidISO,
} from '../core/dates.js';
import { memoized, inMemo } from './memo.js';

export const END_OF_TIME = '9999-12-31';

/** Map id -> item. */
export function indexById(items) {
  const m = new Map();
  for (const it of items || []) m.set(it.id, it);
  return m;
}

/** Chronological order: date, then createdAt, then id. Returns a new array. */
export function sortTransactions(txs) {
  return [...txs].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const ca = a.createdAt || ''; const cb = b.createdAt || '';
    if (ca !== cb) return ca < cb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Cash effect of one transaction: [{ accountId, delta }] (delta in minor units of that account's currency).
 * A transfer takes `amount` out of accountId and puts `toAmount` (when given: a cross-currency transfer) or else
 * `amount` into toAccountId.
 */
export function txAccountDeltas(tx) {
  const def = TX_TYPES[tx.type];
  if (!def) return [];
  const amt = Number(tx.amount) || 0;
  switch (def.flow) {
    case 'in': return [{ accountId: tx.accountId, delta: amt }];
    case 'out': return [{ accountId: tx.accountId, delta: -amt }];
    case 'move': {
      const toAmt = Number(tx.toAmount);
      const credit = tx.toAmount != null && Number.isFinite(toAmt) && toAmt > 0 ? toAmt : amt;
      return [{ accountId: tx.accountId, delta: -amt }, { accountId: tx.toAccountId, delta: credit }];
    }
    case 'signed': return [{ accountId: tx.accountId, delta: tx.direction === 'out' ? -amt : amt }];
    default: return [];
  }
}

/** { [accountId]: balance } as of a date (inclusive), each in its account's currency. Includes archived accounts. */
export function accountBalances(state, asOf = END_OF_TIME) {
  return memoized(state, `accountBalances|${asOf}`, () => balancesAt(state, asOf));
}

function balancesAt(state, asOf) {
  const bal = {};
  for (const a of state.accounts || []) {
    bal[a.id] = (a.openingDate || '') <= asOf ? (a.openingBalance || 0) : 0;
  }
  for (const tx of state.transactions || []) {
    if (tx.date > asOf) continue;
    for (const { accountId, delta } of txAccountDeltas(tx)) {
      if (accountId in bal) bal[accountId] += delta;
    }
  }
  return bal;
}

export function accountBalance(state, accountId, asOf = END_OF_TIME) {
  return accountBalances(state, asOf)[accountId] || 0;
}

/** Map accountId -> currency code (an account without a valid currency is in the base currency). */
export function accountCurrencies(state) {
  const settings = state && state.settings;
  const m = new Map();
  for (const a of (state && state.accounts) || []) m.set(a.id, itemCurrency(a, settings));
  return m;
}

/**
 * The currency of a transaction's `amount`: the currency of its account (the base currency when the account is
 * unknown). Pass accountCurrencies(state) when calling it for many transactions.
 */
export function txCurrency(state, tx, currencies = null) {
  const m = currencies || accountCurrencies(state);
  return m.get(tx && tx.accountId) || baseCurrency(state && state.settings);
}

/**
 * A transaction's `amount` in the base currency. Flow rule: converted at the rate of the transaction's own date.
 * Pass accountCurrencies(state) when calling it for many transactions.
 */
export function txAmountBase(state, tx, currencies = null) {
  const settings = state && state.settings;
  return toBase(Number(tx && tx.amount) || 0, txCurrency(state, tx, currencies), settings, tx && tx.date);
}

/** Set of the ids of goals that are not archived. Pass it to the bucket resolvers. */
export function activeGoalIds(state) {
  return new Set((state?.goals || []).filter((g) => !g.archived).map((g) => g.id));
}

/** True when the item is linked to a goal that still earmarks money (any goal when no set is given). */
function earmarked(goalId, activeGoals) {
  return !!goalId && (!activeGoals || activeGoals.has(goalId));
}

/**
 * 'goal' | 'emergency' | 'operating'. Pass activeGoalIds(state): a link to an archived (or unknown)
 * goal no longer earmarks the money, so it falls back to its own bucket.
 */
export function resolveAccountBucket(account, activeGoals = null) {
  if (earmarked(account.goalId, activeGoals)) return 'goal';
  if (account.isEmergencyFund) return 'emergency';
  return 'operating';
}

/** 'goal' | 'emergency' | 'long'. Same activeGoals rule as resolveAccountBucket. */
export function resolveHoldingBucket(holding, activeGoals = null) {
  if (earmarked(holding.goalId, activeGoals)) return 'goal';
  if (holding.bucket === 'emergency') return 'emergency';
  return 'long';
}

/**
 * Price per unit (minor units of the holding currency, may be fractional) for valuing a holding.
 * Metal-linked holdings use settings.metalPrices (quoted in settings.metalPricesCurrency, converted into the
 * holding currency at the rate of asOf); manual ones use the latest dated quote on or
 * before asOf, where the current price (holding.price on holding.priceDate) is one of the quotes,
 * so a back-dated history entry never overrides a newer current price. Else holding.price.
 * null when unknown.
 */
export function resolveHoldingPrice(holding, settings, asOf = END_OF_TIME) {
  const metal = PRICE_SOURCES[holding.priceSource]?.metal;
  if (metal) {
    const p = settings?.metalPrices?.[metal];
    if (p > 0) {
      // Stock rule: a value at asOf, so the metal price converts at the rate of asOf (END_OF_TIME: the latest rate).
      const converted = convertPrice(p, metalPricesCurrency(settings), itemCurrency(holding, settings), settings, asOf);
      if (converted != null && converted > 0) return converted;
    }
  }
  if (asOf !== END_OF_TIME) {
    let best = holding.priceDate && holding.priceDate <= asOf && holding.price > 0
      ? { date: holding.priceDate, price: holding.price } : null;
    for (const p of Array.isArray(holding.prices) ? holding.prices : []) {
      if (p.date <= asOf && p.price > 0 && (!best || p.date > best.date)) best = p;
    }
    if (best) return best.price;
  }
  return holding.price > 0 ? holding.price : null;
}

// Same-day order used by the ledger validator (schema.ledgerViolations): buys, then income, then sells.
const SAME_DAY_RANK = { buy: 0, profit: 1, sell: 2 };

/**
 * Positions per holding using the average-cost method.
 * Position = { holdingId, currency, quantity, costBasis, avgCost, realizedGain, realizedGainGross, income,
 *   invested, proceeds, price, value, valueBase, unrealizedGain, firstDate, lastDate, events }
 * Every figure is in the holding currency (`currency`) except valueBase = value in the base currency at the
 * rate of asOf (stock rule).
 * realizedGain is the net result of every sale; realizedGainGross adds up only the profitable
 * sales (a later loss never reduces it), for purification.
 * Trades of one day replay buys first, then income, then sells (like the ledger validator).
 * events: chronological cash flows for return math [{ date, amount }] (negative = money in).
 */
export function holdingPositions(state, asOf = END_OF_TIME) {
  return memoized(state, `holdingPositions|${asOf}`, () => positionsAt(state, asOf));
}

function positionsAt(state, asOf) {
  const out = {};
  const byHolding = new Map();
  for (const h of state.holdings || []) byHolding.set(h.id, []);
  // only the trades are sorted (chronologically, like sortTransactions on the whole list), not every transaction
  const trades = [];
  for (const tx of state.transactions || []) {
    if (tx.date > asOf) continue;
    if ((tx.type === 'buy' || tx.type === 'sell' || tx.type === 'profit') && byHolding.has(tx.holdingId)) trades.push(tx);
  }
  for (const tx of sortTransactions(trades)) byHolding.get(tx.holdingId).push(tx);
  // Stable sort: within one day and type the createdAt order is kept.
  for (const list of byHolding.values()) {
    list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : SAME_DAY_RANK[a.type] - SAME_DAY_RANK[b.type]));
  }
  for (const h of state.holdings || []) {
    let quantity = 0;
    let costBasis = 0;
    let realizedGain = 0;
    let realizedGainGross = 0;
    let income = 0;
    let invested = 0;
    let proceeds = 0;
    let firstDate = null;
    let lastDate = null;
    const events = [];
    const hasOpening = (h.openingQuantity > 0 || h.openingCost > 0) && (h.openingDate || '') <= asOf;
    if (hasOpening) {
      quantity = roundQty(h.openingQuantity || 0);
      costBasis = h.openingCost || 0;
      invested += costBasis;
      firstDate = h.openingDate;
      lastDate = h.openingDate;
      if (costBasis > 0) events.push({ date: h.openingDate, amount: -costBasis });
    }
    for (const tx of byHolding.get(h.id)) {
      if (!firstDate) firstDate = tx.date;
      lastDate = tx.date;
      if (tx.type === 'buy') {
        quantity = roundQty(quantity + (Number(tx.quantity) || 0));
        costBasis += tx.amount;
        invested += tx.amount;
        events.push({ date: tx.date, amount: -tx.amount });
      } else if (tx.type === 'sell') {
        const q = Number(tx.quantity) || 0;
        let costPortion;
        if (quantity <= 0) costPortion = 0;
        else if (q >= quantity - 1e-9) costPortion = costBasis;
        else costPortion = roundMinor((costBasis * q) / quantity);
        realizedGain += tx.amount - costPortion;
        realizedGainGross += Math.max(0, tx.amount - costPortion);
        costBasis -= costPortion;
        quantity = roundQty(Math.max(0, quantity - q));
        if (quantity === 0) costBasis = 0;
        proceeds += tx.amount;
        events.push({ date: tx.date, amount: tx.amount });
      } else if (tx.type === 'profit') {
        income += tx.amount;
        events.push({ date: tx.date, amount: tx.amount });
      }
    }
    const price = resolveHoldingPrice(h, state.settings, asOf);
    let value = 0;
    if (quantity > 0) value = price == null ? costBasis : roundMinor(quantity * price);
    const currency = itemCurrency(h, state.settings);
    out[h.id] = {
      holdingId: h.id,
      currency,
      quantity,
      costBasis,
      avgCost: quantity > 0 ? costBasis / quantity : 0,
      realizedGain,
      realizedGainGross,
      income,
      invested,
      proceeds,
      price,
      value,
      valueBase: toBase(value, currency, state.settings, asOf), // stock rule: at the rate of asOf
      unrealizedGain: value - costBasis,
      firstDate,
      lastDate,
      events,
    };
  }
  return out;
}

/**
 * Debt balances: principal = openingAmount + lend/borrow transactions,
 * repaid = repay_in/repay_out transactions, outstanding = principal - repaid. All in the debt `currency`.
 */
export function debtBalances(state, asOf = END_OF_TIME) {
  return memoized(state, `debtBalances|${asOf}`, () => debtBalancesAt(state, asOf));
}

function debtBalancesAt(state, asOf) {
  const out = {};
  for (const d of state.debts || []) {
    out[d.id] = {
      debtId: d.id,
      currency: itemCurrency(d, state.settings),
      principal: (d.date || '') <= asOf ? (d.openingAmount || 0) : 0,
      repaid: 0,
      outstanding: 0,
    };
  }
  for (const tx of state.transactions || []) {
    if (tx.date > asOf || !tx.debtId || !out[tx.debtId]) continue;
    if (tx.type === 'lend' || tx.type === 'borrow') out[tx.debtId].principal += tx.amount;
    else if (tx.type === 'repay_in' || tx.type === 'repay_out') out[tx.debtId].repaid += tx.amount;
  }
  for (const id of Object.keys(out)) out[id].outstanding = out[id].principal - out[id].repaid;
  return out;
}

/**
 * { cash, investments, receivables, liabilities, total, currency, byCurrency }.
 * The five totals are in the base currency (`currency`): stock rule, every balance, holding value and debt
 * outstanding is converted at the rate of asOf, item by item (so a total is the sum of the items' base values).
 * byCurrency = { [code]: { cash, investments, receivables, liabilities, total } } in native minor units of each
 * currency that has an account, holding or open debt (the base currency always; base first, then catalog order).
 * Because each item is rounded to the base currency on its own, converting a byCurrency total in one go can differ
 * from the base total by a minor unit per item: show `total` (and the other base figures) as the total, never a sum
 * of converted byCurrency rows.
 */
export function netWorth(state, asOf = END_OF_TIME) {
  return memoized(state, `netWorth|${asOf}`, () => netWorthAt(state, asOf));
}

function netWorthAt(state, asOf) {
  const settings = state.settings;
  const base = baseCurrency(settings);
  const bal = accountBalances(state, asOf);
  const pos = holdingPositions(state, asOf);
  const debts = debtBalances(state, asOf);
  const native = new Map(); // code -> { cash, investments, receivables, liabilities }
  const slot = (code) => {
    if (!native.has(code)) native.set(code, { cash: 0, investments: 0, receivables: 0, liabilities: 0 });
    return native.get(code);
  };
  slot(base);
  const currencies = accountCurrencies(state);
  let cash = 0;
  for (const id of Object.keys(bal)) {
    const code = currencies.get(id) || base;
    slot(code).cash += bal[id];
    cash += toBase(bal[id], code, settings, asOf);
  }
  let investments = 0;
  for (const id of Object.keys(pos)) {
    slot(pos[id].currency).investments += pos[id].value;
    investments += pos[id].valueBase;
  }
  let receivables = 0;
  let liabilities = 0;
  for (const d of state.debts || []) {
    if (d.closed) continue;
    const o = Math.max(0, debts[d.id]?.outstanding || 0);
    const code = debts[d.id]?.currency || itemCurrency(d, settings);
    const oBase = toBase(o, code, settings, asOf);
    if (d.direction === 'owed_to_me') { slot(code).receivables += o; receivables += oBase; } else { slot(code).liabilities += o; liabilities += oBase; }
  }
  const byCurrency = {};
  for (const code of [base, ...CURRENCY_CODES.filter((c) => c !== base && native.has(c))]) {
    const n = native.get(code);
    byCurrency[code] = { ...n, total: n.cash + n.investments + n.receivables - n.liabilities };
  }
  return {
    cash, investments, receivables, liabilities,
    total: cash + investments + receivables - liabilities,
    currency: base,
    byCurrency,
  };
}

/** Transaction types summarizeRange adds up (the others only count). */
const SUMMARY_TYPES = new Set(['income', 'profit', 'expense', 'zakat', 'charity']);

/** Report group of a transaction (see TX_TYPES.group). */
export function txGroup(tx) {
  return TX_TYPES[tx.type]?.group || 'other';
}

/**
 * Transactions grouped by the month of their date (Map 'YYYY-MM' -> list, each list in the order of `txs`), or null
 * when a date is not a string (then nothing is bucketed and callers scan the whole list, as before).
 */
function bucketByMonth(txs) {
  const byMonth = new Map();
  for (const tx of txs) {
    if (typeof tx.date !== 'string') return null;
    const key = tx.date.slice(0, 7);
    const list = byMonth.get(key);
    if (list) list.push(tx); else byMonth.set(key, [tx]);
  }
  return byMonth;
}

/**
 * The transactions a range can contain: when [from, to] lies within one month, that month's bucket (any string date
 * between two dates of one month starts with that month), else the whole list. A bucket keeps the order of the list,
 * so a summary adds up the same transactions in the same order.
 */
function rangeList(byMonth, all, from, to) {
  if (!byMonth || !isValidISO(from) || !isValidISO(to) || from.slice(0, 7) !== to.slice(0, 7)) return all;
  return byMonth.get(from.slice(0, 7)) || [];
}

/** The state's transactions by month, built once per derive pass (null outside one: summaries scan the list). */
function stateMonths(state) {
  if (!inMemo(state)) return null;
  return memoized(state, 'transactionsByMonth', () => bucketByMonth(state.transactions || []));
}

/**
 * Totals for a date range (inclusive), in the base currency (`currency`): flow rule, each transaction is
 * converted from its account currency at the rate of its own date.
 * - income excludes categories flagged `dispose` (riba interest to be given away) -> disposeIncome
 * - charity flagged `purification` is disposal, not your giving -> purification
 * totalIn = income + investIncome ; totalOut = expenses + zakat + charity ; net = totalIn - totalOut
 */
export function summarizeRange(state, from, to) {
  return summarizeList(state, rangeList(stateMonths(state), state.transactions || [], from, to), from, to);
}

/** summarizeRange over `txs` (the state's transactions or a part of them that holds every one in range). */
function summarizeList(state, txs, from, to) {
  const disposeCats = new Set((state.categories || []).filter((c) => c.dispose).map((c) => c.id));
  const currencies = accountCurrencies(state);
  const r = {
    from, to,
    currency: baseCurrency(state.settings),
    income: 0, investIncome: 0, disposeIncome: 0,
    expenses: 0, zakat: 0, charity: 0, purification: 0,
    byCategory: {}, incomeByCategory: {}, count: 0,
  };
  for (const tx of txs) {
    if (tx.date < from || tx.date > to) continue;
    r.count += 1;
    if (!SUMMARY_TYPES.has(tx.type)) continue;
    const amount = txAmountBase(state, tx, currencies); // flow rule: at the rate of the transaction's date
    switch (tx.type) {
      case 'income':
        if (disposeCats.has(tx.categoryId)) r.disposeIncome += amount;
        else {
          r.income += amount;
          const k = tx.categoryId || 'inc_other';
          r.incomeByCategory[k] = (r.incomeByCategory[k] || 0) + amount;
        }
        break;
      case 'profit': r.investIncome += amount; break;
      case 'expense': {
        r.expenses += amount;
        const k = tx.categoryId || 'exp_other';
        r.byCategory[k] = (r.byCategory[k] || 0) + amount;
        break;
      }
      case 'zakat': r.zakat += amount; break;
      case 'charity':
        if (tx.purification) r.purification += amount;
        else r.charity += amount;
        break;
      default: break;
    }
  }
  r.giving = r.zakat + r.charity;
  r.totalIn = r.income + r.investIncome;
  r.totalOut = r.expenses + r.zakat + r.charity;
  r.net = r.totalIn - r.totalOut;
  r.savingsRate = r.totalIn > 0 ? (r.net / r.totalIn) * 100 : 0;
  return r;
}

export function monthlySummary(state, key) {
  return { month: key, ...summarizeRange(state, monthStart(key), monthEnd(key)) };
}

/** Earliest date with any recorded activity (transaction), or null. */
export function firstActivityDate(state) {
  return memoized(state, 'firstActivityDate', () => earliestTxDate(state));
}

function earliestTxDate(state) {
  let first = null;
  for (const tx of state.transactions || []) if (!first || tx.date < first) first = tx.date;
  return first;
}

/**
 * The first day the ledger records anything: the earliest opening date of an account, holding or debt opened with
 * an amount, or of a transaction. '' when such an opening has no date (it counts from the start, like
 * accountBalances); null when nothing is recorded.
 */
export function firstRecordedDate(state) {
  return memoized(state, 'firstRecordedDate', () => earliestRecordedDate(state));
}

function earliestRecordedDate(state) {
  let first = null;
  const see = (date) => {
    const d = isValidISO(date) ? date : '';
    if (first === null || d < first) first = d;
  };
  for (const a of state?.accounts || []) if (a.openingBalance) see(a.openingDate);
  for (const h of state?.holdings || []) if (h.openingQuantity > 0 || h.openingCost > 0) see(h.openingDate);
  for (const d of state?.debts || []) if (d.openingAmount > 0) see(d.date);
  for (const tx of state?.transactions || []) if (isValidISO(tx.date)) see(tx.date);
  return first;
}

/**
 * Average monthly spending (expenses + regular charity; zakat excluded because it is yearly)
 * over the last N complete months before asOf's month, in the base currency (`currency`; flow rule: every
 * transaction converted at the rate of its own date; the estimate setting is already in the base currency).
 * Spending paid from goal money (the transaction carries a goalId, or its account is linked to a
 * goal) is a planned purchase from money already set aside, not living cost: it is left out.
 * A month counts only if it has at least one (regular) expense, and the very first tracked month is
 * skipped when tracking started after its 5th day (partial month).
 * When fewer than N months exist and an estimate is set, the larger of the two is used (safer).
 * With no usable month and no estimate, the current month is scaled to a full month once at least
 * 7 days of it have been tracked (counted from the first recorded activity); before that the
 * average is unknown ('none').
 * Returns { amount, monthsUsed, source: 'history'|'estimate'|'partial'|'none', months: [keys], currency }.
 */
export function averageMonthlyExpenses(state, asOf, months) {
  return memoized(state, `averageMonthlyExpenses|${asOf}|${months}`, () => averageExpensesAt(state, asOf, months));
}

function averageExpensesAt(state, asOf, months) {
  const window = Math.max(1, months || state.settings?.avgMonthsWindow || 3);
  const estimate = state.settings?.estimatedMonthlyExpenses || 0;
  const currency = baseCurrency(state.settings);
  const curKey = monthKey(asOf);
  const first = firstActivityDate(state);
  const goalAccounts = new Set((state.accounts || []).filter((a) => a.goalId).map((a) => a.id));
  // only the regular transactions count (accounts, categories and settings of the state for the conversion),
  // bucketed by month once so each month's summary reads only its own transactions
  const regular = (state.transactions || []).filter((tx) => !tx.goalId && !goalAccounts.has(tx.accountId));
  const byMonth = bucketByMonth(regular);
  const summary = (from, to) => summarizeList(state, rangeList(byMonth, regular, from, to), from, to);
  const spend = (s) => s.expenses + s.charity;
  const used = [];
  let total = 0;
  for (let i = 1; i <= window; i += 1) {
    const key = addMonthKey(curKey, -i);
    if (first && key === monthKey(first) && Number(first.slice(8, 10)) > 5) continue;
    const s = summary(monthStart(key), monthEnd(key));
    if (s.expenses <= 0) continue;
    used.push(key);
    total += spend(s);
  }
  if (used.length) {
    const avg = roundMinor(total / used.length);
    const amount = used.length < window && estimate > avg ? estimate : avg;
    return { amount, monthsUsed: used.length, source: 'history', months: used, currency };
  }
  if (estimate > 0) return { amount: estimate, monthsUsed: 0, source: 'estimate', months: [], currency };
  const cur = summary(monthStart(curKey), asOf);
  const start = first && first > monthStart(curKey) ? first : monthStart(curKey);
  const tracked = diffDays(start, asOf) + 1;
  if (cur.expenses > 0 && tracked >= 7) {
    const [y, m] = curKey.split('-').map(Number);
    return { amount: roundMinor((spend(cur) * daysInMonth(y, m)) / tracked), monthsUsed: 0, source: 'partial', months: [], currency };
  }
  return { amount: 0, monthsUsed: 0, source: 'none', months: [], currency };
}

/**
 * Filter + sort (newest first). filters: { from, to, types: [], accountId, categoryId,
 * holdingId, debtId, currency, search, minAmount, maxAmount }
 * currency: the currency of the transaction's account (a transfer also matches on its destination account, as
 * accountId does). minAmount / maxAmount are in the base currency and compare each transaction's base value
 * (flow rule: at the rate of its own date).
 */
export function filterTransactions(state, filters = {}) {
  const {
    from, to, types, accountId, categoryId, holdingId, debtId, currency, search, minAmount, maxAmount,
  } = filters;
  const typeSet = types && types.length ? new Set(types) : null;
  const cats = indexById(state.categories);
  const q = search ? String(search).trim().toLowerCase() : '';
  const currencies = accountCurrencies(state);
  const base = baseCurrency(state.settings);
  const curOf = (id) => currencies.get(id) || base;
  const res = (state.transactions || []).filter((tx) => {
    if (from && tx.date < from) return false;
    if (to && tx.date > to) return false;
    if (typeSet && !typeSet.has(tx.type)) return false;
    if (accountId && tx.accountId !== accountId && tx.toAccountId !== accountId) return false;
    if (categoryId && tx.categoryId !== categoryId) return false;
    if (holdingId && tx.holdingId !== holdingId) return false;
    if (debtId && tx.debtId !== debtId) return false;
    if (currency && curOf(tx.accountId) !== currency && !(tx.toAccountId && curOf(tx.toAccountId) === currency)) return false;
    if (minAmount != null || maxAmount != null) {
      const amountBase = txAmountBase(state, tx, currencies); // flow rule: at the rate of the transaction's date
      if (minAmount != null && amountBase < minAmount) return false;
      if (maxAmount != null && amountBase > maxAmount) return false;
    }
    if (q) {
      const hay = `${tx.note || ''} ${cats.get(tx.categoryId)?.name || ''} ${TX_TYPES[tx.type]?.label || ''} ${(tx.amount / 100)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortTransactions(res).reverse();
}
