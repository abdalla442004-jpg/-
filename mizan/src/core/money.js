// Money helpers. Every amount in the app is an INTEGER number of minor units
// (piasters: 1 EGP = 100 piasters; halalas: 1 SAR = 100 halalas). Never store floats for money.

import { CURRENCIES, isCurrencyCode } from './currencies.js';

export const MINOR_PER_MAJOR = 100;
/** Symbol of the Egyptian pound, appended by formatMoney when `currency` is true (the behaviour before SAR existed). */
export const CURRENCY_SYMBOL = CURRENCIES.EGP.symbol;

const LRI = '⁦'; // left-to-right isolate (keeps "-1,250" readable inside RTL text)
const PDI = '⁩';

const DIGIT_MAP = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

/** Convert Arabic-Indic / Persian digits and separators to plain ASCII. */
export function normalizeDigits(input) {
  return String(input ?? '')
    .replace(/[٠-٩۰-۹]/g, (ch) => DIGIT_MAP[ch])
    .replace(/٫/g, '.') // Arabic decimal separator
    .replace(/[٬,\s  ]/g, ''); // thousands separators and spaces
}

/** Round half away from zero to an integer, tolerant of float noise (1.005*100). */
export function roundMinor(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 0;
  const sign = x < 0 ? -1 : 1;
  return sign * Math.floor(Math.abs(x) + 0.5 + 1e-9);
}

/** Major units (number of pounds) -> minor units. */
export function toMinor(major) {
  return roundMinor(Number(major) * MINOR_PER_MAJOR);
}

/** Minor units -> major units (number). */
export function fromMinor(minor) {
  return (Number(minor) || 0) / MINOR_PER_MAJOR;
}

/**
 * Parse a user-typed amount into minor units.
 * Accepts "1,250.5", "١٬٢٥٠٫٥", "1250", "5k" (=5000). Returns null when invalid.
 * Exact string arithmetic: no float rounding surprises.
 */
export function parseAmount(input, { allowNegative = false, allowZero = false } = {}) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    const v = toMinor(input);
    if (v < 0 && !allowNegative) return null;
    if (v === 0 && !allowZero) return null;
    return v;
  }
  let s = normalizeDigits(input).toLowerCase();
  if (!s) return null;
  let multiplier = 1;
  if (s.endsWith('k')) { multiplier = 1000; s = s.slice(0, -1); }
  let negative = false;
  if (s.startsWith('-') || s.startsWith('−')) { negative = true; s = s.slice(1); }
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
  let [intPart = '0', fracRaw = ''] = s.split('.');
  if (multiplier === 1000) {
    // "1.255k": move the decimal point 3 digits right on the digits themselves, so the
    // thousands are never rounded away before the multiplication.
    const f = `${fracRaw}000`;
    intPart = `${intPart}${f.slice(0, 3)}`;
    fracRaw = f.slice(3);
    multiplier = 1;
  }
  // Keep 3 fractional digits to round the 3rd correctly.
  const frac = (fracRaw + '000').slice(0, 3);
  let minor = Number(intPart || '0') * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) minor += 1;
  minor *= multiplier;
  if (!Number.isSafeInteger(minor)) return null;
  if (negative) {
    if (!allowNegative) return null;
    minor = -minor;
  }
  if (minor === 0 && !allowZero) return null;
  return minor;
}

/** Parse a decimal quantity (units, grams...). Returns null when invalid or <= 0. */
export function parseQuantity(input, { allowZero = false } = {}) {
  const s = normalizeDigits(input);
  if (!/^\d*\.?\d+$|^\d+\.?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || (n === 0 && !allowZero)) return null;
  return roundQty(n);
}

/** Round a quantity to 6 decimals to avoid float drift. */
export function roundQty(q) {
  return Math.round((Number(q) || 0) * 1e6) / 1e6;
}

/** pct is a percentage number (12.5 means 12.5%). */
export function percentOf(minor, pct) {
  return roundMinor((Number(minor) || 0) * (Number(pct) || 0) / 100);
}

/** Ratio helper -> percentage number; returns 0 when the base is 0. */
export function ratioPct(part, whole) {
  if (!whole) return 0;
  return (part / whole) * 100;
}

export function sumMinor(values) {
  let total = 0;
  for (const v of values) total += Number(v) || 0;
  return total;
}

/**
 * Split an integer total into integer parts proportional to weights
 * (largest-remainder method). The parts always sum exactly to total.
 * Non-positive weights get 0. If every weight is 0, returns all zeros.
 */
export function allocateProportional(total, weights) {
  const w = weights.map((x) => (Number(x) > 0 ? Number(x) : 0));
  const wsum = w.reduce((a, b) => a + b, 0);
  if (!wsum || !total) return w.map(() => 0);
  const raw = w.map((x) => (total * x) / wsum);
  const parts = raw.map((x) => Math.floor(x));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .filter((o) => w[o.i] > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest > 0 && order.length; k = (k + 1) % order.length) {
    parts[order[k].i] += 1;
    rest -= 1;
  }
  return parts;
}

/** Floor an amount to a multiple of step (both minor units). */
export function floorToStep(minor, step) {
  if (!step || step <= 1) return Math.floor(minor);
  return Math.floor(minor / step) * step;
}

const nfCache = new Map();
function numberFormat(digits, minFrac, maxFrac) {
  const key = `${digits}|${minFrac}|${maxFrac}`;
  let nf = nfCache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(`ar-EG-u-nu-${digits === 'arab' ? 'arab' : 'latn'}`, {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    });
    nfCache.set(key, nf);
  }
  return nf;
}

/** x rounded the way numberFormat displays it with at most maxFrac decimals (Intl rounding, not Math.round). */
function displayedValue(x, maxFrac) {
  return Number(numberFormat('latn', 0, maxFrac).formatToParts(x)
    .filter((p) => p.type === 'integer' || p.type === 'fraction' || p.type === 'decimal')
    .map((p) => (p.type === 'decimal' ? '.' : p.value)).join(''));
}

/** Compact unit for a whole-unit amount >= 1000: the unit is chosen AFTER rounding, so it never reads "1,000 ألف". */
const COMPACT_UNITS = [
  { div: 1e3, maxFrac: 1, suffix: ' ألف' },
  { div: 1e6, maxFrac: 2, suffix: ' مليون' },
  { div: 1e9, maxFrac: 2, suffix: ' مليار' },
];

/** Format a plain number (not money). */
export function formatNumber(n, { digits = 'latn', decimals = 2, minDecimals = 0 } = {}) {
  const v = Number(n) || 0;
  return numberFormat(digits, minDecimals, Math.max(minDecimals, decimals)).format(v);
}

/** The symbol formatMoney appends: a catalog code -> its symbol; true or any other truthy value -> 'ج.م'; falsy -> none. */
function currencySuffix(currency) {
  if (isCurrencyCode(currency)) return CURRENCIES[currency].symbol;
  return currency ? CURRENCY_SYMBOL : '';
}

/**
 * Format minor units as money text, e.g. "12,500 ج.م", "1,250.50 ج.م" or "300 ر.س".
 * Options:
 *   digits: 'latn' (default) | 'arab'
 *   currency: true (default) -> append " ج.م" (the old behaviour) | a code ('EGP' | 'SAR') -> append its symbol
 *             | false -> the number only
 *   decimals: 'auto' (show piasters/halalas only when non-zero) | 0 | 2
 *   sign: true -> prefix "+" for positive values
 *   compact: true -> "12.5 ألف" / "1.25 مليون" / "2.5 مليار" (the unit is picked after rounding: 999,950 -> "1 مليون")
 *   isolate: true -> wrap the signed number in Unicode LTR isolates (safe in RTL text)
 */
export function formatMoney(minor, opts = {}) {
  const {
    digits = 'latn', currency = true, decimals = 'auto', sign = false, compact = false, isolate = true,
  } = opts;
  const value = Number(minor) || 0;
  const abs = Math.abs(value) / MINOR_PER_MAJOR;
  let body;
  let suffix = '';
  if (compact && abs >= 1000) {
    const unit = COMPACT_UNITS.find((u, i) => i === COMPACT_UNITS.length - 1 || displayedValue(abs / u.div, u.maxFrac) < 1000);
    body = numberFormat(digits, 0, unit.maxFrac).format(abs / unit.div);
    suffix = unit.suffix;
  } else {
    let minF = 0;
    let maxF = 0;
    if (decimals === 2) { minF = 2; maxF = 2; }
    else if (decimals === 'auto') {
      const hasFrac = Math.abs(value) % MINOR_PER_MAJOR !== 0;
      minF = hasFrac ? 2 : 0; maxF = hasFrac ? 2 : 0;
    }
    body = numberFormat(digits, minF, maxF).format(abs);
  }
  let prefix = '';
  if (value < 0) prefix = '-';
  else if (sign && value > 0) prefix = '+';
  let num = prefix + body;
  if (isolate) num = LRI + num + PDI;
  num += suffix;
  const symbol = currencySuffix(currency);
  return symbol ? `${num} ${symbol}` : num;
}
