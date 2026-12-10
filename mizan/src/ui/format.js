// UI formatting. Wraps core formatters with the current digits setting.
// No DOM access at module top level (importable from Node tests).
import { formatMoney, formatNumber, MINOR_PER_MAJOR } from '../core/money.js';
import { formatDate, formatHijri, formatMonthKey, relativeDays } from '../core/dates.js';
import { CURRENCIES, isCurrencyCode } from '../core/currencies.js';

const options = { digits: 'latn', currency: 'EGP' };

/** setFormatOptions({ digits: 'latn' | 'arab', currency: 'EGP' | 'SAR' }): currency is the default (base) currency. */
export function setFormatOptions(opts = {}) {
  if (opts.digits === 'latn' || opts.digits === 'arab') options.digits = opts.digits;
  if (isCurrencyCode(opts.currency)) options.currency = opts.currency;
}

/** Symbol of a currency code ('ج.م', 'ر.س'); unknown or missing code = the default currency. */
export function currencySymbol(code) {
  return CURRENCIES[isCurrencyCode(code) ? code : options.currency].symbol;
}
/** Arabic name of a currency code ('جنيه مصري'). */
export function currencyName(code) {
  return CURRENCIES[isCurrencyCode(code) ? code : options.currency].name;
}
export function getFormatOptions() { return { ...options }; }

function toArabDigits(str) {
  return String(str).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
}
/** Convert digits in free text according to the current digits option. */
export function digitize(text) {
  return options.digits === 'arab' ? toArabDigits(text) : String(text);
}

/**
 * money(minor, { currency }): currency = a code ('EGP'|'SAR'), false (number only) or omitted (the default currency).
 * The symbol is appended here so it works whatever the core formatter knows about currencies.
 */
export function money(minor, opts = {}) {
  const { currency, ...rest } = opts;
  const body = formatMoney(minor, { digits: options.digits, ...rest, currency: false });
  if (currency === false) return body;
  return `${body} ${currencySymbol(isCurrencyCode(currency) ? currency : undefined)}`;
}
export function moneySigned(minor, opts = {}) { return money(minor, { sign: true, ...opts }); }
export function moneyCompact(minor, opts = {}) { return money(minor, { compact: true, ...opts }); }
/** Amount without the currency suffix. */
export function moneyPlain(minor, opts = {}) { return money(minor, { ...opts, currency: false }); }

export function num(n, decimals = 2) {
  return formatNumber(n, { digits: options.digits, decimals });
}
/**
 * pct(12.5) -> "12.5%" ; pct(-3) -> "-3%" (the number in an LTR isolate).
 * Latin digits: the sign is inside the isolate, so Arabic text shows "12.5%" (the way Western digits read in Arabic text;
 * a sign outside the isolate landed on the left: "%12.5", "%-3"). Arabic-Indic digits: the Arabic percent sign follows
 * the isolate and lands on its left ("٪١٢٫٥"), the usual order with these digits.
 */
export function pct(n, decimals = 1) {
  const v = Number(n) || 0;
  const body = formatNumber(Math.abs(v), { digits: options.digits, decimals });
  const sign = v < 0 ? '-' : '';
  return options.digits === 'arab' ? `⁦${sign}${body}⁩٪` : `⁦${sign}${body}%⁩`;
}
export function date(iso, style = 'long') { return formatDate(iso, { style, digits: options.digits }); }
export function dateShort(iso) { return date(iso, 'short'); }
export function hijri(iso) { return formatHijri(iso, { digits: options.digits }); }
export function monthLabel(key) { return formatMonthKey(key, { digits: options.digits }); }
export function relative(iso, today) { return relativeDays(iso, today, { digits: options.digits }); }
/** qty(2.5, 'جرام') -> "2.5 جرام" */
export function qty(n, unit = '') {
  const body = formatNumber(n, { digits: options.digits, decimals: 4 });
  return unit ? `${body} ${unit}` : body;
}
/** Amount as a plain editable string in major units, ASCII digits ("12500", "12500.5"). */
export function minorToInput(minor) {
  if (minor === null || minor === undefined || Number.isNaN(minor)) return '';
  const v = Number(minor) / MINOR_PER_MAJOR;
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}
