// Portfolio analytics: per-holding returns (incl. XIRR), allocation by asset class and bucket,
// long-term drift against the target allocation, upcoming maturities and Sharia flags.
// Pure functions over the state; amounts in minor units, percentages as numbers (12.5 = 12.5%).
//
// Currencies (SPEC §13.4): each row keeps the ledger's native figures (in the holding currency, `currency`) and
// adds base-currency figures (`*Base`, base = settings.currency). A value is a stock: it converts at the rate of
// asOf. Buys, sells and profits are flows: each converts at the rate of its own date, so a base cost basis is what
// the units cost in base money when they were bought, and base gains include the currency effect. Totals,
// allocation by class and bucket, the long-term drift and rebalancing are all in the base currency.
import { ASSET_CLASSES, RISK_PROFILES } from '../core/constants.js';
import { baseCurrency, itemCurrency, toBase } from '../core/fx.js';
import { roundMinor, roundQty, percentOf } from '../core/money.js';
import { diffDays, isValidISO } from '../core/dates.js';
import { activeGoalIds, holdingPositions, resolveHoldingBucket, sortTransactions } from './ledger.js';
import { memoized } from './memo.js';

const DEFAULT_RISK_PROFILE = 'balanced';
const MATURITY_WINDOW_DAYS = 60;
const REBALANCE_THRESHOLD_PCT = 5;
const MIN_ANNUALIZE_DAYS = 30;
const PCT_EPSILON = 1e-9; // float noise allowance for threshold comparisons

const DAYS_PER_YEAR = 365;
const XIRR_MIN_RATE = -0.9999;
const XIRR_MAX_RATE = 10;
const NEWTON_MAX_ITER = 100;
const NEWTON_STEP_TOL = 1e-10;
const BISECT_MAX_ITER = 300;
const BISECT_TOL = 1e-12;
const ROOT_REL_TOL = 1e-7; // |NPV| must be this small relative to the gross flows

const CLASS_ORDER = Object.keys(ASSET_CLASSES);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const classKeyOf = (assetClass) => (own(ASSET_CLASSES, assetClass) ? assetClass : 'other');
const classRank = (assetClass) => CLASS_ORDER.indexOf(assetClass);
/** part / whole as a percentage (0 when whole <= 0); multiplying first keeps whole results exact. */
const pctOf = (part, whole) => (whole > 0 ? (part * 100) / whole : 0);

/** Only Sharia-compliant asset classes may appear in a recommended allocation (SPEC §11). */
function isRecommendable(assetClass) {
  return own(ASSET_CLASSES, assetClass) && ASSET_CLASSES[assetClass].status === 'compliant';
}

/** Keep compliant classes with positive finite weights and scale them to sum to 100. null if none. */
function normalizeAllocation(weights) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) return null;
  const entries = Object.entries(weights).filter(([cls, v]) => isRecommendable(cls) && isNum(v) && v > 0);
  const sum = entries.reduce((s, [, v]) => s + v, 0);
  if (!(sum > 0)) return null;
  const out = {};
  for (const [cls, v] of entries) out[cls] = (v * 100) / sum;
  return out;
}

/**
 * Target long-term allocation { [assetClass]: pct } summing to 100.
 * settings.customAllocation when it holds at least one positive weight on a compliant class
 * (unknown, non-compliant, negative or non-numeric entries are ignored), else the risk profile's.
 */
export function targetAllocation(settings) {
  const custom = normalizeAllocation(settings?.customAllocation);
  if (custom) return custom;
  const key = own(RISK_PROFILES, settings?.riskProfile) ? settings.riskProfile : DEFAULT_RISK_PROFILE;
  return normalizeAllocation(RISK_PROFILES[key].allocation) || {};
}

/**
 * Expected annual return (%): holding override, else the settings value, else the class default. A class with
 * fixedReturn (foreign currency: no return of its own) always has its class default; a settings value is ignored
 * (older copies saved 6 for it, and migrate keeps saved values).
 */
export function expectedReturnFor(assetClass, settings, holding) {
  if (holding && isNum(holding.expectedReturnPct)) return holding.expectedReturnPct;
  const cls = own(ASSET_CLASSES, assetClass) ? ASSET_CLASSES[assetClass] : null;
  const fromSettings = !cls?.fixedReturn && settings?.expectedReturns && own(settings.expectedReturns, assetClass)
    ? settings.expectedReturns[assetClass] : undefined;
  if (isNum(fromSettings)) return fromSettings;
  return cls && isNum(cls.expectedReturn) ? cls.expectedReturn : 0;
}

// ---------------------------------------------------------------------------
// XIRR
// ---------------------------------------------------------------------------

function newtonRate(npv, dnpv, guess) {
  let r = isNum(guess) && guess > -1 ? guess : 0.1;
  for (let i = 0; i < NEWTON_MAX_ITER; i += 1) {
    const f = npv(r);
    const d = dnpv(r);
    if (!isNum(f) || !isNum(d) || d === 0) return null;
    const next = r - f / d;
    if (!isNum(next) || next <= -1) return null;
    if (Math.abs(next - r) <= NEWTON_STEP_TOL) return next;
    r = next;
  }
  return null;
}

function bisectRate(npv, lo, hi) {
  let flo = npv(lo);
  const fhi = npv(hi);
  if (!isNum(flo) || !isNum(fhi)) return null;
  if (flo === 0) return lo;
  if (fhi === 0) return hi;
  if (Math.sign(flo) === Math.sign(fhi)) return null;
  let a = lo;
  let b = hi;
  for (let i = 0; i < BISECT_MAX_ITER; i += 1) {
    const mid = (a + b) / 2;
    const fm = npv(mid);
    if (!isNum(fm)) return null;
    if (fm === 0 || (b - a) / 2 < BISECT_TOL) return mid;
    if (Math.sign(fm) === Math.sign(flo)) { a = mid; flo = fm; } else { b = mid; }
  }
  return (a + b) / 2;
}

/**
 * Annualized internal rate of return for dated cash flows [{ date, amount }]
 * (negative = money put in). Time is measured in days / 365 from the earliest flow.
 * Newton-Raphson from `guess`, falling back to bisection on [-0.9999, 10].
 * Returns a fraction (0.153 = 15.3%), or null when the flows do not change sign, span less
 * than one day, or no rate solves NPV = 0. Entries with invalid dates or amounts are ignored.
 */
export function xirr(cashflows, guess = 0.1) {
  if (!Array.isArray(cashflows)) return null;
  const flows = cashflows.filter((f) => f && isValidISO(f.date) && isNum(f.amount) && f.amount !== 0);
  if (!flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null;
  let first = flows[0].date;
  let last = flows[0].date;
  for (const f of flows) {
    if (f.date < first) first = f.date;
    if (f.date > last) last = f.date;
  }
  if (diffDays(first, last) < 1) return null;
  const points = flows.map((f) => ({ t: diffDays(first, f.date) / DAYS_PER_YEAR, a: f.amount }));
  const gross = points.reduce((s, p) => s + Math.abs(p.a), 0);
  const npv = (r) => {
    let s = 0;
    for (const p of points) s += p.a / Math.pow(1 + r, p.t);
    return s;
  };
  const dnpv = (r) => {
    let s = 0;
    for (const p of points) s -= (p.t * p.a) / Math.pow(1 + r, p.t + 1);
    return s;
  };
  const r = newtonRate(npv, dnpv, guess);
  if (r !== null && Math.abs(npv(r)) <= gross * ROOT_REL_TOL) return r;
  return bisectRate(npv, XIRR_MIN_RATE, XIRR_MAX_RATE);
}

/** Position events plus the terminal market value at asOf (when > 0), for XIRR. */
function flowsWithTerminal(events, asOf, value) {
  const flows = (events || []).map((e) => ({ date: e.date, amount: e.amount }));
  if (value > 0) flows.push({ date: asOf, amount: value });
  return flows;
}

/**
 * XIRR as a percentage for display, or null. Periods shorter than MIN_ANNUALIZE_DAYS are not
 * annualized: a 1% move over two days would read as thousands of percent a year.
 */
function annualizedPct(flows) {
  const dates = flows.filter((f) => isValidISO(f.date)).map((f) => f.date).sort();
  if (dates.length < 2 || diffDays(dates[0], dates[dates.length - 1]) < MIN_ANNUALIZE_DAYS) return null;
  const rate = xirr(flows);
  if (rate === null) return null;
  // A flat position (value = cost) solves to ±1e-17 or so: report an exact 0, never a "-0%" or "+0%" sign.
  const pct = rate * 100;
  return Math.abs(pct) < 1e-6 ? 0 : pct;
}

// ---------------------------------------------------------------------------
// Base-currency figures
// ---------------------------------------------------------------------------

const TRADE_TYPES = new Set(['buy', 'sell', 'profit']);
// Same-day order of ledger.holdingPositions (and the ledger validator): buys, then profits, then sells.
const SAME_DAY_RANK = { buy: 0, profit: 1, sell: 2 };

/**
 * Trades (buy/sell/profit dated <= asOf) of the given holdings, in the order ledger.holdingPositions replays them:
 * Map holdingId -> trades.
 */
function tradesByHolding(state, asOf, holdingIds) {
  const out = new Map();
  if (!holdingIds.size) return out;
  for (const id of holdingIds) out.set(id, []);
  for (const tx of sortTransactions(state?.transactions || [])) {
    if (tx.date > asOf || !TRADE_TYPES.has(tx.type) || !out.has(tx.holdingId)) continue;
    out.get(tx.holdingId).push(tx);
  }
  // Stable sort: within one day and type the createdAt order is kept.
  for (const list of out.values()) {
    list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : SAME_DAY_RANK[a.type] - SAME_DAY_RANK[b.type]));
  }
  return out;
}

/** A holding in the base currency: its base figures are the ledger's own (no conversion, nothing to round). */
function nativeAsBase(position) {
  return {
    valueBase: isNum(position.valueBase) ? position.valueBase : position.value,
    costBasis: position.costBasis,
    invested: position.invested,
    realizedGain: position.realizedGain,
    income: position.income,
    events: position.events || [],
  };
}

/**
 * Base figures of a holding in another currency: the ledger's average-cost replay (ledger.holdingPositions, same
 * order and rounding) in base money, so a sale takes the same share of the base cost as of the native cost.
 */
function convertedFigures(holding, position, trades, settings, asOf, currency) {
  // Flow rule: the opening cost and every buy, sell and profit convert at the rate of their own date.
  const flowBase = (minor, date) => toBase(minor, currency, settings, date);
  let quantity = 0;
  let cost = 0;
  let realized = 0;
  let income = 0;
  let invested = 0;
  if ((holding.openingQuantity > 0 || holding.openingCost > 0) && (holding.openingDate || '') <= asOf) {
    quantity = roundQty(holding.openingQuantity || 0);
    cost = flowBase(holding.openingCost || 0, holding.openingDate);
    invested += cost;
  }
  for (const tx of trades) {
    const amount = flowBase(tx.amount, tx.date);
    const q = Number(tx.quantity) || 0;
    if (tx.type === 'buy') {
      quantity = roundQty(quantity + q);
      cost += amount;
      invested += amount;
    } else if (tx.type === 'sell') {
      let portion;
      if (quantity <= 0) portion = 0;
      else if (q >= quantity - 1e-9) portion = cost;
      else portion = roundMinor((cost * q) / quantity);
      realized += amount - portion;
      cost -= portion;
      quantity = roundQty(Math.max(0, quantity - q));
      if (quantity === 0) cost = 0;
    } else {
      income += amount;
    }
  }
  return {
    // Stock rule: the value converts at the rate of asOf (the ledger already did it).
    valueBase: isNum(position.valueBase) ? position.valueBase : toBase(position.value, currency, settings, asOf),
    costBasis: cost,
    invested,
    realizedGain: realized,
    income,
    events: (position.events || []).map((e) => ({ date: e.date, amount: flowBase(e.amount, e.date) })),
  };
}

// ---------------------------------------------------------------------------
// Portfolio
// ---------------------------------------------------------------------------

/** { item, eventsBase }: the portfolio row, and its cash flows in base money for the portfolio XIRR. */
function buildRow(holding, position, ctx) {
  const { settings, asOf, goals, base } = ctx;
  const assetClass = classKeyOf(holding.assetClass);
  const currency = position.currency || itemCurrency(holding, settings);
  const value = position.value;
  const costBasis = position.costBasis;
  const unrealizedGain = position.unrealizedGain;
  const totalReturn = unrealizedGain + position.realizedGain + position.income;
  const expectedReturnPct = expectedReturnFor(assetClass, settings, holding);
  const xirrPct = annualizedPct(flowsWithTerminal(position.events, asOf, value));
  const native = currency === base;
  const b = native
    ? nativeAsBase(position)
    : convertedFigures(holding, position, ctx.trades.get(holding.id) || [], settings, asOf, currency);
  const unrealizedGainBase = b.valueBase - b.costBasis;
  const totalReturnBase = unrealizedGainBase + b.realizedGain + b.income;
  const item = {
    holding,
    position,
    assetClass,
    value,
    costBasis,
    unrealizedGain,
    unrealizedPct: pctOf(unrealizedGain, costBasis),
    realizedGain: position.realizedGain,
    income: position.income,
    totalReturn,
    totalReturnPct: pctOf(totalReturn, position.invested),
    xirrPct,
    expectedReturnPct,
    expectedAnnualIncome: percentOf(value, expectedReturnPct),
    bucket: resolveHoldingBucket(holding, goals),
    cls: ASSET_CLASSES[assetClass],
    weightPct: 0, // filled once the total is known
    daysToMaturity: isValidISO(holding.maturityDate) ? diffDays(asOf, holding.maturityDate) : null,
    currency,
    valueBase: b.valueBase,
    costBasisBase: b.costBasis,
    investedBase: b.invested,
    unrealizedGainBase,
    realizedGainBase: b.realizedGain,
    incomeBase: b.income,
    totalReturnBase,
    totalReturnPctBase: pctOf(totalReturnBase, b.invested),
    // In base money the currency effect is part of the return (events at their own dates, value at asOf).
    xirrPctBase: native ? xirrPct : annualizedPct(flowsWithTerminal(b.events, asOf, b.valueBase)),
    expectedAnnualIncomeBase: percentOf(b.valueBase, expectedReturnPct),
  };
  return { item, eventsBase: b.events };
}

function sumBy(list, fn) {
  let s = 0;
  for (const x of list) s += fn(x);
  return s;
}

/** Portfolio totals in the base currency (`currency`). */
function computeTotals(rows, asOf, base) {
  const items = rows.map((r) => r.item);
  const value = sumBy(items, (it) => it.valueBase);
  const invested = sumBy(items, (it) => it.investedBase);
  const totalReturn = sumBy(items, (it) => it.totalReturnBase);
  const events = [];
  for (const r of rows) for (const e of r.eventsBase) events.push(e);
  return {
    value,
    costBasis: sumBy(items, (it) => it.costBasisBase),
    invested,
    unrealizedGain: sumBy(items, (it) => it.unrealizedGainBase),
    realizedGain: sumBy(items, (it) => it.realizedGainBase),
    income: sumBy(items, (it) => it.incomeBase),
    totalReturn,
    totalReturnPct: pctOf(totalReturn, invested),
    // Every event converted at its own date and the base value at asOf: the currency effect is part of the return.
    xirrPct: annualizedPct(flowsWithTerminal(events, asOf, value)),
    expectedAnnualIncome: sumBy(items, (it) => it.expectedAnnualIncomeBase),
    weightedExpectedReturnPct: value > 0 ? sumBy(items, (it) => it.valueBase * it.expectedReturnPct) / value : 0,
    currency: base,
  };
}

/** Value by asset class in the base currency (sorted desc). */
function computeByClass(items, totalValue) {
  const values = new Map();
  for (const it of items) {
    if (it.valueBase > 0) values.set(it.assetClass, (values.get(it.assetClass) || 0) + it.valueBase);
  }
  return [...values.entries()]
    .map(([assetClass, value]) => ({
      assetClass,
      label: ASSET_CLASSES[assetClass].short,
      color: ASSET_CLASSES[assetClass].color,
      value,
      pct: pctOf(value, totalValue),
    }))
    .sort((a, b) => b.value - a.value || classRank(a.assetClass) - classRank(b.assetClass));
}

/**
 * Long-term bucket vs the target allocation, in the base currency. It works on the same holdings as rebalancePlan
 * (SPEC §15.3.3), so the dashboard insight, the allocation plan, monthsToBand and the advice screen agree:
 * - non-compliant holdings are exits, not part of the allocation: left out of value, byClass and drift and listed in
 *   excluded.noncompliant [{ holdingId, name, assetClass, valueBase }];
 * - held classes outside the target allocation count in the total (they are part of the portfolio) but are never
 *   traded: their drift rows have inTarget false and never call for a rebalance; excluded.nonTarget lists them
 *   [{ assetClass, label, value, pct }] (pct of the long-term value).
 * drift.diffPct = currentPct - targetPct (negative = underweight);
 * drift.diffAmount = targetPct x longValue / 100 - currentValue (positive = amount to add to reach the target).
 * maxAbsDriftPct and needsRebalance look at the target classes only.
 */
function computeLongTerm(items, settings) {
  const longItems = items.filter((it) => it.bucket === 'long');
  const isExit = (it) => it.holding.shariaStatus === 'noncompliant';
  const kept = longItems.filter((it) => !isExit(it));
  const value = sumBy(kept, (it) => it.valueBase);
  const byClass = {};
  for (const it of kept) {
    if (it.position.quantity > 0) byClass[it.assetClass] = (byClass[it.assetClass] || 0) + it.valueBase;
  }
  const target = targetAllocation(settings);
  const classes = new Set([...Object.keys(target), ...Object.keys(byClass)]);
  const drift = [...classes].map((assetClass) => {
    const currentValue = byClass[assetClass] || 0;
    const currentPct = pctOf(currentValue, value);
    const targetPct = target[assetClass] || 0;
    return {
      assetClass,
      label: ASSET_CLASSES[assetClass].short,
      currentPct,
      targetPct,
      diffPct: currentPct - targetPct,
      diffAmount: roundMinor((targetPct * value) / 100 - currentValue),
      currentValue,
      inTarget: targetPct > 0,
    };
  }).sort((a, b) => b.targetPct - a.targetPct || b.currentPct - a.currentPct
    || classRank(a.assetClass) - classRank(b.assetClass));
  const maxAbsDriftPct = drift.reduce((m, d) => (d.inTarget ? Math.max(m, Math.abs(d.diffPct)) : m), 0);
  return {
    value,
    byClass,
    target,
    drift,
    maxAbsDriftPct,
    needsRebalance: maxAbsDriftPct > REBALANCE_THRESHOLD_PCT + PCT_EPSILON && value > 0,
    excluded: {
      noncompliant: longItems.filter((it) => isExit(it) && it.position.quantity > 0).map((it) => ({
        holdingId: it.holding.id, name: it.holding.name, assetClass: it.assetClass, valueBase: it.valueBase,
      })),
      nonTarget: drift.filter((d) => !d.inTarget && d.currentValue > 0).map((d) => ({
        assetClass: d.assetClass, label: d.label, value: d.currentValue, pct: d.currentPct,
      })),
    },
  };
}

/**
 * Held positions (quantity > 0) maturing within 60 days, or already matured; soonest first.
 * value is in the holding currency (`currency`), valueBase in the base currency.
 */
function computeMaturities(items) {
  return items
    .filter((it) => it.daysToMaturity !== null && it.position.quantity > 0
      && it.daysToMaturity <= MATURITY_WINDOW_DAYS)
    .map((it) => ({
      holding: it.holding,
      maturityDate: it.holding.maturityDate,
      daysLeft: it.daysToMaturity,
      value: it.value,
      currency: it.currency,
      valueBase: it.valueBase,
    }))
    .sort((a, b) => a.daysLeft - b.daysLeft || String(a.holding.name).localeCompare(String(b.holding.name), 'ar'));
}

/**
 * Portfolio view as of a date. Items: every holding that is not archived OR still has quantity > 0,
 * sorted by base value (largest first). noncompliant / review list the items still held (quantity > 0).
 * Rows keep native figures and add base ones; totals, byClass, byBucket, longTerm and weights are in the base
 * currency (`currency`).
 */
export function computePortfolio(state, asOf) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computePortfolio|${asOf}`, () => portfolioAt(state, asOf));
}

function portfolioAt(state, asOf) {
  const settings = state?.settings || {};
  const base = baseCurrency(settings);
  const positions = holdingPositions(state, asOf);
  const goals = activeGoalIds(state);
  const listed = [];
  (state?.holdings || []).forEach((holding, index) => {
    const position = positions[holding.id];
    if (!position) return;
    if (holding.archived && !(position.quantity > 0)) return;
    listed.push({ holding, position, index });
  });
  const foreign = new Set(listed
    .filter(({ holding, position }) => (position.currency || itemCurrency(holding, settings)) !== base)
    .map(({ holding }) => holding.id));
  const ctx = { settings, asOf, goals, base, trades: tradesByHolding(state, asOf, foreign) };
  const rows = listed.map(({ holding, position, index }) => ({ ...buildRow(holding, position, ctx), index }));
  rows.sort((a, b) => b.item.valueBase - a.item.valueBase || a.index - b.index);
  const items = rows.map((r) => r.item);

  const totals = computeTotals(rows, asOf, base);
  for (const it of items) it.weightPct = pctOf(it.valueBase, totals.value);

  const byBucket = { emergency: 0, goal: 0, long: 0 };
  for (const it of items) byBucket[it.bucket] += it.valueBase;

  const held = items.filter((it) => it.position.quantity > 0);
  return {
    currency: base,
    items,
    totals,
    byClass: computeByClass(items, totals.value),
    byBucket,
    longTerm: computeLongTerm(items, settings),
    maturities: computeMaturities(items),
    noncompliant: held.filter((it) => it.holding.shariaStatus === 'noncompliant'),
    review: held.filter((it) => it.holding.shariaStatus === 'review'),
  };
}
