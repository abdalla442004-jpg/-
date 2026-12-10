// State shape, entity factories, migration and validation.
// The whole app state is ONE plain JSON object (see createEmptyState).

import {
  SCHEMA_VERSION, APP_VERSION, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, ACCOUNT_TYPES, TX_TYPES,
  ASSET_CLASSES, UNITS, PRICE_SOURCES, SHARIA_STATUS, DEBT_DIRECTIONS, DEBT_KINDS,
  RECURRING_FREQUENCIES, LIQUIDITY_LEVELS, RISK_PROFILES, NISAB_GOLD_KARATS,
} from './constants.js';
import { CURRENCY_CODES, FX_PIVOT, isCurrencyCode } from './currencies.js';
import { itemCurrency, isValidRateEntry, cleanRates } from './fx.js';
import { isValidISO, isValidMonthKey } from './dates.js';

export { SCHEMA_VERSION };

/** Sanity caps so sums of minor units can never lose precision (1e13 minor = 100 billion EGP). */
export const MAX_MINOR = 1e13;
export const MAX_QUANTITY = 1e12;
/** A recurring rule repeats at most every 120 periods (10 years monthly, 120 years yearly): dates stay 4-digit years. */
export const MAX_INTERVAL = 120;
/** Price points kept per holding (the newest ones), so one holding never grows into an oversized stored item. */
export const MAX_PRICE_HISTORY = 120;
/** Free text caps (characters), so one item never approaches the storage limit of a single document. */
export const MAX_NAME_LENGTH = 120;
export const MAX_NOTE_LENGTH = 2000;
/** An icon is a short emoji text: at most this many user-perceived characters (a flag or a family emoji is one). */
export const MAX_ICON_GRAPHEMES = 8;
const QTY_EPSILON = 1e-6;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_CATEGORY_COLOR = '#64748b';
const DEFAULT_GOAL_ICON = '🎯';
const defaultCategoryIcon = (kind) => (kind === 'income' ? '➕' : '📦');
const GRAPHEMES = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

const COLLECTIONS = ['accounts', 'categories', 'transactions', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** Text of a field: a string trimmed, a number or boolean as text; `d` for anything else (null, an object, a list). */
const str = (v, d = '') => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).trim() : d);
const intOr = (v, d) => (Number.isSafeInteger(v) ? v : d);
const numOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isoOr = (v, d) => (isValidISO(v) ? v : d);
const pick = (v, allowed, d) => (Object.prototype.hasOwnProperty.call(allowed, v) ? v : d);
const currencyOr = (v, d) => (isCurrencyCode(v) ? v : d);
/** Asset classes whose purification percentage is unknown (null) until the user enters one (SPEC §6.3). */
const PURIFICATION_UNKNOWN_BY_DEFAULT = new Set(['stock', 'equity_fund']);

/** User-perceived characters in `text`, counted up to limit + 1 (code points where Intl.Segmenter is missing). */
function graphemeCount(text, limit) {
  if (!GRAPHEMES) return [...text].length;
  let n = 0;
  for (const _segment of GRAPHEMES.segment(text)) {
    n += 1;
    if (n > limit) break;
  }
  return n;
}

/**
 * An icon as stored and shown: a non-empty string of at most MAX_ICON_GRAPHEMES characters (and MAX_NAME_LENGTH
 * UTF-16 units, the reducer's cap on any short text). Anything else (an object, a number, a long text) is not an icon.
 */
export function isValidIcon(v) {
  if (typeof v !== 'string') return false;
  const t = v.trim();
  return t.length > 0 && t.length <= MAX_NAME_LENGTH && graphemeCount(t, MAX_ICON_GRAPHEMES) <= MAX_ICON_GRAPHEMES;
}

/** A color as stored and used in styles: '#rrggbb' only. */
export const isValidColor = (v) => typeof v === 'string' && HEX_COLOR.test(v);

const iconOr = (v, d) => (isValidIcon(v) ? v.trim() : d);
const colorOr = (v, d) => (isValidColor(v) ? v : d);

/**
 * The default currency of new entities: env.currency, else env.settings.currency (the base currency), else EGP.
 * The reducer passes the base currency so a new account/holding/debt/goal/record is in it unless told otherwise.
 */
function envCurrency(env) {
  if (isCurrencyCode(env && env.currency)) return env.currency;
  if (isCurrencyCode(env && env.settings && env.settings.currency)) return env.settings.currency;
  return FX_PIVOT;
}

/** env = { uid: (prefix) => string, now: ISO timestamp, today: ISO date, currency?: base currency code } */
function envDefaults(env = {}) {
  const now = env.now || new Date().toISOString();
  return {
    uid: env.uid || ((p) => `${p}_${Math.random().toString(36).slice(2, 10)}`),
    now,
    today: env.today || now.slice(0, 10),
    currency: envCurrency(env),
  };
}

export function createEmptyState(env = {}) {
  const { now } = envDefaults(env);
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { createdAt: now, updatedAt: now, onboarded: false, appVersion: APP_VERSION, demo: false },
    settings: clone(DEFAULT_SETTINGS),
    accounts: [],
    categories: DEFAULT_CATEGORIES.map((c) => makeCategory({ ...c, system: true })),
    transactions: [],
    holdings: [],
    budgets: { default: {} }, // budgets.default[catId] and budgets['YYYY-MM'][catId] = minor
    recurring: [],
    goals: [],
    debts: [],
    zakatRecords: [],
    snapshots: [],
  };
}

// ---------------------------------------------------------------------------
// Factories: normalize user input into complete entities with defaults.
// They never throw; validation of business rules is the reducer's job.
// ---------------------------------------------------------------------------

export function makeAccount(data = {}, env) {
  const e = envDefaults(env);
  const type = pick(data.type, ACCOUNT_TYPES, 'cash');
  return {
    id: data.id || e.uid('acc'),
    name: str(data.name) || ACCOUNT_TYPES[type].label,
    type,
    currency: currencyOr(data.currency, e.currency), // openingBalance and the balance are in it
    openingBalance: intOr(data.openingBalance, 0),
    openingDate: isoOr(data.openingDate, e.today),
    expectedReturnPct: type === 'savings' ? numOr(data.expectedReturnPct, null) : null,
    isEmergencyFund: typeof data.isEmergencyFund === 'boolean' ? data.isEmergencyFund : type === 'savings',
    goalId: data.goalId || null,
    color: colorOr(data.color, null), // '#rrggbb' or null (automatic)
    notes: str(data.notes),
    archived: !!data.archived,
    createdAt: data.createdAt || e.now,
  };
}

export function makeCategory(data = {}, env) {
  const e = envDefaults(env);
  const kind = data.kind === 'income' ? 'income' : 'expense';
  return {
    id: data.id || e.uid('cat'),
    name: str(data.name) || 'تصنيف',
    kind,
    icon: iconOr(data.icon, defaultCategoryIcon(kind)),
    color: colorOr(data.color, DEFAULT_CATEGORY_COLOR),
    essential: kind === 'expense' ? !!data.essential : false,
    dispose: kind === 'income' ? !!data.dispose : false,
    system: !!data.system,
    archived: !!data.archived,
  };
}

/**
 * Keeps only the fields that are meaningful for the transaction type. `amount` is in the currency of accountId;
 * a transfer keeps `toAmount` (a positive integer, in the currency of toAccountId) when given: the reducer requires
 * it between accounts of different currencies and strips it between accounts of the same currency.
 */
export function makeTransaction(data = {}, env) {
  const e = envDefaults(env);
  const type = pick(data.type, TX_TYPES, 'expense');
  const tx = {
    id: data.id || e.uid('tx'),
    type,
    date: isoOr(data.date, e.today),
    amount: intOr(data.amount, 0),
    accountId: data.accountId || null,
    note: str(data.note),
    createdAt: data.createdAt || e.now,
    updatedAt: e.now,
  };
  if (type === 'income' || type === 'expense') tx.categoryId = data.categoryId || null;
  if (type === 'transfer') {
    tx.toAccountId = data.toAccountId || null;
    if (isInt(data.toAmount) && data.toAmount > 0) tx.toAmount = data.toAmount;
  }
  if (type === 'buy' || type === 'sell' || type === 'profit') tx.holdingId = data.holdingId || null;
  if (type === 'buy' || type === 'sell') tx.quantity = numOr(data.quantity, 0);
  if (TX_TYPES[type].needsDebt) tx.debtId = data.debtId || null;
  if (type === 'zakat') tx.hawlKey = isoOr(data.hawlKey, null);
  if (type === 'charity') tx.purification = !!data.purification;
  if (type === 'adjust') tx.direction = data.direction === 'out' ? 'out' : 'in';
  if (data.goalId) tx.goalId = data.goalId;
  if (data.recurringId) tx.recurringId = data.recurringId;
  if (Array.isArray(data.tags) && data.tags.length) tx.tags = data.tags.map((t) => str(t)).filter(Boolean);
  return tx;
}

/** A stored price point: { date: ISO, price: 0..MAX_MINOR minor units per unit }. */
export const isValidPricePoint = (p) => isObj(p) && isValidISO(p.date) && isNum(p.price) && p.price >= 0 && p.price <= MAX_MINOR;

/** Valid price points sorted by date, one per date (the last one given wins), the newest MAX_PRICE_HISTORY kept. */
export function normalizePrices(list) {
  if (!Array.isArray(list)) return [];
  const byDate = new Map();
  for (const p of list) if (isValidPricePoint(p)) byDate.set(p.date, { date: p.date, price: p.price });
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(-MAX_PRICE_HISTORY);
}

/**
 * purificationPct: a number 0-100, or null = unknown (not a declared 0%): stocks and equity funds start unknown
 * unless a value is given, so the purification engine asks for it (needsPct) instead of assuming nothing is due.
 * Unit 'egp' (the old name) becomes 'money'. price, prices[] and openingCost are in the holding currency.
 */
export function makeHolding(data = {}, env) {
  const e = envDefaults(env);
  const assetClass = pick(data.assetClass, ASSET_CLASSES, 'other');
  const cls = ASSET_CLASSES[assetClass];
  const purificationDefault = PURIFICATION_UNKNOWN_BY_DEFAULT.has(assetClass) ? null : 0;
  return {
    id: data.id || e.uid('hld'),
    name: str(data.name) || cls.label,
    assetClass,
    institution: str(data.institution),
    currency: currencyOr(data.currency, e.currency),
    unit: data.unit === 'egp' ? 'money' : pick(data.unit, UNITS, cls.unit),
    karat: assetClass === 'gold' ? (pick(String(data.karat), { 24: 1, 21: 1, 18: 1 }, null) ? Number(data.karat) : null) : null,
    openingQuantity: Math.max(0, numOr(data.openingQuantity, 0)),
    openingCost: Math.max(0, intOr(data.openingCost, 0)),
    openingDate: isoOr(data.openingDate, e.today),
    price: Math.max(0, numOr(data.price, 0)), // minor units per unit (may be fractional, e.g. fund NAV)
    priceDate: isoOr(data.priceDate, null),
    priceSource: pick(data.priceSource, PRICE_SOURCES, 'manual'),
    prices: normalizePrices(data.prices),
    expectedReturnPct: numOr(data.expectedReturnPct, null), // null -> settings.expectedReturns[assetClass]
    maturityDate: isoOr(data.maturityDate, null),
    liquidity: pick(data.liquidity, LIQUIDITY_LEVELS, cls.liquidity),
    bucket: data.bucket === 'emergency' || data.bucket === 'long' ? data.bucket : null,
    goalId: data.goalId || null,
    shariaStatus: pick(data.shariaStatus, SHARIA_STATUS, cls.status),
    purificationPct: isNum(data.purificationPct) ? Math.min(100, Math.max(0, data.purificationPct)) : purificationDefault,
    zakatablePct: Math.min(100, Math.max(0, numOr(data.zakatablePct, cls.zakatablePct))),
    isPersonalJewelry: assetClass === 'gold' || assetClass === 'silver' ? !!data.isPersonalJewelry : false,
    notes: str(data.notes),
    archived: !!data.archived,
    createdAt: data.createdAt || e.now,
  };
}

export function makeGoal(data = {}, env) {
  const e = envDefaults(env);
  return {
    id: data.id || e.uid('goal'),
    name: str(data.name) || 'هدف',
    icon: iconOr(data.icon, DEFAULT_GOAL_ICON),
    currency: currencyOr(data.currency, e.currency), // targetAmount is in it
    targetAmount: Math.max(0, intOr(data.targetAmount, 0)),
    targetDate: isoOr(data.targetDate, null),
    priority: [1, 2, 3].includes(data.priority) ? data.priority : 2,
    notes: str(data.notes),
    archived: !!data.archived,
    createdAt: data.createdAt || e.now,
  };
}

export function makeDebt(data = {}, env) {
  const e = envDefaults(env);
  const direction = pick(data.direction, DEBT_DIRECTIONS, 'owed_to_me');
  return {
    id: data.id || e.uid('debt'),
    direction,
    person: str(data.person) || 'شخص',
    kind: pick(data.kind, DEBT_KINDS, 'qard'),
    currency: currencyOr(data.currency, e.currency), // openingAmount and installments are in it
    openingAmount: Math.max(0, intOr(data.openingAmount, 0)), // principal NOT recorded as a cash transaction
    date: isoOr(data.date, e.today),
    dueDate: isoOr(data.dueDate, null),
    installments: Array.isArray(data.installments)
      ? data.installments
        .filter((i) => isValidISO(i?.dueDate) && isInt(i?.amount) && i.amount > 0)
        .map((i) => ({ id: i.id || e.uid('inst'), dueDate: i.dueDate, amount: i.amount }))
        .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
      : [],
    collectible: direction === 'owed_to_me' ? data.collectible !== false : false,
    notes: str(data.notes),
    closed: !!data.closed,
    createdAt: data.createdAt || e.now,
  };
}

/**
 * Template amounts are in the currency of the template account. A transfer template keeps `toAmount` (in the
 * currency of toAccountId) when given; a cross-currency one may omit it (posting converts at the posting date).
 */
export function makeRecurring(data = {}, env) {
  const e = envDefaults(env);
  const t = isObj(data.template) ? data.template : {};
  const startDate = isoOr(data.startDate, e.today);
  const type = ['income', 'expense', 'transfer', 'charity', 'zakat', 'repay_out'].includes(t.type) ? t.type : 'expense';
  const template = {
    type,
    amount: Math.max(0, intOr(t.amount, 0)),
    accountId: t.accountId || null,
    toAccountId: t.toAccountId || null,
    categoryId: t.categoryId || null,
    debtId: t.debtId || null,
    note: str(t.note),
  };
  if (type === 'transfer' && isInt(t.toAmount) && t.toAmount > 0) template.toAmount = t.toAmount;
  return {
    id: data.id || e.uid('rec'),
    name: str(data.name),
    template,
    frequency: pick(data.frequency, RECURRING_FREQUENCIES, 'monthly'),
    interval: Math.min(MAX_INTERVAL, Math.max(1, intOr(data.interval, 1))),
    startDate,
    nextDate: isoOr(data.nextDate, startDate),
    endDate: isoOr(data.endDate, null),
    autoPost: !!data.autoPost,
    active: data.active !== false,
    createdAt: data.createdAt || e.now,
  };
}

/** A zakat record's dueByCurrency: { [catalog code]: native minor units > 0 } (anything else dropped). */
function cleanDueByCurrency(v) {
  const out = {};
  for (const code of CURRENCY_CODES) if (Number.isSafeInteger(v[code]) && v[code] > 0) out[code] = v[code];
  return out;
}

/**
 * dueByCurrency (what is owed per currency, native) and valuationDate (the day the wealth was valued on) are kept
 * only when given: records saved before them owe their whole due in `currency`, valued on hawlEnd.
 */
export function makeZakatRecord(data = {}, env) {
  const e = envDefaults(env);
  return {
    id: data.id || e.uid('zk'),
    hawlStart: isoOr(data.hawlStart, null),
    hawlEnd: isoOr(data.hawlEnd, e.today), // the due date; zakat payments reference it via tx.hawlKey
    calculatedAt: data.calculatedAt || e.now,
    currency: currencyOr(data.currency, e.currency), // the base currency when it was made; every amount is in it
    nisab: intOr(data.nisab, 0),
    rate: numOr(data.rate, 2.5),
    zakatable: intOr(data.zakatable, 0),
    deductions: intOr(data.deductions, 0),
    net: intOr(data.net, 0),
    due: Math.max(0, intOr(data.due, 0)),
    ...(isObj(data.dueByCurrency) ? { dueByCurrency: cleanDueByCurrency(data.dueByCurrency) } : {}),
    ...(isValidISO(data.valuationDate) ? { valuationDate: data.valuationDate } : {}),
    breakdown: Array.isArray(data.breakdown) ? clone(data.breakdown) : [],
    note: str(data.note),
  };
}

/** Amounts in `currency` (the base currency when the snapshot was made; default env currency, else EGP). */
export function makeSnapshot(data = {}, env) {
  return {
    month: isValidMonthKey(data.month) ? data.month : String(data.date || '').slice(0, 7),
    date: isoOr(data.date, null),
    currency: currencyOr(data.currency, envCurrency(env)),
    netWorth: intOr(data.netWorth, 0),
    cash: intOr(data.cash, 0),
    investments: intOr(data.investments, 0),
    receivables: intOr(data.receivables, 0),
    liabilities: intOr(data.liabilities, 0),
  };
}

// ---------------------------------------------------------------------------
// Looks and texts of stored accounts, categories and goals (shown on every screen, used in styles)
// ---------------------------------------------------------------------------

const LOOKS = {
  accounts: { what: 'حساب', name: (a) => ACCOUNT_TYPES[a.type]?.label || ACCOUNT_TYPES.cash.label },
  categories: { what: 'تصنيف', name: () => 'تصنيف', icon: (c) => defaultCategoryIcon(c.kind) },
  goals: { what: 'هدف', name: () => 'هدف', icon: () => DEFAULT_GOAL_ICON },
};

/**
 * The fields of a stored account, category or goal that its factory would not have made, each with the value the
 * factory would use: a name that is not text or is empty becomes text (else the default name), notes that are not
 * text become text ('' for an object or a list), an icon that is not isValidIcon goes back to the default icon, and a
 * color that is not '#rrggbb' goes back to the default (an account's to null, automatic; a category's to its grey).
 * Returns [{ field, value }] ([] when the item is fine).
 */
function lookFixes(collection, item) {
  const spec = LOOKS[collection];
  const out = [];
  if (!(typeof item.name === 'string' && item.name.trim())) out.push({ field: 'name', value: str(item.name) || spec.name(item) });
  if (item.notes !== undefined && typeof item.notes !== 'string') out.push({ field: 'notes', value: str(item.notes) });
  if (spec.icon && !isValidIcon(item.icon)) out.push({ field: 'icon', value: spec.icon(item) });
  if (collection === 'accounts' && item.color !== undefined && item.color !== null && !isValidColor(item.color)) {
    out.push({ field: 'color', value: null });
  }
  if (collection === 'categories' && !isValidColor(item.color)) out.push({ field: 'color', value: DEFAULT_CATEGORY_COLOR });
  return out;
}

const LOOK_FIX_MESSAGES = {
  name: (what) => `صلّحنا اسم ${what} كان فاضي أو مش مقروء`,
  notes: (what) => `صلّحنا ملاحظات ${what} مكانتش مقروءة`,
  icon: (what) => `رجّعنا أيقونة ${what} مش صحيحة للأيقونة الافتراضية`,
  color: (what) => `رجّعنا لون ${what} مش صحيح للون الافتراضي`,
};

// ---------------------------------------------------------------------------
// Migration: upgrade any older/partial state to the current shape.
// ---------------------------------------------------------------------------

/** Collections whose items carry a `currency` (SPEC §13.2). */
const CURRENCY_COLLECTIONS = ['accounts', 'holdings', 'debts', 'goals', 'zakatRecords', 'snapshots'];

/**
 * Idempotent upgrade of any older/partial state to the current shape (also run on every load).
 * Version 2 (currencies): settings.currency becomes a valid code (else EGP) and is the base currency; every
 * account, holding, debt, goal, zakat record and snapshot without a currency gets the base currency (all data from
 * before currencies existed is in it); settings.fxRates is cleaned (default []) and settings.metalPricesCurrency
 * defaults to EGP; holding unit 'egp' becomes 'money'. A currency that is present but invalid is left for
 * validateState to report. The icons, colors, names and notes of accounts, categories and goals are made what their
 * factories would make (lookFixes): an object or a long text as an icon, a color that is not '#rrggbb', a name stored
 * as a number never reach a screen or a style.
 */
export function migrate(raw) {
  if (!isObj(raw)) throw new Error('البيانات غير صالحة');
  const version = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 1;
  if (version > SCHEMA_VERSION) throw new Error('هذه النسخة الاحتياطية من إصدار أحدث من التطبيق');
  const base = createEmptyState({ now: raw.meta?.createdAt || new Date().toISOString() });
  const s = clone(raw);
  const out = { ...base, ...s };
  out.schemaVersion = SCHEMA_VERSION;
  out.meta = { ...base.meta, ...(isObj(s.meta) ? s.meta : {}) };
  out.settings = {
    ...clone(DEFAULT_SETTINGS),
    ...(isObj(s.settings) ? s.settings : {}),
  };
  out.settings.expectedReturns = { ...DEFAULT_SETTINGS.expectedReturns, ...(isObj(s.settings?.expectedReturns) ? s.settings.expectedReturns : {}) };
  out.settings.metalPrices = { ...DEFAULT_SETTINGS.metalPrices, ...(isObj(s.settings?.metalPrices) ? s.settings.metalPrices : {}) };
  out.settings.currency = currencyOr(out.settings.currency, FX_PIVOT);
  out.settings.metalPricesCurrency = currencyOr(out.settings.metalPricesCurrency, FX_PIVOT);
  out.settings.fxRates = cleanRates(out.settings.fxRates);
  for (const c of COLLECTIONS) out[c] = Array.isArray(s[c]) ? s[c] : [];
  out.budgets = isObj(s.budgets) ? s.budgets : { default: {} };
  if (!isObj(out.budgets.default)) out.budgets.default = {};
  const baseCode = out.settings.currency;
  for (const c of CURRENCY_COLLECTIONS) {
    for (const item of out[c]) {
      if (isObj(item) && (item.currency === undefined || item.currency === null)) item.currency = baseCode;
    }
  }
  for (const h of out.holdings) if (isObj(h) && h.unit === 'egp') h.unit = 'money';
  // an icon, a color, a name or notes stored as something else (an older version, an edited file): as the factories
  // make them, so nothing but text and '#rrggbb' colors ever reaches a screen or a style
  for (const c of Object.keys(LOOKS)) {
    for (const item of out[c]) {
      if (isObj(item)) for (const { field, value } of lookFixes(c, item)) item[field] = value;
    }
  }
  // make sure every system category exists (older backups, or deleted by mistake)
  const ids = new Set(out.categories.map((c) => c.id));
  for (const c of DEFAULT_CATEGORIES) if (!ids.has(c.id)) out.categories.push(makeCategory({ ...c, system: true }));
  return out;
}

// ---------------------------------------------------------------------------
// Settings validation (shared by the reducer's settings/update and validateState)
// ---------------------------------------------------------------------------

const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const inRange = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

const PCT_KEYS = ['operatingBufferPct', 'minOperatingPct', 'savingsTargetPct', 'inflationPct'];
const AMOUNT_KEYS = ['estimatedMonthlyIncome', 'estimatedMonthlyExpenses', 'minActionAmount'];
const BOOL_KEYS = ['hideAmounts', 'zakatDeductDebts', 'purifyCapitalGains'];
const SETTING_ENUMS = {
  digits: ['latn', 'arab'],
  theme: ['auto', 'light', 'dark'],
  nisabBasis: ['gold', 'silver'],
  nisabGoldKarat: [...NISAB_GOLD_KARATS],
  zakatCalendar: ['hijri', 'gregorian'],
  zakatJewelry: ['exempt', 'zakatable'],
};
const ENUM_LABELS = {
  digits: 'نوع الأرقام', theme: 'المظهر', nisabBasis: 'أساس النصاب', nisabGoldKarat: 'عيار نصاب الذهب', zakatCalendar: 'تقويم الزكاة',
  zakatJewelry: 'زكاة الحلي',
};
const METAL_KEYS = ['gold24', 'gold21', 'gold18', 'silver'];

/**
 * Validates a settings patch (or a whole settings object with strictKeys = false).
 * Returns [{ path, message }]; an empty list means valid. With strictKeys, keys outside
 * DEFAULT_SETTINGS are rejected.
 */
export function settingsPatchErrors(patch, { strictKeys = true } = {}) {
  const errors = [];
  const bad = (path, message) => errors.push({ path, message });
  const has = (k) => k in patch && patch[k] !== undefined;
  if (!isObj(patch)) return [{ path: 'settings', message: 'بيانات التعديل غير صحيحة' }];
  if (strictKeys) {
    for (const k of Object.keys(patch)) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) bad(k, `إعداد غير معروف: ${k}`);
    }
  }
  for (const k of PCT_KEYS) if (has(k) && !inRange(patch[k], 0, 100)) bad(k, 'النسبة لازم تكون بين 0 و100');
  for (const k of AMOUNT_KEYS) {
    if (has(k) && !(isInt(patch[k]) && patch[k] >= 0 && patch[k] <= MAX_MINOR)) bad(k, 'المبلغ لازم يكون رقم صحيح لا يقل عن صفر');
  }
  for (const k of BOOL_KEYS) if (has(k) && typeof patch[k] !== 'boolean') bad(k, 'القيمة لازم تكون صح أو غلط');
  if (has('currency') && !isCurrencyCode(patch.currency)) bad('currency', 'العملة الأساسية غير معروفة');
  if (has('metalPricesCurrency') && !isCurrencyCode(patch.metalPricesCurrency)) bad('metalPricesCurrency', 'عملة أسعار المعادن غير معروفة');
  if (has('fxRates')) {
    if (!Array.isArray(patch.fxRates)) bad('fxRates', 'أسعار الصرف المحفوظة غير صحيحة');
    else patch.fxRates.forEach((e, i) => { if (!isValidRateEntry(e)) bad(`fxRates[${i}]`, 'سعر صرف محفوظ غير صحيح'); });
  }
  if (has('emergencyMonths') && !inRange(patch.emergencyMonths, 0, 24)) bad('emergencyMonths', 'عدد شهور الطوارئ لازم يكون بين 0 و24');
  if (has('payday') && !(isInt(patch.payday) && patch.payday >= 0 && patch.payday <= 31)) bad('payday', 'يوم الراتب لازم يكون بين 0 و31');
  if (has('avgMonthsWindow') && !(isInt(patch.avgMonthsWindow) && patch.avgMonthsWindow >= 1 && patch.avgMonthsWindow <= 24)) {
    bad('avgMonthsWindow', 'عدد الشهور لازم يكون بين 1 و24');
  }
  if (has('roundingStep') && !(isInt(patch.roundingStep) && patch.roundingStep >= 1 && patch.roundingStep <= MAX_MINOR)) {
    bad('roundingStep', 'خطوة التقريب لازم تكون رقم صحيح موجب');
  }
  if (has('backupReminderDays') && !(isInt(patch.backupReminderDays) && patch.backupReminderDays >= 0 && patch.backupReminderDays <= 3650)) {
    bad('backupReminderDays', 'عدد أيام تذكير النسخ الاحتياطي غير صحيح');
  }
  for (const [k, allowed] of Object.entries(SETTING_ENUMS)) {
    if (has(k) && !allowed.includes(patch[k])) bad(k, `قيمة غير مدعومة في خانة ${ENUM_LABELS[k]}`);
  }
  if (has('riskProfile') && !Object.prototype.hasOwnProperty.call(RISK_PROFILES, patch.riskProfile)) bad('riskProfile', 'مستوى المخاطرة غير معروف');
  if (has('riskAnswers') && patch.riskAnswers !== null && !(isObj(patch.riskAnswers) || Array.isArray(patch.riskAnswers))) {
    bad('riskAnswers', 'إجابات تقييم المخاطرة غير صحيحة');
  }
  for (const k of ['hawlStartDate', 'metalPricesUpdatedAt']) {
    if (has(k) && patch[k] !== null && !isValidISO(patch[k])) bad(k, k === 'hawlStartDate' ? 'تاريخ بداية الحول غير صحيح' : 'تاريخ تحديث الأسعار غير صحيح');
  }
  if (has('lastBackupAt') && patch.lastBackupAt !== null && !(typeof patch.lastBackupAt === 'string' && Number.isFinite(Date.parse(patch.lastBackupAt)))) {
    bad('lastBackupAt', 'تاريخ آخر نسخة احتياطية غير صحيح');
  }
  if (has('customAllocation') && patch.customAllocation !== null) {
    const ca = patch.customAllocation;
    const values = isObj(ca) ? Object.values(ca) : null;
    if (!values || !values.length || !values.every((v) => inRange(v, 0, 100))) {
      bad('customAllocation', 'التوزيع المخصص لازم يكون نسب بين 0 و100');
    } else if (Math.abs(values.reduce((a, b) => a + b, 0) - 100) > 1) {
      bad('customAllocation', 'مجموع التوزيع المخصص لازم يساوي 100%');
    }
  }
  if (has('expectedReturns')) {
    if (!isObj(patch.expectedReturns)) bad('expectedReturns', 'البيانات المرسلة غير صحيحة');
    else {
      for (const [k, v] of Object.entries(patch.expectedReturns)) {
        if (!inRange(v, 0, 100)) bad(`expectedReturns.${k}`, 'نسبة العائد المتوقع لازم تكون بين 0 و100');
      }
    }
  }
  if (has('metalPrices')) {
    if (!isObj(patch.metalPrices)) bad('metalPrices', 'البيانات المرسلة غير صحيحة');
    else {
      for (const [k, v] of Object.entries(patch.metalPrices)) {
        if (!METAL_KEYS.includes(k)) bad(`metalPrices.${k}`, 'معدن غير معروف');
        else if (!(isNum(v) && v >= 0 && v <= MAX_MINOR)) bad(`metalPrices.${k}`, 'سعر المعدن لازم يكون رقمًا لا يقل عن صفر');
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Ledger invariants: a holding is never sold beyond what is held, and a debt is never repaid
// beyond what is owed. Used by validateState and by the reducer after ledger-affecting edits.
// ---------------------------------------------------------------------------

function cmpDateCreated(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const ca = a.createdAt || ''; const cb = b.createdAt || '';
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Currency rules of transactions (SPEC §13.2). A broken rule makes balances wrong but must never lock the
// app: validateState reports it as a ledger-consistency error (ledger: true), tolerated on load like the others.
// ---------------------------------------------------------------------------

const TX_CURRENCY_MESSAGES = {
  transfer_to_amount_missing: 'التحويل بين حسابين بعملتين مختلفتين محتاج المبلغ اللي وصل بعملة الحساب التاني',
  transfer_to_amount_mismatch: 'التحويل بين حسابين بنفس العملة لازم المبلغ اللي وصل يساوي المبلغ المحوَّل',
  holding_currency: 'الحساب بعملة مختلفة عن عملة الاستثمار، حوّل الفلوس لحساب بنفس العملة الأول',
  debt_currency: 'الحساب بعملة مختلفة عن عملة الدين، حوّل الفلوس لحساب بنفس العملة الأول',
};

const indexItems = (list) => new Map((Array.isArray(list) ? list : []).filter(isObj).map((x) => [x.id, x]));

/**
 * The SPEC §13.2 currency rule a transaction breaks, or null. Returns { code, field, message } (Arabic message):
 *   transfer_to_amount_missing   accounts in different currencies and no valid toAmount   (field 'toAmount')
 *   transfer_to_amount_mismatch  same currency and a toAmount different from amount       (field 'toAmount')
 *   holding_currency             buy/sell/profit from an account in another currency      (field 'accountId')
 *   debt_currency                lend/borrow/repay from an account in another currency    (field 'accountId')
 * income, expense, zakat, charity and adjust may use any account. An entity without a currency is in the base
 * currency; unknown references are not checked here. `lookup` (optional, for bulk checks) =
 * { accounts, holdings, debts }: Maps of id -> entity.
 */
export function txCurrencyIssue(state, tx, lookup = null) {
  if (!isObj(tx) || !isObj(state)) return null;
  const settings = state.settings;
  const find = (coll, id) => (lookup ? lookup[coll].get(id) : indexItems(state[coll]).get(id));
  const issue = (code, field) => ({ code, field, message: TX_CURRENCY_MESSAGES[code] });
  const account = find('accounts', tx.accountId);
  if (!account) return null;
  const cur = itemCurrency(account, settings);
  const def = TX_TYPES[tx.type];
  if (tx.type === 'transfer') {
    const to = find('accounts', tx.toAccountId);
    if (!to) return null;
    const hasTo = isInt(tx.toAmount) && tx.toAmount > 0;
    if (itemCurrency(to, settings) !== cur) return hasTo ? null : issue('transfer_to_amount_missing', 'toAmount');
    return hasTo && tx.toAmount !== tx.amount ? issue('transfer_to_amount_mismatch', 'toAmount') : null;
  }
  if (def && def.needsHolding) {
    const h = find('holdings', tx.holdingId);
    return h && itemCurrency(h, settings) !== cur ? issue('holding_currency', 'accountId') : null;
  }
  if (def && def.needsDebt) {
    const d = find('debts', tx.debtId);
    return d && itemCurrency(d, settings) !== cur ? issue('debt_currency', 'accountId') : null;
  }
  return null;
}

/**
 * { holdings: [id], debts: [id], currency: [txId] } of what makes the ledger inconsistent. Holdings are replayed
 * chronologically (within a day, buys count before sells, as the sell check does); `currency` lists the
 * transactions that break a currency rule (txCurrencyIssue).
 */
export function ledgerViolations(state) {
  const holdings = [];
  const debts = [];
  const txs = [...(state.transactions || [])].sort(cmpDateCreated);
  const byHolding = new Map();
  for (const h of state.holdings || []) byHolding.set(h.id, []);
  const debtTotals = new Map();
  for (const d of state.debts || []) debtTotals.set(d.id, isNum(d.openingAmount) ? d.openingAmount : 0);
  for (const t of txs) {
    if ((t.type === 'buy' || t.type === 'sell') && byHolding.has(t.holdingId)) byHolding.get(t.holdingId).push(t);
    if (debtTotals.has(t.debtId) && isNum(t.amount)) {
      if (t.type === 'lend' || t.type === 'borrow') debtTotals.set(t.debtId, debtTotals.get(t.debtId) + t.amount);
      else if (t.type === 'repay_in' || t.type === 'repay_out') debtTotals.set(t.debtId, debtTotals.get(t.debtId) - t.amount);
    }
  }
  for (const h of state.holdings || []) {
    let qty = isNum(h.openingQuantity) ? h.openingQuantity : 0;
    const list = byHolding.get(h.id);
    let bad = false;
    for (let i = 0; i < list.length && !bad;) {
      let j = i;
      while (j < list.length && list[j].date === list[i].date) j += 1;
      const day = list.slice(i, j);
      for (const t of day) if (t.type === 'buy') qty += Number(t.quantity) || 0;
      for (const t of day) {
        if (t.type !== 'sell') continue;
        const q = Number(t.quantity) || 0;
        if (q > qty + QTY_EPSILON) { bad = true; break; }
        qty -= q;
      }
      i = j;
    }
    if (bad) holdings.push(h.id);
  }
  for (const [id, outstanding] of debtTotals) if (outstanding < 0) debts.push(id);
  const lookup = { accounts: indexItems(state.accounts), holdings: indexItems(state.holdings), debts: indexItems(state.debts) };
  const currency = [];
  for (const t of state.transactions || []) if (txCurrencyIssue(state, t, lookup)) currency.push(t.id);
  return { holdings, debts, currency };
}

// ---------------------------------------------------------------------------
// Validation (used when importing a backup and when loading stored data). Returns Arabic messages.
// errors are fatal; warnings are tolerated. Errors about the consistency of the ledger (selling more
// than held, repaying more than owed, a transaction that breaks a currency rule) carry `ledger: true` so
// callers can treat legacy data leniently; currency-rule errors also carry `currency: true`.
// A missing entity currency means the base currency (migrate fills it); a present one must be a known code.
// ---------------------------------------------------------------------------

const TX_DEBT_DIRECTION = { lend: 'owed_to_me', repay_in: 'owed_to_me', borrow: 'i_owe', repay_out: 'i_owe' };
const isMonth = (m) => m === 'default' || isValidMonthKey(m);
const optISO = (v) => v === null || v === undefined || isValidISO(v);
const badCurrency = (v) => v !== undefined && !isCurrencyCode(v);
const isAmount = (v) => isInt(v) && v > 0 && v <= MAX_MINOR;

const LOOK_ERRORS = { notes: 'الملاحظات لازم تكون نص', icon: 'أيقونة غير صحيحة', color: 'لون غير صحيح' };

export function validateState(state) {
  const errors = [];
  const warnings = [];
  const err = (path, message) => errors.push({ path, message });
  const warn = (path, message) => warnings.push({ path, message });
  if (!isObj(state)) return { ok: false, errors: [{ path: '', message: 'الملف لا يحتوي على بيانات ميزان' }], warnings };
  if (!isObj(state.settings)) err('settings', 'الإعدادات مفقودة');
  for (const c of COLLECTIONS) if (!Array.isArray(state[c])) err(c, `القائمة ${c} مفقودة`);
  if (errors.length) return { ok: false, errors, warnings };
  if (state.meta !== undefined && !isObj(state.meta)) err('meta', 'بيانات الملف الوصفية غير صحيحة');
  for (const e of settingsPatchErrors(state.settings, { strictKeys: false })) err(`settings.${e.path}`, e.message);

  const idSets = {};
  const byId = {};
  for (const c of COLLECTIONS) {
    if (c === 'snapshots') continue;
    const seen = new Set();
    byId[c] = new Map();
    state[c].forEach((item, i) => {
      if (!isObj(item) || !item.id) { err(`${c}[${i}]`, 'عنصر بدون معرّف'); return; }
      if (seen.has(item.id)) err(`${c}[${i}].id`, `معرّف مكرر: ${item.id}`);
      seen.add(item.id);
      byId[c].set(item.id, item);
    });
    idSets[c] = seen;
  }
  if (errors.length) return { ok: false, errors, warnings }; // later checks assume every item is an object
  const goalRef = (p, id) => { if (id && !idSets.goals.has(id)) err(`${p}.goalId`, 'مرتبط بهدف غير موجود'); };

  state.accounts.forEach((a, i) => {
    const p = `accounts[${i}]`;
    if (!hasText(a.name)) err(`${p}.name`, 'اسم الحساب مطلوب');
    if (!ACCOUNT_TYPES[a.type]) err(`${p}.type`, 'نوع حساب غير معروف');
    if (badCurrency(a.currency)) err(`${p}.currency`, 'عملة الحساب غير معروفة');
    if (!isInt(a.openingBalance) || Math.abs(a.openingBalance) > MAX_MINOR) err(`${p}.openingBalance`, 'رصيد افتتاحي غير صحيح');
    if (!isValidISO(a.openingDate)) warn(`${p}.openingDate`, 'تاريخ افتتاح غير صحيح');
    if (a.expectedReturnPct !== null && a.expectedReturnPct !== undefined && !inRange(a.expectedReturnPct, 0, 100)) {
      err(`${p}.expectedReturnPct`, 'نسبة العائد المتوقع غير صحيحة');
    }
    goalRef(p, a.goalId);
  });

  state.categories.forEach((c, i) => {
    if (c.kind !== 'income' && c.kind !== 'expense') err(`categories[${i}].kind`, 'نوع التصنيف غير صحيح');
    if (!hasText(c.name)) err(`categories[${i}].name`, 'اسم التصنيف مطلوب');
  });

  // icons, colors and notes (names are checked above and below): repaired on load like any out-of-range value
  for (const c of Object.keys(LOOKS)) {
    state[c].forEach((item, i) => {
      for (const { field } of lookFixes(c, item)) {
        if (field !== 'name') err(`${c}[${i}].${field}`, LOOK_ERRORS[field]);
      }
    });
  }

  state.holdings.forEach((h, i) => {
    const p = `holdings[${i}]`;
    if (!hasText(h.name)) err(`${p}.name`, 'اسم الاستثمار مطلوب');
    if (!ASSET_CLASSES[h.assetClass]) err(`${p}.assetClass`, 'نوع استثمار غير معروف');
    if (badCurrency(h.currency)) err(`${p}.currency`, 'عملة الاستثمار غير معروفة');
    if (!inRange(h.openingQuantity, 0, MAX_QUANTITY)) err(`${p}.openingQuantity`, 'كمية افتتاحية غير صحيحة');
    if (!isInt(h.openingCost) || h.openingCost < 0 || h.openingCost > MAX_MINOR) err(`${p}.openingCost`, 'تكلفة افتتاحية غير صحيحة');
    if (h.price !== undefined && !inRange(h.price, 0, MAX_MINOR)) err(`${p}.price`, 'سعر غير صحيح');
    if (h.prices !== undefined && !(Array.isArray(h.prices)
      && h.prices.every((q) => isObj(q) && isValidISO(q.date) && inRange(q.price, 0, MAX_MINOR)))) {
      err(`${p}.prices`, 'سجل الأسعار غير صحيح');
    }
    if (h.unit !== undefined && !UNITS[h.unit]) err(`${p}.unit`, 'وحدة غير معروفة');
    if (h.liquidity !== undefined && !LIQUIDITY_LEVELS[h.liquidity]) err(`${p}.liquidity`, 'مستوى سيولة غير معروف');
    if (h.shariaStatus !== undefined && !SHARIA_STATUS[h.shariaStatus]) err(`${p}.shariaStatus`, 'حالة شرعية غير معروفة');
    if (h.priceSource !== undefined && !PRICE_SOURCES[h.priceSource]) err(`${p}.priceSource`, 'مصدر سعر غير معروف');
    // purificationPct null = unknown (not a declared 0%): the purification engine asks for it
    if (h.purificationPct !== undefined && h.purificationPct !== null && !inRange(h.purificationPct, 0, 100)) {
      err(`${p}.purificationPct`, 'النسبة لازم تكون بين 0 و100');
    }
    if (h.zakatablePct !== undefined && !inRange(h.zakatablePct, 0, 100)) err(`${p}.zakatablePct`, 'النسبة لازم تكون بين 0 و100');
    if (h.expectedReturnPct !== null && h.expectedReturnPct !== undefined && !inRange(h.expectedReturnPct, 0, 100)) {
      err(`${p}.expectedReturnPct`, 'نسبة العائد المتوقع غير صحيحة');
    }
    goalRef(p, h.goalId);
  });

  state.transactions.forEach((t, i) => {
    const p = `transactions[${i}]`;
    const def = TX_TYPES[t.type];
    if (!def) { err(`${p}.type`, 'نوع معاملة غير معروف'); return; }
    if (!isValidISO(t.date)) err(`${p}.date`, 'تاريخ غير صحيح');
    if (!isInt(t.amount) || t.amount <= 0 || t.amount > MAX_MINOR) err(`${p}.amount`, 'مبلغ غير صحيح');
    if (!idSets.accounts.has(t.accountId)) err(`${p}.accountId`, 'المعاملة مرتبطة بحساب غير موجود');
    if (t.type === 'transfer' && (!idSets.accounts.has(t.toAccountId) || t.toAccountId === t.accountId)) {
      err(`${p}.toAccountId`, 'حساب التحويل غير صحيح');
    }
    if (t.toAmount !== undefined && t.toAmount !== null) {
      if (t.type !== 'transfer') warn(`${p}.toAmount`, 'مبلغ مستلم على معاملة مش تحويل، ومش بيتحسب');
      else if (!isAmount(t.toAmount)) err(`${p}.toAmount`, 'المبلغ المستلم غير صحيح');
    }
    if (def.needsHolding && !idSets.holdings.has(t.holdingId)) err(`${p}.holdingId`, 'المعاملة مرتبطة باستثمار غير موجود');
    if ((t.type === 'buy' || t.type === 'sell') && !(typeof t.quantity === 'number' && t.quantity > 0 && t.quantity <= MAX_QUANTITY)) {
      err(`${p}.quantity`, 'كمية غير صحيحة');
    }
    if (def.needsDebt) {
      const debt = byId.debts.get(t.debtId);
      if (!debt) err(`${p}.debtId`, 'المعاملة مرتبطة بدين غير موجود');
      else if (debt.direction !== TX_DEBT_DIRECTION[t.type]) err(`${p}.debtId`, 'نوع المعاملة مش مناسب لاتجاه الدين');
    }
    if (def.needsCategory && t.categoryId) {
      const cat = byId.categories.get(t.categoryId);
      if (!cat) warn(`${p}.categoryId`, 'تصنيف غير موجود');
      else if (cat.kind !== t.type) err(`${p}.categoryId`, 'نوع التصنيف مش مناسب لنوع المعاملة');
    }
    if (t.type === 'adjust' && t.direction !== 'in' && t.direction !== 'out') err(`${p}.direction`, 'اتجاه التسوية غير صحيح');
    if (t.type === 'zakat' && !isValidISO(t.hawlKey)) warn(`${p}.hawlKey`, 'دفعة زكاة بدون تاريخ حول');
    goalRef(p, t.goalId);
    if (t.recurringId && !idSets.recurring.has(t.recurringId)) warn(`${p}.recurringId`, 'معاملة متكررة غير موجودة');
  });

  state.debts.forEach((d, i) => {
    const p = `debts[${i}]`;
    if (!hasText(d.person)) err(`${p}.person`, 'اسم الشخص مطلوب');
    if (!DEBT_DIRECTIONS[d.direction]) err(`${p}.direction`, 'اتجاه دين غير معروف');
    if (!DEBT_KINDS[d.kind]) err(`${p}.kind`, 'نوع دين غير معروف');
    if (badCurrency(d.currency)) err(`${p}.currency`, 'عملة الدين غير معروفة');
    if (!isInt(d.openingAmount) || d.openingAmount < 0 || d.openingAmount > MAX_MINOR) err(`${p}.openingAmount`, 'مبلغ افتتاحي غير صحيح');
    if (!isValidISO(d.date)) err(`${p}.date`, 'تاريخ الدين غير صحيح');
    if (!optISO(d.dueDate)) err(`${p}.dueDate`, 'تاريخ استحقاق غير صحيح');
    if (d.installments !== undefined && !(Array.isArray(d.installments)
      && d.installments.every((n) => isObj(n) && isValidISO(n.dueDate) && isInt(n.amount) && n.amount > 0))) {
      err(`${p}.installments`, 'الأقساط غير صحيحة');
    }
  });

  state.recurring.forEach((r, i) => {
    const p = `recurring[${i}]`;
    if (!RECURRING_FREQUENCIES[r.frequency]) err(`${p}.frequency`, 'تكرار غير معروف');
    if (!isObj(r.template)) { err(`${p}.template`, 'قالب المعاملة المتكررة مفقود'); return; }
    const t = r.template;
    if (!TX_TYPES[t.type]) err(`${p}.template.type`, 'نوع معاملة غير معروف');
    if (!isInt(t.amount) || t.amount < 0 || t.amount > MAX_MINOR) err(`${p}.template.amount`, 'مبلغ غير صحيح');
    if (t.toAmount !== undefined && t.toAmount !== null && !isAmount(t.toAmount)) err(`${p}.template.toAmount`, 'المبلغ المستلم غير صحيح');
    // dangling references only make the rule unpostable (it is skipped and left for the user): a warning
    if (t.accountId && !idSets.accounts.has(t.accountId)) warn(`${p}.template.accountId`, 'مرتبط بحساب غير موجود');
    if (t.toAccountId && !idSets.accounts.has(t.toAccountId)) warn(`${p}.template.toAccountId`, 'مرتبط بحساب غير موجود');
    if (t.debtId && !idSets.debts.has(t.debtId)) warn(`${p}.template.debtId`, 'مرتبط بدين غير موجود');
    if (t.categoryId && !idSets.categories.has(t.categoryId)) warn(`${p}.template.categoryId`, 'تصنيف غير موجود');
    if (!isInt(r.interval) || r.interval < 1 || r.interval > MAX_INTERVAL) err(`${p}.interval`, 'فاصل التكرار غير صحيح');
    for (const k of ['startDate', 'nextDate']) if (!isValidISO(r[k])) err(`${p}.${k}`, 'تاريخ غير صحيح');
    if (!optISO(r.endDate)) err(`${p}.endDate`, 'تاريخ نهاية غير صحيح');
  });

  state.goals.forEach((g, i) => {
    const p = `goals[${i}]`;
    if (!hasText(g.name)) err(`${p}.name`, 'اسم الهدف مطلوب');
    if (badCurrency(g.currency)) err(`${p}.currency`, 'عملة الهدف غير معروفة');
    if (!isInt(g.targetAmount) || g.targetAmount < 0 || g.targetAmount > MAX_MINOR) err(`${p}.targetAmount`, 'مبلغ الهدف غير صحيح');
    if (![1, 2, 3].includes(g.priority)) err(`${p}.priority`, 'أولوية الهدف غير صحيحة');
    if (!optISO(g.targetDate)) err(`${p}.targetDate`, 'تاريخ الهدف غير صحيح');
  });

  state.zakatRecords.forEach((z, i) => {
    const p = `zakatRecords[${i}]`;
    if (!isValidISO(z.hawlEnd)) err(`${p}.hawlEnd`, 'تاريخ نهاية الحول غير صحيح');
    if (!optISO(z.hawlStart)) err(`${p}.hawlStart`, 'تاريخ بداية الحول غير صحيح');
    if (badCurrency(z.currency)) err(`${p}.currency`, 'عملة سجل الزكاة غير معروفة');
    for (const k of ['nisab', 'zakatable', 'deductions', 'net', 'due']) {
      if (!isInt(z[k]) || z[k] < 0 || z[k] > MAX_MINOR) err(`${p}.${k}`, 'مبلغ غير صحيح في سجل الزكاة');
    }
    if (!inRange(z.rate, 0, 100)) err(`${p}.rate`, 'نسبة الزكاة غير صحيحة');
    // both optional (older records have neither); zakat falls back to `due` in `currency`, valued on hawlEnd
    if (z.dueByCurrency !== undefined && z.dueByCurrency !== null) {
      if (!isObj(z.dueByCurrency)) warn(`${p}.dueByCurrency`, 'تقسيم الزكاة على العملات غير صحيح');
      else {
        for (const [code, v] of Object.entries(z.dueByCurrency)) {
          if (!isCurrencyCode(code) || !isInt(v) || v < 0 || v > MAX_MINOR) warn(`${p}.dueByCurrency.${code}`, 'مبلغ غير صحيح في تقسيم الزكاة على العملات');
        }
      }
    }
    if (z.valuationDate !== undefined && z.valuationDate !== null
      && (!isValidISO(z.valuationDate) || (isValidISO(z.hawlEnd) && z.valuationDate > z.hawlEnd))) {
      warn(`${p}.valuationDate`, 'تاريخ تقييم الزكاة غير صحيح');
    }
  });

  state.snapshots.forEach((s, i) => {
    const p = `snapshots[${i}]`;
    if (!isObj(s)) { err(p, 'لقطة غير صحيحة'); return; }
    if (!isValidMonthKey(s.month)) err(`${p}.month`, 'شهر اللقطة غير صحيح');
    if (!optISO(s.date)) err(`${p}.date`, 'تاريخ اللقطة غير صحيح');
    if (badCurrency(s.currency)) err(`${p}.currency`, 'عملة اللقطة غير معروفة');
    for (const k of ['netWorth', 'cash', 'investments', 'receivables', 'liabilities']) {
      if (!isInt(s[k])) err(`${p}.${k}`, 'قيمة غير صحيحة في اللقطة');
    }
  });

  if (state.budgets !== undefined) {
    if (!isObj(state.budgets)) err('budgets', 'الميزانيات غير صحيحة');
    else {
      for (const [month, map] of Object.entries(state.budgets)) {
        if (!isMonth(month)) { err(`budgets.${month}`, 'شهر ميزانية غير صحيح'); continue; }
        if (!isObj(map)) { err(`budgets.${month}`, 'الميزانية غير صحيحة'); continue; }
        for (const [cat, amount] of Object.entries(map)) {
          if (!isInt(amount) || amount < 0 || amount > MAX_MINOR) err(`budgets.${month}.${cat}`, 'مبلغ الميزانية غير صحيح');
        }
      }
    }
  }

  if (!errors.length) {
    const v = ledgerViolations(state);
    for (const id of v.holdings) {
      errors.push({ path: `holdings.${id}`, message: 'كمية المبيع أكبر من الكمية المتاحة في أحد الاستثمارات', ledger: true });
    }
    for (const id of v.debts) {
      errors.push({ path: `debts.${id}`, message: 'المبلغ المسدّد أكبر من الدين في أحد الديون', ledger: true });
    }
    // currency rules (SPEC §13.2): wrong balances, never a reason to lock the app
    state.transactions.forEach((t, i) => {
      const issue = txCurrencyIssue(state, t, byId);
      if (issue) errors.push({ path: `transactions[${i}].${issue.field}`, message: issue.message, ledger: true, currency: true });
    });
  }
  return { ok: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Repair: one bad stored value must never make the whole state unusable (SPEC §7.2).
// ---------------------------------------------------------------------------

/** Default of a settings key (or of one key inside an object setting), or undefined when there is none. */
function defaultSetting(key, sub) {
  const d = DEFAULT_SETTINGS[key];
  if (sub === undefined) return d === undefined ? undefined : clone(d);
  return isObj(d) && d[sub] !== undefined ? clone(d[sub]) : undefined;
}

/**
 * Fixes the out-of-range values validateState rejects that an older version or a bad request could have stored,
 * keeping everything else as it is: a settings value its validation rejects goes back to its default (an unknown
 * key inside an object setting is dropped); invalid price points of a holding are dropped (the newest
 * MAX_PRICE_HISTORY kept) and an invalid current price falls back to the newest valid point (else 0, no date);
 * a recurring interval is brought into 1..MAX_INTERVAL and a rule whose next date cannot be read is paused (its
 * next date back to its start); an invalid budget amount is dropped; the icon, color, name or notes of an account,
 * category or goal that its factory would not have made is replaced as migrate() does (lookFixes). Never touches
 * money already recorded (transactions, balances, debts, zakat records). Pure: the input is not mutated.
 * Returns { state, fixes: [{ path, message }] } (state is the input itself when nothing was fixed).
 */
export function repairState(state) {
  const fixes = [];
  if (!isObj(state)) return { state, fixes };
  const out = { ...state };
  const fix = (path, message) => fixes.push({ path, message });

  if (isObj(state.settings)) {
    const errs = settingsPatchErrors(state.settings, { strictKeys: false });
    if (errs.length) {
      const settings = { ...state.settings };
      for (const e of errs) {
        const [key, rest] = String(e.path).split(/\.(.*)/s);
        const top = key.replace(/\[\d+\]$/, '');
        if (rest !== undefined && isObj(settings[top])) {
          const inner = { ...settings[top] };
          const d = defaultSetting(top, rest);
          if (d === undefined) delete inner[rest]; else inner[rest] = d;
          settings[top] = inner;
        } else {
          const d = defaultSetting(top);
          if (d === undefined) delete settings[top]; else settings[top] = d;
        }
        fix(`settings.${e.path}`, 'رجّعنا إعداد قيمته مش منطقية لقيمته الافتراضية');
      }
      out.settings = settings;
    }
  }

  if (Array.isArray(state.holdings)) {
    let changed = false;
    const holdings = state.holdings.map((h, i) => {
      if (!isObj(h)) return h;
      let next = h;
      if (h.prices !== undefined && !(Array.isArray(h.prices) && h.prices.every(isValidPricePoint))) {
        next = { ...next, prices: normalizePrices(h.prices) };
        fix(`holdings[${i}].prices`, 'شلنا أسعار مش منطقية من سجل أسعار استثمار');
      }
      if (next.price !== undefined && !inRange(next.price, 0, MAX_MINOR)) {
        const last = normalizePrices(next.prices).at(-1);
        next = { ...next, price: last ? last.price : 0, priceDate: last ? last.date : null };
        fix(`holdings[${i}].price`, 'رجّعنا سعر استثمار مش منطقي لآخر سعر صحيح متسجّل');
      }
      if (next !== h) changed = true;
      return next;
    });
    if (changed) out.holdings = holdings;
  }

  if (Array.isArray(state.recurring)) {
    let changed = false;
    const recurring = state.recurring.map((r, i) => {
      if (!isObj(r)) return r;
      let next = r;
      if (!isInt(r.interval) || r.interval < 1 || r.interval > MAX_INTERVAL) {
        const interval = isNum(r.interval) ? Math.min(MAX_INTERVAL, Math.max(1, Math.round(r.interval))) : 1;
        next = { ...next, interval };
        fix(`recurring[${i}].interval`, `خلّينا فاصل تكرار معاملة متكررة بين 1 و${MAX_INTERVAL}`);
      }
      if (!isValidISO(next.nextDate) && isValidISO(next.startDate)) {
        next = { ...next, nextDate: next.startDate, active: false };
        fix(`recurring[${i}].nextDate`, 'وقّفنا معاملة متكررة تاريخها الجاي مش مفهوم، راجعها من الإعدادات');
      }
      if (next !== r) changed = true;
      return next;
    });
    if (changed) out.recurring = recurring;
  }

  for (const c of Object.keys(LOOKS)) {
    if (!Array.isArray(state[c])) continue;
    let changed = false;
    const items = state[c].map((item, i) => {
      if (!isObj(item)) return item;
      const fixesHere = lookFixes(c, item);
      if (!fixesHere.length) return item;
      changed = true;
      const next = { ...item };
      for (const { field, value } of fixesHere) {
        next[field] = value;
        fix(`${c}[${i}].${field}`, LOOK_FIX_MESSAGES[field](LOOKS[c].what));
      }
      return next;
    });
    if (changed) out[c] = items;
  }

  if (isObj(state.budgets)) {
    let budgets = state.budgets;
    for (const [month, map] of Object.entries(state.budgets)) {
      if (!isObj(map)) continue;
      const bad = Object.entries(map).filter(([, amount]) => !(isInt(amount) && amount >= 0 && amount <= MAX_MINOR));
      if (!bad.length) continue;
      const kept = { ...map };
      for (const [cat] of bad) {
        delete kept[cat];
        fix(`budgets.${month}.${cat}`, 'شلنا مبلغ ميزانية مش منطقي');
      }
      budgets = { ...budgets, [month]: kept };
    }
    if (budgets !== state.budgets) out.budgets = budgets;
  }

  return { state: fixes.length ? out : state, fixes };
}

/**
 * migrate + validateState + repairState for stored or imported data: { state, fixes, warnings } when usable (only
 * ledger-consistency errors may remain, SPEC §7.2), or { state: null, errors } when the data cannot be used even
 * after repair. Throws what migrate throws (not an object, a newer schema version).
 */
export function loadableState(raw) {
  const migrated = migrate(raw);
  let result = validateState(migrated);
  if (!result.errors.some((e) => !e.ledger)) return { state: migrated, fixes: [], warnings: result.warnings, errors: result.errors };
  const repaired = repairState(migrated);
  if (!repaired.fixes.length) return { state: null, fixes: [], warnings: result.warnings, errors: result.errors };
  result = validateState(repaired.state);
  if (result.errors.some((e) => !e.ledger)) return { state: null, fixes: repaired.fixes, warnings: result.warnings, errors: result.errors };
  return { state: repaired.state, fixes: repaired.fixes, warnings: result.warnings, errors: result.errors };
}
