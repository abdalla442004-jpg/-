// Static domain data: labels, catalogs, defaults. Arabic UI text lives here so
// every module uses the same wording. Keys are stable identifiers: never rename.
// The currency catalog lives in ./currencies.js (SPEC §13.1); it is imported here, never repeated.
// A Sharia field that names a standard, resolution or fatwa may carry the verified claims behind it (claim ids from
// ./sources.js, with the source ids they point to) so the UI can link them; see ASSET_CLASSES and PROHIBITED_INSTRUMENTS.

import { CURRENCIES, FX_PIVOT } from './currencies.js';
import { sourceIdsForClaims } from './sources.js';

export const APP_NAME = 'ميزان';
export const APP_TAGLINE = 'كل جنيه له مكان: سيولة تكفيك، والباقي يشتغل لك بالحلال';
export const APP_VERSION = '1.0.0';
/** 2: currencies (SPEC §13): currency on entities, settings.fxRates / metalPricesCurrency, holding unit 'money'. */
export const SCHEMA_VERSION = 2;

/** The Egyptian pound, kept for code written before SAR existed; use CURRENCIES from ./currencies.js instead. */
export const CURRENCY = { code: CURRENCIES.EGP.code, symbol: CURRENCIES.EGP.symbol, name: CURRENCIES.EGP.name };

// ---------------------------------------------------------------------------
// Zakat
// ---------------------------------------------------------------------------
export const NISAB_GOLD_GRAMS = 85; // grams of gold of the karat in settings.nisabGoldKarat (NISAB_GOLD_KARAT_OPTIONS)
export const NISAB_SILVER_GRAMS = 595; // grams of pure silver
export const ZAKAT_RATE_HIJRI = 2.5; // % per Hijri (lunar) year
export const ZAKAT_RATE_GREGORIAN = 2.577; // % per Gregorian year (2.5 x 365.25 / 354.37)

/**
 * The karat of the 85 g gold nisab (settings.nisabGoldKarat; SPEC §11). 21, Mizan's default, is Dar al-Ifta's figure:
 * fatwa 8087 says the nisab in practice is what equals 85 g of unworked 21K gold (Mizan reads "unworked" as the gram
 * price without workmanship), and fatwa 8848 says 85 g of 21K "or what equals it in the other karats", so with only
 * the 24K price saved the 21K gram is priced from it (x 21/24, see nisabInfo). The 21 option cites both claims
 * (ZAKAT_NISAB_CLAIMS). 24 is 85 g of pure gold, offered as an option: no verified page in the registry states it, so
 * its note says only that scholars differ on the karat, names no one and cites nothing (SPEC §15.0). `metal`: the
 * settings.metalPrices key the nisab is valued from.
 */
export const ZAKAT_NISAB_CLAIMS = Object.freeze(['sharia:ifta-8087-gold-nisab-21', 'sharia:ifta-8848-gold-nisab-21-or-equivalent']);
export const NISAB_GOLD_KARATS = Object.freeze([21, 24]);
export const NISAB_GOLD_KARAT_OPTIONS = Object.freeze({
  21: Object.freeze({
    karat: 21,
    metal: 'gold21',
    label: 'عيار 21',
    note: 'رقم دار الإفتاء المصرية: النصاب قيمة 85 جرام ذهب عيار 21 غير مشغول، وميزان بيحسبه بسعر الجرام من غير مصنعية.',
    claimIds: ZAKAT_NISAB_CLAIMS,
    sourceIds: Object.freeze(sourceIdsForClaims(ZAKAT_NISAB_CLAIMS)),
  }),
  24: Object.freeze({
    karat: 24,
    metal: 'gold24',
    label: 'عيار 24 (ذهب خالص)',
    note: 'قيمة 85 جرام ذهب خالص. والعلماء مختلفين في العيار اللي يتحسب بيه النصاب.',
    claimIds: Object.freeze([]),
    sourceIds: Object.freeze([]),
  }),
});

/**
 * Personal jewelry: the user picks a view (SPEC §11); Mizan's default is exempt (settings.zakatJewelry). Dar al-Ifta
 * fatwa 8848 names who holds each view (claim sharia:ifta-8848-jewelry-zakat), so each note gives the holders and the
 * view as the fatwa states them, and nothing more, and cites it (claimIds, sourceIds). The fatwa's own choice is
 * stated on the learn screen; the notes call neither view the cautious or the stronger one.
 */
export const ZAKAT_JEWELRY_CLAIMS = Object.freeze(['sharia:ifta-8848-jewelry-zakat']);
const ZAKAT_JEWELRY_SOURCES = Object.freeze(sourceIdsForClaims(ZAKAT_JEWELRY_CLAIMS));
export const ZAKAT_JEWELRY_OPTIONS = {
  exempt: {
    label: 'لا زكاة في الحُلي المستعمل',
    note: 'رأي جمهور الفقهاء (المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب): لا زكاة في حُلي المرأة من الذهب والفضة الذي تتخذه للزينة.',
    claimIds: ZAKAT_JEWELRY_CLAIMS,
    sourceIds: ZAKAT_JEWELRY_SOURCES,
  },
  zakatable: {
    label: 'الحُلي فيه زكاة',
    note: 'رأي الحنفية، وقول للإمام الشافعي ورواية عن الإمام أحمد: تجب الزكاة في حُلي المرأة من الذهب والفضة إذا بلغ النصاب.',
    claimIds: ZAKAT_JEWELRY_CLAIMS,
    sourceIds: ZAKAT_JEWELRY_SOURCES,
  },
};

// ---------------------------------------------------------------------------
// Accounts and transactions
// ---------------------------------------------------------------------------
export const ACCOUNT_TYPES = {
  cash: { label: 'كاش', icon: '💵', earns: false, desc: 'فلوس في إيدك أو في البيت' },
  bank: { label: 'حساب جاري', icon: '🏦', earns: false, desc: 'حساب جاري في بنك (بدون عائد)' },
  wallet: { label: 'محفظة إلكترونية', icon: '📱', earns: false, desc: 'فودافون كاش، إنستاباي، وغيرها' },
  savings: {
    label: 'حساب توفير إسلامي', icon: '🌱', earns: true,
    desc: 'حساب توفير بنظام المضاربة في بنك إسلامي: تسحب في أي وقت والعائد نسبة من الربح الفعلي',
  },
  other: { label: 'أخرى', icon: '👛', earns: false, desc: '' },
};

/**
 * flow: 'in' adds to accountId, 'out' subtracts from accountId,
 * 'move' subtracts from accountId and adds to toAccountId,
 * 'signed' uses tx.direction ('in' | 'out').
 * group: how reports classify the transaction.
 */
export const TX_TYPES = {
  income: { label: 'دخل', flow: 'in', group: 'income', icon: '⬇️', needsCategory: true },
  expense: { label: 'مصروف', flow: 'out', group: 'expense', icon: '⬆️', needsCategory: true },
  transfer: { label: 'تحويل بين حساباتي', flow: 'move', group: 'transfer', icon: '🔁' },
  buy: { label: 'شراء استثمار', flow: 'out', group: 'invest', icon: '🛒', needsHolding: true },
  sell: { label: 'بيع / استرداد استثمار', flow: 'in', group: 'invest', icon: '💰', needsHolding: true },
  profit: { label: 'عائد استثمار', flow: 'in', group: 'invest_income', icon: '🌾', needsHolding: true },
  zakat: { label: 'زكاة', flow: 'out', group: 'giving', icon: '🤲' },
  charity: { label: 'صدقة', flow: 'out', group: 'giving', icon: '💚' },
  lend: { label: 'سلفة لشخص (قرض حسن)', flow: 'out', group: 'debt', icon: '🤝', needsDebt: true },
  borrow: { label: 'استلاف من شخص', flow: 'in', group: 'debt', icon: '📥', needsDebt: true },
  repay_in: { label: 'استرداد سلفة', flow: 'in', group: 'debt', icon: '↩️', needsDebt: true },
  repay_out: { label: 'سداد دين / قسط', flow: 'out', group: 'debt', icon: '📤', needsDebt: true },
  adjust: { label: 'تسوية رصيد', flow: 'signed', group: 'adjust', icon: '⚖️' },
};

export const DEBT_DIRECTIONS = {
  owed_to_me: { label: 'ليا عند الناس', short: 'مستحق لي' },
  i_owe: { label: 'عليّ للناس', short: 'دين عليّ' },
};

export const DEBT_KINDS = {
  qard: { label: 'قرض حسن (سلفة بدون زيادة)' },
  murabaha: { label: 'مرابحة / شراء بالتقسيط' },
  other: { label: 'أخرى' },
};

export const RECURRING_FREQUENCIES = {
  weekly: { label: 'أسبوعي' },
  monthly: { label: 'شهري' },
  yearly: { label: 'سنوي' },
};

// ---------------------------------------------------------------------------
// Categories (ids are stable; demo data and tests refer to them)
// ---------------------------------------------------------------------------
export const DEFAULT_CATEGORIES = [
  { id: 'inc_salary', name: 'راتب', kind: 'income', icon: '💼', color: '#0f766e' },
  { id: 'inc_freelance', name: 'عمل حر', kind: 'income', icon: '💻', color: '#0e7490' },
  { id: 'inc_business', name: 'أرباح تجارة / مشروع', kind: 'income', icon: '🏪', color: '#15803d' },
  { id: 'inc_rent', name: 'إيجار محصَّل', kind: 'income', icon: '🏠', color: '#a16207' },
  { id: 'inc_gift', name: 'هدايا وعيديات', kind: 'income', icon: '🎁', color: '#be185d' },
  { id: 'inc_other', name: 'دخل آخر', kind: 'income', icon: '➕', color: '#475569' },
  {
    id: 'inc_interest', name: 'فوائد ربوية (للتخلص منها)', kind: 'income', icon: '⚠️', color: '#b91c1c',
    dispose: true,
  },
  { id: 'exp_food', name: 'أكل وبقالة', kind: 'expense', icon: '🛒', color: '#16a34a', essential: true },
  { id: 'exp_housing', name: 'سكن وإيجار', kind: 'expense', icon: '🏠', color: '#ea580c', essential: true },
  { id: 'exp_utilities', name: 'فواتير (كهرباء، مياه، غاز، إنترنت)', kind: 'expense', icon: '💡', color: '#ca8a04', essential: true },
  { id: 'exp_transport', name: 'مواصلات وبنزين', kind: 'expense', icon: '🚗', color: '#2563eb', essential: true },
  { id: 'exp_health', name: 'صحة وعلاج', kind: 'expense', icon: '💊', color: '#dc2626', essential: true },
  { id: 'exp_education', name: 'تعليم', kind: 'expense', icon: '📚', color: '#7c3aed', essential: true },
  { id: 'exp_phone', name: 'موبايل واتصالات', kind: 'expense', icon: '📞', color: '#0891b2', essential: true },
  { id: 'exp_family', name: 'بيت وأولاد', kind: 'expense', icon: '👨‍👩‍👧', color: '#db2777', essential: true },
  { id: 'exp_clothes', name: 'ملابس', kind: 'expense', icon: '👕', color: '#9333ea' },
  { id: 'exp_dining', name: 'مطاعم وكافيهات', kind: 'expense', icon: '🍔', color: '#f97316' },
  { id: 'exp_entertainment', name: 'ترفيه وخروجات', kind: 'expense', icon: '🎉', color: '#e11d48' },
  { id: 'exp_shopping', name: 'مشتريات', kind: 'expense', icon: '🛍️', color: '#c026d3' },
  { id: 'exp_gifts', name: 'هدايا ومناسبات', kind: 'expense', icon: '🎀', color: '#f43f5e' },
  { id: 'exp_maintenance', name: 'صيانة', kind: 'expense', icon: '🔧', color: '#64748b' },
  { id: 'exp_subscriptions', name: 'اشتراكات', kind: 'expense', icon: '📺', color: '#4f46e5' },
  { id: 'exp_travel', name: 'سفر', kind: 'expense', icon: '🧳', color: '#0284c7' },
  { id: 'exp_personal', name: 'عناية شخصية', kind: 'expense', icon: '💈', color: '#a855f7' },
  { id: 'exp_fees', name: 'رسوم ومصاريف بنكية', kind: 'expense', icon: '🧾', color: '#78716c' },
  { id: 'exp_other', name: 'مصروفات أخرى', kind: 'expense', icon: '📦', color: '#6b7280' },
];

export const FALLBACK_CATEGORY = { income: 'inc_other', expense: 'exp_other' };

// ---------------------------------------------------------------------------
// Investments (Sharia-compliant asset classes)
// ---------------------------------------------------------------------------
/**
 * Holding units. 'money' = units of the holding's own currency (quantity = pounds or riyals, price 100 minor
 * units per unit by default); its short display name comes from the holding currency (CURRENCIES[code].short).
 * 'egp' is the old name of 'money' from before currencies existed: kept so old data stays valid until migrate()
 * renames it; never offer it for new holdings (legacy: true).
 */
export const UNITS = {
  money: { label: 'مبلغ نقدي', short: '', ofCurrency: true },
  egp: { label: 'جنيه', short: 'ج.م', ofCurrency: true, legacy: true },
  unit: { label: 'وثيقة / وحدة', short: 'وحدة' },
  gram: { label: 'جرام', short: 'جم' },
  share: { label: 'سهم / حصة', short: 'سهم' },
  usd: { label: 'دولار أمريكي', short: '$' },
  eur: { label: 'يورو', short: '€' },
  sar: { label: 'ريال سعودي', short: 'ر.س' },
  property: { label: 'عقار', short: 'عقار' },
};

export const PRICE_SOURCES = {
  manual: { label: 'أُحدّثه يدويًا' },
  gold24: { label: 'سعر الذهب عيار 24 من الإعدادات', metal: 'gold24' },
  gold21: { label: 'سعر الذهب عيار 21 من الإعدادات', metal: 'gold21' },
  gold18: { label: 'سعر الذهب عيار 18 من الإعدادات', metal: 'gold18' },
  silver: { label: 'سعر الفضة من الإعدادات', metal: 'silver' },
};

export const LIQUIDITY_LEVELS = {
  instant: { label: 'فوري', desc: 'تسحب في أي وقت' },
  short: { label: 'خلال أيام', desc: 'بيع أو استرداد خلال أيام قليلة' },
  locked: { label: 'مربوط لمدة', desc: 'مربوط حتى تاريخ استحقاق أو صعب التسييل' },
};

export const SHARIA_STATUS = {
  compliant: { label: 'متوافق مع الشريعة', tone: 'success' },
  review: { label: 'يحتاج مراجعة شرعية', tone: 'warning' },
  noncompliant: { label: 'غير متوافق', tone: 'danger' },
};

export const BUCKETS = {
  operating: { label: 'سيولة التشغيل', desc: 'مصروف الشهر في إيدك وفي حساباتك الجارية' },
  emergency: { label: 'صندوق الطوارئ', desc: 'مصاريف عدة شهور في وعاء سائل بعائد حلال' },
  goal: { label: 'أهداف', desc: 'فلوس متخصصة لهدف (حج، جواز، عربية...)' },
  long: { label: 'استثمار طويل الأجل', desc: 'ثروتك اللي بتكبر على المدى البعيد' },
};

/**
 * expectedReturn: default annual % (editable in settings). Indicative for Egypt, Dec 2026:
 * CBE deposit rate 20%, urban inflation ~12.7%, Islamic money-market funds ~17%,
 * Islamic certificates ~13.5-18.5%. Profit-sharing returns are expected, never guaranteed.
 * foreign_currency is 0: it earns nothing of its own (its desc says so); a move in the exchange rate is not a return.
 * fixedReturn: the class has no return of its own, so its expectedReturn is not a setting: expectedReturnFor ignores a
 *   value saved in settings.expectedReturns (copies before 0 saved the old default, 6) and settings shows no input.
 * zakatablePct: default share of the value subject to zakat.
 * conditionClaimIds / conditionSourceIds: aligned with `conditions`, the verified claims behind each condition and
 * the sources they point to ([] for a condition that names no outside body); filled in for every class below.
 */
export const ASSET_CLASSES = {
  islamic_savings: {
    label: 'ادخار إسلامي (حساب توفير)', short: 'ادخار إسلامي', icon: '🌱', color: '#10b981',
    risk: 1, liquidity: 'instant', unit: 'money', asAccount: true, expectedReturn: 12, zakatablePct: 100,
    contract: 'مضاربة', status: 'compliant',
    desc: 'حساب توفير في بنك إسلامي أو فرع معاملات إسلامية: تسحب في أي وقت، والعائد نسبة من أرباح البنك الفعلية.',
    conditions: [
      'العائد نسبة متغيرة من الربح الفعلي، وليس فائدة ثابتة مضمونة.',
      'أن يكون للبنك أو الفرع هيئة رقابة شرعية.',
    ],
    examples: [
      'حسابات التوفير الإسلامية في البنوك الإسلامية وفروع المعاملات الإسلامية التي لها هيئة رقابة شرعية',
    ],
  },
  money_market: {
    label: 'صندوق نقدي إسلامي', short: 'صندوق نقدي', icon: '💧', color: '#0ea5e9',
    risk: 1, liquidity: 'short', unit: 'unit', expectedReturn: 17, zakatablePct: 100,
    contract: 'وكالة بالاستثمار / مضاربة', status: 'compliant',
    desc: 'صندوق يستثمر في أدوات قصيرة الأجل متوافقة مع الشريعة (ودائع إسلامية وصكوك قصيرة). سيولة عالية وعائد يومي متغير.',
    conditions: [
      'أن يكون للصندوق هيئة رقابة شرعية معتمدة.',
      'ألا يستثمر في أذون الخزانة أو الودائع بفائدة.',
    ],
    examples: [
      'صناديق السيولة الإسلامية لدى البنوك الإسلامية',
      'الصناديق النقدية المتوافقة مع الشريعة لدى جهات مرخّصة، بعد التأكد من الترخيص عند الجهة الرقابية في بلدك',
    ],
  },
  islamic_deposit: {
    label: 'وديعة / شهادة إسلامية', short: 'شهادة إسلامية', icon: '📜', color: '#14b8a6',
    risk: 1, liquidity: 'locked', unit: 'money', expectedReturn: 16, zakatablePct: 100,
    contract: 'مضاربة / وكالة بالاستثمار', status: 'compliant',
    desc: 'ربط مبلغ لمدة محددة (سنة إلى 3 سنوات أو أكثر) مقابل نسبة متوقعة من الأرباح تُصرف شهريًا أو كل 3 شهور.',
    conditions: [
      'العائد المعلن "متوقع" ويتغير حسب الأرباح الفعلية.',
      'المضارب (البنك) لا يضمن رأس المال إلا عند التعدي أو التقصير.',
      'تجنّب الكسر المبكر لأنه غالبًا يقلل الأرباح.',
    ],
    examples: ['شهادات الادخار الإسلامية في البنوك الإسلامية وفروع المعاملات الإسلامية'],
  },
  sukuk: {
    label: 'صكوك', short: 'صكوك', icon: '🧾', color: '#6366f1',
    risk: 2, liquidity: 'short', unit: 'unit', expectedReturn: 17, zakatablePct: 100,
    contract: 'إجارة / مشاركة / مضاربة / وكالة', status: 'compliant',
    desc: 'شهادات متساوية القيمة تمثل حصة شائعة في ملكية أصول أو منافع أو مشروعات حقيقية، وليست دينًا على المُصدِر كالسند، ويشارك حاملها في العائد ويتحمل الخسارة بقدر حصته. وصكوك الاستثمار هي البديل الشرعي للسندات ولو كانت حكومية، بشرط مراجعة هيكل كل إصدار.',
    conditions: [
      'أن تكون الصكوك مجازة من هيئة شرعية.',
      'أن يمثل الصك ملكية حقيقية لأصل وليس دينًا بفائدة.',
      'صكوك السلم لا تُتداول، ولا صكوك المرابحة بعد تسليم السلعة للمشتري (وتُتداول بعد شراء السلعة وقبل بيعها). وصكوك الاستصناع تُتداول إذا تحولت أموالها في مدة الاستصناع إلى أصول مملوكة لحملة الصكوك، وتخضع لأحكام التصرف في الديون إذا دُفعت أموالها فورًا ثمنًا في استصناع موازٍ أو سُلّم المصنوع للمشتري النهائي. أما صكوك المضاربة والمشاركة والوكالة بالاستثمار فتُتداول بعد قفل الاكتتاب وتخصيص الصكوك وبدء النشاط (المعيار الشرعي لأيوفي رقم 17)، ويجب مراجعة هيكل كل إصدار.',
    ],
    // The verified claims (src/core/sources.js) behind each condition, by index; see the loop after ASSET_CLASSES.
    conditionClaimIds: [[], [], ['sharia:aaoifi-ss17-sukuk-vs-bonds']], // SS 17 5/2/13 to 5/2/16
    examples: ['صناديق الصكوك المتوافقة مع الشريعة'],
  },
  gold: {
    label: 'ذهب', short: 'ذهب', icon: '🪙', color: '#d4a017',
    risk: 3, liquidity: 'short', unit: 'gram', expectedReturn: 12, zakatablePct: 100,
    contract: 'بيع وشراء (صرف)', status: 'compliant',
    desc: 'يلجأ إليه كثيرون للتحوط من التضخم وانخفاض قيمة العملة على المدى الطويل، لكن سعره يتقلب وقد ينخفض. والسبائك والجنيهات الذهب أنسب للاستثمار من المشغولات لأن المصنعية أقل.',
    conditions: [
      'التقابض الفوري (يدًا بيد): ميزان لا يقترح شراء الذهب بالتقسيط ولا بتأجيل الاستلام، ويأخذ باشتراط التقابض في المجلس في كل الذهب. ودار الإفتاء المصرية تجيز بيع المشغولات (الذهب المصوغ) بالتقسيط وشراءها أونلاين، وفتاواها هذه عن المشغولات فقط، فاسأل عالمًا تثق فيه.',
      'احتفظ بالفاتورة وتأكد من العيار والدمغة.',
      'صناديق الذهب وشهادات الذهب تحتاج مراجعة شرعية لكل منتج، لأن مجمع الفقه الإسلامي الدولي أرجأ الحكم في تملك الذهب بشهادات (قرار 84)؛ فاسأل عن هيئته الشرعية وطريقة حيازة الذهب.',
    ],
    conditionClaimIds: [
      // IIFA 84: hand to hand in the session; Dar al-Ifta 820, 4001 and 5018 (wrought gold) differ
      ['sharia:iifa-84-gold-possession', 'local:dar-alifta-gold-fatwa-820', 'sharia:ifta-4001-gold-installments',
        'sharia:ifta-5018-gold-online'],
      [],
      ['sharia:iifa-84-gold-possession'], // IIFA 84 postponed gold certificates
    ],
    examples: ['سبائك وجنيهات ذهب عيار 21 و24 من تجار موثوقين'],
  },
  silver: {
    label: 'فضة', short: 'فضة', icon: '🥈', color: '#94a3b8',
    risk: 3, liquidity: 'short', unit: 'gram', expectedReturn: 10, zakatablePct: 100,
    contract: 'بيع وشراء (صرف)', status: 'compliant',
    desc: 'معدن ثمين أرخص من الذهب وأكثر تذبذبًا.',
    conditions: ['التقابض الفوري يدًا بيد.'],
    examples: ['سبائك الفضة من تجار موثوقين'],
  },
  equity_fund: {
    label: 'صندوق أسهم متوافق مع الشريعة', short: 'صندوق أسهم', icon: '📈', color: '#8b5cf6',
    risk: 4, liquidity: 'short', unit: 'unit', expectedReturn: 18, zakatablePct: 100,
    contract: 'مشاركة (ملكية حصص في شركات)', status: 'compliant',
    desc: 'صندوق يستثمر في أسهم شركات مفحوصة شرعيًا. عائده المتوقع أعلى على المدى الطويل، لكن سعره يتذبذب وقد يخسر.',
    conditions: [
      'أن يكون للصندوق هيئة رقابة شرعية.',
      'أن يطهّر الصندوق الأرباح من الإيرادات غير المشروعة أو يعلن نسبة التطهير.',
      'مناسب للمال الذي لن تحتاجه قبل سنوات طويلة (الأفق الطويل في ميزان)، لأن سعره يتقلب.',
    ],
    examples: ['صناديق الأسهم المتوافقة مع الشريعة لدى شركات إدارة أصول مرخّصة'],
  },
  stock: {
    label: 'أسهم (مفحوصة شرعيًا)', short: 'أسهم', icon: '🏢', color: '#a855f7',
    risk: 5, liquidity: 'short', unit: 'share', expectedReturn: 18, zakatablePct: 100,
    contract: 'مشاركة (ملكية جزء من الشركة)', status: 'compliant',
    desc: 'شراء أسهم شركات بعينها. يتطلب فحصًا شرعيًا ومتابعة مستمرة.',
    conditions: [
      'نشاط الشركة الأساسي مباح.',
      'القروض بفائدة لا تزيد عن 30% من القيمة السوقية للشركة.',
      'الودائع بفائدة لا تزيد عن 30% من القيمة السوقية للشركة.',
      'الدخل المحرم لا يزيد عن 5% من إجمالي دخل الشركة، ويجب التخلص من نصيب سهمك منه (التطهير).',
      'هذه النسب استثناء في المعيار الشرعي لأيوفي رقم 21، وتُحسب من آخر ميزانية معتمدة، ويجب أن تظل متحققة طوال مدة الاستثمار وإلا وجب الخروج من السهم. وقرار مجمع الفقه الإسلامي الدولي 63 يبدأ من أصل التحريم ولا يذكر في نصه نسبًا مسموحة (الرأي الأشد، وحاشيته تحيل إلى القرارين 77 و87 اللذين لم يراجعهما ميزان)، وفتوى دار الإفتاء المصرية 3397 لا تحدد نسبًا.',
      'ميزان لا يقترح الشراء بالهامش (المارجن) ولا البيع على المكشوف، وهما ممنوعان في المعيار الشرعي لأيوفي رقم 21 وقرار مجمع الفقه الإسلامي الدولي 63. ودار الإفتاء المصرية أجازت عقد تمويل شراء بالهامش بالصورة الواردة في السؤال (فتوى 5075)، فاسأل عالمًا تثق فيه.',
    ],
    conditionClaimIds: [
      [], [], [], [],
      // SS 21 3/4/2 to 3/4/8 give the ratios; IIFA 63 and fatwa 3397 are context and set no ratios
      ['sharia:aaoifi-ss21-screening-thresholds', 'sharia:iifa-63-default-prohibition-and-trading-bans',
        'sharia:ifta-3397-bourse-shares'],
      ['sharia:aaoifi-ss21-margin-short-sale-derivatives', 'sharia:iifa-63-default-prohibition-and-trading-bans',
        'sharia:ifta-5075-margin'],
    ],
    examples: [],
  },
  real_estate: {
    label: 'عقار', short: 'عقار', icon: '🏠', color: '#f97316',
    risk: 3, liquidity: 'locked', unit: 'property', expectedReturn: 13, zakatablePct: 0,
    contract: 'تملك / إجارة', status: 'compliant',
    desc: 'شقة أو أرض أو محل للتأجير أو لإعادة البيع. سيولة منخفضة ويحتاج مبلغًا كبيرًا.',
    conditions: [
      'الشراء بالتقسيط من المالك أو بالمرابحة جائز؛ التمويل العقاري بفائدة غير جائز.',
      // zakat every hawl on real estate bought for trade is Mizan's rule and a disputed one (fatwa 6851, cited by the
      // zakat note): labelled as Mizan's, saying only that scholars differ and naming no one (SPEC §11, §15.0)
      'قاعدة ميزان أن العقار المشترى بنية التجارة (لإعادة بيعه والربح منه) يُزكّى بقيمته السوقية كل حول، وفي ذلك خلاف بين العلماء، فاجعل نسبة الزكاة 100% ولو لم تعرضه للبيع بعد. أما عقار السكن أو المؤجَّر فلا زكاة في قيمته وزكاته في الإيجار المدخر، وعرض بيتك للبيع عند الحاجة لا يجعله عروض تجارة.',
    ],
    examples: [],
  },
  business: {
    label: 'مشاركة / مضاربة في مشروع', short: 'مشروع', icon: '🤝', color: '#ef4444',
    risk: 4, liquidity: 'locked', unit: 'share', expectedReturn: 20, zakatablePct: 100,
    contract: 'مشاركة / مضاربة', status: 'compliant',
    desc: 'الدخول شريكًا في نشاط حقيقي (محل، ورشة، تجارة) بنسبة من الأرباح.',
    conditions: [
      'الربح نسبة شائعة من الربح الفعلي (مثلًا 30%)، ولا يجوز اشتراط مبلغ ثابت شهري مضمون.',
      'الخسارة على قدر رأس المال، والشريك العامل لا يضمن إلا عند التعدي أو التقصير.',
      'اكتب عقدًا واضحًا وأشهِد عليه.',
    ],
    examples: [],
  },
  foreign_currency: {
    label: 'عملة أجنبية', short: 'عملة أجنبية', icon: '💱', color: '#22c55e',
    risk: 3, liquidity: 'instant', unit: 'usd', expectedReturn: 0, fixedReturn: true, zakatablePct: 100,
    contract: 'صرف', status: 'compliant',
    desc: 'الاحتفاظ بالدولار أو غيره للتحوط من انخفاض الجنيه. لا عائد ذاتي لها.',
    conditions: [
      'الصرف يدًا بيد بسعر يومه، وعبر القنوات الرسمية.',
      'لا تودعها في حساب أو شهادة بفائدة.',
    ],
    examples: [],
  },
  other: {
    label: 'استثمار آخر', short: 'أخرى', icon: '📦', color: '#64748b',
    risk: 3, liquidity: 'short', unit: 'unit', expectedReturn: 10, zakatablePct: 100,
    contract: '', status: 'review',
    desc: 'أي استثمار آخر — راجع حكمه الشرعي قبل الدخول فيه.',
    conditions: ['تأكد من خلوه من الربا والغرر والميسر ومن أن نشاطه مباح.'],
    examples: [],
  },
};

for (const cls of Object.values(ASSET_CLASSES)) {
  const claimIds = cls.conditions.map((_, i) => Object.freeze([...(cls.conditionClaimIds?.[i] || [])]));
  cls.conditionClaimIds = Object.freeze(claimIds);
  cls.conditionSourceIds = Object.freeze(claimIds.map((ids) => Object.freeze(sourceIdsForClaims(ids))));
}

export const DEFAULT_EXPECTED_RETURNS = Object.fromEntries(
  Object.entries(ASSET_CLASSES).map(([k, v]) => [k, v.expectedReturn]),
);

/** Where emergency money should sit (split %). Liquid, low risk. */
export const EMERGENCY_ALLOCATION = { islamic_savings: 50, money_market: 50 };

/** Goal money by horizon. 'long' uses the risk-profile allocation. */
export const HORIZONS = {
  short: { label: 'قصير (سنة أو أقل)', maxMonths: 12, allocation: { money_market: 60, islamic_savings: 40 } },
  medium: { label: 'متوسط (1 إلى 3 سنوات)', maxMonths: 36, allocation: { islamic_deposit: 50, sukuk: 30, gold: 20 } },
  long: { label: 'طويل (أكثر من 3 سنوات)', maxMonths: Infinity, allocation: null },
};

export const RISK_PROFILES = {
  conservative: {
    label: 'محافظ',
    desc: 'أولويتك الأمان والسيولة، وتقبل عائدًا أقل مقابل تذبذب أقل.',
    allocation: { islamic_deposit: 35, money_market: 10, sukuk: 25, gold: 20, equity_fund: 10 },
  },
  balanced: {
    label: 'متوازن',
    desc: 'توازن بين الأمان والنمو على المدى المتوسط والطويل.',
    allocation: { islamic_deposit: 20, money_market: 5, sukuk: 20, gold: 20, equity_fund: 35 },
  },
  growth: {
    label: 'نمو',
    desc: 'هدفك نمو رأس المال على المدى الطويل وتتحمل التذبذب.',
    allocation: { islamic_deposit: 10, sukuk: 15, gold: 20, equity_fund: 55 },
  },
};

/** Risk questionnaire. Each option has a score 1..4. Total 5..20. */
export const RISK_QUESTIONS = [
  {
    id: 'age', text: 'عمرك كام؟',
    options: [
      { label: 'أقل من 30 سنة', score: 4 },
      { label: 'من 30 لـ 45', score: 3 },
      { label: 'من 45 لـ 60', score: 2 },
      { label: 'أكبر من 60', score: 1 },
    ],
  },
  {
    id: 'horizon', text: 'إمتى هتحتاج الجزء الأكبر من فلوس الاستثمار؟',
    options: [
      { label: 'خلال أقل من سنتين', score: 1 },
      { label: 'من 2 لـ 5 سنين', score: 2 },
      { label: 'من 5 لـ 10 سنين', score: 3 },
      { label: 'بعد أكثر من 10 سنين', score: 4 },
    ],
  },
  {
    id: 'income', text: 'دخلك الشهري عامل إزاي؟',
    options: [
      { label: 'غير ثابت', score: 1 },
      { label: 'ثابت تقريبًا', score: 2 },
      { label: 'ثابت ومضمون', score: 3 },
      { label: 'ثابت ومعاه مصادر إضافية', score: 4 },
    ],
  },
  {
    id: 'drawdown', text: 'لو استثمارك نزل 20% في سنة، هتعمل إيه؟',
    options: [
      { label: 'أبيع كل حاجة فورًا', score: 1 },
      { label: 'أبيع جزء', score: 2 },
      { label: 'أستنى ومعملش حاجة', score: 3 },
      { label: 'أشتري أكتر لأن السعر رخص', score: 4 },
    ],
  },
  {
    id: 'experience', text: 'خبرتك في الاستثمار؟',
    options: [
      { label: 'مفيش', score: 1 },
      { label: 'قليلة', score: 2 },
      { label: 'متوسطة', score: 3 },
      { label: 'كبيرة', score: 4 },
    ],
  },
];

/** Score thresholds: total <= 10 conservative, <= 15 balanced, else growth. */
export const RISK_THRESHOLDS = { conservative: 10, balanced: 15 };

// ---------------------------------------------------------------------------
// Sharia guide: what the system will never recommend. claimIds: the verified claims behind an item's reason
// (sourceIds, the sources they point to, are filled in below; both [] when none).
// ---------------------------------------------------------------------------
export const PROHIBITED_INSTRUMENTS = [
  {
    name: 'الودائع والشهادات البنكية بعائد ثابت «مضمون» في البنوك التقليدية',
    reason: 'عائد ثابت محدد مسبقًا على أصل المبلغ، وفيه خلاف معروف بين العلماء المعاصرين. ميزان لا يقترحها لأن قاعدته ألا يقترح عائدًا ثابتًا محددًا مسبقًا، فاسأل عالمًا تثق فيه.',
    alternative: 'الودائع والشهادات الإسلامية بنظام المضاربة أو الوكالة بالاستثمار',
  },
  {
    name: 'أذون وسندات الخزانة والسندات التقليدية',
    reason: 'قروض بفائدة محددة مسبقًا.',
    alternative: 'الصكوك وصناديق الصكوك',
  },
  {
    name: 'صناديق النقد والدخل الثابت التقليدية',
    reason: 'تستثمر في أذون وسندات وودائع بفائدة.',
    alternative: 'الصناديق النقدية الإسلامية',
  },
  {
    name: 'القروض الاستهلاكية بفائدة، وبطاقات الائتمان التقليدية المشروطة بفائدة',
    reason: 'القرض بزيادة مشروطة ربا. وبطاقة الائتمان التقليدية تشترط فائدة عند التأخر في السداد، وفي التعامل بها خلاف بين العلماء المعاصرين. ميزان لا يقترحها، فاسأل عالمًا تثق فيه.',
    alternative: 'بطاقات الخصم المباشر أو بطاقات الائتمان المجازة من هيئة شرعية بلا فوائد، والادخار ثم الشراء، أو المرابحة والتقسيط من البائع بسعر محدد',
  },
  {
    name: 'التداول بالهامش (المارجن) والرافعة المالية',
    reason: 'شراء الأوراق المالية بقرض بفائدة من السمسار أو غيره، وهو ممنوع في المعيار الشرعي لأيوفي رقم 21 وقرار مجمع الفقه الإسلامي الدولي 63. ودار الإفتاء المصرية أجازت عقد تمويل شراء بالهامش بالصورة الواردة في السؤال (فتوى 5075)، وميزان يأخذ بالمنع لأنه الأحوط، فاسأل عالمًا تثق فيه.',
    alternative: 'الاستثمار بأموالك فقط',
    claimIds: ['sharia:aaoifi-ss21-margin-short-sale-derivatives', 'sharia:iifa-63-default-prohibition-and-trading-bans',
      'sharia:ifta-5075-margin'],
  },
  {
    name: 'البيع على المكشوف',
    reason: 'بيع ما لا تملك، حتى لو وعدك السمسار بإقراضك الأسهم وقت التسليم.',
    alternative: 'لا يوجد — تجنّبه',
  },
  {
    name: 'العقود المستقبلية والخيارات وعقود الفروقات (CFDs) وتداول الفوركس بالرافعة',
    reason: 'العقود المستقبلية والخيارات والمبادلات على الأسهم ممنوعة في المعيار الشرعي لأيوفي رقم 21، ومنع مجمع الفقه الإسلامي الدولي (قرار 63) عقود الخيارات وبيع وشراء المؤشر لأنه مقامرة. وعقود الفروقات والفوركس بالرافعة فيها غرر وقرض بفائدة وعدم تقابض في الصرف.',
    alternative: 'شراء الأصل نفسه نقدًا مع التملك',
    claimIds: ['sharia:aaoifi-ss21-margin-short-sale-derivatives', 'sharia:iifa-63-default-prohibition-and-trading-bans'],
  },
  {
    name: 'شراء الذهب أو العملات بالتقسيط أو بتأجيل الاستلام',
    reason: 'التقابض في المجلس شرط في شراء الذهب والفضة حتى بالشيك المصدق (قرار مجمع الفقه الإسلامي الدولي 84)، وقرار المجمع 63 لا يجيز شراء العملات وبيعها بتسليم مؤجل ويشترط شروط الصرف. وميزان يأخذ بالتقابض الفوري في كل الذهب والعملات. ودار الإفتاء المصرية تجيز بيع المشغولات الذهبية بالتقسيط وشراءها أونلاين (الفتاوى 820 و4001 و5018)، وفتاواها هذه عن المشغولات فقط، فاسأل عالمًا تثق فيه.',
    alternative: 'الشراء نقدًا مع الاستلام الفوري',
    claimIds: ['sharia:iifa-84-gold-possession', 'sharia:iifa-63-default-prohibition-and-trading-bans',
      'local:dar-alifta-gold-fatwa-820', 'sharia:ifta-4001-gold-installments', 'sharia:ifta-5018-gold-online'],
  },
  {
    name: 'شهادات وحسابات الجوائز والسحوبات',
    reason: 'تجمع بين الربا والميسر (القمار).',
    alternative: 'الادخار الإسلامي',
  },
  {
    name: 'أسهم شركات نشاطها الأساسي محرم',
    reason: 'مثل البنوك التقليدية، التأمين التقليدي، الخمور، التبغ، القمار، اللحوم المحرمة.',
    alternative: 'أسهم شركات نشاطها مباح وتجتاز الفحص الشرعي، أو صناديق الأسهم المتوافقة مع الشريعة',
  },
  {
    name: 'التسويق الشبكي (الهرمي) وتطبيقات "الربح السريع"',
    reason: 'غرر وأكل لأموال الناس بالباطل.',
    alternative: 'استثمار حقيقي في أصل أو نشاط معروف',
  },
];

for (const item of PROHIBITED_INSTRUMENTS) {
  item.claimIds = Object.freeze([...(item.claimIds || [])]);
  item.sourceIds = Object.freeze(sourceIdsForClaims(item.claimIds));
}

/**
 * Ranks no view: Mizan's defaults are not all the cautious choices (jewelry exempt, the gold nisab, debts deducted,
 * capital gains not purified), and no verified page ranks the views, so it says what Mizan rests on: the AAOIFI
 * standards and IIFA resolutions it cites, Dar al-Ifta's figure for the gold nisab, its default (fatwas 8087 and 8848,
 * ZAKAT_NISAB_CLAIMS), and Dar al-Ifta's view where it differs; the rest follows its stated rules and the user's
 * choices in settings. Every number it names is in the registry (sources.test.js).
 */
export const SHARIA_DISCLAIMER = 'ميزان أداة تنظيم وحساب، وليس جهة فتوى. يستند في مواضع محددة إلى المعايير الشرعية لأيوفي (17 و21 و35) وقرارات مجمع الفقه الإسلامي الدولي (28 و63 و84 و121 و178)، ويأخذ افتراضيًا في نصاب الذهب برقم دار الإفتاء المصرية (فتوى 8087 و8848)، ويذكر رأيها حين يختلف، وفي باقي المسائل يتبع قواعده المعلنة واختياراتك في الإعدادات. راجع عالمًا تثق فيه في حالتك الخاصة.';

export const EGYPT_IFTA_NOTE = 'ملاحظة: في فوائد البنوك وشهاداتها خلاف معروف بين العلماء المعاصرين، وميزان لا يقترح أي عائد ثابت محدد مسبقًا، ويقترح البدائل الإسلامية دائمًا. ولدار الإفتاء المصرية رأي يخالف اختيار ميزان في مسائل أخرى، منها عقد تمويل الشراء بالهامش الوارد في فتواها 5075 وبيع المشغولات الذهبية بالتقسيط، ويذكره ميزان في موضعه. اسأل عالمًا تثق فيه في حالتك.';

// ---------------------------------------------------------------------------
// Indicative metal prices (EGP per gram, minor units) used ONLY as placeholders
// in onboarding and demo data. Real prices are entered by the user.
// Gold: Egyptian market, early December 2026. Silver: pure (999) spot value in
// Egypt, late November 2026 (about 78 EGP/g).
// ---------------------------------------------------------------------------
export const INDICATIVE_METAL_PRICES = {
  gold24: 660000, gold21: 577500, gold18: 495000, silver: 7800, asOf: '2026-12-01',
};

// ---------------------------------------------------------------------------
// Settings defaults. Money values are minor units of the base currency; percentages are numbers.
// ---------------------------------------------------------------------------
export const DEFAULT_SETTINGS = {
  // The BASE (reporting) currency: totals, budgets and the money settings below are in it (SPEC §13).
  // Change it only with the settings/setBaseCurrency action, which converts the base-denominated values.
  currency: FX_PIVOT,
  fxRates: [], // saved exchange rates [{ date, currency, rate }], rate = EGP per 1 unit (src/core/fx.js)
  digits: 'latn', // 'latn' | 'arab'
  theme: 'auto', // 'auto' | 'light' | 'dark'
  hideAmounts: false,
  // cash flow & liquidity
  estimatedMonthlyIncome: 0,
  estimatedMonthlyExpenses: 0,
  avgMonthsWindow: 3,
  payday: 0, // day of month income usually arrives (1..31); 0 = irregular/unknown
  operatingBufferPct: 15,
  minOperatingPct: 25,
  emergencyMonths: 6,
  savingsTargetPct: 20,
  // investing
  riskProfile: 'balanced',
  riskAnswers: null,
  customAllocation: null, // { assetClass: pct } overrides the risk-profile allocation
  expectedReturns: { ...DEFAULT_EXPECTED_RETURNS },
  inflationPct: 13,
  minActionAmount: 50000, // 500 EGP: smallest amount worth a separate investment action
  roundingStep: 1000, // 10 EGP: plan amounts are rounded down to this step
  // zakat
  nisabBasis: 'gold', // 'gold' | 'silver'
  nisabGoldKarat: 21, // 21 | 24: the karat of the 85 g gold nisab (NISAB_GOLD_KARAT_OPTIONS); used with nisabBasis 'gold'
  metalPrices: { gold24: 0, gold21: 0, gold18: 0, silver: 0 }, // minor units per gram, in metalPricesCurrency
  metalPricesCurrency: FX_PIVOT, // currency of metalPrices (EGP market prices by default)
  metalPricesUpdatedAt: null, // ISO date
  zakatCalendar: 'hijri', // 'hijri' | 'gregorian'
  zakatJewelry: 'exempt', // 'exempt' | 'zakatable'
  zakatDeductDebts: true,
  hawlStartDate: null, // ISO date the current hawl started
  purifyCapitalGains: false,
  // data safety
  backupReminderDays: 14,
  lastBackupAt: null, // ISO timestamp
};
