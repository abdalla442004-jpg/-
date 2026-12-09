// Ledger: the single source of truth for every derived number.
// Pure functions over the state. `asOf` (ISO date, inclusive) ignores anything dated later.

import { TX_TYPES, PRICE_SOURCES } from '../core/constants.js';
import { roundMinor, roundQty } from '../core/money.js';
import {
  monthKey, monthStart, monthEnd, addMonthKey, daysInMonth, diffDays,
} from '../core/dates.js';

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

/** Cash effect of one transaction: [{ accountId, delta }] (delta in minor units). */
export function txAccountDeltas(tx) {
  const def = TX_TYPES[tx.type];
  if (!def) return [];
  const amt = Number(tx.amount) || 0;
  switch (def.flow) {
    case 'in': return [{ accountId: tx.accountId, delta: amt }];
    case 'out': return [{ accountId: tx.accountId, delta: -amt }];
    case 'move': return [{ accountId: tx.accountId, delta: -amt }, { accountId: tx.toAccountId, delta: amt }];
    case 'signed': return [{ accountId: tx.accountId, delta: tx.direction === 'out' ? -amt : amt }];
    default: return [];
  }
}

/** { [accountId]: balance } as of a date (inclusive). Includes archived accounts. */
export function accountBalances(state, asOf = END_OF_TIME) {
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
 * Price per unit (minor units, may be fractional) for valuing a holding.
 * Metal-linked holdings use settings.metalPrices; manual ones use the latest dated quote on or
 * before asOf, where the current price (holding.price on holding.priceDate) is one of the quotes,
 * so a back-dated history entry never overrides a newer current price. Else holding.price.
 * null when unknown.
 */
export function resolveHoldingPrice(holding, settings, asOf = END_OF_TIME) {
  const metal = PRICE_SOURCES[holding.priceSource]?.metal;
  if (metal) {
    const p = settings?.metalPrices?.[metal];
    if (p > 0) return p;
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
 * Position = { holdingId, quantity, costBasis, avgCost, realizedGain, realizedGainGross, income,
 *   invested, proceeds, price, value, unrealizedGain, firstDate, lastDate, events }
 * realizedGain is the net result of every sale; realizedGainGross adds up only the profitable
 * sales (a later loss never reduces it), for purification.
 * Trades of one day replay buys first, then income, then sells (like the ledger validator).
 * events: chronological cash flows for return math [{ date, amount }] (negative = money in).
 */
export function holdingPositions(state, asOf = END_OF_TIME) {
  const out = {};
  const byHolding = new Map();
  for (const h of state.holdings || []) byHolding.set(h.id, []);
  for (const tx of sortTransactions(state.transactions || [])) {
    if (tx.date > asOf) continue;
    if ((tx.type === 'buy' || tx.type === 'sell' || tx.type === 'profit') && byHolding.has(tx.holdingId)) {
      byHolding.get(tx.holdingId).push(tx);
    }
  }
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
    out[h.id] = {
      holdingId: h.id,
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
 * repaid = repay_in/repay_out transactions, outstanding = principal - repaid.
 */
export function debtBalances(state, asOf = END_OF_TIME) {
  const out = {};
  for (const d of state.debts || []) {
    out[d.id] = { debtId: d.id, principal: (d.date || '') <= asOf ? (d.openingAmount || 0) : 0, repaid: 0, outstanding: 0 };
  }
  for (const tx of state.transactions || []) {
    if (tx.date > asOf || !tx.debtId || !out[tx.debtId]) continue;
    if (tx.type === 'lend' || tx.type === 'borrow') out[tx.debtId].principal += tx.amount;
    else if (tx.type === 'repay_in' || tx.type === 'repay_out') out[tx.debtId].repaid += tx.amount;
  }
  for (const id of Object.keys(out)) out[id].outstanding = out[id].principal - out[id].repaid;
  return out;
}

/** { cash, investments, receivables, liabilities, total } */
export function netWorth(state, asOf = END_OF_TIME) {
  const bal = accountBalances(state, asOf);
  const pos = holdingPositions(state, asOf);
  const debts = debtBalances(state, asOf);
  let cash = 0;
  for (const id of Object.keys(bal)) cash += bal[id];
  let investments = 0;
  for (const id of Object.keys(pos)) investments += pos[id].value;
  let receivables = 0;
  let liabilities = 0;
  for (const d of state.debts || []) {
    if (d.closed) continue;
    const o = Math.max(0, debts[d.id]?.outstanding || 0);
    if (d.direction === 'owed_to_me') receivables += o;
    else liabilities += o;
  }
  return { cash, investments, receivables, liabilities, total: cash + investments + receivables - liabilities };
}

/** Report group of a transaction (see TX_TYPES.group). */
export function txGroup(tx) {
  return TX_TYPES[tx.type]?.group || 'other';
}

/**
 * Totals for a date range (inclusive).
 * - income excludes categories flagged `dispose` (riba interest to be given away) -> disposeIncome
 * - charity flagged `purification` is disposal, not your giving -> purification
 * totalIn = income + investIncome ; totalOut = expenses + zakat + charity ; net = totalIn - totalOut
 */
export function summarizeRange(state, from, to) {
  const disposeCats = new Set((state.categories || []).filter((c) => c.dispose).map((c) => c.id));
  const r = {
    from, to,
    income: 0, investIncome: 0, disposeIncome: 0,
    expenses: 0, zakat: 0, charity: 0, purification: 0,
    byCategory: {}, incomeByCategory: {}, count: 0,
  };
  for (const tx of state.transactions || []) {
    if (tx.date < from || tx.date > to) continue;
    r.count += 1;
    switch (tx.type) {
      case 'income':
        if (disposeCats.has(tx.categoryId)) r.disposeIncome += tx.amount;
        else {
          r.income += tx.amount;
          const k = tx.categoryId || 'inc_other';
          r.incomeByCategory[k] = (r.incomeByCategory[k] || 0) + tx.amount;
        }
        break;
      case 'profit': r.investIncome += tx.amount; break;
      case 'expense': {
        r.expenses += tx.amount;
        const k = tx.categoryId || 'exp_other';
        r.byCategory[k] = (r.byCategory[k] || 0) + tx.amount;
        break;
      }
      case 'zakat': r.zakat += tx.amount; break;
      case 'charity':
        if (tx.purification) r.purification += tx.amount;
        else r.charity += tx.amount;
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
  let first = null;
  for (const tx of state.transactions || []) if (!first || tx.date < first) first = tx.date;
  return first;
}

/**
 * Average monthly spending (expenses + regular charity; zakat excluded because it is yearly)
 * over the last N complete months before asOf's month.
 * Spending paid from goal money (the transaction carries a goalId, or its account is linked to a
 * goal) is a planned purchase from money already set aside, not living cost: it is left out.
 * A month counts only if it has at least one (regular) expense, and the very first tracked month is
 * skipped when tracking started after its 5th day (partial month).
 * When fewer than N months exist and an estimate is set, the larger of the two is used (safer).
 * With no usable month and no estimate, the current month is scaled to a full month once at least
 * 7 days of it have been tracked (counted from the first recorded activity); before that the
 * average is unknown ('none').
 * Returns { amount, monthsUsed, source: 'history'|'estimate'|'partial'|'none', months: [keys] }.
 */
export function averageMonthlyExpenses(state, asOf, months) {
  const window = Math.max(1, months || state.settings?.avgMonthsWindow || 3);
  const estimate = state.settings?.estimatedMonthlyExpenses || 0;
  const curKey = monthKey(asOf);
  const first = firstActivityDate(state);
  const goalAccounts = new Set((state.accounts || []).filter((a) => a.goalId).map((a) => a.id));
  const regular = {
    categories: state.categories,
    transactions: (state.transactions || []).filter((tx) => !tx.goalId && !goalAccounts.has(tx.accountId)),
  };
  const spend = (s) => s.expenses + s.charity;
  const used = [];
  let total = 0;
  for (let i = 1; i <= window; i += 1) {
    const key = addMonthKey(curKey, -i);
    if (first && key === monthKey(first) && Number(first.slice(8, 10)) > 5) continue;
    const s = summarizeRange(regular, monthStart(key), monthEnd(key));
    if (s.expenses <= 0) continue;
    used.push(key);
    total += spend(s);
  }
  if (used.length) {
    const avg = roundMinor(total / used.length);
    const amount = used.length < window && estimate > avg ? estimate : avg;
    return { amount, monthsUsed: used.length, source: 'history', months: used };
  }
  if (estimate > 0) return { amount: estimate, monthsUsed: 0, source: 'estimate', months: [] };
  const cur = summarizeRange(regular, monthStart(curKey), asOf);
  const start = first && first > monthStart(curKey) ? first : monthStart(curKey);
  const tracked = diffDays(start, asOf) + 1;
  if (cur.expenses > 0 && tracked >= 7) {
    const [y, m] = curKey.split('-').map(Number);
    return { amount: roundMinor((spend(cur) * daysInMonth(y, m)) / tracked), monthsUsed: 0, source: 'partial', months: [] };
  }
  return { amount: 0, monthsUsed: 0, source: 'none', months: [] };
}

/**
 * Filter + sort (newest first). filters: { from, to, types: [], accountId, categoryId,
 * holdingId, debtId, search, minAmount, maxAmount }
 */
export function filterTransactions(state, filters = {}) {
  const {
    from, to, types, accountId, categoryId, holdingId, debtId, search, minAmount, maxAmount,
  } = filters;
  const typeSet = types && types.length ? new Set(types) : null;
  const cats = indexById(state.categories);
  const q = search ? String(search).trim().toLowerCase() : '';
  const res = (state.transactions || []).filter((tx) => {
    if (from && tx.date < from) return false;
    if (to && tx.date > to) return false;
    if (typeSet && !typeSet.has(tx.type)) return false;
    if (accountId && tx.accountId !== accountId && tx.toAccountId !== accountId) return false;
    if (categoryId && tx.categoryId !== categoryId) return false;
    if (holdingId && tx.holdingId !== holdingId) return false;
    if (debtId && tx.debtId !== debtId) return false;
    if (minAmount != null && tx.amount < minAmount) return false;
    if (maxAmount != null && tx.amount > maxAmount) return false;
    if (q) {
      const hay = `${tx.note || ''} ${cats.get(tx.categoryId)?.name || ''} ${TX_TYPES[tx.type]?.label || ''} ${(tx.amount / 100)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortTransactions(res).reverse();
}
