// Zakat: nisab, hawl (Hijri by default), the zakatable base, the amount due and payments.
// Rulings follow SPEC §6.2 and §11 (AAOIFI / International Islamic Fiqh Academy).
// Pure functions; amounts in minor units; user-facing text in Arabic.
//
// Currencies (SPEC §13.4): zakat is assessed on the wealth as it stands on the day it falls due, at that day's
// rate. Every item (cash, holdings, receivables, deductions) is valued in the base currency (settings.currency) at
// the rate of the valuation date (the hawl date; asOf before it). Breakdown items keep the native amount (`value`,
// `currency`) and add its base value (`valueBase`); `zakatable`, the totals and the amount due are in the base
// currency. The nisab converts the metal price from settings.metalPricesCurrency into the base currency on the same
// date. A saved hawl (zakat record) stays in the currency it was made in (record.currency); payments toward a hawl
// are converted into that currency at the rate of each payment's own date (flow rule).
import {
  ASSET_CLASSES, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS, ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN,
  ZAKAT_JEWELRY_OPTIONS,
} from '../core/constants.js';
import { CURRENCIES, CURRENCY_CODES } from '../core/currencies.js';
import {
  baseCurrency, convert, convertPrice, itemCurrency, metalPricesCurrency, rateFor, toBase,
} from '../core/fx.js';
import { roundMinor, percentOf } from '../core/money.js';
import {
  addDays, addZakatYear, diffDays, formatHijri, isValidISO, isValidMonthKey, minISO, monthStart, relativeDays,
} from '../core/dates.js';
import { makeZakatRecord } from '../core/schema.js';
import {
  END_OF_TIME, accountBalances, accountCurrencies, holdingPositions, sortTransactions, txCurrency,
} from './ledger.js';
import { computeDebts } from './debts.js';
import { computePurification } from './purification.js';

const STALE_PRICE_DAYS = 7;
const DEDUCTION_WINDOW_DAYS = 365;
/** A saved hawl without a start date takes untagged payments made up to this many days before its end. */
const PAYMENT_LOOKBACK_DAYS = 365;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const digitsOf = (settings) => (settings?.digits === 'arab' ? 'arab' : 'latn');
const joinNotes = (...notes) => notes.filter(Boolean).join(' ');

// ---------------------------------------------------------------------------
// Arabic notes and messages
// ---------------------------------------------------------------------------
const NOTE = {
  negativeBalance: 'رصيد بالسالب (سحب على المكشوف أو بطاقة ائتمان): دين مستحق الآن فيُخصم من الوعاء.',
  negativeBalanceKept: 'الرصيد بالسالب دين عليك؛ لا يُخصم لأنك اخترت عدم خصم الديون من الإعدادات.',
  archivedAccount: 'حساب مؤرشف لكن ما زال فيه رصيد، فيدخل في الزكاة.',
  prepaid: 'يشمل زكاة دفعتها مقدمًا عن هذا الحول، لأن الزكاة المعجَّلة تُحسب ضمن مالك عند تمام الحول.',
  jewelryExempt: `حُلي للاستعمال الشخصي: ${ZAKAT_JEWELRY_OPTIONS.exempt.note} أما الحنفية فيوجبون فيه الزكاة، ويمكنك اختيار رأيهم من الإعدادات.`,
  jewelryZakatable: `حُلي للاستعمال الشخصي محسوب حسب اختيارك: ${ZAKAT_JEWELRY_OPTIONS.zakatable.note} أما جمهور الفقهاء فلا يوجبون الزكاة في الحُلي المعدّ للاستعمال.`,
  gold: 'ذهب للادخار أو الاستثمار: يُزكّى بقيمته السوقية.',
  silver: 'فضة للادخار أو الاستثمار: تُزكّى بقيمتها السوقية.',
  realEstate: 'عقار للسكن أو للإيجار (لم تشتره بنية التجارة): لا زكاة في قيمته، والزكاة في الإيجار المدخر فقط وهو محسوب ضمن أرصدة حساباتك. أما لو اشتريته بنية إعادة بيعه والربح منه فهو من عروض التجارة: اجعل نسبة الزكاة 100% حتى لو لم تعرضه للبيع بعد.',
  realEstateForSale: 'عقار اشتريته بنية التجارة (لإعادة بيعه والربح منه) فهو من عروض التجارة: يُزكّى بقيمته السوقية كل حول عند جمهور الفقهاء، وعند المالكية من يشتري وينتظر ارتفاع السعر يزكّيه عند بيعه عن سنة واحدة.',
  business: 'حصة في مشروع: الزكاة على نصيبك من أمواله الزكوية فقط (النقد والبضاعة بسعر السوق والديون المرجوة، ناقص ديونه المستحقة قريبًا)، ولا زكاة في المعدات والمباني والأثاث والسيارات. حدّد نسبة الزكاة بنسبة هذه الأموال من قيمة حصتك، ولو المشروع بيخرج الزكاة عن الشركاء فاجعلها 0%.',
  shares: 'أسهم أو صندوق: لو اشتريتها للمتاجرة (تبيع قريبًا) فالزكاة على قيمتها السوقية كاملة. ولو للاقتناء طويل الأجل فالزكاة عند مجمع الفقه الإسلامي (قرار 28 (3/4) و120 (3/13)) على ما يقابل حصتك من الأصول الزكوية للشركة (النقد والبضاعة والديون المرجوة)، فإن لم يكن لها أصول زكوية فالزكاة في الأرباح الموزعة فقط؛ فعدّل النسبة، و100% هنا احتياط. ولو الشركة أو الصندوق يُخرج الزكاة عنك فاجعلها 0% حتى لا تُزكّي مرتين.',
  zeroPct: 'نسبة الزكاة المحددة لهذا الاستثمار 0%، فلا يدخل في وعاء الزكاة. راجع النسبة لو تغيّر الغرض منه.',
  partialPct: 'يُحسب جزء من القيمة فقط حسب نسبة الأصول الزكوية التي حددتها لهذا الاستثمار.',
  noPrice: 'لا يوجد سعر حالي لهذا الاستثمار، فحسبنا قيمته بتكلفة الشراء. حدّث السعر لتكون الحسبة أدق.',
  doubtfulDebt: 'دين غير مرجو السداد: لا يدخل في الزكاة حتى تقبضه.',
  debtNoDueDate: 'دين بدون موعد سداد محدد: يُخصم كاملًا لأنه قد يُطلب في أي وقت.',
  debtPartlyDue: 'يُخصم فقط ما يُستحق سداده خلال 12 شهرًا من هذا الدين.',
  debtNotDue: 'هذا الدين يُستحق بعد أكثر من 12 شهرًا، فلا يُخصم هذا العام.',
  unpaidZakat: 'زكاة مستحقة عن حول سابق ولم تُخرج بعد: دين واجب الأداء فورًا، فيُخصم من وعاء هذا الحول عند من يرى خصم الديون.',
  purification: 'فوائد ربوية وأرباح غير مشروعة لم تتخلص منها بعد: ليست ملكًا لك، فلا زكاة فيها وتُخصم من وعاء الزكاة، ويجب إخراجها كاملة في وجوه الخير بنية التخلص منها.',
};

const metalName = (basis) => (basis === 'silver' ? 'الفضة' : 'الذهب');
const priceFieldName = (basis) => (basis === 'silver' ? 'سعر جرام الفضة' : 'سعر جرام الذهب عيار 24');

// ---------------------------------------------------------------------------
// Nisab, rate, hawl
// ---------------------------------------------------------------------------

/**
 * Nisab value: 85 g x gold24 price (default) or 595 g x silver price.
 * pricePerGram is the saved metal price, in `priceCurrency` (settings.metalPricesCurrency); value and
 * pricePerGramBase are in the base currency (`currency`), converted at the rate of `date` (no date: the latest rate).
 */
export function nisabInfo(settings, date) {
  const basis = settings?.nisabBasis === 'silver' ? 'silver' : 'gold';
  const grams = basis === 'silver' ? NISAB_SILVER_GRAMS : NISAB_GOLD_GRAMS;
  const raw = settings?.metalPrices?.[basis === 'silver' ? 'silver' : 'gold24'];
  const pricePerGram = isNum(raw) && raw > 0 ? raw : 0;
  const currency = baseCurrency(settings);
  const priceCurrency = metalPricesCurrency(settings);
  // Stock rule: the metal price converts into the base currency at the rate of the valuation date.
  const converted = pricePerGram > 0 ? convertPrice(pricePerGram, priceCurrency, currency, settings, date) : 0;
  const pricePerGramBase = converted > 0 ? converted : 0;
  return {
    basis,
    grams,
    pricePerGram,
    value: roundMinor(grams * pricePerGramBase),
    missingPrice: pricePerGramBase <= 0,
    currency,
    priceCurrency,
    pricePerGramBase,
  };
}

/** 2.5% per Hijri year, 2.577% when the user counts the hawl in Gregorian years. */
export function zakatRate(settings) {
  return settings?.zakatCalendar === 'gregorian' ? ZAKAT_RATE_GREGORIAN : ZAKAT_RATE_HIJRI;
}

/** Current hawl: due one zakat year after settings.hawlStartDate; 'due' from the due date on. */
export function hawlInfo(state, asOf) {
  const settings = state?.settings || {};
  const calendar = settings.zakatCalendar === 'gregorian' ? 'gregorian' : 'hijri';
  const startDate = isValidISO(settings.hawlStartDate) ? settings.hawlStartDate : null;
  if (!startDate) {
    return { startDate: null, dueDate: null, daysLeft: null, status: 'not_set', calendar, dueDateHijri: null };
  }
  const dueDate = addZakatYear(startDate, calendar);
  return {
    startDate,
    dueDate,
    daysLeft: diffDays(asOf, dueDate),
    status: asOf >= dueDate ? 'due' : 'running',
    calendar,
    dueDateHijri: formatHijri(dueDate, { digits: digitsOf(settings) }),
  };
}

/** The open hawl from settings.hawlStartDate ({ start, key } with key = its due date), or null. */
function openHawl(state) {
  const settings = state?.settings || {};
  if (!isValidISO(settings.hawlStartDate)) return null;
  const calendar = settings.zakatCalendar === 'gregorian' ? 'gregorian' : 'hijri';
  return { start: settings.hawlStartDate, key: addZakatYear(settings.hawlStartDate, calendar) };
}

/**
 * Which hawl each zakat payment dated <= cutoff pays: Map hawlKey -> [{ accountId, date, amount, native, currency }].
 * `native` is the part of the payment in its account currency (`currency`); `amount` is the same part in the hawl
 * currency (a saved hawl: its record.currency; any other hawl: the base currency), converted at the rate of the
 * payment's own date (flow rule), so what was paid toward a hawl never moves with later rates.
 * - A payment tagged with a hawl (tx.hawlKey) pays that hawl.
 * - An untagged payment (a recurring zakat rule, a quick entry) pays, oldest first, the saved hawls
 *   that still have zakat left and had started before it was paid (a saved hawl without a start date:
 *   up to a year before its end), then the open hawl (settings.hawlStartDate, not saved yet) when it was
 *   paid after that hawl started, as a payment in advance. What is left over stays with the last hawl it
 *   paid; a payment that fits no hawl (made before any hawl started) pays none.
 */
function allocateZakatPayments(state, cutoff = END_OF_TIME) {
  const settings = state?.settings || {};
  const base = baseCurrency(settings);
  const currencies = accountCurrencies(state);
  const records = (state?.zakatRecords || [])
    .filter((r) => isValidISO(r.hawlEnd))
    .sort((a, b) => (a.hawlEnd < b.hawlEnd ? -1 : a.hawlEnd > b.hawlEnd ? 1 : 0));
  const hawlCurrency = new Map(); // saved hawl -> the currency of its record (the first one when two share a hawl)
  for (const r of records) if (!hawlCurrency.has(r.hawlEnd)) hawlCurrency.set(r.hawlEnd, itemCurrency(r, settings));
  const currencyOf = (key) => hawlCurrency.get(key) || base;
  // Flow rule: a payment converts into the hawl currency at the rate of its own date.
  const inHawl = (native, currency, key, date) => convert(native, currency, currencyOf(key), settings, date);
  const out = new Map();
  const add = (key, tx, native, currency, amount) => {
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ accountId: tx.accountId, date: tx.date, amount, native, currency });
  };
  const left = new Map(); // saved hawl -> zakat not paid yet, in the hawl currency
  for (const r of records) {
    const due = Math.max(0, Number(r.due) || 0);
    // Two records of one hawl in different currencies (the app never makes them): at the hawl date's rate.
    const dueHere = convert(due, itemCurrency(r, settings), currencyOf(r.hawlEnd), settings, r.hawlEnd);
    left.set(r.hawlEnd, (left.get(r.hawlEnd) || 0) + dueHere);
  }
  const payments = sortTransactions((state?.transactions || []).filter((tx) => tx.type === 'zakat' && tx.date <= cutoff));
  const untagged = [];
  for (const tx of payments) {
    if (!isValidISO(tx.hawlKey)) {
      untagged.push(tx);
      continue;
    }
    const native = Number(tx.amount) || 0;
    const currency = txCurrency(state, tx, currencies);
    const amount = inHawl(native, currency, tx.hawlKey, tx.date);
    add(tx.hawlKey, tx, native, currency, amount);
    if (left.has(tx.hawlKey)) left.set(tx.hawlKey, left.get(tx.hawlKey) - amount);
  }
  const open = openHawl(state);
  const openKey = open && !left.has(open.key) ? open.key : null;
  for (const tx of untagged) {
    const currency = txCurrency(state, tx, currencies);
    let rest = Number(tx.amount) || 0; // in the payment's currency
    let last = null;
    for (const r of records) {
      if (rest <= 0) break;
      const start = isValidISO(r.hawlStart) ? r.hawlStart : addDays(r.hawlEnd, -PAYMENT_LOOKBACK_DAYS);
      const due = left.get(r.hawlEnd);
      if (!(due > 0) || tx.date <= start) continue;
      const dueHere = convert(due, currencyOf(r.hawlEnd), currency, settings, tx.date); // flow rule
      const part = Math.min(rest, dueHere);
      // Settling all that is left pays it exactly: no rounding remainder stays on the hawl.
      const amount = part === dueHere ? due : Math.min(due, inHawl(part, currency, r.hawlEnd, tx.date));
      add(r.hawlEnd, tx, part, currency, amount);
      left.set(r.hawlEnd, due - amount);
      rest -= part;
      last = r.hawlEnd;
    }
    let key = null;
    if (rest > 0 && openKey && tx.date > open.start) key = openKey;
    else if (rest > 0 && last) key = last;
    if (key) add(key, tx, rest, currency, inHawl(rest, currency, key, tx.date));
  }
  return out;
}

/** Sum of the allocated payments of a hawl, in the hawl currency. */
const paidFrom = (allocation, hawlKey) => (allocation.get(hawlKey) || []).reduce((s, p) => s + p.amount, 0);

/**
 * Zakat paid toward a hawl in the base currency. A hawl in the base currency already has its payments in it; a
 * saved hawl in another currency converts each payment into the base currency at the rate of its own date (flow
 * rule).
 */
function paidInBase(allocation, hawlKey, hawlCurrency, settings) {
  const base = baseCurrency(settings);
  if (hawlCurrency === base) return paidFrom(allocation, hawlKey);
  return (allocation.get(hawlKey) || []).reduce((s, p) => s + convert(p.native, p.currency, base, settings, p.date), 0);
}

/**
 * Zakat paid for a hawl (its key = its end date), counting payments dated <= asOf: payments tagged
 * with that hawl plus the share of untagged payments it receives (see allocateZakatPayments). In the hawl
 * currency: the record currency for a saved hawl, else the base currency; each payment converted at its own date.
 */
export function zakatPaidFor(state, hawlKey, asOf = END_OF_TIME) {
  if (!hawlKey) return 0;
  return paidFrom(allocateZakatPayments(state, asOf), hawlKey);
}

// ---------------------------------------------------------------------------
// Zakatable base
// ---------------------------------------------------------------------------

/** -n without ever giving -0. */
const negate = (n) => (n === 0 ? 0 : -n);

/** Zakat already paid in advance for `hawlKey` (dated <= date), per account it was paid from (account currency). */
function prepaidByAccount(state, date, hawlKey) {
  const out = new Map();
  if (!hawlKey) return out;
  for (const p of allocateZakatPayments(state, date).get(hawlKey) || []) {
    out.set(p.accountId, (out.get(p.accountId) || 0) + p.native);
  }
  return out;
}

/**
 * Cash in every account (any type) is zakatable. A negative balance (overdraft, credit card) is a
 * debt due now: a deduction item when `deductDebts`, else listed at 0. Returns { accounts, negatives }.
 * `value` is the balance in the account currency (`currency`); `valueBase` and `zakatable` are in the base currency.
 */
function accountItems(state, date, hawlKey, deductDebts) {
  const settings = state.settings || {};
  const balances = accountBalances(state, date);
  const prepaid = prepaidByAccount(state, date, hawlKey);
  const accounts = [];
  const negatives = [];
  for (const account of state.accounts || []) {
    const addBack = prepaid.get(account.id) || 0;
    const value = (balances[account.id] || 0) + addBack;
    if (value === 0 && (account.archived || (account.openingDate || '') > date)) continue;
    const currency = itemCurrency(account, settings);
    // Stock rule: the balance on the valuation date, at that date's rate.
    const valueBase = toBase(value, currency, settings, date);
    const prepaidNote = addBack > 0 ? NOTE.prepaid : '';
    if (value < 0 && deductDebts) {
      negatives.push({
        kind: 'deduction',
        id: account.id,
        label: account.name,
        value: -value,
        currency,
        valueBase: negate(valueBase),
        pct: 100,
        zakatable: valueBase,
        note: joinNotes(prepaidNote, NOTE.negativeBalance),
      });
      continue;
    }
    const negative = value < 0;
    accounts.push({
      kind: 'account',
      id: account.id,
      label: account.name,
      value,
      currency,
      valueBase,
      pct: negative ? 0 : 100,
      zakatable: negative ? 0 : valueBase,
      note: joinNotes(
        prepaidNote,
        negative ? NOTE.negativeBalanceKept : '',
        !negative && account.archived ? NOTE.archivedAccount : '',
      ),
    });
  }
  return { accounts, negatives };
}

function holdingLabel(holding, assetClass) {
  const cls = ASSET_CLASSES[assetClass];
  const name = String(holding.name || '').trim() || cls.label;
  if (assetClass === 'other' || name === cls.label || name.includes(cls.short)) return name;
  return `${name} (${cls.short})`;
}

function holdingNote(assetClass, pct, jewelry, jewelryZakatable, priceKnown) {
  let note;
  if (jewelry) note = jewelryZakatable ? NOTE.jewelryZakatable : NOTE.jewelryExempt;
  else if (assetClass === 'business') note = NOTE.business;
  else if (pct <= 0) note = assetClass === 'real_estate' ? NOTE.realEstate : NOTE.zeroPct;
  else if (pct < 100) note = NOTE.partialPct;
  else if (assetClass === 'real_estate') note = NOTE.realEstateForSale;
  else if (assetClass === 'gold') note = NOTE.gold;
  else if (assetClass === 'silver') note = NOTE.silver;
  else if (assetClass === 'stock' || assetClass === 'equity_fund') note = NOTE.shares;
  return joinNotes(note, priceKnown ? '' : NOTE.noPrice);
}

/**
 * Held investments at market value x zakatablePct. Personal-use gold/silver jewelry counts only
 * when settings.zakatJewelry === 'zakatable'. Items with 0% stay listed (zakatable 0) with a note.
 * `value` is in the holding currency; the zakatable share is taken of the base value.
 */
function holdingItems(state, date, settings) {
  const positions = holdingPositions(state, date);
  const jewelryZakatable = settings.zakatJewelry === 'zakatable';
  const items = [];
  for (const holding of state.holdings || []) {
    const pos = positions[holding.id];
    if (!pos || !(pos.quantity > 0)) continue;
    const assetClass = own(ASSET_CLASSES, holding.assetClass) ? holding.assetClass : 'other';
    const jewelry = !!holding.isPersonalJewelry && (assetClass === 'gold' || assetClass === 'silver');
    const setPct = isNum(holding.zakatablePct) ? holding.zakatablePct : ASSET_CLASSES[assetClass].zakatablePct;
    const basePct = Math.min(100, Math.max(0, setPct));
    const pct = jewelry && !jewelryZakatable ? 0 : basePct;
    const currency = pos.currency || itemCurrency(holding, settings);
    // Stock rule: the market value on the valuation date, at that date's rate.
    const valueBase = toBase(pos.value, currency, settings, date);
    items.push({
      kind: 'holding',
      id: holding.id,
      label: holdingLabel(holding, assetClass),
      value: pos.value,
      currency,
      valueBase,
      pct,
      zakatable: percentOf(valueBase, pct),
      note: holdingNote(assetClass, pct, jewelry, jewelryZakatable, pos.price != null),
    });
  }
  return items;
}

/** Part of a debt I owe that falls due within the deduction window (or has no due date). */
function deductibleAmount(debt, item, outstanding, limit) {
  let amount;
  if (Array.isArray(debt.installments) && debt.installments.length) {
    amount = 0;
    for (const e of item.schedule) {
      if (!e.dueDate || e.dueDate <= limit) amount += Math.max(0, e.remaining);
    }
  } else {
    amount = !debt.dueDate || debt.dueDate <= limit ? outstanding : 0;
  }
  return Math.min(outstanding, Math.max(0, amount));
}

function debtNote(debt, deductible, outstanding) {
  const hasInstallments = Array.isArray(debt.installments) && debt.installments.length > 0;
  if (deductible <= 0) return NOTE.debtNotDue;
  if (!hasInstallments && !debt.dueDate) return NOTE.debtNoDueDate;
  if (deductible < outstanding) return NOTE.debtPartlyDue;
  return '';
}

/**
 * Receivables (owed_to_me, open): collectible ones are zakatable, doubtful ones listed at 0.
 * Deductions (i_owe, open, when settings.zakatDeductDebts): amounts due within 12 months of `date`.
 * Deduction items carry a negative `zakatable` (their effect on the base). `value` is the outstanding amount in
 * the debt currency; `valueBase` and `zakatable` are in the base currency.
 */
function debtItems(state, date, settings) {
  const receivables = [];
  const deductions = [];
  const limit = addDays(date, DEDUCTION_WINDOW_DAYS);
  for (const item of computeDebts(state, date).items) {
    const { debt } = item;
    const outstanding = Math.max(0, item.outstanding);
    if (debt.closed || outstanding <= 0) continue;
    const person = String(debt.person || '').trim() || 'شخص';
    const currency = itemCurrency(debt, settings);
    // Stock rule: what is owed on the valuation date, at that date's rate.
    const valueBase = toBase(outstanding, currency, settings, date);
    if (debt.direction === 'owed_to_me') {
      const collectible = !!debt.collectible;
      receivables.push({
        kind: 'receivable',
        id: debt.id,
        label: `مستحق من ${person}`,
        value: outstanding,
        currency,
        valueBase,
        pct: collectible ? 100 : 0,
        zakatable: collectible ? valueBase : 0,
        note: collectible ? '' : NOTE.doubtfulDebt,
      });
    } else if (debt.direction === 'i_owe' && settings.zakatDeductDebts) {
      const deductible = deductibleAmount(debt, item, outstanding, limit);
      const deductibleBase = toBase(deductible, currency, settings, date);
      deductions.push({
        kind: 'deduction',
        id: debt.id,
        label: `دين لـ ${person}`,
        value: outstanding,
        currency,
        valueBase,
        pct: (deductible * 100) / outstanding,
        zakatable: deductibleBase > 0 ? -deductibleBase : 0, // never -0
        note: debtNote(debt, deductible, outstanding),
      });
    }
  }
  return { receivables, deductions };
}

/**
 * Zakat of saved hawls that ended before `date` and is still unpaid on `date`: a debt due now, deducted
 * like the user's other debts. `value` is in the record currency.
 */
function unpaidZakatItems(state, date, digits) {
  const settings = state.settings || {};
  const allocation = allocateZakatPayments(state, date);
  const items = [];
  for (const record of state.zakatRecords || []) {
    if (!isValidISO(record.hawlEnd) || record.hawlEnd >= date) continue;
    const remaining = Math.max(0, (Number(record.due) || 0) - paidFrom(allocation, record.hawlEnd));
    if (!(remaining > 0)) continue;
    const currency = itemCurrency(record, settings);
    // Stock rule: zakat still owed on the valuation date, at that date's rate.
    const valueBase = toBase(remaining, currency, settings, date);
    items.push({
      kind: 'deduction',
      id: record.id,
      label: `زكاة حول سابق لم تُخرج (${formatHijri(record.hawlEnd, { digits })})`,
      value: remaining,
      currency,
      valueBase,
      pct: 100,
      zakatable: negate(valueBase),
      note: NOTE.unpaidZakat,
    });
  }
  return items;
}

/**
 * Riba interest and impermissible profit not given away yet (computePurification byCurrency remaining): not the
 * user's property, so never zakatable. Always deducted, whatever the debts setting. One item per currency it is
 * owed in (id 'purification' for the base currency, 'purification:<code>' for another), valued at `date`.
 */
function purificationItems(state, date) {
  const settings = state.settings || {};
  const base = baseCurrency(settings);
  const pur = computePurification(state, date);
  const byCurrency = pur.byCurrency || { [base]: { remaining: pur.remaining, remainingBase: pur.remaining } };
  const items = [];
  for (const [code, row] of Object.entries(byCurrency)) {
    if (!(row && row.remaining > 0)) continue;
    const isBase = code === base;
    // computePurification values what is still owed at the rate of `date` (stock rule).
    const valueBase = row.remainingBase ?? toBase(row.remaining, code, settings, date);
    items.push({
      kind: 'deduction',
      id: isBase ? 'purification' : `purification:${code}`,
      label: isBase
        ? 'مبالغ التطهير (فوائد ربوية وأرباح غير مشروعة)'
        : `مبالغ التطهير بال${CURRENCIES[code]?.short || code} (فوائد ربوية وأرباح غير مشروعة)`,
      value: row.remaining,
      currency: code,
      valueBase,
      pct: 100,
      zakatable: negate(valueBase),
      note: NOTE.purification,
    });
  }
  return items;
}

/**
 * Items and totals valued at `date`. `hawlKey` (the hawl being assessed) lets zakat paid in advance
 * for that hawl count as part of the wealth, so prepaying never lowers the amount due.
 * Deductions: negative balances, debts due within 12 months and earlier hawls' unpaid zakat (when
 * settings.zakatDeductDebts), and purification money (always).
 * Every item is converted into the base currency at the rate of `date`; totals are in the base currency.
 */
function zakatBase(state, date, hawlKey) {
  const settings = state.settings || {};
  const deductDebts = !!settings.zakatDeductDebts;
  const { accounts, negatives } = accountItems(state, date, hawlKey, deductDebts);
  const holdings = holdingItems(state, date, settings);
  const { receivables, deductions: debtDeductions } = debtItems(state, date, settings);
  const deductions = [
    ...negatives,
    ...debtDeductions,
    ...(deductDebts ? unpaidZakatItems(state, date, digitsOf(settings)) : []),
    ...purificationItems(state, date),
  ];
  const sum = (list) => list.reduce((s, it) => s + it.zakatable, 0);
  const cash = sum(accounts);
  const investments = sum(holdings);
  const receivablesTotal = sum(receivables);
  const gross = cash + investments + receivablesTotal;
  const deductionsTotal = deductions.reduce((s, it) => s - it.zakatable, 0);
  return {
    items: [...accounts, ...holdings, ...receivables, ...deductions],
    totals: {
      cash, investments, receivables: receivablesTotal, gross, deductions: deductionsTotal,
      net: Math.max(0, gross - deductionsTotal),
    },
  };
}

/**
 * Full assessment at a valuation date: base, nisab, rate, whether zakat is due and how much (base currency; the
 * nisab converted at the rate of the same date as the wealth it is compared with).
 */
function assess(state, date, hawlKey) {
  const settings = state.settings || {};
  const base = zakatBase(state, date, hawlKey);
  const nisab = nisabInfo(settings, date);
  const rate = zakatRate(settings);
  const aboveNisab = !nisab.missingPrice && nisab.value > 0 && base.totals.net >= nisab.value;
  return { ...base, nisab, rate, aboveNisab, due: aboveNisab ? percentOf(base.totals.net, rate) : 0 };
}

/**
 * Saved hawls, newest first: { record, paid, remaining, currency, remainingBase }. paid and remaining are in the
 * record currency (`currency`); remainingBase is what is still owed in the base currency at the rate of asOf.
 */
function recordsWithPayments(state, asOf, allocation = allocateZakatPayments(state, asOf)) {
  const settings = state?.settings || {};
  return [...(state.zakatRecords || [])]
    .sort((a, b) => String(b.hawlEnd || '').localeCompare(String(a.hawlEnd || ''))
      || String(b.calculatedAt || '').localeCompare(String(a.calculatedAt || ''))
      || String(b.id || '').localeCompare(String(a.id || '')))
    .map((record) => {
      const paid = record.hawlEnd ? paidFrom(allocation, record.hawlEnd) : 0;
      const remaining = Math.max(0, (record.due || 0) - paid);
      const currency = itemCurrency(record, settings);
      // Stock rule: zakat still owed is valued in the base currency at the rate of asOf.
      return { record, paid, remaining, currency, remainingBase: toBase(remaining, currency, settings, asOf) };
    });
}

/** Currencies other than the base one used by the assessment whose rate is only the indicative placeholder. */
function estimatedCurrencies(settings, items, nisab, date) {
  const base = baseCurrency(settings);
  const used = new Set(items.map((it) => it.currency));
  if (nisab.pricePerGram > 0) used.add(nisab.priceCurrency);
  return CURRENCY_CODES.filter((code) => code !== base && used.has(code) && rateFor(settings, code, date).estimated);
}

function zakatWarnings(settings, nisab, hawl, aboveNisab, asOf, estimated = []) {
  const warnings = [];
  const metal = metalName(nisab.basis);
  const digits = digitsOf(settings);
  if (nisab.missingPrice) {
    warnings.push({
      code: 'missing_price',
      message: `سعر ${metal} غير مُدخل: لا يمكن معرفة النصاب ولا حساب الزكاة المستحقة. أدخل ${priceFieldName(nisab.basis)} من الإعدادات.`,
    });
  } else {
    const updated = String(settings.metalPricesUpdatedAt || '').slice(0, 10);
    if (!isValidISO(updated)) {
      warnings.push({
        code: 'stale_price',
        message: `تاريخ آخر تحديث لسعر ${metal} غير معروف: راجع السعر وحدّثه ليكون حساب النصاب والزكاة دقيقًا.`,
      });
    } else if (diffDays(updated, asOf) > STALE_PRICE_DAYS) {
      warnings.push({
        code: 'stale_price',
        message: `آخر تحديث لسعر ${metal} كان ${relativeDays(updated, asOf, { digits })}: حدّثه ليكون حساب النصاب والزكاة دقيقًا.`,
      });
    }
  }
  if (estimated.length) {
    const names = estimated.map((code) => `ال${CURRENCIES[code]?.short || code}`).join(' و');
    warnings.push({
      code: 'fx_estimated',
      message: `سعر صرف ${names} غير مُدخل: حسبنا قيمة أموالك بهذه العملة بسعر تقريبي. أدخل سعر الصرف من الإعدادات ليكون حساب النصاب والزكاة دقيقًا.`,
    });
  }
  if (hawl.status === 'not_set') {
    warnings.push({
      code: 'hawl_not_set',
      message: 'لم تحدد بداية الحول بعد: اختر التاريخ الذي بلغت فيه أموالك النصاب لنحسب لك موعد الزكاة.',
    });
  }
  if (!nisab.missingPrice && !aboveNisab) {
    let message;
    if (hawl.status === 'due') message = 'صافي أموالك الزكوية في موعد الحول كان أقل من النصاب: لا زكاة عليك عن هذا الحول.';
    else if (hawl.status === 'not_set') message = 'صافي أموالك الزكوية أقل من النصاب حاليًا: لا زكاة عليك الآن، ويبدأ حولك من اليوم الذي تبلغ فيه أموالك النصاب.';
    else {
      // The continuity of the hawl is disputed: say which view is applied and what the majority hold.
      message = 'صافي أموالك الزكوية أقل من النصاب حاليًا. ميزان يأخذ برأي الحنفية: العبرة ببلوغ النصاب في أول الحول وآخره، فلا زكاة عليك إن بقيت أموالك أقل من النصاب في موعد الحول. وعند جمهور الفقهاء ينقطع الحول متى نقص المال عن النصاب، ويبدأ حول جديد من يوم بلوغه النصاب مرة أخرى؛ فإن أخذت برأيهم فعدّل تاريخ بداية الحول.';
    }
    warnings.push({ code: 'below_nisab', message });
  }
  return warnings;
}

/**
 * Zakat estimate as of a date. Balances are valued at min(asOf, hawl due date), the same snapshot
 * buildZakatRecord uses, so payments made after the due date do not change the amount due.
 * Amounts are in the base currency (`currency`), every item converted at the rate of the valuation date;
 * paidCurrent converts each payment at its own date. records[] keep their own currency (see recordsWithPayments);
 * unpaidRecordsTotal is the sum of their remainingBase.
 */
export function computeZakat(state, asOf) {
  const settings = state?.settings || {};
  const base = baseCurrency(settings);
  const hawl = hawlInfo(state, asOf);
  const currentHawlKey = hawl.dueDate || null;
  const valuationDate = currentHawlKey ? minISO(asOf, currentHawlKey) : asOf;
  const a = assess(state, valuationDate, currentHawlKey);
  const allocation = allocateZakatPayments(state, asOf);
  const records = recordsWithPayments(state, asOf, allocation);
  // A saved record for the current hawl already tracks what is owed: never count it twice.
  const currentRecord = currentHawlKey ? records.find((r) => r.record.hawlEnd === currentHawlKey) : null;
  const paidCurrent = currentHawlKey
    ? paidInBase(allocation, currentHawlKey, currentRecord ? currentRecord.currency : base, settings)
    : 0;
  return {
    asOf,
    valuationDate,
    currency: base,
    nisab: a.nisab,
    rate: a.rate,
    items: a.items,
    totals: a.totals,
    aboveNisab: a.aboveNisab,
    due: a.due,
    hawl,
    currentHawlKey,
    paidCurrent,
    remainingCurrent: currentRecord ? 0 : Math.max(0, a.due - paidCurrent),
    records,
    unpaidRecordsTotal: records.reduce((s, r) => s + r.remainingBase, 0),
    warnings: zakatWarnings(settings, a.nisab, hawl, a.aboveNisab, asOf,
      estimatedCurrencies(settings, a.items, a.nisab, valuationDate)),
  };
}

/**
 * Snapshot that closes the current hawl: hawlEnd = the hawl due date (asOf when no hawl is set),
 * balances valued at min(asOf, hawlEnd). The reducer stores it. When the zakatable net was at or above
 * the nisab the next hawl starts at hawlEnd; when it was below, the hawl lapses and a new one starts
 * only on the day the wealth reaches the nisab again; without a metal price (record.nisab 0) the nisab
 * cannot be judged and the hawl must not be closed.
 * The record is in the base currency (record.currency); its breakdown items keep their native value and currency.
 */
export function buildZakatRecord(state, asOf, env) {
  const hawl = hawlInfo(state, asOf);
  const hawlEnd = hawl.dueDate || asOf;
  const a = assess(state, minISO(asOf, hawlEnd), hawlEnd);
  let note = '';
  if (a.nisab.missingPrice) note = `لم يكن سعر ${metalName(a.nisab.basis)} مُدخلًا وقت الحساب، فلم يُحكم ببلوغ النصاب.`;
  else if (!a.aboveNisab) note = 'صافي الأموال الزكوية كان أقل من النصاب في نهاية الحول، فلا زكاة عن هذا الحول وينتهي الحول. يبدأ حول جديد من اليوم الذي تبلغ فيه أموالك النصاب مرة أخرى.';
  if (!hawl.startDate) note = joinNotes(note, 'لم تكن بداية الحول محددة، فاعتُبر تاريخ الحساب نهاية الحول.');
  return makeZakatRecord({
    hawlStart: hawl.startDate,
    hawlEnd,
    currency: baseCurrency(state?.settings),
    nisab: a.nisab.value,
    rate: a.rate,
    zakatable: a.totals.gross,
    deductions: a.totals.deductions,
    net: a.totals.net,
    due: a.due,
    breakdown: a.items,
    note,
  }, env);
}

function snapshotDate(snapshot) {
  if (isValidISO(snapshot?.date)) return snapshot.date;
  return isValidMonthKey(snapshot?.month) ? monthStart(snapshot.month) : null;
}

/**
 * Suggested hawl start: the earliest snapshot date (on or before asOf) on which the zakatable net (the
 * computeZakat base, not net worth: a home, exempt jewelry and long-term debts do not count) reached
 * the nisab, valued with today's metal prices; else asOf when today's zakatable net reaches it; else
 * null (also null without a metal price). Wealth and nisab are compared in the base currency at the rate of the
 * same date.
 */
export function suggestHawlStart(state, asOf) {
  const settings = state?.settings;
  const nisab = nisabInfo(settings, asOf);
  if (nisab.missingPrice || nisab.value <= 0) return null;
  const dates = [...new Set((state.snapshots || []).map(snapshotDate).filter((d) => d && d <= asOf))].sort();
  for (const date of dates) {
    // Today's metal price, converted at that date's rate like the wealth it is compared with.
    const threshold = nisabInfo(settings, date).value;
    if (threshold > 0 && zakatBase(state, date, null).totals.net >= threshold) return date;
  }
  return zakatBase(state, asOf, null).totals.net >= nisab.value ? asOf : null;
}
