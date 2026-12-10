// الرئيسية: net worth, this month, the liquidity meter, idle money, insights, what is coming up,
// goals, zakat and (with more than one currency) money by currency.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, card, badge, button, emptyState, alertBox, progressBar, amountText, details,
} from '../components/widgets.js';
import { sparkline } from '../components/charts.js';
import {
  money, pct, num, date as fmtDate, hijri, relative, monthLabel, digitize, currencyName, currencySymbol,
} from '../format.js';
import { DEFAULT_SETTINGS, TX_TYPES } from '../../core/constants.js';
import { isValidISO, monthKey } from '../../core/dates.js';
import { FX_PIVOT, isCurrencyCode } from '../../core/currencies.js';
import {
  baseCurrency, convert, crossRate, currenciesInUse, fxStatus,
} from '../../core/fx.js';
import { netWorthSeries } from '../../domain/reports.js';
import { getAdvice, pickDashboardAdvice } from '../../domain/advice.js';
import {
  sensitiveText, obligationLabels, emergencyShown, monthsText,
} from './plan.js';
import { undoAction } from '../components/toast.js';
import { openAccountForm } from '../forms/accountForm.js';
import { openTxForm } from '../forms/txForm.js';
import { openMetalPricesForm } from '../forms/investTxForm.js';
import { openHawlForm, openZakatPayForm } from '../forms/zakatForms.js';
import { openSmartEntry } from '../forms/smartEntryForm.js';

const SEVERITY_TONE = { danger: 'danger', warning: 'warning', info: 'info', success: 'success' };
const KIND_ICON = { debt: 'handshake', zakat: 'moon', recurring: 'repeat', purification: 'shield' };
const MAX_INSIGHTS = 5;

const baseOf = (ctx) => baseCurrency(ctx.state.settings);
const curOf = (ctx, x) => (isCurrencyCode(x?.currency) ? x.currency : baseOf(ctx));
const safe = (n) => (Number.isFinite(Number(n)) && Math.abs(Number(n)) >= 0.5 ? Math.round(Number(n)) : 0);

const seriesCache = new WeakMap();
function seriesFor(state, today) {
  let byDate = seriesCache.get(state);
  if (!byDate) { byDate = new Map(); seriesCache.set(state, byDate); }
  if (!byDate.has(today)) byDate.set(today, netWorthSeries(state, today, 12));
  return byDate.get(today);
}

/** Money inside a sentence or an equation: blurs with "إخفاء المبالغ" (body.hide-amounts .sensitive). */
const sens = (text) => h('span.sensitive', text);
const sm = (minor, opts) => sens(money(minor, opts));
/** A cross rate for a label: "14.33" (a riyal in pounds), "0.0698" (a pound in riyals). */
const rateNum = (rate) => num(rate, rate < 1 ? 4 : 2);

const how = (summary, ...lines) => details({ summary, cls: 'dashboard-how', children: h('div.dashboard-formula', lines) });
/** An equation line: strings for the words and operators, sm(...) for the amounts. */
const eq = (...parts) => h('p.dashboard-eq', parts);

// ---------------------------------------------------------------------------------------------
// Quick actions and the fresh-state checklist
// ---------------------------------------------------------------------------------------------

function quickActions(ctx) {
  const tile = (label, iconName, onClick, extraCls) => h('button.dashboard-quick-item', {
    type: 'button', onClick, class: extraCls, dataset: { quick: label },
  }, h('span.dashboard-quick-icon', icon(iconName, { size: 22 })), h('span', label));
  const items = [
    tile('مصروف', 'arrowDown', () => openTxForm(ctx, { type: 'expense', prefill: { type: 'expense' } })),
    tile('دخل', 'arrowUp', () => openTxForm(ctx, { type: 'income', prefill: { type: 'income' } })),
    tile('تحويل', 'transfer', () => openTxForm(ctx, { type: 'transfer', prefill: { type: 'transfer' } })),
  ];
  if (ctx.claude && ctx.claude.sample) {
    items.push(tile('اكتبها بكلامك', 'sparkles', () => openSmartEntry(ctx), 'is-claude'));
    items.push(tile('اسأل ميزان', 'sparkles', () => ctx.navigate('assistant'), 'is-claude'));
  }
  return h('nav.dashboard-quick', { ariaLabel: 'إجراءات سريعة' }, items);
}

function checklistItems(ctx) {
  const { state } = ctx;
  const s = state.settings || {};
  const hasMetal = Object.values(s.metalPrices || {}).some((v) => Number(v) > 0);
  return [
    {
      id: 'accounts', done: state.accounts.some((a) => !a.archived), label: 'ضيف حساباتك وأرصدتها',
      hint: 'كاش، بنك، محفظة… اللي معاك فعلًا.', action: 'ضيف حساب', run: () => openAccountForm(ctx),
    },
    {
      id: 'estimate', done: Number(s.estimatedMonthlyIncome) > 0 || Number(s.estimatedMonthlyExpenses) > 0, label: 'اكتب دخلك ومصاريفك التقريبية',
      hint: 'بنحتاجها نعرف كام لازم يفضل سائل عندك.', action: 'اكتبها', run: () => ctx.navigate('settings', { section: 'income' }),
    },
    {
      id: 'tx', done: state.transactions.length > 0, label: 'سجّل أول عملية',
      hint: 'مصروف النهارده كفاية للبداية.', action: 'سجّل عملية', run: () => openTxForm(ctx),
    },
    {
      id: 'metals', done: hasMetal, label: 'سجّل سعر الذهب والفضة',
      hint: 'علشان النصاب والزكاة يتحسبوا صح.', action: 'سجّل الأسعار', run: () => openMetalPricesForm(ctx),
    },
    {
      id: 'hawl', done: !!s.hawlStartDate, label: 'حدّد بداية الحول',
      hint: 'تاريخ ما مالك بلغ النصاب، علشان نعرف ميعاد زكاتك.', action: 'حدّد الحول', run: () => openHawlForm(ctx),
    },
  ];
}

function checklistCard(ctx, items, fresh) {
  const doneCount = items.filter((i) => i.done).length;
  return card({
    cls: 'dashboard-checklist',
    tone: fresh ? 'primary' : undefined,
    title: fresh ? 'يلا نبدأ، خمس خطوات بسيطة' : 'كمّل إعداد ميزان',
    subtitle: `${digitize(String(doneCount))} من ${digitize(String(items.length))} خلصوا`,
    icon: 'check',
    children: h('div.stack',
      progressBar({ value: doneCount, max: items.length, tone: 'success', label: 'تقدم الإعداد' }),
      h('ul.dashboard-steps', items.map((it) => h('li.dashboard-step', { class: it.done ? 'is-done' : '', dataset: { step: it.id } },
        h('span.dashboard-step-mark', it.done ? icon('check', { size: 16 }) : null),
        h('div.dashboard-step-text', h('strong', it.label), h('span.muted.small', it.hint)),
        it.done ? null : button(it.action, { variant: fresh ? 'secondary' : 'soft', size: 'sm', onClick: it.run }))))),
  });
}

// ---------------------------------------------------------------------------------------------
// Net worth and this month
// ---------------------------------------------------------------------------------------------

function netWorthCard(ctx) {
  const nw = ctx.d.netWorth;
  const base = baseOf(ctx);
  const series = seriesFor(ctx.state, ctx.today);
  // A month that ended before anything was recorded has no net worth (its 0 means "not tracked yet"): no change is
  // measured against it, and the sparkline starts at the first tracked month.
  const tracked = series.filter((p) => p.hasData !== false);
  const values = tracked.map((p) => p.netWorth);
  const prevRow = series.length >= 2 ? series[series.length - 2] : null;
  const prev = prevRow && prevRow.hasData !== false ? prevRow.netWorth : null;
  const delta = prev === null ? null : safe(nw.total - prev);
  const span = tracked.length >= 12 || tracked.length === 0 ? 'آخر 12 شهر'
    : tracked.length === 1 ? 'الشهر ده' : `آخر ${monthsText(ctx.state.settings, tracked.length)}`;
  const parts = [
    { id: 'cash', label: 'السيولة', value: nw.cash },
    { id: 'investments', label: 'الاستثمارات', value: nw.investments },
    { id: 'receivables', label: 'ليك عند الناس', value: nw.receivables },
    { id: 'liabilities', label: 'عليك للناس', value: Math.abs(nw.liabilities), out: true },
  ];
  return card({
    cls: 'dashboard-networth',
    title: 'صافي ثروتك',
    subtitle: `بـ${currencyName(base)}`,
    icon: 'layers',
    children: h('div.stack',
      h('div.dashboard-nw-top',
        h('div.dashboard-nw-total', amountText(nw.total, { tone: 'neutral', big: true }),
          delta !== null && delta !== 0
            ? h('span.dashboard-delta', { class: delta > 0 ? 'is-up' : 'is-down' },
              icon(delta > 0 ? 'arrowUp' : 'arrowDown', { size: 14 }),
              h('span', `${delta > 0 ? 'زاد' : 'نقص'} `, sm(Math.abs(delta)), ' عن الشهر اللي فات'))
            : null),
        h('div.dashboard-spark', sparkline({ values, width: 150, height: 48, label: `صافي ثروتك ${span}` }),
          h('span.muted.small', span))),
      h('div.dashboard-parts', parts.map((p) => h('div.dashboard-part', { dataset: { part: p.id } },
        h('span.muted.small', p.label),
        amountText(p.value, { tone: p.out && p.value !== 0 ? 'out' : 'neutral' })))),
      how('إزاي اتحسبت؟',
        h('p', 'صافي الثروة = السيولة + الاستثمارات + اللي ليك عند الناس − اللي عليك للناس.'),
        eq(sm(nw.cash), ' + ', sm(nw.investments), ' + ', sm(nw.receivables), ' − ', sm(Math.abs(nw.liabilities)), ' = ', sm(nw.total)),
        h('p.muted.small', 'كل العملات بتتحوّل للعملة الأساسية بسعر الصرف المسجّل.'))),
  });
}

function monthCard(ctx) {
  const m = ctx.d.month;
  const target = Number(ctx.state.settings?.savingsTargetPct ?? DEFAULT_SETTINGS.savingsTargetPct) || 0;
  const hasIncome = m.totalIn > 0;
  const rate = m.savingsRate;
  const tone = rate >= target && hasIncome ? 'success' : rate > 0 ? 'warning' : 'danger';
  return card({
    cls: 'dashboard-month',
    title: `الشهر ده: ${monthLabel(monthKey(ctx.today))}`,
    icon: 'calendar',
    actions: button('المعاملات', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('transactions') }),
    children: h('div.stack',
      h('div.dashboard-month-grid',
        h('div', h('span.muted.small', 'الدخل'), amountText(m.totalIn, { tone: 'in' })),
        h('div', h('span.muted.small', 'المصروفات'), amountText(m.expenses, { tone: 'neutral' }),
          m.giving > 0 ? h('span.muted.small', '+ عطاء ', sm(m.giving)) : null),
        h('div', h('span.muted.small', 'الصافي'), amountText(m.net, { tone: 'auto', signed: true }))),
      hasIncome
        ? h('div.dashboard-savings',
          h('div.row-between', h('span', 'نسبة الادخار'), h('strong', pct(Math.max(0, rate), 0))),
          progressBar({ value: Math.max(0, rate), max: target > 0 ? target : 20, tone, label: 'نسبة الادخار مقابل الهدف' }),
          h('p.muted.small', target > 0
            ? (rate >= target ? `وصلت لهدفك (${pct(target, 0)}). كمّل كده.` : `هدفك ${pct(target, 0)}. فاضل ${pct(Math.max(0, target - rate), 0)} تقريبًا.`)
            : 'ماحددتش هدف ادخار. تقدر تحدده من الإعدادات.'))
        : h('p.muted.small', 'لسه مفيش دخل متسجّل الشهر ده، فمش هنقدر نحسب نسبة الادخار.'),
      how('إزاي اتحسبت؟',
        h('p', 'الصافي = الدخل − (المصروفات + الزكاة والصدقات). نسبة الادخار = الصافي ÷ الدخل.'),
        eq(sm(m.totalIn), ' − ', sm(m.totalOut), ' = ', sm(m.net)),
        hasIncome ? eq(sm(m.net), ' ÷ ', sm(m.totalIn), ` = ${pct(rate, 1)}`) : null)),
  });
}

// ---------------------------------------------------------------------------------------------
// Liquidity meter and idle money
// ---------------------------------------------------------------------------------------------

function liquidityMeter(ctx) {
  const liq = ctx.d.liquidity;
  const op = liq.operating;
  const avail = op.available;
  const opsSeg = Math.min(avail, op.target);
  const oblSeg = Math.min(liq.obligations.total, Math.max(0, avail - opsSeg));
  const idleSeg = liq.idle.amount;
  const em = liq.emergency;
  const defSeg = liq.deficit;
  const emShown = emergencyShown(ctx, em);
  const emStatus = emShown.status === 'complete' ? { t: 'مكتمل', tone: 'success' } : emShown.status === 'none' ? { t: 'لسه مفيش', tone: 'danger' } : { t: 'بيتبني', tone: 'warning' };
  const nObl = liq.obligations.items.length;
  const segs = [
    {
      id: 'ops', label: 'تشغيل', value: opsSeg, color: 'var(--primary)',
      sub: ['من ', sm(op.target), ' مطلوبة'],
      status: avail >= op.target ? { t: 'مغطّى', tone: 'success' } : { t: 'ناقص', tone: 'danger' },
    },
    {
      id: 'obligations', label: 'التزامات قريبة', value: oblSeg, color: 'var(--info)',
      sub: nObl ? [`${digitize(String(nObl))} خلال 30 يوم · إجماليها `, sm(liq.obligations.total)] : 'مفيش التزامات خلال 30 يوم',
      status: nObl ? (oblSeg >= liq.obligations.total ? { t: 'محجوزة', tone: 'success' } : { t: 'ناقصة', tone: 'danger' }) : null,
    },
    {
      id: 'emergency', label: 'صندوق الطوارئ', value: em.current, color: 'var(--success)',
      sub: em.target > 0 ? ['من ', sm(em.target), ` · يغطي ${monthsText(ctx.state.settings, em.coverageMonths)}`] : 'هيتحدد لما نعرف مصاريفك',
      status: emStatus,
    },
    {
      id: 'idle', label: 'فلوس مركونة', value: idleSeg, color: 'var(--gold)',
      sub: idleSeg > 0 ? 'من غير شغل' : 'مفيش فلوس واقفة',
      status: idleSeg > 0 ? { t: 'وزّعها', tone: 'warning' } : { t: 'شغالة', tone: 'success' },
    },
  ];
  if (defSeg > 0) {
    segs.push({
      id: 'deficit', label: 'عجز', value: defSeg, color: 'var(--danger)',
      sub: 'ناقص عن اللي محتاجه', status: { t: 'خطر', tone: 'danger' }, danger: true,
    });
  }
  const total = segs.reduce((s, x) => s + x.value, 0);
  const summary = segs.map((s) => `${s.label} ${money(s.value)}`).join('، ');
  const hidden = !!ctx.state.settings?.hideAmounts; // a native tooltip cannot blur: leave the amount out of it
  return card({
    cls: 'dashboard-liq',
    tone: defSeg > 0 ? 'danger' : undefined,
    title: 'ميزان السيولة',
    subtitle: 'فلوسك السايلة موزّعة على إيه',
    icon: 'scale',
    actions: button('التفاصيل', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('plan') }),
    children: total > 0 || liq.needsEstimate
      ? h('div.stack',
        total > 0 ? h('div.dashboard-meter', { role: 'img', attrs: { 'aria-label': summary } },
          segs.filter((s) => s.value > 0).map((s) => h('span.dashboard-seg', {
            class: s.danger ? 'is-danger' : '', dataset: { seg: s.id }, title: hidden ? s.label : `${s.label}: ${money(s.value)}`,
            style: { flexGrow: String(s.value), background: s.color },
          }))) : null,
        h('ul.dashboard-legend', segs.map((s) => h('li.dashboard-legend-item', { dataset: { legend: s.id } },
          h('span.dashboard-dot', { style: { background: s.color } }),
          h('div.dashboard-legend-main', h('span.dashboard-legend-label', s.label), h('span.muted.small', s.sub)),
          h('div.dashboard-legend-end', amountText(s.value, { tone: 'neutral' }), s.status ? badge(s.status.t, s.status.tone) : null)))),
        liq.needsEstimate ? alertBox({
          tone: 'info', message: 'لسه مش عارفين متوسط مصاريفك الشهرية، فمش هنقدر نقول إيه المركون. سجّل مصاريفك أو اكتب تقدير.',
          action: { label: 'اكتب تقدير', onClick: () => ctx.navigate('settings', { section: 'liquidity' }) },
        }) : null)
      : emptyState({
        icon: 'wallet', title: 'مفيش سيولة نحسبها لسه',
        message: 'ضيف حساباتك وأرصدتها وهنوريك فلوسك موزّعة إزاي.',
        action: { label: 'ضيف حساب', icon: 'plus', onClick: () => openAccountForm(ctx) },
      }),
  });
}

function idleCard(ctx) {
  const liq = ctx.d.liquidity;
  const idle = liq.idle;
  return card({
    cls: 'dashboard-idle', tone: 'gold',
    children: h('div.dashboard-idle-body',
      h('span.dashboard-idle-icon', icon('piggy', { size: 28 })),
      h('div.dashboard-idle-text',
        h('h2.dashboard-idle-title', 'عندك ', amountText(idle.amount, { tone: 'neutral', big: true }), ' مركونة'),
        h('p', 'لو اشتغلت دلوقتي ممكن تجيب ربح متوقع حوالي ', sm(idle.lostMonthlyProfit), ' في الشهر، والتضخم بياكل ',
          sm(idle.inflationMonthlyLoss), ' من قيمتها كل شهر وهي واقفة.'),
        h('p.muted.small', `الأرقام دي متوقعة مش مضمونة، على عائد مرجعي ${pct(idle.referenceReturnPct, 1)} في السنة.`)),
      button('وزّعها', { variant: 'gold', size: 'lg', icon: 'sparkles', cls: 'dashboard-idle-btn', onClick: () => ctx.navigate('plan') })),
  });
}

// ---------------------------------------------------------------------------------------------
// Insights, upcoming
// ---------------------------------------------------------------------------------------------

function insightsCard(ctx, showIdle) {
  // The meter counts a fund short only by currency rounding as complete (emergencyShown): no "still short" hint then.
  const em = ctx.d.liquidity?.emergency;
  const roundedOut = !!em && emergencyShown(ctx, em).residue > 0;
  const list = (ctx.d.insights || [])
    .filter((i) => (!showIdle || i.id !== 'idle-money') && !(roundedOut && i.id === 'emergency-fund'))
    .slice(0, MAX_INSIGHTS);
  if (!list.length) return null;
  return card({
    cls: 'dashboard-insights',
    title: 'ميزان بيقولك',
    icon: 'sparkles',
    children: h('ul.dashboard-insight-list', list.map((it) => h('li.dashboard-insight', {
      class: `is-${SEVERITY_TONE[it.severity] || 'info'}`, dataset: { insight: it.id },
    },
    h('span.dashboard-insight-icon.emoji', { attrs: { 'aria-hidden': 'true' } }, it.icon || '💡'),
    h('div.dashboard-insight-text', h('strong', sensitiveText(it.title)), h('p', sensitiveText(it.message))),
    it.action ? button(it.action.label, {
      variant: 'soft', size: 'sm',
      onClick: () => ctx.navigate(it.action.route, it.action.params),
    }) : null))),
  });
}

function investAdviceCard(ctx) {
  const item = pickDashboardAdvice(getAdvice(ctx.state, ctx.today), ctx.d.insights || []);
  if (!item) return null;
  return card({
    cls: 'dashboard-advice', title: 'نصيحة استثمار', icon: 'scale',
    children: h('div.stack-sm', { dataset: { advice: item.id } },
      h('strong', sensitiveText(item.title)), h('p.small', sensitiveText(item.body)),
      h('div.row',
        item.action ? button(item.action.label || 'افتح', { variant: 'soft', size: 'sm', onClick: () => ctx.navigate(item.action.route, item.action.params) }) : null,
        button('كل النصايح', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('advice') }))),
  });
}

function upcomingCard(ctx) {
  const { state, d } = ctx;
  const base = baseOf(ctx);
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));
  const obligations = d.liquidity.obligations.items;

  // Only the first due occurrence per rule can be posted or skipped; the rest follow one by one.
  const pendingByRule = new Map();
  for (const p of d.recurringPending || []) {
    const e = pendingByRule.get(p.rule.id);
    if (e) e.more += 1; else pendingByRule.set(p.rule.id, { ...p, more: 0 });
  }
  const pending = [...pendingByRule.values()];
  const collect = (d.debts?.upcoming || []).filter((u) => u.debt.direction === 'owed_to_me');

  // The undo action is made right after the dispatch it takes back: once anything else changed the data it warns
  // instead of undoing that later change (undoAction).
  const post = (p) => {
    const res = ctx.dispatch({ type: 'recurring/post', id: p.rule.id, date: p.date });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتسجّلت العملية', { type: 'success', action: undoAction(ctx.store) });
  };
  const skip = (p) => {
    const res = ctx.dispatch({ type: 'recurring/skip', id: p.rule.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتخطّينا العملية دي', { action: undoAction(ctx.store) });
  };

  const sections = [];
  if (pending.length) {
    sections.push(h('div.dashboard-up-group', { dataset: { group: 'pending' } },
      h('h3.dashboard-up-title', 'عمليات متكررة مستنياك'),
      h('ul.dashboard-up-list', pending.map((p) => {
        const t = p.rule.template || {};
        const cur = curOf(ctx, accounts.get(t.accountId));
        const name = String(p.rule.name || t.note || '').trim() || TX_TYPES[t.type]?.label || 'عملية';
        return h('li.dashboard-up-item', { dataset: { rule: p.rule.id } },
          h('div.dashboard-up-main', h('strong', name),
            h('span.muted.small', `${fmtDate(p.date, 'long')}${p.more ? ` · و${digitize(String(p.more))} كمان` : ''}`)),
          amountText(t.amount || 0, { tone: 'neutral', currency: cur }),
          h('div.dashboard-up-actions',
            button('سجّل', { size: 'sm', variant: 'primary', onClick: () => post(p), ariaLabel: `سجّل ${name}` }),
            button('تخطّي', { size: 'sm', variant: 'ghost', onClick: () => skip(p), ariaLabel: `تخطّي ${name}` })));
      }))));
  }
  if (obligations.length) {
    // Zakat and purification come once per currency they are owed in: each row names its currency when needed, and a
    // foreign amount shows its base value (the liquidity meter sums those).
    const labels = obligationLabels(obligations, base);
    sections.push(h('div.dashboard-up-group', { dataset: { group: 'obligations' } },
      h('h3.dashboard-up-title', 'التزامات الـ 30 يوم الجايين'),
      h('ul.dashboard-up-list', obligations.slice(0, 6).map((it, i) => {
        const cur = isCurrencyCode(it.currency) ? it.currency : base;
        return h('li.dashboard-up-item', { dataset: { kind: it.kind } },
          h('span.dashboard-up-icon', icon(KIND_ICON[it.kind] || 'clock', { size: 18 })),
          h('div.dashboard-up-main', h('strong', labels[i]),
            h('span.small', { class: it.overdue ? 'dashboard-overdue' : 'muted' },
              it.kind === 'purification' ? 'لازم تتخلص منها' : it.overdue ? 'متأخر' : it.dueDate ? `${fmtDate(it.dueDate, 'long')} · ${relative(it.dueDate, ctx.today)}` : '')),
          h('div.dashboard-up-end', amountText(it.amount, { tone: 'neutral', currency: cur }),
            cur !== base && Number.isFinite(it.amountBase)
              ? h('span.muted.small', '≈ ', amountText(it.amountBase, { tone: 'neutral', currency: base })) : null));
      }))));
  }
  if (collect.length) {
    sections.push(h('div.dashboard-up-group', { dataset: { group: 'collect' } },
      h('h3.dashboard-up-title', 'فلوس ليك معاد تحصيلها'),
      h('ul.dashboard-up-list', collect.slice(0, 4).map((u) => h('li.dashboard-up-item.is-clickable', {
        role: 'button', tabIndex: 0, onClick: () => ctx.navigate('debts', { debtId: u.debt.id }),
        onKeydown: (e) => { if (e.key === 'Enter') ctx.navigate('debts', { debtId: u.debt.id }); },
      },
      h('span.dashboard-up-icon', icon('handshake', { size: 18 })),
      h('div.dashboard-up-main', h('strong', u.debt.person),
        h('span.small', { class: u.overdue ? 'dashboard-overdue' : 'muted' }, u.overdue ? 'متأخر' : `${fmtDate(u.date, 'long')} · ${relative(u.date, ctx.today)}`)),
      amountText(u.amount, { tone: 'in', currency: curOf(ctx, u.debt) }))))));
  }
  return card({
    cls: 'dashboard-upcoming',
    title: 'الجاي قريب',
    icon: 'clock',
    children: sections.length ? h('div.stack', sections) : h('p.dashboard-calm.muted', 'مفيش حاجة مستنياك الفترة الجاية. استمتع بالهدوء.'),
  });
}

// ---------------------------------------------------------------------------------------------
// Goals, zakat, currencies
// ---------------------------------------------------------------------------------------------

function goalsCard(ctx) {
  const goals = ctx.d.goals || [];
  return card({
    cls: 'dashboard-goals',
    title: 'أهدافك',
    icon: 'target',
    actions: button(goals.length ? 'كلها' : 'هدف جديد', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('goals') }),
    children: goals.length
      ? h('ul.dashboard-goal-list', goals.slice(0, 3).map((g) => {
        const cur = curOf(ctx, g.goal);
        const tone = g.status === 'done' || g.status === 'on_track' ? 'success' : g.status === 'overdue' ? 'danger' : g.status === 'behind' ? 'warning' : 'primary';
        return h('li.dashboard-goal', { dataset: { goal: g.goal.id } },
          h('div.row-between', h('span.dashboard-goal-name', h('span.emoji', g.goal.icon || '🎯'), g.goal.name), h('strong', pct(g.progressPct, 0))),
          progressBar({ value: g.current, max: g.goal.targetAmount || 1, tone, label: g.goal.name }),
          h('div.row-between.small.muted', amountText(g.current, { tone: 'neutral', currency: cur }),
            h('span', 'من '), amountText(g.goal.targetAmount, { tone: 'neutral', currency: cur })));
      }))
      : h('p.muted.small', 'لسه مفيش أهداف. اكتب اللي بتحوّش عشانه (عمرة، عربية، جواز…) وميزان يتابعه معاك.'),
  });
}

/**
 * Saved (closed) hawls whose zakat is still owed, in the base currency at today's rates, one hawl counted once (as
 * computeZakat counts unpaidRecordsTotal). overdue: earlier hawls, oldest first (a hawl closed on the day it completed
 * is among them, due that day); current: the open hawl's own record when it was already closed (its zakat belongs to
 * this hawl, not to an earlier one).
 */
function owedHawls(z) {
  const seen = new Set();
  const overdue = [];
  let current = null;
  for (const r of z.records || []) {
    const key = isValidISO(r.record?.hawlEnd) ? r.record.hawlEnd : null;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    const left = safe(r.remainingBase);
    if (left <= 0) continue;
    if (key && key === z.currentHawlKey) current = { key, remaining: left };
    else overdue.push({ key, remaining: left });
  }
  overdue.sort((a, b) => (a.key === b.key ? 0 : !a.key ? 1 : !b.key ? -1 : a.key < b.key ? -1 : 1));
  return { overdue, current, overdueTotal: safe(overdue.reduce((s, o) => s + o.remaining, 0)) };
}

/**
 * Zakat of an earlier hawl still owed: its own row, apart from the current hawl's estimate, paying the oldest first.
 * Late only once a hawl's due day has passed (due date before today, as the plan and the insights count it): the hawl
 * closed on the day it completed is due today, not late.
 */
function overdueZakatRow(ctx, owed) {
  if (!owed.overdue.length || owed.overdueTotal <= 0) return null;
  const several = owed.overdue.length > 1;
  const oldest = owed.overdue.find((o) => o.key) || null;
  const late = owed.overdue.some((o) => !o.key || o.key < ctx.today);
  const when = oldest ? `${fmtDate(oldest.key)} · ${hijri(oldest.key)}` : '';
  const title = !late ? 'زكاة الحول اللي خلص النهارده' : several ? 'زكاة متأخرة من حولات سابقة' : 'زكاة متأخرة من حول سابق';
  let sub = null;
  if (!late) sub = 'حان موعدها النهارده';
  else if (oldest) sub = several ? `أقدمها حول ${when}` : `حول ${when}`;
  return h('div.dashboard-zakat-overdue', { dataset: { hawl: oldest ? oldest.key : '' } },
    h('div.dashboard-zakat-overdue-main',
      h('strong.dashboard-zakat-overdue-title', title),
      amountText(owed.overdueTotal, { tone: 'neutral' }),
      sub ? h('span.small', sub) : null),
    oldest
      ? button('ادفع', {
        variant: 'primary', size: 'sm', ariaLabel: `ادفع زكاة حول ${fmtDate(oldest.key)}`,
        onClick: () => openZakatPayForm(ctx, { hawlKey: oldest.key }),
      })
      : button('افتح', { variant: 'soft', size: 'sm', onClick: () => ctx.navigate('zakat') }));
}

/**
 * A day count as Arabic says it (SPEC §6.12, as the insights and the budget count): "يوم واحد" and "يومين" with no
 * number before them, "5 أيام" (3 to 10 take the plural), "28 يوم". -> { num (digits, '' for 1 and 2), word }
 */
const dayCount = (n) => {
  if (n === 1) return { num: '', word: 'يوم واحد' };
  if (n === 2) return { num: '', word: 'يومين' };
  return { num: digitize(String(n)), word: n >= 3 && n <= 10 ? 'أيام' : 'يوم' };
};
const daysText = (n) => { const c = dayCount(n); return c.num ? `${c.num} ${c.word}` : c.word; };

function zakatCard(ctx) {
  const z = ctx.d.zakat;
  const hawl = z.hawl;
  const owed = owedHawls(z);
  const body = [overdueZakatRow(ctx, owed)];
  if (hawl.status === 'not_set') {
    body.push(h('p', owed.overdue.length ? 'ولسه ماحددتش بداية الحول الحالي، فمش عارفين ميعاد زكاته.' : 'لسه ماحددتش بداية الحول، فمش عارفين ميعاد زكاتك.'),
      button('حدّد الحول', { variant: 'soft', size: 'sm', onClick: () => openHawlForm(ctx) }));
  } else {
    const due = hawl.status === 'due';
    const ago = -hawl.daysLeft;
    // the big count is the number, or the words themselves for one and two days ("يومين على حولان الحول")
    const left = dayCount(hawl.daysLeft);
    body.push(h('div.dashboard-zakat-days', { class: due ? 'is-due' : '' },
      due
        ? h('strong', ago > 0 ? `حلّ ميعادها من ${daysText(ago)}` : 'حلّ ميعاد الزكاة')
        : [h('strong.dashboard-zakat-num', left.num || left.word), h('span', left.num ? ` ${left.word} على حولان الحول` : ' على حولان الحول')]),
    h('p.muted.small', `${fmtDate(hawl.dueDate, 'long')} · ${hawl.dueDateHijri || hijri(hawl.dueDate)}`));
    // The current hawl only: an earlier hawl's zakat is in its own row above, never added into this estimate.
    if (owed.current) {
      body.push(h('div.dashboard-zakat-due', h('span.muted.small', 'زكاة الحول الحالي (اتقفل ولسه ما اتدفعتش كلها)'),
        amountText(owed.current.remaining, { tone: 'neutral' })));
    } else if (z.nisab.missingPrice) {
      body.push(alertBox({ tone: 'info', message: 'سعر المعادن مش مسجّل، فالنصاب مش متحسب.', action: { label: 'سجّل الأسعار', onClick: () => openMetalPricesForm(ctx) } }));
    } else if (!z.aboveNisab && safe(z.remainingCurrent) === 0) {
      body.push(h('p.muted', owed.overdue.length ? 'مالك دلوقتي تحت النصاب، فمفيش زكاة على الحول الحالي.' : 'مالك لسه تحت النصاب، فمفيش زكاة واجبة دلوقتي.'));
    } else {
      const paid = safe(z.paidCurrent);
      body.push(h('div.dashboard-zakat-due',
        h('span.muted.small', paid > 0 ? 'المتبقي من الزكاة التقديرية للحول الحالي' : 'الزكاة التقديرية للحول الحالي'),
        amountText(safe(z.remainingCurrent), { tone: 'neutral' }),
        paid > 0 ? h('span.muted.small', 'اتدفع منها ', sm(paid)) : null));
    }
  }
  return card({
    cls: 'dashboard-zakat',
    title: 'الزكاة',
    icon: 'moon',
    actions: button('افتح', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('zakat') }),
    children: h('div.stack-sm', body),
  });
}

function currencyCard(ctx) {
  const { state, d } = ctx;
  const settings = state.settings;
  const base = baseOf(ctx);
  const inUse = currenciesInUse(state);
  if (inUse.length < 2) return null;
  const fx = d.fx || fxStatus(state, ctx.today);
  const by = d.netWorth.byCurrency;
  const nativeTotal = (code) => {
    if (by && by[code]) return by[code].total;
    return state.accounts.filter((a) => !a.archived && curOf(ctx, a) === code).reduce((s, a) => s + (d.balances[a.id] || 0), 0);
  };
  const rates = new Map((fx.rates || []).map((r) => [r.code, r]));
  const problems = (fx.rates || []).filter((r) => r.missing || r.stale);
  // Saved rates are pounds per unit (SPEC §13.1): a label needs the cross rate between the row and the base, and its
  // state comes from the pair's non-pound side (the riyal row of fxStatus for the pound row when the base is the riyal).
  const pairRows = (code) => [code, base].filter((c) => c !== FX_PIVOT).map((c) => rates.get(c)).filter(Boolean);
  return card({
    cls: 'dashboard-currencies',
    title: 'فلوسك حسب العملة',
    subtitle: 'كل عملة بمبلغها الحقيقي ومعادلها بالعملة الأساسية',
    icon: 'coins',
    actions: button('أسعار الصرف', { variant: 'ghost', size: 'sm', onClick: () => ctx.navigate('settings', { section: 'fx' }) }),
    children: h('div.stack',
      h('ul.dashboard-cur-list', inUse.map((code) => {
        const total = nativeTotal(code);
        const foreign = code !== base;
        const r = foreign ? crossRate(settings, code, base, ctx.today) : null;
        const pair = `${num(1, 0)} ${currencySymbol(code)} = ${r ? rateNum(r.rate) : ''} ${currencySymbol(base)}`;
        let rateLabel = 'العملة الأساسية';
        if (foreign) {
          if (!r.ok) rateLabel = 'مفيش سعر صرف للعملة دي';
          else if (r.estimated) rateLabel = `سعر تقريبي: ${pair}`;
          else rateLabel = [pair, r.date ? [' ', h('span.dashboard-cur-date', `(${fmtDate(r.date, 'short')})`)] : null];
        }
        return h('li.dashboard-cur', { dataset: { currency: code } },
          h('div.dashboard-cur-main', h('strong', currencyName(code)), h('span.muted.small.dashboard-cur-rate', rateLabel)),
          h('div.dashboard-cur-end', amountText(total, { tone: 'neutral', currency: code }),
            foreign ? h('span.muted.small', '≈ ', amountText(convert(total, code, base, settings, ctx.today), { tone: 'neutral', currency: base })) : null),
          foreign && pairRows(code).some((x) => x.stale) ? badge('السعر قديم', 'warning') : null);
      })),
      problems.length ? alertBox({
        tone: 'warning',
        title: problems.some((p) => p.missing) ? 'سعر الصرف مش مسجّل' : 'سعر الصرف قديم',
        message: problems.some((p) => p.missing)
          ? 'حدّد سعر الريال بالجنيه علشان الحسابات تبقى مظبوطة.'
          : 'آخر سعر مسجّل أقدم من أسبوعين. حدّثه علشان الأرقام تفضل دقيقة.',
        action: { label: 'حدّث السعر', onClick: () => ctx.navigate('settings', { section: 'fx' }) },
      }) : null),
  });
}

// ---------------------------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------------------------

export const view = {
  id: 'dashboard',
  title: 'الرئيسية',
  icon: 'home',
  render(ctx) {
    const { state, d, today } = ctx;
    const fresh = !state.accounts.some((a) => !a.archived) && state.transactions.length === 0;
    const root = h('div.page.dashboard-page',
      pageHeader({
        title: 'أهلًا بيك',
        subtitle: `${fmtDate(today, 'long')} · ${hijri(today)}`,
      }),
      quickActions(ctx));

    const items = checklistItems(ctx);
    const pendingSetup = items.some((i) => !i.done);
    if (fresh) {
      root.append(checklistCard(ctx, items, true));
      return root;
    }

    const minAction = Number(state.settings?.minActionAmount ?? DEFAULT_SETTINGS.minActionAmount);
    const showIdle = d.liquidity.idle.amount > minAction && d.liquidity.deficit === 0;
    if (showIdle) root.append(idleCard(ctx));

    root.append(h('div.dashboard-grid',
      netWorthCard(ctx),
      monthCard(ctx),
      liquidityMeter(ctx)));

    const insights = insightsCard(ctx, showIdle);
    if (insights) root.append(insights);
    const adviceCard = investAdviceCard(ctx);
    if (adviceCard) root.append(adviceCard);
    root.append(upcomingCard(ctx));
    root.append(h('div.dashboard-grid.dashboard-grid-2', goalsCard(ctx), zakatCard(ctx)));
    const cur = currencyCard(ctx);
    if (cur) root.append(cur);
    if (pendingSetup) root.append(checklistCard(ctx, items, false));
    return root;
  },
};
