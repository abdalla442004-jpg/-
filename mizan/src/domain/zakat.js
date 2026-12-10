// Zakat: nisab, hawl (Hijri by default), the zakatable base, the amount due and payments.
// Rulings follow SPEC §6.2 and §11 (AAOIFI / International Islamic Fiqh Academy).
// Pure functions; amounts in minor units; user-facing text in Arabic.
//
// Currencies (SPEC §13.4): zakat is assessed on the wealth as it stands on the day it falls due, at that day's
// rate. Every item (cash, holdings, receivables, deductions) is valued in the base currency (settings.currency) at
// the rate of the valuation date (the hawl date; asOf before it). Breakdown items keep the native amount (`value`,
// `currency`) and add its base value (`valueBase`); `zakatable`, the totals and the amount due are in the base
// currency. The nisab converts the metal price from settings.metalPricesCurrency into the base currency on the same
// date. The base currency only combines the currencies to judge the nisab and to total the zakat: what is owed is
// owed per currency (`dueByCurrency`: each currency's share of the net zakatable wealth, in that currency at the
// valuation date's rate), so changing the base currency never changes how many riyals or pounds are owed. A zakat
// payment settles the zakat owed in its own currency first; any excess converts into the other currencies' zakat at
// the rate of the later of its date and the hawl's valuation date (zakat paid early is added back to the wealth at
// its value on that date, so it is credited at the same value). A saved hawl (zakat record) keeps the currency it
// was made in (record.currency) and its per-currency dues (record.dueByCurrency; older records owe their whole due
// in record.currency).
import {
  ASSET_CLASSES, DEFAULT_SETTINGS, NISAB_GOLD_GRAMS, NISAB_GOLD_KARATS, NISAB_GOLD_KARAT_OPTIONS, NISAB_SILVER_GRAMS,
  ZAKAT_RATE_HIJRI, ZAKAT_RATE_GREGORIAN, ZAKAT_JEWELRY_OPTIONS, ZAKAT_JEWELRY_CLAIMS,
} from '../core/constants.js';
import { CURRENCIES, CURRENCY_CODES, FX_PIVOT, FX_STALE_DAYS } from '../core/currencies.js';
import {
  baseCurrency, convert, convertPrice, itemCurrency, metalPricesCurrency, rateFor, toBase,
} from '../core/fx.js';
import { allocateProportional, formatNumber, roundMinor, percentOf } from '../core/money.js';
import {
  addDays, addZakatYear, diffDays, formatDate, formatHijri, isValidISO, isValidMonthKey, minISO, monthStart,
  relativeDays,
} from '../core/dates.js';
import { makeZakatRecord } from '../core/schema.js';
import { sourceIdsForClaims } from '../core/sources.js';
import {
  END_OF_TIME, accountBalances, accountCurrencies, firstRecordedDate, holdingPositions, sortTransactions, txCurrency,
} from './ledger.js';
import { computeDebts } from './debts.js';
import { computePurification } from './purification.js';
import { memoized } from './memo.js';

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
// Mizan's own rule, naming no school: fatwa 8848 speaks of a woman's jewelry worn for adornment, while Mizan applies the
// user's jewelry setting to every gold or silver holding marked as personal-use jewelry (SPEC §11)
const JEWELRY_SCOPE = 'وميزان يطبّق اختيارك على كل ذهب أو فضة علّمته حُليًّا للاستعمال الشخصي.';
const NOTE = {
  negativeBalance: 'رصيد بالسالب (سحب على المكشوف أو بطاقة ائتمان): دين مستحق الآن فيُخصم من الوعاء.',
  negativeBalanceKept: 'الرصيد بالسالب دين عليك؛ لا يُخصم لأنك اخترت عدم خصم الديون من الإعدادات.',
  archivedAccount: 'حساب مؤرشف لكن ما زال فيه رصيد، فيدخل في الزكاة.',
  prepaid: 'يشمل زكاة دفعتها مقدمًا عن هذا الحول، لأن الزكاة المعجَّلة تُحسب ضمن مالك عند تمام الحول.',
  // both views with their holders, as fatwa 8848 names them (ZAKAT_JEWELRY_CLAIMS): jewelry items cite it. The exempt
  // note also shows under Mizan's default (settings.zakatJewelry), which the user may never have changed, so it says
  // that the first view is Mizan's default. Then the scope of the setting, labelled as Mizan's (JEWELRY_SCOPE)
  jewelryExempt: `حُلي للاستعمال الشخصي: ${ZAKAT_JEWELRY_OPTIONS.exempt.note} و${ZAKAT_JEWELRY_OPTIONS.zakatable.note} والرأي الأول هو ما يأخذ به ميزان افتراضيًا، ويمكنك اختيار الرأي الثاني من الإعدادات. ${JEWELRY_SCOPE}`,
  jewelryZakatable: `حُلي للاستعمال الشخصي محسوب حسب اختيارك: ${ZAKAT_JEWELRY_OPTIONS.zakatable.note} و${ZAKAT_JEWELRY_OPTIONS.exempt.note} ${JEWELRY_SCOPE}`,
  gold: 'ذهب للادخار أو الاستثمار: يُزكّى بقيمته السوقية.',
  silver: 'فضة للادخار أو الاستثمار: تُزكّى بقيمتها السوقية.',
  // zakat every hawl on real estate bought for trade is Mizan's rule and a disputed one (fatwa 6851 gives both views,
  // see realEstateForSale): this note labels it as Mizan's and says only that scholars differ, naming no one (§15.0)
  realEstate: 'عقار للسكن أو للإيجار (لم تشتره بنية التجارة): لا زكاة في قيمته، والزكاة في الإيجار المدخر فقط وهو محسوب ضمن أرصدة حساباتك. أما لو اشتريته بنية إعادة بيعه والربح منه فهو من عروض التجارة، وقاعدة ميزان أن يُزكّى كل حول بقيمته السوقية حتى لو لم تعرضه للبيع بعد (وفي ذلك خلاف بين العلماء)، فاجعل نسبة الزكاة 100%.',
  // the two views on a trader who waits for the price to rise, as fatwa 6851 names them, the fatwa's own choice and
  // what it answered (shares held for a rise), then fatwa 8767 (shares bought to be sold when their price rises: trade
  // goods at market value at the end of the hawl), and the yearly zakat Mizan keeps with its reason
  // (ZAKAT_TRADE_GOODS_CLAIMS; SPEC §11, §15.0)
  realEstateForSale: 'عقار اشتريته بنية التجارة (لإعادة بيعه والربح منه) فهو من عروض التجارة. وفيمن يشتري ثم ينتظر ارتفاع السعر ليبيع رأيان: يرى الجمهور من الحنفية والشافعية والحنابلة أن عليه الزكاة لكل سنة بقيمته وإن لم يُبَع، ويرى المالكية أنه لا زكاة عليه إلا بعد البيع، فإذا باعه زكّاه لسنة واحدة ولو مكث عنده أكثر من سنة، واختارت دار الإفتاء المصرية رأي المالكية في فتواها 6851 (2021) عن أسهم يشتريها صاحبها وينتظر ارتفاع سعرها، أما فتواها 8767 (2025) فترى أن السهم الذي اشتراه صاحبه متربصًا بغلاء سعره ليبيعه يُزكّى زكاة عروض التجارة بقيمته السوقية في نهاية الحول. وميزان يأخذ برأي الجمهور، وهو ما يوافق فتوى 8767، فيحسب زكاته كل حول بقيمته السوقية، فاسأل عالمًا تثق فيه.',
  business: 'حصة في مشروع: الزكاة على نصيبك من أمواله الزكوية فقط (النقد والبضاعة بسعر السوق والديون المرجوة، ناقص ديونه المستحقة قريبًا)، ولا زكاة في المعدات والمباني والأثاث والسيارات. حدّد نسبة الزكاة بنسبة هذه الأموال من قيمة حصتك، ولو المشروع بيخرج الزكاة عن الشركاء فاجعلها 0%.',
  shares: 'أسهم أو صندوق: لو اشتريتها للمتاجرة (لتبيعها قريبًا) فالزكاة على قيمتها السوقية كاملة. ولو للاقتناء طويل الأجل ففيها رأيان: معيار أيوفي للزكاة (35) وقرار مجمع الفقه الإسلامي الدولي 121 (13/3) يوجبان الزكاة على ما يقابل أسهمك من الأموال الزكوية للشركة (النقد والبضاعة والديون المرجوة)، فإن لم تكن لها أموال زكوية فالزكاة في الريع فقط. وترى دار الإفتاء المصرية (فتوى 8767) أن أسهم الشركة غير التجارية (الخدمية والإنتاجية والصناعية) التي لم تشترها للتجارة لا زكاة في أصلها، وإنما الزكاة ربع العشر في ربحها إذا بلغ النصاب وحال عليه الحول من يوم قبضه، أما أسهم الشركة التجارية فتُزكّى زكاة عروض التجارة بقيمتها السوقية. عدّل النسبة حسب الرأي الذي تتبعه (على رأي دار الإفتاء اجعلها 0% في أسهم الشركة غير التجارية، والأرباح التي قبضتها تُزكّى مع أموالك)، و100% هنا احتياط من ميزان. ولو الشركة أو الصندوق يُخرج الزكاة عنك (قرار المجمع 28 (4/3)) فاجعلها 0% حتى لا تُزكّي مرتين.',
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

/**
 * The registry claims behind NOTE.shares (SPEC §11): AAOIFI SS 35 and IIFA 121 (13/3) (zakat on the shares' part of
 * the company's zakatable assets), Dar al-Ifta fatwa 8767 (shares of a non-commercial company not bought for trade:
 * zakat on the profit only; a commercial company's shares: at market value) and IIFA 28 (4/3) (the company may pay it
 * on the shareholders' behalf). Stock and equity-fund items carry them.
 */
export const ZAKAT_SHARES_CLAIMS = Object.freeze([
  'sharia:aaoifi-ss35-zakah-shares-funds',
  'sharia:iifa-121-zakah-income-shares',
  'sharia:ifta-8767-zakah-shares',
  'sharia:iifa-28-zakah-shares',
]);

/**
 * The registry claims behind NOTE.realEstateForSale (SPEC §11): Dar al-Ifta fatwa 6851 (2021) names who holds each view
 * on a trader who buys and waits for the price to rise (zakat every year at its value; or none until the sale, then for
 * one year) and chooses the second, in answer to a question on shares held for a rise; its fatwa 8767 (2025) zakats a
 * share bought to be sold when its price rises as trade goods at market value at the end of the hawl, which agrees with
 * the yearly zakat Mizan keeps. Real estate counted in full as trade goods carries both.
 */
export const ZAKAT_TRADE_GOODS_CLAIMS = Object.freeze([
  'sharia:ifta-6851-trade-goods-mutarabbis',
  'sharia:ifta-8767-zakah-shares',
]);

/** Notes that name who holds a view, and the claims they cite (SPEC §15.0). Shares cite ZAKAT_SHARES_CLAIMS. */
const NOTE_CLAIMS = Object.freeze({
  jewelryExempt: ZAKAT_JEWELRY_CLAIMS,
  jewelryZakatable: ZAKAT_JEWELRY_CLAIMS,
  realEstateForSale: ZAKAT_TRADE_GOODS_CLAIMS,
});

/** "n days" after أكثر من (يوم، يومين، 3 إلى 10 أيام، 11 يومًا فأكثر), in the user's digits. */
const daysPhrase = (n, digits) => {
  if (n === 1) return 'يوم';
  if (n === 2) return 'يومين';
  return `${formatNumber(n, { digits })} ${n <= 10 ? 'أيام' : 'يومًا'}`;
};

const metalName = (basis) => (basis === 'silver' ? 'الفضة' : 'الذهب');

// ---------------------------------------------------------------------------
// Nisab, rate, hawl
// ---------------------------------------------------------------------------

/** The karat of the 85 g gold nisab: settings.nisabGoldKarat when it is 21 or 24, else the default 21 (SPEC §11). */
export function nisabGoldKarat(settings) {
  const karat = settings?.nisabGoldKarat;
  return NISAB_GOLD_KARATS.includes(karat) ? karat : DEFAULT_SETTINGS.nisabGoldKarat;
}

const NO_CLAIMS = Object.freeze([]);

/**
 * The nisab: 595 g x the silver price (basis 'silver'), or 85 g of gold of the karat in settings.nisabGoldKarat
 * (basis 'gold', the default): karat 21 (the default) x the gold21 price, karat 24 x the gold24 price. With karat 21
 * and no 21K price but a 24K one, the 21K gram is priced from the 24K one by purity, gold24 x 21 / 24, so the value is
 * roundMinor(85 x gold24 x 21 / 24) once converted (fromGold24, and the label says so): fatwa 8848 puts the nisab at
 * 85 g of 21K "or what equals it in the other karats". (The metal prices form's fill button rounds the 21K price it
 * types to a minor unit, so saving it can move the nisab by at most 85 half minor units.)
 * Returns { basis, karat (21 | 24, null for silver), metal (the settings.metalPrices key of the nisab's metal),
 * priceKey (the key its price was read from: 'gold24' when fromGold24, else metal), fromGold24, grams, pricePerGram,
 * value, missingPrice, currency, priceCurrency, pricePerGramBase, label, priceName, claimIds, sourceIds }.
 * pricePerGram is the metal price used, in `priceCurrency` (settings.metalPricesCurrency); value and pricePerGramBase
 * are in the base currency (`currency`), converted at the rate of `date` (no date: the latest rate). label names the
 * basis («قيمة 85 جرام ذهب عيار 21») and priceName the price it needs («سعر جرام الذهب عيار 21»), in the user's
 * digits: every screen and message that names the nisab takes them from here, except the zakat screen's nisab line,
 * the nisab line of its method card and the learn screen's nisab paragraph with karat 21, which state only Dar
 * al-Ifta's figure beside its sources and leave the fromGold24 arithmetic to a first-person note (SPEC §11).
 * claimIds / sourceIds: the verified claims behind the basis (karat 21: Dar al-Ifta's figure, ZAKAT_NISAB_CLAIMS; none
 * for karat 24 or silver).
 */
export function nisabInfo(settings, date) {
  const basis = settings?.nisabBasis === 'silver' ? 'silver' : 'gold';
  const karat = basis === 'gold' ? nisabGoldKarat(settings) : null;
  const option = karat ? NISAB_GOLD_KARAT_OPTIONS[karat] : null;
  const grams = basis === 'silver' ? NISAB_SILVER_GRAMS : NISAB_GOLD_GRAMS;
  const metal = option ? option.metal : 'silver';
  const saved = (key) => {
    const raw = settings?.metalPrices?.[key];
    return isNum(raw) && raw > 0 ? raw : 0;
  };
  let pricePerGram = saved(metal);
  let priceKey = metal;
  let fromGold24 = false;
  if (karat === 21 && pricePerGram <= 0 && saved('gold24') > 0) {
    // the 21K gram priced from the 24K one by purity; like every price here it is rounded only in `value` below
    pricePerGram = (saved('gold24') * 21) / 24;
    priceKey = 'gold24';
    fromGold24 = true;
  }
  const currency = baseCurrency(settings);
  const priceCurrency = metalPricesCurrency(settings);
  // Stock rule: the metal price converts into the base currency at the rate of the valuation date.
  const converted = pricePerGram > 0 ? convertPrice(pricePerGram, priceCurrency, currency, settings, date) : 0;
  const pricePerGramBase = converted > 0 ? converted : 0;
  const n = (v) => formatNumber(v, { digits: digitsOf(settings), decimals: 0 });
  let label = `قيمة ${n(NISAB_SILVER_GRAMS)} جرام فضة`;
  let priceName = 'سعر جرام الفضة';
  if (karat) {
    label = `قيمة ${n(NISAB_GOLD_GRAMS)} جرام ذهب عيار ${n(karat)}${karat === 24 ? ' (ذهب خالص)' : ''}`;
    if (fromGold24) label += ` (سعر جرامه محسوب من سعر عيار ${n(24)} × ${n(21)} ÷ ${n(24)})`;
    priceName = `سعر جرام الذهب عيار ${n(karat)}`;
  }
  return {
    basis,
    karat,
    metal,
    priceKey,
    fromGold24,
    grams,
    pricePerGram,
    value: roundMinor(grams * pricePerGramBase),
    missingPrice: pricePerGramBase <= 0,
    currency,
    priceCurrency,
    pricePerGramBase,
    label,
    priceName,
    claimIds: option ? option.claimIds : NO_CLAIMS,
    sourceIds: option ? option.sourceIds : NO_CLAIMS,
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

/** The base currency first, then the other catalog currencies: the order an excess payment settles other dues in. */
const settleOrder = (base) => [base, ...CURRENCY_CODES.filter((c) => c !== base)];

/** The date a saved hawl's wealth was valued on: record.valuationDate (records saved before it existed: hawlEnd). */
function recordValuationDate(record) {
  return isValidISO(record.valuationDate) && record.valuationDate <= record.hawlEnd ? record.valuationDate : record.hawlEnd;
}

/**
 * What a saved hawl owes, per currency: Map code -> native minor units. record.dueByCurrency when the record has
 * one; a record saved before zakat was tracked per currency owes its whole due in its own currency.
 */
function recordDues(record, settings) {
  const due = Math.max(0, Number(record?.due) || 0);
  const out = new Map();
  const by = record?.dueByCurrency;
  if (by && typeof by === 'object' && !Array.isArray(by)) {
    for (const code of CURRENCY_CODES) {
      if (Number.isSafeInteger(by[code]) && by[code] > 0) out.set(code, by[code]);
    }
    if (out.size > 0 || due === 0) return out;
  }
  if (due > 0) out.set(itemCurrency(record, settings), due);
  return out;
}

/** True while a hawl still owes something in some currency. */
const owesAny = (left) => [...left.values()].some((v) => v > 0);

/**
 * Settles `amount` (native minor units of `payCode`) against `left` (Map currency -> native still owed, updated
 * in place): the zakat owed in its own currency first, then the excess converted at the rate of `date` into the other
 * currencies' zakat, in `order`. Paying what is left of a currency (converted) settles it completely, so no rounding
 * remainder stays owed: a shortfall of at most one minor unit of the owed currency, or one that a single more minor
 * unit of the payment currency would cover, counts as paid. Returns { used (native minor units of `payCode` consumed), settled: Map currency ->
 * native minor units of that currency settled }.
 */
function settle(amount, payCode, left, order, settings, date) {
  const settled = new Map();
  const total = Math.max(0, Number(amount) || 0);
  let rest = total;
  const ownLeft = left.get(payCode) || 0;
  if (rest > 0 && ownLeft > 0) {
    const part = Math.min(rest, ownLeft);
    settled.set(payCode, part);
    left.set(payCode, ownLeft - part);
    rest -= part;
  }
  for (const code of order) {
    if (!(rest > 0)) break;
    const owed = left.get(code) || 0;
    if (code === payCode || !(owed > 0)) continue;
    const owedHere = convert(owed, code, payCode, settings, date); // what is still owed there, in the payment currency
    // A shortfall smaller than one minor unit of either currency is a conversion remainder (amounts round to whole
    // minor units both ways), not zakat still owed: paying what is left, converted, settles it completely.
    if (rest >= owedHere || owed - convert(rest, payCode, code, settings, date) <= 1
      || convert(rest + 1, payCode, code, settings, date) >= owed) {
      settled.set(code, owed);
      left.set(code, 0);
      rest = Math.max(0, rest - owedHere);
    } else {
      const part = Math.min(owed, convert(rest, payCode, code, settings, date));
      if (part > 0) settled.set(code, part);
      left.set(code, owed - part);
      rest = 0;
    }
  }
  return { used: total - rest, settled };
}

/**
 * The date a payment toward hawl `h` converts at: its own date (flow rule), or the hawl's valuation date for zakat
 * paid before it (zakat paid early is added back to the wealth at that date's value, so it is credited at it too).
 */
const creditDate = (h, date) => (h.valuationDate && h.valuationDate > date ? h.valuationDate : date);

/**
 * Which hawl each zakat payment dated <= cutoff pays: Map hawlKey -> hawl
 * { key, saved, currency, valuationDate, start, dues, left, parts }.
 * - A saved hawl (zakat record; `currency` = record.currency) owes `dues` per currency (see recordDues) and is
 *   settled payment by payment (`left` = what it still owes per currency).
 * - The open hawl (settings.hawlStartDate, not saved yet) and any other hawl key only collect their payments: their
 *   parts have `settled: null` until settleCollected settles them against assessed dues.
 * Each part is { accountId, date, native, currency, settled, over }: `native` is the share of the payment (in its
 * account currency, `currency`) this hawl received, `settled` the zakat it paid per currency (Map, native minor units
 * of each), `over` what it paid beyond every due (kept by the hawl as an overpayment, in the payment's currency).
 * A payment settles its own currency's zakat first; any excess converts at creditDate (see settle).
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
  const order = settleOrder(base);
  const currencies = accountCurrencies(state);
  const records = (state?.zakatRecords || [])
    .filter((r) => isValidISO(r.hawlEnd))
    .sort((a, b) => (a.hawlEnd < b.hawlEnd ? -1 : a.hawlEnd > b.hawlEnd ? 1 : 0));
  const hawls = new Map();
  for (const r of records) {
    let h = hawls.get(r.hawlEnd);
    if (!h) {
      h = {
        key: r.hawlEnd,
        saved: true,
        currency: itemCurrency(r, settings), // two records of one hawl (the app never makes them): the first one's
        valuationDate: recordValuationDate(r),
        start: isValidISO(r.hawlStart) ? r.hawlStart : addDays(r.hawlEnd, -PAYMENT_LOOKBACK_DAYS),
        dues: new Map(),
        left: null,
        parts: [],
      };
      hawls.set(r.hawlEnd, h);
    }
    for (const [code, amount] of recordDues(r, settings)) h.dues.set(code, (h.dues.get(code) || 0) + amount);
  }
  const saved = [...hawls.values()];
  for (const h of saved) h.left = new Map(h.dues);
  const open = openHawl(state);
  const openKey = open && !hawls.has(open.key) ? open.key : null;
  const hawlOf = (key) => {
    if (!hawls.has(key)) {
      hawls.set(key, { key, saved: false, currency: base, valuationDate: null, start: null, dues: null, left: null, parts: [] });
    }
    return hawls.get(key);
  };
  const payments = sortTransactions((state?.transactions || []).filter((tx) => tx.type === 'zakat' && tx.date <= cutoff));
  const untagged = [];
  for (const tx of payments) {
    if (!isValidISO(tx.hawlKey)) {
      untagged.push(tx);
      continue;
    }
    const h = hawlOf(tx.hawlKey);
    const native = Number(tx.amount) || 0;
    const currency = txCurrency(state, tx, currencies);
    const part = { accountId: tx.accountId, date: tx.date, native, currency, settled: null, over: 0 };
    if (h.left) {
      const { used, settled } = settle(native, currency, h.left, order, settings, creditDate(h, tx.date));
      part.settled = settled;
      part.over = native - used;
    }
    h.parts.push(part);
  }
  for (const tx of untagged) {
    const currency = txCurrency(state, tx, currencies);
    let rest = Number(tx.amount) || 0; // in the payment's currency
    let last = null;
    for (const h of saved) {
      if (rest <= 0) break;
      if (!owesAny(h.left) || tx.date <= h.start) continue;
      const { used, settled } = settle(rest, currency, h.left, order, settings, creditDate(h, tx.date));
      h.parts.push({ accountId: tx.accountId, date: tx.date, native: used, currency, settled, over: 0 });
      rest -= used;
      last = h;
    }
    if (!(rest > 0)) continue;
    const target = openKey && tx.date > open.start ? hawlOf(openKey) : last;
    if (!target) continue;
    // a saved hawl keeps what is left over as an overpayment; the open hawl settles it once its dues are assessed
    target.parts.push({
      accountId: tx.accountId, date: tx.date, native: rest, currency,
      settled: target.left ? new Map() : null, over: target.left ? rest : 0,
    });
  }
  return hawls;
}

/**
 * A copy of a collecting hawl (the open hawl, or any hawl key without a record) settled against `dues` ({ code:
 * native } or Map), with its payments credited at the later of their date and `valuationDate` (null: their own date),
 * oldest first. With no dues every payment is an overpayment. A missing hawl is treated as one without payments.
 */
function settleCollected(h, key, dues, valuationDate, settings) {
  const base = baseCurrency(settings);
  const order = settleOrder(base);
  const duesMap = dues instanceof Map ? new Map(dues) : new Map(Object.entries(dues || {}));
  const out = {
    key, saved: false, currency: base, valuationDate: valuationDate || null, start: null,
    dues: duesMap, left: new Map(duesMap), parts: [],
  };
  const parts = [...(h?.parts || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const p of parts) {
    const { used, settled } = settle(p.native, p.currency, out.left, order, settings, creditDate(out, p.date));
    out.parts.push({ ...p, settled, over: p.native - used });
  }
  return out;
}

/**
 * Where a settled hawl stands: { paid, remaining } in `into`, remainingBase (base currency) and byCurrency
 * { [code]: { due, paid, remaining, remainingBase } } (native minor units; base currency first).
 * paid values the settled zakat of each currency at the rate of the hawl's valuation date, like its due (an
 * overpayment counts at the rate it was credited at). remaining (in `into`) and remainingBase value what is still
 * owed at the rate of asOf (stock rule): what paying the rest takes today, so prefilling a payment with it settles
 * the hawl. With a single currency due = paid + remaining; across currencies the two differ by the rate move.
 */
function hawlFigures(h, into, settings, asOf) {
  const base = baseCurrency(settings);
  const date = h.valuationDate || h.key;
  const settled = new Map();
  const over = new Map();
  let paid = 0;
  for (const p of h.parts) {
    if (p.settled) for (const [code, amount] of p.settled) settled.set(code, (settled.get(code) || 0) + amount);
    if (p.over > 0) {
      over.set(p.currency, (over.get(p.currency) || 0) + p.over);
      paid += convert(p.over, p.currency, into, settings, creditDate(h, p.date));
    }
  }
  const byCurrency = {};
  let remaining = 0;
  let remainingBase = 0;
  for (const code of settleOrder(base)) {
    const due = h.dues?.get(code) || 0;
    const got = settled.get(code) || 0;
    const extra = over.get(code) || 0;
    if (!(due > 0 || got > 0 || extra > 0)) continue;
    const left = Math.max(0, h.left?.get(code) || 0);
    // Stock rule: zakat still owed is valued in the base currency at the rate of asOf.
    const leftBase = toBase(left, code, settings, asOf);
    byCurrency[code] = { due, paid: got + extra, remaining: left, remainingBase: leftBase };
    paid += convert(got, code, into, settings, date);
    remaining += convert(left, code, into, settings, asOf);
    remainingBase += leftBase;
  }
  return { paid, remaining, remainingBase, byCurrency };
}

/**
 * Zakat paid for a hawl (its key = its end date), counting payments dated <= asOf: payments tagged
 * with that hawl plus the share of untagged payments it receives (see allocateZakatPayments). In the hawl
 * currency (the record currency for a saved hawl, else the base currency), valued like hawlFigures' `paid`. The open
 * hawl is settled against the dues assessed on its valuation date (min(asOf, its end)).
 */
export function zakatPaidFor(state, hawlKey, asOf = END_OF_TIME) {
  if (!hawlKey) return 0;
  const settings = state?.settings || {};
  const h = allocateZakatPayments(state, asOf).get(hawlKey);
  if (!h) return 0;
  if (h.saved) return hawlFigures(h, h.currency, settings, asOf).paid;
  const open = openHawl(state);
  if (open && open.key === hawlKey) {
    const valuationDate = minISO(asOf, hawlKey);
    const { dueByCurrency } = assess(state, valuationDate, hawlKey, wealthDateFor(state, valuationDate, asOf));
    return hawlFigures(settleCollected(h, hawlKey, dueByCurrency, valuationDate, settings), baseCurrency(settings), settings, asOf).paid;
  }
  // a hawl key with no record: nothing known is owed, so every payment toward it counts as paid at its own date
  return hawlFigures(settleCollected(h, hawlKey, null, null, settings), baseCurrency(settings), settings, asOf).paid;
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
  for (const p of allocateZakatPayments(state, date).get(hawlKey)?.parts || []) {
    out.set(p.accountId, (out.get(p.accountId) || 0) + p.native);
  }
  return out;
}

/**
 * Cash in every account (any type) is zakatable. A negative balance (overdraft, credit card) is a
 * debt due now: a deduction item when `deductDebts`, else listed at 0. Returns { accounts, negatives }.
 * `value` is the balance in the account currency (`currency`) on `at` (the day the wealth is read on, see
 * wealthDateFor); `valueBase` and `zakatable` are in the base currency at the rate of the valuation date `date`.
 */
function accountItems(state, date, hawlKey, deductDebts, at = date) {
  const settings = state.settings || {};
  const balances = accountBalances(state, at);
  const prepaid = prepaidByAccount(state, at, hawlKey);
  const accounts = [];
  const negatives = [];
  for (const account of state.accounts || []) {
    const addBack = prepaid.get(account.id) || 0;
    const value = (balances[account.id] || 0) + addBack;
    if (value === 0 && (account.archived || (account.openingDate || '') > at)) continue;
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

/** The NOTE key of a holding's own note, or null when it has none. */
function holdingNoteKey(assetClass, pct, jewelry, jewelryZakatable) {
  if (jewelry) return jewelryZakatable ? 'jewelryZakatable' : 'jewelryExempt';
  if (assetClass === 'business') return 'business';
  if (pct <= 0) return assetClass === 'real_estate' ? 'realEstate' : 'zeroPct';
  if (pct < 100) return 'partialPct';
  if (assetClass === 'real_estate') return 'realEstateForSale';
  if (assetClass === 'gold') return 'gold';
  if (assetClass === 'silver') return 'silver';
  if (assetClass === 'stock' || assetClass === 'equity_fund') return 'shares';
  return null;
}

function holdingNote(key, priceKnown) {
  return joinNotes(key ? NOTE[key] : '', priceKnown ? '' : NOTE.noPrice);
}

/**
 * Held investments at market value x zakatablePct. Personal-use gold/silver jewelry counts only
 * when settings.zakatJewelry === 'zakatable'. Items with 0% stay listed (zakatable 0) with a note.
 * `value` is in the holding currency (the position on `at`); the zakatable share is taken of the base value (at the
 * rate of `date`). Stocks and equity funds carry the registry claims behind their note (claimIds, sourceIds), and so do
 * the notes that name who holds a view (personal jewelry, real estate counted as trade goods: NOTE_CLAIMS).
 */
function holdingItems(state, date, settings, at = date) {
  const positions = holdingPositions(state, at);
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
    const shares = assetClass === 'stock' || assetClass === 'equity_fund';
    const noteKey = holdingNoteKey(assetClass, pct, jewelry, jewelryZakatable);
    const claims = shares ? ZAKAT_SHARES_CLAIMS : (noteKey && own(NOTE_CLAIMS, noteKey) ? NOTE_CLAIMS[noteKey] : null);
    items.push({
      kind: 'holding',
      id: holding.id,
      label: holdingLabel(holding, assetClass),
      value: pos.value,
      currency,
      valueBase,
      pct,
      zakatable: percentOf(valueBase, pct),
      note: holdingNote(noteKey, pos.price != null),
      ...(claims ? { claimIds: [...claims], sourceIds: sourceIdsForClaims(claims) } : {}),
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
 * the debt currency (on `at`); `valueBase` and `zakatable` are in the base currency (at the rate of `date`).
 */
function debtItems(state, date, settings, at = date) {
  const receivables = [];
  const deductions = [];
  const limit = addDays(date, DEDUCTION_WINDOW_DAYS);
  for (const item of computeDebts(state, at).items) {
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
 * Zakat of saved hawls that ended before `date` and is still unpaid on `at` (the day the wealth is read on): a debt
 * due now, deducted like the user's other debts. One item per currency the zakat is still owed in (`value` native):
 * id record.id for the record currency, '<record.id>:<code>' for another. Two records of one hawl share its dues:
 * listed once.
 */
function unpaidZakatItems(state, date, digits, at = date) {
  const settings = state.settings || {};
  const allocation = allocateZakatPayments(state, at);
  const items = [];
  const seen = new Set();
  for (const record of state.zakatRecords || []) {
    if (!isValidISO(record.hawlEnd) || record.hawlEnd >= date || seen.has(record.hawlEnd)) continue;
    seen.add(record.hawlEnd);
    const h = allocation.get(record.hawlEnd);
    if (!h?.left) continue;
    const recordCode = itemCurrency(record, settings);
    const when = formatHijri(record.hawlEnd, { digits });
    for (const code of [recordCode, ...CURRENCY_CODES.filter((c) => c !== recordCode)]) {
      const remaining = Math.max(0, h.left.get(code) || 0);
      if (!(remaining > 0)) continue;
      const isOwn = code === recordCode;
      // Stock rule: zakat still owed on the valuation date, at that date's rate.
      const valueBase = toBase(remaining, code, settings, date);
      items.push({
        kind: 'deduction',
        id: isOwn ? record.id : `${record.id}:${code}`,
        label: isOwn
          ? `زكاة حول سابق لم تُخرج (${when})`
          : `زكاة حول سابق لم تُخرج بال${CURRENCIES[code]?.short || code} (${when})`,
        value: remaining,
        currency: code,
        valueBase,
        pct: 100,
        zakatable: negate(valueBase),
        note: NOTE.unpaidZakat,
      });
    }
  }
  return items;
}

/**
 * Riba interest and impermissible profit not given away yet on `at` (computePurification byCurrency remaining): not
 * the user's property, so never zakatable. Always deducted, whatever the debts setting. One item per currency it is
 * owed in (id 'purification' for the base currency, 'purification:<code>' for another), valued at `date`.
 */
function purificationItems(state, date, at = date) {
  const settings = state.settings || {};
  const base = baseCurrency(settings);
  const pur = computePurification(state, at);
  const byCurrency = pur.byCurrency || { [base]: { remaining: pur.remaining, remainingBase: pur.remaining } };
  const items = [];
  for (const [code, row] of Object.entries(byCurrency)) {
    if (!(row && row.remaining > 0)) continue;
    const isBase = code === base;
    // Stock rule: what is still owed, at the rate of the valuation date.
    const valueBase = toBase(row.remaining, code, settings, date);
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
 * Balances, positions and debts are read on `at` (normally `date`; see wealthDateFor); every item is converted into
 * the base currency at the rate of `date`; totals are in the base currency.
 */
function zakatBase(state, date, hawlKey, at = date) {
  const settings = state.settings || {};
  const deductDebts = !!settings.zakatDeductDebts;
  const { accounts, negatives } = accountItems(state, date, hawlKey, deductDebts, at);
  const holdings = holdingItems(state, date, settings, at);
  const { receivables, deductions: debtDeductions } = debtItems(state, date, settings, at);
  const deductions = [
    ...negatives,
    ...debtDeductions,
    ...(deductDebts ? unpaidZakatItems(state, date, digitsOf(settings), at) : []),
    ...purificationItems(state, date, at),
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
 * The zakat due split by the currency it is owed in: { [code]: native minor units }, base currency first, only
 * currencies with a share ({} when nothing is due). Each currency's net zakatable wealth is the zakatable share of
 * its items (assets minus the deductions owed in it); a currency whose deductions exceed its own wealth takes the
 * rest off the other currencies (base currency first). Each currency other than the base one owes `rate`% of its
 * own net, rounded to its minor unit; the base currency owes the rest of `due`, so at the rate of `date` the shares
 * add up to `due` exactly (with no base-currency share the total can differ from `due` by half a minor unit).
 */
function splitDue(items, due, rate, settings, date) {
  if (!(due > 0)) return {};
  const base = baseCurrency(settings);
  const order = settleOrder(base);
  const netBase = new Map(); // currency -> net zakatable wealth in the base currency (signed)
  const netNative = new Map(); // currency -> the same in that currency's minor units
  for (const it of items) {
    if (!it.zakatable) continue;
    const code = CURRENCY_CODES.includes(it.currency) ? it.currency : base;
    const native = code === base ? it.zakatable : Math.sign(it.zakatable) * percentOf(Math.abs(it.value), it.pct);
    netBase.set(code, (netBase.get(code) || 0) + it.zakatable);
    netNative.set(code, (netNative.get(code) || 0) + native);
  }
  for (const code of order) {
    let deficit = -(netBase.get(code) || 0);
    if (!(deficit > 0)) continue;
    netBase.set(code, 0);
    netNative.set(code, 0);
    for (const other of order) {
      if (!(deficit > 0)) break;
      const have = netBase.get(other) || 0;
      if (other === code || !(have > 0)) continue;
      const take = Math.min(deficit, have);
      netBase.set(other, have - take);
      // Stock rule: deductions offset the other currency's wealth at the valuation date's rate.
      netNative.set(other, take === have ? 0 : (netNative.get(other) || 0) - convert(take, base, other, settings, date));
      deficit -= take;
    }
  }
  const out = {};
  let others = 0;
  for (const code of order) {
    if (code === base || !((netBase.get(code) || 0) > 0)) continue;
    const owed = percentOf(Math.max(0, netNative.get(code) || 0), rate);
    if (!(owed > 0)) continue;
    out[code] = owed;
    others += toBase(owed, code, settings, date); // stock rule: valued at the valuation date's rate
  }
  if ((netBase.get(base) || 0) > 0 && due - others > 0) return { [base]: due - others, ...out };
  return out;
}

/**
 * The day the wealth is read on for a valuation date: the valuation date itself, unless nothing at all is recorded
 * on or before it (recording started after the hawl ended, e.g. a past hawl start chosen at onboarding while the
 * opening balances are dated today). Then the balances as first recorded (on the first recorded date, never after
 * asOf) stand for the wealth on the valuation date, instead of an empty ledger that would read as below the nisab.
 */
function wealthDateFor(state, valuationDate, asOf) {
  const first = firstRecordedDate(state);
  return first && first > valuationDate && first <= asOf ? first : valuationDate;
}

/**
 * Full assessment at a valuation date: base, nisab, rate, whether zakat is due and how much (base currency; the
 * nisab converted at the rate of the same date as the wealth it is compared with), and dueByCurrency (see splitDue).
 * `at` is the day balances are read on (wealthDateFor; normally `date`).
 */
function assess(state, date, hawlKey, at = date) {
  const settings = state.settings || {};
  const base = zakatBase(state, date, hawlKey, at);
  const nisab = nisabInfo(settings, date);
  const rate = zakatRate(settings);
  const aboveNisab = !nisab.missingPrice && nisab.value > 0 && base.totals.net >= nisab.value;
  const due = aboveNisab ? percentOf(base.totals.net, rate) : 0;
  return { ...base, nisab, rate, aboveNisab, due, dueByCurrency: splitDue(base.items, due, rate, settings, date) };
}

/**
 * Saved hawls, newest first: { record, paid, remaining, currency, remainingBase, byCurrency }. paid and remaining
 * are in the record currency (`currency`): paid at the rate of the record's valuation date, remaining (what is still
 * owed) at the rate of asOf (see hawlFigures); remainingBase is the same in the base currency; byCurrency is
 * { [code]: { due, paid, remaining, remainingBase } }, native per currency the zakat is owed or was paid in.
 */
function recordsWithPayments(state, asOf, allocation = allocateZakatPayments(state, asOf)) {
  const settings = state?.settings || {};
  return [...(state.zakatRecords || [])]
    .sort((a, b) => String(b.hawlEnd || '').localeCompare(String(a.hawlEnd || ''))
      || String(b.calculatedAt || '').localeCompare(String(a.calculatedAt || ''))
      || String(b.id || '').localeCompare(String(a.id || '')))
    .map((record) => {
      const currency = itemCurrency(record, settings);
      let h = isValidISO(record.hawlEnd) ? allocation.get(record.hawlEnd) : null;
      if (!h) {
        // a record without a valid hawl date takes no payment: it still owes all of its zakat
        const dues = recordDues(record, settings);
        h = { key: null, saved: true, currency, valuationDate: null, start: null, dues, left: new Map(dues), parts: [] };
      }
      const { paid, remaining, remainingBase, byCurrency } = hawlFigures(h, currency, settings, asOf);
      return { record, paid, remaining, currency, remainingBase, byCurrency };
    });
}

/**
 * The exchange rates behind an assessment valued at `date`: { estimated: [codes], stale: [{ code, date, days }] }.
 * Only when it involves more than one currency (the base currency, the items' currencies, the metal prices'): each
 * of them other than EGP (every rate is quoted in EGP) needs a saved rate (else the indicative placeholder is used:
 * estimated), and one saved more than FX_STALE_DAYS days away from `date` is stale.
 */
function fxChecks(settings, items, nisab, date) {
  const involved = new Set([baseCurrency(settings)]);
  for (const it of items) if (it.currency) involved.add(it.currency);
  if (nisab.pricePerGram > 0) involved.add(nisab.priceCurrency);
  const estimated = [];
  const stale = [];
  if (involved.size < 2) return { estimated, stale };
  for (const code of CURRENCY_CODES) {
    if (code === FX_PIVOT || !involved.has(code)) continue;
    const r = rateFor(settings, code, date);
    if (r.estimated) {
      estimated.push(code);
      continue;
    }
    const days = isValidISO(r.date) && isValidISO(date) ? Math.abs(diffDays(r.date, date)) : 0;
    if (days > FX_STALE_DAYS) stale.push({ code, date: r.date, days });
  }
  return { estimated, stale };
}

const currencyNames = (codes) => codes.map((code) => `ال${CURRENCIES[code]?.short || code}`).join(' و');

/** Arabic note for a zakat record valued with a placeholder or an old exchange rate ('' when every rate was fine). */
function fxNote(fx, date, digits) {
  const notes = [];
  if (fx.estimated.length) {
    notes.push(`لم يكن سعر صرف ${currencyNames(fx.estimated)} مُدخلًا يوم التقييم (${formatDate(date, { digits })})، فحُسبت قيمة الأموال بهذه العملة بسعر تقريبي.`);
  }
  for (const s of fx.stale) {
    notes.push(`سعر صرف ${currencyNames([s.code])} المستخدم محفوظ بتاريخ ${formatDate(s.date, { digits })}، بعيدًا عن يوم التقييم (${formatDate(date, { digits })}) بأكثر من ${FX_STALE_DAYS} يومًا.`);
  }
  return notes.join(' ');
}

/** The note for wealth read on `wealthDate` because nothing was recorded on or before `valuationDate` ('' else). */
function wealthDateNote(valuationDate, wealthDate, digits) {
  if (!wealthDate || wealthDate === valuationDate) return '';
  return `لم تكن هناك بيانات مسجّلة في يوم تمام الحول (${formatDate(valuationDate, { digits })}) أو قبله، فحُسبت الزكاة على الأرصدة كما سُجّلت أول مرة (${formatDate(wealthDate, { digits })}).`;
}

/**
 * fx: fxChecks of the valuation date `valuationDate` ({ estimated, stale }). `wealthDate`: the day the balances were
 * read on (wealthDateFor). The metal price is judged against the valuation date: zakat falling due on a past day
 * takes that day's price.
 */
function zakatWarnings(settings, nisab, hawl, aboveNisab, asOf, fx = { estimated: [], stale: [] }, valuationDate = asOf,
  wealthDate = valuationDate) {
  const warnings = [];
  const metal = metalName(nisab.basis);
  const digits = digitsOf(settings);
  if (wealthDate !== valuationDate) {
    warnings.push({
      code: 'no_data_before_valuation',
      message: `لا توجد بيانات مسجّلة في يوم تمام الحول (${formatDate(valuationDate, { digits })}) أو قبله، فحسبنا الزكاة على أرصدتك كما سجّلتها أول مرة (${formatDate(wealthDate, { digits })}). إن كانت أموالك يوم تمام الحول مختلفة فعدّل الأرصدة الافتتاحية وتواريخها قبل أن تقفل الحول.`,
    });
  }
  if (nisab.missingPrice) {
    // the price the nisab is valued from (nisabInfo): with karat 21 a 24K price also serves, the 21K one priced from it
    const or24 = nisab.karat === 21 ? ` (أو سعر عيار ${formatNumber(24, { digits })} ليُحسب منه)` : '';
    warnings.push({
      code: 'missing_price',
      message: `سعر ${metal} غير مُدخل: لا يمكن معرفة النصاب، وهو ${nisab.label}، ولا حساب الزكاة المستحقة. أدخل من الإعدادات ${nisab.priceName}${or24}.`,
    });
  } else {
    const updated = String(settings.metalPricesUpdatedAt || '').slice(0, 10);
    if (!isValidISO(updated)) {
      warnings.push({
        code: 'stale_price',
        message: `تاريخ آخر تحديث لسعر ${metal} غير معروف: راجع السعر وحدّثه ليكون حساب النصاب والزكاة دقيقًا.`,
      });
    } else if (Math.abs(diffDays(updated, valuationDate)) > STALE_PRICE_DAYS) {
      warnings.push({
        code: 'stale_price',
        ...(valuationDate < asOf ? { valuationDate } : {}),
        message: valuationDate < asOf
          // the hawl ended on a past day: the nisab and the gold are valued at that day's price
          ? `سعر ${metal} المستخدم في حساب الزكاة محفوظ بتاريخ ${formatDate(updated, { digits })}، والزكاة تُحسب بسعر يوم تمام الحول (${formatDate(valuationDate, { digits })}): بينهما أكثر من ${daysPhrase(STALE_PRICE_DAYS, digits)}. أدخل سعر الجرام في ذلك اليوم قبل أن تقفل الحول.`
          : `آخر تحديث لسعر ${metal} كان ${relativeDays(updated, asOf, { digits })}: حدّثه ليكون حساب النصاب والزكاة دقيقًا.`,
      });
    }
  }
  if (fx.estimated.length) {
    warnings.push({
      code: 'fx_estimated',
      message: `سعر صرف ${currencyNames(fx.estimated)} غير مُدخل: حسبنا قيمة أموالك بهذه العملة بسعر تقريبي. أدخل سعر الصرف من الإعدادات ليكون حساب النصاب والزكاة دقيقًا.`,
    });
  }
  for (const s of fx.stale) {
    // Zakat is valued at the rate of the day it falls due: a rate saved far from that day misstates the wealth.
    warnings.push({
      code: 'fx_stale',
      currency: s.code,
      message: `سعر صرف ${currencyNames([s.code])} المستخدم في حساب الزكاة محفوظ بتاريخ ${formatDate(s.date, { digits })}، وتاريخ التقييم ${formatDate(valuationDate, { digits })}: بينهما أكثر من ${FX_STALE_DAYS} يومًا. أضف سعر صرف ${currencyNames([s.code])} في تاريخ التقييم من الإعدادات ليكون حساب النصاب والزكاة دقيقًا.`,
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
      // The continuity of the hawl is disputed and no verified page names who holds which view (src/core/sources.js):
      // give both views without their holders, and say which one Mizan applies (SPEC §6.2, §15.0).
      message = 'صافي أموالك الزكوية أقل من النصاب حاليًا. وفي نقص المال عن النصاب أثناء الحول رأيان معروفان عند العلماء: الأول أن العبرة ببلوغ النصاب في أول الحول وآخره، فلا ينقطع الحول بنقص المال في أثنائه. والثاني أن الحول ينقطع متى نقص المال عن النصاب، ويبدأ حول جديد من يوم بلوغه النصاب مرة أخرى. وميزان يأخذ بالرأي الأول، فلا زكاة عليك إن بقيت أموالك أقل من النصاب في موعد الحول؛ فإن أخذت بالرأي الثاني فعدّل تاريخ بداية الحول.';
    }
    warnings.push({ code: 'below_nisab', message });
  }
  return warnings;
}

/**
 * Zakat estimate as of a date. Balances are valued at min(asOf, hawl due date) (`valuationDate`), the same snapshot
 * buildZakatRecord uses, so payments made after the due date do not change the amount due. When nothing is
 * recorded on or before that day, the balances as first recorded stand for it (`wealthDate`, see wealthDateFor;
 * else wealthDate = valuationDate) and a 'no_data_before_valuation' warning says so.
 * Amounts are in the base currency (`currency`), every item converted at the rate of the valuation date;
 * dueByCurrency splits `due` by the currency it is owed in (see splitDue). The current hawl's payments settle
 * those dues (see allocateZakatPayments): currentByCurrency { [code]: { due, paid, remaining, remainingBase } }
 * (native), paidCurrent in the base currency (settled zakat at the valuation date's rate, an overpayment at the
 * rate it was credited at), remainingCurrent what is still owed in the base currency at the rate of asOf.
 * records[] keep their own currency (see recordsWithPayments); unpaidRecordsTotal is the sum of their
 * remainingBase (one hawl counted once).
 */
export function computeZakat(state, asOf) {
  // one result per (state, asOf) within a derive pass (memo.js): read it, never change it
  return memoized(state, `computeZakat|${asOf}`, () => zakatAt(state, asOf));
}

function zakatAt(state, asOf) {
  const settings = state?.settings || {};
  const base = baseCurrency(settings);
  const hawl = hawlInfo(state, asOf);
  const currentHawlKey = hawl.dueDate || null;
  const valuationDate = currentHawlKey ? minISO(asOf, currentHawlKey) : asOf;
  const wealthDate = wealthDateFor(state, valuationDate, asOf);
  const a = assess(state, valuationDate, currentHawlKey, wealthDate);
  const allocation = allocateZakatPayments(state, asOf);
  const records = recordsWithPayments(state, asOf, allocation);
  // A saved record for the current hawl already tracks what is owed: never count it twice.
  const currentRecord = currentHawlKey ? records.find((r) => r.record.hawlEnd === currentHawlKey) : null;
  let paidCurrent = 0;
  let remainingCurrent = 0;
  let currentByCurrency = {};
  if (currentRecord) {
    paidCurrent = hawlFigures(allocation.get(currentHawlKey), base, settings, asOf).paid;
  } else {
    const open = currentHawlKey ? allocation.get(currentHawlKey) : null;
    const current = hawlFigures(
      settleCollected(open, currentHawlKey, a.dueByCurrency, valuationDate, settings), base, settings, asOf,
    );
    paidCurrent = current.paid;
    remainingCurrent = current.remainingBase;
    currentByCurrency = current.byCurrency;
  }
  const counted = new Set();
  let unpaidRecordsTotal = 0;
  for (const r of records) {
    const key = isValidISO(r.record.hawlEnd) ? r.record.hawlEnd : null;
    if (key && counted.has(key)) continue; // two records of one hawl share its payments: counted once
    if (key) counted.add(key);
    unpaidRecordsTotal += r.remainingBase;
  }
  return {
    asOf,
    valuationDate,
    wealthDate,
    currency: base,
    nisab: a.nisab,
    rate: a.rate,
    items: a.items,
    totals: a.totals,
    aboveNisab: a.aboveNisab,
    due: a.due,
    dueByCurrency: a.dueByCurrency,
    hawl,
    currentHawlKey,
    paidCurrent,
    remainingCurrent,
    currentByCurrency,
    records,
    unpaidRecordsTotal,
    warnings: zakatWarnings(settings, a.nisab, hawl, a.aboveNisab, asOf,
      fxChecks(settings, a.items, a.nisab, valuationDate), valuationDate, wealthDate),
  };
}

/**
 * Snapshot that closes the current hawl: hawlEnd = the hawl due date (asOf when no hawl is set),
 * balances valued at valuationDate = min(asOf, hawlEnd). The reducer stores it. When the zakatable net was at or
 * above the nisab the next hawl starts at hawlEnd; when it was below, the hawl lapses and a new one starts
 * only on the day the wealth reaches the nisab again; without a metal price (record.nisab 0) the nisab
 * cannot be judged and the hawl must not be closed.
 * The record is in the base currency (record.currency); dueByCurrency keeps what is owed per currency (see
 * splitDue) and its breakdown items keep their native value and currency. A placeholder or old exchange rate is
 * named in the note, and so is wealth read on the first recorded date (see wealthDateFor).
 */
export function buildZakatRecord(state, asOf, env) {
  const settings = state?.settings || {};
  const hawl = hawlInfo(state, asOf);
  const hawlEnd = hawl.dueDate || asOf;
  const valuationDate = minISO(asOf, hawlEnd);
  const wealthDate = wealthDateFor(state, valuationDate, asOf);
  const a = assess(state, valuationDate, hawlEnd, wealthDate);
  let note = '';
  if (a.nisab.missingPrice) note = `لم يكن سعر ${metalName(a.nisab.basis)} مُدخلًا وقت الحساب، فلم يُحكم ببلوغ النصاب.`;
  else if (!a.aboveNisab) note = 'صافي الأموال الزكوية كان أقل من النصاب في نهاية الحول، فلا زكاة عن هذا الحول وينتهي الحول. يبدأ حول جديد من اليوم الذي تبلغ فيه أموالك النصاب مرة أخرى.';
  if (!hawl.startDate) note = joinNotes(note, 'لم تكن بداية الحول محددة، فاعتُبر تاريخ الحساب نهاية الحول.');
  note = joinNotes(note, wealthDateNote(valuationDate, wealthDate, digitsOf(settings)));
  note = joinNotes(note, fxNote(fxChecks(settings, a.items, a.nisab, valuationDate), valuationDate, digitsOf(settings)));
  return makeZakatRecord({
    hawlStart: hawl.startDate,
    hawlEnd,
    currency: baseCurrency(settings),
    nisab: a.nisab.value,
    rate: a.rate,
    zakatable: a.totals.gross,
    deductions: a.totals.deductions,
    net: a.totals.net,
    due: a.due,
    dueByCurrency: a.dueByCurrency,
    valuationDate,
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
