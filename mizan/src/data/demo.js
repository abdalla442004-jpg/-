// Demo data: a deterministic, realistic Egyptian household with ~6 months of history.
// Everything is relative to `today`, built with the schema factories, a seeded PRNG and sequential ids,
// so the same `today` always yields byte-identical output. Money arrives before it is spent:
// every account stays >= 0 on every day (cash and wallet are topped up from the bank when needed).

import {
  createEmptyState, makeAccount, makeTransaction, makeHolding, makeGoal, makeDebt, makeRecurring, makeSnapshot,
} from '../core/schema.js';
import { makeSeqUid } from '../core/ids.js';
import { INDICATIVE_METAL_PRICES } from '../core/constants.js';
import {
  addDays, addMonths, monthKey, monthStart, monthEnd, monthKeysBetween, addMonthKey, diffDays,
} from '../core/dates.js';
import { roundMinor, roundQty, allocateProportional } from '../core/money.js';
import { convert } from '../core/fx.js';
import { netWorth, txAccountDeltas } from '../domain/ledger.js';

const SEED = 20261209;
const egp = (pounds) => roundMinor(pounds * 100);
const sar = (riyals) => roundMinor(riyals * 100);
// Reference EGP-per-riyal rates, one per month (oldest first); the last one is the current rate (SPEC 13.7).
const SAR_RATES = [14.04, 14.12, 14.2, 14.17, 14.29, 14.38, 14.33];
const REMITTANCE_RATE_HAIRCUT = 0.005; // the remittance office pays about 0.5% less than the reference rate
const roundTo = (n, step) => Math.round(n / step) * step;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** deterministic demo state; see SPEC section 12 */
export function buildDemoState({ today = '2026-12-09' } = {}) {
  const uid = makeSeqUid('d');
  const rnd = mulberry32(SEED);
  const rndSa = mulberry32(SEED ^ 0x5a5a5a); // the Saudi side has its own stream, so the Egyptian history never shifts
  const intSa = (a, b) => a + Math.floor(rndSa() * (b - a + 1));
  const pickSa = (list) => list[Math.floor(rndSa() * list.length)];
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const chance = (p) => rnd() < p;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const weighted = (entries) => {
    let r = rnd() * entries.reduce((s, e) => s + e[1], 0);
    for (const [value, w] of entries) { r -= w; if (r < 0) return value; }
    return entries[entries.length - 1][0];
  };

  const start = monthStart(addMonths(today, -6)); // history starts on the 1st, six months back
  const curKey = monthKey(today);
  const keys = monthKeysBetween(monthKey(start), curKey);
  const envAt = (date, time = '09:00:00') => ({ uid, now: `${date}T${time}.000Z`, today });
  const dayOf = (key, day) => addMonths(`${key}-01`, 0, day); // clamped to the month length

  const state = createEmptyState(envAt(start, '08:00:00'));
  state.meta.demo = true;
  state.meta.onboarded = true;
  state.meta.updatedAt = `${today}T09:00:00.000Z`;

  // ---- exchange rates: one reference rate per month, the latest 2 days before today (14.33 on 2026-12-07) ----
  state.settings.fxRates = keys.map((key, i) => ({
    date: key === curKey ? addDays(today, -2) : `${key}-01`,
    currency: 'SAR',
    rate: SAR_RATES[Math.min(i + SAR_RATES.length - keys.length, SAR_RATES.length - 1)],
  }));

  // ---- goals --------------------------------------------------------------
  const goalEnv = envAt(start);
  const umra = makeGoal({
    name: 'عمرة', icon: '🕋', targetAmount: egp(80000), targetDate: addMonths(today, 10), priority: 1,
    notes: 'عمرة للعيلة بإذن الله',
  }, goalEnv);
  const car = makeGoal({
    name: 'عربية', icon: '🚗', targetAmount: egp(400000), targetDate: addMonths(today, 30), priority: 2,
    notes: 'عربية صغيرة اقتصادية، ندخر لها في الذهب',
  }, goalEnv);
  state.goals.push(umra, car);

  // ---- accounts -----------------------------------------------------------
  const acctEnv = envAt(start);
  const mkAccount = (d) => { const a = makeAccount({ openingDate: start, ...d }, acctEnv); state.accounts.push(a); return a; };
  const cash = mkAccount({ name: 'كاش', type: 'cash', openingBalance: egp(3500), color: '#16a34a' });
  const bank = mkAccount({ name: 'حساب جاري بنك مصر', type: 'bank', openingBalance: egp(35000), color: '#0f766e', notes: 'الراتب بينزل هنا' });
  const wallet = mkAccount({ name: 'فودافون كاش', type: 'wallet', openingBalance: egp(1200), color: '#dc2626' });
  const savings = mkAccount({
    name: 'حساب توفير إسلامي بنك فيصل', type: 'savings', openingBalance: egp(25000), isEmergencyFund: true,
    expectedReturnPct: 9, color: '#10b981', notes: 'صندوق الطوارئ (مضاربة)',
  });
  const old = mkAccount({
    name: 'حساب قديم (بنك تقليدي)', type: 'bank', openingBalance: egp(3000), color: '#78716c',
    notes: 'حساب قديم بيجيب فوائد، لازم نتخلص منها أو نقفله',
  });
  const rajhi = mkAccount({
    name: 'الراجحي (ريال)', type: 'bank', currency: 'SAR', openingBalance: sar(2500), color: '#1d4ed8',
    notes: 'حساب الراتب في الرياض',
  });
  const umraBox = mkAccount({ name: 'حصّالة العمرة', type: 'cash', openingBalance: 0, goalId: umra.id, color: '#d4a017' });
  const accountById = new Map(state.accounts.map((a) => [a.id, a]));

  // ---- holdings (prices move monthly; see navAt) ---------------------------
  const certMaturity = addMonths(today, 8);
  const priceDates = [...new Set([...keys.map((k) => `${k}-01`).filter((d) => d <= today), today])].sort();
  const navSeries = (base, monthlyGrowth, noise) => priceDates.map((date) => {
    const months = diffDays(start, date) / 30.4375;
    const wobble = noise ? 1 + (rnd() - 0.5) * noise : 1;
    return { date, price: Math.max(1, Math.round(base * (1 + monthlyGrowth) ** months * wobble)) };
  });
  const mmPrices = navSeries(2420, 0.0095, 0);
  const eqPrices = navSeries(3300, 0.012, 0.03);
  const navAt = (series, date) => {
    let best = series[0];
    for (const p of series) if (p.date <= date) best = p;
    return best.price;
  };
  const lastOf = (series) => series[series.length - 1];

  const hEnv = envAt(start);
  const mkHolding = (d) => { const h = makeHolding(d, hEnv); state.holdings.push(h); return h; };
  const gold = mkHolding({
    name: 'ذهب عيار 21 (سبائك)', assetClass: 'gold', karat: 21, unit: 'gram', institution: '',
    openingQuantity: 15, openingCost: egp(15 * 3800), openingDate: addMonths(start, -14),
    priceSource: 'gold21', price: INDICATIVE_METAL_PRICES.gold21, priceDate: addDays(today, -3),
    goalId: car.id, liquidity: 'short', notes: 'اشتريته بسعر أقل بكتير، وللعربية إن شاء الله',
  });
  const mm = mkHolding({
    name: 'صندوق السيولة النقدي الإسلامي', assetClass: 'money_market', unit: 'unit', institution: 'بنك البركة',
    openingQuantity: 600, openingCost: 600 * 2200, openingDate: addMonths(start, -3),
    price: lastOf(mmPrices).price, priceDate: lastOf(mmPrices).date, prices: mmPrices,
    bucket: 'emergency', expectedReturnPct: 17, notes: 'جزء من صندوق الطوارئ',
  });
  const cert = mkHolding({
    name: 'شهادة ادخار إسلامية (3 سنوات)', assetClass: 'islamic_deposit', unit: 'money', institution: 'بنك فيصل الإسلامي',
    openingQuantity: 50000, openingCost: egp(50000), openingDate: addMonths(certMaturity, -36),
    price: 100, priceDate: start, maturityDate: certMaturity, expectedReturnPct: 15, liquidity: 'locked',
    notes: 'العائد الشهري متوقع وليس مضمونًا',
  });
  const equity = mkHolding({
    name: 'صندوق أسهم شرعي', assetClass: 'equity_fund', unit: 'unit', institution: 'شركة إدارة استثمار',
    openingQuantity: 100, openingCost: 100 * 3100, openingDate: addMonths(start, -9),
    price: lastOf(eqPrices).price, priceDate: lastOf(eqPrices).date, prices: eqPrices,
    purificationPct: 4, expectedReturnPct: 18, notes: 'نسبة التطهير حسب تقرير الصندوق',
  });

  // a small Saudi Islamic money-market fund (wakala / mudaraba placements, like ASSET_CLASSES.money_market), priced
  // in riyals (unit price about 10.4 SAR)
  const sarFundPrices = navSeries(1040, 0.0035, 0);
  const sarFund = mkHolding({
    name: 'صندوق نقدي إسلامي بالريال', assetClass: 'money_market', currency: 'SAR', unit: 'unit', institution: 'مصرف الراجحي',
    openingQuantity: 150, openingCost: 150 * 1000, openingDate: addMonths(start, -4),
    price: lastOf(sarFundPrices).price, priceDate: lastOf(sarFundPrices).date, prices: sarFundPrices,
    expectedReturnPct: 4.5, liquidity: 'short', notes: 'ادخار بالريال، العائد متوقع وليس مضمونًا',
  });

  // ---- debts --------------------------------------------------------------
  const lendDate = addDays(start, 38);
  const brother = makeDebt({
    direction: 'owed_to_me', person: 'أخويا محمد', kind: 'qard', openingAmount: 0, date: lendDate,
    dueDate: addMonths(today, 2), collectible: true, notes: 'سلفة بدون زيادة، هيرجعها على دفعات',
  }, envAt(lendDate));
  const fridgeFirstDue = addDays(addMonths(monthStart(today), -5), 4); // the 5th of each month
  const fridgeParts = allocateProportional(egp(12000), Array(12).fill(1));
  const fridgeDebt = makeDebt({
    direction: 'i_owe', person: 'معرض الأجهزة (ثلاجة)', kind: 'murabaha', openingAmount: egp(12000),
    date: addDays(fridgeFirstDue, -20), notes: 'شراء ثلاجة بالتقسيط: سعر ثابت بدون فوائد تأخير',
    installments: fridgeParts.map((amount, i) => ({ id: uid('inst'), dueDate: addMonths(fridgeFirstDue, i, 5), amount })),
  }, envAt(addDays(fridgeFirstDue, -20)));
  state.debts.push(brother, fridgeDebt);

  // ---- recurring rules ----------------------------------------------------
  const nextAfterToday = (day) => {
    const inMonth = dayOf(curKey, day);
    return inMonth > today ? inMonth : dayOf(addMonthKey(curKey, 1), day);
  };
  const ruleEnv = envAt(start);
  const rSalary = makeRecurring({
    name: 'الراتب الشهري', frequency: 'monthly', startDate: start, nextDate: nextAfterToday(1), autoPost: true,
    template: { type: 'income', amount: egp(28000), accountId: bank.id, categoryId: 'inc_salary', note: 'راتب الشهر' },
  }, ruleEnv);
  const rRent = makeRecurring({
    name: 'إيجار الشقة', frequency: 'monthly', startDate: start, nextDate: nextAfterToday(1), autoPost: false,
    template: { type: 'expense', amount: egp(6000), accountId: bank.id, categoryId: 'exp_housing', note: 'إيجار الشقة' },
  }, ruleEnv);
  const internetStart = dayOf(monthKey(start), 12);
  const rNet = makeRecurring({
    name: 'فاتورة الإنترنت', frequency: 'monthly', startDate: internetStart, nextDate: nextAfterToday(12), autoPost: true,
    template: { type: 'expense', amount: egp(310), accountId: bank.id, categoryId: 'exp_utilities', note: 'فاتورة الإنترنت المنزلي' },
  }, ruleEnv);
  const rSarSalary = makeRecurring({
    name: 'الراتب بالريال', frequency: 'monthly', startDate: start, nextDate: nextAfterToday(1), autoPost: true,
    template: { type: 'income', amount: sar(4200), accountId: rajhi.id, categoryId: 'inc_salary', note: 'راتب الرياض' },
  }, ruleEnv);
  const rRemit = makeRecurring({
    name: 'تحويل شهري للأهل', frequency: 'monthly', startDate: addDays(start, 2), nextDate: nextAfterToday(3), autoPost: false,
    // no toAmount: posting converts at the posting date, and the posted transaction can be edited to the real amount
    template: { type: 'transfer', amount: sar(1000), accountId: rajhi.id, toAccountId: bank.id, note: 'تحويل شهري للأهل في مصر' },
  }, ruleEnv);
  state.recurring.push(rSalary, rRent, rNet, rSarSalary, rRemit);

  // ---- plan the events (dates only; balances are checked while posting) ---
  const events = [];
  const add = (date, pri, data) => {
    if (date < start || date > today) return;
    events.push({ date, pri, seq: events.length, data });
  };
  const income = (date, accountId, categoryId, amount, note, extra = {}) => add(date, 0, { type: 'income', accountId, categoryId, amount, note, ...extra });
  const expense = (date, accountId, categoryId, amount, note, extra = {}) => add(date, 2, { type: 'expense', accountId, categoryId, amount, note, ...extra });
  const anyAccount = (bankW, cashW, walletW) => weighted([[bank.id, bankW], [cash.id, cashW], [wallet.id, walletW]]);

  const monthNo = (key) => Number(key.slice(5, 7));
  keys.forEach((key, i) => {
    const D = (day) => dayOf(key, day);
    const summer = monthNo(key) >= 6 && monthNo(key) <= 9;

    // income
    income(D(1), bank.id, 'inc_salary', egp(28000), 'راتب الشهر', { recurringId: rSalary.id });
    if (chance(0.65)) {
      income(D(int(8, 24)), weighted([[bank.id, 2], [wallet.id, 1]]), 'inc_freelance', egp(roundTo(int(3000, 6000), 50)),
        pick(['مشروع تصميم لموقع', 'ترجمة ملف', 'استشارة لعميل', 'تعديل على تطبيق']));
    }
    if (i === 2) income(D(12), cash.id, 'inc_gift', egp(1000), 'هدية من الأهل');
    income(monthEnd(key), savings.id, 'inc_other', egp(int(190, 260)), 'عائد حساب التوفير الإسلامي (متوقع)');
    add(D(7), 0, {
      type: 'profit', accountId: bank.id, holdingId: cert.id, amount: egp(int(605, 640)),
      note: 'عائد شهري للشهادة الإسلامية (متوقع)',
    });
    if (i === 2 || i === 5) {
      add(D(15), 0, { type: 'profit', accountId: bank.id, holdingId: equity.id, amount: egp(int(90, 150)), note: 'توزيعات صندوق الأسهم' });
    }

    // saving and investing
    add(D(2), 1, { type: 'transfer', accountId: bank.id, toAccountId: savings.id, amount: egp(4000), note: 'ادخار شهري لصندوق الطوارئ' });
    add(D(3), 1, { type: 'transfer', accountId: bank.id, toAccountId: umraBox.id, amount: egp(1500), note: 'حصّالة العمرة' });
    const eqAmount = egp(1000);
    add(D(4), 1, {
      type: 'buy', accountId: bank.id, holdingId: equity.id, amount: eqAmount,
      quantity: roundQty(eqAmount / navAt(eqPrices, D(4))), note: 'اشتراك شهري في صندوق الأسهم الشرعي',
    });
    if (i === 1 || i === 3 || i === 5) {
      const mmAmount = egp(3000);
      add(D(5), 1, {
        type: 'buy', accountId: bank.id, holdingId: mm.id, amount: mmAmount,
        quantity: roundQty(mmAmount / navAt(mmPrices, D(5))), note: 'اشتراك في الصندوق النقدي الإسلامي',
      });
    }

    // housing and bills
    expense(D(1), bank.id, 'exp_housing', egp(6000), 'إيجار الشقة', { recurringId: rRent.id });
    expense(D(12), bank.id, 'exp_utilities', egp(310), 'فاتورة الإنترنت المنزلي', { recurringId: rNet.id });
    expense(D(18), bank.id, 'exp_utilities', egp(summer ? int(620, 780) : int(360, 470)), 'فاتورة الكهرباء');
    expense(D(20), wallet.id, 'exp_utilities', egp(int(85, 115)), 'فاتورة المياه');
    expense(D(22), wallet.id, 'exp_utilities', egp(int(60, 95)), 'فاتورة الغاز');
    expense(D(3), wallet.id, 'exp_phone', egp(250), 'باقة الموبايل');

    // food
    for (const day of [4, 11, 18, 25]) {
      expense(D(day), anyAccount(4, 4, 2), 'exp_food', egp(roundTo(int(750, 1150), 10)),
        pick(['سوبر ماركت', 'سوبر ماركت', 'مشتريات الأسبوع من الهايبر', 'بقالة الأسبوع']));
    }
    for (const day of [7, 14, 21, 28]) expense(D(day), cash.id, 'exp_food', egp(int(120, 260)), 'خضار وفاكهة');
    expense(D(9), anyAccount(1, 2, 1), 'exp_food', egp(roundTo(int(450, 650), 10)), 'فراخ ولحمة');

    // transport
    for (const day of [6, 20]) expense(D(day), weighted([[bank.id, 1], [cash.id, 1]]), 'exp_transport', egp(roundTo(int(400, 550), 10)), 'بنزين');
    for (let k = 0; k < 3; k += 1) expense(D(int(1, 28)), wallet.id, 'exp_transport', egp(int(60, 160)), 'أوبر');
    for (let k = 0; k < 4; k += 1) expense(D(int(1, 28)), cash.id, 'exp_transport', egp(int(25, 60)), 'مواصلات (ميكروباص / مترو)');

    // family and home
    expense(D(2), bank.id, 'exp_family', egp(1000), 'مصروف الوالدة');
    expense(D(int(10, 26)), weighted([[bank.id, 1], [cash.id, 1]]), 'exp_family', egp(roundTo(int(250, 550), 10)), 'مستلزمات البيت');

    // lifestyle
    for (let k = int(3, 4); k > 0; k -= 1) {
      expense(D(int(2, 28)), anyAccount(2, 2, 1), 'exp_dining', egp(roundTo(int(120, 420), 10)),
        pick(['غدا في مطعم', 'قهوة وحلويات', 'عشاء مع الأصحاب', 'فطار الجمعة برا']));
    }
    for (let k = int(1, 2); k > 0; k -= 1) {
      expense(D(int(3, 27)), anyAccount(2, 2, 1), 'exp_entertainment', egp(roundTo(int(150, 450), 10)),
        pick(['سينما', 'خروجة الويك إند', 'ملاهي مع الأولاد', 'نادي']));
    }
    if (chance(0.75)) {
      expense(D(int(5, 27)), anyAccount(3, 1, 1), 'exp_shopping', egp(roundTo(int(300, 1100), 10)),
        pick(['أدوات منزلية', 'مشتريات أونلاين', 'شاحن وإكسسوارات', 'أدوات مطبخ']));
    }
    if (chance(0.4)) expense(D(int(5, 25)), bank.id, 'exp_clothes', egp(roundTo(int(500, 1400), 10)), 'ملابس');
    if (chance(0.55)) {
      expense(D(int(3, 27)), anyAccount(1, 2, 1), 'exp_health', egp(roundTo(int(120, 450), 10)), pick(['صيدلية', 'كشف دكتور', 'تحاليل']));
    }
    expense(D(14), wallet.id, 'exp_subscriptions', egp(120), 'اشتراك شاهد');
    expense(D(5), cash.id, 'exp_subscriptions', egp(400), 'اشتراك الجيم');
    expense(D(int(8, 12)), cash.id, 'exp_personal', egp(120), 'حلاقة');
    expense(D(int(22, 27)), cash.id, 'exp_personal', egp(80), 'عناية شخصية');
    expense(D(28), bank.id, 'exp_fees', egp(int(15, 30)), 'مصاريف بنكية');
    if (chance(0.3)) expense(D(int(5, 25)), anyAccount(1, 2, 1), 'exp_gifts', egp(roundTo(int(300, 700), 10)), 'هدية مناسبة');
    if (i === 3) expense(D(16), bank.id, 'exp_education', egp(450), 'كورس أونلاين');
    if (i === 4) expense(D(9), bank.id, 'exp_maintenance', egp(650), 'صيانة التكييف');
    if (i === 2) expense(D(20), bank.id, 'exp_travel', egp(6500), 'إجازة الصيف في الساحل');

    // giving
    add(D(6), 2, { type: 'charity', accountId: cash.id, amount: egp(roundTo(int(300, 500), 50)), note: 'صدقة شهرية' });
  });

  // ---- the Saudi side: salary, Riyadh living costs, a monthly remittance home, a monthly fund purchase ------
  keys.forEach((key) => {
    const D = (day) => dayOf(key, day);
    const sarExpense = (day, categoryId, amount, note, extra = {}) => expense(D(day), rajhi.id, categoryId, amount, note, extra);

    income(D(1), rajhi.id, 'inc_salary', sar(4200), 'راتب الرياض', { recurringId: rSarSalary.id });
    sarExpense(1, 'exp_housing', sar(1200), 'إيجار السكن في الرياض');
    sarExpense(3, 'exp_phone', sar(100), 'باقة اتصال STC');
    for (const day of [6, 13, 20, 27]) {
      sarExpense(day, 'exp_food', sar(intSa(140, 230)), pickSa(['بقالة الأسبوع', 'تموينات', 'خضار ولحوم', 'سوبرماركت']));
    }
    for (const day of [9, 22]) sarExpense(day, 'exp_transport', sar(intSa(90, 150)), pickSa(['بنزين', 'مشاوير أوبر', 'بنزين']));
    for (let k = intSa(2, 3); k > 0; k -= 1) {
      sarExpense(intSa(2, 28), 'exp_dining', sar(intSa(25, 70)), pickSa(['غدا في مطعم', 'شاورما وعصير', 'قهوة مع الزمايل']));
    }
    if (rndSa() < 0.5) sarExpense(intSa(5, 25), 'exp_shopping', sar(intSa(80, 220)), pickSa(['ملابس عمل', 'أدوات منزلية', 'مشتريات أونلاين']));
    if (rndSa() < 0.3) sarExpense(intSa(5, 25), 'exp_health', sar(intSa(60, 160)), pickSa(['صيدلية', 'كشف عيادة']));

    // remittance: the office pays about 0.5% less than that day's reference rate (SPEC 13.7)
    const remitDate = D(3);
    const remitSar = sar(1000);
    const referenceEgp = convert(remitSar, 'SAR', state.settings.currency, state.settings, remitDate); // flow: the rate of its own date
    add(remitDate, 1, {
      type: 'transfer', accountId: rajhi.id, toAccountId: bank.id, amount: remitSar,
      toAmount: roundMinor(referenceEgp * (1 - REMITTANCE_RATE_HAIRCUT)), note: 'تحويل شهري للأهل في مصر', recurringId: rRemit.id,
    });

    const fundAmount = sar(300);
    add(D(5), 1, {
      type: 'buy', accountId: rajhi.id, holdingId: sarFund.id, amount: fundAmount,
      quantity: roundQty(fundAmount / navAt(sarFundPrices, D(5))), note: 'اشتراك شهري في الصندوق النقدي بالريال',
    });
  });

  // murabaha installments: paid on the due date, so every installment up to today is settled
  fridgeDebt.installments.forEach((inst) => {
    add(inst.dueDate, 2, { type: 'repay_out', accountId: bank.id, debtId: fridgeDebt.id, amount: inst.amount, note: 'قسط الثلاجة (مرابحة)' });
  });

  // the loan to the brother and his partial repayments
  add(lendDate, 2, { type: 'lend', accountId: bank.id, debtId: brother.id, amount: egp(5000), note: 'سلفة لأخويا محمد' });
  add(addDays(monthStart(addMonths(today, -2)), 19), 0, {
    type: 'repay_in', accountId: bank.id, debtId: brother.id, amount: egp(1000), note: 'محمد رجّع جزء من السلفة',
  });
  add(addDays(monthStart(addMonths(today, -1)), 19), 0, {
    type: 'repay_in', accountId: bank.id, debtId: brother.id, amount: egp(1000), note: 'محمد رجّع دفعة تانية',
  });

  // riba interest from the old account, and a partial purification (the rest is still due)
  const interestDate = addDays(monthStart(addMonths(today, -3)), 13);
  income(interestDate, old.id, 'inc_interest', egp(128.4), 'فوائد الحساب القديم (للتخلص منها)');
  add(addDays(interestDate, 12), 2, {
    type: 'charity', accountId: old.id, amount: egp(60), purification: true, note: 'تخلّص من جزء من الفوائد الربوية',
  });

  // ---- post the events in order, keeping every balance >= 0 ---------------
  const bal = Object.fromEntries(state.accounts.map((a) => [a.id, a.openingBalance]));
  const perDay = new Map();
  const stamp = (date) => {
    const n = perDay.get(date) || 0;
    perDay.set(date, n + 1);
    const s = 8 * 3600 + n;
    const p = (v) => String(v).padStart(2, '0');
    return `${date}T${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}.000Z`;
  };
  const post = (date, data) => {
    const deltas = txAccountDeltas(data);
    if (deltas.some((d) => bal[d.accountId] + d.delta < 0)) return null;
    const tx = makeTransaction({ ...data, date, createdAt: stamp(date) }, envAt(date, '12:00:00'));
    for (const d of deltas) bal[d.accountId] += d.delta;
    state.transactions.push(tx);
    return tx;
  };
  const spend = (date, data) => {
    const acct = accountById.get(data.accountId);
    const short = data.amount - bal[acct.id];
    if (short > 0) {
      if (acct.type !== 'cash' && acct.type !== 'wallet') return null;
      const topUp = Math.max(egp(1000), Math.ceil((short + egp(200)) / egp(500)) * egp(500));
      const note = acct.type === 'cash' ? 'سحب من ماكينة ATM' : 'شحن فودافون كاش';
      if (!post(date, { type: 'transfer', accountId: bank.id, toAccountId: acct.id, amount: topUp, note })) return null;
    }
    return post(date, data);
  };

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.pri - b.pri || a.seq - b.seq));
  for (const e of events) {
    if (e.data.type === 'income' || e.data.type === 'profit' || e.data.type === 'repay_in') post(e.date, e.data);
    else spend(e.date, e.data);
  }

  // ---- budgets, settings, snapshots ----------------------------------------
  Object.assign(state.budgets.default, {
    // base currency (EGP): the Egyptian budget plus the Riyadh costs converted at about 14.3
    exp_food: egp(16500), exp_housing: egp(23500), exp_utilities: egp(1500), exp_transport: egp(5000),
    exp_family: egp(1500), exp_dining: egp(2800), exp_entertainment: egp(600), exp_shopping: egp(1900),
    exp_clothes: egp(700), exp_health: egp(800), exp_subscriptions: egp(550), exp_personal: egp(250),
  });

  const metalPrices = { ...INDICATIVE_METAL_PRICES };
  delete metalPrices.asOf;
  Object.assign(state.settings, {
    // base currency (EGP): Egyptian salary and household plus the Saudi salary and Riyadh costs at about 14.3
    estimatedMonthlyIncome: egp(92000),
    estimatedMonthlyExpenses: egp(52000),
    payday: 1,
    emergencyMonths: 6,
    riskProfile: 'balanced',
    metalPrices,
    metalPricesUpdatedAt: addDays(today, -3),
    hawlStartDate: addDays(today, -326), // about 10-11 months ago: the Hijri year is close to ending
    // This household's zakatable net (about 549,000 EGP) is above the silver nisab (595 g) and the gold one at 21K
    // (85 g, the default karat: 490,875 at the indicative prices) but below 85 g of 24K gold (561,000), so the demo uses
    // the silver basis to show a real zakat calculation whichever gold karat is set. Users choose in settings.
    nisabBasis: 'silver',
    lastBackupAt: `${addDays(today, -6)}T18:30:00.000Z`,
  });

  for (const key of keys.filter((k) => k < curKey)) {
    const date = monthEnd(key);
    const nw = netWorth(state, date);
    state.snapshots.push(makeSnapshot({
      month: key, date, netWorth: nw.total, cash: nw.cash, investments: nw.investments,
      receivables: nw.receivables, liabilities: nw.liabilities,
    }));
  }

  return state;
}
