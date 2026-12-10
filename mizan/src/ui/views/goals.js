// الأهداف: savings goals with progress, pacing status and linked accounts / holdings.
import { h } from '../dom.js';
import { date, digitize, money, pct } from '../format.js';
import {
  pageHeader, card, badge, button, iconButton, emptyState, alertBox, progressBar, ring, amountText, kv,
} from '../components/widgets.js';
import { undoAction } from '../components/toast.js';
import { openGoalForm, openLinkToGoalForm } from '../forms/goalForm.js';
import { ACCOUNT_TYPES, ASSET_CLASSES } from '../../core/constants.js';
import { convert } from '../../core/fx.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { addMonths } from '../../core/dates.js';

const STATUS = {
  done: { label: 'تم', tone: 'success' },
  overdue: { label: 'متأخر', tone: 'danger' },
  on_track: { label: 'ماشي كويس', tone: 'success' },
  behind: { label: 'محتاج تزوّد', tone: 'warning' },
  no_date: { label: 'من غير تاريخ', tone: 'neutral' },
};
const HORIZON = {
  short: { label: 'قصير', tone: 'info' },
  medium: { label: 'متوسط', tone: 'primary' },
  long: { label: 'طويل', tone: 'gold' },
};
const PRIORITY = { 1: 'أولوية عالية', 2: 'أولوية متوسطة', 3: 'أولوية منخفضة' };

const baseOf = (ctx) => ctx.state.settings?.currency || 'EGP';
const goalCurrency = (ctx, g) => (isCurrencyCode(g?.currency) ? g.currency : baseOf(ctx));

/**
 * Time left until a goal's date as readable Arabic text, counted in calendar months: 10 Dec -> 10 Jan is "شهر"
 * (in average months of 30.4 days those 31 days would round up to "شهرين"); a part of a month counts as a month.
 */
function monthsText(today, target) {
  if (!target) return 'من غير ميعاد';
  if (target <= today) return 'الميعاد جه';
  if (target < addMonths(today, 1)) return 'أقل من شهر';
  const [y1, m1] = today.split('-').map(Number);
  const [y2, m2] = target.split('-').map(Number);
  let total = (y2 - y1) * 12 + (m2 - m1); // today plus this many months falls in the target's month
  if (addMonths(today, total) < target) total += 1; // ...before the target's day: the part month counts
  const years = Math.floor(total / 12);
  const months = total % 12;
  const mTxt = (n) => (n === 1 ? 'شهر' : n === 2 ? 'شهرين' : n <= 10 ? `${digitize(String(n))} شهور` : `${digitize(String(n))} شهر`);
  // Arabic counting, like the months: "٣ سنين" up to ten, then "١٥ سنة" (never "١٥ سنين").
  const yTxt = (n) => (n === 1 ? 'سنة' : n === 2 ? 'سنتين' : n <= 10 ? `${digitize(String(n))} سنين` : `${digitize(String(n))} سنة`);
  if (!years) return mTxt(months);
  return months ? `${yTxt(years)} و${mTxt(months)}` : yTxt(years);
}

function linkedChips(ctx, it) {
  const chipsList = [];
  for (const x of it.linkedAccounts || []) {
    const c = isCurrencyCode(x.account.currency) ? x.account.currency : baseOf(ctx);
    chipsList.push(h('li.goals-link-chip', h('span.emoji', ACCOUNT_TYPES[x.account.type]?.icon || '🏦'), h('span', x.account.name),
      h('span.amount.muted', money(x.balance, { currency: c }))));
  }
  for (const x of it.linkedHoldings || []) {
    const c = isCurrencyCode(x.holding.currency) ? x.holding.currency : baseOf(ctx);
    chipsList.push(h('li.goals-link-chip', h('span.emoji', ASSET_CLASSES[x.holding.assetClass]?.icon || '📈'), h('span', x.holding.name),
      h('span.amount.muted', money(x.value, { currency: c }))));
  }
  if (!chipsList.length) {
    return h('p.small.muted.goals-no-links', 'لسه مفيش حساب أو استثمار مربوط بالهدف. اربط حصّالة أو حساب توفير عشان التقدم يتحسب لوحده.');
  }
  return h('ul.goals-links', chipsList);
}

function goalCard(ctx, it) {
  const g = it.goal;
  const cur = goalCurrency(ctx, g);
  const base = baseOf(ctx);
  const st = STATUS[it.status] || STATUS.no_date;
  const tone = it.status === 'done' || it.status === 'on_track' ? 'success' : it.status === 'overdue' ? 'danger' : it.status === 'behind' ? 'warning' : 'primary';
  const baseTarget = cur !== base ? convert(g.targetAmount, cur, base, ctx.state.settings, ctx.today) : null;

  const doDelete = async () => {
    const ok = await ctx.confirm({
      title: 'حذف الهدف', danger: true, confirmLabel: 'احذف',
      message: `هتحذف هدف "${g.name}". الحسابات والاستثمارات المربوطة به هتفضل زي ما هي، بس هتتفك من الهدف. تقدر تتراجع بعدها.`,
    });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'goal/delete', id: g.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    // Right after the dispatch: brings the goal (and its links) back only while nothing else changed since.
    ctx.toast('اتحذف الهدف', { action: undoAction(ctx.store) });
  };

  return h('article.card.goals-card', { dataset: { goal: g.id } },
    h('div.goals-card-head',
      h('span.goals-card-icon.emoji', g.icon || '🎯'),
      h('div.goals-card-title', h('h3', g.name),
        h('div.goals-badges', badge(st.label, st.tone),
          g.targetDate ? badge(`مدى ${HORIZON[it.horizon]?.label || ''}`, HORIZON[it.horizon]?.tone || 'neutral') : null,
          h('span.small.muted', PRIORITY[g.priority] || ''))),
      ring({ value: it.progressPct, size: 76, tone, label: pct(it.progressPct, 0) })),
    h('div.goals-amounts',
      h('div', h('div.muted.small', 'المتجمّع'), amountText(it.current, { tone: 'neutral', currency: cur })),
      h('div', h('div.muted.small', 'الهدف'), amountText(g.targetAmount, { tone: 'neutral', currency: cur }),
        baseTarget !== null ? h('div.small.muted', '≈ ', amountText(baseTarget, { tone: 'neutral' })) : null)),
    progressBar({ value: it.current, max: g.targetAmount || 1, tone, label: g.name }),
    it.status === 'done'
      ? h('p.goals-done.small', 'ما شاء الله، وصلت للمبلغ المطلوب. تقدر تصرفه في هدفه أو تعدّل الهدف.')
      : h('div.goals-meta',
        kv('المتبقي', amountText(it.remaining, { tone: 'neutral', currency: cur })),
        kv('الميعاد', g.targetDate ? `${date(g.targetDate, 'long')} (${monthsText(ctx.today, g.targetDate)})` : 'من غير تاريخ'),
        g.targetDate ? kv('المطلوب كل شهر', amountText(it.monthlyRequired, { tone: 'neutral', currency: cur })) : null),
    linkedChips(ctx, it),
    h('div.goals-actions',
      button('ربط حساب أو استثمار', { variant: 'soft', size: 'sm', icon: 'plus', onClick: () => openLinkToGoalForm(ctx, g) }),
      button('تعديل', { variant: 'ghost', size: 'sm', icon: 'edit', onClick: () => openGoalForm(ctx, { goal: g }) }),
      iconButton('trash', { label: `حذف هدف ${g.name}`, variant: 'danger', onClick: doDelete })));
}

export const view = {
  id: 'goals',
  title: 'الأهداف',
  icon: 'target',
  render(ctx) {
    const items = ctx.d.goals || [];
    const root = h('div.page.goals-page',
      pageHeader({
        title: 'الأهداف',
        subtitle: 'حدّد اللي نفسك فيه وميزان يحسب لك تحوّش كام كل شهر.',
        actions: button('هدف جديد', { icon: 'plus', onClick: () => openGoalForm(ctx) }),
      }));

    if (!items.length) {
      root.append(emptyState({
        icon: 'target', title: 'لسه مفيش أهداف',
        message: 'اكتب اللي بتحوّش عشانه: عمرة، عربية، جواز سفر، شقة… وحدّد المبلغ والميعاد، وميزان يقولك محتاج تحوّش كام كل شهر ويتابع تقدمك.',
        action: { label: 'ضيف أول هدف', icon: 'plus', onClick: () => openGoalForm(ctx) },
      }));
    } else {
      const base = baseOf(ctx);
      let monthlyBase = 0;
      for (const it of items) {
        if (it.goal.targetDate && it.remaining > 0) monthlyBase += convert(it.monthlyRequired, goalCurrency(ctx, it.goal), base, ctx.state.settings, ctx.today);
      }
      if (monthlyBase > 0) {
        root.append(card({
          cls: 'goals-summary', tone: 'primary',
          children: h('div.row-between',
            h('div', h('div.muted.small', 'المطلوب تحوّشه كل شهر عشان تلحق كل أهدافك'), amountText(monthlyBase, { tone: 'neutral', big: true })),
            h('span.small.muted', 'بالعملة الأساسية')),
        }));
      }
      root.append(h('div.grid.goals-grid', items.map((it) => goalCard(ctx, it))));
    }

    root.append(alertBox({
      tone: 'info', title: 'فلوس الأهداف مفصولة',
      message: 'الفلوس المخصصة لهدف بتتحسب لوحدها ومش من فلوس الصرف اليومي، وبتتوزّع على استثمارات تناسب مدة الهدف (قصير بسيولة عالية، طويل بنمو). ده بيتم في شاشة وزّع فلوسك.',
      action: { label: 'افتح وزّع فلوسك', onClick: () => ctx.navigate('plan') },
    }));
    return root;
  },
};
