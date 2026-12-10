// Accounts screen: total liquid money, three ledger buckets with subtotals, one card per account, archived section.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, button, iconButton, card, badge, amountText, emptyState, alertBox, details,
} from '../components/widgets.js';
import { confirmDialog } from '../components/modal.js';
import { money, pct, date as fmtDate, num } from '../format.js';
import { ACCOUNT_TYPES } from '../../core/constants.js';
import { currencyInfo, isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, convert, rateFor, sumInBase, currenciesInUse, fxStatus } from '../../core/fx.js';
import { resolveAccountBucket, activeGoalIds } from '../../domain/ledger.js';
import { openAccountForm, openReconcileForm } from '../forms/accountForm.js';
import { openTxForm } from '../forms/txForm.js';

const BUCKETS = [
  { id: 'operating', title: 'تشغيلي', hint: 'فلوس الصرف اليومي لحد المرتب الجاي', tone: 'primary' },
  { id: 'emergency', title: 'صندوق الطوارئ', hint: 'للظروف المفاجئة بس: مرض، فقد شغل، عطل كبير', tone: 'warning' },
  { id: 'goal', title: 'مخصص لأهداف', hint: 'فلوس ليها غرض محدد زي العمرة أو العربية', tone: 'gold' },
];

export const view = {
  id: 'accounts',
  title: 'الحسابات',
  icon: 'wallet',
  render(ctx) {
    const { state, d } = ctx;
    const settings = state.settings;
    const base = baseCurrency(settings);
    const inUse = currenciesInUse(state);
    const multi = inUse.length > 1;
    const goals = new Map(state.goals.map((g) => [g.id, g]));
    const goalIds = activeGoalIds(state);
    const curOf = (a) => (isCurrencyCode(a.currency) ? a.currency : base);
    const bal = (a) => d.balances[a.id] || 0;
    const active = state.accounts.filter((a) => !a.archived);
    const archived = state.accounts.filter((a) => a.archived);
    const toBaseSum = (list) => sumInBase(list.map((a) => ({ amount: bal(a), currency: curOf(a) })), settings, ctx.today);

    const archive = (a, value) => {
      const res = ctx.dispatch({ type: 'account/update', id: a.id, patch: { archived: value } });
      if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
      ctx.toast(value ? 'اتأرشف الحساب' : 'اتسترجع الحساب', { type: 'success', action: { label: 'تراجع', onClick: () => ctx.store.undo() } });
    };

    const remove = async (a) => {
      const ok = await confirmDialog({
        title: 'حذف الحساب', message: `هتحذف حساب «${a.name}» نهائيًا. لو عليه معاملات مش هيتحذف.`, confirmLabel: 'احذف', danger: true,
      });
      if (!ok) return;
      const res = ctx.dispatch({ type: 'account/delete', id: a.id });
      if (res.ok) {
        ctx.toast('اتحذف', { action: { label: 'تراجع', onClick: () => ctx.store.undo() } });
        return;
      }
      const goArchive = await confirmDialog({
        title: 'مينفعش يتحذف', message: res.error || 'الحساب ده مستخدم.', confirmLabel: a.archived ? 'تمام' : 'أرشفة الحساب', cancelLabel: 'إلغاء',
      });
      if (goArchive && !a.archived) archive(a, true);
    };

    const accountCard = (a) => {
      const cur = curOf(a);
      const b = bal(a);
      const t = ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.other;
      const goal = a.goalId ? goals.get(a.goalId) : null;
      const bucket = resolveAccountBucket(a, goalIds);
      const badges = [
        a.isEmergencyFund || bucket === 'emergency' ? badge('طوارئ', 'warning') : null,
        goal ? badge(`هدف «${goal.name}»`, 'gold') : null,
        a.type === 'savings' && a.expectedReturnPct ? badge(`عائد متوقع ${pct(a.expectedReturnPct, 1)} سنويًا`, 'info') : null,
        a.archived ? badge('مؤرشف', 'neutral') : null,
      ].filter(Boolean);
      let baseLine = null;
      if (cur !== base) {
        const r = rateFor(settings, cur, ctx.today);
        baseLine = h('div.accounts-base',
          h('span.muted', '≈ '), h('span.amount', money(convert(b, cur, base, settings, ctx.today), { currency: base })),
          h('span.muted.small', r.estimated
            ? ` بسعر تقريبي (${num(r.rate, 2)}). حدّد السعر الفعلي من الإعدادات.`
            : ` بسعر ${num(r.rate, 2)}${r.date ? ` (${fmtDate(r.date, 'short')})` : ''}`));
      }
      const actions = a.archived
        ? [
          button('استرجاع', { variant: 'soft', size: 'sm', icon: 'refresh', onClick: () => archive(a, false) }),
          button('حذف', { variant: 'danger-soft', size: 'sm', icon: 'trash', onClick: () => remove(a) }),
        ]
        : [
          button('تحويل', { variant: 'soft', size: 'sm', icon: 'transfer', onClick: () => openTxForm(ctx, { type: 'transfer', prefill: { type: 'transfer', accountId: a.id } }) }),
          button('تسوية الرصيد', { variant: 'ghost', size: 'sm', icon: 'scale', onClick: () => openReconcileForm(ctx, a) }),
          button('تعديل', { variant: 'ghost', size: 'sm', icon: 'edit', onClick: () => openAccountForm(ctx, { account: a }) }),
          h('span.accounts-actions-end',
            iconButton('lock', { label: 'أرشفة', variant: 'ghost', size: 18, onClick: () => archive(a, true) }),
            iconButton('trash', { label: 'حذف', variant: 'ghost', size: 18, cls: 'accounts-del', onClick: () => remove(a) })),
        ];
      return h('article.card.accounts-card', { dataset: { accountId: a.id }, style: a.color ? { '--accounts-color': a.color } : undefined, class: a.color ? 'has-color' : '' },
        h('div.accounts-card-head',
          h('span.accounts-card-icon', { 'aria-hidden': 'true' }, t.icon),
          h('div.accounts-card-title', h('h3.accounts-name', a.name), h('div.muted.small', t.label))),
        h('div.accounts-balance', amountText(b, { tone: b < 0 ? 'out' : 'neutral', big: true, currency: cur }), baseLine),
        badges.length ? h('div.accounts-badges', badges) : null,
        a.notes ? h('p.accounts-notes.muted.small', a.notes) : null,
        h('div.accounts-actions', actions));
    };

    const bucketSection = (bk) => {
      const list = active.filter((a) => resolveAccountBucket(a, goalIds) === bk.id);
      let body;
      if (list.length) body = h('div.grid.accounts-grid', list.map(accountCard));
      else if (bk.id === 'emergency') {
        body = h('p.accounts-empty', 'لسه معندكش صندوق طوارئ. اعمل حساب توفير إسلامي وعلّم عليه «صندوق الطوارئ»، أو علّم حساب موجود من تعديله.');
      } else if (bk.id === 'goal') {
        body = h('p.accounts-empty', 'مفيش حساب مخصص لهدف. ربط حساب بهدف بيخلّي تقدّمك ناحيته واضح (من تعديل الحساب).');
      } else body = h('p.accounts-empty', 'مفيش حسابات تشغيلية. ضيف حساب كاش أو بنك لفلوس الصرف اليومي.');
      return h('section.section.accounts-bucket', { dataset: { bucket: bk.id } },
        h('div.accounts-bucket-head',
          h('div', h('h2.section-title', bk.title), h('p.muted.small', bk.hint)),
          list.length ? h('div.accounts-subtotal', h('span.muted.small', 'الإجمالي'), amountText(toBaseSum(list), { tone: 'neutral', currency: base })) : null),
        body);
    };

    // ----- "by currency" summary (only when more than one currency is in use) ---------
    let currencyCard = null;
    if (multi) {
      const st = d.fx || fxStatus(state, ctx.today);
      const rateOf = new Map((st.rates || []).map((r) => [r.code, r]));
      currencyCard = card({
        title: 'حسب العملة', icon: 'coins', cls: 'accounts-bycur',
        actions: button('تحديث سعر الصرف', { variant: 'ghost', size: 'sm', icon: 'refresh', onClick: () => ctx.navigate('settings', { section: 'fx' }) }),
        children: h('div.accounts-curlist', inUse.map((code) => {
          const list = active.filter((a) => curOf(a) === code);
          const total = list.reduce((s, a) => s + bal(a), 0);
          const r = rateOf.get(code);
          let rateText = '';
          if (code !== base) {
            if (r && !r.missing && !r.estimated) rateText = `1 ${currencyInfo(code).short} = ${num(r.rate, 2)} ${currencyInfo(base).short}${r.stale ? ' (السعر قديم)' : ''}`;
            else rateText = 'مفيش سعر محفوظ، بنستخدم سعر تقريبي';
          }
          return h('div.accounts-curitem',
            h('div', h('div.strong', currencyInfo(code).name), rateText ? h('div.muted.small', rateText) : h('div.muted.small', 'العملة الأساسية')),
            amountText(total, { tone: total < 0 ? 'out' : 'neutral', currency: code }));
        })),
      });
    }

    // ----- assemble ----------------------------------------------------------
    const total = toBaseSum(active);
    const hero = h('section.card.card-primary.accounts-hero',
      h('div.accounts-hero-main',
        h('div.accounts-hero-label', icon('wallet', { size: 18 }), ' إجمالي فلوسك السائلة'),
        h('div.accounts-hero-total', amountText(total, { tone: 'neutral', big: true, currency: base })),
        h('div.accounts-hero-sub', `${active.length === 1 ? 'حساب واحد' : `${active.length} حسابات`}${multi ? ' · بالعملة الأساسية بسعر النهارده' : ''}`)));

    const hint = alertBox({
      tone: 'info', title: 'إزاي بنقسّم الحسابات؟',
      message: 'التشغيلي للصرف اليومي، وصندوق الطوارئ للظروف المفاجئة، والمخصص للأهداف لفلوس ليها غرض. صندوق الطوارئ لازم يقعد في وعاء حلال وسائل تسحب منه في أي وقت (حساب توفير إسلامي أو كاش)، مش في استثمار ممكن ينزل وقت ما تحتاجه.',
    });

    const root = h('div.page.accounts-page',
      pageHeader({
        title: 'الحسابات',
        subtitle: 'فلوسك فين، وكل حساب بيخدم إيه',
        actions: [button('حساب جديد', { variant: 'primary', icon: 'plus', onClick: () => openAccountForm(ctx) })],
      }));

    if (!state.accounts.length) {
      root.append(emptyState({
        icon: 'wallet', title: 'لسه مضفتش أي حساب',
        message: 'ابدأ بحساب كاش أو حساب البنك اللي بتصرف منه، وسجّل رصيده الحالي.',
        action: { label: 'إضافة حساب', icon: 'plus', onClick: () => openAccountForm(ctx) },
      }));
      return root;
    }

    root.append(...[hero, currencyCard, hint, ...BUCKETS.map(bucketSection)].filter(Boolean));
    if (archived.length) {
      root.append(h('section.section.accounts-archived',
        details({ summary: `الحسابات المؤرشفة (${archived.length})`, children: h('div.grid.accounts-grid', archived.map(accountCard)) })));
    }
    return root;
  },
};
