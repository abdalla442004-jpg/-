// Zakat screen: hawl, nisab, the zakatable breakdown, payments, saved records and purification.
// Reads ctx.d.zakat and ctx.d.purification; closing a hawl and payments go through ctx.dispatch.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, card, badge, button, alertBox, amountText, kv, progressBar, details, emptyState,
} from '../components/widgets.js';
import { confirmDialog } from '../components/modal.js';
import { money, pct, date as fmtDate, hijri, currencyName, num } from '../format.js';
import {
  SHARIA_DISCLAIMER, ZAKAT_RATE_GREGORIAN, ZAKAT_RATE_HIJRI, NISAB_GOLD_GRAMS, NISAB_SILVER_GRAMS, ZAKAT_JEWELRY_OPTIONS,
} from '../../core/constants.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, fxStatus } from '../../core/fx.js';
import { diffDays, toHijri } from '../../core/dates.js';
import { buildZakatRecord } from '../../domain/zakat.js';
import { openZakatPayForm, openHawlForm } from '../forms/zakatForms.js';
import { openMetalPricesForm } from '../forms/investTxForm.js';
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
const METHOD = [
  `النصاب: ${NISAB_GOLD_GRAMS} جرام ذهب عيار 24 (الأصل) أو ${NISAB_SILVER_GRAMS} جرام فضة، تختار من الإعدادات. بنحسبه من سعر الجرام اللي سجلته.`,
  `المقدار: ${ZAKAT_RATE_HIJRI}% عن السنة الهجرية، و${ZAKAT_RATE_GREGORIAN}% لو بتحسب بالسنة الميلادية.`,
  'الحول: سنة كاملة من يوم ما أموالك تبلغ النصاب. الزكاة بتتحسب على أموالك في يوم تمام الحول.',
  'بتدخل في الوعاء: كل النقدية في الحسابات، والاستثمارات بقيمتها السوقية مضروبة في نسبة الزكاة، والديون المرجو سدادها لك.',
  `الحُلي الشخصي: ${ZAKAT_JEWELRY_OPTIONS.exempt.note} ${ZAKAT_JEWELRY_OPTIONS.zakatable.note}`,
  'الأسهم والصناديق: للمتاجرة بقيمتها السوقية، وللاقتناء طويل الأجل بحصتك من الأصول الزكوية للشركة (أو الأرباح الموزعة بس لو مفيش أصول زكوية)، و0% لو الشركة أو الصندوق بيخرج الزكاة عنك.',
  'العقار: اللي اشتريته بنية التجارة (إعادة البيع والربح) بقيمته السوقية كل حول حتى لو لسه ما عرضتهوش للبيع. وللسكن أو الإيجار لا زكاة في قيمته، والزكاة في الإيجار اللي وفّرته بس.',
  'الديون اللي عليك وتستحق خلال 12 شهر بتتخصم من الوعاء (حسب إعدادك)، ومعاها الأرصدة بالسالب وزكاة الحولات السابقة اللي لسه ما اتدفعتش (لو خصم الديون شغّال).',
  'فلوس التطهير (فوائد ربوية وأرباح غير مشروعة) لسه ما اتخلصتش منها: مش ملكك فمفيهاش زكاة، وبتتخصم من الوعاء دايمًا، ولازم تخرجها كاملة في وجوه الخير.',
  'النصاب بيتفحص في يوم تمام الحول: لو الصافي أقل منه مفيش زكاة عن الحول ده.',
];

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
  const actions = {
    missing_price: { label: 'سجّل السعر', onClick: () => openMetalPricesForm(ctx) },
    stale_price: { label: 'حدّث السعر', onClick: () => openMetalPricesForm(ctx) },
    hawl_not_set: { label: 'حدد بداية الحول', onClick: () => openHawlForm(ctx) },
  };
  const tones = { missing_price: 'warning', stale_price: 'warning', hawl_not_set: 'warning', below_nisab: 'info' };
  const titles = { missing_price: 'سعر المعدن ناقص', stale_price: 'السعر محتاج تحديث', hawl_not_set: 'الحول مش محدد', below_nisab: 'تحت النصاب' };
  return z.warnings.map((w) => alertBox({ tone: tones[w.code] || 'info', title: titles[w.code], message: w.message, action: actions[w.code] }));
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
  return card({
    title: 'النصاب', icon: 'scale', cls: 'zk-card',
    subtitle: n.basis === 'silver' ? 'محسوب على الفضة' : 'محسوب على الذهب عيار 24',
    actions: button('أسعار المعادن', { variant: 'soft', size: 'sm', onClick: () => openMetalPricesForm(ctx) }),
    children: h('div.stack',
      n.missingPrice
        ? alertBox({ tone: 'warning', title: 'سعر الجرام مش مسجل', message: 'من غير سعر الجرام مش هنعرف النصاب ولا الزكاة المستحقة.', action: { label: 'سجّل السعر', onClick: () => openMetalPricesForm(ctx) } })
        : null,
      h('div.kv-list',
        kv('الأساس', n.basis === 'silver' ? 'الفضة' : 'الذهب'),
        kv('الوزن', `${num(n.grams, 0)} جرام`),
        kv('سعر الجرام', n.missingPrice ? '—' : amountText(n.pricePerGram, { currency: mcur, tone: 'neutral' })),
        kv('قيمة النصاب', n.missingPrice ? '—' : amountText(n.value, { currency: base, tone: 'neutral' }))),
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
  return h('div.zk-item', { dataset: { kind: it.kind } },
    h('div.zk-item-main', h('div.zk-item-name', it.label), it.note ? h('div.zk-item-note', it.note) : null),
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
      h('span.strong', 'المتبقي: ', amountText(z.remainingCurrent, { currency: base, tone: 'neutral' }))) : null,
    canPay ? button('ادفع الزكاة', { variant: 'primary', icon: 'gift', onClick: () => openZakatPayForm(ctx, { hawlKey: z.currentHawlKey, amount: z.remainingCurrent }) }) : null,
    !z.currentHawlKey && z.aboveNisab ? h('p.small.muted', 'حدد بداية الحول الأول عشان تقدر تسجل الدفع.') : null,
    belowNisab ? h('p.small.muted', 'أموالك الزكوية تحت النصاب دلوقتي، فمفيش زكاة مقدّرة.') : null);

  return card({
    title: 'وعاء الزكاة', icon: 'coins', cls: 'zk-card zk-breakdown',
    subtitle: `القيم في يوم ${fmtDate(z.valuationDate)}`,
    children: h('div.stack',
      groups.some(Boolean) ? h('div.zk-groups', groups) : emptyState({ icon: 'wallet', title: 'مفيش فلوس تتحسب', message: 'ضيف حساباتك واستثماراتك وهنحسب الوعاء تلقائي.' }),
      multi ? h('p.small.muted.zk-fx-note', 'الفلوس بعملة تانية بتتقيّم بسعر الصرف في يوم الحول. ', h('button.zk-link', { type: 'button', onClick: () => ctx.navigate('settings', { section: 'fx' }) }, 'حدّث سعر الصرف')) : null,
      summary, dueBox),
  });
}

function recordsCard(ctx, z) {
  const base = baseCurrency(ctx.state.settings);
  if (!z.records.length) return null;
  return card({
    title: 'سجل الحولات', subtitle: 'الحولات اللي اتقفلت', icon: 'book', cls: 'zk-card',
    children: h('div.list', z.records.map(({ record, paid, remaining }) => {
      const done = remaining <= 0;
      return h('div.list-item.zk-record', { dataset: { hawl: record.hawlEnd } },
        h('div.list-main',
          h('div.list-title', `حول ${fmtDate(record.hawlEnd)}`, h('span.list-badges', badge(done ? (record.due > 0 ? 'اتسددت' : 'مفيش زكاة') : 'لسه مدفعتش كلها', done ? 'success' : 'warning'))),
          h('div.list-sub', `${hijri(record.hawlEnd)} · الصافي ${money(record.net, { currency: base })}`),
          h('div.list-sub', `المستحق ${money(record.due, { currency: base })} · اتدفع ${money(paid, { currency: base })}`)),
        h('div.list-trailing',
          remaining > 0 ? h('div.list-amount', amountText(remaining, { currency: base, tone: 'neutral' })) : null,
          remaining > 0 ? h('div.list-trailing-sub', 'المتبقي') : null,
          remaining > 0 ? button('ادفع', { variant: 'primary', size: 'sm', onClick: () => openZakatPayForm(ctx, { hawlKey: record.hawlEnd, amount: remaining }) }) : null));
    })),
  });
}

function purificationCard(ctx, pur) {
  const base = baseCurrency(ctx.state.settings);
  const remaining = pur.remainingBase ?? pur.remaining;
  const byCur = pur.byCurrency && typeof pur.byCurrency === 'object' && !Array.isArray(pur.byCurrency) ? Object.entries(pur.byCurrency) : [];
  const perCurrency = byCur.length > 1
    ? h('div.zk-percur', byCur.filter(([, v]) => Number(v && v.remaining) > 0).map(([code, v]) =>
      h('div.row.row-between.small', h('span', currencyName(code)), amountText(v.remaining, { currency: code, tone: 'neutral' })))) : null;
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
        kv('المتبقي', amountText(remaining, { currency: base, tone: 'neutral' }))) : null,
      perCurrency,
      pur.total > 0 ? h('p.small.muted', 'التطهير مش صدقة تطوعية: بتتخلص من المبلغ ده في المصالح العامة ووجوه الخير بنية التخلص منه، من غير ما تنتظر أجر الصدقة.') : null,
      remaining > 0 ? button('سجّل تطهير', {
        variant: 'primary', icon: 'gift',
        onClick: () => openTxForm(ctx, { type: 'charity', prefill: { purification: true, amount: remaining } }),
      }) : null),
  });
}

function fitrNote() {
  return alertBox({
    tone: 'gold', title: 'زكاة الفطر',
    message: 'إحنا في رمضان: زكاة الفطر واجبة على كل مسلم عن نفسه وعمّن يعوله، وتُخرج قبل صلاة العيد. مقدارها صاع من طعام أو قيمته نقدًا. وهي غير زكاة المال، وملهاش علاقة بالنصاب والحول.',
  });
}

function methodologyCard(ctx) {
  return details({
    summary: 'إزاي بنحسب الزكاة؟',
    cls: 'zk-method',
    children: h('div.stack',
      h('ul.zk-method-list', METHOD.map((t) => h('li', t))),
      h('p.small.muted', SHARIA_DISCLAIMER),
      h('div', button('اقرأ الدليل الكامل', { variant: 'ghost', size: 'sm', icon: 'book', onClick: () => ctx.navigate('learn') }))),
  });
}

// ---------------------------------------------------------------------------
// Closing the hawl
// ---------------------------------------------------------------------------

async function closeHawl(ctx) {
  const state = ctx.store.getState();
  const record = buildZakatRecord(state, ctx.today, { now: new Date().toISOString(), today: ctx.today });
  const base = baseCurrency(state.settings);
  const message = record.due > 0
    ? `هنثبّت حساب الزكاة لحول ${fmtDate(record.hawlEnd)}: صافي أموالك ${money(record.net, { currency: base })} والزكاة المستحقة ${money(record.due, { currency: base })}. وهيبدأ حول جديد من نفس التاريخ.`
    : `هنقفل حول ${fmtDate(record.hawlEnd)}. صافي أموالك ${money(record.net, { currency: base })} وده أقل من النصاب أو سعر المعدن ناقص، فمفيش زكاة مستحقة. وهيبدأ حول جديد من نفس التاريخ.`;
  const ok = await confirmDialog({ title: 'اقفل الحول', message, confirmLabel: 'اقفل الحول' });
  if (!ok) return;
  const res = ctx.dispatch({ type: 'zakat/closeHawl', record });
  if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
  ctx.toast('اتقفل الحول', { type: 'success', action: { label: 'تراجع', onClick: () => ctx.store.undo() } });
  if (record.due > 0) {
    const pay = await confirmDialog({
      title: 'تدفع الزكاة دلوقتي؟', message: `المستحق ${money(record.due, { currency: base })}. تقدر تدفعها كلها أو على دفعات.`,
      confirmLabel: 'ادفع الآن', cancelLabel: 'بعدين',
    });
    if (pay) openZakatPayForm(ctx, { hawlKey: record.hawlEnd, amount: record.due });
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
      methodologyCard(ctx));
  },
};
