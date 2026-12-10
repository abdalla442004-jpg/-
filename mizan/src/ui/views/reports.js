// Reports screen (SPEC 6.11): period totals, 12-month cash flow, savings rate, category breakdown,
// net worth line, top expenses, giving summary and a CSV export of the period's transactions.
import { h } from '../dom.js';
import { money, pct, date, monthLabel, digitize, currencyName, currencySymbol } from '../format.js';
import {
  pageHeader, card, statCard, tabs, button, emptyState, listItem, amountText, progressBar, details,
} from '../components/widgets.js';
import { barChart, lineChart, donutChart } from '../components/charts.js';
import { openTxForm } from '../forms/txForm.js';
import { addMonthKey, monthKey, monthStart } from '../../core/dates.js';
import { transactionsToCSV } from '../../data/backup.js';
import { filterTransactions, indexById } from '../../domain/ledger.js';
import {
  cashflowSeries, categoryBreakdown, netWorthSeries, topExpenses, periodTotals, givingSummary,
} from '../../domain/reports.js';
import { toBase } from '../../core/fx.js';
import { isCurrencyCode } from '../../core/currencies.js';

const PERIODS = [
  { id: 'month', label: 'هذا الشهر' },
  { id: '3m', label: 'آخر 3 شهور' },
  { id: '6m', label: '6 شهور' },
  { id: '12m', label: '12 شهر' },
  { id: 'year', label: 'هذه السنة' },
];
const DEFAULT_PERIOD = '3m';

const baseOf = (state) => (isCurrencyCode(state.settings.currency) ? state.settings.currency : 'EGP');

/** n with the Arabic noun form it takes: 1 and 2 stand alone, 3-10 take the plural, 0 and 11+ the singular. */
function countText(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${digitize(String(n))} ${n >= 3 && n <= 10 ? few : many}`;
}
const TX_FORMS = ['معاملة واحدة', 'معاملتين', 'معاملات', 'معاملة'];

/** { from, to, label } of a period id, ending today. */
function rangeOf(id, today) {
  const cur = monthKey(today);
  const back = { month: 0, '3m': 2, '6m': 5, '12m': 11 }[id];
  const from = id === 'year' ? `${today.slice(0, 4)}-01-01` : monthStart(addMonthKey(cur, -back));
  return { from, to: today };
}

/** Memoizes `compute` per store state (the viewState survives re-renders, the state identity changes on edits). */
function memo(ctx, key, compute) {
  const vs = ctx.viewState;
  const hit = vs[`memo_${key}`];
  if (hit && hit.state === ctx.state && hit.today === ctx.today) return hit.value;
  const value = compute();
  vs[`memo_${key}`] = { state: ctx.state, today: ctx.today, value };
  return value;
}

function exportCsv(ctx, range) {
  const txs = filterTransactions(ctx.state, { from: range.from, to: range.to });
  if (!txs.length) { ctx.toast('مفيش معاملات في الفترة دي نصدّرها', { type: 'info' }); return; }
  const data = transactionsToCSV(ctx.state, txs);
  ctx.claude.saveFile({ filename: `mizan-transactions-${range.from}_${range.to}.csv`, data, mime: 'text/csv' }).then((res) => {
    if (res && res.ok) ctx.toast(`اتصدّرت ${countText(txs.length, TX_FORMS)}`, { type: 'success' });
    else ctx.toast((res && res.error) || 'مقدرناش نصدّر الملف', { type: 'danger' });
  });
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function periodStats(ctx, range) {
  const t = periodTotals(ctx.state, range.from, range.to);
  return h('div.grid-stats', { dataset: { testid: 'reports-stats' } },
    statCard({ label: 'الدخل', value: amountText(t.totalIn, { tone: 'in' }), icon: 'arrowDown', tone: 'success', sub: t.investIncome > 0 ? 'يشمل عوائد استثمار' : undefined }),
    statCard({ label: 'المصروفات', value: amountText(t.expenses, { tone: 'neutral' }), icon: 'arrowUp', tone: 'warning' }),
    statCard({ label: 'زكاة وصدقات', value: amountText(t.zakat + t.charity, { tone: 'neutral' }), icon: 'gift', tone: 'gold' }),
    statCard({
      label: 'الصافي', value: amountText(t.net, { tone: 'auto', signed: true }), icon: 'scale', tone: t.net < 0 ? 'danger' : 'primary',
      sub: t.totalIn > 0 ? `معدل ادخار ${pct(t.savingsRate, 0)}` : undefined,
    }));
}

function cashflowCard(ctx) {
  const series = memo(ctx, 'cashflow', () => ctx.d.cashflow || cashflowSeries(ctx.state, ctx.today, 12));
  const rows = [...series].reverse();
  const table = h('div.reports-table', { role: 'table', attrs: { 'aria-label': 'التدفق النقدي الشهري' } },
    h('div.reports-tr.reports-th', { role: 'row' }, ['الشهر', 'الدخل', 'المصروفات', 'الصافي'].map((t) => h('span', { role: 'columnheader' }, t))),
    rows.map((r) => h('div.reports-tr', { role: 'row' },
      h('span.reports-month', { role: 'cell' }, r.label || monthLabel(r.month)),
      h('span', { role: 'cell' }, amountText(r.income + (r.investIncome || 0), { tone: 'in', compact: true })),
      h('span', { role: 'cell' }, amountText(r.expenses, { tone: 'neutral', compact: true })),
      h('span', { role: 'cell' }, amountText(r.net, { tone: 'auto', compact: true, signed: true })))));
  return card({
    title: 'التدفق النقدي آخر 12 شهر', subtitle: 'الدخل مقابل المصروفات في كل شهر', icon: 'chart',
    children: [
      barChart({
        title: 'التدفق النقدي الشهري',
        labels: series.map((s) => s.label || monthLabel(s.month)),
        series: [
          { key: 'income', label: 'الدخل', color: '#0f766e', values: series.map((s) => s.income + (s.investIncome || 0)) },
          { key: 'expenses', label: 'المصروفات', color: '#d4a017', values: series.map((s) => s.expenses) },
        ],
        height: 230,
      }),
      details({ summary: 'الأرقام بالتفصيل (بما فيها الصافي)', children: table }),
    ],
  });
}

function savingsCard(ctx) {
  const series = memo(ctx, 'cashflow', () => ctx.d.cashflow || cashflowSeries(ctx.state, ctx.today, 12));
  const target = Number(ctx.state.settings.savingsTargetPct) || 0;
  const rows = [...series].reverse();
  const anyIncome = rows.some((r) => r.income + (r.investIncome || 0) > 0);
  const body = anyIncome
    ? h('div.reports-rates', rows.map((r) => {
      const hasIncome = r.income + (r.investIncome || 0) > 0;
      const rate = hasIncome ? r.savingsRate : null;
      const tone = rate === null ? 'neutral' : rate >= target ? 'success' : rate > 0 ? 'warning' : 'danger';
      return h('div.reports-rate', { class: `is-${tone}` },
        h('span.reports-rate-month', r.label || monthLabel(r.month)),
        h('div.reports-rate-bar', { role: 'img', ariaLabel: rate === null ? 'مفيش دخل' : pct(rate, 0) },
          h('div.reports-rate-fill', { style: { width: `${rate === null ? 0 : Math.max(0, Math.min(100, rate))}%` } }),
          target > 0 ? h('span.reports-rate-target', { style: { insetInlineStart: `${Math.min(100, target)}%` } }) : null),
        h('span.reports-rate-value', rate === null ? '—' : pct(rate, 0)));
    }))
    : h('p.muted', 'لسه مفيش دخل مسجّل نحسب منه معدل الادخار.');
  return card({
    title: 'معدل الادخار شهريًا', subtitle: target > 0 ? `هدفك ${pct(target, 0)} من الدخل (العلامة على الشريط)` : 'نسبة اللي فضل من دخلك آخر كل شهر',
    icon: 'piggy', children: body,
  });
}

function categoryCard(ctx, range) {
  const vs = ctx.viewState;
  const kind = vs.catKind === 'income' ? 'income' : 'expense';
  const rows = categoryBreakdown(ctx.state, range.from, range.to, kind);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  let body;
  if (!rows.length) {
    body = emptyState({
      icon: 'pie', title: kind === 'expense' ? 'مفيش مصروفات في الفترة دي' : 'مفيش دخل في الفترة دي',
      message: 'سجّل معاملات أو جرّب فترة أطول عشان يظهرلك التقسيم.',
    });
  } else {
    const top = rows.slice(0, 6);
    const rest = rows.slice(6);
    const data = top.map((r) => ({ label: r.category.name, value: r.amount, color: r.category.color }));
    if (rest.length) data.push({ label: 'باقي التصنيفات', value: rest.reduce((a, r) => a + r.amount, 0), color: '#94a3b8' });
    body = [
      donutChart({
        title: kind === 'expense' ? 'توزيع المصروفات' : 'توزيع الدخل', data, size: 200,
        centerLabel: kind === 'expense' ? 'إجمالي المصروفات' : 'إجمالي الدخل', centerValue: money(total, { compact: true, currency: false }),
        formatValue: (v) => money(v),
      }),
      h('div.reports-ranked', rows.map((r, i) => h('div.reports-rank', { dataset: { category: r.category.id } },
        h('span.reports-rank-n', digitize(String(i + 1))),
        h('span.reports-rank-icon', { style: { '--reports-cat': r.category.color } }, r.category.icon || '📦'),
        h('div.reports-rank-main',
          h('div.reports-rank-top',
            h('span.reports-rank-name', r.category.name),
            h('span.reports-rank-amount', amountText(r.amount, { tone: 'neutral' }))),
          h('div.reports-rank-sub',
            h('span', countText(r.count, TX_FORMS)),
            h('span.sensitive', pct(r.pct, 1))),
          progressBar({ value: r.pct, max: 100, tone: kind === 'income' ? 'success' : 'primary', label: r.category.name }))))),
    ];
  }
  // The breakdown of the selected kind is the tab panel: tabs() gives it role="tabpanel", labels it with the selected
  // tab and points that tab's aria-controls at it.
  const panel = h('div.reports-cat-panel', { dataset: { kind } }, body);
  const head = tabs({
    items: [{ id: 'expense', label: 'المصروفات' }, { id: 'income', label: 'الدخل' }], active: kind,
    label: 'نوع التصنيفات', panel,
    onChange: (id) => { vs.catKind = id; ctx.rerender(); },
  });
  return card({ title: 'التصنيفات', subtitle: kind === 'expense' ? 'فين راحت فلوسك في الفترة' : 'منين جه دخلك في الفترة', icon: 'pie', actions: head, cls: 'reports-cat-card', children: panel });
}

function netWorthCard(ctx) {
  const series = memo(ctx, 'networth', () => netWorthSeries(ctx.state, ctx.today, 12));
  const first = series.find((s) => s.netWorth !== 0) || series[0];
  const last = series[series.length - 1];
  const change = last && first ? last.netWorth - first.netWorth : 0;
  return card({
    title: 'صافي الثروة', subtitle: 'أصولك مطروحًا منها التزاماتك، شهرًا بشهر', icon: 'trendingUp',
    children: [
      last ? h('div.reports-nw-head',
        h('div', h('div.muted.small', 'دلوقتي'), amountText(last.netWorth, { tone: 'neutral', big: true })),
        series.length > 1 && first !== last ? h('div.reports-nw-change', h('div.muted.small', `التغيّر منذ ${first.label || monthLabel(first.month)}`), amountText(change, { tone: 'auto', signed: true })) : null) : null,
      h('div.reports-nw-chart', lineChart({ title: 'صافي الثروة', labels: series.map((s) => s.label || monthLabel(s.month)), values: series.map((s) => s.netWorth), height: 210 })),
    ],
  });
}

function topExpensesCard(ctx, range) {
  const { state } = ctx;
  const base = baseOf(state);
  const accounts = indexById(state.accounts);
  const cats = indexById(state.categories);
  const txs = topExpenses(state, range.from, range.to, 5);
  let body;
  if (!txs.length) {
    body = emptyState({ icon: 'list', title: 'مفيش مصروفات في الفترة دي', message: 'أول ما تسجّل مصروفات هتظهرلك أكبر خمسة هنا.' });
  } else {
    body = h('div.list', txs.map((tx) => {
      const cat = cats.get(tx.categoryId) || cats.get('exp_other');
      const acc = accounts.get(tx.accountId);
      const cur = acc && isCurrencyCode(acc.currency) ? acc.currency : base;
      const inBase = cur === base ? tx.amount : toBase(tx.amount, cur, state.settings, tx.date);
      return listItem({
        icon: cat ? cat.icon : '📦', iconBg: cat ? `color-mix(in srgb, ${cat.color} 18%, transparent)` : undefined,
        title: tx.note || (cat ? cat.name : 'مصروف'),
        subtitle: `${date(tx.date, 'short')} • ${cat ? cat.name : 'أخرى'}${acc ? ` • ${acc.name}` : ''}`,
        trailing: amountText(tx.amount, { tone: 'neutral', currency: cur }),
        trailingSub: cur !== base ? h('span.amount', `≈ ${money(inBase, { currency: base })}`) : undefined,
      });
    }));
  }
  return card({ title: 'أكبر 5 مصروفات', subtitle: 'الأعلى مبلغًا في الفترة', icon: 'arrowUp', cls: 'list-card', children: body });
}

function givingCard(ctx, range) {
  const g = givingSummary(ctx.state, range.from, range.to);
  if (g.total === 0) {
    return card({
      title: 'الزكاة والصدقات', icon: 'gift', subtitle: 'اللي دفعته لوجه الله في الفترة',
      children: emptyState({
        icon: 'gift', title: 'لسه مفيش عطاء مسجّل في الفترة دي',
        message: 'سجّل زكاتك وصدقاتك عشان تعرف دفعت قد إيه، وتتأكد إنك مخلّص اللي عليك.',
        action: { label: 'سجّل صدقة', icon: 'plus', onClick: () => openTxForm(ctx, { type: 'charity' }) },
      }),
    });
  }
  return card({
    title: 'الزكاة والصدقات', icon: 'gift', subtitle: 'اللي دفعته لوجه الله في الفترة', tone: 'gold',
    children: [
      h('div.reports-giving',
        h('div.reports-giving-item', h('span.reports-giving-label', 'الزكاة'), amountText(g.zakat, { tone: 'neutral' })),
        h('div.reports-giving-item', h('span.reports-giving-label', 'الصدقات'), amountText(g.charity, { tone: 'neutral' })),
        h('div.reports-giving-item', h('span.reports-giving-label', 'تطهير وتخلّص من محظور'), amountText(g.purification, { tone: 'neutral' }))),
      h('div.reports-giving-total', h('span', 'الإجمالي'), amountText(g.total, { tone: 'neutral', big: true })),
      h('p.muted.small', 'التطهير مش صدقة تطوع: هو تخلّص من دخل محظور (زي فوائد البنوك)، ومتحسبش من الأجر.'),
    ],
  });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'reports',
  title: 'التقارير',
  icon: 'chart',
  render(ctx) {
    const { state } = ctx;
    const vs = ctx.viewState;
    const period = PERIODS.some((p) => p.id === vs.period) ? vs.period : DEFAULT_PERIOD;
    const range = rangeOf(period, ctx.today);
    const base = baseOf(state);

    if (!state.transactions.length) {
      return h('div.page.reports-page',
        pageHeader({ title: 'التقارير', subtitle: 'تحليل دخلك ومصروفاتك وثروتك' }),
        emptyState({
          icon: 'chart', title: 'مفيش بيانات نعمل منها تقارير لسه',
          message: 'سجّل أول معاملة وهتلاقي هنا رسومات وأرقام توضّح فلوسك رايحة فين.',
          action: { label: 'سجّل معاملة', icon: 'plus', onClick: () => openTxForm(ctx) },
        }));
    }

    // Everything under the period tabs is the tab panel (the report of that period, with the 12-month charts that
    // sit between its sections): tabs() gives it role="tabpanel", labels it with the selected period and points that
    // tab's aria-controls at it.
    const panel = h('div.reports-panel', { dataset: { period } },
      h('p.reports-note.muted.small',
        `كل المبالغ هنا بـ${currencyName(base)} (${currencySymbol(base)}). أي معاملة بعملة تانية بتتحوّل بسعر الصرف في يوم المعاملة نفسه.`),
      periodStats(ctx, range),
      h('div.reports-grid',
        cashflowCard(ctx),
        savingsCard(ctx)),
      categoryCard(ctx, range),
      netWorthCard(ctx),
      h('div.reports-grid',
        topExpensesCard(ctx, range),
        givingCard(ctx, range)));
    const periodTabs = tabs({
      items: PERIODS.map((p) => ({ id: p.id, label: p.label })), active: period, cls: 'reports-periods',
      label: 'فترة التقرير', panel,
      onChange: (id) => { vs.period = id; ctx.rerender(); },
    });

    return h('div.page.reports-page',
      pageHeader({
        title: 'التقارير', subtitle: 'تحليل دخلك ومصروفاتك وثروتك',
        actions: button('تصدير المعاملات CSV', { variant: 'secondary', icon: 'download', onClick: () => exportCsv(ctx, range) }),
      }),
      h('div.reports-toolbar', periodTabs,
        h('p.reports-period-text.muted.small', `من ${date(range.from, 'long')} إلى ${date(range.to, 'long')}`)),
      panel);
  },
};
