// Zakat screen: hawl, nisab, the zakatable breakdown, payments, saved records and purification.
// Reads ctx.d.zakat and ctx.d.purification; closing a hawl and payments go through ctx.dispatch.
// Currencies (SPEC §13.4): totals are in the base currency, but zakat and purification are owed per currency
// (currentByCurrency, records[].byCurrency, purification byCurrency), so the screen lists what each currency owes,
// a saved hawl keeps the currency it was closed in, and a remainder converted at today's rate says so.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, card, badge, button, alertBox, amountText, kv, progressBar, details, emptyState,
} from '../components/widgets.js';
import { confirmDialog } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { money, pct, date as fmtDate, hijri, currencyName, num, digitize } from '../format.js';
import {
  SHARIA_DISCLAIMER, ZAKAT_RATE_GREGORIAN, ZAKAT_RATE_HIJRI, NISAB_GOLD_GRAMS, NISAB_GOLD_KARAT_OPTIONS, NISAB_SILVER_GRAMS,
  ZAKAT_JEWELRY_OPTIONS,
} from '../../core/constants.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { sourcesFor, sourceIdsForClaims } from '../../core/sources.js';
import { baseCurrency, fxStatus } from '../../core/fx.js';
import { diffDays, toHijri } from '../../core/dates.js';
import { buildZakatRecord, ZAKAT_SHARES_CLAIMS } from '../../domain/zakat.js';
import {
  openZakatPayForm, openHawlForm, openZakatRateForm, zakatRatesToConfirm, zakatCurrencyRows, zakatCurrencyList,
  showsCurrencies, zakatOf, purifyPrefill,
} from '../forms/zakatForms.js';
import { openMetalPricesForm, freshD, formModal } from '../forms/investTxForm.js';
import { openTxForm } from '../forms/txForm.js';
import { openHoldingForm } from '../forms/holdingForm.js';

const GROUPS = [
  { kind: 'account', title: 'النقدية والحسابات', total: 'cash', icon: 'wallet' },
  { kind: 'holding', title: 'الاستثمارات', total: 'investments', icon: 'trendingUp' },
  { kind: 'receivable', title: 'فلوس ليك عند الناس', total: 'receivables', icon: 'handshake' },
  { kind: 'deduction', title: 'بيتخصم من الوعاء', total: 'deductions', icon: 'minus', negative: true },
];
const STATUS = {
  not_set: { label: 'لسه ما اتحددش', tone: 'warning' },
  running: { label: 'الحول شغّال', tone: 'primary' },
  due: { label: 'حان موعد الزكاة', tone: 'success' },
};
/**
 * The nisab basis on the nisab card. With karat 21 the line states only the claim, whatever price it is valued from:
 * «النصاب: قيمة 85 جرام ذهب عيار 21», Dar al-Ifta's figure, with its sources beside it (fatwas 8087 and 8848,
 * ZAKAT_NISAB_CLAIMS). Pricing the 21K gram from the 24K one (fromGold24) is Mizan's own arithmetic, so it is never
 * said next to the attribution: the card's first-person note says it (SPEC §11). Karat 24 and silver are the user's
 * choice, named by nisabInfo's label, and name no one (SPEC §15.0).
 */
function nisabLine(n) {
  const sources = n.sourceIds.length ? sourceLinks(sourcesFor(n.sourceIds), { compact: true }) : null;
  const text = n.karat === 21
    ? digitize(`النصاب: قيمة ${NISAB_GOLD_GRAMS} جرام ذهب عيار 21، وده رقم دار الإفتاء المصرية.`)
    : `النصاب: ${n.label}، حسب اختيارك في الإعدادات.`;
  return h('p.zk-nisab-line', { dataset: { karat: n.karat ? String(n.karat) : '' } }, h('span', text), sources);
}

/**
 * How the zakat is computed, one line each. Built at render time: the digits follow the setting, the nisab and
 * jewelry lines name the user's choices, and the lines on the nisab and on shares carry their sources (the outside
 * bodies they name, src/core/sources.js).
 */
function methodLines(settings, nisab) {
  const jewelry = ZAKAT_JEWELRY_OPTIONS[settings.zakatJewelry] || ZAKAT_JEWELRY_OPTIONS.exempt;
  const shareSources = sourceLinks(sourcesFor(sourceIdsForClaims(ZAKAT_SHARES_CLAIMS)), { compact: true });
  // the basis in force (nisabInfo), then the choices: 85 g of 21K is Dar al-Ifta's figure, so its sources are linked
  // on this line whatever the setting; 85 g of pure gold (24K) is an option no verified page states, named for no one
  const nisabSources = sourceLinks(sourcesFor(NISAB_GOLD_KARAT_OPTIONS[21].sourceIds), { compact: true });
  const choices = digitize(`والاختيارات في الإعدادات: قيمة ${NISAB_GOLD_GRAMS} جرام ذهب عيار 21 (رقم دار الإفتاء المصرية، وده افتراض ميزان)، أو ${NISAB_GOLD_GRAMS} جرام ذهب عيار 24 (ذهب خالص)، أو ${NISAB_SILVER_GRAMS} جرام فضة.`);
  // karat 21 states only Dar al-Ifta's figure, as on the nisab line, whatever price it is valued from: this line
  // credits the figure to Dar al-Ifta and carries its sources, so the fromGold24 arithmetic (Mizan's own) is never
  // said here but only in the nisab card's first-person note (SPEC §11); karat 24 and silver take nisabInfo's label
  const now = nisab.karat === 21 ? digitize(`قيمة ${NISAB_GOLD_GRAMS} جرام ذهب عيار 21`) : nisab.label;
  return [
    [h('span', `النصاب دلوقتي: ${now}. ${choices} بنحسبه من سعر الجرام اللي سجلته، من غير مصنعية.`), nisabSources],
    `المقدار: ${pct(ZAKAT_RATE_HIJRI, 1)} عن السنة الهجرية، و${pct(ZAKAT_RATE_GREGORIAN, 3)} لو بتحسب بالسنة الميلادية.`,
    'الحول: سنة كاملة من يوم ما أموالك تبلغ النصاب. الزكاة بتتحسب على أموالك في يوم تمام الحول.',
    'بتدخل في الوعاء: كل النقدية في الحسابات، والاستثمارات بقيمتها السوقية مضروبة في نسبة الزكاة، والديون المرجو سدادها لك.',
    `الحُلي الشخصي: في زكاته خلاف معروف بين العلماء، وميزان بيحسبه حسب إعداد زكاة الحُلي (دلوقتي: ${jewelry.label}${settings.zakatJewelry === 'zakatable' ? '، حسب اختيارك' : '، وده افتراض ميزان'}).`,
    [
      // each view with its own condition (sharia:aaoifi-ss35-zakah-shares-funds, sharia:iifa-121-zakah-income-shares,
      // sharia:ifta-8767-zakah-shares): profit only when the company has no zakatable assets, or (fatwa 8767) when it is
      // not a commercial company; a commercial company's shares are zakated at market value
      h('span', `الأسهم والصناديق: للمتاجرة بقيمتها السوقية. وللاقتناء فيها رأيين: بنصيبك من الأصول الزكوية للشركة، ولو ما عندهاش أصول زكوية ففي الربح بس (أيوفي ومجمع الفقه)؛ أو لو الشركة مش تجارية (خدمية أو إنتاجية أو صناعية) ففي الربح بس، وأسهم الشركة التجارية بقيمتها السوقية (دار الإفتاء المصرية). وميزان بيبدأ بـ${pct(100, 0)} من القيمة احتياطًا، وتقدر تغيّر نسبة الزكاة في كل استثمار، و${pct(0, 0)} لو الشركة أو الصندوق بيطلّع الزكاة عنك.`),
      shareSources,
    ],
    // zakat every hawl on real estate bought for trade is Mizan's rule and a disputed one (fatwa 6851, in the item note):
    // labelled as Mizan's, saying only that scholars differ and naming no one (SPEC §11, §15.0)
    'العقار: اللي اشتريته بنية التجارة (إعادة البيع والربح) بقيمته السوقية كل حول حتى لو لسه ما عرضتهوش للبيع، ودي قاعدة ميزان، والعلماء مختلفين في زكاته قبل ما يتباع. وللسكن أو الإيجار لا زكاة في قيمته، والزكاة في الإيجار اللي وفّرته بس.',
    digitize('الديون اللي عليك وتستحق خلال 12 شهر بتتخصم من الوعاء (حسب إعدادك)، ومعاها الأرصدة بالسالب وزكاة الحولات السابقة اللي لسه ما اتدفعتش (لو خصم الديون شغّال).'),
    'فلوس التطهير (فوائد ربوية وأرباح غير مشروعة) لسه ما اتخلصتش منها: مش ملكك فمفيهاش زكاة، وبتتخصم من الوعاء دايمًا، ولازم تخرجها كاملة في وجوه الخير.',
    // a hawl that ends below the nisab lapses; a new one starts when the wealth reaches it again (SPEC §11)
    'النصاب بيتفحص في يوم تمام الحول: لو الصافي أقل منه مفيش زكاة عن الحول ده، والحول بينتهي هنا، وأول ما أموالك توصل للنصاب تاني حدّد بداية حول جديد.',
  ];
}

const WARNING_TONES = {
  missing_price: 'warning', stale_price: 'warning', hawl_not_set: 'warning', below_nisab: 'info', fx_estimated: 'warning', fx_stale: 'warning',
  no_data_before_valuation: 'warning',
};
const WARNING_TITLES = {
  missing_price: 'سعر المعدن ناقص', stale_price: 'السعر محتاج تحديث', hawl_not_set: 'الحول مش محدد', below_nisab: 'تحت النصاب',
  fx_estimated: 'سعر الصرف تقريبي', fx_stale: 'سعر الصرف قديم', no_data_before_valuation: 'الأرصدة من أول تسجيل',
};

const sens = (text) => h('span.sensitive', text);
const plural = (n) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n >= 3 && n <= 10 ? `${num(n, 0)} أيام` : `${num(n, 0)} يوم`);

function daysText(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return '';
  if (daysLeft === 0) return 'النهارده';
  if (daysLeft > 0) return `باقي ${plural(daysLeft)}`;
  return `عدّى ${plural(-daysLeft)}`;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

function warningsBox(ctx, z) {
  // A missing or old exchange rate: save the rate of the valuation date right here (the warning names that date).
  const rateAction = (w) => {
    const codes = zakatRatesToConfirm(ctx.state, z, [w]);
    return codes.length ? { label: 'سجّل سعر يوم التقييم', onClick: () => openZakatRateForm(ctx, { date: z.valuationDate, codes }) } : undefined;
  };
  const actions = {
    // the price form opens on the valuation day: the day the hawl completed, whose price the zakat is valued at
    missing_price: () => ({ label: 'سجّل السعر', onClick: () => openMetalPricesForm(ctx, { date: z.valuationDate }) }),
    stale_price: () => ({ label: 'حدّث السعر', onClick: () => openMetalPricesForm(ctx, { date: z.valuationDate }) }),
    hawl_not_set: () => ({ label: 'حدد بداية الحول', onClick: () => openHawlForm(ctx) }),
    no_data_before_valuation: () => ({ label: 'راجع الحسابات', onClick: () => ctx.navigate('accounts') }),
    fx_estimated: rateAction,
    fx_stale: rateAction,
  };
  return z.warnings.map((w) => alertBox({
    tone: WARNING_TONES[w.code] || 'info', title: WARNING_TITLES[w.code], message: w.message, action: actions[w.code] ? actions[w.code](w) : undefined,
  }));
}

function hawlCard(ctx, z) {
  const hw = z.hawl;
  const st = STATUS[hw.status] || STATUS.not_set;
  const body = [];
  if (hw.status === 'not_set') {
    body.push(h('p.muted', 'الحول هو سنة كاملة من يوم ما أموالك بلغت النصاب. حدد البداية ونحسبلك ميعاد الزكاة ونفكرك بيه.'));
    body.push(h('div', button('حدد بداية الحول', { variant: 'primary', icon: 'calendar', onClick: () => openHawlForm(ctx) })));
  } else {
    const total = Math.max(1, diffDays(hw.startDate, hw.dueDate));
    const done = Math.min(total, Math.max(0, diffDays(hw.startDate, ctx.today)));
    body.push(h('div.zk-dates',
      h('div.zk-date', h('span.muted.small', 'بداية الحول'), h('strong', fmtDate(hw.startDate)), h('span.zk-hijri', hijri(hw.startDate))),
      h('div.zk-date', h('span.muted.small', 'ميعاد الزكاة'), h('strong', fmtDate(hw.dueDate)), h('span.zk-hijri', hijri(hw.dueDate)))));
    body.push(progressBar({ value: done, max: total, tone: hw.status === 'due' ? 'success' : 'primary', label: 'تقدم الحول' }));
    body.push(h('div.row.row-between.small', h('span.strong', daysText(hw.daysLeft)), h('span.muted', `التقويم ${hw.calendar === 'gregorian' ? 'الميلادي' : 'الهجري'}`)));
    const acts = [button('تغيير بداية الحول', { variant: 'secondary', size: 'sm', icon: 'edit', onClick: () => openHawlForm(ctx) })];
    if (hw.status === 'due' && !z.records.some((r) => r.record.hawlEnd === z.currentHawlKey)) {
      acts.unshift(button('اقفل الحول', { variant: 'primary', size: 'sm', icon: 'check', onClick: () => closeHawl(ctx) }));
    }
    body.push(h('div.zk-actions', acts));
  }
  return card({
    title: 'الحول', icon: 'calendar', cls: 'zk-card zk-hawl', tone: hw.status === 'due' ? 'success' : undefined,
    actions: badge(st.label, st.tone), children: h('div.stack', body),
  });
}

function nisabCard(ctx, z) {
  const n = z.nisab;
  const s = ctx.state.settings;
  const mcur = isCurrencyCode(s.metalPricesCurrency) ? s.metalPricesCurrency : 'EGP';
  const base = baseCurrency(s);
  const silver = n.basis === 'silver';
  // with karat 21 a 24K price also serves (nisabInfo prices the 21K gram from it): the alert says so
  const or24 = n.karat === 21 ? digitize(' (أو سعر عيار 24 ونحسب منه سعر عيار 21)') : '';
  return card({
    title: 'النصاب', icon: 'scale', cls: 'zk-card zk-nisab',
    subtitle: silver ? 'محسوب على الفضة' : digitize(`محسوب على الذهب عيار ${n.karat}`),
    actions: button('أسعار الذهب والفضة', { variant: 'soft', size: 'sm', onClick: () => openMetalPricesForm(ctx) }),
    children: h('div.stack',
      nisabLine(n),
      n.missingPrice
        ? alertBox({ tone: 'warning', title: 'سعر الجرام مش مسجل', message: `سجّل ${n.priceName}${or24}: من غير سعر الجرام مش هنعرف النصاب ولا الزكاة المستحقة.`, action: { label: 'سجّل السعر', onClick: () => openMetalPricesForm(ctx, { date: z.valuationDate }) } })
        : null,
      h('div.kv-list',
        kv('الأساس', silver ? 'الفضة' : digitize(`الذهب عيار ${n.karat}`)),
        kv('الوزن', `${num(n.grams, 0)} جرام`),
        kv('سعر الجرام', n.missingPrice ? '—' : amountText(n.pricePerGram, { currency: mcur, tone: 'neutral' })),
        kv('قيمة النصاب', n.missingPrice ? '—' : amountText(n.value, { currency: base, tone: 'neutral' }))),
      // Mizan's own arithmetic, said in the first person and away from the attribution in the nisab line (SPEC §11)
      n.fromGold24 ? h('p.small.muted.zk-nisab-from24', digitize('سعر عيار 21 مش متسجل، فحسبناه من سعر عيار 24 × 21 ÷ 24. سجّل سعر جرام عيار 21 من غير مصنعية عشان النصاب يبقى بسعر السوق.')) : null,
      mcur !== base && !n.missingPrice ? h('p.small.muted', `سعر الجرام بـ${currencyName(mcur)} وبيتحوّل لـ${currencyName(base)} بسعر الصرف.`) : null),
  });
}

function itemRow(it, base) {
  const cur = isCurrencyCode(it.currency) ? it.currency : base;
  const valueBase = it.valueBase ?? it.value;
  const foreign = cur !== base;
  const partial = it.pct > 0 && it.pct < 100 && it.kind !== 'deduction';
  const subs = [];
  if (foreign) subs.push(h('span', sens(money(it.value, { currency: cur })), ' ≈ ', sens(money(valueBase, { currency: base }))));
  else if (partial) subs.push(h('span', `${pct(it.pct, 0)} من `, sens(money(it.value))));
  else if (it.kind === 'deduction' && it.pct < 100 && it.pct > 0) subs.push(h('span', `${pct(it.pct, 0)} فقط بيتخصم من `, sens(money(it.value))));
  if (foreign && partial) subs.push(h('span', ` (${pct(it.pct, 0)} بس بيدخل)`));
  // an item that cites verified claims (shares; personal jewelry and trade real estate, whose notes name who holds each
  // view) links their sources under its note (SPEC §15.0)
  const links = it.note && it.sourceIds && it.sourceIds.length ? sourceLinks(sourcesFor(it.sourceIds), { compact: true }) : null;
  return h('div.zk-item', { dataset: { kind: it.kind } },
    h('div.zk-item-main', h('div.zk-item-name', it.label), it.note ? h('div.zk-item-note', it.note) : null, links),
    h('div.zk-item-end', amountText(it.zakatable, { currency: base, tone: it.kind === 'deduction' && it.zakatable < 0 ? 'out' : 'neutral' }),
      subs.length ? h('div.zk-item-sub', subs) : null));
}

function breakdownCard(ctx, z) {
  const base = baseCurrency(ctx.state.settings);
  const t = z.totals;
  const dueNow = z.hawl.status === 'due';
  const groups = GROUPS.map((g) => {
    const rows = z.items.filter((it) => it.kind === g.kind);
    if (!rows.length) return null;
    const total = t[g.total] || 0;
    return h('div.zk-group', { dataset: { group: g.kind } },
      h('div.zk-group-head', h('span.zk-group-title', icon(g.icon, { size: 16 }), g.title),
        h('span.zk-group-total', amountText(g.negative ? -total : total, { currency: base, tone: g.negative ? 'out' : 'neutral' }))),
      h('div.zk-items', rows.map((it) => itemRow(it, base))));
  });
  const fx = ctx.d.fx || fxStatus(ctx.state, ctx.today);
  const multi = fx && fx.inUse && fx.inUse.length > 1;
  const belowNisab = !z.nisab.missingPrice && !z.aboveNisab;
  const dueLabel = dueNow ? 'الزكاة المستحقة' : 'الزكاة المقدّرة (تقديري لحد ما الحول يتم)';
  const canPay = !!z.currentHawlKey && z.remainingCurrent > 0 && (z.aboveNisab || dueNow);
  // What the current hawl owes in each currency (several currencies: the base remainder is valued at today's rate).
  const rows = zakatCurrencyRows(z.currentByCurrency, base, { code: base, due: z.due, paid: z.paidCurrent, remaining: z.remainingCurrent });
  const perCurrency = showsCurrencies(rows, base);

  const summary = h('div.zk-summary',
    kv('إجمالي الأموال الزكوية', amountText(t.gross, { currency: base, tone: 'neutral' })),
    t.deductions > 0 ? kv('بيتخصم من الوعاء', amountText(-t.deductions, { currency: base, tone: 'out' })) : null,
    kv('الصافي', amountText(t.net, { currency: base, tone: 'neutral' })),
    z.nisab.missingPrice ? kv('مقارنة بالنصاب', badge('سعر الجرام ناقص', 'warning'))
      : kv('مقارنة بالنصاب', z.aboveNisab ? badge('فوق النصاب', 'success') : badge('تحت النصاب', 'neutral')));

  const dueBox = h('div.zk-due-box', { class: z.aboveNisab ? 'is-due' : '' },
    h('div.zk-due-label', dueLabel),
    h('div.zk-due-amount', amountText(z.due, { currency: base, tone: 'neutral', big: true })),
    z.aboveNisab ? h('div.small.muted', `${pct(z.rate, 3)} من الصافي`) : null,
    z.aboveNisab || z.paidCurrent > 0 ? h('div.zk-paid-row',
      h('span', 'اتدفع: ', amountText(z.paidCurrent, { currency: base, tone: 'neutral' })),
      h('span.strong', perCurrency ? 'المتبقي بسعر النهارده: ' : 'المتبقي: ', amountText(z.remainingCurrent, { currency: base, tone: 'neutral' }))) : null,
    perCurrency ? zakatCurrencyList(rows) : null,
    canPay ? button('ادفع الزكاة', { variant: 'primary', icon: 'gift', onClick: () => openZakatPayForm(ctx, { hawlKey: z.currentHawlKey }) }) : null,
    !z.currentHawlKey && z.aboveNisab ? h('p.small.muted', 'حدد بداية الحول الأول عشان تقدر تسجل الدفع.') : null,
    belowNisab ? h('p.small.muted', 'أموالك الزكوية تحت النصاب دلوقتي، فمفيش زكاة مقدّرة.') : null);

  return card({
    title: 'وعاء الزكاة', icon: 'coins', cls: 'zk-card zk-breakdown',
    // balances read on another day than the valuation (nothing recorded on or before it): both days are named
    subtitle: z.wealthDate && z.wealthDate !== z.valuationDate
      ? `القيم في يوم ${fmtDate(z.valuationDate)}، والأرصدة بتاريخ ${fmtDate(z.wealthDate)}`
      : `القيم في يوم ${fmtDate(z.valuationDate)}`,
    children: h('div.stack',
      groups.some(Boolean) ? h('div.zk-groups', groups) : emptyState({ icon: 'wallet', title: 'مفيش فلوس تتحسب', message: 'ضيف حساباتك واستثماراتك وهنحسب الوعاء تلقائي.' }),
      multi ? h('p.small.muted.zk-fx-note', 'الفلوس بعملة تانية بتتقيّم بسعر الصرف في يوم الحول. ', h('button.zk-link', { type: 'button', onClick: () => ctx.navigate('settings', { section: 'fx' }) }, 'حدّث سعر الصرف')) : null,
      summary, dueBox),
  });
}

/**
 * One saved hawl. Its figures are in the currency it was closed in (r.currency), which stays even after the base
 * currency changes; what each currency still owes is listed when the zakat is owed in several currencies (or in one
 * that is not the record's), with the total remainder in the base currency at today's rate.
 */
function recordRow(ctx, r, base) {
  const { record } = r;
  const cur = isCurrencyCode(r.currency) ? r.currency : (isCurrencyCode(record.currency) ? record.currency : base);
  const remainingBase = Number.isFinite(r.remainingBase) ? r.remainingBase : r.remaining;
  const rows = zakatCurrencyRows(r.byCurrency, base, { code: cur, due: record.due, paid: r.paid, remaining: r.remaining, remainingBase });
  const owing = rows.filter((x) => x.remaining > 0);
  const done = owing.length === 0;
  const listed = showsCurrencies(rows, cur);
  let trailing = null;
  if (owing.length === 1) {
    const o = owing[0];
    trailing = [
      h('div.list-amount', amountText(o.remaining, { currency: o.code, tone: 'neutral' })),
      h('div.list-trailing-sub', 'المتبقي'),
      o.code !== base ? h('div.list-trailing-sub', '≈ ', sens(money(o.remainingBase, { currency: base }))) : null,
    ];
  } else if (owing.length > 1) {
    trailing = [
      h('div.list-amount', amountText(remainingBase, { currency: base, tone: 'neutral' })),
      h('div.list-trailing-sub', 'المتبقي بسعر النهارده'),
    ];
  }
  const label = done ? (record.due > 0 ? 'اتسددت' : 'مفيش زكاة') : 'لسه مدفعتش كلها';
  return h('div.list-item.zk-record', { dataset: { hawl: record.hawlEnd } },
    h('div.list-main',
      h('div.list-title', `حول ${fmtDate(record.hawlEnd)}`, h('span.list-badges', badge(label, done ? 'success' : 'warning'))),
      h('div.list-sub', `${hijri(record.hawlEnd)} · الصافي `, sens(money(record.net, { currency: cur }))),
      listed
        ? h('div.list-sub', 'المستحق ', sens(money(record.due, { currency: cur })))
        : h('div.list-sub', 'المستحق ', sens(money(record.due, { currency: cur })), ' · اتدفع ', sens(money(r.paid, { currency: cur })))),
    h('div.list-trailing',
      trailing,
      done ? null : button('ادفع', { variant: 'primary', size: 'sm', onClick: () => openZakatPayForm(ctx, { hawlKey: record.hawlEnd }) })),
    // full width under the row, so each currency's line has room on a phone
    listed ? zakatCurrencyList(rows) : null);
}

function recordsCard(ctx, z) {
  const base = baseCurrency(ctx.state.settings);
  if (!z.records.length) return null;
  return card({
    title: 'سجل الحولات', subtitle: 'الحولات اللي اتقفلت', icon: 'book', cls: 'zk-card',
    children: h('div.list', z.records.map((r) => recordRow(ctx, r, base))),
  });
}

/** "تطهير الجنيه", "تطهير الريال". */
const purifyOf = (code) => zakatOf(code).replace('زكاة', 'تطهير');

/**
 * What is left to give away per currency it is owed in ([{ code, remaining }], base currency first). A disposal
 * settles its own currency first, so each currency gets its own button, prefilled with an account in that currency
 * and its exact remainder (see purifyPrefill).
 */
function purifyOwed(pur, base) {
  const by = pur.byCurrency && typeof pur.byCurrency === 'object' && !Array.isArray(pur.byCurrency) ? pur.byCurrency : null;
  if (!by) {
    const left = pur.remainingBase ?? pur.remaining;
    return left > 0 ? [{ code: base, remaining: left }] : [];
  }
  const order = [base, ...Object.keys(by).filter((c) => c !== base)];
  return order.filter((c) => by[c] && Number(by[c].remaining) > 0).map((code) => ({ code, remaining: by[code].remaining }));
}

function purificationCard(ctx, pur) {
  const base = baseCurrency(ctx.state.settings);
  const remaining = pur.remainingBase ?? pur.remaining;
  const owed = purifyOwed(pur, base);
  const several = owed.length > 1;
  const record = (code) => openTxForm(ctx, { type: 'charity', prefill: purifyPrefill(ctx, pur, code) });
  const perCurrency = several || (owed.length === 1 && owed[0].code !== base)
    ? h('div.zk-percur.zk-curs', owed.map((o) => h('div.zk-cur', { class: several ? 'zk-cur-act' : '', dataset: { currency: o.code } },
      h('div.zk-cur-head',
        h('span.zk-cur-name', purifyOf(o.code)),
        h('span.zk-cur-left', h('span.zk-cur-left-label', 'متبقي'), amountText(o.remaining, { currency: o.code, tone: 'neutral' }))),
      several ? button('سجّل', { variant: 'soft', size: 'sm', ariaLabel: `سجّل ${purifyOf(o.code)}`, onClick: () => record(o.code) }) : null)))
    : null;
  const rows = pur.items.map((it) => {
    const unknown = it.needsPct || it.pct === null || it.pct === undefined;
    const holding = unknown && it.holdingId ? (ctx.state.holdings || []).find((x) => x.id === it.holdingId) : null;
    return h('div.zk-item', { dataset: { kind: it.kind, ...(unknown ? { needsPct: 'true' } : {}) } },
      h('div.zk-item-main', h('div.zk-item-name', it.label), it.note ? h('div.zk-item-note', it.note) : null,
        unknown ? h('div.zk-item-note.strong', 'نسبة التطهير غير معروفة') : null,
        unknown && holding ? button('حدّد النسبة', { variant: 'soft', size: 'sm', icon: 'edit', onClick: () => openHoldingForm(ctx, { holding }) }) : null),
      unknown ? null : h('div.zk-item-end', amountText(it.amount, { currency: it.currency || base, tone: 'neutral' }),
        it.pct < 100 ? h('div.zk-item-sub', `${pct(it.pct, 1)} من `, sens(money(it.base, { currency: it.currency || base }))) : null));
  });
  return card({
    title: 'التطهير', subtitle: 'فوائد ربوية وجزء الأرباح غير المشروع', icon: 'shield', cls: 'zk-card zk-purify',
    children: h('div.stack',
      pur.items.length
        ? h('div.zk-items', rows)
        : emptyState({ icon: 'shield', title: 'مفيش حاجة تتطهر', message: 'لو دخلك فوائد من بنك تقليدي أو أرباح من أسهم فيها جزء غير مشروع هتظهر هنا.' }),
      pur.total > 0 ? h('div.zk-summary',
        kv('إجمالي المطلوب', amountText(pur.total, { currency: base, tone: 'neutral' })),
        kv('اللي اتخلصت منه', amountText(pur.paid, { currency: base, tone: 'neutral' })),
        kv(perCurrency ? 'المتبقي بسعر النهارده' : 'المتبقي', amountText(remaining, { currency: base, tone: 'neutral' }))) : null,
      perCurrency,
      pur.total > 0 ? h('p.small.muted', 'التطهير مش صدقة تطوعية: بتتخلص من المبلغ ده في المصالح العامة ووجوه الخير بنية التخلص منه، من غير ما تنتظر أجر الصدقة.') : null,
      // One currency owed: one button, prefilled with an account in that currency and the exact amount. Several: each
      // row above has its own button, since each currency is given away from its own money.
      owed.length === 1 ? button('سجّل تطهير', { variant: 'primary', icon: 'gift', onClick: () => record(owed[0].code) }) : null),
  });
}

// The registry holds no claim on zakat al-fitr: the note gives the reminder (SPEC §6.12: for yourself and everyone you
// support, before the Eid prayer), says only that scholars differ on the conditions of its obligation and on food or
// money, and sends the user to an official body or a trusted scholar. No view is stated as settled.
function fitrNote() {
  return alertBox({
    tone: 'gold', title: 'زكاة الفطر',
    message: 'إحنا في رمضان: زكاة الفطر بتطلع عن نفسك وعن اللي بتصرف عليهم قبل صلاة العيد. والعلماء مختلفين في شروط وجوبها وفي إخراجها أكل أو فلوس، فاسأل عن مقدارها للسنة دي جهة رسمية أو عالم تثق فيه. ودي غير زكاة المال اللي بيحسبها ميزان.',
  });
}

function methodologyCard(ctx, z) {
  return details({
    summary: 'إزاي بنحسب الزكاة؟',
    cls: 'zk-method',
    children: h('div.stack',
      h('ul.zk-method-list', methodLines(ctx.state.settings, z.nisab).map((t) => h('li', t))),
      h('p.small.muted', SHARIA_DISCLAIMER),
      h('div', button('اقرأ الدليل الكامل', { variant: 'ghost', size: 'sm', icon: 'book', onClick: () => ctx.navigate('learn') }))),
  });
}

// ---------------------------------------------------------------------------
// Closing the hawl
// ---------------------------------------------------------------------------

/**
 * Money in another currency is valued at the rate of the hawl's valuation date. When the estimate has no rate for
 * that day (an old or a made-up one), ask for it before the hawl is closed. Resolves false when the user backs out.
 */
function confirmValuationRates(ctx) {
  const z = freshD(ctx).zakat;
  const codes = zakatRatesToConfirm(ctx.store.getState(), z);
  if (!codes.length) return Promise.resolve(true);
  return new Promise((resolve) => {
    openZakatRateForm(ctx, { date: z.valuationDate, codes, skippable: true, onDone: (how) => resolve(how !== 'cancelled') });
  });
}

/** What a closed hawl owes per currency, as text: ["2,500 ج.م زكاة الجنيه", "250 ر.س زكاة الريال"] (base currency first). */
function duesByCurrencyText(record, base) {
  const by = record.dueByCurrency && typeof record.dueByCurrency === 'object' ? record.dueByCurrency : {};
  const order = [base, ...Object.keys(by).filter((c) => c !== base)];
  return order.filter((c) => isCurrencyCode(c) && by[c] > 0).map((c) => `${money(by[c], { currency: c })} ${zakatOf(c)}`);
}

/** Warnings that make the figures of a close doubtful: the metal price or the balances are not of the hawl's day. */
const CLOSE_CHECKS = ['no_data_before_valuation', 'stale_price'];

/** The reminder under the close confirmation for the checks found (a closed hawl is not reopened). */
function closeCheckTail(codes) {
  const price = codes.includes('stale_price');
  const balances = codes.includes('no_data_before_valuation');
  if (price && balances) return 'تنبيه: سعر المعدن أو الأرصدة المستخدمة مش من يوم تمام الحول. راجعهم قبل ما تقفل لأن الحول مش بيتفتح تاني بعد القفل.';
  if (price) return 'تنبيه: سعر المعدن المستخدم مش من يوم تمام الحول. راجعه قبل ما تقفل لأن الحول مش بيتفتح تاني بعد القفل.';
  return 'تنبيه: الأرصدة المستخدمة مش من يوم تمام الحول. راجعها قبل ما تقفل لأن الحول مش بيتفتح تاني بعد القفل.';
}

/**
 * Closing needs the nisab: without a metal price it is unknown (zakat/closeHawl refuses then), so say why and offer
 * to record the price, for the day the hawl completed, instead of a confirmation that would fail.
 */
function askForMetalPrice(ctx, valuationDate) {
  const body = h('div.stack',
    alertBox({
      tone: 'warning', title: 'سعر المعدن ناقص',
      message: 'أدخل سعر الذهب أو الفضة الأول: من غير السعر مش هنعرف أموالك بلغت النصاب ولا لأ، ولا الزكاة المستحقة.',
    }),
    h('div', button('سجّل السعر', { variant: 'primary', icon: 'coins', onClick: () => { modal.close(); openMetalPricesForm(ctx, { date: valuationDate }); } })));
  const modal = formModal({ title: 'اقفل الحول', form: h('form', body), noSubmit: true, size: 'sm' });
  return modal;
}

async function closeHawl(ctx) {
  const z0 = freshD(ctx).zakat;
  if (z0.nisab.missingPrice || !(z0.nisab.value > 0)) { askForMetalPrice(ctx, z0.valuationDate); return; }
  if (!(await confirmValuationRates(ctx))) return;
  const state = ctx.store.getState();
  const z = freshD(ctx).zakat; // after the rates step: the warnings below are those of the figures being saved
  const record = buildZakatRecord(state, ctx.today, { now: new Date().toISOString(), today: ctx.today });
  if (!(record.nisab > 0)) { askForMetalPrice(ctx, z.valuationDate); return; }
  const base = isCurrencyCode(record.currency) ? record.currency : baseCurrency(state.settings);
  const parts = duesByCurrencyText(record, base);
  const several = parts.length > 1;
  const dueText = several ? `${money(record.due, { currency: base })} (${parts.join(' و')})` : money(record.due, { currency: base });
  const net = money(record.net, { currency: base });
  // below the nisab the hawl ends (zakat/closeHawl leaves no next hawl): a new one starts once the nisab is reached
  const text = record.net < record.nisab
    ? `هنقفل حول ${fmtDate(record.hawlEnd)}. صافي أموالك ${net} وده أقل من النصاب (${money(record.nisab, { currency: base })})، فمفيش زكاة عن الحول ده. والحول بينتهي هنا: أول ما أموالك توصل للنصاب تاني، حدّد بداية حول جديد من صفحة الزكاة.`
    : `هنثبّت حساب الزكاة لحول ${fmtDate(record.hawlEnd)}: صافي أموالك ${net} والزكاة المستحقة ${dueText}. وهيبدأ حول جديد من نفس التاريخ.`;
  // a price or balances not of the hawl's day: their warnings first, and a reminder that a close is final
  const checks = (z.warnings || []).filter((w) => CLOSE_CHECKS.includes(w.code));
  const message = checks.length
    ? [
      ...checks.map((w) => h('span.zk-confirm-warn', { dataset: { code: w.code } }, h('strong', WARNING_TITLES[w.code]), ' ', w.message)),
      h('span.zk-confirm-text', text),
      h('span.zk-confirm-tail', closeCheckTail(checks.map((w) => w.code))),
    ]
    : text;
  const ok = await confirmDialog({ title: 'اقفل الحول', message, confirmLabel: 'اقفل الحول' });
  if (!ok) return;
  const res = ctx.dispatch({ type: 'zakat/closeHawl', record });
  if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
  // right after the dispatch: undoes the close only while nothing else changed (a payment made since stays)
  ctx.toast('اتقفل الحول', { type: 'success', action: undoAction(ctx.store) });
  if (record.due > 0) {
    const pay = await confirmDialog({
      title: 'تدفع الزكاة دلوقتي؟',
      message: several
        ? `المستحق ${parts.join(' و')}. كل عملة تتدفع من حساب بنفس العملة، أو من أي حساب بسعر الصرف. تقدر تدفعها كلها أو على دفعات.`
        : `المستحق ${dueText}. تقدر تدفعها كلها أو على دفعات.`,
      confirmLabel: 'ادفع الآن', cancelLabel: 'بعدين',
    });
    // The form prefills what each currency owes from an account in that currency.
    if (pay) openZakatPayForm(ctx, { hawlKey: record.hawlEnd });
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'zakat',
  title: 'الزكاة',
  icon: 'gift',
  render(ctx) {
    const z = ctx.d.zakat;
    const pur = ctx.d.purification;
    const ramadan = toHijri(ctx.today).month === 9;
    return h('div.page.zk-page',
      pageHeader({
        title: 'الزكاة والتطهير',
        subtitle: 'حساب تقديري على أساس المعايير الشرعية، راجع عالمًا موثوقًا في حالتك',
      }),
      ramadan ? fitrNote() : null,
      ...warningsBox(ctx, z),
      h('div.grid-2.zk-top', hawlCard(ctx, z), nisabCard(ctx, z)),
      breakdownCard(ctx, z),
      recordsCard(ctx, z),
      purificationCard(ctx, pur),
      methodologyCard(ctx, z));
  },
};
