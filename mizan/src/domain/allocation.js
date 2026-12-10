// The "وزّع فلوسك" engine (SPEC §6.10): turns idle money (or an amount the user types) into concrete,
// Sharia-compliant actions. Waterfall: emergency fund gap -> goals (priority order, split by horizon)
// -> long-term portfolio (cash-flow rebalancing toward the target allocation). Only compliant asset
// classes are ever recommended (SPEC §11); every amount is explainable from the inputs.
// Pure functions over the state; amounts in minor units, percentages as numbers (12.5 = 12.5%).
//
// Currencies (SPEC §13.4): the plan is in the base currency (settings.currency, `summary.currency`): the idle
// amount, the emergency gap, what each goal still needs and the long-term values are stocks, all valued at the
// rate of asOf. In idle mode each action says which accounts fund it, in their own currency (fromAccounts rows
// { accountId, currency, amount (native), amountBase }). With every account in the base currency nothing changes.
import {
  ASSET_CLASSES, DEFAULT_SETTINGS, EMERGENCY_ALLOCATION, HORIZONS, RISK_PROFILES,
} from '../core/constants.js';
import { CURRENCIES, isCurrencyCode } from '../core/currencies.js';
import { baseCurrency, convert, itemCurrency, toBase } from '../core/fx.js';
import {
  allocateProportional, floorToStep, formatMoney, formatNumber, percentOf, roundMinor,
} from '../core/money.js';
import { computeLiquidity } from './liquidity.js';
import { computePortfolio, expectedReturnFor, targetAllocation } from './portfolio.js';
import { computeGoals } from './goals.js';

const STEP_ORDER = { emergency: 0, goal: 1, long: 2 };
const CLASS_ORDER = Object.keys(ASSET_CLASSES);
const HORIZON_WORD = { short: 'قصير', medium: 'متوسط', long: 'طويل' };
const GOLD_PRICE_KEYS = ['gold24', 'gold21', 'gold18'];
const DEFAULT_PROFILE = 'balanced';

const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const digitsOf = (settings) => (settings?.digits === 'arab' ? 'arab' : 'latn');
const classRank = (cls) => CLASS_ORDER.indexOf(cls);
const isRecommendable = (cls) => own(ASSET_CLASSES, cls) && ASSET_CLASSES[cls].status === 'compliant';

/** A non-negative numeric setting, falling back to DEFAULT_SETTINGS when missing or invalid. */
function settingNumber(settings, key) {
  const v = settings?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTINGS[key];
}

// ---------------------------------------------------------------------------
// Splitting helpers
// ---------------------------------------------------------------------------

/** [[assetClass, weight]] for the compliant classes with a positive weight, in the object's order. */
function weightEntries(allocation) {
  return Object.entries(allocation || {}).filter(([cls, w]) => isRecommendable(cls) && Number(w) > 0);
}

/**
 * Long-term cash-flow rebalancing. With current long-bucket values V_c (all classes, including ones
 * outside the target) and target weights w_c: T = sum(V) + amount; deficit_c = max(0, w_c x T - V_c).
 * When the deficits cover the amount it is split in proportion to them (underweight classes are
 * filled first; overweight ones get nothing); otherwise each class gets its deficit and the rest is
 * spread by w_c. Integer parts always sum exactly to `amount` (largest-remainder rounding).
 * Returns { [assetClass]: minor } for every compliant target class (0 when it gets nothing).
 */
export function distributeLongTerm(amount, currentByClass, targetPct) {
  const total = Math.max(0, Math.floor(Number(amount) || 0));
  const entries = weightEntries(targetPct);
  const out = {};
  for (const [cls] of entries) out[cls] = 0;
  const wsum = entries.reduce((s, [, w]) => s + Number(w), 0);
  if (!total || !(wsum > 0)) return out;
  const current = currentByClass || {};
  const held = Object.values(current).reduce((s, v) => s + Math.max(0, Number(v) || 0), 0);
  const grandTotal = held + total;
  const deficits = entries.map(([cls, w]) => (
    Math.max(0, (Number(w) / wsum) * grandTotal - Math.max(0, Number(current[cls]) || 0))));
  const deficitSum = deficits.reduce((s, d) => s + d, 0);
  const weights = deficitSum >= total
    ? deficits
    : deficits.map((d, i) => d + ((total - deficitSum) * Number(entries[i][1])) / wsum);
  const parts = allocateProportional(total, weights);
  entries.forEach(([cls], i) => { out[cls] = parts[i]; });
  return out;
}

/** Push one raw action per class of `allocation` (exact split of `amount`); returns the amount used. */
function pushSplit(raw, base, amount, allocation) {
  const entries = weightEntries(allocation);
  if (!(amount > 0) || !entries.length) return 0;
  const parts = allocateProportional(amount, entries.map(([, w]) => Number(w)));
  let used = 0;
  entries.forEach(([assetClass], i) => {
    if (parts[i] > 0) {
      raw.push({ ...base, assetClass, amount: parts[i] });
      used += parts[i];
    }
  });
  return used;
}

// ---------------------------------------------------------------------------
// Waterfall
// ---------------------------------------------------------------------------

/**
 * What a goal still needs, in the base currency. computeGoals rows are in the goal's own currency; stock rule:
 * the remaining amount converts at the rate of asOf (a row's own remainingBase is used when it has one).
 */
function goalRemainingBase(g, settings, asOf) {
  if (Number.isFinite(g.remainingBase)) return g.remainingBase;
  const currency = isCurrencyCode(g.currency) ? g.currency : itemCurrency(g.goal, settings);
  return toBase(g.remaining, currency, settings, asOf);
}

function waterfall(state, asOf, available, liquidity, portfolio, longTarget) {
  const settings = state?.settings || {};
  const raw = [];
  let left = available;

  // 1. Emergency fund gap, kept liquid (EMERGENCY_ALLOCATION).
  left -= pushSplit(raw, { step: 'emergency' }, Math.min(liquidity.emergency.gap, left), EMERGENCY_ALLOCATION);

  // 2. Goals in computeGoals order (priority, then target date), split by horizon.
  for (const g of computeGoals(state, asOf)) {
    if (left <= 0) break;
    if (g.status === 'done' || !(g.goal.targetAmount > 0) || !(g.remaining > 0)) continue;
    const allocation = (g.horizon !== 'long' && HORIZONS[g.horizon]?.allocation) || longTarget;
    const base = { step: 'goal', goalId: g.goal.id, goalName: g.goal.name, horizon: g.horizon };
    left -= pushSplit(raw, base, Math.min(goalRemainingBase(g, settings, asOf), left), allocation);
  }

  // 3. Long-term: the rest, rebalancing toward the target allocation (computePortfolio values it in base).
  if (left > 0) {
    const parts = distributeLongTerm(left, portfolio.longTerm.byClass, longTarget);
    for (const [assetClass, amount] of Object.entries(parts)) {
      if (amount > 0) raw.push({ step: 'long', assetClass, amount });
    }
  }
  return raw;
}

/** Merge same (step, goalId, assetClass), keeping the first occurrence's position. */
function mergeActions(raw) {
  const merged = new Map();
  for (const a of raw) {
    const key = `${a.step}|${a.goalId || ''}|${a.assetClass}`;
    const prev = merged.get(key);
    if (prev) prev.amount += a.amount;
    else merged.set(key, { ...a });
  }
  return [...merged.values()];
}

const byAmountDesc = (a, b) => b.amount - a.amount || classRank(a.assetClass) - classRank(b.assetClass);

/**
 * Drop actions below `min` inside one group: the smallest goes to the largest remaining action of
 * the group (so several small parts can add up to one worthwhile action); a lone small action is
 * dropped and its amount becomes leftover. Returns the surviving actions, largest first.
 */
function consolidateGroup(group, min) {
  let list = group.filter((a) => a.amount > 0).sort(byAmountDesc);
  for (;;) {
    const small = list.filter((a) => a.amount < min);
    if (!small.length) break;
    const smallest = small[small.length - 1];
    const others = list.filter((a) => a !== smallest);
    if (!others.length) return [];
    others[0].amount += smallest.amount; // others is sorted: [0] is the largest
    list = others.sort(byAmountDesc);
  }
  return list;
}

/**
 * Merge, round each amount DOWN to the rounding step, then fold actions below the minimum into the
 * largest action of the same step. Goal money only moves within its own goal (never to another goal).
 */
function finalizeAmounts(raw, settings) {
  const step = Math.max(1, Math.floor(settingNumber(settings, 'roundingStep')));
  const min = settingNumber(settings, 'minActionAmount');
  const rounded = mergeActions(raw).map((a) => ({ ...a, amount: floorToStep(a.amount, step) }));
  const groups = new Map();
  for (const a of rounded) {
    const key = a.step === 'goal' ? `goal|${a.goalId}` : a.step;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const out = [];
  for (const group of groups.values()) out.push(...consolidateGroup(group, min));
  // Stable: groups keep waterfall order (emergency, goals in priority order, long-term).
  return out.sort((a, b) => STEP_ORDER[a.step] - STEP_ORDER[b.step]);
}

// ---------------------------------------------------------------------------
// Actions, sources, warnings
// ---------------------------------------------------------------------------

/** "6 شهور" / "شهر" / "شهرين" / "12 شهر" (light Egyptian, as used in the reasons). */
function monthsPhrase(n, digits) {
  if (n === 1) return 'شهر';
  if (n === 2) return 'شهرين';
  const num = formatNumber(n, { digits, decimals: 1 });
  return Number.isInteger(n) && n >= 11 ? `${num} شهر` : `${num} شهور`;
}

function sameAllocation(a, b) {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => own(b, k) && Math.abs(a[k] - b[k]) < 1e-9);
}

function longTermReason(settings, longTarget) {
  const profile = own(RISK_PROFILES, settings.riskProfile) ? settings.riskProfile : DEFAULT_PROFILE;
  if (!sameAllocation(longTarget, targetAllocation({ riskProfile: profile }))) {
    return 'استثمار طويل الأجل حسب توزيعك المخصص ويقرّبك من التوزيع المستهدف';
  }
  return `استثمار طويل الأجل حسب ملفك الاستثماري (${RISK_PROFILES[profile].label}) ويقرّبك من التوزيع المستهدف`;
}

function reasonFor(a, ctx) {
  if (a.step === 'emergency') {
    return `يكمّل صندوق الطوارئ (${monthsPhrase(ctx.emergencyMonths, ctx.digits)} مصاريف) في وعاء سائل بعائد حلال`;
  }
  if (a.step === 'goal') return `مخصص لهدف «${a.goalName}» — أفق ${HORIZON_WORD[a.horizon] || HORIZON_WORD.long}`;
  return ctx.longReason;
}

function buildAction(a, settings, ctx) {
  const cls = ASSET_CLASSES[a.assetClass];
  const expectedReturnPct = expectedReturnFor(a.assetClass, settings);
  const action = {
    id: a.step === 'goal' ? `goal:${a.goalId}:${a.assetClass}` : `${a.step}:${a.assetClass}`,
    step: a.step,
    assetClass: a.assetClass,
    label: cls.label,
    amount: a.amount,
  };
  if (a.step === 'goal') {
    action.goalId = a.goalId;
    action.goalName = a.goalName;
    action.horizon = a.horizon;
  }
  return Object.assign(action, {
    target: cls.asAccount ? 'account' : 'holding',
    fromAccounts: [],
    expectedReturnPct,
    expectedAnnualProfit: percentOf(a.amount, expectedReturnPct),
    expectedMonthlyProfit: roundMinor((a.amount * expectedReturnPct) / 1200),
    vehicles: cls.examples && cls.examples.length ? [...cls.examples] : [cls.label],
    conditions: [...(cls.conditions || [])],
    // the verified claims and sources behind each condition, aligned with `conditions` ([] for one that cites none)
    conditionClaimIds: alignedIds(cls.conditionClaimIds, cls.conditions),
    conditionSourceIds: alignedIds(cls.conditionSourceIds, cls.conditions),
    reason: reasonFor(a, ctx),
  });
}

/** One fresh list per condition from an asset class's per-condition ids ([] where it has none for a condition). */
function alignedIds(lists, conditions) {
  return (conditions || []).map((_, i) => (Array.isArray(lists?.[i]) ? [...lists[i]] : []));
}

/**
 * Idle mode: consume liquidity.idle.byAccount in order across the actions, in base terms. Each action gets rows
 * { accountId, currency, amount (native), amountBase } whose amountBase add up to its amount. The native amount
 * follows the base amount at the rate of asOf, worked out on the running total taken from the account so the
 * pieces never drift from its idle native amount and never go above it; the piece that empties a source takes
 * exactly what is left of it. A piece worth less than one minor unit of the account currency (native amount 0)
 * moves nothing and is not listed. That happens only when the account's minor unit is worth more than the base
 * one (riyals in an EGP plan), and the piece's base value, a few piasters at most, is then missing from the rows.
 */
function assignSources(actions, byAccount, ctx) {
  const queue = (byAccount || []).map((s) => ({
    accountId: s.accountId,
    currency: isCurrencyCode(s.currency) ? s.currency : ctx.base,
    base: Math.max(0, Number.isFinite(s.amountBase) ? s.amountBase : Number(s.amount) || 0),
    native: Math.max(0, Number(s.amount) || 0),
    takenBase: 0,
    takenNative: 0,
  }));
  let qi = 0;
  for (const action of actions) {
    let need = action.amount;
    while (need > 0 && qi < queue.length) {
      const src = queue[qi];
      const take = Math.min(need, src.base - src.takenBase);
      if (take > 0) {
        const takenBase = src.takenBase + take;
        const takenNative = takenBase >= src.base
          ? src.native
          // stock rule: the base amount converts back at the rate of asOf
          : Math.min(src.native, convert(takenBase, ctx.base, src.currency, ctx.settings, ctx.asOf));
        const amount = takenNative - src.takenNative;
        if (amount > 0) action.fromAccounts.push({ accountId: src.accountId, currency: src.currency, amount, amountBase: take });
        src.takenBase = takenBase;
        src.takenNative = takenNative;
        need -= take;
      }
      if (src.takenBase >= src.base) qi += 1;
    }
  }
}

function deficitWarning(mode, deficit, digits, currency) {
  const money = formatMoney(deficit, { digits, currency });
  return {
    code: 'deficit',
    message: mode === 'idle'
      ? `سيولتك مش مكفّية: ناقصك ${money} علشان تغطي مصاريفك لحد القبض الجاي والتزاماتك القريبة. غطّي العجز الأول، ومفيش فلوس مركونة نوزّعها دلوقتي.`
      : `خلي بالك: سيولتك ناقصة ${money} عن اللي محتاجه لمصاريفك والتزاماتك القريبة. الأحسن تسيب الجزء ده من المبلغ سائل قبل ما تستثمر الباقي.`,
  };
}

function needsEstimateWarning(mode) {
  const base = 'لسه مش عارفين متوسط مصاريفك الشهرية، فمش هنقدر نحدد السيولة اللي تكفيك ولا حجم صندوق الطوارئ المناسب.';
  const tail = mode === 'idle' ? ' ولحد ما نعرف، مش هنعتبر أي فلوس مركونة.' : '';
  return {
    code: 'needs_estimate',
    message: `${base}${tail} سجّل مصاريفك أو اكتب تقدير لمصاريف الشهر من الإعدادات.`,
  };
}

function noncompliantWarning(items, currency) {
  const names = items.map((it) => String(it.holding.name || '').trim() || ASSET_CLASSES[it.assetClass]?.label).join('، ');
  return {
    code: 'noncompliant_holdings',
    message: `عندك استثمارات غير متوافقة حسب قواعد ميزان (${names}): اخرج منها في أقرب فرصة وتخلّص من عوائدها المحرّمة، والخطة دي مش بتزوّد عليها ولا ${CURRENCIES[currency].short}.`,
  };
}

function metalPriceWarning(actions, settings) {
  const prices = settings.metalPrices || {};
  const has = (key) => Number(prices[key]) > 0;
  const needGold = actions.some((a) => a.assetClass === 'gold') && !GOLD_PRICE_KEYS.some(has);
  const needSilver = actions.some((a) => a.assetClass === 'silver') && !has('silver');
  if (!needGold && !needSilver) return null;
  let metal = 'الفضة';
  if (needGold && needSilver) metal = 'الذهب والفضة';
  else if (needGold) metal = 'الذهب';
  return {
    code: 'no_metal_price',
    message: `سعر ${metal} مش متسجّل: حدّث سعر الجرام من الإعدادات قبل ما تشتري، علشان تعرف المبلغ ده هيجيب كام جرام.`,
  };
}

function summarize(actions, available, currency) {
  let allocated = 0;
  let expectedAnnualProfit = 0;
  let expectedMonthlyProfit = 0;
  let weighted = 0;
  for (const a of actions) {
    allocated += a.amount;
    expectedAnnualProfit += a.expectedAnnualProfit;
    expectedMonthlyProfit += a.expectedMonthlyProfit;
    weighted += a.amount * a.expectedReturnPct;
  }
  return {
    allocated,
    leftover: available - allocated,
    expectedAnnualProfit,
    expectedMonthlyProfit,
    blendedReturnPct: allocated > 0 ? weighted / allocated : 0,
    currency,
  };
}

/**
 * Allocation plan (SPEC §6.10), in the base currency (summary.currency). mode 'idle' plans
 * liquidity.idle.amount and says which account each action is funded from (fromAccounts, native amounts
 * plus amountBase); mode 'manual' (options.amount given, minor units of the base currency) plans that
 * amount with no sources. In 'idle' mode a liquidity deficit blocks the plan (no actions + 'deficit' warning).
 * options.liquidity: a computeLiquidity(state, asOf) result to reuse (optional, avoids recomputing).
 * Amounts are rounded DOWN to settings.roundingStep; actions under settings.minActionAmount are folded
 * into the largest action of the same step (or left over); leftover = available - allocated.
 */
export function buildAllocationPlan(state, asOf, { amount = null, liquidity = null } = {}) {
  const settings = state?.settings || {};
  const base = baseCurrency(settings);
  const digits = digitsOf(settings);
  const liq = liquidity || computeLiquidity(state, asOf);
  const mode = amount === null || amount === undefined ? 'idle' : 'manual';
  const available = mode === 'manual' ? Math.max(0, roundMinor(Number(amount))) : liq.idle.amount;
  const portfolio = computePortfolio(state, asOf);
  const longTarget = targetAllocation(settings);

  const warnings = [];
  if (liq.deficit > 0) warnings.push(deficitWarning(mode, liq.deficit, digits, base));
  if (liq.needsEstimate) warnings.push(needsEstimateWarning(mode));
  if (portfolio.noncompliant.length) warnings.push(noncompliantWarning(portfolio.noncompliant, base));

  let actions = [];
  const blocked = mode === 'idle' && liq.deficit > 0;
  if (!blocked && available > 0) {
    const ctx = {
      digits,
      emergencyMonths: liq.emergency.targetMonths,
      longReason: longTermReason(settings, longTarget),
    };
    const amounts = finalizeAmounts(waterfall(state, asOf, available, liq, portfolio, longTarget), settings);
    actions = amounts.map((a) => buildAction(a, settings, ctx));
    if (mode === 'idle') assignSources(actions, liq.idle.byAccount, { base, settings, asOf });
  }
  const metal = metalPriceWarning(actions, settings);
  if (metal) warnings.push(metal);

  return {
    asOf,
    mode,
    available,
    actions,
    summary: summarize(actions, available, base),
    warnings,
    liquidity: liq,
  };
}
