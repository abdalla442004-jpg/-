// الميزانية: monthly limits per category, daily allowance, suggestions, the 50/30/20 guide, copy of last month.
import { h } from '../dom.js';
import { moneyPlain, monthLabel, pct, digitize } from '../format.js';
import {
  pageHeader, card, badge, button, iconButton, emptyState, alertBox, progressBar, ring, amountText, sectionTitle,
} from '../components/widgets.js';
import { amountInput, segmented, select, field, readForm, setErrors } from '../components/form.js';
import { openModal } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import { icon } from '../icons.js';
import { computeBudget, suggestBudget, rule503020 } from '../../domain/budget.js';
import { monthlySummary } from '../../domain/ledger.js';
import { investText } from '../../domain/investHelpers.js';
import { addMonthKey, monthKey } from '../../core/dates.js';
import { CURRENCIES } from '../../core/currencies.js';

const STATUS = {
  ok: { label: 'تمام', tone: 'success' },
  warning: { label: 'قربت تخلص', tone: 'warning' },
  over: { label: 'عدّيت الحد', tone: 'danger' },
};

// Budgets are in the base currency; an expense in another currency is converted at the rate of its own date
// (SPEC §13.1 flow rule, computeBudget). The currency is named in full: "بـج.م" would read as one word.
const FX_NOTE = {
  EGP: 'الأرقام بالجنيه المصري، وأي مصروف بعملة تانية بيتحوّل بسعر الصرف في يومه.',
  SAR: 'الأرقام بالريال السعودي، وأي مصروف بعملة تانية بيتحوّل بسعر الصرف في يومه.',
};

const baseOf = (ctx) => ctx.state.settings?.currency || 'EGP';
const hasOverride = (ctx, month, id) => ctx.state.budgets?.[month]?.[id] !== undefined;
const expenseCategories = (ctx) => (ctx.state.categories || []).filter((c) => c.kind === 'expense' && !c.archived);

function budgetFor(ctx, month) {
  const cur = monthKey(ctx.today);
  return month === cur && ctx.d.budget ? ctx.d.budget : computeBudget(ctx.state, month, ctx.today);
}

// ---------------------------------------------------------------------------
// Suggest budget (preview then apply to the default)
// ---------------------------------------------------------------------------

function openSuggest(ctx) {
  const suggestion = suggestBudget(ctx.state, ctx.today);
  const cats = (ctx.state.categories || []).filter((c) => suggestion[c.id] > 0);
  if (!cats.length) {
    ctx.toast('محتاجين شهر كامل من المصاريف على الأقل عشان نقترح عليك. سجّل كام معاملة وارجع.', { type: 'info', duration: 6000 });
    return;
  }
  const total = cats.reduce((s, c) => s + suggestion[c.id], 0);
  const rows = cats.map((c) => {
    const current = ctx.state.budgets?.default?.[c.id];
    return h('li.budget-sug-row',
      h('span.emoji', c.icon),
      h('span.budget-sug-name', c.name),
      h('span.budget-sug-old', current ? amountText(current, { tone: 'neutral', cls: 'muted' }) : h('span.muted', '—')),
      icon('chevronLeft', { size: 16, cls: 'budget-sug-arrow' }), // RTL: the arrow points from the current budget (start) to the suggested one
      h('span.budget-sug-new', amountText(suggestion[c.id], { tone: 'neutral' })));
  });
  const head = h('li.budget-sug-row.budget-sug-head', { role: 'presentation' },
    h('span.emoji'), h('span.budget-sug-name'),
    h('span.budget-sug-old', 'الحالية'), h('span.budget-sug-arrow'), h('span.budget-sug-new', 'المقترحة'));
  // suggestBudget rounds to 50 units of the base currency (pounds or riyals).
  const unit = (CURRENCIES[baseOf(ctx)] || CURRENCIES.EGP).short;
  openModal({
    title: 'اقتراح ميزانية',
    size: 'md',
    body: (close) => h('div.stack.budget-sug',
      h('p.muted', `ده متوسط مصاريفك في آخر ${digitize('3')} شهور كاملة لكل تصنيف، مقرّب لأقرب ${digitize('50')} ${unit}. هتتطبق كميزانية افتراضية لكل الشهور، وتقدر تعدّل أي رقم بعدها.`),
      h('ul.budget-sug-list', head, rows),
      h('div.budget-sug-total', h('span', 'الإجمالي المقترح شهريًا'), amountText(total, { tone: 'neutral' })),
      h('div.form-actions',
        button('طبّق الميزانية', {
          variant: 'primary', size: 'lg', onClick: () => {
            // One change for the whole suggestion, so one undo step takes every category back, however many there are
            // (one dispatch per category could need more steps than the store's undo stack keeps).
            const amounts = Object.fromEntries(cats.map((c) => [c.id, suggestion[c.id]]));
            const res = ctx.dispatch({ type: 'budget/setMany', month: 'default', amounts });
            // Right after the dispatch: takes it back only while nothing else changed since.
            const undo = res.ok ? undoAction(ctx.store, 1) : null;
            close();
            if (undo) ctx.toast('الميزانية اتضبطت', { type: 'success', action: undo });
            else ctx.toast(res.error, { type: 'danger' });
          },
        }),
        button('مش دلوقتي', { variant: 'secondary', size: 'lg', onClick: () => close() }))),
  });
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function monthSwitcher(ctx, month, cur) {
  const go = (m) => { ctx.viewState.month = m; ctx.viewState.editing = null; ctx.rerender(); };
  return h('div.budget-months', { role: 'group', ariaLabel: 'اختيار الشهر' },
    iconButton('chevronRight', { label: 'الشهر اللي قبله', onClick: () => go(addMonthKey(month, -1)), variant: 'soft' }),
    h('div.budget-month-label', h('strong', monthLabel(month)), month === cur ? h('span.muted.small', 'الشهر الحالي') : null),
    iconButton('chevronLeft', { label: 'الشهر اللي بعده', onClick: () => go(addMonthKey(month, 1)), variant: 'soft' }),
    month !== cur ? button('الشهر الحالي', { variant: 'ghost', size: 'sm', onClick: () => go(cur) }) : null);
}

const stat = (label, value) => h('div.budget-stat', h('div.muted.small', label), h('div.budget-stat-value', value));

function totalsCard(ctx, month, b) {
  const t = b.totals;
  const tone = t.pct > 100 ? 'danger' : t.pct >= 80 ? 'warning' : 'success';
  const base = baseOf(ctx);
  const multi = (ctx.state.accounts || []).some((a) => !a.archived && (a.currency ?? base) !== base);
  const { count } = investText(ctx.state.settings); // "يوم واحد", "يومين", "٥ أيام", "٢٢ يوم"
  return card({
    cls: 'budget-totals',
    children: [
      h('div.budget-totals-top',
        ring({ value: Math.min(t.pct, 100), size: 112, tone, label: pct(t.pct, 0) }),
        h('div.budget-totals-main',
          h('div.muted.small', t.remaining >= 0 ? 'المتبقي من الميزانية' : 'زيادة عن الميزانية'),
          h('div.budget-remaining', amountText(Math.abs(t.remaining), { tone: t.remaining >= 0 ? 'neutral' : 'out', big: true })),
          h('div.muted.small', 'صرفت ', amountText(t.spent, { tone: 'neutral' }), ' من ', amountText(t.budget, { tone: 'neutral' })))),
      h('div.budget-stats',
        stat('الميزانية', amountText(t.budget, { tone: 'neutral' })),
        b.daysLeft > 0 ? stat('فاضل في الشهر', count(b.daysLeft, ['يوم واحد', 'يومين', 'أيام', 'يوم'])) : stat('الشهر', 'خلص'),
        b.daysLeft > 0 ? stat('تصرف يوميًا', amountText(b.dailyAllowance, { tone: 'neutral' })) : stat('المصروف', amountText(t.spent, { tone: 'neutral' }))),
      multi ? h('p.muted.small.budget-fx-note', FX_NOTE[base] || FX_NOTE.EGP) : null,
    ],
  });
}

function editor(ctx, month, cur, item) {
  const id = item.category.id;
  const overridden = hasOverride(ctx, month, id);
  const amt = amountInput({ name: 'budgetAmount', value: item.budget, autofocus: true });
  const scope = segmented({
    name: 'budgetScope', value: overridden || month < cur ? 'month' : 'default',
    options: [{ value: 'month', label: `${monthLabel(month)} بس` }, { value: 'default', label: 'كل الشهور' }],
  });
  const form = h('form.form.budget-editor', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const v = readForm(form);
      if (!v.budgetAmount) { setErrors(form, { amount: 'اكتب مبلغ صحيح أكبر من صفر' }); return; }
      const res = ctx.dispatch({ type: 'budget/set', month: v.budgetScope === 'month' ? month : 'default', categoryId: id, amount: v.budgetAmount });
      if (!res.ok) { setErrors(form, { amount: res.error }); return; }
      ctx.viewState.editing = null;
      ctx.toast('اتحفظت', { type: 'success', duration: 2000 });
    },
  },
  field({ label: `ميزانية ${item.category.name}`, name: 'amount', control: amt, hint: 'الميزانية الافتراضية بتتكرر كل شهر. اختار "الشهر ده بس" لو الشهر ده مختلف.' }),
  field({ label: 'تتطبق على', name: 'scope', control: scope }),
  h('div.form-actions',
    button('حفظ', { type: 'submit', variant: 'primary' }),
    button('إلغاء', { variant: 'secondary', onClick: () => { ctx.viewState.editing = null; ctx.rerender(); } }),
    button('شيل الميزانية', {
      variant: 'danger-soft', onClick: () => {
        const prev = [];
        for (const m of ['default', month]) {
          if (ctx.state.budgets?.[m]?.[id] !== undefined) prev.push(m);
        }
        let removed = 0;
        for (const m of prev) {
          const res = ctx.dispatch({ type: 'budget/set', month: m, categoryId: id, amount: null });
          if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); break; }
          removed += 1;
        }
        if (!removed) return; // the first removal failed: nothing changed, its error is shown and the editor stays open
        // Right after the dispatches: takes back these `removed` steps only while nothing else changed since.
        const undo = undoAction(ctx.store, removed);
        ctx.viewState.editing = null;
        ctx.toast('اتشالت الميزانية', { action: undo });
      },
    })));
  return form;
}

function categoryRow(ctx, month, cur, item) {
  const st = STATUS[item.status];
  const editing = ctx.viewState.editing === item.category.id;
  const tone = item.status === 'over' ? 'danger' : item.status === 'warning' ? 'warning' : 'primary';
  return h('li.budget-row', { class: `is-${item.status}`, dataset: { category: item.category.id } },
    h('div.budget-row-head',
      h('span.budget-row-icon.emoji', item.category.icon),
      h('div.budget-row-title', h('span.budget-row-name', item.category.name),
        h('span.budget-row-nums', h('span.amount', moneyPlain(item.spent)), h('span.muted', ' من '), amountText(item.budget, { tone: 'neutral' }))),
      badge(st.label, st.tone),
      iconButton('edit', { label: `تعديل ميزانية ${item.category.name}`, variant: 'ghost', onClick: () => { ctx.viewState.editing = editing ? null : item.category.id; ctx.rerender(); } })),
    progressBar({ value: item.spent, max: item.budget, tone, label: item.category.name }),
    h('div.budget-row-foot.small',
      item.remaining >= 0
        ? h('span.muted', 'فاضل ', amountText(item.remaining, { tone: 'neutral' }))
        : h('span.budget-over', 'زيادة ', amountText(-item.remaining, { tone: 'out' })),
      h('span.muted', pct(item.pct, 0))),
    editing ? editor(ctx, month, cur, item) : null);
}

function addCard(ctx, month, cur, b) {
  const used = new Set(b.items.map((i) => i.category.id));
  const options = expenseCategories(ctx).filter((c) => !used.has(c.id)).map((c) => ({ value: c.id, label: `${c.icon} ${c.name}` }));
  if (!options.length) return null;
  const sel = select({ name: 'category', value: ctx.viewState.addCat && options.some((o) => o.value === ctx.viewState.addCat) ? ctx.viewState.addCat : options[0].value, options });
  const amt = amountInput({ name: 'amount' });
  const scope = segmented({
    name: 'scope', value: month < cur ? 'month' : 'default',
    options: [{ value: 'month', label: `${monthLabel(month)} بس` }, { value: 'default', label: 'كل الشهور' }],
  });
  const form = h('form.form.budget-add', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const v = readForm(form);
      if (!v.amount) { setErrors(form, { amount: 'اكتب مبلغ صحيح أكبر من صفر' }); return; }
      const res = ctx.dispatch({ type: 'budget/set', month: v.scope === 'month' ? month : 'default', categoryId: v.category, amount: v.amount });
      if (!res.ok) { setErrors(form, { [res.field === 'categoryId' ? 'category' : 'amount']: res.error }); return; }
      ctx.viewState.addCat = null;
      ctx.toast('اتضافت للميزانية', { type: 'success', duration: 2200 });
    },
  },
  h('div.form-row',
    field({ label: 'التصنيف', name: 'category', control: sel }),
    field({ label: 'الحد الشهري', name: 'amount', control: amt })),
  field({ label: 'تتطبق على', name: 'scope', control: scope }),
  h('div.form-actions', button('إضافة للميزانية', { type: 'submit', variant: 'primary' })));
  return card({ title: 'ضيف تصنيف للميزانية', icon: 'plus', cls: 'budget-add-card', children: form });
}

function unbudgetedCard(ctx, month, b, summary) {
  if (!(b.unbudgetedSpent > 0)) return null;
  const budgeted = new Set(b.items.map((i) => i.category.id));
  const byId = new Map((ctx.state.categories || []).map((c) => [c.id, c]));
  const rows = Object.entries(summary.byCategory)
    .filter(([id, v]) => !budgeted.has(id) && v > 0)
    .sort((a, c) => c[1] - a[1])
    .map(([id, v]) => {
      const c = byId.get(id);
      return h('li.budget-unb-row',
        h('span.emoji', c?.icon || '📦'), h('span.grow', c?.name || 'مصروفات أخرى'),
        amountText(v, { tone: 'neutral' }),
        button('حدّد ميزانية', { variant: 'ghost', size: 'sm', onClick: () => { ctx.viewState.addCat = id; ctx.rerender(); } }));
    });
  return card({
    title: 'مصروفات من غير ميزانية', icon: 'alert', subtitle: 'مصروفات الشهر ده في تصنيفات ملهاش حد',
    cls: 'budget-unbudgeted',
    children: [h('ul.budget-unb-list', rows),
      h('div.budget-unb-total.small', h('span.muted', 'الإجمالي'), amountText(b.unbudgetedSpent, { tone: 'neutral' }))],
  });
}

function guideCard(ctx, month, summary) {
  const est = ctx.state.settings?.estimatedMonthlyIncome || 0;
  const income = summary.income > 0 ? summary.income : est;
  if (!(income > 0)) {
    return card({
      title: `قاعدة ${digitize('50/30/20')}`, icon: 'scale',
      children: h('p.muted', `القاعدة دي دليل بسيط: ${digitize('50')}٪ من دخلك للضروريات، ${digitize('30')}٪ للرغبات، ${digitize('20')}٪ للادخار. سجّل دخلك للشهر ده (أو اكتب دخلك التقديري في الإعدادات) وهنحسبها لك.`),
    });
  }
  const g = rule503020(income);
  const essential = new Set((ctx.state.categories || []).filter((c) => c.essential).map((c) => c.id));
  let needs = 0;
  let wants = 0;
  for (const [id, v] of Object.entries(summary.byCategory)) { if (essential.has(id)) needs += v; else wants += v; }
  const saved = Math.max(0, income - summary.expenses);
  const col = (label, share, goal, actual, tone) => h('div.budget-guide-col',
    h('div.budget-guide-label', label, h('span.muted.small', ` ${pct(share, 0)}`)), // "50%", or "٥٠٪" with Arabic-Indic digits
    h('div.budget-guide-goal', amountText(goal, { tone: 'neutral' })),
    h('div.small', { class: tone }, 'الفعلي: ', amountText(actual, { tone: 'neutral' })));
  return card({
    title: `قاعدة ${digitize('50/30/20')} كدليل`, icon: 'scale',
    subtitle: summary.income > 0 ? `على دخل ${monthLabel(month)}` : 'على دخلك التقديري من الإعدادات',
    children: [
      h('div.budget-guide', col('ضروريات', 50, g.needs, needs, needs > g.needs ? 'budget-over' : 'muted'),
        col('رغبات', 30, g.wants, wants, wants > g.wants ? 'budget-over' : 'muted'),
        col('ادخار', 20, g.savings, saved, saved < g.savings ? 'budget-over' : 'budget-good')),
      h('p.muted.small', 'دي مجرد نقطة بداية، مش قاعدة ثابتة. لو إيجارك أو التزاماتك عالية، عدّل النِّسب على ظروفك.'),
    ],
  });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'budget',
  title: 'الميزانية',
  icon: 'pie',
  render(ctx) {
    const cur = monthKey(ctx.today);
    const vs = ctx.viewState;
    const month = vs.month || cur;
    const b = budgetFor(ctx, month);
    const summary = monthlySummary(ctx.state, month);
    const prev = addMonthKey(month, -1);
    const canCopy = Object.keys(ctx.state.budgets?.[prev] || {}).length > 0 && JSON.stringify(ctx.state.budgets?.[month] || {}) !== JSON.stringify(ctx.state.budgets?.[prev] || {});

    const actions = [
      button('اقترح ميزانية', { variant: 'soft', icon: 'sparkles', onClick: () => openSuggest(ctx) }),
      canCopy ? button(`انسخ ميزانية ${monthLabel(prev)}`, {
        variant: 'secondary', icon: 'repeat', onClick: () => {
          const res = ctx.dispatch({ type: 'budget/copy', from: prev, to: month });
          if (!res.ok) ctx.toast(res.error, { type: 'danger' });
          else ctx.toast('اتنسخت الميزانية', { type: 'success', action: undoAction(ctx.store) }); // right after the dispatch
        },
      }) : null,
    ];

    const root = h('div.page.budget-page',
      pageHeader({ title: 'الميزانية', subtitle: 'حدّد لكل تصنيف حد شهري، وميزان يقولك فاضل كام وتقدر تصرف كام في اليوم.', actions }),
      monthSwitcher(ctx, month, cur));

    if (!b.items.length) {
      root.append(
        emptyState({
          icon: 'pie', title: 'لسه ما حددتش ميزانية',
          message: 'الميزانية هي الحد اللي بتقرر تصرفه على كل بند في الشهر (الأكل، المواصلات، الترفيه…). كده تعرف إنت ماشي كويس ولا لأ قبل ما الشهر يخلص. ابدأ باقتراح من مصاريفك الفعلية، أو ضيف بند بإيدك.',
          action: { label: 'اقترح ميزانية', icon: 'sparkles', onClick: () => openSuggest(ctx) },
        }),
        ...[addCard(ctx, month, cur, b), guideCard(ctx, month, summary)].filter(Boolean));
      return root;
    }

    const over = b.items.filter((i) => i.status === 'over').length;
    root.append(totalsCard(ctx, month, b));
    if (over) {
      // Arabic counting: "تصنيف واحد", "تصنيفين", "٣ تصنيفات", "١١ تصنيف" (never "١ تصنيف" or "٢ تصنيفين").
      const t = investText(ctx.state.settings);
      root.append(alertBox({ tone: 'warning', title: `عدّيت الحد في ${t.count(over, ['تصنيف واحد', 'تصنيفين', 'تصنيفات', 'تصنيف'])}`, message: 'مفيش مشكلة، بس راجع المصاريف اللي جاية أو زوّد الحد لو الرقم كان غير واقعي.' }));
    }
    const sorted = [...b.items].sort((x, y) => y.pct - x.pct);
    root.append(
      h('section.section', sectionTitle('التصنيفات'), h('ul.budget-list.card', sorted.map((it) => categoryRow(ctx, month, cur, it)))),
      ...[unbudgetedCard(ctx, month, b, summary), addCard(ctx, month, cur, b), guideCard(ctx, month, summary)].filter(Boolean));
    return root;
  },
};
