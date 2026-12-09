// Portfolio analytics: per-holding returns (incl. XIRR), allocation by asset class and bucket,
// long-term drift against the target allocation, upcoming maturities and Sharia flags.
// Pure functions over the state; amounts in minor units, percentages as numbers (12.5 = 12.5%).
import { ASSET_CLASSES, RISK_PROFILES } from '../core/constants.js';
import { roundMinor, percentOf } from '../core/money.js';
import { diffDays, isValidISO } from '../core/dates.js';
import { activeGoalIds, holdingPositions, resolveHoldingBucket } from './ledger.js';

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

/** Expected annual return (%): holding override, else the settings value, else the class default. */
export function expectedReturnFor(assetClass, settings, holding) {
  if (holding && isNum(holding.expectedReturnPct)) return holding.expectedReturnPct;
  const fromSettings = settings?.expectedReturns && own(settings.expectedReturns, assetClass)
    ? settings.expectedReturns[assetClass] : undefined;
  if (isNum(fromSettings)) return fromSettings;
  const cls = own(ASSET_CLASSES, assetClass) ? ASSET_CLASSES[assetClass] : null;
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
  return rate === null ? null : rate * 100;
}

// ---------------------------------------------------------------------------
// Portfolio
// ---------------------------------------------------------------------------

function buildItem(holding, position, settings, asOf, goals) {
  const assetClass = classKeyOf(holding.assetClass);
  const value = position.value;
  const costBasis = position.costBasis;
  const unrealizedGain = position.unrealizedGain;
  const totalReturn = unrealizedGain + position.realizedGain + position.income;
  const expectedReturnPct = expectedReturnFor(assetClass, settings, holding);
  return {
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
    xirrPct: annualizedPct(flowsWithTerminal(position.events, asOf, value)),
    expectedReturnPct,
    expectedAnnualIncome: percentOf(value, expectedReturnPct),
    bucket: resolveHoldingBucket(holding, goals),
    cls: ASSET_CLASSES[assetClass],
    weightPct: 0, // filled once the total is known
    daysToMaturity: isValidISO(holding.maturityDate) ? diffDays(asOf, holding.maturityDate) : null,
  };
}

function sumBy(list, fn) {
  let s = 0;
  for (const x of list) s += fn(x);
  return s;
}

function computeTotals(items, asOf) {
  const value = sumBy(items, (it) => it.value);
  const invested = sumBy(items, (it) => it.position.invested);
  const totalReturn = sumBy(items, (it) => it.totalReturn);
  const events = [];
  for (const it of items) for (const e of it.position.events || []) events.push(e);
  return {
    value,
    costBasis: sumBy(items, (it) => it.costBasis),
    invested,
    unrealizedGain: sumBy(items, (it) => it.unrealizedGain),
    realizedGain: sumBy(items, (it) => it.realizedGain),
    income: sumBy(items, (it) => it.income),
    totalReturn,
    totalReturnPct: pctOf(totalReturn, invested),
    xirrPct: annualizedPct(flowsWithTerminal(events, asOf, value)),
    expectedAnnualIncome: sumBy(items, (it) => it.expectedAnnualIncome),
    weightedExpectedReturnPct: value > 0 ? sumBy(items, (it) => it.value * it.expectedReturnPct) / value : 0,
  };
}

function computeByClass(items, totalValue) {
  const values = new Map();
  for (const it of items) {
    if (it.value > 0) values.set(it.assetClass, (values.get(it.assetClass) || 0) + it.value);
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
 * Long-term bucket vs the target allocation.
 * drift.diffPct = currentPct - targetPct (negative = underweight);
 * drift.diffAmount = targetPct x longValue / 100 - currentValue (positive = amount to add to reach the target).
 */
function computeLongTerm(items, settings) {
  const longItems = items.filter((it) => it.bucket === 'long');
  const value = sumBy(longItems, (it) => it.value);
  const byClass = {};
  for (const it of longItems) {
    if (it.position.quantity > 0) byClass[it.assetClass] = (byClass[it.assetClass] || 0) + it.value;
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
    };
  }).sort((a, b) => b.targetPct - a.targetPct || b.currentPct - a.currentPct
    || classRank(a.assetClass) - classRank(b.assetClass));
  const maxAbsDriftPct = drift.reduce((m, d) => Math.max(m, Math.abs(d.diffPct)), 0);
  return {
    value,
    byClass,
    target,
    drift,
    maxAbsDriftPct,
    needsRebalance: maxAbsDriftPct > REBALANCE_THRESHOLD_PCT + PCT_EPSILON && value > 0,
  };
}

/** Held positions (quantity > 0) maturing within 60 days, or already matured; soonest first. */
function computeMaturities(items) {
  return items
    .filter((it) => it.daysToMaturity !== null && it.position.quantity > 0
      && it.daysToMaturity <= MATURITY_WINDOW_DAYS)
    .map((it) => ({
      holding: it.holding, maturityDate: it.holding.maturityDate, daysLeft: it.daysToMaturity, value: it.value,
    }))
    .sort((a, b) => a.daysLeft - b.daysLeft || String(a.holding.name).localeCompare(String(b.holding.name), 'ar'));
}

/**
 * Portfolio view as of a date. Items: every holding that is not archived OR still has quantity > 0,
 * sorted by value (largest first). noncompliant / review list the items still held (quantity > 0).
 */
export function computePortfolio(state, asOf) {
  const settings = state?.settings || {};
  const positions = holdingPositions(state, asOf);
  const goals = activeGoalIds(state);
  const rows = [];
  (state?.holdings || []).forEach((holding, index) => {
    const position = positions[holding.id];
    if (!position) return;
    if (holding.archived && !(position.quantity > 0)) return;
    rows.push({ item: buildItem(holding, position, settings, asOf, goals), index });
  });
  rows.sort((a, b) => b.item.value - a.item.value || a.index - b.index);
  const items = rows.map((r) => r.item);

  const totals = computeTotals(items, asOf);
  for (const it of items) it.weightPct = pctOf(it.value, totals.value);

  const byBucket = { emergency: 0, goal: 0, long: 0 };
  for (const it of items) byBucket[it.bucket] += it.value;

  const held = items.filter((it) => it.position.quantity > 0);
  return {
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
