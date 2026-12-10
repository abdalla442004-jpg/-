// Insights (SPEC §6.12): short, warm, actionable messages computed from the state.
// Every rule has a stable id, an Arabic title and a message with concrete numbers.
// Sorted by severity (danger, warning, info, success), then `priority` (lower = more important).
// NOTE: this module must not import derive.js (derive imports it); `d` is an optional derive()
// object whose lazy getters are reused when present.
import { formatMoney, formatNumber } from '../core/money.js';
import {
  diffDays, formatDate, formatMonthKey, addMonthKey, isValidISO, monthEnd, monthKey, monthStart, relativeDays, toHijri,
} from '../core/dates.js';
import { currencyInfo } from '../core/currencies.js';
import { summarizeRange } from './ledger.js';
import { computeLiquidity } from './liquidity.js';
import { computeZakat } from './zakat.js';
import { computePortfolio } from './portfolio.js';
import { computePurification } from './purification.js';
import { computeDebts } from './debts.js';
import { computeBudget } from './budget.js';
import { pendingRecurring } from './recurring.js';
import { baseCurrency, fxStatus } from '../core/fx.js';
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { completeFundAction } from './investHelpers.js';

const SEVERITY_ORDER = { danger: 0, warning: 1, info: 2, success: 3 };
const MAX_BUDGET_ALERTS = 3;
const MAX_MESSAGE_LENGTH = 140;

/** Lazy, cached access to the heavy computations (reuses `d` when given). */
function makeCtx(state, asOf, d) {
  const cache = {};
  const lazy = (key, compute) => () => {
    if (!(key in cache)) cache[key] = d && d[key] !== undefined ? d[key] : compute();
    return cache[key];
  };
  return {
    liquidity: lazy('liquidity', () => computeLiquidity(state, asOf)),
    zakat: lazy('zakat', () => computeZakat(state, asOf)),
    portfolio: lazy('portfolio', () => computePortfolio(state, asOf)),
    purification: lazy('purification', () => computePurification(state, asOf)),
    debts: lazy('debts', () => computeDebts(state, asOf)),
    budget: lazy('budget', () => computeBudget(state, monthKey(asOf), asOf)),
    fx: lazy('fx', () => fxStatus(state, asOf)),
    pending: lazy('recurringPending', () => pendingRecurring(state, asOf)),
  };
}

export function computeInsights(state, asOf, d) {
  const settings = state.settings || {};
  const digits = settings.digits === 'arab' ? 'arab' : 'latn';
  // Whole pounds in messages: piasters are noise in a one-line hint. An amount under one pound keeps its piasters,
  // so something still owed never reads as 0.
  const base = baseCurrency(settings);
  // Native rows (a holding, a debt) pass their own currency; totals are in the base currency.
  const money = (minor, currency) => {
    const v = Number(minor) || 0;
    return formatMoney(Math.abs(v) < 100 ? v : Math.round(v / 100) * 100, { digits, currency: currency || base });
  };
  const num = (n, decimals = 0) => formatNumber(n, { digits, decimals });
  // Arabic counting (Egyptian usage): 1 → "يوم واحد", 2 → the dual alone ("يومين", never "2 يومين"), 3–10 → plural, 11+ → singular
  const count = (n, [one, two, few, many]) => {
    if (n === 1) return one;
    if (n === 2) return two;
    return `${num(n)} ${n >= 3 && n <= 10 ? few : many}`;
  };
  const days = (n) => count(n, ['يوم واحد', 'يومين', 'أيام', 'يوم']);
  const months = (n) => count(n, ['شهر واحد', 'شهرين', 'شهور', 'شهر']);
  const ctx = makeCtx(state, asOf, d);
  const out = [];
  const add = (id, severity, icon, title, message, action, priority) => {
    const text = message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : message;
    out.push({ id, severity, icon, title, message: text, ...(action ? { action } : {}), priority });
  };

  // --- liquidity -----------------------------------------------------------------------------
  const liq = ctx.liquidity();
  if (liq.deficit > 0) {
    const cantPayBills = liq.obligations.total > 0 && liq.operating.available < liq.obligations.total;
    add('liquidity-deficit', cantPayBills ? 'danger' : 'warning', '🚨', 'السيولة مش كفاية',
      `ناقصك ${money(liq.deficit)} عشان تغطي مصاريف الدورة والالتزامات القريبة. حوّل من المدخرات أو أجّل المشتريات`,
      { label: 'راجع حساباتك', route: 'accounts' }, cantPayBills ? 5 : 15);
  }
  if (liq.idle.amount > (settings.minActionAmount || 0)) {
    const earn = liq.idle.lostMonthlyProfit > 0
      ? `ممكن تكسبك حوالي ${money(liq.idle.lostMonthlyProfit)} في الشهر لو اتوزعت`
      : 'الأفضل توزعها على حاجة حلال تحميها من التضخم';
    // idle money held in a currency other than the base is named in the copy (native amount per currency)
    const foreign = new Map();
    for (const row of liq.idle.byAccount || []) {
      if (row.currency && row.currency !== base) foreign.set(row.currency, (foreign.get(row.currency) || 0) + row.amount);
    }
    const inForeign = [...foreign.entries()].filter(([, amount]) => amount > 0)
      .map(([code, amount]) => `${money(amount, code)} بـ${currencyInfo(code)?.short || code}`);
    const where = inForeign.length ? ` (منها ${inForeign.join(' و')})` : '';
    add('idle-money', 'warning', '💤', 'عندك فلوس مركونة',
      `${money(liq.idle.amount)}${where} زيادة عن احتياجك… ${earn}`,
      { label: 'وزّع فلوسك', route: 'plan' }, 20);
  }
  const em = liq.emergency;
  if (!liq.needsEstimate && em.target > 0 && em.status !== 'complete') {
    if (em.status === 'none') {
      add('emergency-fund', 'warning', '🛟', 'مفيش صندوق طوارئ',
        `هدفك ${money(em.target)} (${months(em.targetMonths)} مصاريف). ابدأ بأي مبلغ في وعاء حلال سهل السحب`,
        { label: 'ابدأ الصندوق', route: 'plan' }, 25);
    } else {
      const low = em.coverageMonths < 3;
      // a whole number of months is counted like any other count ("شهرين", "3 شهور"); a fraction stays "1.5 شهر"
      const covered = Math.round((Number(em.coverageMonths) || 0) * 10) / 10;
      const coveredText = Number.isInteger(covered) && covered >= 1 ? months(covered) : `${num(covered, 1)} شهر`;
      add('emergency-fund', low ? 'warning' : 'info', '🛟', 'صندوق الطوارئ لسه ناقص',
        `بيغطي ${coveredText} من ${num(em.targetMonths)}. ناقصك ${money(em.gap)} عشان يكتمل`,
        completeFundAction(em), low ? 30 : 60);
    }
  }

  // --- exchange rates --------------------------------------------------------------------------
  for (const r of ctx.fx().rates) {
    const name = `ال${currencyInfo(r.code)?.short || r.code}`;
    const fxAction = { label: 'حدّد السعر', route: 'settings', params: { section: 'fx' } };
    if (r.missing) {
      add(`fx-missing:${r.code}`, 'warning', '💱', `سعر ${name} مش متسجّل`,
        `حدد سعر ${name} بالجنيه عشان الحسابات تبقى مظبوطة. لحد ما تحدده بنستخدم سعر تقريبي`, fxAction, 12);
    } else if (r.stale) {
      add(`fx-stale:${r.code}`, 'info', '💱', `سعر ${name} قديم`,
        `آخر سعر مسجّل من ${days(r.ageDays)}. حدّثه عشان الأرصدة المحوّلة تبقى قريبة من الحقيقة`, fxAction, 44);
    }
  }

  // --- savings rate --------------------------------------------------------------------------
  {
    const day = Number(asOf.slice(8, 10));
    const useCurrent = day > 20;
    const key = useCurrent ? monthKey(asOf) : addMonthKey(monthKey(asOf), -1);
    const to = useCurrent ? asOf : monthEnd(key);
    const s = summarizeRange(state, monthStart(key), to);
    const target = settings.savingsTargetPct || 0;
    if (s.totalIn > 0 && target > 0) {
      const monthName = formatMonthKey(key, { digits });
      if (s.savingsRate < target) {
        const shortfall = Math.max(0, Math.round((s.totalIn * target) / 100) - s.net);
        add('savings-rate', s.net < 0 ? 'warning' : 'info', '📉', 'ادخارك أقل من هدفك',
          `وفّرت ${num(s.savingsRate)}% من دخل ${monthName} والهدف ${num(target)}%. قلّل مصاريف بحوالي ${money(shortfall)}`,
          { label: 'شوف التقارير', route: 'reports' }, s.net < 0 ? 22 : 50);
      } else {
        add('savings-rate', 'success', '🌟', 'ادخار ممتاز',
          `وفّرت ${num(s.savingsRate)}% من دخل ${monthName} (${money(s.net)}) وهدفك ${num(target)}%. كمّل كده`,
          { label: 'شوف التقارير', route: 'reports' }, 90);
      }
    }
  }

  // --- budget --------------------------------------------------------------------------------
  const over = ctx.budget().items.filter((i) => i.status === 'over')
    .sort((a, b) => (b.spent - b.budget) - (a.spent - a.budget)).slice(0, MAX_BUDGET_ALERTS);
  over.forEach((it, rank) => {
    add(`budget-over:${it.category.id}`, 'warning', '💸', `تجاوزت ميزانية ${it.category.name}`,
      `صرفت ${money(it.spent)} من ${money(it.budget)} (زيادة ${money(it.spent - it.budget)}). خفّف الصرف في الباقي من الشهر`,
      { label: 'افتح الميزانية', route: 'budget' }, 35 + rank); // worst overspend first
  });

  // --- zakat ---------------------------------------------------------------------------------
  const z = ctx.zakat();
  const hawl = z.hawl;
  const zakatOwed = z.remainingCurrent + z.unpaidRecordsTotal;
  if (hawl.status === 'due' && zakatOwed > 0) {
    const late = hawl.daysLeft < 0 ? ` (متأخرة ${days(-hawl.daysLeft)})` : '';
    add('zakat-due', 'danger', '🕌', 'زكاتك مستحقة',
      `المتبقي عليك حوالي ${money(zakatOwed)}${late}. أخرجها للمستحقين وسجّلها في التطبيق`,
      { label: 'احسب وادفع الزكاة', route: 'zakat' }, 1);
  } else {
    // zakat of a closed hawl still unpaid is owed now: never folded into the next hawl's estimate
    if (z.unpaidRecordsTotal > 0) {
      add('zakat-due', 'danger', '🕌', 'عليك زكاة متبقية',
        `فاضل ${money(z.unpaidRecordsTotal)} من زكاة حول سابق لسه ماتدفعتش. أخرجها بأسرع وقت`,
        { label: 'ادفع الزكاة', route: 'zakat' }, 2);
    }
    if (hawl.status === 'running' && hawl.daysLeft <= 30 && z.aboveNisab && z.remainingCurrent > 0) {
      add('zakat-soon', 'warning', '🕌', 'الزكاة قربت',
        `باقي ${days(hawl.daysLeft)} على حولان الحول. المبلغ التقريبي ${money(z.remainingCurrent)}، جهّزه من دلوقتي`,
        { label: 'راجع الزكاة', route: 'zakat' }, 10);
    }
  }
  if (hawl.status === 'not_set' && z.aboveNisab) {
    add('hawl-not-set', 'info', '📅', 'حدّد بداية الحول',
      `مالك عدّى النصاب (${money(z.nisab.value)}) بس لسه ماحددتش بداية الحول، حدّدها عشان نحسب موعد الزكاة`,
      { label: 'حدّد الحول', route: 'zakat' }, 40);
  }
  if (z.nisab.missingPrice && z.totals.gross > 0) {
    // the price the nisab is valued from, as nisabInfo names it («سعر جرام الذهب عيار 21» by default)
    add('metal-price-missing', 'info', '🪙', 'سعر المعادن مش مسجّل',
      `${z.nisab.priceName} مش متسجل، فمش هنعرف النصاب ولا نحسب الزكاة بدقة. أدخله من الإعدادات`,
      { label: 'أدخل السعر', route: 'settings', params: { section: 'metals' } }, 45);
  } else if (z.warnings.some((w) => w.code === 'stale_price')) {
    const stale = z.warnings.find((w) => w.code === 'stale_price');
    const upd = String(settings.metalPricesUpdatedAt || '').slice(0, 10);
    const ageDays = isValidISO(upd) ? diffDays(upd, asOf) : null;
    const metalsAction = { label: 'حدّث أسعار الذهب والفضة', route: 'settings', params: { section: 'metals' } };
    if (stale.valuationDate && isValidISO(upd)) {
      // the hawl ended on a past day: zakat takes that day's price, not today's
      add('metal-price-stale', 'info', '🪙', `محتاج سعر ${z.nisab.basis === 'silver' ? 'الفضة' : 'الذهب'} يوم الحول`,
        `الزكاة بتتحسب بسعر الجرام يوم تمام الحول (${formatDate(stale.valuationDate, { digits })})، والسعر المسجّل من ${formatDate(upd, { digits })}. سجّل سعر اليوم ده قبل ما تقفل الحول`,
        metalsAction, 46);
    } else {
      add('metal-price-stale', 'info', '🪙', 'سعر الذهب والفضة قديم',
        ageDays !== null && ageDays > 0
          ? `آخر تحديث من ${days(ageDays)}. حدّث أسعار الذهب والفضة عشان النصاب والزكاة يبقوا دقيقين`
          : 'حدّث أسعار الذهب والفضة عشان النصاب والزكاة يبقوا دقيقين',
        metalsAction, 46);
    }
  }

  // --- investments ---------------------------------------------------------------------------
  const pf = ctx.portfolio();
  for (const m of pf.maturities) {
    if (m.daysLeft > 14 || !(m.value > 0)) continue;
    const when = m.daysLeft < 0 ? `استحق ${relativeDays(m.maturityDate, asOf, { digits })}` : `بيستحق ${relativeDays(m.maturityDate, asOf, { digits })}`;
    add(`maturity:${m.holding.id}`, m.daysLeft <= 3 ? 'warning' : 'info', '⏳', `${m.holding.name} على الاستحقاق`,
      `${when} (${money(m.value, m.currency)}). قرّر تجدد ولا تسحب وتوزّع الفلوس`,
      { label: 'افتح الاستثمارات', route: 'investments', params: { holdingId: m.holding.id } }, 38);
  }
  // the same holdings as the rebalancing plan (SPEC §15.3.3): exits left out, classes outside the target never drift
  if (pf.longTerm.needsRebalance) {
    const worst = pf.longTerm.drift.filter((r) => r.inTarget !== false)
      .sort((a, b) => Math.abs(b.diffPct) - Math.abs(a.diffPct))[0];
    const detail = !worst ? 'وجّه الإضافات الجديدة للأصول الناقصة'
      : worst.diffPct > 0
        ? `${worst.label} بقت ${num(worst.currentPct)}% من محفظتك الطويلة والمستهدف ${num(worst.targetPct)}%. وجّه الإضافات لباقي الأصول`
        : `${worst.label} ${num(worst.currentPct)}% بس والمستهدف ${num(worst.targetPct)}%. وجّه الإضافات الجديدة ليها`;
    add('rebalance', 'info', '⚖️', 'محفظتك محتاجة توازن', detail, { label: 'شوف الخطة', route: 'plan' }, 55);
  }
  const nonTarget = pf.longTerm.excluded?.nonTarget || [];
  const nonTargetPct = nonTarget.reduce((s, x) => s + x.pct, 0);
  if (nonTarget.length && nonTargetPct > INVEST_DEFAULTS.rebalanceBandPct) {
    add('non-target', 'info', '🧩', 'استثمارات برا توزيعك المستهدف',
      `عندك ${nonTarget.map((x) => x.label).join(' و')} برا توزيعك المستهدف (${num(nonTargetPct)}% من محفظتك الطويلة): ميزان مش بيشتري منها ولا بيبيع، ولو عايزها جزء من خطتك ضيفها في توزيع مخصص`,
      { label: 'خصّص التوزيع', route: 'settings', params: { section: 'investing' } }, 57);
  }
  for (const it of pf.noncompliant) {
    if (!(it.value > 0)) continue;
    add(`noncompliant:${it.holding.id}`, 'danger', '⛔', `${it.holding.name} غير متوافق حسب قواعد ميزان`,
      `قيمته ${money(it.value, it.currency)}. اخرج منه في أقرب فرصة، وتخلّص من عائده المحرّم واكتفِ برأس مالك، وحوّل الفلوس لبديل حلال`,
      { label: 'افتح الاستثمارات', route: 'investments', params: { holdingId: it.holding.id } }, 3);
  }
  const pur = ctx.purification();
  if (pur.remaining > 0) {
    add('purification', 'info', '🧼', 'عندك مبلغ للتخلص منه',
      `${money(pur.remaining)} من فوائد أو عوائد غير مشروعة. وزّعها على وجوه الخير بنية التخلص مش الصدقة`,
      { label: 'افتح التطهير', route: 'zakat' }, 42);
  }
  const missingPct = pur.items.filter((it) => it.needsPct);
  if (missingPct.length) {
    const names = missingPct.slice(0, 2).map((it) => it.label).join(' و');
    add('purification-pct-missing', 'info', '🧼', 'حدّد نسبة التطهير',
      `سجّلت أرباح من ${names} ولسه ماحددتش نسبة التطهير. اعرفها من تقرير الفحص الشرعي أو الصندوق وأدخلها`,
      { label: 'افتح الاستثمارات', route: 'investments', params: { holdingId: missingPct[0].holdingId } }, 43);
  }

  // --- debts ---------------------------------------------------------------------------------
  const debts = ctx.debts();
  const overdueIds = new Set();
  for (const it of [...debts.iOwe, ...debts.owedToMe]) {
    if (!it.isOverdue) continue;
    overdueIds.add(it.debt.id);
    const mine = it.debt.direction === 'i_owe';
    add(`debt-overdue:${it.debt.id}`, mine ? 'danger' : 'warning', mine ? '❗' : '📬',
      mine ? `قسط متأخر لـ ${it.debt.person}` : `${it.debt.person} متأخر في السداد`,
      mine
        ? `متأخر عليك ${money(it.overdueAmount, it.currency)}. سدّده بأسرع وقت عشان الأمانة ماتتأخرش`
        : `متأخر عندك ${money(it.overdueAmount, it.currency)}. افتكره بلطف أو اتفق على موعد جديد`,
      { label: 'افتح الديون', route: 'debts', params: { debtId: it.debt.id } }, mine ? 4 : 18);
  }
  const dueSeen = new Set();
  for (const u of debts.upcoming) {
    if (u.overdue || overdueIds.has(u.debt.id) || dueSeen.has(u.debt.id)) continue;
    const left = diffDays(asOf, u.date);
    if (left > 7) continue;
    dueSeen.add(u.debt.id);
    const mine = u.debt.direction === 'i_owe';
    add(`debt-due:${u.debt.id}`, mine && left <= 3 ? 'warning' : 'info', mine ? '🗓️' : '📥',
      mine ? `قسط ${u.debt.person} قرّب` : `${u.debt.person} هيسدّد قريب`,
      mine
        ? `${money(u.amount, u.currency)} مستحقة ${relativeDays(u.date, asOf, { digits })}. جهّز المبلغ`
        : `${money(u.amount, u.currency)} معاد سدادها ${relativeDays(u.date, asOf, { digits })}. تابع معاه`,
      { label: 'افتح الديون', route: 'debts', params: { debtId: u.debt.id } }, mine ? 28 : 65);
  }

  // --- recurring, backup, season, habits -----------------------------------------------------
  const pending = ctx.pending();
  if (pending.length > 0) {
    const names = [...new Set(pending.map((p) => p.rule.name))].slice(0, 2).join(' و');
    add('recurring-pending', 'info', '🔁', 'عمليات متكررة مستنياك',
      `فيه ${count(pending.length, ['عملية واحدة', 'عمليتين', 'عمليات', 'عملية'])} جه معادها (${names}). راجعها وسجّلها عشان أرصدتك تبقى صح`,
      { label: 'راجع العمليات', route: 'transactions' }, 33);
  }
  {
    const txCount = (state.transactions || []).length;
    const last = String(settings.lastBackupAt || '').slice(0, 10);
    const every = settings.backupReminderDays || 14;
    if (isValidISO(last)) {
      const age = diffDays(last, asOf);
      if (age >= every) {
        add('backup', 'info', '💾', 'خد نسخة احتياطية',
          `آخر نسخة من ${days(age)}. بياناتك على جهازك بس، احفظ نسخة عشان ماتضيعش`,
          { label: 'احفظ نسخة', route: 'settings', params: { section: 'data' } }, 70);
      }
    } else if (txCount >= 20) {
      add('backup', 'info', '💾', 'خد نسخة احتياطية',
        `سجّلت ${num(txCount)} عملية ولسه ماعملتش نسخة احتياطية. بياناتك على جهازك بس، احفظ نسخة`,
        { label: 'احفظ نسخة', route: 'settings', params: { section: 'data' } }, 70);
    }
  }
  if (toHijri(asOf).month === 9) {
    add('zakat-fitr', 'info', '🌙', 'زكاة الفطر',
      'رمضان معانا. جهّز زكاة الفطر عنك وعن كل من تلزمك نفقته، وأخرجها قبل صلاة العيد',
      { label: 'عن الزكاة', route: 'zakat' }, 48);
  }
  {
    let last = null;
    for (const tx of state.transactions || []) if (tx.date <= asOf && (!last || tx.date > last)) last = tx.date;
    if (last) {
      const gap = diffDays(last, asOf);
      if (gap >= 3) {
        add('log-nudge', 'info', '✍️', 'سجّل مصاريفك',
          `آخر عملية سجّلتها من ${days(gap)}. خد دقيقة وسجّل اللي صرفته عشان الصورة تفضل دقيقة`,
          { label: 'سجّل عملية', route: 'transactions' }, 80);
      }
    }
  }

  if (!out.some((i) => i.severity !== 'success')) {
    add('all-good', 'success', '✅', 'كله تمام',
      'مفيش حاجة تقلقك دلوقتي. سيولتك ماشية صح وكل التزاماتك تحت السيطرة',
      { label: 'شوف الرئيسية', route: 'dashboard' }, 100);
  }

  out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    || a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
