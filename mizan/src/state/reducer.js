// Pure state reducer. reduce(state, action, env) -> newState. Never mutates `state`; only the
// collections/items that change are copied. Invalid input throws ValidationError (Arabic message).
// env = { uid: (prefix) => id, now: ISO timestamp, today: ISO date }.
// Currencies (SPEC §13.5): accounts, holdings, debts and goals carry a currency (default: the base currency,
// settings.currency). Money crosses currencies only through a transfer that records the amount received
// (toAmount); exchange rates change only through fx/setRate and fx/deleteRate, the base only through
// settings/setBaseCurrency.

import {
  FALLBACK_CATEGORY, TX_TYPES, RECURRING_FREQUENCIES, DEBT_DIRECTIONS, DEBT_KINDS, ACCOUNT_TYPES,
  ASSET_CLASSES, UNITS, PRICE_SOURCES, LIQUIDITY_LEVELS, SHARIA_STATUS,
} from '../core/constants.js';
import { FX_PIVOT, isCurrencyCode, currencyInfo } from '../core/currencies.js';
import {
  baseCurrency, itemCurrency, convertInfo, convertPrice, metalPricesCurrency, normalizeRate, upsertRate, removeRate,
} from '../core/fx.js';
import { roundMinor } from '../core/money.js';
import { isValidISO, isValidMonthKey } from '../core/dates.js';
import {
  createEmptyState, loadableState, makeAccount, makeCategory, makeTransaction, makeHolding,
  makeGoal, makeDebt, makeRecurring, makeZakatRecord, makeSnapshot, settingsPatchErrors, ledgerViolations,
  txCurrencyIssue, isValidPricePoint, MAX_MINOR, MAX_QUANTITY, MAX_INTERVAL, MAX_PRICE_HISTORY, MAX_NAME_LENGTH,
  MAX_NOTE_LENGTH,
} from '../core/schema.js';
import { holdingPositions, debtBalances } from '../domain/ledger.js';
import { nextOccurrence, materializeRecurring } from '../domain/recurring.js';

export class ValidationError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

const fail = (message, field) => { throw new ValidationError(message, field); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const QTY_EPSILON = 1e-6;
const MAX_TAGS = 20;
const MSG_NOT_FOUND = 'العنصر المطلوب غير موجود';

// ---------------------------------------------------------------------------
// Small immutable helpers
// ---------------------------------------------------------------------------

function withMeta(state, changes, env) {
  return { ...state, ...changes, meta: { ...(changes.meta || state.meta), updatedAt: env.now } };
}

function findIn(list, id) {
  const item = list.find((x) => x.id === id);
  if (!item) fail(MSG_NOT_FOUND, 'id');
  return item;
}

const replaceById = (list, id, next) => list.map((x) => (x.id === id ? next : x));
const without = (list, id) => list.filter((x) => x.id !== id);

function requirePatch(action) {
  if (!isObj(action.patch)) fail('بيانات التعديل غير صحيحة', 'patch');
  return action.patch;
}

function requireObj(value, field) {
  if (!isObj(value)) fail('البيانات المرسلة غير صحيحة', field);
  return value;
}

// Field validators for entity input: a key that is absent (undefined) keeps its default, but a key
// that is present must be valid; nothing is silently coerced.
const present = (raw, k) => raw[k] !== undefined;

function reqInt(raw, k, message, { min = 0, max = MAX_MINOR } = {}) {
  if (present(raw, k) && !(isInt(raw[k]) && raw[k] >= min && raw[k] <= max)) fail(message, k);
}

function reqNum(raw, k, message, { min = 0, max = MAX_MINOR, nullable = false } = {}) {
  if (!present(raw, k) || (nullable && raw[k] === null)) return;
  if (!(isNum(raw[k]) && raw[k] >= min && raw[k] <= max)) fail(message, k);
}

function reqEnum(raw, k, allowed, message) {
  if (present(raw, k) && !Object.prototype.hasOwnProperty.call(allowed, raw[k])) fail(message, k);
}

/** Date fields: absent or '' keep the default; null is accepted only when `nullable`. */
function reqDate(raw, k, message, { nullable = false } = {}) {
  if (!present(raw, k) || raw[k] === '') return;
  if (raw[k] === null) { if (!nullable) fail(message, k); return; }
  if (!isValidISO(raw[k])) fail(message, k);
}

const MSG_PCT = 'النسبة لازم تكون بين 0 و100';

/** An icon, when given, must be text (an emoji): an object or a number is refused, not stored (null = the default). */
function reqIcon(raw) {
  if (present(raw, 'icon') && raw.icon !== null && typeof raw.icon !== 'string') fail('الأيقونة لازم تكون إيموجي', 'icon');
}

/** Free text of an entity: every stored item stays far below the storage limit of one document (SPEC §7.1). */
const TEXT_LIMITS = {
  name: [MAX_NAME_LENGTH, `الاسم طويل قوي، الحد ${MAX_NAME_LENGTH} حرف`],
  person: [MAX_NAME_LENGTH, `الاسم طويل قوي، الحد ${MAX_NAME_LENGTH} حرف`],
  institution: [MAX_NAME_LENGTH, `اسم البنك أو الشركة طويل قوي، الحد ${MAX_NAME_LENGTH} حرف`],
  icon: [MAX_NAME_LENGTH, 'الأيقونة طويلة قوي'],
  color: [MAX_NAME_LENGTH, 'اللون غير صحيح'],
  note: [MAX_NOTE_LENGTH, `الملاحظة طويلة قوي، الحد ${MAX_NOTE_LENGTH} حرف`],
  notes: [MAX_NOTE_LENGTH, `الملاحظة طويلة قوي، الحد ${MAX_NOTE_LENGTH} حرف`],
};

/** Fails when a text field of a built entity (or of its recurring template) is over its limit, or it has too many tags. */
function checkTexts(item) {
  for (const [k, [max, message]] of Object.entries(TEXT_LIMITS)) {
    if (typeof item[k] === 'string' && item[k].length > max) fail(message, k);
  }
  if (Array.isArray(item.tags)) {
    if (item.tags.length > MAX_TAGS) fail(`الوسوم كتير قوي، الحد ${MAX_TAGS} وسم`, 'tags');
    if (item.tags.some((t) => String(t).length > MAX_NAME_LENGTH)) fail(`الوسم طويل قوي، الحد ${MAX_NAME_LENGTH} حرف`, 'tags');
  }
  if (isObj(item.template)) checkTexts(item.template);
}

// ---------------------------------------------------------------------------
// Currencies (SPEC §13.2): codes, defaults and locks
// ---------------------------------------------------------------------------

const MSG_CURRENCY = 'العملة لازم تكون جنيه مصري أو ريال سعودي';

/** env for the entity factories: a new entity (or record, snapshot) without a currency is in the base currency. */
const entityEnv = (state, env) => ({ ...env, currency: baseCurrency(state.settings) });

/** A currency field that is present (not undefined) must be a catalog code; null is not a currency. */
function reqCurrency(raw, k = 'currency') {
  if (present(raw, k) && !isCurrencyCode(raw[k])) fail(MSG_CURRENCY, k);
}

/** Currency of an existing account (null when there is no such account). */
function accountCurrencyOf(state, id) {
  const account = state.accounts.find((a) => a.id === id);
  return account ? itemCurrency(account, state.settings) : null;
}

const MSG_LOCK = {
  accountTx: 'عملة الحساب مينفعش تتغير بعد ما اتسجلت عليه معاملات. افتح حساب جديد بالعملة التانية وحوّل له الفلوس.',
  accountRule: 'عملة الحساب مينفعش تتغير وهو مستخدم في معاملة متكررة. عدّل المعاملة المتكررة أو احذفها الأول.',
  holdingTx: 'عملة الاستثمار مينفعش تتغير بعد ما اتسجلت عليه معاملات. لو عايز عملة تانية أنشئ استثمار جديد.',
  debtTx: 'عملة الدين مينفعش تتغير بعد ما اتسجلت عليه معاملات (سلفة أو سداد).',
  debtRule: 'عملة الدين مينفعش تتغير وهو مستخدم في معاملة متكررة. عدّل المعاملة المتكررة أو احذفها الأول.',
};

/**
 * A used entity keeps its currency (SPEC §13.2): an account once a transaction (accountId or toAccountId) or a
 * recurring template uses it, a holding once a transaction uses it, a debt once a transaction or a recurring
 * template uses it (the template's account would no longer match the debt). Goals may change at any time.
 */
function assertCurrencyUnchanged(state, kind, old, next) {
  const s = state.settings;
  if (itemCurrency(next, s) === itemCurrency(old, s)) return;
  const { id } = old;
  const usedBy = (pred) => state.transactions.some(pred);
  const ruleUses = (pred) => state.recurring.some((r) => pred(r.template || {}));
  if (kind === 'account') {
    if (usedBy((t) => t.accountId === id || t.toAccountId === id)) fail(MSG_LOCK.accountTx, 'currency');
    if (ruleUses((t) => t.accountId === id || t.toAccountId === id)) fail(MSG_LOCK.accountRule, 'currency');
  } else if (kind === 'holding') {
    if (usedBy((t) => t.holdingId === id)) fail(MSG_LOCK.holdingTx, 'currency');
  } else if (kind === 'debt') {
    if (usedBy((t) => t.debtId === id)) fail(MSG_LOCK.debtTx, 'currency');
    if (ruleUses((t) => t.debtId === id)) fail(MSG_LOCK.debtRule, 'currency');
  }
}

const MSG_TO_AMOUNT = 'المبلغ اللي وصل لازم يكون رقم صحيح أكبر من صفر';

/**
 * Transfer amounts (SPEC §13.2): between accounts of the same currency the received amount is the amount, so
 * toAmount is dropped; between currencies a given toAmount must be a valid amount (that it is present at all is
 * checked with the other currency rules, since a recurring template may omit it).
 */
function checkTransferAmount(state, tx, raw) {
  if (accountCurrencyOf(state, tx.accountId) === accountCurrencyOf(state, tx.toAccountId)) {
    delete tx.toAmount;
    return;
  }
  const v = raw.toAmount;
  if (v === undefined || v === null) return;
  if (!(isInt(v) && v > 0)) fail(MSG_TO_AMOUNT, 'toAmount');
  if (v > MAX_MINOR) fail('المبلغ كبير جدًا', 'toAmount');
}

/** A transaction is in the currency of its account: a `currency` sent with it must say the same. */
function checkTxCurrencyField(state, raw, accountId) {
  if (raw.currency === undefined) return;
  if (!isCurrencyCode(raw.currency)) fail(MSG_CURRENCY, 'currency');
  const cur = accountCurrencyOf(state, accountId);
  if (cur && raw.currency !== cur) {
    fail(`المعاملة بتتسجل بعملة حسابها، والحساب ده عملته ${currencyInfo(cur).name}. اختار حساب بنفس عملة المبلغ.`, 'currency');
  }
}

// ---------------------------------------------------------------------------
// Ledger consistency (selling more than held / repaying more than owed)
// ---------------------------------------------------------------------------

const MSG_LEDGER_SELL = 'التعديل ده هيخلي كمية البيع أكبر من المتاح';
const MSG_LEDGER_DEBT = 'المبلغ المسدّد أكبر من الدين';

/**
 * Fails when `next` has an inconsistent holding or debt that `prev` did not already have
 * (so data that was already inconsistent can still be repaired step by step).
 */
function assertLedger(prev, next) {
  const before = ledgerViolations(prev);
  const after = ledgerViolations(next);
  if (after.holdings.some((id) => !before.holdings.includes(id))) fail(MSG_LEDGER_SELL, 'quantity');
  if (after.debts.some((id) => !before.debts.includes(id))) fail(MSG_LEDGER_DEBT, 'amount');
}

// ---------------------------------------------------------------------------
// Settings / meta
// ---------------------------------------------------------------------------

function validateSettingsPatch(patch) {
  const [first] = settingsPatchErrors(patch, { strictKeys: true });
  if (first) fail(first.message, first.path);
}

/** Settings that only their own actions may change (SPEC §13.5), with the Arabic pointer to that action. */
const DEDICATED_SETTINGS = {
  currency: 'العملة الأساسية مبتتغيرش من هنا: غيّرها من «العملات وأسعار الصرف» في الإعدادات (settings/setBaseCurrency) عشان الميزانيات والتقديرات تتحوّل معاها',
  fxRates: 'أسعار الصرف مبتتعدّلش من هنا: سجّل أو احذف كل سعر لوحده من «العملات وأسعار الصرف» في الإعدادات (fx/setRate و fx/deleteRate)',
};

/**
 * settings/update { patch }. metalPrices are quoted in metalPricesCurrency: when the patch changes that currency,
 * every saved price the patch does not re-enter is converted into the new currency at today's rate (a standing
 * price, like the money settings of settings/setBaseCurrency) instead of being re-read in it; converting alone does
 * not count as a price update (metalPricesUpdatedAt is kept). Prices sent set metalPricesUpdatedAt to the
 * metalPricesUpdatedAt sent with them (the day they were read, not after today), else to today.
 */
function settingsUpdate(state, action, env) {
  // an undefined value means "not sent" (as in the validation), so it never wipes a setting
  const patch = Object.fromEntries(Object.entries(requirePatch(action)).filter(([, v]) => v !== undefined));
  for (const [k, message] of Object.entries(DEDICATED_SETTINGS)) if (k in patch) fail(message, k);
  validateSettingsPatch(patch);
  // the day the metal prices were read (e.g. the day the hawl completed, SPEC §6.2): never a future day
  const pricesDate = patch.metalPricesUpdatedAt || null;
  if (pricesDate && pricesDate > env.today) fail('تاريخ الأسعار مينفعش يكون بعد النهارده', 'metalPricesUpdatedAt');
  const next = { ...state.settings, ...patch };
  if ('expectedReturns' in patch) next.expectedReturns = { ...state.settings.expectedReturns, ...patch.expectedReturns };
  const sent = 'metalPrices' in patch ? patch.metalPrices : {};
  const from = metalPricesCurrency(state.settings);
  const to = 'metalPricesCurrency' in patch ? patch.metalPricesCurrency : from;
  if (to !== from || 'metalPrices' in patch) {
    const kept = {};
    for (const [metal, price] of Object.entries(state.settings.metalPrices || {})) {
      if (metal in sent) continue;
      if (to === from || !(isNum(price) && price > 0)) { kept[metal] = price; continue; }
      const converted = convertPrice(price, from, to, state.settings, env.today);
      if (converted === null) fail('مفيش سعر صرف للعملة دي، سجّل السعر الأول', 'metalPricesCurrency');
      kept[metal] = converted; // 6 decimals of a minor unit (convertPrice): the nisab stays what it was
    }
    next.metalPrices = { ...state.settings.metalPrices, ...kept, ...sent };
    if (Object.keys(sent).length) next.metalPricesUpdatedAt = pricesDate || env.today;
  }
  return withMeta(state, { settings: next }, env);
}

/**
 * `minor` of `from` in `to` at the rate of `date`, rounded to a multiple of `stepUnits` whole units of `to`, at
 * least `minUnits` units and at most MAX_MINOR.
 */
function convertSetting(minor, from, to, settings, date, { stepUnits = 1, minUnits = 0 } = {}) {
  const info = convertInfo(isInt(minor) ? minor : 0, from, to, settings, date);
  if (!info.ok) fail('مفيش سعر صرف للعملة دي، سجّل السعر الأول', 'currency');
  const unit = 10 ** (currencyInfo(to)?.decimals ?? 2);
  const step = unit * stepUnits;
  return Math.min(MAX_MINOR, Math.max(roundMinor(info.amount / step) * step, minUnits * unit));
}

const BASE_MONEY_SETTINGS = ['estimatedMonthlyIncome', 'estimatedMonthlyExpenses', 'minActionAmount', 'roundingStep'];

/**
 * settings/setBaseCurrency { currency }: budgets and the money settings are in the base currency, so they are
 * converted at the current rate (SPEC §13.5): budgets and the monthly estimates to whole units (a positive one
 * stays at least 1 unit), minActionAmount to tens of units (at least 10 units when positive), roundingStep to
 * whole units (at least 1). Balances, rates, metal prices, goals, zakat records and snapshots keep their own
 * currency. Same currency: no-op (the state is returned as is).
 * Switching back is lossless: meta.baseSwitch keeps the values from before the last switch and what they became;
 * switching back to that currency restores every value the user has not changed since (instead of converting the
 * rounded value again), and converts only the changed or new ones.
 */
function settingsSetBaseCurrency(state, action, env) {
  const to = action.currency;
  if (!isCurrencyCode(to)) fail('العملة الأساسية لازم تكون جنيه مصري أو ريال سعودي', 'currency');
  const s = state.settings;
  const from = baseCurrency(s);
  if (to === from) return state;
  // a budget or a setting is a standing amount, not a dated flow: it converts at today's rate
  const conv = (minor, opts) => convertSetting(minor, from, to, s, env.today, opts);
  const whole = (minor) => conv(minor, { minUnits: minor > 0 ? 1 : 0 });
  const last = isObj(state.meta && state.meta.baseSwitch) ? state.meta.baseSwitch : null;
  const back = last && last.from === to && last.to === from ? last : null;
  /** The value from before the last switch when this is the switch back and the value is still what it became. */
  const restored = (current, original, converted) => (back && isInt(original) && converted === current ? original : null);
  const budgets = {};
  for (const [month, map] of Object.entries(state.budgets || {})) {
    budgets[month] = Object.fromEntries(Object.entries(map || {}).map(([catId, amount]) => {
      const kept = restored(amount, back?.budgets?.original?.[month]?.[catId], back?.budgets?.converted?.[month]?.[catId]);
      return [catId, kept !== null ? kept : whole(amount)];
    }));
  }
  const compute = {
    estimatedMonthlyIncome: () => whole(s.estimatedMonthlyIncome),
    estimatedMonthlyExpenses: () => whole(s.estimatedMonthlyExpenses),
    minActionAmount: () => conv(s.minActionAmount, { stepUnits: 10, minUnits: s.minActionAmount > 0 ? 10 : 0 }),
    roundingStep: () => conv(s.roundingStep, { minUnits: 1 }),
  };
  const settings = { ...s, currency: to };
  for (const k of BASE_MONEY_SETTINGS) {
    const kept = restored(s[k], back?.original?.[k], back?.converted?.[k]);
    settings[k] = kept !== null ? kept : compute[k]();
  }
  const meta = { ...state.meta };
  if (back) delete meta.baseSwitch;
  else {
    meta.baseSwitch = {
      from, to, date: env.today,
      original: Object.fromEntries(BASE_MONEY_SETTINGS.map((k) => [k, s[k]])),
      converted: Object.fromEntries(BASE_MONEY_SETTINGS.map((k) => [k, settings[k]])),
      budgets: { original: state.budgets || {}, converted: budgets },
    };
  }
  return withMeta(state, { settings, budgets, meta }, env);
}

// ---------------------------------------------------------------------------
// Exchange rates (settings.fxRates: { date, currency, rate }, rate = EGP per 1 unit)
// ---------------------------------------------------------------------------

const MAX_RATE = 1000000;

function checkRateCurrency(code) {
  if (code === FX_PIVOT) fail('الجنيه هو العملة اللي بنقيس بيها كل الأسعار، وسعره دايمًا 1', 'currency');
  if (!isCurrencyCode(code)) fail('اختار العملة اللي هتسجل سعرها بالجنيه، زي الريال السعودي', 'currency');
}

function checkRateDate(date) {
  if (!isValidISO(date)) fail('تاريخ سعر الصرف غير صحيح', 'date');
}

/** fx/setRate { currency, rate, date }: upserts the rate of (currency, date); the list stays sorted and capped. */
function fxSetRate(state, action, env) {
  checkRateCurrency(action.currency);
  const { rate } = action;
  if (!(isNum(rate) && rate > 0 && rate < MAX_RATE) || normalizeRate(rate) === null) {
    fail('سعر الصرف لازم يكون رقم أكبر من صفر وأقل من مليون', 'rate');
  }
  checkRateDate(action.date);
  const fxRates = upsertRate(state.settings.fxRates, { date: action.date, currency: action.currency, rate });
  return withMeta(state, { settings: { ...state.settings, fxRates } }, env);
}

/** fx/deleteRate { currency, date }: removes that saved rate (lookups then fall back to the others or the placeholder). */
function fxDeleteRate(state, action, env) {
  checkRateCurrency(action.currency);
  checkRateDate(action.date);
  const list = Array.isArray(state.settings.fxRates) ? state.settings.fxRates : [];
  if (!list.some((e) => e && e.currency === action.currency && e.date === action.date)) {
    fail('سعر الصرف ده مش متسجل', 'date');
  }
  const fxRates = removeRate(list, action.currency, action.date);
  return withMeta(state, { settings: { ...state.settings, fxRates } }, env);
}

function metaUpdate(state, action, env) {
  const patch = requirePatch(action);
  const next = { ...state.meta };
  for (const k of ['onboarded', 'demo']) {
    if (!(k in patch)) continue;
    if (typeof patch[k] !== 'boolean') fail('القيمة لازم تكون صح أو غلط', k);
    next[k] = patch[k];
  }
  return withMeta(state, { meta: next }, env);
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

function checkGoalRef(state, goalId) {
  if (goalId && !state.goals.some((g) => g.id === goalId)) fail('الهدف المرتبط غير موجود', 'goalId');
}

function checkAccount(state, account) {
  if (!hasText(account.name)) fail('اسم الحساب مطلوب', 'name');
  checkTexts(account);
  checkGoalRef(state, account.goalId);
}

function checkAccountRaw(raw) {
  reqInt(raw, 'openingBalance', 'الرصيد الافتتاحي لازم يكون رقم صحيح', { min: -MAX_MINOR });
  reqEnum(raw, 'type', ACCOUNT_TYPES, 'نوع الحساب غير معروف');
  reqCurrency(raw);
  reqDate(raw, 'openingDate', 'تاريخ افتتاح الحساب غير صحيح');
  reqNum(raw, 'expectedReturnPct', 'نسبة العائد المتوقع لازم تكون بين 0 و100', { max: 100, nullable: true });
}

function accountAdd(state, action, env) {
  const raw = requireObj(action.account, 'account');
  if (!hasText(raw.name)) fail('اسم الحساب مطلوب', 'name');
  checkAccountRaw(raw);
  const account = makeAccount({ ...raw, id: env.uid('acc'), createdAt: env.now }, entityEnv(state, env));
  checkAccount(state, account);
  return withMeta(state, { accounts: [...state.accounts, account] }, env);
}

function accountUpdate(state, action, env) {
  const old = findIn(state.accounts, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الحساب مطلوب', 'name');
  checkAccountRaw(merged);
  const account = makeAccount(merged, entityEnv(state, env));
  checkAccount(state, account);
  assertCurrencyUnchanged(state, 'account', old, account);
  return withMeta(state, { accounts: replaceById(state.accounts, old.id, account) }, env);
}

function accountDelete(state, action, env) {
  const acc = findIn(state.accounts, action.id);
  if (state.transactions.some((t) => t.accountId === acc.id || t.toAccountId === acc.id)) {
    fail('الحساب ده عليه معاملات، فمينفعش يتحذف. أرشفه بدل الحذف.', 'id');
  }
  if (state.recurring.some((r) => r.template.accountId === acc.id || r.template.toAccountId === acc.id)) {
    fail('الحساب ده مستخدم في معاملة متكررة. عدّل المعاملة المتكررة أو أرشف الحساب.', 'id');
  }
  return withMeta(state, { accounts: without(state.accounts, acc.id) }, env);
}

// ---------------------------------------------------------------------------
// Categories and budgets
// ---------------------------------------------------------------------------

function categoryAdd(state, action, env) {
  const raw = requireObj(action.category, 'category');
  if (!hasText(raw.name)) fail('اسم التصنيف مطلوب', 'name');
  if (raw.kind !== 'income' && raw.kind !== 'expense') fail('نوع التصنيف لازم يكون دخل أو مصروف', 'kind');
  reqIcon(raw);
  const category = makeCategory({ ...raw, id: env.uid('cat'), system: false }, env);
  checkTexts(category);
  return withMeta(state, { categories: [...state.categories, category] }, env);
}

function categoryUpdate(state, action, env) {
  const old = findIn(state.categories, action.id);
  const patch = requirePatch(action);
  const merged = { ...old, ...patch, id: old.id, system: old.system };
  if (!hasText(merged.name)) fail('اسم التصنيف مطلوب', 'name');
  reqIcon(merged);
  if (merged.kind !== old.kind) {
    const used = state.transactions.some((t) => t.categoryId === old.id)
      || state.recurring.some((r) => r.template.categoryId === old.id);
    if (used) fail('مينفعش تغيّر نوع تصنيف مستخدم في معاملات', 'kind');
  }
  const category = makeCategory(merged, env);
  checkTexts(category);
  return withMeta(state, { categories: replaceById(state.categories, old.id, category) }, env);
}

function categoryDelete(state, action, env) {
  const cat = findIn(state.categories, action.id);
  if (cat.system) fail('ده تصنيف أساسي في التطبيق ومينفعش يتحذف', 'id');
  const fallback = FALLBACK_CATEGORY[cat.kind];
  const changes = { categories: without(state.categories, cat.id) };
  if (state.transactions.some((t) => t.categoryId === cat.id)) {
    changes.transactions = state.transactions.map((t) => (t.categoryId === cat.id ? { ...t, categoryId: fallback } : t));
  }
  if (state.recurring.some((r) => r.template.categoryId === cat.id)) {
    changes.recurring = state.recurring.map((r) => (r.template.categoryId === cat.id
      ? { ...r, template: { ...r.template, categoryId: fallback } } : r));
  }
  let budgets = state.budgets;
  for (const [month, map] of Object.entries(state.budgets)) {
    if (cat.id in map) {
      const { [cat.id]: _dropped, ...rest } = map;
      budgets = { ...budgets, [month]: rest };
    }
  }
  if (budgets !== state.budgets) changes.budgets = budgets;
  return withMeta(state, changes, env);
}

function checkBudgetMonth(month, field) {
  if (month !== 'default' && !isValidMonthKey(month)) fail('الشهر غير صحيح', field);
}

function budgetSet(state, action, env) {
  checkBudgetMonth(action.month, 'month');
  if (!state.categories.some((c) => c.id === action.categoryId)) fail('تصنيف الميزانية غير موجود', 'categoryId');
  const { amount } = action;
  const current = state.budgets[action.month] || {};
  let nextMonth;
  if (amount === null) {
    const { [action.categoryId]: _gone, ...rest } = current;
    nextMonth = rest;
  } else {
    if (!(isInt(amount) && amount >= 0)) fail('مبلغ الميزانية لازم يكون رقم صحيح لا يقل عن صفر', 'amount');
    if (amount > MAX_MINOR) fail('المبلغ كبير جدًا', 'amount');
    nextMonth = { ...current, [action.categoryId]: amount };
  }
  const budgets = { ...state.budgets };
  if (action.month !== 'default' && Object.keys(nextMonth).length === 0) delete budgets[action.month];
  else budgets[action.month] = nextMonth;
  return withMeta(state, { budgets }, env);
}

/**
 * Sets several budgets of one month in one change ({ month, amounts: { categoryId: minor|null } }, each entry validated
 * as by budget/set; one bad entry refuses them all), so a single undo step takes them all back (the budget suggestion).
 */
function budgetSetMany(state, action, env) {
  const entries = isObj(action.amounts) ? Object.entries(action.amounts) : [];
  if (!entries.length) fail('مفيش مبالغ ميزانية نسجّلها', 'amounts');
  let next = state;
  for (const [categoryId, amount] of entries) next = budgetSet(next, { month: action.month, categoryId, amount }, env);
  return next;
}

function budgetCopy(state, action, env) {
  checkBudgetMonth(action.from, 'from');
  checkBudgetMonth(action.to, 'to');
  if (action.from === action.to) fail('الشهر المصدر والهدف لازم يكونوا مختلفين', 'to');
  const source = state.budgets[action.from];
  if (!source || Object.keys(source).length === 0) fail('مفيش ميزانية متسجلة في الشهر المصدر', 'from');
  return withMeta(state, { budgets: { ...state.budgets, [action.to]: { ...source } } }, env);
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

const DEBT_TX_DIRECTION = { lend: 'owed_to_me', repay_in: 'owed_to_me', borrow: 'i_owe', repay_out: 'i_owe' };

/**
 * Validates a raw tx object (merged input) and returns the normalized tx.
 * ctx.excludeId: id of the tx being updated (ignored in quantity/debt checks).
 * ctx.previous: the stored tx being updated (its archived accounts remain allowed).
 * ctx.template: skip checks that depend on the ledger state at posting time (rule definitions); a template
 * transfer between currencies may also omit toAmount (posting fills it).
 */
function normalizeTx(state, raw, env, ctx = {}) {
  if (!TX_TYPES[raw.type]) fail('نوع المعاملة غير معروف', 'type');
  if (!isInt(raw.amount) || raw.amount <= 0) fail('المبلغ لازم يكون رقم صحيح أكبر من صفر', 'amount');
  if (raw.amount > MAX_MINOR) fail('المبلغ كبير جدًا', 'amount');
  if (!isValidISO(raw.date)) fail('التاريخ غير صحيح', 'date');
  if (raw.type === 'adjust' && raw.direction !== undefined && raw.direction !== 'in' && raw.direction !== 'out') {
    fail('اتجاه التسوية لازم يكون زيادة أو نقص', 'direction');
  }
  const tx = makeTransaction(raw, env);
  checkTexts(tx);
  const prev = ctx.previous;

  const checkAcc = (id, field) => {
    const acc = state.accounts.find((a) => a.id === id);
    if (!acc) fail('الحساب غير موجود', field);
    const unchanged = prev && (prev.accountId === id || prev.toAccountId === id);
    if (acc.archived && !unchanged) fail('الحساب ده مؤرشف. اختار حساب تاني أو ألغِ الأرشفة.', field);
  };
  checkAcc(tx.accountId, 'accountId');
  checkTxCurrencyField(state, raw, tx.accountId);

  if (tx.type === 'income' || tx.type === 'expense') {
    const found = state.categories.find((c) => c.id === tx.categoryId);
    if (!found) tx.categoryId = FALLBACK_CATEGORY[tx.type];
    else if (found.kind !== tx.type) fail('نوع التصنيف مش مناسب لنوع المعاملة', 'categoryId');
  }
  if (tx.type === 'transfer') {
    if (!tx.toAccountId) fail('اختار الحساب اللي هتحوّل له', 'toAccountId');
    if (tx.toAccountId === tx.accountId) fail('لازم التحويل يكون بين حسابين مختلفين', 'toAccountId');
    checkAcc(tx.toAccountId, 'toAccountId');
    checkTransferAmount(state, tx, raw);
  }
  if (tx.goalId) checkGoalRef(state, tx.goalId);

  if (tx.holdingId !== undefined && !state.holdings.some((h) => h.id === tx.holdingId)) {
    fail('الاستثمار غير موجود', 'holdingId');
  }
  if (tx.type === 'buy' || tx.type === 'sell') {
    if (!(isNum(tx.quantity) && tx.quantity > 0)) fail('الكمية لازم تكون أكبر من صفر', 'quantity');
    if (tx.quantity > MAX_QUANTITY) fail('الكمية كبيرة جدًا', 'quantity');
  }
  let debt = null;
  if (TX_TYPES[tx.type].needsDebt) {
    debt = state.debts.find((d) => d.id === tx.debtId);
    if (!debt) fail('الدين غير موجود', 'debtId');
    if (debt.direction !== DEBT_TX_DIRECTION[tx.type]) fail('نوع المعاملة مش مناسب لاتجاه الدين', 'debtId');
  }
  // SPEC §13.2: a transfer between currencies records toAmount; buy/sell/profit need an account in the holding's
  // currency and debt transactions one in the debt's currency (same Arabic messages as validateState)
  const issue = txCurrencyIssue(state, tx);
  if (issue && !(ctx.template && issue.code === 'transfer_to_amount_missing')) fail(issue.message, issue.field);

  if (tx.type === 'sell' && !ctx.template) {
    const others = { ...state, transactions: state.transactions.filter((t) => t.id !== ctx.excludeId) };
    const held = holdingPositions(others, tx.date)[tx.holdingId]?.quantity || 0;
    if (tx.quantity > held + QTY_EPSILON) fail('الكمية المباعة أكبر من الكمية اللي عندك وقت البيع', 'quantity');
  }
  if ((tx.type === 'repay_in' || tx.type === 'repay_out') && !ctx.template) {
    const others = { ...state, transactions: state.transactions.filter((t) => t.id !== ctx.excludeId) };
    const outstanding = debtBalances(others)[debt.id]?.outstanding || 0;
    if (tx.amount > outstanding) fail('المبلغ أكبر من المتبقي على الدين', 'amount');
  }
  return tx;
}

function txAdd(state, action, env) {
  const raw = requireObj(action.tx, 'tx');
  const tx = normalizeTx(state, { ...raw, id: env.uid('tx'), createdAt: env.now }, env);
  const next = withMeta(state, { transactions: [...state.transactions, tx] }, env);
  if (tx.type === 'sell' || tx.type === 'repay_in' || tx.type === 'repay_out') assertLedger(state, next);
  return next;
}

function txUpdate(state, action, env) {
  const old = findIn(state.transactions, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  const tx = normalizeTx(state, merged, env, { excludeId: old.id, previous: old });
  const next = withMeta(state, { transactions: replaceById(state.transactions, old.id, tx) }, env);
  assertLedger(state, next);
  return next;
}

function txDelete(state, action, env) {
  findIn(state.transactions, action.id);
  const next = withMeta(state, { transactions: without(state.transactions, action.id) }, env);
  assertLedger(state, next);
  return next;
}

// ---------------------------------------------------------------------------
// Holdings
// ---------------------------------------------------------------------------

function checkHolding(state, h) {
  if (!hasText(h.name)) fail('اسم الاستثمار مطلوب', 'name');
  checkTexts(h);
  checkGoalRef(state, h.goalId);
}

function checkHoldingRaw(raw) {
  reqEnum(raw, 'assetClass', ASSET_CLASSES, 'نوع الاستثمار غير معروف');
  reqEnum(raw, 'unit', UNITS, 'وحدة الاستثمار غير معروفة');
  reqEnum(raw, 'liquidity', LIQUIDITY_LEVELS, 'مستوى السيولة غير معروف');
  reqEnum(raw, 'shariaStatus', SHARIA_STATUS, 'الحالة الشرعية غير معروفة');
  reqEnum(raw, 'priceSource', PRICE_SOURCES, 'مصدر السعر غير معروف');
  reqNum(raw, 'openingQuantity', 'الكمية الافتتاحية لازم تكون رقم لا يقل عن صفر', { max: MAX_QUANTITY });
  reqInt(raw, 'openingCost', 'التكلفة الافتتاحية لازم تكون رقم صحيح لا يقل عن صفر');
  reqNum(raw, 'price', 'السعر لازم يكون رقم لا يقل عن صفر');
  reqCurrency(raw);
  // null = unknown purification percentage (SPEC §6.3), not a declared 0%
  reqNum(raw, 'purificationPct', MSG_PCT, { max: 100, nullable: true });
  reqNum(raw, 'zakatablePct', MSG_PCT, { max: 100 });
  reqNum(raw, 'expectedReturnPct', MSG_PCT, { max: 100, nullable: true });
  reqDate(raw, 'openingDate', 'تاريخ الاستثمار غير صحيح');
  reqDate(raw, 'maturityDate', 'تاريخ الاستحقاق غير صحيح', { nullable: true });
  reqDate(raw, 'priceDate', 'تاريخ السعر غير صحيح', { nullable: true });
  // the price history: [{ date, price }] (makeHolding sorts it, keeps one point per date and the newest ones)
  if (present(raw, 'prices') && !(Array.isArray(raw.prices) && raw.prices.every(isValidPricePoint))) {
    fail('سجل الأسعار غير صحيح: كل سعر محتاج تاريخ صحيح ومبلغ من صفر لحد 100 مليار', 'prices');
  }
}

/**
 * The stored holding for validated input: makeHolding, except that a purificationPct sent as null stays null
 * (unknown) for every asset class, so the purification engine asks for it instead of assuming 0%.
 */
function buildHolding(state, raw, env) {
  const holding = makeHolding(raw, entityEnv(state, env));
  if (raw.purificationPct === null) holding.purificationPct = null;
  return holding;
}

function holdingAdd(state, action, env) {
  const raw = requireObj(action.holding, 'holding');
  if (!hasText(raw.name)) fail('اسم الاستثمار مطلوب', 'name');
  checkHoldingRaw(raw);
  const holding = buildHolding(state, { ...raw, id: env.uid('hld'), createdAt: env.now }, env);
  checkHolding(state, holding);
  return withMeta(state, { holdings: [...state.holdings, holding] }, env);
}

function holdingUpdate(state, action, env) {
  const old = findIn(state.holdings, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الاستثمار مطلوب', 'name');
  checkHoldingRaw(merged);
  const holding = buildHolding(state, merged, env);
  checkHolding(state, holding);
  assertCurrencyUnchanged(state, 'holding', old, holding);
  const next = withMeta(state, { holdings: replaceById(state.holdings, old.id, holding) }, env);
  assertLedger(state, next);
  return next;
}

function holdingDelete(state, action, env) {
  const h = findIn(state.holdings, action.id);
  if (state.transactions.some((t) => t.holdingId === h.id)) {
    fail('الاستثمار ده عليه معاملات، فمينفعش يتحذف. أرشفه بدل الحذف.', 'id');
  }
  return withMeta(state, { holdings: without(state.holdings, h.id) }, env);
}

function holdingSetPrice(state, action, env) {
  const h = findIn(state.holdings, action.id);
  if (!(isNum(action.price) && action.price > 0)) fail('السعر لازم يكون أكبر من صفر', 'price');
  if (action.price > MAX_MINOR) fail('السعر كبير جدًا', 'price');
  if (!isValidISO(action.date)) fail('تاريخ السعر غير صحيح', 'date');
  const prices = [...h.prices.filter((p) => p.date !== action.date), { date: action.date, price: action.price }]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-MAX_PRICE_HISTORY);
  const next = { ...h, prices };
  // A back-dated quote only extends the history; it must not replace a newer current price.
  if (!h.priceDate || action.date >= h.priceDate) {
    next.price = action.price;
    next.priceDate = action.date;
  }
  return withMeta(state, { holdings: replaceById(state.holdings, h.id, next) }, env);
}

// ---------------------------------------------------------------------------
// Recurring rules
// ---------------------------------------------------------------------------

function checkRuleRaw(raw) {
  if ('frequency' in raw && !Object.prototype.hasOwnProperty.call(RECURRING_FREQUENCIES, raw.frequency)) {
    fail('نوع التكرار غير معروف', 'frequency');
  }
  if ('interval' in raw && !(isInt(raw.interval) && raw.interval >= 1 && raw.interval <= MAX_INTERVAL)) {
    fail(`الفاصل لازم يكون رقم صحيح من 1 لـ ${MAX_INTERVAL}`, 'interval');
  }
  if ('startDate' in raw && !isValidISO(raw.startDate)) fail('تاريخ البداية غير صحيح', 'startDate');
  if ('nextDate' in raw && !isValidISO(raw.nextDate)) fail('تاريخ الاستحقاق القادم غير صحيح', 'nextDate');
  if ('endDate' in raw && raw.endDate !== null && raw.endDate !== undefined && !isValidISO(raw.endDate)) {
    fail('تاريخ النهاية غير صحيح', 'endDate');
  }
}

function normalizeRule(state, raw, env) {
  checkRuleRaw(raw);
  if (!isObj(raw.template)) fail('قالب المعاملة المتكررة مطلوب', 'template');
  const rule = makeRecurring(raw, env);
  if (!rule.name) rule.name = rule.template.note || TX_TYPES[rule.template.type].label;
  checkTexts(rule);
  if (rule.endDate && rule.endDate < rule.startDate) fail('تاريخ النهاية قبل تاريخ البداية', 'endDate');
  // validate the template like a transaction (ledger-dependent checks happen when it is posted), with the
  // template's own toAmount/currency so an invalid one is refused rather than silently dropped
  const sample = materializeRecurring(rule, rule.startDate);
  for (const k of ['toAmount', 'currency']) if (raw.template[k] !== undefined) sample[k] = raw.template[k];
  const tx = normalizeTx(state, sample, env, { template: true });
  // a transfer between accounts of the same currency keeps no toAmount (SPEC §13.2)
  if (tx.toAmount === undefined) delete rule.template.toAmount;
  return rule;
}

function recurringAdd(state, action, env) {
  const raw = requireObj(action.rule, 'rule');
  const rule = normalizeRule(state, { ...raw, id: env.uid('rec'), createdAt: env.now }, env);
  return withMeta(state, { recurring: [...state.recurring, rule] }, env);
}

function recurringUpdate(state, action, env) {
  const old = findIn(state.recurring, action.id);
  const patch = requirePatch(action);
  const merged = {
    ...old, ...patch, id: old.id, createdAt: old.createdAt,
    template: isObj(patch.template) ? { ...old.template, ...patch.template } : old.template,
  };
  const rule = normalizeRule(state, merged, env);
  return withMeta(state, { recurring: replaceById(state.recurring, old.id, rule) }, env);
}

function recurringDelete(state, action, env) {
  findIn(state.recurring, action.id);
  return withMeta(state, { recurring: without(state.recurring, action.id) }, env);
}

/**
 * toAmount of a posted transfer (SPEC §13.2): the one sent with recurring/post; else, between currencies, the
 * template's when the posted amount is the template amount, else the amount converted at the posting date.
 * undefined between accounts of the same currency, or when no positive amount can be worked out (posting then
 * fails asking for it).
 */
function postedToAmount(state, rule, data, action) {
  if (data.type !== 'transfer') return undefined;
  if (action.toAmount !== undefined) return action.toAmount;
  const from = accountCurrencyOf(state, data.accountId);
  const to = accountCurrencyOf(state, data.toAccountId);
  if (!from || !to || from === to) return undefined;
  const t = rule.template;
  if (isInt(t.toAmount) && t.toAmount > 0 && data.amount === t.amount) return t.toAmount;
  if (!(isInt(data.amount) && data.amount > 0)) return undefined;
  // a transfer is a flow: it converts at its own (posting) date
  const info = convertInfo(data.amount, from, to, state.settings, data.date);
  return info.ok && info.amount > 0 ? info.amount : undefined;
}

/**
 * recurring/post { id, date?, amount?, toAmount? }: posts one occurrence (default: the one due, rule.nextDate) and
 * moves the schedule one step past the occurrence it posted (rule.nextDate), whatever date it was posted on, so
 * posting early or late neither repeats an occurrence nor shifts the schedule.
 */
function recurringPost(state, action, env) {
  const rule = findIn(state.recurring, action.id);
  const date = action.date === undefined ? rule.nextDate : action.date;
  if (!isValidISO(date)) fail('التاريخ غير صحيح', 'date');
  const data = materializeRecurring(rule, date);
  if (action.amount !== undefined) data.amount = action.amount;
  const toAmount = postedToAmount(state, rule, data, action);
  if (toAmount !== undefined) data.toAmount = toAmount;
  const tx = normalizeTx(state, { ...data, id: env.uid('tx'), createdAt: env.now }, env);
  const nextRule = advanceRule(rule, rule.nextDate || date);
  return withMeta(state, {
    transactions: [...state.transactions, tx],
    recurring: replaceById(state.recurring, rule.id, nextRule),
  }, env);
}

/** The rule moved to its occurrence after `from`; when there is none (past year 9999) the rule is paused instead. */
function advanceRule(rule, from) {
  const nextDate = nextOccurrence(from, rule);
  return nextDate ? { ...rule, nextDate } : { ...rule, active: false };
}

function recurringSkip(state, action, env) {
  const rule = findIn(state.recurring, action.id);
  const nextRule = advanceRule(rule, rule.nextDate);
  return withMeta(state, { recurring: replaceById(state.recurring, rule.id, nextRule) }, env);
}

// ---------------------------------------------------------------------------
// Goals and debts
// ---------------------------------------------------------------------------

function checkGoalRaw(raw) {
  reqInt(raw, 'targetAmount', 'مبلغ الهدف لازم يكون رقم صحيح أكبر من صفر');
  reqCurrency(raw);
  if (present(raw, 'priority') && ![1, 2, 3].includes(raw.priority)) fail('أولوية الهدف لازم تكون 1 أو 2 أو 3', 'priority');
  reqDate(raw, 'targetDate', 'تاريخ الهدف غير صحيح', { nullable: true });
  reqIcon(raw);
}

function checkGoal(goal) {
  if (!hasText(goal.name)) fail('اسم الهدف مطلوب', 'name');
  checkTexts(goal);
  if (!(goal.targetAmount > 0)) fail('مبلغ الهدف لازم يكون أكبر من صفر', 'targetAmount');
}

function goalAdd(state, action, env) {
  const raw = requireObj(action.goal, 'goal');
  if (!hasText(raw.name)) fail('اسم الهدف مطلوب', 'name');
  checkGoalRaw(raw);
  const goal = makeGoal({ ...raw, id: env.uid('goal'), createdAt: env.now }, entityEnv(state, env));
  checkGoal(goal);
  return withMeta(state, { goals: [...state.goals, goal] }, env);
}

function goalUpdate(state, action, env) {
  const old = findIn(state.goals, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الهدف مطلوب', 'name');
  checkGoalRaw(merged);
  const goal = makeGoal(merged, entityEnv(state, env)); // a goal may change currency at any time
  checkGoal(goal);
  return withMeta(state, { goals: replaceById(state.goals, old.id, goal) }, env);
}

function goalDelete(state, action, env) {
  const goal = findIn(state.goals, action.id);
  const clear = (list) => (list.some((x) => x.goalId === goal.id)
    ? list.map((x) => (x.goalId === goal.id ? { ...x, goalId: null } : x)) : list);
  const changes = { goals: without(state.goals, goal.id), accounts: clear(state.accounts), holdings: clear(state.holdings) };
  if (state.transactions.some((t) => t.goalId === goal.id)) {
    changes.transactions = state.transactions.map((t) => {
      if (t.goalId !== goal.id) return t;
      const { goalId: _g, ...rest } = t;
      return rest;
    });
  }
  return withMeta(state, changes, env);
}

function checkDebt(debt) {
  if (!hasText(debt.person)) fail('اسم الشخص مطلوب', 'person');
  checkTexts(debt);
}

function checkDebtRaw(raw) {
  reqEnum(raw, 'kind', DEBT_KINDS, 'نوع الدين غير معروف');
  reqCurrency(raw);
  reqDate(raw, 'date', 'تاريخ الدين غير صحيح');
  reqDate(raw, 'dueDate', 'تاريخ الاستحقاق غير صحيح', { nullable: true });
}

function debtAdd(state, action, env) {
  const raw = requireObj(action.debt, 'debt');
  if (!hasText(raw.person)) fail('اسم الشخص مطلوب', 'person');
  if (raw.openingAmount !== undefined && !(isInt(raw.openingAmount) && raw.openingAmount >= 0 && raw.openingAmount <= MAX_MINOR)) {
    fail('المبلغ الافتتاحي لازم يكون رقم صحيح لا يقل عن صفر', 'openingAmount');
  }
  if (raw.direction !== undefined && !Object.prototype.hasOwnProperty.call(DEBT_DIRECTIONS, raw.direction)) {
    fail('اتجاه الدين غير معروف', 'direction');
  }
  checkDebtRaw(raw);
  const debt = makeDebt({ ...raw, id: env.uid('debt'), createdAt: env.now }, entityEnv(state, env));
  checkDebt(debt);
  let next = withMeta(state, { debts: [...state.debts, debt] }, env);
  if (action.cash) {
    const cash = requireObj(action.cash, 'cash');
    const raw2 = {
      type: debt.direction === 'owed_to_me' ? 'lend' : 'borrow',
      amount: cash.amount,
      date: cash.date === undefined ? env.today : cash.date,
      accountId: cash.accountId,
      debtId: debt.id,
      note: debt.person,
      id: env.uid('tx'),
      createdAt: env.now,
    };
    const tx = normalizeTx(next, raw2, env);
    next = { ...next, transactions: [...next.transactions, tx] };
  }
  return next;
}

function debtUpdate(state, action, env) {
  const old = findIn(state.debts, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.person)) fail('اسم الشخص مطلوب', 'person');
  if (!Object.prototype.hasOwnProperty.call(DEBT_DIRECTIONS, merged.direction)) fail('اتجاه الدين غير معروف', 'direction');
  if (!(isInt(merged.openingAmount) && merged.openingAmount >= 0 && merged.openingAmount <= MAX_MINOR)) {
    fail('المبلغ الافتتاحي غير صحيح', 'openingAmount');
  }
  checkDebtRaw(merged);
  const debt = makeDebt(merged, entityEnv(state, env));
  checkDebt(debt);
  if (debt.direction !== old.direction && state.transactions.some((t) => t.debtId === old.id)) {
    fail('مينفعش تغيّر اتجاه دين عليه معاملات', 'direction');
  }
  assertCurrencyUnchanged(state, 'debt', old, debt);
  const next = withMeta(state, { debts: replaceById(state.debts, old.id, debt) }, env);
  assertLedger(state, next);
  return next;
}

function debtDelete(state, action, env) {
  const debt = findIn(state.debts, action.id);
  if (state.transactions.some((t) => t.debtId === debt.id)) {
    fail('الدين ده عليه معاملات، فمينفعش يتحذف. اقفله بدل الحذف.', 'id');
  }
  if (state.recurring.some((r) => r.template.debtId === debt.id)) {
    fail('الدين ده مستخدم في معاملة متكررة. احذف المعاملة المتكررة الأول.', 'id');
  }
  return withMeta(state, { debts: without(state.debts, debt.id) }, env);
}

// ---------------------------------------------------------------------------
// Zakat, snapshots, whole-state actions
// ---------------------------------------------------------------------------

const MSG_NISAB_MISSING = 'أدخل سعر الذهب أو الفضة قبل إقفال الحول: من غير السعر مش هنعرف أموالك بلغت النصاب ولا لأ';

/**
 * zakat/closeHawl { record }: stores the record (amounts in record.currency, default the base currency). Refused
 * when the nisab is 0 (no metal price). The next hawl starts at record.hawlEnd when net >= nisab; below the nisab
 * the hawl lapses (settings.hawlStartDate = null).
 */
function zakatCloseHawl(state, action, env) {
  const raw = requireObj(action.record, 'record');
  if (raw.hawlEnd !== undefined && !isValidISO(raw.hawlEnd)) fail('تاريخ نهاية الحول غير صحيح', 'hawlEnd');
  if (raw.hawlStart !== undefined && raw.hawlStart !== null && !isValidISO(raw.hawlStart)) {
    fail('تاريخ بداية الحول غير صحيح', 'hawlStart');
  }
  for (const k of ['nisab', 'zakatable', 'deductions', 'net', 'due']) {
    reqInt(raw, k, 'مبالغ الزكاة لازم تكون أرقام صحيحة لا تقل عن صفر');
  }
  reqNum(raw, 'rate', 'نسبة الزكاة لازم تكون بين 0 و100', { max: 100 });
  reqCurrency(raw);
  // optional (buildZakatRecord sets both): what is owed per currency, and the day the wealth was valued on
  if (raw.dueByCurrency !== undefined && raw.dueByCurrency !== null && (!isObj(raw.dueByCurrency)
    || Object.entries(raw.dueByCurrency).some(([code, v]) => !isCurrencyCode(code) || !isInt(v) || v < 0 || v > MAX_MINOR))) {
    fail('مبالغ الزكاة لكل عملة لازم تكون أرقام صحيحة لا تقل عن صفر', 'dueByCurrency');
  }
  if (raw.valuationDate !== undefined && raw.valuationDate !== null && !isValidISO(raw.valuationDate)) {
    fail('تاريخ تقييم الزكاة غير صحيح', 'valuationDate');
  }
  const record = makeZakatRecord({ ...raw, id: env.uid('zk') }, entityEnv(state, env));
  checkTexts(record);
  if (record.hawlStart && record.hawlStart > record.hawlEnd) fail('بداية الحول بعد نهايته', 'hawlStart');
  if (record.valuationDate && record.valuationDate > record.hawlEnd) fail('تاريخ تقييم الزكاة بعد نهاية الحول', 'valuationDate');
  if (state.zakatRecords.some((z) => z.hawlEnd === record.hawlEnd)) fail('الحول ده اتقفل قبل كده', 'hawlEnd');
  // without a nisab (no gold/silver price) nobody can tell whether the wealth reached it: refuse to close
  if (!(record.nisab > 0)) fail(MSG_NISAB_MISSING, 'nisab');
  // AAOIFI Shari'ah Standard No. 35 (Zakah): below the nisab at the end of the hawl no zakat is due and the hawl
  // lapses; a new one starts only when the wealth reaches the nisab again, so no next hawl start is set
  const hawlStartDate = record.net >= record.nisab ? record.hawlEnd : null;
  const settings = { ...state.settings, hawlStartDate };
  return withMeta(state, { zakatRecords: [...state.zakatRecords, record], settings }, env);
}

function zakatDeleteRecord(state, action, env) {
  findIn(state.zakatRecords, action.id);
  return withMeta(state, { zakatRecords: without(state.zakatRecords, action.id) }, env);
}

function snapshotUpsert(state, action, env) {
  const raw = requireObj(action.snapshot, 'snapshot');
  reqCurrency(raw);
  const snap = makeSnapshot(raw, entityEnv(state, env)); // without a currency: the base currency
  if (!isValidMonthKey(snap.month)) fail('شهر اللقطة غير صحيح', 'month');
  const list = [...state.snapshots.filter((s) => s.month !== snap.month), snap]
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  return withMeta(state, { snapshots: list }, env);
}

/**
 * state/replace { state }: migrate + validateState; out-of-range values (an oversized price or budget, an interval
 * past MAX_INTERVAL...) are repaired (schema repairState) instead of refusing the whole file, so a backup kept
 * from damaged data can still be restored. Refused when anything else is wrong (ledger-only problems refuse too:
 * an import must be clean).
 */
function stateReplace(state, action, env) {
  let loaded;
  try {
    loaded = loadableState(action.state);
  } catch (e) {
    throw new ValidationError(e.message || 'البيانات غير صالحة', 'state');
  }
  if (!loaded.state || loaded.errors.length) {
    throw new ValidationError(loaded.errors.slice(0, 3).map((e) => e.message).join('، ') || 'البيانات غير صالحة', 'state');
  }
  return { ...loaded.state, meta: { ...loaded.state.meta, updatedAt: env.now } };
}

function stateReset(state, action, env) {
  return createEmptyState(env);
}

const HANDLERS = {
  'settings/update': settingsUpdate,
  'settings/setBaseCurrency': settingsSetBaseCurrency,
  'fx/setRate': fxSetRate,
  'fx/deleteRate': fxDeleteRate,
  'meta/update': metaUpdate,
  'account/add': accountAdd,
  'account/update': accountUpdate,
  'account/delete': accountDelete,
  'category/add': categoryAdd,
  'category/update': categoryUpdate,
  'category/delete': categoryDelete,
  'tx/add': txAdd,
  'tx/update': txUpdate,
  'tx/delete': txDelete,
  'holding/add': holdingAdd,
  'holding/update': holdingUpdate,
  'holding/delete': holdingDelete,
  'holding/setPrice': holdingSetPrice,
  'budget/set': budgetSet,
  'budget/setMany': budgetSetMany,
  'budget/copy': budgetCopy,
  'recurring/add': recurringAdd,
  'recurring/update': recurringUpdate,
  'recurring/delete': recurringDelete,
  'recurring/post': recurringPost,
  'recurring/skip': recurringSkip,
  'goal/add': goalAdd,
  'goal/update': goalUpdate,
  'goal/delete': goalDelete,
  'debt/add': debtAdd,
  'debt/update': debtUpdate,
  'debt/delete': debtDelete,
  'zakat/closeHawl': zakatCloseHawl,
  'zakat/deleteRecord': zakatDeleteRecord,
  'snapshot/upsert': snapshotUpsert,
  'state/replace': stateReplace,
  'state/reset': stateReset,
};

/** Action types the reducer understands. */
export const ACTION_TYPES = Object.keys(HANDLERS);

export function reduce(state, action, env) {
  const handler = isObj(action) && Object.prototype.hasOwnProperty.call(HANDLERS, action.type) ? HANDLERS[action.type] : null;
  if (!handler) throw new Error(`Unknown action type: ${isObj(action) ? action.type : String(action)}`);
  return handler(state, action, env);
}
