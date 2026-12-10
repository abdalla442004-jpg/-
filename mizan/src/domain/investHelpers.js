// Small helpers shared by the SPEC §15 text builders (readiness.js, advice.js, policy.js): settings numbers read
// the way allocation.js reads them, the risk profile in use, Arabic text bound to settings.digits and the base
// currency, and the 'كمّل الصندوق' action (also used by insights.js). Pure functions.
import { DEFAULT_SETTINGS, RISK_PROFILES } from '../core/constants.js';
import { formatMoney, formatNumber } from '../core/money.js';
import { baseCurrency } from '../core/fx.js';

const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

/** A non-negative numeric setting, falling back to DEFAULT_SETTINGS (the same rule as allocation.js). */
export function settingNumber(settings, key) {
  const v = settings?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTINGS[key];
}

/** The risk profile in use: settings.riskProfile when it is a known profile, else the default. */
export function riskProfileKey(settings) {
  return own(RISK_PROFILES, settings?.riskProfile) ? settings.riskProfile : DEFAULT_SETTINGS.riskProfile;
}

/** A name the user typed, quoted: «name». */
export function quoted(name) {
  return `«${String(name ?? '').trim()}»`;
}

/**
 * Text helpers bound to the user's digits and base currency:
 * - money(minor, currency = base): whole units (piasters are noise in a one-line tip), via formatMoney; an amount
 *   under one unit keeps its piasters, so something still owed never reads as 0;
 * - num(n, decimals = 0), pct(n) ("12.5%", one decimal);
 * - count(n, [one, two, few, many]): Arabic counting (1, 2, 3–10, 11+); months(n) uses شهر / شهرين / شهور;
 *   points(n) counts percentage points.
 */
export function investText(settings) {
  const digits = settings?.digits === 'arab' ? 'arab' : 'latn';
  const base = baseCurrency(settings);
  const money = (minor, currency = base) => {
    const v = Number(minor) || 0;
    return formatMoney(Math.abs(v) < 100 ? v : Math.round(v / 100) * 100, { digits, currency });
  };
  const num = (n, decimals = 0) => formatNumber(n, { digits, decimals });
  const pct = (n) => `${num(n, 1)}%`;
  const count = (n, [one, two, few, many]) => {
    if (n === 1) return one;
    if (n === 2) return two;
    return `${num(n)} ${n >= 3 && n <= 10 ? few : many}`;
  };
  const months = (n) => count(n, ['شهر', 'شهرين', 'شهور', 'شهر']);
  /** Percentage points: whole numbers are counted (5 نقاط, 20 نقطة); fractions keep one decimal. */
  const points = (n) => (Number.isInteger(n)
    ? count(n, ['نقطة واحدة', 'نقطتين', 'نقاط', 'نقطة']) : `${num(n, 1)} نقطة`);
  return { digits, base, money, num, pct, count, months, points };
}

/**
 * Purification still owed (a computePurification result), listed in each currency it was earned in (SPEC §13.4);
 * base money when the result has no per-currency breakdown.
 */
export function purificationText(pur, t) {
  const rows = Object.entries(pur?.byCurrency || {}).filter(([, r]) => r && r.remaining > 0);
  if (rows.length) return rows.map(([code, r]) => t.money(r.remaining, code)).join(' و');
  return t.money(pur?.remainingBase ?? pur?.remaining ?? 0);
}

/**
 * The 'كمّل الصندوق' action (readiness, advice and insights): the plan in manual mode for what the emergency fund still
 * lacks (liquidity.emergency.gap, minor units of the base currency), so the page shows how to place exactly that
 * amount; the plain plan when nothing is missing.
 */
export function completeFundAction(emergency) {
  const gap = emergency && Number.isSafeInteger(emergency.gap) ? emergency.gap : 0;
  return gap > 0
    ? { label: 'كمّل الصندوق', route: 'plan', params: { mode: 'manual', amount: gap } }
    : { label: 'كمّل الصندوق', route: 'plan' };
}
