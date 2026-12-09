// State shape, entity factories, migration and validation.
// The whole app state is ONE plain JSON object (see createEmptyState).

import {
  SCHEMA_VERSION, APP_VERSION, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, ACCOUNT_TYPES, TX_TYPES,
  ASSET_CLASSES, UNITS, PRICE_SOURCES, SHARIA_STATUS, DEBT_DIRECTIONS, DEBT_KINDS,
  RECURRING_FREQUENCIES, LIQUIDITY_LEVELS,
} from './constants.js';
import { isValidISO, isValidMonthKey } from './dates.js';

export { SCHEMA_VERSION };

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
// Validation (used when importing a backup). Returns Arabic messages.
// errors are fatal; warnings are tolerated.
// ---------------------------------------------------------------------------

export function validateState(state) {
  const errors = [];
  const warnings = [];
  const err = (path, message) => errors.push({ path, message });
  const warn = (path, message) => warnings.push({ path, message });
  if (!isObj(state)) return { ok: false, errors: [{ path: '', message: 'الملف لا يحتوي على بيانات ميزان' }], warnings };
  if (!isObj(state.settings)) err('settings', 'الإعدادات مفقودة');
  for (const c of COLLECTIONS) if (!Array.isArray(state[c])) err(c, `القائمة ${c} مفقودة`);
  if (errors.length) return { ok: false, errors, warnings };

  const idSets = {};
  for (const c of COLLECTIONS) {
    if (c === 'snapshots') continue;
    const seen = new Set();
    state[c].forEach((item, i) => {
      if (!isObj(item) || !item.id) { err(`${c}[${i}]`, 'عنصر بدون معرّف'); return; }
      if (seen.has(item.id)) err(`${c}[${i}].id`, `معرّف مكرر: ${item.id}`);
      seen.add(item.id);
    });
    idSets[c] = seen;
  }

  state.accounts.forEach((a, i) => {
    if (!ACCOUNT_TYPES[a.type]) err(`accounts[${i}].type`, 'نوع حساب غير معروف');
    if (!isInt(a.openingBalance)) err(`accounts[${i}].openingBalance`, 'رصيد افتتاحي غير صحيح');
    if (!isValidISO(a.openingDate)) warn(`accounts[${i}].openingDate`, 'تاريخ افتتاح غير صحيح');
  });

  state.holdings.forEach((h, i) => {
    if (!ASSET_CLASSES[h.assetClass]) err(`holdings[${i}].assetClass`, 'نوع استثمار غير معروف');
    if (typeof h.openingQuantity !== 'number' || h.openingQuantity < 0) err(`holdings[${i}].openingQuantity`, 'كمية افتتاحية غير صحيحة');
    if (!isInt(h.openingCost) || h.openingCost < 0) err(`holdings[${i}].openingCost`, 'تكلفة افتتاحية غير صحيحة');
  });

  state.transactions.forEach((t, i) => {
    const p = `transactions[${i}]`;
    const def = TX_TYPES[t.type];
    if (!def) { err(`${p}.type`, 'نوع معاملة غير معروف'); return; }
    if (!isValidISO(t.date)) err(`${p}.date`, 'تاريخ غير صحيح');
    if (!isInt(t.amount) || t.amount <= 0) err(`${p}.amount`, 'مبلغ غير صحيح');
    if (!idSets.accounts.has(t.accountId)) err(`${p}.accountId`, 'المعاملة مرتبطة بحساب غير موجود');
    if (t.type === 'transfer' && (!idSets.accounts.has(t.toAccountId) || t.toAccountId === t.accountId)) {
      err(`${p}.toAccountId`, 'حساب التحويل غير صحيح');
    }
    if (def.needsHolding && !idSets.holdings.has(t.holdingId)) err(`${p}.holdingId`, 'المعاملة مرتبطة باستثمار غير موجود');
    if ((t.type === 'buy' || t.type === 'sell') && !(typeof t.quantity === 'number' && t.quantity > 0)) err(`${p}.quantity`, 'كمية غير صحيحة');
    if (def.needsDebt && !idSets.debts.has(t.debtId)) err(`${p}.debtId`, 'المعاملة مرتبطة بدين غير موجود');
    if (def.needsCategory && t.categoryId && !idSets.categories.has(t.categoryId)) warn(`${p}.categoryId`, 'تصنيف غير موجود');
  });

  state.debts.forEach((d, i) => {
    if (!DEBT_DIRECTIONS[d.direction]) err(`debts[${i}].direction`, 'اتجاه دين غير معروف');
  });
  state.recurring.forEach((r, i) => {
    if (!RECURRING_FREQUENCIES[r.frequency]) err(`recurring[${i}].frequency`, 'تكرار غير معروف');
  });
  return { ok: errors.length === 0, errors, warnings };
}
