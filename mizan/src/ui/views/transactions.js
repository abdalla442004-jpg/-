// Transactions screen: month switcher with totals, filters kept in ctx.viewState, list grouped by day, CSV export.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, button, iconButton, statCard, card, emptyState, listItem, amountText, badge,
} from '../components/widgets.js';
import { input, select } from '../components/form.js';
import { date as fmtDate, relative, monthLabel, pct, money } from '../format.js';
import { TX_TYPES } from '../../core/constants.js';
import { monthKey, addMonthKey, monthStart, monthEnd, diffDays } from '../../core/dates.js';
import { currencyInfo, isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, convert, currenciesInUse } from '../../core/fx.js';
import { filterTransactions, monthlySummary, summarizeRange } from '../../domain/ledger.js';
import { transactionsToCSV } from '../../data/backup.js';
import { openTxForm } from '../forms/txForm.js';

const PAGE = 50;
const TYPE_GROUPS = {
  expense: ['expense'], income: ['income'], transfer: ['transfer'],
  invest: ['buy', 'sell', 'profit'], giving: ['zakat', 'charity'],
  debt: ['lend', 'borrow', 'repay_in', 'repay_out'], adjust: ['adjust'],
};
const TYPE_FILTER_OPTIONS = [
  { value: '', label: 'كل الأنواع' }, { value: 'expense', label: 'مصروفات' }, { value: 'income', label: 'دخل' },
  { value: 'transfer', label: 'تحويلات' }, { value: 'invest', label: 'استثمار' }, { value: 'giving', label: 'زكاة وصدقات' },
  { value: 'debt', label: 'ديون وسلف' }, { value: 'adjust', label: 'تسويات' },
];
const GIVING_IN = new Set(['income', 'profit']);
const GIVING_OUT = new Set(['expense', 'zakat', 'charity']);

/** Money inside a line of text: blurs with "إخفاء المبالغ" (body.hide-amounts .sensitive), like the other screens. */
const sens = (text) => h('span.sensitive', text);
/** Text parts (strings or nodes) joined with the separator the rows use, ' · '. */
const joinParts = (parts) => parts.flatMap((p, i) => (i ? [' · ', p] : [p]));

function viewStateOf(ctx) {
  const v = ctx.viewState;
  if (v.month === undefined) Object.assign(v, { month: null, allTime: false, type: '', accountId: '', categoryId: '', currency: '', q: '', limit: PAGE });
  return v;
}

export const view = {
  id: 'transactions',
  title: 'المعاملات',
  icon: 'list',
  render(ctx) {
    const vs = viewStateOf(ctx);
    const { state } = ctx;
    const base = baseCurrency(state.settings);
    const inUse = currenciesInUse(state);
    const multi = inUse.length > 1;
    const accounts = new Map(state.accounts.map((a) => [a.id, a]));
    const cats = new Map(state.categories.map((c) => [c.id, c]));
    const holdings = new Map(state.holdings.map((x) => [x.id, x]));
    const debts = new Map(state.debts.map((x) => [x.id, x]));
    const curOf = (accId) => {
      const a = accounts.get(accId);
      return a && isCurrencyCode(a.currency) ? a.currency : base;
    };
    const curMonth = monthKey(ctx.today);
    const lastTx = state.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
    const maxMonth = lastTx && monthKey(lastTx) > curMonth ? monthKey(lastTx) : curMonth;
    const month = () => vs.month || curMonth;

    // ----- row building ----------------------------------------------------
    const titleOf = (t) => {
      const cat = cats.get(t.categoryId);
      const to = accounts.get(t.toAccountId);
      const hold = holdings.get(t.holdingId);
      const debt = debts.get(t.debtId);
      switch (t.type) {
        case 'income': case 'expense': return cat ? cat.name : TX_TYPES[t.type].label;
        case 'transfer': return `تحويل إلى ${to ? to.name : 'حساب'}`;
        case 'buy': return `شراء ${hold ? hold.name : 'استثمار'}`;
        case 'sell': return `بيع ${hold ? hold.name : 'استثمار'}`;
        case 'profit': return `عائد ${hold ? hold.name : 'استثمار'}`;
        case 'zakat': return 'زكاة';
        case 'charity': return t.purification ? 'تطهير مال غير مشروع' : 'صدقة';
        case 'lend': return `سلفة لـ ${debt ? debt.person : 'شخص'}`;
        case 'borrow': return `استلاف من ${debt ? debt.person : 'شخص'}`;
        case 'repay_in': return `استرداد من ${debt ? debt.person : 'شخص'}`;
        case 'repay_out': return `سداد لـ ${debt ? debt.person : 'شخص'}`;
        case 'adjust': return 'تسوية رصيد';
        default: return TX_TYPES[t.type] ? TX_TYPES[t.type].label : 'معاملة';
      }
    };
    const flowSign = (t) => {
      const f = TX_TYPES[t.type] ? TX_TYPES[t.type].flow : 'in';
      if (f === 'in') return 1;
      if (f === 'out') return -1;
      if (f === 'signed') return t.direction === 'out' ? -1 : 1;
      return 0;
    };
    const row = (t) => {
      const cat = cats.get(t.categoryId);
      const acc = accounts.get(t.accountId);
      const cur = curOf(t.accountId);
      const sign = flowSign(t);
      const isCat = (t.type === 'income' || t.type === 'expense') && cat;
      const subParts = [];
      if (t.type === 'transfer') subParts.push(`من ${acc ? acc.name : 'حساب'}`);
      else if (acc) subParts.push(acc.name);
      if (t.note) subParts.push(t.note);
      // Under the amount: what a transfer between two currencies delivered, else the base-currency value of an
      // amount in another currency (at the rate of its own date). Each amount blurs when amounts are hidden.
      const sub = [];
      if (t.type === 'transfer' && t.toAmount && curOf(t.toAccountId) !== cur) {
        sub.push(h('span', 'وصل ', sens(money(t.toAmount, { currency: curOf(t.toAccountId) }))));
      } else if (cur !== base) {
        sub.push(h('span', '≈ ', sens(money(convert(t.amount, cur, base, state.settings, t.date), { currency: base }))));
      }
      const trailing = sign === 0
        ? amountText(t.amount, { tone: 'neutral', currency: cur })
        : amountText(sign * t.amount, { signed: true, tone: sign > 0 ? 'in' : 'out', currency: cur });
      return listItem({
        icon: isCat ? cat.icon : (TX_TYPES[t.type] ? TX_TYPES[t.type].icon : '•'),
        iconBg: isCat && cat.color ? `color-mix(in srgb, ${cat.color} 18%, transparent)` : undefined,
        title: titleOf(t),
        badges: [t.recurringId ? badge('متكررة', 'info') : null].filter(Boolean),
        subtitle: subParts.join(' · '),
        trailing,
        trailingSub: sub.length ? joinParts(sub) : undefined,
        cls: 'transactions-row',
        onClick: () => openTxForm(ctx, { tx: t }),
      });
    };

    // ----- filtering -------------------------------------------------------
    const range = () => (vs.allTime ? { from: '0000-01-01', to: '9999-12-31' } : { from: monthStart(month()), to: monthEnd(month()) });
    const anyFilter = () => !!(vs.type || vs.accountId || vs.categoryId || vs.currency || vs.q.trim());
    const filtered = () => {
      const { from, to } = range();
      const list = filterTransactions(state, {
        from, to, types: vs.type ? TYPE_GROUPS[vs.type] : undefined, accountId: vs.accountId || undefined, categoryId: vs.categoryId || undefined,
      });
      const q = vs.q.trim().toLowerCase();
      return list.filter((t) => {
        if (vs.currency && curOf(t.accountId) !== vs.currency) return false;
        if (!q) return true;
        const hay = [
          t.note, titleOf(t), TX_TYPES[t.type] && TX_TYPES[t.type].label,
          (accounts.get(t.accountId) || {}).name, (accounts.get(t.toAccountId) || {}).name,
          (cats.get(t.categoryId) || {}).name, (holdings.get(t.holdingId) || {}).name, (debts.get(t.debtId) || {}).person,
          String(t.amount / 100),
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      });
    };

    // ----- hosts -----------------------------------------------------------
    const monthHost = h('div.transactions-monthbar');
    const statsHost = h('div.transactions-stats-host');
    const listHost = h('div.transactions-list');

    const paintMonth = () => {
      const m = month();
      const prev = iconButton('chevronRight', { label: 'الشهر اللي فات', variant: 'soft', disabled: vs.allTime, onClick: () => { vs.month = addMonthKey(m, -1); vs.limit = PAGE; paint(); } });
      const next = iconButton('chevronLeft', { label: 'الشهر الجاي', variant: 'soft', disabled: vs.allTime || m >= maxMonth, onClick: () => { vs.month = addMonthKey(m, 1); vs.limit = PAGE; paint(); } });
      monthHost.replaceChildren(...[
        prev,
        h('div.transactions-month-label', { attrs: { 'aria-live': 'polite' } },
          h('strong', vs.allTime ? 'كل الفترة' : monthLabel(m)),
          !vs.allTime && m !== curMonth ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onClick: () => { vs.month = null; vs.limit = PAGE; paint(); } }, 'الشهر الحالي') : null),
        next,
        h('button.btn.btn-sm.transactions-alltime', {
          type: 'button', class: vs.allTime ? 'btn-soft is-on' : 'btn-secondary',           attrs: { 'aria-pressed': String(vs.allTime) },
          onClick: () => { vs.allTime = !vs.allTime; vs.limit = PAGE; paint(); },
        }, 'كل الفترة')].filter(Boolean));
    };

    const paintStats = () => {
      const { from, to } = range();
      const s = vs.allTime ? summarizeRange(state, from, to) : monthlySummary(state, month());
      const earned = (s.income || 0) + (s.investIncome || 0);
      const spent = s.expenses || 0;
      const net = earned - spent;
      const rate = earned > 0 ? Math.max(-999, Math.min(100, (net / earned) * 100)) : null;
      const inRange = state.transactions.some((t) => t.date >= from && t.date <= to && curOf(t.accountId) !== base);
      statsHost.replaceChildren(...[
        h('div.grid-stats.transactions-stats',
          statCard({ label: 'الدخل', value: amountText(earned, { tone: 'in', currency: base }), icon: 'arrowDown', tone: 'success' }),
          statCard({ label: 'المصروفات', value: amountText(spent, { tone: 'out', currency: base }), icon: 'arrowUp', tone: 'danger' }),
          statCard({ label: 'الصافي', value: amountText(net, { tone: net === 0 ? 'neutral' : 'auto', signed: net !== 0, currency: base }), icon: 'scale', tone: net >= 0 ? 'primary' : 'warning' }),
          statCard({
            label: 'نسبة الادخار', value: rate === null ? '—' : pct(rate, 0), icon: 'piggy', tone: 'gold',
            sub: rate === null ? 'مفيش دخل في الفترة دي' : (rate >= 20 ? 'ممتاز، كمّل كده' : rate >= 0 ? 'حاول تزوّدها شوية' : 'صرفت أكتر من دخلك'),
          })),
        multi && inRange
          ? h('p.transactions-note', icon('info', { size: 14 }), ` المبالغ ${inUse.filter((c) => c !== base).map((c) => `بال${currencyInfo(c).short}`).join(' و')} محسوبة ${`بال${currencyInfo(base).short}`} بسعر يومها`)
          : null].filter(Boolean));
    };

    const dayHeader = (iso, items) => {
      const n = diffDays(ctx.today, iso);
      const rel = n >= -1 && n <= 1 ? relative(iso, ctx.today) : '';
      let net = 0;
      let counted = false;
      for (const t of items) {
        const v = convert(t.amount, curOf(t.accountId), base, state.settings, t.date);
        if (GIVING_IN.has(t.type)) { net += v; counted = true; } else if (GIVING_OUT.has(t.type)) { net -= v; counted = true; }
      }
      return h('div.transactions-dayhead',
        h('div.transactions-daytitle', rel ? h('strong', rel) : null, h('span', { class: rel ? 'muted' : 'strong' }, fmtDate(iso))),
        counted ? h('div.transactions-daytotal', h('span.muted.small', 'الصافي'), amountText(net, { signed: net !== 0, tone: net === 0 ? 'neutral' : 'auto', currency: base })) : null);
    };

    const paintList = () => {
      const all = filtered();
      if (!state.transactions.length) {
        listHost.replaceChildren(emptyState({
          icon: 'list', title: 'لسه مسجّلتش أي معاملة',
          message: 'سجّل أول مصروف أو دخل في ثواني، وميزان هيرتّب لك الباقي.',
          action: { label: 'إضافة معاملة', icon: 'plus', onClick: () => openTxForm(ctx) },
        }));
        return;
      }
      if (!all.length) {
        const filtering = anyFilter();
        listHost.replaceChildren(emptyState({
          icon: filtering ? 'search' : 'list',
          title: filtering ? 'مفيش معاملات بالشكل ده' : 'مفيش معاملات في الشهر ده',
          message: filtering ? 'جرّب تغيّر الفلاتر أو البحث، أو جرّب «كل الفترة».' : 'ممكن تضيف معاملة جديدة أو تتنقل لشهر تاني.',
          action: filtering
            ? { label: 'مسح الفلاتر', icon: 'x', onClick: clearFilters }
            : { label: 'إضافة معاملة', icon: 'plus', onClick: () => openTxForm(ctx) },
        }));
        return;
      }
      const shown = all.slice(0, vs.limit);
      const groups = [];
      for (const t of shown) {
        const last = groups[groups.length - 1];
        if (last && last.date === t.date) last.items.push(t); else groups.push({ date: t.date, items: [t] });
      }
      listHost.replaceChildren(...[
        h('div.transactions-count.muted.small', `${all.length === 1 ? 'معاملة واحدة' : `${all.length} معاملة`}${anyFilter() ? ' بعد الفلاتر' : ''}`),
        ...groups.map((g) => h('section.transactions-day', dayHeader(g.date, g.items),
          card({ cls: 'list-card', children: h('div.list', g.items.map(row)) }))),
        all.length > shown.length
          ? h('div.transactions-more', button(`عرض المزيد (${all.length - shown.length})`, { variant: 'secondary', onClick: () => { vs.limit += PAGE; paintList(); } }))
          : null].filter(Boolean));
    };

    const paint = () => { paintMonth(); paintStats(); paintList(); };
    const paintListAndFilters = () => { filterActions.hidden = !anyFilter(); paintList(); };

    // ----- filters ---------------------------------------------------------
    const searchC = input({
      name: 'q', type: 'search', value: vs.q, placeholder: 'ابحث في الملاحظات والأسماء والمبالغ', autocomplete: 'off',
      attrs: { 'aria-label': 'بحث في المعاملات', 'data-focus-key': 'tx-search', enterkeyhint: 'search' },
    });
    let timer = null;
    searchC.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { vs.q = searchC.value; vs.limit = PAGE; paintListAndFilters(); }, 180);
    });
    const typeC = select({ name: 'type', value: vs.type, options: TYPE_FILTER_OPTIONS, onChange: (v) => { vs.type = v; vs.limit = PAGE; paintListAndFilters(); } });
    const accC = select({
      name: 'accountId', value: vs.accountId, placeholder: 'كل الحسابات',
      options: state.accounts.map((a) => ({ value: a.id, label: a.archived ? `${a.name} (مؤرشف)` : a.name })),
      onChange: (v) => { vs.accountId = v; vs.limit = PAGE; paintListAndFilters(); },
    });
    const catC = select({
      name: 'categoryId', value: vs.categoryId, placeholder: 'كل التصنيفات',
      options: [
        ...state.categories.filter((c) => c.kind === 'expense').map((c) => ({ value: c.id, label: c.name, group: 'مصروفات' })),
        ...state.categories.filter((c) => c.kind === 'income').map((c) => ({ value: c.id, label: c.name, group: 'دخل' })),
      ],
      onChange: (v) => { vs.categoryId = v; vs.limit = PAGE; paintListAndFilters(); },
    });
    const curC = multi ? select({
      name: 'currency', value: vs.currency, placeholder: 'كل العملات',
      options: inUse.map((c) => ({ value: c, label: currencyInfo(c).name })),
      onChange: (v) => { vs.currency = v; vs.limit = PAGE; paintListAndFilters(); },
    }) : null;

    function clearFilters() {
      Object.assign(vs, { type: '', accountId: '', categoryId: '', currency: '', q: '', limit: PAGE });
      searchC.value = ''; typeC.value = ''; accC.value = ''; catC.value = '';
      if (curC) curC.value = '';
      paintListAndFilters();
    }

    const exportCsv = async () => {
      const list = filtered();
      if (!list.length) { ctx.toast('مفيش معاملات تتصدّر', { type: 'info' }); return; }
      const res = await ctx.claude.saveFile({
        filename: `mizan-transactions-${ctx.today}.csv`, data: transactionsToCSV(state, list), mime: 'text/csv',
      });
      if (res && res.ok) ctx.toast('اتجهّز ملف المعاملات', { type: 'success' });
      else ctx.toast((res && res.error) || 'مقدرناش نجهّز الملف، جرّب تاني', { type: 'danger' });
    };

    const filterActions = h('div.transactions-filter-actions', { hidden: !anyFilter() },
      h('button.btn.btn-ghost.btn-sm', { type: 'button', onClick: clearFilters }, icon('x', { size: 14 }), ' مسح الفلاتر'));
    const filters = h('div.transactions-filters',
      h('div.transactions-search', icon('search', { size: 18 }), searchC),
      h('div.transactions-selects', typeC, accC, catC, curC),
      filterActions);

    const root = h('div.page.transactions-page',
      pageHeader({
        title: 'المعاملات',
        subtitle: 'كل فلوسك الداخلة والخارجة في مكان واحد',
        actions: [
          button('تصدير CSV', { variant: 'secondary', icon: 'download', onClick: exportCsv }),
          button('معاملة جديدة', { variant: 'primary', icon: 'plus', onClick: () => openTxForm(ctx) }),
        ],
      }),
      ...(state.transactions.length ? [monthHost, statsHost, filters] : []), listHost);
    paint();
    return root;
  },
};
