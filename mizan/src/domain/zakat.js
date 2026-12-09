// Zakat: nisab, hawl (Hijri by default), the zakatable base, the amount due and payments.
// Rulings follow SPEC §6.2 and §11 (AAOIFI / International Islamic Fiqh Academy).
// Pure functions; amounts in minor units; user-facing text in Arabic.
import {
  ASSET_CLASSES, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS, ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN,
  ZAKAT_JEWELRY_OPTIONS,
} from '../core/constants.js';
import { roundMinor, percentOf } from '../core/money.js';
import {
  addDays, addZakatYear, diffDays, formatHijri, isValidISO, isValidMonthKey, minISO, monthStart, relativeDays,
} from '../core/dates.js';
import { makeZakatRecord } from '../core/schema.js';
import { END_OF_TIME, accountBalances, holdingPositions } from './ledger.js';
import { computeDebts } from './debts.js';

const STALE_PRICE_DAYS = 7;
const DEDUCTION_WINDOW_DAYS = 365;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const digitsOf = (settings) => (settings?.digits === 'arab' ? 'arab' : 'latn');
const joinNotes = (...notes) => notes.filter(Boolean).join(' ');

// ---------------------------------------------------------------------------
// Arabic notes and messages
// ---------------------------------------------------------------------------
const NOTE = {
  negativeBalance: 'الرصيد بالسالب، فلا يدخل في حساب الزكاة.',
  archivedAccount: 'حساب مؤرشف لكن ما زال فيه رصيد، فيدخل في الزكاة.',
  prepaid: 'يشمل زكاة دفعتها مقدمًا عن هذا الحول، لأن الزكاة المعجَّلة تُحسب ضمن مالك عند تمام الحول.',
  jewelryExempt: `حُلي للاستعمال الشخصي: ${ZAKAT_JEWELRY_OPTIONS.exempt.note} أما الحنفية فيوجبون فيه الزكاة، ويمكنك اختيار رأيهم من الإعدادات.`,
  jewelryZakatable: `حُلي للاستعمال الشخصي محسوب حسب اختيارك: ${ZAKAT_JEWELRY_OPTIONS.zakatable.note} أما جمهور الفقهاء فلا يوجبون الزكاة في الحُلي المعدّ للاستعمال.`,
  gold: 'ذهب للادخار أو الاستثمار: يُزكّى بقيمته السوقية.',
  silver: 'فضة للادخار أو الاستثمار: تُزكّى بقيمتها السوقية.',
  realEstate: 'عقار للسكن أو الإيجار: الزكاة في الإيجار المدخر فقط، وهو محسوب ضمن أرصدة حساباتك. لو العقار معروض للبيع اجعل نسبة الزكاة 100%.',
  realEstateForSale: 'عقار معروض للبيع (عروض تجارة): يُزكّى بقيمته السوقية كل حول.',
  zeroPct: 'نسبة الزكاة المحددة لهذا الاستثمار 0%، فلا يدخل في وعاء الزكاة. راجع النسبة لو تغيّر الغرض منه.',
  partialPct: 'يُحسب جزء من القيمة فقط حسب نسبة الأصول الزكوية التي حددتها لهذا الاستثمار.',
  noPrice: 'لا يوجد سعر حالي لهذا الاستثمار، فحسبنا قيمته بتكلفة الشراء. حدّث السعر لتكون الحسبة أدق.',
  doubtfulDebt: 'دين غير مرجو السداد: لا يدخل في الزكاة حتى تقبضه.',
  debtNoDueDate: 'دين بدون موعد سداد محدد: يُخصم كاملًا لأنه قد يُطلب في أي وقت.',
  debtPartlyDue: 'يُخصم فقط ما يُستحق سداده خلال 12 شهرًا من هذا الدين.',
  debtNotDue: 'هذا الدين يُستحق بعد أكثر من 12 شهرًا، فلا يُخصم هذا العام.',
};

const metalName = (basis) => (basis === 'silver' ? 'الفضة' : 'الذهب');
const priceFieldName = (basis) => (basis === 'silver' ? 'سعر جرام الفضة' : 'سعر جرام الذهب عيار 24');

// ---------------------------------------------------------------------------
// Nisab, rate, hawl
// ---------------------------------------------------------------------------

/** Nisab value: 85 g x gold24 price (default) or 595 g x silver price. */
export function nisabInfo(settings) {
  const basis = settings?.nisabBasis === 'silver' ? 'silver' : 'gold';
  const grams = basis === 'silver' ? NISAB_SILVER_GRAMS : NISAB_GOLD_GRAMS;
  const raw = settings?.metalPrices?.[basis === 'silver' ? 'silver' : 'gold24'];
  const pricePerGram = isNum(raw) && raw > 0 ? raw : 0;
  return { basis, grams, pricePerGram, value: roundMinor(grams * pricePerGram), missingPrice: pricePerGram <= 0 };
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

/** Sum of zakat payments that reference a hawl (tx.hawlKey), optionally only those dated <= asOf. */
export function zakatPaidFor(state, hawlKey, asOf = END_OF_TIME) {
  if (!hawlKey) return 0;
  let paid = 0;
  for (const tx of state?.transactions || []) {
    if (tx.type === 'zakat' && tx.hawlKey === hawlKey && tx.date <= asOf) paid += Number(tx.amount) || 0;
  }
  return paid;
}

// ---------------------------------------------------------------------------
// Zakatable base
// ---------------------------------------------------------------------------

/** Zakat already paid in advance for `hawlKey` (dated <= date), per account it was paid from. */
function prepaidByAccount(state, date, hawlKey) {
  const out = new Map();
  if (!hawlKey) return out;
  for (const tx of state.transactions || []) {
    if (tx.type !== 'zakat' || tx.hawlKey !== hawlKey || tx.date > date) continue;
    out.set(tx.accountId, (out.get(tx.accountId) || 0) + (Number(tx.amount) || 0));
  }
  return out;
}

/** Cash in every account (any type) is zakatable; a negative balance counts as 0. */
function accountItems(state, date, hawlKey) {
  const balances = accountBalances(state, date);
  const prepaid = prepaidByAccount(state, date, hawlKey);
  const items = [];
  for (const account of state.accounts || []) {
    const addBack = prepaid.get(account.id) || 0;
    const value = (balances[account.id] || 0) + addBack;
    if (value === 0 && (account.archived || (account.openingDate || '') > date)) continue;
    const negative = value < 0;
    items.push({
      kind: 'account',
      id: account.id,
      label: account.name,
      value,
      pct: negative ? 0 : 100,
      zakatable: negative ? 0 : value,
      note: joinNotes(
        addBack > 0 ? NOTE.prepaid : '',
        negative ? NOTE.negativeBalance : '',
        !negative && account.archived ? NOTE.archivedAccount : '',
      ),
    });
  }
  return items;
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
  else if (pct <= 0) note = assetClass === 'real_estate' ? NOTE.realEstate : NOTE.zeroPct;
  else if (pct < 100) note = NOTE.partialPct;
  else if (assetClass === 'real_estate') note = NOTE.realEstateForSale;
  else if (assetClass === 'gold') note = NOTE.gold;
  else if (assetClass === 'silver') note = NOTE.silver;
  return joinNotes(note, priceKnown ? '' : NOTE.noPrice);
}

/**
 * Held investments at market value x zakatablePct. Personal-use gold/silver jewelry counts only
 * when settings.zakatJewelry === 'zakatable'. Items with 0% stay listed (zakatable 0) with a note.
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
    items.push({
      kind: 'holding',
      id: holding.id,
      label: holdingLabel(holding, assetClass),
      value: pos.value,
      pct,
      zakatable: percentOf(pos.value, pct),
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
 * Deduction items carry a negative `zakatable` (their effect on the base).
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
    if (debt.direction === 'owed_to_me') {
      const collectible = !!debt.collectible;
      receivables.push({
        kind: 'receivable',
        id: debt.id,
        label: `مستحق من ${person}`,
        value: outstanding,
        pct: collectible ? 100 : 0,
        zakatable: collectible ? outstanding : 0,
        note: collectible ? '' : NOTE.doubtfulDebt,
      });
    } else if (debt.direction === 'i_owe' && settings.zakatDeductDebts) {
      const deductible = deductibleAmount(debt, item, outstanding, limit);
      deductions.push({
        kind: 'deduction',
        id: debt.id,
        label: `دين لـ ${person}`,
        value: outstanding,
        pct: (deductible * 100) / outstanding,
        zakatable: deductible > 0 ? -deductible : 0, // never -0
        note: debtNote(debt, deductible, outstanding),
      });
    }
  }
  return { receivables, deductions };
}

/**
 * Items and totals valued at `date`. `hawlKey` (the hawl being assessed) lets zakat paid in advance
 * for that hawl count as part of the wealth, so prepaying never lowers the amount due.
 */
function zakatBase(state, date, hawlKey) {
  const settings = state.settings || {};
  const accounts = accountItems(state, date, hawlKey);
  const holdings = holdingItems(state, date, settings);
  const { receivables, deductions } = debtItems(state, date, settings);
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

/** Full assessment at a valuation date: base, nisab, rate, whether zakat is due and how much. */
function assess(state, date, hawlKey) {
  const settings = state.settings || {};
  const base = zakatBase(state, date, hawlKey);
  const nisab = nisabInfo(settings);
  const rate = zakatRate(settings);
  const aboveNisab = !nisab.missingPrice && nisab.value > 0 && base.totals.net >= nisab.value;
  return { ...base, nisab, rate, aboveNisab, due: aboveNisab ? percentOf(base.totals.net, rate) : 0 };
}

function recordsWithPayments(state, asOf) {
  return [...(state.zakatRecords || [])]
    .sort((a, b) => String(b.hawlEnd || '').localeCompare(String(a.hawlEnd || ''))
      || String(b.calculatedAt || '').localeCompare(String(a.calculatedAt || ''))
      || String(b.id || '').localeCompare(String(a.id || '')))
    .map((record) => {
      const paid = zakatPaidFor(state, record.hawlEnd, asOf);
      return { record, paid, remaining: Math.max(0, (record.due || 0) - paid) };
    });
}

function zakatWarnings(settings, nisab, hawl, aboveNisab, asOf) {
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
  if (hawl.status === 'not_set') {
    warnings.push({
      code: 'hawl_not_set',
      message: 'لم تحدد بداية الحول بعد: اختر التاريخ الذي بلغت فيه أموالك النصاب لنحسب لك موعد الزكاة.',
    });
  }
  if (!nisab.missingPrice && !aboveNisab) {
    warnings.push({
      code: 'below_nisab',
      message: hawl.status === 'due'
        ? 'صافي أموالك الزكوية في موعد الحول كان أقل من النصاب: لا زكاة عليك عن هذا الحول.'
        : 'صافي أموالك الزكوية أقل من النصاب حاليًا: لا زكاة عليك ما دام أقل من النصاب في موعد الحول.',
    });
  }
  return warnings;
}

/**
 * Zakat estimate as of a date. Balances are valued at min(asOf, hawl due date), the same snapshot
 * buildZakatRecord uses, so payments made after the due date do not change the amount due.
 */
export function computeZakat(state, asOf) {
  const settings = state?.settings || {};
  const hawl = hawlInfo(state, asOf);
  const currentHawlKey = hawl.dueDate || null;
  const valuationDate = currentHawlKey ? minISO(asOf, currentHawlKey) : asOf;
  const a = assess(state, valuationDate, currentHawlKey);
  const records = recordsWithPayments(state, asOf);
  const paidCurrent = zakatPaidFor(state, currentHawlKey, asOf);
  // A saved record for the current hawl already tracks what is owed: never count it twice.
  const currentClosed = !!currentHawlKey && records.some((r) => r.record.hawlEnd === currentHawlKey);
  return {
    asOf,
    valuationDate,
    nisab: a.nisab,
    rate: a.rate,
    items: a.items,
    totals: a.totals,
    aboveNisab: a.aboveNisab,
    due: a.due,
    hawl,
    currentHawlKey,
    paidCurrent,
    remainingCurrent: currentClosed ? 0 : Math.max(0, a.due - paidCurrent),
    records,
    unpaidRecordsTotal: records.reduce((s, r) => s + r.remaining, 0),
    warnings: zakatWarnings(settings, a.nisab, hawl, a.aboveNisab, asOf),
  };
}

/**
 * Snapshot that closes the current hawl: hawlEnd = the hawl due date (asOf when no hawl is set),
 * balances valued at min(asOf, hawlEnd). The reducer stores it and starts the next hawl.
 */
export function buildZakatRecord(state, asOf, env) {
  const hawl = hawlInfo(state, asOf);
  const hawlEnd = hawl.dueDate || asOf;
  const a = assess(state, minISO(asOf, hawlEnd), hawlEnd);
  let note = '';
  if (a.nisab.missingPrice) note = `لم يكن سعر ${metalName(a.nisab.basis)} مُدخلًا وقت الحساب، فلم يُحكم ببلوغ النصاب.`;
  else if (!a.aboveNisab) note = 'صافي الأموال الزكوية كان أقل من النصاب وقت الحساب، فلا زكاة مستحقة عن هذا الحول.';
  if (!hawl.startDate) note = joinNotes(note, 'لم تكن بداية الحول محددة، فاعتُبر تاريخ الحساب نهاية الحول.');
  return makeZakatRecord({
    hawlStart: hawl.startDate,
    hawlEnd,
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
 * Suggested hawl start: the earliest snapshot (on or before asOf) whose net worth reached the nisab,
 * else asOf when today's net zakatable wealth reaches it, else null (also null without a metal price).
 */
export function suggestHawlStart(state, asOf) {
  const nisab = nisabInfo(state?.settings);
  if (nisab.missingPrice || nisab.value <= 0) return null;
  const snaps = (state.snapshots || [])
    .map((s) => ({ s, date: snapshotDate(s) }))
    .filter((x) => x.date && x.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const { s, date } of snaps) {
    if ((Number(s.netWorth) || 0) >= nisab.value) return date;
  }
  return zakatBase(state, asOf, null).totals.net >= nisab.value ? asOf : null;
}
