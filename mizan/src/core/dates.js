// Date helpers. Every date in the app is an ISO calendar string 'YYYY-MM-DD'
// (no time, no timezone). Arithmetic is done on UTC midnights so DST and the
// device timezone can never shift a day. Month keys are 'YYYY-MM'.

export const GREGORIAN_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];
export const HIJRI_MONTHS = [
  'محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة',
  'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة',
];
export const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const DAY_MS = 86400000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

const pad2 = (n) => String(n).padStart(2, '0');

/** Local calendar date of `now` (device timezone) as ISO. */
export function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function isValidISO(iso) {
  const m = ISO_RE.exec(String(iso ?? ''));
  if (!m) return false;
  const y = +m[1]; const mo = +m[2]; const d = +m[3];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** ISO -> Date at UTC midnight. */
export function parseISO(iso) {
  const m = ISO_RE.exec(String(iso));
  if (!m) throw new Error(`Invalid ISO date: ${iso}`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}

/** Date (its UTC fields) -> ISO. */
export function toISO(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function daysInMonth(year, month1to12) {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

export function addDays(iso, n) {
  return toISO(new Date(parseISO(iso).getTime() + Math.round(n) * DAY_MS));
}

/** Add months keeping the day, clamped to the target month's last day (Jan 31 + 1 = Feb 28/29). */
export function addMonths(iso, n, anchorDay = null) {
  const d = parseISO(iso);
  const day = anchorDay || d.getUTCDate();
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + Math.round(n);
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return `${y}-${pad2(m)}-${pad2(Math.min(day, daysInMonth(y, m)))}`;
}

export function addYears(iso, n) {
  return addMonths(iso, 12 * n);
}

/** Whole days from a to b (b - a). */
export function diffDays(a, b) {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / DAY_MS);
}

/** Months between two dates as a decimal (b - a), using 30.4375-day months. */
export function diffMonths(a, b) {
  return diffDays(a, b) / 30.4375;
}

export function compareISO(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minISO(a, b) { return a <= b ? a : b; }
export function maxISO(a, b) { return a >= b ? a : b; }

export function monthKey(iso) {
  return String(iso).slice(0, 7);
}

export function isValidMonthKey(key) {
  const m = MONTH_RE.exec(String(key ?? ''));
  return !!m && +m[2] >= 1 && +m[2] <= 12;
}

/** First day of the month of an ISO date or month key. */
export function monthStart(isoOrKey) {
  return `${String(isoOrKey).slice(0, 7)}-01`;
}

/** Last day of the month of an ISO date or month key. */
export function monthEnd(isoOrKey) {
  const key = String(isoOrKey).slice(0, 7);
  const [y, m] = key.split('-').map(Number);
  return `${key}-${pad2(daysInMonth(y, m))}`;
}

export function addMonthKey(key, n) {
  return monthKey(addMonths(`${key}-01`, n));
}

/** Inclusive list of month keys from -> to (empty when from > to). */
export function monthKeysBetween(fromKey, toKey) {
  const out = [];
  let k = fromKey;
  let guard = 0;
  while (k <= toKey && guard < 1200) {
    out.push(k);
    k = addMonthKey(k, 1);
    guard += 1;
  }
  return out;
}

/** 0 = Sunday ... 6 = Saturday */
export function dayOfWeek(iso) {
  return parseISO(iso).getUTCDay();
}

// ---------------------------------------------------------------------------
// Hijri calendar (Umm al-Qura via Intl, with a tabular fallback)
// ---------------------------------------------------------------------------

let hijriFormatter;
let hijriSupported;

function getHijriFormatter() {
  if (hijriSupported === undefined) {
    try {
      hijriFormatter = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
        year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC',
      });
      hijriSupported = /islamic/.test(hijriFormatter.resolvedOptions().calendar);
    } catch {
      hijriSupported = false;
    }
  }
  return hijriSupported ? hijriFormatter : null;
}

/** Tabular (civil) Islamic calendar from a Julian day number. Fallback only. */
function tabularHijriFromDate(date) {
  const jd = Math.floor(date.getTime() / DAY_MS) + 2440588; // Julian day at noon of the UTC date
  let l = jd - 1948440 + 10632;
  const n = Math.floor((l - 1) / 10631);
  l = l - 10631 * n + 354;
  const j = Math.floor((10985 - l) / 5316) * Math.floor((50 * l) / 17719)
    + Math.floor(l / 5670) * Math.floor((43 * l) / 15238);
  l = l - Math.floor((30 - j) / 15) * Math.floor((17719 * j) / 50)
    - Math.floor(j / 16) * Math.floor((15238 * j) / 43) + 29;
  const month = Math.floor((24 * l) / 709);
  const day = l - Math.floor((709 * month) / 24);
  const year = 30 * n + j - 30;
  return { year, month, day };
}

const hijriCache = new Map();

/** ISO -> { year, month (1-12), day } in the Hijri (Umm al-Qura) calendar. */
export function toHijri(iso) {
  let v = hijriCache.get(iso);
  if (v) return v;
  const date = parseISO(iso);
  const fmt = getHijriFormatter();
  if (fmt) {
    const parts = fmt.formatToParts(date);
    const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
    v = { year: get('year'), month: get('month'), day: get('day') };
    if (!v.year || !v.month || !v.day) v = tabularHijriFromDate(date);
  } else {
    v = tabularHijriFromDate(date);
  }
  if (hijriCache.size > 5000) hijriCache.clear();
  hijriCache.set(iso, v);
  return v;
}

export function hijriMonthName(month1to12) {
  return HIJRI_MONTHS[(month1to12 - 1 + 12) % 12];
}

/**
 * The Gregorian date that falls on the same Hijri day `years` Hijri years later.
 * If that Hijri month has no such day (30th in a 29-day month), the month's last day.
 */
export function addHijriYears(iso, years = 1) {
  const h = toHijri(iso);
  const target = { year: h.year + years, month: h.month, day: h.day };
  const estimate = addDays(iso, Math.round(years * 354.367));
  let fallback = null;
  for (let off = -5; off <= 5; off += 1) {
    const cand = addDays(estimate, off);
    const ch = toHijri(cand);
    if (ch.year === target.year && ch.month === target.month) {
      if (ch.day === target.day) return cand;
      if (ch.day < target.day && (!fallback || cand > fallback)) fallback = cand;
    }
  }
  return fallback || estimate;
}

/** The anniversary used for zakat: one Hijri year (default) or one Gregorian year later. */
export function addZakatYear(iso, calendar = 'hijri') {
  return calendar === 'gregorian' ? addYears(iso, 1) : addHijriYears(iso, 1);
}

// ---------------------------------------------------------------------------
// Arabic formatting
// ---------------------------------------------------------------------------

function digitsOut(str, digits) {
  if (digits !== 'arab') return String(str);
  return String(str).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
}

/** '9 ديسمبر 2026' | short: '9 ديسمبر' | numeric: '2026/12/09' ; weekday adds 'الأربعاء، ' */
export function formatDate(iso, { style = 'long', weekday = false, digits = 'latn' } = {}) {
  if (!isValidISO(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  let out;
  if (style === 'numeric') out = `${d}/${m}/${y}`;
  else if (style === 'short') out = `${d} ${GREGORIAN_MONTHS[m - 1]}`;
  else out = `${d} ${GREGORIAN_MONTHS[m - 1]} ${y}`;
  if (weekday) out = `${WEEKDAYS[dayOfWeek(iso)]}، ${out}`;
  return digitsOut(out, digits);
}

/** '29 جمادى الآخرة 1448 هـ' */
export function formatHijri(iso, { digits = 'latn', withYear = true } = {}) {
  if (!isValidISO(iso)) return '';
  const h = toHijri(iso);
  const out = withYear ? `${h.day} ${hijriMonthName(h.month)} ${h.year} هـ` : `${h.day} ${hijriMonthName(h.month)}`;
  return digitsOut(out, digits);
}

/** 'ديسمبر 2026' */
export function formatMonthKey(key, { digits = 'latn' } = {}) {
  if (!isValidMonthKey(key)) return '';
  const [y, m] = key.split('-').map(Number);
  return digitsOut(`${GREGORIAN_MONTHS[m - 1]} ${y}`, digits);
}

/** 'اليوم' | 'أمس' | 'غدًا' | 'بعد 5 أيام' | 'منذ 3 أيام' (relative to today) */
export function relativeDays(iso, today, { digits = 'latn' } = {}) {
  if (!isValidISO(iso) || !isValidISO(today)) return '';
  const n = diffDays(today, iso);
  if (n === 0) return 'اليوم';
  if (n === -1) return 'أمس';
  if (n === 1) return 'غدًا';
  const abs = Math.abs(n);
  let unit;
  if (abs === 2) unit = 'يومين';
  else if (abs <= 10) unit = `${abs} أيام`;
  else unit = `${abs} يومًا`;
  return digitsOut(n > 0 ? `بعد ${unit}` : `منذ ${unit}`, digits);
}
