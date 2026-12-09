// State shape, entity factories, migration and validation.
// The whole app state is ONE plain JSON object (see createEmptyState).

import {
  SCHEMA_VERSION, APP_VERSION, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, ACCOUNT_TYPES, TX_TYPES,
  ASSET_CLASSES, UNITS, PRICE_SOURCES, SHARIA_STATUS, DEBT_DIRECTIONS, DEBT_KINDS,
  RECURRING_FREQUENCIES, LIQUIDITY_LEVELS, RISK_PROFILES,
} from './constants.js';
import { isValidISO, isValidMonthKey } from './dates.js';

export { SCHEMA_VERSION };

/** Sanity caps so sums of minor units can never lose precision (1e13 minor = 100 billion EGP). */
export const MAX_MINOR = 1e13;
export const MAX_QUANTITY = 1e12;
const QTY_EPSILON = 1e-6;

const COLLECTIONS = ['accounts', 'categories', 'transactions', 'holdings', 'recurring', 'goals', 'debts', 'zakatRecords', 'snapshots'];

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
const str = (v, d = '') => (v === undefined || v === null ? d : String(v).trim());
const intOr = (v, d) => (Number.isSafeInteger(v) ? v : d);
const numOr = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isoOr = (v, d) => (isValidISO(v) ? v : d);
const pick = (v, allowed, d) => (Object.prototype.hasOwnProperty.call(allowed, v) ? v : d);

/** env = { uid: (prefix) => string, now: ISO timestamp, today: ISO date } */
function envDefaults(env = {}) {
  const now = env.now || new Date().toISOString();
  return {
    uid: env.uid || ((p) => `${p}_${Math.random().toString(36).slice(2, 10)}`),
    now,
    today: env.today || now.slice(0, 10),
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
    openingBalance: intOr(data.openingBalance, 0),
    openingDate: isoOr(data.openingDate, e.today),
    expectedReturnPct: type === 'savings' ? numOr(data.expectedReturnPct, null) : null,
    isEmergencyFund: typeof data.isEmergencyFund === 'boolean' ? data.isEmergencyFund : type === 'savings',
    goalId: data.goalId || null,
    color: data.color || null,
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
    icon: data.icon || (kind === 'income' ? '➕' : '📦'),
    color: data.color || '#64748b',
    essential: kind === 'expense' ? !!data.essential : false,
    dispose: kind === 'income' ? !!data.dispose : false,
    system: !!data.system,
    archived: !!data.archived,
  };
}

/** Keeps only the fields that are meaningful for the transaction type. */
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
  if (type === 'transfer') tx.toAccountId = data.toAccountId || null;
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

export function makeHolding(data = {}, env) {
  const e = envDefaults(env);
  const assetClass = pick(data.assetClass, ASSET_CLASSES, 'other');
  const cls = ASSET_CLASSES[assetClass];
  return {
    id: data.id || e.uid('hld'),
    name: str(data.name) || cls.label,
    assetClass,
    institution: str(data.institution),
    unit: pick(data.unit, UNITS, cls.unit),
    karat: assetClass === 'gold' ? (pick(String(data.karat), { 24: 1, 21: 1, 18: 1 }, null) ? Number(data.karat) : null) : null,
    openingQuantity: Math.max(0, numOr(data.openingQuantity, 0)),
    openingCost: Math.max(0, intOr(data.openingCost, 0)),
    openingDate: isoOr(data.openingDate, e.today),
    price: Math.max(0, numOr(data.price, 0)), // minor units per unit (may be fractional, e.g. fund NAV)
    priceDate: isoOr(data.priceDate, null),
    priceSource: pick(data.priceSource, PRICE_SOURCES, 'manual'),
    prices: Array.isArray(data.prices) ? data.prices.filter((p) => isValidISO(p?.date) && numOr(p?.price, -1) >= 0) : [],
    expectedReturnPct: numOr(data.expectedReturnPct, null), // null -> settings.expectedReturns[assetClass]
    maturityDate: isoOr(data.maturityDate, null),
    liquidity: pick(data.liquidity, LIQUIDITY_LEVELS, cls.liquidity),
    bucket: data.bucket === 'emergency' || data.bucket === 'long' ? data.bucket : null,
    goalId: data.goalId || null,
    shariaStatus: pick(data.shariaStatus, SHARIA_STATUS, cls.status),
    purificationPct: Math.min(100, Math.max(0, numOr(data.purificationPct, 0))),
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
    icon: data.icon || '🎯',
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

export function makeRecurring(data = {}, env) {
  const e = envDefaults(env);
  const t = isObj(data.template) ? data.template : {};
  const startDate = isoOr(data.startDate, e.today);
  return {
    id: data.id || e.uid('rec'),
    name: str(data.name),
    template: {
      type: ['income', 'expense', 'transfer', 'charity', 'zakat', 'repay_out'].includes(t.type) ? t.type : 'expense',
      amount: Math.max(0, intOr(t.amount, 0)),
      accountId: t.accountId || null,
      toAccountId: t.toAccountId || null,
      categoryId: t.categoryId || null,
      debtId: t.debtId || null,
      note: str(t.note),
    },
    frequency: pick(data.frequency, RECURRING_FREQUENCIES, 'monthly'),
    interval: Math.max(1, intOr(data.interval, 1)),
    startDate,
    nextDate: isoOr(data.nextDate, startDate),
    endDate: isoOr(data.endDate, null),
    autoPost: !!data.autoPost,
    active: data.active !== false,
    createdAt: data.createdAt || e.now,
  };
}

export function makeZakatRecord(data = {}, env) {
  const e = envDefaults(env);
  return {
    id: data.id || e.uid('zk'),
    hawlStart: isoOr(data.hawlStart, null),
    hawlEnd: isoOr(data.hawlEnd, e.today), // the due date; zakat payments reference it via tx.hawlKey
    calculatedAt: data.calculatedAt || e.now,
    nisab: intOr(data.nisab, 0),
    rate: numOr(data.rate, 2.5),
    zakatable: intOr(data.zakatable, 0),
    deductions: intOr(data.deductions, 0),
    net: intOr(data.net, 0),
    due: Math.max(0, intOr(data.due, 0)),
    breakdown: Array.isArray(data.breakdown) ? clone(data.breakdown) : [],
    note: str(data.note),
  };
}

export function makeSnapshot(data = {}) {
  return {
    month: isValidMonthKey(data.month) ? data.month : String(data.date || '').slice(0, 7),
    date: isoOr(data.date, null),
    netWorth: intOr(data.netWorth, 0),
    cash: intOr(data.cash, 0),
    investments: intOr(data.investments, 0),
    receivables: intOr(data.receivables, 0),
    liabilities: intOr(data.liabilities, 0),
  };
}

// ---------------------------------------------------------------------------
// Migration: upgrade any older/partial state to the current shape.
// ---------------------------------------------------------------------------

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
  for (const c of COLLECTIONS) out[c] = Array.isArray(s[c]) ? s[c] : [];
  out.budgets = isObj(s.budgets) ? s.budgets : { default: {} };
  if (!isObj(out.budgets.default)) out.budgets.default = {};
  // make sure every system category exists (older backups, or deleted by mistake)
  const ids = new Set(out.categories.map((c) => c.id));
  for (const c of DEFAULT_CATEGORIES) if (!ids.has(c.id)) out.categories.push(makeCategory({ ...c, system: true }));
  return out;
}

// ---------------------------------------------------------------------------
// Settings validation (shared by the reducer's settings/update and validateState)
// ---------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const inRange = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

const PCT_KEYS = ['operatingBufferPct', 'minOperatingPct', 'savingsTargetPct', 'inflationPct'];
const AMOUNT_KEYS = ['estimatedMonthlyIncome', 'estimatedMonthlyExpenses', 'minActionAmount'];
const BOOL_KEYS = ['hideAmounts', 'zakatDeductDebts', 'purifyCapitalGains'];
const SETTING_ENUMS = {
  digits: ['latn', 'arab'],
  theme: ['auto', 'light', 'dark'],
  nisabBasis: ['gold', 'silver'],
  zakatCalendar: ['hijri', 'gregorian'],
  zakatJewelry: ['exempt', 'zakatable'],
};
const ENUM_LABELS = {
  digits: 'نوع الأرقام', theme: 'المظهر', nisabBasis: 'أساس النصاب', zakatCalendar: 'تقويم الزكاة', zakatJewelry: 'زكاة الحلي',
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
  if (has('currency') && !hasText(patch.currency)) bad('currency', 'العملة غير صحيحة');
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

/**
 * { holdings: [id], debts: [id] } of entities whose ledger is inconsistent. Holdings are replayed
 * chronologically (within a day, buys count before sells, as the sell check does).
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
  return { holdings, debts };
}

// ---------------------------------------------------------------------------
// Validation (used when importing a backup and when loading stored data). Returns Arabic messages.
// errors are fatal; warnings are tolerated. Errors about the consistency of the ledger (selling more
// than held, repaying more than owed) carry `ledger: true` so callers can treat legacy data leniently.
// ---------------------------------------------------------------------------

const TX_DEBT_DIRECTION = { lend: 'owed_to_me', repay_in: 'owed_to_me', borrow: 'i_owe', repay_out: 'i_owe' };
const isMonth = (m) => m === 'default' || isValidMonthKey(m);
const optISO = (v) => v === null || v === undefined || isValidISO(v);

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

  state.holdings.forEach((h, i) => {
    const p = `holdings[${i}]`;
    if (!hasText(h.name)) err(`${p}.name`, 'اسم الاستثمار مطلوب');
    if (!ASSET_CLASSES[h.assetClass]) err(`${p}.assetClass`, 'نوع استثمار غير معروف');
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
    for (const k of ['purificationPct', 'zakatablePct']) {
      if (h[k] !== undefined && !inRange(h[k], 0, 100)) err(`${p}.${k}`, 'النسبة لازم تكون بين 0 و100');
    }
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
    // dangling references only make the rule unpostable (it is skipped and left for the user): a warning
    if (t.accountId && !idSets.accounts.has(t.accountId)) warn(`${p}.template.accountId`, 'مرتبط بحساب غير موجود');
    if (t.toAccountId && !idSets.accounts.has(t.toAccountId)) warn(`${p}.template.toAccountId`, 'مرتبط بحساب غير موجود');
    if (t.debtId && !idSets.debts.has(t.debtId)) warn(`${p}.template.debtId`, 'مرتبط بدين غير موجود');
    if (t.categoryId && !idSets.categories.has(t.categoryId)) warn(`${p}.template.categoryId`, 'تصنيف غير موجود');
    if (!isInt(r.interval) || r.interval < 1) err(`${p}.interval`, 'فاصل التكرار غير صحيح');
    for (const k of ['startDate', 'nextDate']) if (!isValidISO(r[k])) err(`${p}.${k}`, 'تاريخ غير صحيح');
    if (!optISO(r.endDate)) err(`${p}.endDate`, 'تاريخ نهاية غير صحيح');
  });

  state.goals.forEach((g, i) => {
    const p = `goals[${i}]`;
    if (!hasText(g.name)) err(`${p}.name`, 'اسم الهدف مطلوب');
    if (!isInt(g.targetAmount) || g.targetAmount < 0 || g.targetAmount > MAX_MINOR) err(`${p}.targetAmount`, 'مبلغ الهدف غير صحيح');
    if (![1, 2, 3].includes(g.priority)) err(`${p}.priority`, 'أولوية الهدف غير صحيحة');
    if (!optISO(g.targetDate)) err(`${p}.targetDate`, 'تاريخ الهدف غير صحيح');
  });

  state.zakatRecords.forEach((z, i) => {
    const p = `zakatRecords[${i}]`;
    if (!isValidISO(z.hawlEnd)) err(`${p}.hawlEnd`, 'تاريخ نهاية الحول غير صحيح');
    if (!optISO(z.hawlStart)) err(`${p}.hawlStart`, 'تاريخ بداية الحول غير صحيح');
    for (const k of ['nisab', 'zakatable', 'deductions', 'net', 'due']) {
      if (!isInt(z[k]) || z[k] < 0 || z[k] > MAX_MINOR) err(`${p}.${k}`, 'مبلغ غير صحيح في سجل الزكاة');
    }
    if (!inRange(z.rate, 0, 100)) err(`${p}.rate`, 'نسبة الزكاة غير صحيحة');
  });

  state.snapshots.forEach((s, i) => {
    const p = `snapshots[${i}]`;
    if (!isObj(s)) { err(p, 'لقطة غير صحيحة'); return; }
    if (!isValidMonthKey(s.month)) err(`${p}.month`, 'شهر اللقطة غير صحيح');
    if (!optISO(s.date)) err(`${p}.date`, 'تاريخ اللقطة غير صحيح');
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
  }
  return { ok: errors.length === 0, errors, warnings };
}
