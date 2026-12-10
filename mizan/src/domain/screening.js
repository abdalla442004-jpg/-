// Stock screen and purification calculator (SPEC §15.3.2). The thresholds are commonly cited ratios that Mizan
// uses as its own defaults (INVEST_DEFAULTS.screen, provenance 'mizan_default'); screening methods differ in
// their ratios and denominators, and the result is never a fatwa. Pure functions, no Date.
//
// Company figures are plain numbers in any one unit (pounds, millions…), not minor units. The purification
// calculator works in integer minor units of the holding's own currency (purification stays in the currency the
// money was earned in, SPEC §13.4).
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { percentOf } from '../core/money.js';
import { screenCitations } from '../core/adviceSources.js';

const EPS = 1e-9;
const INVALID_NUMBER = 'رقم غير صحيح';
const INVALID_CHOICE = 'اختيار غير صحيح';
const INVALID_PCT = 'النسبة لازم تكون أكبر من صفر ولحد 100';

const BUSINESS_PASS = { permissible: true, impermissible: false, unknown: null };
const DENOMINATOR_KINDS = ['marketCap', 'totalAssets'];
const THRESHOLD_KEYS = ['debtPct', 'depositsPct', 'impermissiblePct'];
const FIGURES = ['interestDebt', 'interestDeposits', 'denominator', 'impermissibleIncome', 'totalRevenue'];

const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const isMissing = (v) => v === undefined || v === null || v === '';
const isFiniteNonNegative = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** a × 100 / b when both are given and b > 0, else null. */
function ratio(a, b) {
  if (a === null || b === null || !(b > 0)) return null;
  return (a * 100) / b;
}

/** Not exceeding passes; null when the value is unknown. */
function passes(valuePct, limitPct) {
  return valuePct === null ? null : valuePct <= limitPct + EPS;
}

/** Thresholds after applying valid overrides (0 < x ≤ 100); an invalid override adds an error and keeps the default. */
function resolveThresholds(overrides, errors) {
  const out = {
    debtPct: INVEST_DEFAULTS.screen.debtPct,
    depositsPct: INVEST_DEFAULTS.screen.depositsPct,
    impermissiblePct: INVEST_DEFAULTS.screen.impermissiblePct,
  };
  if (isMissing(overrides)) return out;
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    errors.push({ field: 'thresholds', message: INVALID_PCT });
    return out;
  }
  for (const key of THRESHOLD_KEYS) {
    if (!own(overrides, key) || isMissing(overrides[key])) continue;
    const v = overrides[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100) out[key] = v;
    else errors.push({ field: `thresholds.${key}`, message: INVALID_PCT });
  }
  return out;
}

/**
 * Screen one company with its own figures.
 * input: { business: 'permissible'|'impermissible'|'unknown', interestDebt, interestDeposits, denominator,
 *          denominatorKind = 'marketCap'|'totalAssets', impermissibleIncome, totalRevenue,
 *          thresholds?: { debtPct?, depositsPct?, impermissiblePct? } }
 * A missing figure (undefined, null, '') is "not given"; anything else that is not a finite number ≥ 0 adds the
 * error { field, message: 'رقم غير صحيح' } and counts as not given.
 */
export function screenStock(input) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = [];

  const figures = {};
  for (const field of FIGURES) {
    const v = src[field];
    if (isMissing(v)) figures[field] = null;
    else if (isFiniteNonNegative(v)) figures[field] = v;
    else {
      errors.push({ field, message: INVALID_NUMBER });
      figures[field] = null;
    }
  }

  let businessPass = null;
  if (!isMissing(src.business)) {
    if (own(BUSINESS_PASS, src.business)) businessPass = BUSINESS_PASS[src.business];
    else errors.push({ field: 'business', message: INVALID_CHOICE });
  }

  let denominatorKind = 'marketCap';
  if (!isMissing(src.denominatorKind)) {
    if (DENOMINATOR_KINDS.includes(src.denominatorKind)) denominatorKind = src.denominatorKind;
    else errors.push({ field: 'denominatorKind', message: INVALID_CHOICE });
  }

  const thresholds = resolveThresholds(src.thresholds, errors);

  const debtPct = ratio(figures.interestDebt, figures.denominator);
  const depositsPct = ratio(figures.interestDeposits, figures.denominator);
  const incomePct = ratio(figures.impermissibleIncome, figures.totalRevenue);

  const checks = [
    { id: 'business', label: 'نشاط الشركة', valuePct: null, limitPct: null, pass: businessPass },
    { id: 'debt', label: 'الديون اللي بفايدة', valuePct: debtPct, limitPct: thresholds.debtPct, pass: passes(debtPct, thresholds.debtPct) },
    {
      id: 'deposits', label: 'الودائع والاستثمارات اللي بفايدة', valuePct: depositsPct, limitPct: thresholds.depositsPct,
      pass: passes(depositsPct, thresholds.depositsPct),
    },
    {
      id: 'income', label: 'الإيراد من نشاط غير مباح', valuePct: incomePct, limitPct: thresholds.impermissiblePct,
      pass: passes(incomePct, thresholds.impermissiblePct),
    },
  ];

  const failed = checks.filter((c) => c.pass === false).map((c) => c.id);
  let verdict = 'pass';
  if (failed.length) verdict = 'fail';
  else if (checks.some((c) => c.pass === null)) verdict = 'incomplete';

  // The impermissible-income ratio rounded UP to 2 decimals: purifying a little more is the cautious side.
  const purificationPct = verdict === 'fail' || incomePct === null ? null : Math.ceil(incomePct * 100 - EPS) / 100;

  const result = {
    ok: errors.length === 0,
    errors,
    thresholds,
    denominatorKind,
    checks,
    verdict,
    failed,
    purificationPct,
    provenance: 'mizan_default',
    defaultsUsed: ['screen'],
    sourceIds: [],
    claimIds: [],
  };
  // The ratios stay Mizan's defaults (provenance); a verified claim is attached only when they match it exactly.
  // The context sources (cited for every result, setting no ratios) and their note travel with the result, so every
  // screen that shows it cites the same context (SPEC §15.3.2).
  const cited = screenCitations(result);
  result.claimIds = cited.claimIds;
  result.sourceIds = cited.sourceIds;
  result.contextClaimIds = cited.contextClaimIds;
  result.contextSourceIds = cited.contextSourceIds;
  result.contextNote = cited.contextNote;
  return result;
}

/**
 * Purification of one holding's income (SPEC §15.3.2).
 * dividends: integer minor units ≥ 0 (holding currency); pct: 0..100; capitalGain: integer (a loss counts as 0);
 * includeGains: purify realized capital gains too (scholars differ; the UI defaults to settings.purifyCapitalGains).
 * Any invalid input → ok: false and every amount 0.
 */
export function purificationCalc({ dividends, pct, capitalGain = 0, includeGains = false } = {}) {
  const errors = [];
  if (!(Number.isSafeInteger(dividends) && dividends >= 0)) errors.push({ field: 'dividends', message: INVALID_NUMBER });
  if (!(typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100)) {
    errors.push({ field: 'pct', message: 'النسبة لازم تكون من صفر لحد 100' });
  }
  const gain = isMissing(capitalGain) ? 0 : capitalGain;
  if (!Number.isSafeInteger(gain)) errors.push({ field: 'capitalGain', message: INVALID_NUMBER });
  const withGains = includeGains === true;
  const result = {
    ok: errors.length === 0,
    errors,
    base: 0,
    amount: 0,
    fromDividends: 0,
    fromGains: 0,
    includeGains: withGains,
    provenance: 'mizan_rule',
    sourceIds: [],
    claimIds: [],
  };
  if (!result.ok) return result;
  result.base = dividends + (withGains ? Math.max(0, gain) : 0);
  result.amount = percentOf(result.base, pct);
  result.fromDividends = percentOf(dividends, pct);
  result.fromGains = result.amount - result.fromDividends;
  return result;
}
