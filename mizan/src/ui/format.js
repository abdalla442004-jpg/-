// UI formatting. Wraps core formatters with the current digits setting.
// No DOM access at module top level (importable from Node tests).
import { formatMoney, formatNumber, MINOR_PER_MAJOR } from '../core/money.js';
import { formatDate, formatHijri, formatMonthKey, relativeDays } from '../core/dates.js';

const options = { digits: 'latn' };

/** setFormatOptions({ digits: 'latn' | 'arab' }) */
export function setFormatOptions(opts = {}) {
  if (opts.digits === 'latn' || opts.digits === 'arab') options.digits = opts.digits;
}
export function getFormatOptions() { return { ...options }; }

function toArabDigits(str) {
  return String(str).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
}
/** Convert digits in free text according to the current digits option. */
export function digitize(text) {
  return options.digits === 'arab' ? toArabDigits(text) : String(text);
}

export function money(minor, opts = {}) { return formatMoney(minor, { digits: options.digits, ...opts }); }
export function moneySigned(minor, opts = {}) { return money(minor, { sign: true, ...opts }); }
export function moneyCompact(minor, opts = {}) { return money(minor, { compact: true, ...opts }); }
/** Amount without the currency suffix. */
export function moneyPlain(minor, opts = {}) { return money(minor, { currency: false, ...opts }); }

export function num(n, decimals = 2) {
  return formatNumber(n, { digits: options.digits, decimals });
}
/** pct(12.5) -> "12.5%" ; pct(-3) -> "-3%" (LTR-isolated number) */
export function pct(n, decimals = 1) {
  const v = Number(n) || 0;
  const body = formatNumber(Math.abs(v), { digits: options.digits, decimals });
  return `⁦${v < 0 ? '-' : ''}${body}⁩%`;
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
