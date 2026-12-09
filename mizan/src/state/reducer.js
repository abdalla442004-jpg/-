// Pure state reducer. reduce(state, action, env) -> newState. Never mutates `state`; only the
// collections/items that change are copied. Invalid input throws ValidationError (Arabic message).
// env = { uid: (prefix) => id, now: ISO timestamp, today: ISO date }.

import {
  FALLBACK_CATEGORY, TX_TYPES, RISK_PROFILES, RECURRING_FREQUENCIES, DEBT_DIRECTIONS,
} from '../core/constants.js';
import { isValidISO, isValidMonthKey } from '../core/dates.js';
import {
  createEmptyState, migrate, validateState, makeAccount, makeCategory, makeTransaction, makeHolding,
  makeGoal, makeDebt, makeRecurring, makeZakatRecord, makeSnapshot,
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
const MAX_PRICE_HISTORY = 120;
const QTY_EPSILON = 1e-6;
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

// ---------------------------------------------------------------------------
// Settings / meta
// ---------------------------------------------------------------------------

const PCT_KEYS = ['operatingBufferPct', 'minOperatingPct', 'savingsTargetPct', 'inflationPct'];
const AMOUNT_KEYS = ['estimatedMonthlyIncome', 'estimatedMonthlyExpenses', 'minActionAmount'];
const ENUMS = {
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

function validateSettingsPatch(patch) {
  for (const k of PCT_KEYS) {
    if (k in patch && !(isNum(patch[k]) && patch[k] >= 0 && patch[k] <= 100)) fail('النسبة لازم تكون بين 0 و100', k);
  }
  for (const k of AMOUNT_KEYS) {
    if (k in patch && !(isInt(patch[k]) && patch[k] >= 0)) fail('المبلغ لازم يكون رقم صحيح لا يقل عن صفر', k);
  }
  if ('emergencyMonths' in patch && !(isNum(patch.emergencyMonths) && patch.emergencyMonths >= 0 && patch.emergencyMonths <= 24)) {
    fail('عدد شهور الطوارئ لازم يكون بين 0 و24', 'emergencyMonths');
  }
  if ('payday' in patch && !(isInt(patch.payday) && patch.payday >= 0 && patch.payday <= 31)) {
    fail('يوم الراتب لازم يكون بين 0 و31', 'payday');
  }
  if ('avgMonthsWindow' in patch && !(isInt(patch.avgMonthsWindow) && patch.avgMonthsWindow >= 1 && patch.avgMonthsWindow <= 24)) {
    fail('عدد الشهور لازم يكون بين 1 و24', 'avgMonthsWindow');
  }
  if ('roundingStep' in patch && !(isInt(patch.roundingStep) && patch.roundingStep >= 1)) {
    fail('خطوة التقريب لازم تكون رقم صحيح موجب', 'roundingStep');
  }
  for (const [k, allowed] of Object.entries(ENUMS)) {
    if (k in patch && !allowed.includes(patch[k])) fail(`قيمة غير مدعومة في خانة ${ENUM_LABELS[k]}`, k);
  }
  if ('riskProfile' in patch && !Object.prototype.hasOwnProperty.call(RISK_PROFILES, patch.riskProfile)) {
    fail('مستوى المخاطرة غير معروف', 'riskProfile');
  }
  if ('hawlStartDate' in patch && patch.hawlStartDate !== null && !isValidISO(patch.hawlStartDate)) {
    fail('تاريخ بداية الحول غير صحيح', 'hawlStartDate');
  }
  if ('expectedReturns' in patch) {
    const er = requireObj(patch.expectedReturns, 'expectedReturns');
    for (const [k, v] of Object.entries(er)) {
      if (!(isNum(v) && v >= 0 && v <= 100)) fail('نسبة العائد المتوقع لازم تكون بين 0 و100', `expectedReturns.${k}`);
    }
  }
  if ('metalPrices' in patch) {
    const mp = requireObj(patch.metalPrices, 'metalPrices');
    for (const [k, v] of Object.entries(mp)) {
      if (!METAL_KEYS.includes(k)) fail('معدن غير معروف', `metalPrices.${k}`);
      if (!(isNum(v) && v >= 0)) fail('سعر المعدن لازم يكون رقمًا لا يقل عن صفر', `metalPrices.${k}`);
    }
  }
}

function settingsUpdate(state, action, env) {
  const patch = requirePatch(action);
  validateSettingsPatch(patch);
  const next = { ...state.settings, ...patch };
  if ('expectedReturns' in patch) next.expectedReturns = { ...state.settings.expectedReturns, ...patch.expectedReturns };
  if ('metalPrices' in patch) {
    next.metalPrices = { ...state.settings.metalPrices, ...patch.metalPrices };
    if (Object.keys(patch.metalPrices).length) next.metalPricesUpdatedAt = env.today;
  }
  return withMeta(state, { settings: next }, env);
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
  checkGoalRef(state, account.goalId);
}

function accountAdd(state, action, env) {
  const raw = requireObj(action.account, 'account');
  if (!hasText(raw.name)) fail('اسم الحساب مطلوب', 'name');
  const account = makeAccount({ ...raw, id: env.uid('acc'), createdAt: env.now }, env);
  checkAccount(state, account);
  return withMeta(state, { accounts: [...state.accounts, account] }, env);
}

function accountUpdate(state, action, env) {
  const old = findIn(state.accounts, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الحساب مطلوب', 'name');
  const account = makeAccount(merged, env);
  checkAccount(state, account);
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
  const category = makeCategory({ ...raw, id: env.uid('cat'), system: false }, env);
  return withMeta(state, { categories: [...state.categories, category] }, env);
}

function categoryUpdate(state, action, env) {
  const old = findIn(state.categories, action.id);
  const patch = requirePatch(action);
  const merged = { ...old, ...patch, id: old.id, system: old.system };
  if (!hasText(merged.name)) fail('اسم التصنيف مطلوب', 'name');
  if (merged.kind !== old.kind) {
    const used = state.transactions.some((t) => t.categoryId === old.id)
      || state.recurring.some((r) => r.template.categoryId === old.id);
    if (used) fail('مينفعش تغيّر نوع تصنيف مستخدم في معاملات', 'kind');
  }
  const category = makeCategory(merged, env);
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
    nextMonth = { ...current, [action.categoryId]: amount };
  }
  const budgets = { ...state.budgets };
  if (action.month !== 'default' && Object.keys(nextMonth).length === 0) delete budgets[action.month];
  else budgets[action.month] = nextMonth;
  return withMeta(state, { budgets }, env);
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
 * ctx.template: skip checks that depend on the ledger state at posting time (rule definitions).
 */
function normalizeTx(state, raw, env, ctx = {}) {
  if (!TX_TYPES[raw.type]) fail('نوع المعاملة غير معروف', 'type');
  if (!isInt(raw.amount) || raw.amount <= 0) fail('المبلغ لازم يكون رقم صحيح أكبر من صفر', 'amount');
  if (!isValidISO(raw.date)) fail('التاريخ غير صحيح', 'date');
  if (raw.type === 'adjust' && raw.direction !== undefined && raw.direction !== 'in' && raw.direction !== 'out') {
    fail('اتجاه التسوية لازم يكون زيادة أو نقص', 'direction');
  }
  const tx = makeTransaction(raw, env);
  const prev = ctx.previous;

  const checkAcc = (id, field) => {
    const acc = state.accounts.find((a) => a.id === id);
    if (!acc) fail('الحساب غير موجود', field);
    const unchanged = prev && (prev.accountId === id || prev.toAccountId === id);
    if (acc.archived && !unchanged) fail('الحساب ده مؤرشف. اختار حساب تاني أو ألغِ الأرشفة.', field);
  };
  checkAcc(tx.accountId, 'accountId');

  if (tx.type === 'income' || tx.type === 'expense') {
    const found = state.categories.find((c) => c.id === tx.categoryId);
    if (!found) tx.categoryId = FALLBACK_CATEGORY[tx.type];
    else if (found.kind !== tx.type) fail('نوع التصنيف مش مناسب لنوع المعاملة', 'categoryId');
  }
  if (tx.type === 'transfer') {
    if (!tx.toAccountId) fail('اختار الحساب اللي هتحوّل له', 'toAccountId');
    if (tx.toAccountId === tx.accountId) fail('لازم التحويل يكون بين حسابين مختلفين', 'toAccountId');
    checkAcc(tx.toAccountId, 'toAccountId');
  }
  if (tx.goalId) checkGoalRef(state, tx.goalId);

  if (tx.holdingId !== undefined && !state.holdings.some((h) => h.id === tx.holdingId)) {
    fail('الاستثمار غير موجود', 'holdingId');
  }
  if (tx.type === 'buy' || tx.type === 'sell') {
    if (!(isNum(tx.quantity) && tx.quantity > 0)) fail('الكمية لازم تكون أكبر من صفر', 'quantity');
  }
  if (tx.type === 'sell' && !ctx.template) {
    const others = { ...state, transactions: state.transactions.filter((t) => t.id !== ctx.excludeId) };
    const held = holdingPositions(others, tx.date)[tx.holdingId]?.quantity || 0;
    if (tx.quantity > held + QTY_EPSILON) fail('الكمية المباعة أكبر من الكمية اللي عندك وقت البيع', 'quantity');
  }

  if (TX_TYPES[tx.type].needsDebt) {
    const debt = state.debts.find((d) => d.id === tx.debtId);
    if (!debt) fail('الدين غير موجود', 'debtId');
    if (debt.direction !== DEBT_TX_DIRECTION[tx.type]) fail('نوع المعاملة مش مناسب لاتجاه الدين', 'debtId');
    if ((tx.type === 'repay_in' || tx.type === 'repay_out') && !ctx.template) {
      const others = { ...state, transactions: state.transactions.filter((t) => t.id !== ctx.excludeId) };
      const outstanding = debtBalances(others)[debt.id]?.outstanding || 0;
      if (tx.amount > outstanding) fail('المبلغ أكبر من المتبقي على الدين', 'amount');
    }
  }
  return tx;
}

function txAdd(state, action, env) {
  const raw = requireObj(action.tx, 'tx');
  const tx = normalizeTx(state, { ...raw, id: env.uid('tx'), createdAt: env.now }, env);
  return withMeta(state, { transactions: [...state.transactions, tx] }, env);
}

function txUpdate(state, action, env) {
  const old = findIn(state.transactions, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  const tx = normalizeTx(state, merged, env, { excludeId: old.id, previous: old });
  return withMeta(state, { transactions: replaceById(state.transactions, old.id, tx) }, env);
}

function txDelete(state, action, env) {
  findIn(state.transactions, action.id);
  return withMeta(state, { transactions: without(state.transactions, action.id) }, env);
}

// ---------------------------------------------------------------------------
// Holdings
// ---------------------------------------------------------------------------

function checkHolding(state, h) {
  if (!hasText(h.name)) fail('اسم الاستثمار مطلوب', 'name');
  checkGoalRef(state, h.goalId);
}

function holdingAdd(state, action, env) {
  const raw = requireObj(action.holding, 'holding');
  if (!hasText(raw.name)) fail('اسم الاستثمار مطلوب', 'name');
  const holding = makeHolding({ ...raw, id: env.uid('hld'), createdAt: env.now }, env);
  checkHolding(state, holding);
  return withMeta(state, { holdings: [...state.holdings, holding] }, env);
}

function holdingUpdate(state, action, env) {
  const old = findIn(state.holdings, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الاستثمار مطلوب', 'name');
  const holding = makeHolding(merged, env);
  checkHolding(state, holding);
  return withMeta(state, { holdings: replaceById(state.holdings, old.id, holding) }, env);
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
  if ('interval' in raw && !(isInt(raw.interval) && raw.interval >= 1)) fail('الفاصل لازم يكون رقم صحيح لا يقل عن 1', 'interval');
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
  if (rule.endDate && rule.endDate < rule.startDate) fail('تاريخ النهاية قبل تاريخ البداية', 'endDate');
  // validate the template like a transaction (ledger-dependent checks happen when it is posted)
  normalizeTx(state, materializeRecurring(rule, rule.startDate), env, { template: true });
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

function recurringPost(state, action, env) {
  const rule = findIn(state.recurring, action.id);
  const date = action.date === undefined ? rule.nextDate : action.date;
  if (!isValidISO(date)) fail('التاريخ غير صحيح', 'date');
  const data = materializeRecurring(rule, date);
  if (action.amount !== undefined) data.amount = action.amount;
  const tx = normalizeTx(state, { ...data, id: env.uid('tx'), createdAt: env.now }, env);
  const nextRule = { ...rule, nextDate: nextOccurrence(date, rule) };
  return withMeta(state, {
    transactions: [...state.transactions, tx],
    recurring: replaceById(state.recurring, rule.id, nextRule),
  }, env);
}

function recurringSkip(state, action, env) {
  const rule = findIn(state.recurring, action.id);
  const nextRule = { ...rule, nextDate: nextOccurrence(rule.nextDate, rule) };
  return withMeta(state, { recurring: replaceById(state.recurring, rule.id, nextRule) }, env);
}

// ---------------------------------------------------------------------------
// Goals and debts
// ---------------------------------------------------------------------------

function checkGoal(goal) {
  if (!hasText(goal.name)) fail('اسم الهدف مطلوب', 'name');
  if (!(goal.targetAmount > 0)) fail('مبلغ الهدف لازم يكون أكبر من صفر', 'targetAmount');
}

function goalAdd(state, action, env) {
  const raw = requireObj(action.goal, 'goal');
  const goal = makeGoal({ ...raw, id: env.uid('goal'), createdAt: env.now }, env);
  if (!hasText(raw.name)) fail('اسم الهدف مطلوب', 'name');
  checkGoal(goal);
  return withMeta(state, { goals: [...state.goals, goal] }, env);
}

function goalUpdate(state, action, env) {
  const old = findIn(state.goals, action.id);
  const merged = { ...old, ...requirePatch(action), id: old.id, createdAt: old.createdAt };
  if (!hasText(merged.name)) fail('اسم الهدف مطلوب', 'name');
  const goal = makeGoal(merged, env);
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
}

function debtAdd(state, action, env) {
  const raw = requireObj(action.debt, 'debt');
  if (!hasText(raw.person)) fail('اسم الشخص مطلوب', 'person');
  if (raw.openingAmount !== undefined && !(isInt(raw.openingAmount) && raw.openingAmount >= 0)) {
    fail('المبلغ الافتتاحي لازم يكون رقم صحيح لا يقل عن صفر', 'openingAmount');
  }
  if (raw.direction !== undefined && !Object.prototype.hasOwnProperty.call(DEBT_DIRECTIONS, raw.direction)) {
    fail('اتجاه الدين غير معروف', 'direction');
  }
  const debt = makeDebt({ ...raw, id: env.uid('debt'), createdAt: env.now }, env);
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
  if (!(isInt(merged.openingAmount) && merged.openingAmount >= 0)) fail('المبلغ الافتتاحي غير صحيح', 'openingAmount');
  const debt = makeDebt(merged, env);
  checkDebt(debt);
  if (debt.direction !== old.direction && state.transactions.some((t) => t.debtId === old.id)) {
    fail('مينفعش تغيّر اتجاه دين عليه معاملات', 'direction');
  }
  return withMeta(state, { debts: replaceById(state.debts, old.id, debt) }, env);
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

function zakatCloseHawl(state, action, env) {
  const raw = requireObj(action.record, 'record');
  if (raw.hawlEnd !== undefined && !isValidISO(raw.hawlEnd)) fail('تاريخ نهاية الحول غير صحيح', 'hawlEnd');
  const record = makeZakatRecord({ ...raw, id: env.uid('zk') }, env);
  const settings = { ...state.settings, hawlStartDate: record.hawlEnd };
  return withMeta(state, { zakatRecords: [...state.zakatRecords, record], settings }, env);
}

function zakatDeleteRecord(state, action, env) {
  findIn(state.zakatRecords, action.id);
  return withMeta(state, { zakatRecords: without(state.zakatRecords, action.id) }, env);
}

function snapshotUpsert(state, action, env) {
  const raw = requireObj(action.snapshot, 'snapshot');
  const snap = makeSnapshot(raw);
  if (!isValidMonthKey(snap.month)) fail('شهر اللقطة غير صحيح', 'month');
  const list = [...state.snapshots.filter((s) => s.month !== snap.month), snap]
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  return withMeta(state, { snapshots: list }, env);
}

function stateReplace(state, action, env) {
  let migrated;
  try {
    migrated = migrate(action.state);
  } catch (e) {
    throw new ValidationError(e.message || 'البيانات غير صالحة', 'state');
  }
  const result = validateState(migrated);
  if (!result.ok) {
    throw new ValidationError(result.errors.slice(0, 3).map((e) => e.message).join('، '), 'state');
  }
  return { ...migrated, meta: { ...migrated.meta, updatedAt: env.now } };
}

function stateReset(state, action, env) {
  return createEmptyState(env);
}

const HANDLERS = {
  'settings/update': settingsUpdate,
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
