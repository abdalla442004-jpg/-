// الديون: what people owe me and what I owe, with installment schedules, repayments and a details sheet.
import { h } from '../dom.js';
import { date, relative, pct, digitize, money } from '../format.js';
import {
  pageHeader, card, badge, button, iconButton, emptyState, alertBox, progressBar, tabs, amountText, kv, details,
} from '../components/widgets.js';
import { openModal } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import { openDebtForm, openRepayForm } from '../forms/debtForm.js';
import { TX_TYPES } from '../../core/constants.js';
import { convert } from '../../core/fx.js';
import { isCurrencyCode } from '../../core/currencies.js';

const KIND_LABEL = { qard: 'قرض حسن', murabaha: 'مرابحة / تقسيط', other: 'أخرى' };
const SCHEDULE = {
  paid: { label: 'اتسدد', tone: 'success' },
  partial: { label: 'اتسدد جزء', tone: 'warning' },
  overdue: { label: 'متأخر', tone: 'danger' },
  due_soon: { label: 'قرّب', tone: 'info' },
  upcoming: { label: 'جاي', tone: 'neutral' },
};
const PAGE = 50;

const baseOf = (ctx) => ctx.state.settings?.currency || 'EGP';
const curOf = (ctx, d) => (isCurrencyCode(d?.currency) ? d.currency : baseOf(ctx));
const hasTx = (ctx, id) => (ctx.state.transactions || []).some((t) => t.debtId === id);
const verb = (d) => (d.direction === 'owed_to_me' ? 'تحصيل' : 'سداد');

function baseEquiv(ctx, minor, cur) {
  const base = baseOf(ctx);
  if (cur === base) return null;
  return h('span.small.muted.debts-equiv', '≈ ', amountText(convert(minor, cur, base, ctx.state.settings, ctx.today), { tone: 'neutral' }));
}

function dueLabel(ctx, iso) {
  return `${date(iso, 'long')} (${relative(iso, ctx.today)})`;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function closeDebt(ctx, it, closed) {
  const d = it.debt;
  const run = () => {
    const res = ctx.dispatch({ type: 'debt/update', id: d.id, patch: { closed } });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    // Right after the dispatch: undoes only while nothing else changed since (undoAction).
    ctx.toast(closed ? 'اتقفل الدين' : 'اتفتح الدين تاني', { action: undoAction(ctx.store) });
  };
  if (closed && it.outstanding > 0) {
    ctx.confirm({
      title: 'قفل الدين', confirmLabel: 'اقفله',
      message: `لسه متبقي ${money(it.outstanding, { currency: curOf(ctx, d) })} على "${d.person}". لو قفلته هيختفي من القوايم والحسابات. متأكد؟`,
    }).then((ok) => { if (ok) run(); });
  } else run();
}

async function deleteDebt(ctx, it) {
  const d = it.debt;
  if (hasTx(ctx, d.id)) {
    const m = openModal({
      title: 'مينفعش تحذف الدين ده', size: 'sm',
      body: h('div.stack',
        h('p', `الدين مع "${d.person}" عليه معاملات (سلفة أو سداد)، وحذفه هيبوّظ أرصدة حساباتك. الأحسن تقفله وهيختفي من القوايم ويفضل في السجل.`),
        h('div.form-actions',
          button(d.closed ? 'تمام' : 'اقفله بدل الحذف', { variant: 'primary', size: 'lg', onClick: () => { m.close(); if (!d.closed) closeDebt(ctx, it, true); } }),
          button('إلغاء', { variant: 'secondary', size: 'lg', onClick: () => m.close() }))),
    });
    return;
  }
  const ok = await ctx.confirm({ title: 'حذف الدين', danger: true, confirmLabel: 'احذف', message: `هتحذف الدين مع "${d.person}". تقدر تتراجع بعدها.` });
  if (!ok) return;
  const res = ctx.dispatch({ type: 'debt/delete', id: d.id });
  if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
  ctx.toast('اتحذف الدين', { action: undoAction(ctx.store) }); // right after the dispatch
}

// ---------------------------------------------------------------------------
// Details sheet
// ---------------------------------------------------------------------------

function openDetails(ctx, it) {
  const d = it.debt;
  const cur = curOf(ctx, d);
  const txs = (ctx.state.transactions || []).filter((t) => t.debtId === d.id).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const rowLabel = (e) => (String(e.id).endsWith(':rest') ? 'الباقي' : String(e.id).endsWith(':due') ? 'ميعاد السداد' : null);

  const schedule = it.schedule.length
    ? h('ul.debts-schedule', it.schedule.map((e, i) => {
      const st = SCHEDULE[e.status] || SCHEDULE.upcoming;
      return h('li.debts-sched-row', { class: `is-${e.status}` },
        h('span.debts-sched-n', rowLabel(e) ? '•' : digitize(String(i + 1))),
        h('div.debts-sched-main', h('div.strong', e.dueDate ? date(e.dueDate, 'long') : 'من غير ميعاد'),
          h('div.small.muted', rowLabel(e) || (e.dueDate ? relative(e.dueDate, ctx.today) : ''))),
        h('div.debts-sched-amt', amountText(e.amount, { tone: 'neutral', currency: cur }),
          e.paid > 0 && e.remaining > 0 ? h('div.small.muted', 'متبقي ', amountText(e.remaining, { tone: 'neutral', currency: cur })) : null),
        badge(st.label, st.tone));
    }))
    : h('p.muted', 'مفيش أقساط ولا ميعاد محدد للدين ده.');

  const txList = txs.length
    ? h('ul.debts-txs', txs.map((t) => h('li.debts-tx',
      h('div.debts-tx-main', h('div.strong', TX_TYPES[t.type]?.label || 'معاملة'), h('div.small.muted', date(t.date, 'long'), t.note ? ` · ${t.note}` : '')),
      amountText(t.amount, { tone: 'neutral', currency: cur }))))
    : h('p.muted.small', 'مفيش حركات فلوس متسجلة على الدين ده لسه.');

  const m = openModal({
    title: `${d.person}`, size: 'md',
    body: h('div.stack.debts-details',
      h('div.debts-details-badges', badge(KIND_LABEL[d.kind] || 'أخرى', 'neutral'),
        badge(d.direction === 'owed_to_me' ? 'ليا عند الناس' : 'عليا للناس', d.direction === 'owed_to_me' ? 'success' : 'warning'),
        d.closed ? badge('مقفول', 'neutral') : null, it.isOverdue ? badge('متأخر', 'danger') : null),
      h('div.debts-details-kv',
        kv('أصل الدين', amountText(it.principal, { tone: 'neutral', currency: cur })),
        kv(d.direction === 'owed_to_me' ? 'اتحصّل' : 'اتسدد', amountText(it.repaid, { tone: 'neutral', currency: cur })),
        kv('المتبقي', amountText(Math.max(0, it.outstanding), { tone: 'neutral', currency: cur })),
        kv('تاريخ الدين', date(d.date, 'long'))),
      progressBar({ value: it.repaid, max: it.principal || 1, tone: 'success', label: 'نسبة السداد' }),
      d.notes ? h('p.small.muted', d.notes) : null,
      h('h3.debts-h3', 'جدول الأقساط'), schedule,
      h('h3.debts-h3', 'الحركات'), txList,
      h('div.form-actions',
        !d.closed && it.outstanding > 0 ? button(verb(d), { variant: 'primary', size: 'lg', onClick: () => { m.close(); openRepayForm(ctx, d); } }) : null,
        button('تعديل', { variant: 'secondary', size: 'lg', onClick: () => { m.close(); openDebtForm(ctx, { debt: d }); } }))),
  });
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

function debtCard(ctx, it) {
  const d = it.debt;
  const cur = curOf(ctx, d);
  const collecting = d.direction === 'owed_to_me';
  const out = Math.max(0, it.outstanding);
  const tone = it.isOverdue ? 'danger' : 'success';
  return h('article.card.debts-card', { class: d.closed ? 'is-closed' : '', dataset: { debt: d.id } },
    h('div.debts-card-head',
      h('div.debts-card-title', h('h3', d.person),
        h('div.debts-badges', badge(KIND_LABEL[d.kind] || 'أخرى', 'neutral'),
          it.isOverdue ? badge('متأخر', 'danger') : null, d.closed ? badge('مقفول', 'neutral') : null,
          collecting && !d.collectible ? badge('مش متوقع يتحصّل', 'warning') : null)),
      h('div.debts-card-out', h('div.muted.small', 'المتبقي'), amountText(out, { tone: 'neutral', currency: cur, big: true }), baseEquiv(ctx, out, cur))),
    progressBar({ value: it.repaid, max: it.principal || 1, tone, label: `نسبة ${collecting ? 'التحصيل' : 'السداد'}` }),
    h('div.debts-card-meta.small',
      h('span.muted', 'الأصل ', amountText(it.principal, { tone: 'neutral', currency: cur })),
      h('span.muted', collecting ? 'اتحصّل ' : 'اتسدد ', amountText(it.repaid, { tone: 'neutral', currency: cur }), ` (${pct(it.progressPct, 0)})`)),
    it.nextDue && !d.closed
      ? h('div.debts-next', { class: it.isOverdue ? 'is-overdue' : '' },
        h('span.small', it.isOverdue ? 'متأخر من: ' : 'الميعاد الجاي: '),
        h('strong', dueLabel(ctx, it.nextDue.date)), amountText(it.nextDue.amount, { tone: 'neutral', currency: cur }))
      : null,
    h('div.debts-actions',
      !d.closed && out > 0 ? button(verb(d), { variant: 'primary', size: 'sm', icon: collecting ? 'arrowDown' : 'arrowUp', onClick: () => openRepayForm(ctx, d) }) : null,
      button('التفاصيل', { variant: 'soft', size: 'sm', icon: 'list', onClick: () => openDetails(ctx, it) }),
      button('تعديل', { variant: 'ghost', size: 'sm', icon: 'edit', onClick: () => openDebtForm(ctx, { debt: d }) }),
      button(d.closed ? 'فتح' : 'إغلاق', { variant: 'ghost', size: 'sm', icon: d.closed ? 'refresh' : 'check', onClick: () => closeDebt(ctx, it, !d.closed) }),
      iconButton('trash', { label: `حذف دين ${d.person}`, variant: 'danger', onClick: () => deleteDebt(ctx, it) })));
}

function upcomingCard(ctx, upcoming) {
  if (!upcoming.length) return null;
  const itemOf = (id) => (ctx.d.debts.items || []).find((x) => x.debt.id === id);
  const shown = upcoming.slice(0, 8);
  return card({
    title: `مواعيد الـ${digitize('30')} يوم الجاية`, icon: 'clock', cls: 'debts-upcoming',
    children: h('ul.debts-up-list', shown.map((u) => {
      const cur = curOf(ctx, u.debt);
      const collecting = u.debt.direction === 'owed_to_me';
      return h('li.debts-up-row', { class: u.overdue ? 'is-overdue' : '' },
        h('div.debts-up-main', h('div.strong', u.debt.person),
          h('div.small.muted', collecting ? 'ليا عنده' : 'عليا له', ' · ', dueLabel(ctx, u.date))),
        u.overdue ? badge('متأخر', 'danger') : null,
        amountText(u.amount, { tone: 'neutral', currency: cur }),
        button(verb(u.debt), { variant: 'soft', size: 'sm', onClick: () => { const it = itemOf(u.debt.id); openRepayForm(ctx, it ? it.debt : u.debt); } }));
    })),
  });
}

// These are Mizan's own rules (sharia-methodology §13: no verified source in the registry), so the note says so,
// like the debt form and the learn screen; the verse is quoted as the reason for writing debts down.
function note() {
  return alertBox({
    tone: 'info', title: 'عن الديون بالشرع',
    message: `ميزان بيشجعك تكتب الدين وتوثّقه (البقرة: ${digitize('282')}). ومن قواعد ميزان الشرعية: القرض الحسن بيرجع بنفس مبلغه من غير أي زيادة، والمرابحة أو التقسيط بسعر ثابت متفق عليه من الأول، ومفيش غرامة تأخير ولا فايدة.`,
  });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'debts',
  title: 'الديون',
  icon: 'handshake',
  render(ctx) {
    const d = ctx.d.debts;
    const vs = ctx.viewState;
    const tab = vs.tab || 'owed_to_me';
    const base = baseOf(ctx);
    const all = d.items || [];
    const root = h('div.page.debts-page',
      pageHeader({
        title: 'الديون', subtitle: 'اللي ليك عند الناس واللي عليك لهم، بمواعيده وأقساطه.',
        actions: button('دين جديد', { icon: 'plus', onClick: () => openDebtForm(ctx, { direction: tab }) }),
      }));

    if (!all.length) {
      root.append(
        emptyState({
          icon: 'handshake', title: 'مفيش ديون متسجلة',
          message: 'سجّل أي فلوس سلّفتها لحد أو استلفتها، ولو فيها أقساط ضيفها كمان. ميزان هيفكّرك بالمواعيد ويحسب المستحق في الزكاة.',
          action: { label: 'سجّل أول دين', icon: 'plus', onClick: () => openDebtForm(ctx) },
        }),
        note());
      return root;
    }

    const up = upcomingCard(ctx, d.upcoming || []);
    if (up) root.append(up);

    const list = tab === 'owed_to_me' ? d.owedToMe : d.iOwe;
    const t = d.totals;
    const closedList = all.filter((it) => it.debt.closed && it.debt.direction === tab);
    // What the selected tab shows (totals, its debts, its closed debts) is the tab panel: tabs() gives it
    // role="tabpanel", labels it with the selected tab and points that tab's aria-controls at it.
    const panel = h('div.debts-panel', { dataset: { tab } });
    root.append(
      tabs({
        items: [{ id: 'owed_to_me', label: 'ليا عند الناس', count: d.owedToMe.length }, { id: 'i_owe', label: 'عليا للناس', count: d.iOwe.length }],
        active: tab, cls: 'debts-tabs', label: 'أنواع الديون', panel,
        onChange: (id) => { vs.tab = id; vs.shown = PAGE; ctx.rerender(); },
      }),
      panel);

    const total = tab === 'owed_to_me' ? t.receivable : t.payable;
    const overdue = tab === 'owed_to_me' ? t.overdueReceivable : t.overduePayable;
    panel.append(card({
      cls: 'debts-totals', tone: tab === 'owed_to_me' ? 'success' : 'warning',
      children: h('div.debts-totals-row',
        h('div', h('div.muted.small', tab === 'owed_to_me' ? 'إجمالي اللي ليك' : 'إجمالي اللي عليك'), amountText(total, { tone: 'neutral', big: true, currency: base })),
        tab === 'owed_to_me' ? h('div', h('div.muted.small', 'المتوقع تحصيله (للزكاة)'), amountText(t.collectibleReceivable, { tone: 'neutral', currency: base })) : null,
        overdue > 0 ? h('div', h('div.muted.small', 'متأخر'), amountText(overdue, { tone: 'out', currency: base })) : null),
    }));

    if (!list.length) {
      panel.append(emptyState({
        icon: 'handshake',
        title: tab === 'owed_to_me' ? 'مفيش حد ليك عنده فلوس' : 'مفيش عليك ديون',
        message: tab === 'owed_to_me' ? 'لو سلّفت حد فلوس، سجّلها عشان ما تتنسيش وتتحسب في زكاتك.' : 'الحمد لله. لو استلفت أو اشتريت بالتقسيط، سجّله هنا عشان تلتزم بمواعيده.',
        action: { label: tab === 'owed_to_me' ? 'سجّل سلفة' : 'سجّل دين', icon: 'plus', onClick: () => openDebtForm(ctx, { direction: tab }) },
      }));
    } else {
      const shown = vs.shown || PAGE;
      panel.append(h('div.grid.debts-grid', list.slice(0, shown).map((it) => debtCard(ctx, it))));
      if (list.length > shown) panel.append(h('div.center', button('عرض المزيد', { variant: 'secondary', onClick: () => { vs.shown = shown + PAGE; ctx.rerender(); } })));
    }
    if (closedList.length) {
      panel.append(details({ summary: `ديون مقفولة (${digitize(String(closedList.length))})`, children: h('div.grid.debts-grid', closedList.map((it) => debtCard(ctx, it))) }));
    }
    root.append(note());
    return root;
  },
};
