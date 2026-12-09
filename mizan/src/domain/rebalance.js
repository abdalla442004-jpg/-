// Portfolio management (SPEC §15.3.3): a rebalancing plan for the long-term bucket, the monthly contribution
// suggestion and concentration checks. The band, limits and cap come from INVEST_DEFAULTS (Mizan's own defaults,
// provenance 'mizan_default'); only Sharia-compliant target classes are ever bought (§11), and a non-compliant
// holding is always listed as an exit (a Sharia rule, not a rebalancing sale).
//
// Currencies (SPEC §13): every amount here is in integer minor units of the base currency (settings.currency).
// Holding values are stocks, so they are read in base money at the rate of asOf (`valueBase`); a sale row also
// carries its native amount for the trade form. Pure functions: an explicit asOf, no Date, the state is never mutated.
import { ASSET_CLASSES, DEFAULT_SETTINGS } from '../core/constants.js';
import { floorToStep, formatMoney, formatNumber, percentOf, roundMinor } from '../core/money.js';
import { baseCurrency, convert, itemCurrency } from '../core/fx.js';
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { computePortfolio, expectedReturnFor, targetAllocation } from './portfolio.js';
import { buildAllocationPlan, distributeLongTerm } from './allocation.js';
import { computeLiquidity } from './liquidity.js';
import { computeGoals } from './goals.js';
import { cashflowSeries } from './reports.js';

const EPS = 1e-9;
const MAX_BAND_PCT = 50;
const CLASS_ORDER = Object.keys(ASSET_CLASSES);

const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const digitsOf = (settings) => (settings?.digits === 'arab' ? 'arab' : 'latn');
const classRank = (cls) => {
  const i = CLASS_ORDER.indexOf(cls);
  return i < 0 ? CLASS_ORDER.length : i;
};
const shortLabel = (cls) => (own(ASSET_CLASSES, cls) ? ASSET_CLASSES[cls].short : ASSET_CLASSES.other.short);
/** part / whole as a percentage (0 when whole <= 0); multiplying first keeps whole results exact. */
const pctOf = (part, whole) => (whole > 0 ? (part * 100) / whole : 0);
const sumValues = (obj) => Object.values(obj).reduce((s, v) => s + (Number(v) || 0), 0);
const isExit = (it) => it?.holding?.shariaStatus === 'noncompliant';
const byAmountDesc = (a, b) => b.amount - a.amount || classRank(a.assetClass) - classRank(b.assetClass);

/** A non-negative numeric setting, falling back to DEFAULT_SETTINGS (the same rule as allocation.js). */
function settingNumber(settings, key) {
  const v = settings?.[key];
  return isNum(v) && v >= 0 ? v : DEFAULT_SETTINGS[key];
}

/** Plan amounts are floored to this step (minor units, at least 1). */
function stepOf(settings) {
  return Math.max(1, Math.floor(settingNumber(settings, 'roundingStep')));
}

/** The option when it is a finite number with 0 < x ≤ 50, else the default band. */
function bandOf(bandPct) {
  return isNum(bandPct) && bandPct > 0 && bandPct <= MAX_BAND_PCT ? bandPct : INVEST_DEFAULTS.rebalanceBandPct;
}

/**
 * Base-currency value of a computePortfolio row (stock rule, rate of asOf): the row's valueBase (SPEC §13.4), else
 * the ledger position's, else the native value (data from before currencies existed is in the base currency).
 */
function baseValueOf(it) {
  if (isNum(it?.valueBase)) return it.valueBase;
  if (isNum(it?.position?.valueBase)) return it.position.valueBase;
  return isNum(it?.value) ? it.value : 0;
}

function sameAllocation(a, b) {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => own(b, k) && Math.abs(a[k] - b[k]) < EPS);
}

/** True when the target comes from settings.customAllocation rather than the risk profile. */
export function usesCustomAllocation(settings) {
  const s = settings || {};
  return !sameAllocation(targetAllocation(s), targetAllocation({ riskProfile: s.riskProfile }));
}

/** The settings key the target allocation comes from. */
function allocationKey(settings) {
  return usesCustomAllocation(settings) ? 'customAllocation' : 'riskProfile';
}

/** Long-bucket values by class in base money, from the portfolio rows (= portfolio.longTerm.byClass). */
function longByClass(portfolio) {
  const out = {};
  for (const it of portfolio?.items || []) {
    if (it.bucket !== 'long' || !(it.position?.quantity > 0)) continue;
    out[it.assetClass] = (out[it.assetClass] || 0) + baseValueOf(it);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

/** Rows: target classes first (by target % desc, ties in ASSET_CLASSES order), then held non-target classes. */
function driftRows(values, target, total) {
  const classes = new Set([...Object.keys(target), ...Object.keys(values).filter((c) => values[c] > 0)]);
  return [...classes].map((assetClass) => {
    const value = values[assetClass] || 0;
    const targetPct = target[assetClass] || 0;
    const currentPct = pctOf(value, total);
    return {
      assetClass, label: shortLabel(assetClass), value, currentPct, targetPct, diffPct: currentPct - targetPct,
      inTarget: targetPct > 0,
    };
  }).sort((a, b) => Number(b.inTarget) - Number(a.inTarget) || b.targetPct - a.targetPct
    || classRank(a.assetClass) - classRank(b.assetClass));
}

/**
 * Largest |drift| and the classes outside the band, over target classes only. With nothing held there is no
 * drift to correct (like portfolio.needsRebalance, which needs a value > 0): 0 and [].
 */
function bandStats(rows, band, total) {
  if (!(total > 0)) return { maxAbsDriftPct: 0, outside: [] };
  let maxAbsDriftPct = 0;
  const outside = [];
  for (const r of rows) {
    if (!r.inTarget) continue;
    const abs = Math.abs(r.diffPct);
    if (abs > maxAbsDriftPct) maxAbsDriftPct = abs;
    if (abs > band + EPS) outside.push(r.assetClass);
  }
  return { maxAbsDriftPct, outside };
}

/** Every target class within the band of its target, over the total of `values` (all classes). */
function withinBand(values, target, band) {
  const total = sumValues(values);
  if (!(total > 0)) return false;
  return Object.entries(target).every(([c, w]) => Math.abs(pctOf(values[c] || 0, total) - w) <= band + EPS);
}

// ---------------------------------------------------------------------------
// Rebalancing plan
// ---------------------------------------------------------------------------

function pctText(n, digits) {
  return formatNumber(n, { digits, decimals: 1 });
}

/**
 * Step 5: sell overweight target classes down to the target (never to the band edge), unlocked holdings only,
 * largest base value first (ties: state order).
 */
function planSells(ctx, G) {
  const { target, V, groups, band, step, min, settings, asOf, base, digits } = ctx;
  const sells = [];
  const skipped = [];
  const notes = [];
  if (!(G > 0)) return { sells, skipped, notes, total: 0 };
  for (const c of Object.keys(target)) {
    const w = target[c];
    const vc = V[c] || 0;
    if (!((vc * 100) / G - w > band + EPS)) continue;
    const label = shortLabel(c);
    const want = floorToStep(Math.floor(vc - (w * G) / 100), step);
    const sellable = (groups[c] || []).filter((x) => !x.locked);
    const sellableValue = sellable.reduce((s, x) => s + x.value, 0);
    const s = floorToStep(Math.min(want, sellableValue), step);
    const lockedNote = (amount) => ({
      code: 'locked_overweight', message: `جزء من ${label} مقفول ومش هينفع يتباع دلوقتي`, assetClass: c, amount,
    });
    if (s <= 0 || s < min) {
      skipped.push({ assetClass: c, amount: want, reason: sellableValue < want ? 'locked' : 'below_min' });
      if (sellableValue < want) notes.push(lockedNote(want));
      continue;
    }
    if (s < want) notes.push(lockedNote(want - s));
    const holdings = [];
    let left = s;
    for (const x of [...sellable].sort((a, b) => b.value - a.value || a.index - b.index)) {
      if (left <= 0) break;
      const amount = Math.min(left, x.value);
      if (!(amount > 0)) continue;
      const all = amount === x.value;
      holdings.push({
        holdingId: x.holdingId,
        name: x.name,
        amount,
        all,
        currency: x.currency,
        // the same amount in the holding's own currency (stock rule: rate of asOf), for the sell form
        nativeAmount: all ? x.nativeValue : convert(amount, base, x.currency, settings, asOf),
      });
      left -= amount;
    }
    sells.push({ assetClass: c, label, amount: s, holdings, reason: `يرجّع ${label} للمستهدف (${pctText(w, digits)}%)` });
  }
  return { sells, skipped, notes, total: sells.reduce((s, x) => s + x.amount, 0) };
}

/**
 * Step 6: invest the cash with cash-flow rebalancing (distributeLongTerm: underweight classes first, compliant
 * target classes only), floored to the step; buys below the minimum fold into the largest one, and a lone small
 * buy is dropped.
 */
function planBuys(ctx, cashTotal, Vp) {
  const { target, step, min, settings } = ctx;
  const parts = distributeLongTerm(cashTotal, Vp, target);
  let list = Object.entries(parts)
    .map(([assetClass, amount]) => ({ assetClass, amount: floorToStep(amount, step) }))
    .filter((b) => b.amount > 0)
    .sort(byAmountDesc);
  for (;;) {
    const small = list.filter((b) => b.amount < min);
    if (!small.length) break;
    const smallest = small[small.length - 1];
    const others = list.filter((b) => b !== smallest);
    if (!others.length) {
      list = [];
      break;
    }
    others[0].amount += smallest.amount; // sorted: [0] is the largest
    list = others.sort(byAmountDesc);
  }
  const totalVp = sumValues(Vp);
  return list.map((b) => {
    const label = shortLabel(b.assetClass);
    const under = pctOf(Vp[b.assetClass] || 0, totalVp) < (target[b.assetClass] || 0) - EPS;
    return {
      assetClass: b.assetClass,
      label,
      amount: b.amount,
      expectedReturnPct: expectedReturnFor(b.assetClass, settings),
      reason: under ? `${label} ناقص عن المستهدف` : 'حسب نسبة المستهدف',
    };
  });
}

/**
 * Exit figures of a non-compliant computePortfolio row sold in full (SPEC §15.3.3 step 2): its base value, the
 * capital that goes back into the plan and the gain to purify (Mizan purifies the whole gain). The cost-to-value
 * ratio is taken in the holding's own currency, so the exchange rate does not matter; the gain to purify is also
 * given in that currency (purification is owed in the currency it was earned in, SPEC §13.4).
 * → { value, capital, toPurify, nativeValue, currency, toPurifyNative }
 */
export function exitFigures(it, settings) {
  const value = baseValueOf(it);
  const nativeValue = isNum(it?.position?.value) ? it.position.value : (isNum(it?.value) ? it.value : 0);
  const currency = it?.position?.currency || it?.currency || itemCurrency(it?.holding, settings);
  const cost = Math.max(0, Number(it?.position?.costBasis ?? it?.costBasis) || 0);
  const ratio = nativeValue > 0 ? Math.min(1, cost / nativeValue) : 0;
  const capital = value > 0 ? roundMinor(value * ratio) : 0;
  return {
    value, capital, toPurify: value - capital, nativeValue, currency,
    toPurifyNative: nativeValue - roundMinor(nativeValue * ratio),
  };
}

/** Long-bucket rows held, split into exits (non-compliant) and the rest, with the per-class groups for sales. */
function universeOf(P, state, settings) {
  const index = new Map((state?.holdings || []).map((h, i) => [h.id, i]));
  const exits = [];
  const V = {};
  const groups = {};
  let review = false;
  for (const it of P?.items || []) {
    if (it.bucket !== 'long' || !(it.position?.quantity > 0)) continue;
    const locked = it.holding.liquidity === 'locked';
    if (isExit(it)) {
      const ex = exitFigures(it, settings);
      exits.push({
        holdingId: it.holding.id,
        name: it.holding.name,
        assetClass: it.assetClass,
        value: ex.value,
        capital: ex.capital,
        toPurify: ex.toPurify,
        locked,
        currency: ex.currency,
        toPurifyNative: ex.toPurifyNative,
      });
      continue;
    }
    const value = baseValueOf(it);
    const nativeValue = isNum(it.position?.value) ? it.position.value : (isNum(it.value) ? it.value : 0);
    const currency = it.position?.currency || it.currency || itemCurrency(it.holding, settings);
    if (it.holding.shariaStatus === 'review') review = true;
    V[it.assetClass] = (V[it.assetClass] || 0) + value;
    if (!groups[it.assetClass]) groups[it.assetClass] = [];
    groups[it.assetClass].push({
      holdingId: it.holding.id, name: it.holding.name, value, nativeValue, currency, locked,
      index: index.has(it.holding.id) ? index.get(it.holding.id) : Number.MAX_SAFE_INTEGER,
    });
  }
  return { exits, V, groups, review };
}

/**
 * Rebalancing plan for the long-term bucket (SPEC §15.3.3, 9 steps). Options: newMoney (minor units of the base
 * currency to invest now), allowSells (the user agrees to sell, only back to the target), bandPct (0 < x ≤ 50,
 * default INVEST_DEFAULTS.rebalanceBandPct), portfolio (a computePortfolio(state, asOf) result to reuse).
 * Goal and emergency holdings are ignored (the allocation plan's job); archived holdings still held count.
 */
export function rebalancePlan(state, asOf, { newMoney = 0, allowSells = false, bandPct, portfolio } = {}) {
  // 1. options
  const settings = state?.settings || {};
  const digits = digitsOf(settings);
  const band = bandOf(bandPct);
  const money = isNum(newMoney) ? Math.max(0, Math.floor(newMoney)) : 0;
  const sellsAllowed = allowSells === true;
  const base = baseCurrency(settings);
  const step = stepOf(settings);
  const min = settingNumber(settings, 'minActionAmount');
  const settingsUsed = ['roundingStep', 'minActionAmount', allocationKey(settings)];
  const P = portfolio || computePortfolio(state, asOf);
  const target = P?.longTerm?.target || targetAllocation(settings);
  const fmtMoney = (minor) => formatMoney(minor, { digits, currency: base });
  const notes = [];

  // 2. exits: every non-compliant long holding, sold in full; only the capital goes back into the plan
  const { exits, V, groups, review } = universeOf(P, state, settings);
  const fromExits = exits.reduce((s, x) => s + (x.locked ? 0 : x.capital), 0);
  const lockedExits = exits.filter((x) => x.locked);
  if (lockedExits.length) {
    notes.push({
      code: 'exit_locked', message: 'استثمار غير متوافق مقفول لحد ميعاد: اخرج منه أول ما يتاح',
      amount: lockedExits.reduce((s, x) => s + x.value, 0),
    });
  }

  // 3. the universe: other long holdings (review ones included); non-target classes are counted, never traded
  const sumV = sumValues(V);
  const nonTarget = Object.keys(V)
    .filter((c) => V[c] > 0 && !(target[c] > 0) && ASSET_CLASSES[c]?.status === 'compliant')
    .map((assetClass) => ({ assetClass, label: shortLabel(assetClass), value: V[assetClass], pct: pctOf(V[assetClass], sumV) }))
    .sort((a, b) => b.value - a.value || classRank(a.assetClass) - classRank(b.assetClass));
  if (nonTarget.length) {
    notes.push({
      code: 'non_target_class',
      message: `${nonTarget.map((x) => x.label).join(' و')} برا توزيعك المستهدف: ميزان مش بيشتري منها ولا بيبيع، ولو عايزها جزء من خطتك ضيفها في توزيع مخصص`,
      amount: nonTarget.reduce((s, x) => s + x.value, 0),
    });
  }
  if (review) notes.push({ code: 'review_holdings', message: 'فيه استثمارات تصنيفها «محتاج مراجعة»: افحصها' });

  // 4. drift before
  const beforeRows = driftRows(V, target, sumV);
  const beforeStats = bandStats(beforeRows, band, sumV);

  // 5. sells (run as a dry run without consent, only to tell 'needs_sells' from 'needs_cash')
  const ctx = { target, V, groups, band, step, min, settings, asOf, base, digits };
  const G = sumV + money + fromExits;
  const sellPlan = planSells(ctx, G);
  const sells = sellsAllowed ? sellPlan.sells : [];
  const skipped = sellsAllowed ? sellPlan.skipped : [];
  if (sellsAllowed) notes.push(...sellPlan.notes);
  const fromSells = sellsAllowed ? sellPlan.total : 0;

  // 6. buys
  const total = money + fromExits + fromSells;
  const Vp = { ...V };
  for (const s of sells) Vp[s.assetClass] -= s.amount;
  const buys = total > 0 ? planBuys(ctx, total, Vp) : [];
  if (total > 0 && !buys.length) notes.push({ code: 'below_min', message: `المبلغ أقل من أقل مبلغ للعملية (${fmtMoney(min)})`, amount: total });

  // 7. leftover and drift after (uninvested cash counts as part of the portfolio)
  const invested = buys.reduce((s, b) => s + b.amount, 0);
  const leftover = total - invested;
  const afterValues = { ...Vp };
  for (const b of buys) afterValues[b.assetClass] = (afterValues[b.assetClass] || 0) + b.amount;
  const afterTotal = sumValues(afterValues) + leftover;
  const afterRows = driftRows(afterValues, target, afterTotal);
  const afterStats = bandStats(afterRows, band, afterTotal);
  const afterWithin = afterTotal > 0 && afterStats.outside.length === 0;

  // 8. status
  const exitsValue = exits.reduce((s, x) => s + x.value, 0);
  const trades = buys.length > 0 || sells.length > 0 || exits.length > 0;
  let status;
  if (sumV === 0 && total === 0 && exitsValue === 0) status = 'empty';
  else if (trades) status = afterWithin ? 'plan' : 'partial';
  else if (sumV === 0) status = 'needs_cash'; // nothing held yet and the cash is below the minimum action
  else if (!beforeStats.outside.length) status = 'balanced';
  else if (!sellsAllowed && sellPlan.sells.length > 0) status = 'needs_sells';
  else status = 'needs_cash';

  return {
    asOf,
    currency: base,
    bandPct: band,
    allowSells: sellsAllowed,
    step,
    min,
    target,
    universe: { value: sumV, byClass: { ...V } },
    before: { drift: beforeRows, maxAbsDriftPct: beforeStats.maxAbsDriftPct, outsideBand: beforeStats.outside },
    nonTarget,
    exits,
    cash: { newMoney: money, fromExits, fromSells, total },
    sells,
    buys,
    skipped,
    leftover,
    after: { drift: afterRows, maxAbsDriftPct: afterStats.maxAbsDriftPct, withinBand: afterWithin },
    status,
    notes,
    provenance: 'mizan_default',
    defaultsUsed: ['rebalanceBandPct'],
    settingsUsed,
    sourceIds: [],
    claimIds: [],
  };
}

// ---------------------------------------------------------------------------
// Monthly contribution
// ---------------------------------------------------------------------------

/**
 * Suggested monthly amount: the mean net of the last complete months with income (the current month is partial),
 * else savingsTargetPct of the estimated income, else nothing. Flows: base money at each transaction's date.
 */
function suggestedMonthly(state, asOf, settings, step) {
  const lookback = INVEST_DEFAULTS.savingsLookbackMonths;
  const months = cashflowSeries(state, asOf, lookback + 1).slice(0, -1).filter((m) => m.income > 0);
  if (months.length) {
    const avgNet = roundMinor(months.reduce((s, m) => s + m.net, 0) / months.length);
    return { amount: floorToStep(Math.max(0, avgNet), step), source: 'savings', months: months.length, avgNet };
  }
  const income = settingNumber(settings, 'estimatedMonthlyIncome');
  if (income > 0) {
    const amount = floorToStep(percentOf(income, settingNumber(settings, 'savingsTargetPct')), step);
    return { amount, source: 'target', months: 0, avgNet: null };
  }
  return { amount: 0, source: 'none', months: 0, avgNet: null };
}

/** Active goals that still need a monthly amount; the total is in base money (stock rule: rate of asOf). */
function goalNeeds(state, asOf, settings) {
  const base = baseCurrency(settings);
  const items = [];
  let totalMonthlyRequired = 0;
  for (const g of computeGoals(state, asOf)) {
    if (!(g.monthlyRequired > 0)) continue;
    const currency = itemCurrency({ currency: g.currency ?? g.goal?.currency }, settings);
    const monthlyRequiredBase = isNum(g.monthlyRequiredBase)
      ? g.monthlyRequiredBase : convert(g.monthlyRequired, currency, base, settings, asOf);
    totalMonthlyRequired += monthlyRequiredBase;
    items.push({
      goalId: g.goal.id, name: g.goal.name, monthlyRequired: g.monthlyRequired, currency, monthlyRequiredBase,
      horizon: g.horizon, status: g.status,
    });
  }
  return { totalMonthlyRequired, items };
}

/** Months of investing `monthly` (raw distributeLongTerm parts, prices fixed) until every target class is in the band. */
function monthsToBandOf(start, target, monthly, band, cap) {
  if (!(sumValues(start) > 0)) return { months: null, monthly, reason: 'empty' };
  if (withinBand(start, target, band)) return { months: 0, monthly, reason: 'within' };
  if (!(monthly > 0)) return { months: null, monthly, reason: 'no_long_money' };
  const V = { ...start };
  for (let m = 1; m <= cap; m += 1) {
    const parts = distributeLongTerm(monthly, V, target);
    for (const [c, a] of Object.entries(parts)) V[c] = (V[c] || 0) + a;
    if (withinBand(V, target, band)) return { months: m, monthly, reason: 'simulated' };
  }
  return { months: null, monthly, reason: 'over_cap' };
}

/**
 * Monthly contribution (SPEC §15.3.3): the suggested amount, its allocation plan (manual mode: emergency gap,
 * goals, then long term), the goals' monthly needs and how many months of it bring the portfolio into the band.
 * Options: amount (minor units; default the suggestion), liquidity and portfolio results to reuse.
 */
export function contributionPlan(state, asOf, { amount, liquidity, portfolio } = {}) {
  const settings = state?.settings || {};
  const step = stepOf(settings);
  const P = portfolio || computePortfolio(state, asOf);
  const liq = liquidity || computeLiquidity(state, asOf);
  const suggested = suggestedMonthly(state, asOf, settings, step);
  const chosen = isNum(amount) ? Math.max(0, Math.floor(amount)) : suggested.amount;
  const plan = chosen > 0 ? buildAllocationPlan(state, asOf, { amount: chosen, liquidity: liq }) : null;
  const byStep = { emergency: 0, goal: 0, long: 0 };
  for (const a of plan?.actions || []) if (own(byStep, a.step)) byStep[a.step] += a.amount;
  const longTermSplit = (plan?.actions || [])
    .filter((a) => a.step === 'long')
    .map((a) => ({ assetClass: a.assetClass, label: shortLabel(a.assetClass), amount: a.amount }));
  const target = P?.longTerm?.target || targetAllocation(settings);
  const startByClass = P?.longTerm?.byClass && typeof P.longTerm.byClass === 'object' ? P.longTerm.byClass : longByClass(P);
  const monthsToBand = monthsToBandOf(startByClass, target, byStep.long, INVEST_DEFAULTS.rebalanceBandPct,
    INVEST_DEFAULTS.monthsToBandCap);

  const settingsUsed = ['roundingStep', 'minActionAmount', 'emergencyMonths', allocationKey(settings)];
  if (suggested.source === 'target') settingsUsed.push('estimatedMonthlyIncome', 'savingsTargetPct');
  return {
    asOf,
    currency: baseCurrency(settings),
    suggested,
    amount: chosen,
    plan,
    byStep,
    longTermSplit,
    goals: goalNeeds(state, asOf, settings),
    monthsToBand,
    provenance: suggested.source === 'savings' ? 'data' : 'mizan_default',
    settingsUsed,
    defaultsUsed: ['savingsLookbackMonths', 'monthsToBandCap', 'rebalanceBandPct'],
    sourceIds: [],
    claimIds: [],
  };
}

// ---------------------------------------------------------------------------
// Concentration
// ---------------------------------------------------------------------------

/**
 * Concentration checks over every held investment (any bucket, any Sharia status in the total): one company above
 * singleHoldingMaxPct, one volatile class above max(volatileClassMaxPct, target + band), and, with a custom
 * allocation, volatile target classes above volatileClassMaxPct. Non-compliant holdings are advised as exits and are
 * not listed again. Small portfolios (< 20 × minActionAmount) get 'info' items only.
 */
export function concentrationChecks(state, asOf, { portfolio, bandPct } = {}) {
  const settings = state?.settings || {};
  const band = bandOf(bandPct);
  const P = portfolio || computePortfolio(state, asOf);
  const target = P?.longTerm?.target || targetAllocation(settings);
  const holdingPct = INVEST_DEFAULTS.singleHoldingMaxPct;
  const classPct = INVEST_DEFAULTS.volatileClassMaxPct;
  const riskMin = INVEST_DEFAULTS.volatileRiskMin;
  const held = (P?.items || []).filter((it) => it.position?.quantity > 0);
  const total = held.reduce((s, it) => s + baseValueOf(it), 0);
  const min = settingNumber(settings, 'minActionAmount');
  const severity = total < INVEST_DEFAULTS.concentrationMinTotalMultiple * min ? 'info' : 'warn';

  const items = [];
  if (total > 0) {
    const listedHoldings = new Set();
    for (const it of held) {
      if (!INVEST_DEFAULTS.singleHoldingClasses.includes(it.assetClass) || isExit(it)) continue;
      const value = baseValueOf(it);
      const pct = pctOf(value, total);
      if (pct > holdingPct + EPS) {
        listedHoldings.add(it.holding.id);
        items.push({ kind: 'holding', id: it.holding.id, label: it.holding.name, value, pct, limitPct: holdingPct, severity });
      }
    }
    const byClass = new Map();
    for (const it of held) {
      if (isExit(it) || !(ASSET_CLASSES[it.assetClass]?.risk >= riskMin)) continue;
      const entry = byClass.get(it.assetClass) || { value: 0, ids: [] };
      entry.value += baseValueOf(it);
      entry.ids.push(it.holding.id);
      byClass.set(it.assetClass, entry);
    }
    for (const [assetClass, entry] of byClass) {
      if (entry.ids.length === 1 && listedHoldings.has(entry.ids[0])) continue; // already a holding item
      const limitPct = Math.max(classPct, (target[assetClass] || 0) + band);
      const pct = pctOf(entry.value, total);
      if (pct > limitPct + EPS) {
        items.push({ kind: 'class', id: assetClass, label: shortLabel(assetClass), value: entry.value, pct, limitPct, severity });
      }
    }
  }
  items.sort((a, b) => b.pct - a.pct || (a.kind === b.kind ? 0 : a.kind === 'class' ? -1 : 1)
    || String(a.id).localeCompare(String(b.id)));

  const custom = usesCustomAllocation(settings);
  const targetWarnings = custom
    ? Object.entries(target)
      .filter(([c, pct]) => ASSET_CLASSES[c]?.risk >= riskMin && pct > classPct + EPS)
      .map(([assetClass, targetPct]) => ({ assetClass, label: shortLabel(assetClass), targetPct }))
      .sort((a, b) => b.targetPct - a.targetPct || classRank(a.assetClass) - classRank(b.assetClass))
    : [];

  return {
    currency: baseCurrency(settings),
    total,
    limits: { holdingPct, classPct },
    items,
    targetWarnings,
    ok: items.length === 0,
    provenance: 'mizan_default',
    defaultsUsed: ['singleHoldingMaxPct', 'singleHoldingClasses', 'volatileRiskMin', 'volatileClassMaxPct',
      'concentrationMinTotalMultiple', 'rebalanceBandPct'],
    settingsUsed: ['minActionAmount', custom ? 'customAllocation' : 'riskProfile'],
    sourceIds: [],
    claimIds: [],
  };
}
