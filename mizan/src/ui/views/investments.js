// Investments screen: portfolio summary, allocation, drift, metal prices, maturities and the holdings list,
// with a details sheet per holding. Reads ctx.d.portfolio; changes data only through ctx.dispatch.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, card, statCard, badge, button, alertBox, emptyState, amountText, kv, progressBar, sectionTitle,
} from '../components/widgets.js';
import { donutChart } from '../components/charts.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { undoAction } from '../components/toast.js';
import {
  money, moneyCompact, num, pct, qty as fmtQty, date as fmtDate, relative, currencyName,
} from '../format.js';
import {
  ASSET_CLASSES, BUCKETS, LIQUIDITY_LEVELS, PRICE_SOURCES, RISK_PROFILES, SHARIA_STATUS, TX_TYPES,
} from '../../core/constants.js';
import { INVEST_DEFAULTS } from '../../core/investDefaults.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency } from '../../core/fx.js';
import { diffDays, isValidISO } from '../../core/dates.js';
import { getDerived } from '../../domain/derive.js';
import { getAdvice } from '../../domain/advice.js';
import { openHoldingForm, shariaBadge, classReturnNote } from '../forms/holdingForm.js';
import { readinessSubtitle } from '../advice/common.js';
import {
  openInvestTxForm, openPriceForm, openMetalPricesForm, isMoneyUnit, currencyOf, unitLabel,
} from '../forms/investTxForm.js';

const PAGE = 50;
const STALE_METAL_DAYS = 7;
const HALAL_STARTERS = ['islamic_savings', 'money_market', 'islamic_deposit', 'sukuk', 'gold', 'equity_fund'];
const METAL_ROWS = [
  { key: 'gold24', label: 'ذهب عيار 24' },
  { key: 'gold21', label: 'ذهب عيار 21' },
  { key: 'gold18', label: 'ذهب عيار 18' },
  { key: 'silver', label: 'فضة' },
];

const sens = (text) => h('span.sensitive', text);
const signedPct = (n) => `${n > 0 ? '+' : ''}${pct(n, Math.abs(n) >= 10 ? 0 : 1)}`;
const toneOf = (n) => (n > 0 ? 'in' : n < 0 ? 'out' : 'neutral');

/** Base-currency value of a portfolio row (domain may add valueBase; before that value is the base value). */
const baseValue = (it) => (it.valueBase ?? (it.position && it.position.valueBase) ?? it.value);

function colorTint(color) { return { '--inv-c': color }; }

function maturityText(it, today) {
  if (it.daysToMaturity === null || it.daysToMaturity === undefined) return null;
  const when = it.holding.maturityDate;
  if (it.daysToMaturity < 0) return { text: `استحق ${relative(when, today)}`, tone: 'danger' };
  if (it.daysToMaturity === 0) return { text: 'يستحق النهارده', tone: 'warning' };
  return { text: `يستحق ${relative(when, today)} (${fmtDate(when, 'short')})`, tone: it.daysToMaturity <= 60 ? 'warning' : 'neutral' };
}

// ---------------------------------------------------------------------------
// Holdings list
// ---------------------------------------------------------------------------

function holdingRow(ctx, it, base) {
  const hd = it.holding;
  const cur = currencyOf(ctx.state, hd);
  const cls = it.cls;
  const moneyUnit = isMoneyUnit(hd.unit);
  const mt = maturityText(it, ctx.today);
  const status = SHARIA_STATUS[hd.shariaStatus] ? hd.shariaStatus : 'review';
  const hasCost = it.costBasis > 0;
  const sub = [];
  if (!moneyUnit && it.position.quantity > 0) sub.push(fmtQty(it.position.quantity, unitLabel(hd.unit, cur)));
  if (it.xirrPct !== null && it.xirrPct !== undefined) sub.push(`عائد سنوي معدّل ${signedPct(it.xirrPct)}`);
  if (hd.archived) sub.push('مؤرشف');
  const el = h('div.inv-row.is-clickable', {
    role: 'button', tabIndex: 0, dataset: { holding: hd.id },
    onClick: () => openHoldingSheet(ctx, hd.id),
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHoldingSheet(ctx, hd.id); } },
  },
  h('span.inv-row-icon', { style: colorTint(cls.color) }, h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, cls.icon)),
  h('div.inv-row-main',
    h('div.inv-row-title', h('span.inv-row-name', hd.name),
      h('span.inv-badges',
        h('span.badge.inv-class-badge', { style: colorTint(cls.color) }, h('span.inv-class-dot'), cls.short),
        status !== 'compliant' ? shariaBadge(status) : null)),
    sub.length ? h('div.inv-row-sub', sub.join(' · ')) : null,
    mt ? h('div.inv-row-sub', { class: `inv-mat inv-mat-${mt.tone}` }, icon('clock', { size: 14 }), mt.text) : null),
  h('div.inv-row-end',
    h('div.inv-row-value', amountText(it.value, { currency: cur, tone: 'neutral' })),
    cur !== base ? h('div.inv-row-base', '≈ ', sens(money(baseValue(it), { currency: base }))) : null,
    hasCost ? h('div.inv-row-gain', { class: `is-${toneOf(it.unrealizedGain)}` },
      sens(`${it.unrealizedGain > 0 ? '+' : ''}${money(it.unrealizedGain, { currency: cur })}`), ` (${signedPct(it.unrealizedPct)})`) : null),
  h('span.list-chev', icon('chevronLeft', { size: 16 })));
  return el;
}

// ---------------------------------------------------------------------------
// Details sheet of one holding (re-renders itself when the store changes)
// ---------------------------------------------------------------------------

export function openHoldingSheet(ctx, holdingId) {
  const host = h('div.inv-sheet');
  let shown = 10;
  let unsub = null;
  let modal = null;

  const render = () => {
    const s = ctx.store.getState();
    const hd = s.holdings.find((x) => x.id === holdingId);
    const d = getDerived(s, ctx.today);
    const it = hd && d.portfolio.items.find((i) => i.holding.id === holdingId);
    if (!hd || !it) { if (modal) modal.close(); return; }
    const base = baseCurrency(s.settings);
    const cur = currencyOf(s, hd);
    const cls = it.cls;
    const pos = it.position;
    const moneyUnit = isMoneyUnit(hd.unit);
    const uLabel = unitLabel(hd.unit, cur);
    const mt = maturityText(it, ctx.today);
    const txs = s.transactions.filter((t) => t.holdingId === hd.id)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(b.createdAt).localeCompare(String(a.createdAt))));
    const m = (v) => amountText(v, { currency: cur, tone: 'neutral' });
    const mg = (v) => amountText(v, { currency: cur, signed: true });
    const metal = PRICE_SOURCES[hd.priceSource] && PRICE_SOURCES[hd.priceSource].metal;
    const bucketLabel = hd.goalId ? `هدف: ${(s.goals.find((g) => g.id === hd.goalId) || {}).name || 'محذوف'}` : (BUCKETS[it.bucket] || {}).label;
    const status = SHARIA_STATUS[hd.shariaStatus] ? hd.shariaStatus : 'review';
    const held = pos.quantity > 0;

    const head = h('div.inv-sheet-head',
      h('span.inv-row-icon.inv-row-icon-lg', { style: colorTint(cls.color) }, h('span.emoji', cls.icon)),
      h('div.inv-sheet-title',
        h('strong', hd.name),
        h('span.muted.small', [cls.label, hd.institution].filter(Boolean).join(' · ')),
        h('span.inv-badges', shariaBadge(status), hd.archived ? badge('مؤرشف', 'neutral') : null,
          cur !== base ? badge(currencyName(cur), 'info') : null)));

    const grid = h('div.inv-kv-grid',
      kv('القيمة الحالية', m(it.value)),
      cur !== base ? kv('تعادل بعملتك الأساسية', m2(baseValue(it), base)) : null,
      kv('التكلفة', m(it.costBasis)),
      moneyUnit ? null : kv('الكمية', fmtQty(pos.quantity, uLabel)),
      moneyUnit ? null : kv('متوسط التكلفة للوحدة', pos.quantity > 0 ? sens(money(Math.round(pos.avgCost), { currency: cur })) : '—'),
      moneyUnit ? null : kv('السعر الحالي', pos.price != null ? sens(money(Math.round(pos.price), { currency: cur })) : 'مش مسجل'),
      kv('ربح / خسارة غير محققة', it.costBasis > 0 ? h('span', mg(it.unrealizedGain), ` (${signedPct(it.unrealizedPct)})`) : '—'),
      kv('ربح محقق من البيع', mg(it.realizedGain)),
      kv('أرباح موزعة', m(it.income)),
      kv('إجمالي العائد', pos.invested > 0 ? h('span', mg(it.totalReturn), ` (${signedPct(it.totalReturnPct)})`) : '—'),
      kv('العائد السنوي المعدّل', it.xirrPct !== null && it.xirrPct !== undefined ? signedPct(it.xirrPct) : 'محتاج 30 يوم على الأقل'),
      kv('العائد المتوقع (غير مضمون)', `${pct(it.expectedReturnPct, 1)} سنويًا`),
      kv('دخل سنوي متوقع', m(it.expectedAnnualIncome)),
      kv('الغرض', bucketLabel || '—'),
      kv('السيولة', (LIQUIDITY_LEVELS[hd.liquidity] || {}).label || '—'),
      mt ? kv('الاستحقاق', mt.text) : null,
      kv('نسبة الزكاة', pct(hd.zakatablePct, 0)),
      hd.purificationPct > 0 ? kv('نسبة التطهير', pct(hd.purificationPct, 1)) : null);

    const priceNote = metal
      ? h('p.small.muted', 'السعر بيتحسب من أسعار المعادن في الإعدادات.')
      : hd.priceDate ? h('p.small.muted', `آخر تحديث للسعر ${fmtDate(hd.priceDate)}.`) : null;

    const actions = h('div.inv-actions',
      button('شراء المزيد', { variant: 'primary', size: 'sm', icon: 'plus', onClick: () => openInvestTxForm(ctx, { holdingId: hd.id, type: 'buy' }) }),
      button('بيع', { variant: 'secondary', size: 'sm', icon: 'minus', disabled: !held, onClick: () => openInvestTxForm(ctx, { holdingId: hd.id, type: 'sell' }) }),
      button('تسجيل أرباح', { variant: 'secondary', size: 'sm', icon: 'coins', onClick: () => openInvestTxForm(ctx, { holdingId: hd.id, type: 'profit' }) }),
      button('تحديث السعر', { variant: 'secondary', size: 'sm', icon: 'refresh', onClick: () => (metal ? openMetalPricesForm(ctx) : openPriceForm(ctx, hd)) }),
      button('تعديل', { variant: 'ghost', size: 'sm', icon: 'edit', onClick: () => openHoldingForm(ctx, { holding: hd }) }),
      button(hd.archived ? 'إلغاء الأرشفة' : 'أرشفة', { variant: 'ghost', size: 'sm', onClick: () => archive(hd) }),
      button('حذف', { variant: 'danger-soft', size: 'sm', icon: 'trash', onClick: () => remove(hd) }));

    const txList = txs.length
      ? h('div.list.inv-tx-list', txs.slice(0, shown).map((t) => {
        const label = (TX_TYPES[t.type] || {}).label || '';
        const sign = t.type === 'buy' ? -1 : 1;
        return h('div.list-item.is-clickable.inv-tx', {
          role: 'button', tabIndex: 0, dataset: { tx: t.id },
          onClick: () => openInvestTxForm(ctx, { tx: t }),
          onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openInvestTxForm(ctx, { tx: t }); } },
        },
        h('div.list-main', h('div.list-title', label), h('div.list-sub', [fmtDate(t.date), t.type !== 'profit' && t.quantity ? fmtQty(t.quantity, uLabel) : '', t.note].filter(Boolean).join(' · '))),
        h('div.list-trailing', h('div.list-amount', amountText(sign * t.amount, { currency: cur, tone: sign < 0 ? 'out' : 'in', signed: true }))),
        h('span.list-chev', icon('chevronLeft', { size: 16 })));
      }))
      : h('p.muted.small', 'مفيش عمليات مسجلة لسه. سجّل أول شراء أو أرباح.');
    const more = txs.length > shown
      ? button('عرض المزيد', { variant: 'ghost', size: 'sm', onClick: () => { shown += 10; render(); } }) : null;

    host.replaceChildren(head, grid, priceNote, actions, h('h3.inv-sheet-sub', 'العمليات'), txList, more);
  };

  const m2 = (v, c) => amountText(v, { currency: c, tone: 'neutral' });

  async function archive(hd) {
    const res = ctx.dispatch({ type: 'holding/update', id: hd.id, patch: { archived: !hd.archived } });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    // created right after the dispatch: it undoes this change only while nothing else changed since
    ctx.toast(hd.archived ? 'رجع الاستثمار للقائمة' : 'اتأرشف الاستثمار', { action: undoAction(ctx.store) });
  }

  async function remove(hd) {
    const ok = await confirmDialog({
      title: 'حذف الاستثمار', danger: true, confirmLabel: 'احذف',
      message: `هيتحذف "${hd.name}" نهائيًا. لو عليه عمليات مش هينفع يتحذف وتقدر تأرشفه بدل كده.`,
    });
    if (!ok) return;
    const res = ctx.dispatch({ type: 'holding/delete', id: hd.id });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتحذف الاستثمار', { action: undoAction(ctx.store) });
  }

  modal = openModal({
    title: 'تفاصيل الاستثمار', body: host, size: 'lg', cls: 'inv-sheet-modal',
    onClose: () => { if (unsub) unsub(); },
  });
  render();
  unsub = ctx.store.subscribe(() => render());
  return modal;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

function summaryStats(p, base) {
  const t = p.totals;
  const items = p.items.length;
  return h('div.grid-stats.cols-3.inv-stats',
    statCard({ label: 'قيمة استثماراتك', icon: 'trendingUp', tone: 'primary', value: amountText(t.value, { currency: base, tone: 'neutral' }), sub: `${num(items, 0)} استثمار` }),
    statCard({ label: 'التكلفة', icon: 'wallet', value: amountText(t.costBasis, { currency: base, tone: 'neutral' }), sub: 'اللي دفعته فعلًا' }),
    statCard({
      label: 'إجمالي العائد', icon: 'coins', tone: t.totalReturn >= 0 ? 'success' : 'danger',
      value: amountText(t.totalReturn, { currency: base, signed: true }),
      sub: t.totalReturn !== 0 || t.costBasis > 0 ? `${signedPct(t.totalReturnPct)} من المستثمَر` : 'لسه مفيش عائد',
    }),
    statCard({
      label: 'العائد السنوي المعدّل', icon: 'chart', tone: 'info',
      value: t.xirrPct !== null && t.xirrPct !== undefined ? h('span.inv-pct', signedPct(t.xirrPct)) : h('span.muted', '—'),
      sub: t.xirrPct !== null && t.xirrPct !== undefined ? 'بيحسب توقيت كل دفعة' : 'يظهر بعد 30 يوم من أول عملية',
    }),
    statCard({ label: 'دخل سنوي متوقع', icon: 'calendar', tone: 'gold', value: amountText(t.expectedAnnualIncome, { currency: base, tone: 'neutral' }), sub: 'متوقع وغير مضمون' }),
    statCard({ label: 'متوسط العائد المتوقع', icon: 'scale', value: h('span.inv-pct', pct(t.weightedExpectedReturnPct, 1)), sub: 'متوقع، موزون بالقيمة' }));
}

function allocationCard(p, base) {
  if (!p.byClass.length) return null;
  return card({
    title: 'توزيع استثماراتك', icon: 'pie', cls: 'inv-card',
    children: donutChart({
      data: p.byClass.map((c) => ({ label: c.label, value: c.value, color: c.color })),
      size: 180, thickness: 24, centerLabel: 'الإجمالي', centerValue: moneyCompact(p.totals.value, { currency: base }),
      title: 'توزيع الاستثمارات حسب النوع', legendValues: 'pct',
    }),
  });
}

function bucketsCard(p, base) {
  const total = p.totals.value;
  const rows = [
    ['emergency', 'success'], ['goal', 'gold'], ['long', 'primary'],
  ].map(([key, tone]) => {
    const v = p.byBucket[key] || 0;
    const share = total > 0 ? (v * 100) / total : 0;
    return h('div.inv-bucket', dataset(key),
      h('div.row.row-between', h('span.strong', BUCKETS[key].label), h('span', amountText(v, { currency: base, tone: 'neutral', compact: true }))),
      progressBar({ value: share, max: 100, tone, label: BUCKETS[key].label }),
      h('div.small.muted', `${pct(share, 0)} من استثماراتك`));
  });
  return card({ title: 'استثماراتك حسب الغرض', subtitle: 'طوارئ، أهداف، وطويل الأجل', icon: 'layers', cls: 'inv-card', children: h('div.stack', rows) });
}

function dataset(key) { return { dataset: { bucket: key } }; }

function driftCard(ctx, p, base) {
  const lt = p.longTerm;
  const profile = RISK_PROFILES[ctx.state.settings.riskProfile] || RISK_PROFILES.balanced;
  const custom = ctx.state.settings.customAllocation;
  const subtitle = custom ? 'مقارنة بتوزيعك المخصص' : `مقارنة بتوزيع الملف ${profile.label}`;
  if (!(lt.value > 0)) {
    return card({
      title: 'الاستثمار طويل الأجل مقابل المستهدف', subtitle, icon: 'scale', cls: 'inv-card',
      children: h('p.muted', 'لسه مفيش استثمارات طويلة الأجل. أول ما تضيف هتشوف هنا هل توزيعك ماشي مع الهدف.'),
    });
  }
  // Outside Mizan's band (INVEST_DEFAULTS, the same test as needsRebalance) a target class is flagged; a held class the
  // target leaves out is counted in the total but never traded, so it has no target to compare with.
  const band = INVEST_DEFAULTS.rebalanceBandPct;
  const rows = lt.drift.filter((d) => d.targetPct > 0 || d.currentPct > 0).map((d) => {
    const ac = ASSET_CLASSES[d.assetClass];
    const inTarget = d.inTarget !== false && d.targetPct > 0;
    const off = inTarget && Math.abs(d.diffPct) > band + 1e-9;
    return h('div.inv-drift-row', { dataset: { cls: d.assetClass, inTarget: String(inTarget) } },
      h('div.row.row-between', h('span.strong', `${ac.icon} ${d.label}`),
        h('span.small', { class: off ? 'inv-drift-off' : 'muted' }, inTarget
          ? `الحالي ${pct(d.currentPct, 0)}، المستهدف ${pct(d.targetPct, 0)}`
          : `الحالي ${pct(d.currentPct, 0)}`)),
      h('div.inv-drift-bar', { style: colorTint(ac.color) },
        h('span.inv-drift-fill', { style: { width: `${Math.min(100, d.currentPct)}%` } }),
        inTarget ? h('span.inv-drift-target', { style: { insetInlineStart: `${Math.min(100, d.targetPct)}%` } }) : null),
      !inTarget ? h('div.small.muted.inv-drift-out', 'برا التوزيع المستهدف')
        : Math.abs(d.diffAmount) >= 100 && off
          ? h('div.small.muted', d.diffAmount > 0 ? 'محتاج تضيف حوالي ' : 'زيادة عن المستهدف بحوالي ', sens(money(Math.abs(d.diffAmount), { currency: base })))
          : null);
  });
  return card({
    title: 'الاستثمار طويل الأجل مقابل المستهدف', subtitle, icon: 'scale', cls: 'inv-card',
    children: h('div.stack',
      lt.needsRebalance ? alertBox({
        tone: 'warning', title: 'توزيعك محتاج إعادة ضبط',
        message: `أكبر فرق عن المستهدف ${pct(lt.maxAbsDriftPct, 0)}. الأحسن توجّه الفلوس الجديدة للأنواع الناقصة بدل ما تبيع.`,
        action: { label: 'شوف خطة التوازن', onClick: () => ctx.navigate('advice', { tab: 'balance' }) },
      }) : h('p.small.muted', 'توزيعك قريب من المستهدف. كمّل كده.'),
      h('div.stack', rows),
      h('p.small.muted', 'العلامة الرأسية هي النسبة المستهدفة.')),
  });
}

function adviceTeaser(ctx) {
  const r = getAdvice(ctx.state, ctx.today).readiness;
  // the advice screen's own wording: the steps counted in words ("فاضل خطوتين", never "فاضل 2 خطوتين")
  const subtitle = readinessSubtitle(r, ctx.state.settings);
  return card({
    title: 'نصايح وإدارة المحفظة', subtitle, icon: 'sparkles', cls: 'inv-card',
    children: h('div', button('افتح النصايح', { variant: 'soft', onClick: () => ctx.navigate('advice') })),
  });
}

function metalCard(ctx) {
  const s = ctx.state.settings;
  const prices = s.metalPrices || {};
  const mcur = isCurrencyCode(s.metalPricesCurrency) ? s.metalPricesCurrency : 'EGP';
  const updated = String(s.metalPricesUpdatedAt || '').slice(0, 10);
  const age = isValidISO(updated) ? diffDays(updated, ctx.today) : null;
  const any = METAL_ROWS.some((r) => prices[r.key] > 0);
  const stale = any && (age === null || age > STALE_METAL_DAYS);
  return card({
    title: 'أسعار الذهب والفضة', subtitle: any ? `سعر الجرام بـ${currencyName(mcur)}` : null, icon: 'coins', cls: 'inv-card inv-metals',
    actions: button('تحديث أسعار الذهب والفضة', { variant: 'soft', size: 'sm', icon: 'refresh', onClick: () => openMetalPricesForm(ctx) }),
    children: h('div.stack',
      any ? h('div.inv-metal-grid', METAL_ROWS.map((r) => h('div.inv-metal', h('span.muted.small', r.label),
        prices[r.key] > 0 ? amountText(prices[r.key], { currency: mcur, tone: 'neutral' }) : h('span.muted', '—'))))
        : h('p.muted', 'لسه ما سجلتش أسعار. هي بتحدد قيمة الذهب والفضة عندك وبتحسب نصاب الزكاة.'),
      any ? h('p.small.muted', age === null ? 'تاريخ آخر تحديث مش معروف.' : `آخر تحديث ${fmtDate(updated)} (${relative(updated, ctx.today)})`) : null,
      stale ? alertBox({
        tone: 'warning', title: 'الأسعار قديمة',
        message: `عدّى أكتر من ${num(STALE_METAL_DAYS, 0)} أيام على آخر تحديث. حدّثها عشان القيمة والزكاة يبقوا دقيقين.`,
        action: { label: 'حدّث أسعار الذهب والفضة', onClick: () => openMetalPricesForm(ctx) },
      }) : null,
      !any ? button('سجّل الأسعار', { variant: 'primary', onClick: () => openMetalPricesForm(ctx) }) : null),
  });
}

function maturitiesCard(ctx, p, base) {
  if (!p.maturities.length) return null;
  return card({
    title: 'استحقاقات قريبة', subtitle: 'خلال 60 يوم أو فاتت', icon: 'clock', tone: 'warning', cls: 'inv-card',
    children: h('div.list', p.maturities.map((m) => {
      const hd = m.holding;
      const cur = currencyOf(ctx.state, hd);
      return h('div.list-item.is-clickable', {
        role: 'button', tabIndex: 0, onClick: () => openHoldingSheet(ctx, hd.id),
        onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHoldingSheet(ctx, hd.id); } },
      },
      h('div.list-main', h('div.list-title', hd.name),
        h('div.list-sub', `${fmtDate(m.maturityDate)} · ${m.daysLeft < 0 ? `فات ${relative(m.maturityDate, ctx.today)}` : m.daysLeft === 0 ? 'النهارده' : `باقي ${m.daysLeft === 1 ? 'يوم' : m.daysLeft === 2 ? 'يومين' : m.daysLeft <= 10 ? `${m.daysLeft} أيام` : `${m.daysLeft} يوم`}`}`)),
      h('div.list-trailing', h('div.list-amount', amountText(m.value, { currency: cur, tone: 'neutral' }))),
      h('span.list-chev', icon('chevronLeft', { size: 16 })));
    })),
  });
}

function shariaAlerts(ctx, p) {
  const out = [];
  const names = (list) => list.map((i) => i.holding.name).join('، ');
  if (p.noncompliant.length) {
    out.push(alertBox({
      tone: 'danger', title: 'استثمارات غير متوافقة مع الشريعة',
      message: `${names(p.noncompliant)}: غير متوافقة حسب قواعد ميزان. اخرج منها في أقرب فرصة، وتخلّص من أرباحها بنية التطهير (مش الصدقة)، واكتفِ برأس مالك.`,
      action: { label: 'اعرف أكتر', onClick: () => ctx.navigate('learn') },
    }));
  }
  if (p.review.length) {
    out.push(alertBox({
      tone: 'warning', title: 'استثمارات محتاجة مراجعة شرعية',
      message: `${names(p.review)}. اتأكد من نشاطها وعقدها قبل ما تزوّد فيها، وبعدها حدّث الحالة الشرعية.`,
      action: { label: 'اعرف أكتر', onClick: () => ctx.navigate('learn') },
    }));
  }
  return out;
}

function emptyPortfolio(ctx) {
  const base = baseCurrency(ctx.state.settings);
  const starters = HALAL_STARTERS.map((key) => {
    const c = ASSET_CLASSES[key];
    // the same return note as the holding form's class cards (foreign currency: a hedge with no return of its own),
    // with the user's own expected returns
    const ret = classReturnNote(key, c, base, ctx.state.settings);
    return h('button.inv-starter', {
      type: 'button', style: colorTint(c.color), dataset: { cls: key },
      onClick: () => openHoldingForm(ctx, { prefill: { assetClass: key } }),
    },
    h('span.inv-row-icon', { style: colorTint(c.color) }, h('span.emoji', c.icon)),
    h('span.inv-starter-main', h('strong', c.label), h('span.small.muted', [c.contract, ret].filter(Boolean).join(' · '))));
  });
  return [
    emptyState({
      icon: 'trendingUp', title: 'ابدأ بأول استثمار حلال',
      message: 'سجّل اللي عندك من ذهب أو صندوق أو شهادة إسلامية، وميزان يتابع قيمته وعائده المتوقع وزكاته. الفلوس المركونة في حساب جاري بتخسر قدام التضخم.',
      action: { label: 'إضافة استثمار', icon: 'plus', onClick: () => openHoldingForm(ctx) },
    }),
    card({
      title: 'خيارات حلال تبدأ بيها', subtitle: 'اضغط على أي نوع وهنفتحلك الإضافة جاهزة', icon: 'shield', cls: 'inv-card',
      children: h('div.inv-starters', starters),
    }),
  ];
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const view = {
  id: 'investments',
  title: 'الاستثمارات',
  icon: 'trendingUp',
  render(ctx) {
    const p = ctx.d.portfolio;
    const base = baseCurrency(ctx.state.settings);
    const vs = ctx.viewState;
    if (!vs.shown) vs.shown = PAGE;
    const add = () => openHoldingForm(ctx);
    const header = pageHeader({
      title: 'الاستثمارات',
      subtitle: 'استثمارات حلال بس، والعوائد كلها متوقعة وغير مضمونة',
      actions: button('استثمار جديد', { variant: 'primary', icon: 'plus', onClick: add }),
    });

    if (!p.items.length) {
      return h('div.page.inv-page', header, ...emptyPortfolio(ctx), metalCard(ctx));
    }

    const list = p.items.slice(0, vs.shown).map((it) => holdingRow(ctx, it, base));
    const moreBtn = p.items.length > vs.shown
      ? h('div.inv-more', button(`عرض المزيد (${p.items.length - vs.shown})`, { variant: 'secondary', onClick: () => { vs.shown += PAGE; ctx.rerender(); } })) : null;
    const multi = p.items.some((it) => currencyOf(ctx.state, it.holding) !== base);

    return h('div.page.inv-page', header,
      ...shariaAlerts(ctx, p),
      summaryStats(p, base),
      multi ? h('p.small.muted.inv-fx-note', `الإجماليات بـ${currencyName(base)}، واللي بعملة تانية بيتحوّل بآخر سعر صرف مسجل.`) : null,
      maturitiesCard(ctx, p, base),
      h('section.inv-section',
        sectionTitle('استثماراتك', { label: 'إضافة', icon: 'plus', onClick: add }),
        h('div.card.card-flush.inv-list', { dataset: { list: 'holdings' } }, list),
        moreBtn),
      h('div.grid-2.inv-analytics', allocationCard(p, base), bucketsCard(p, base)),
      h('div.grid-2.inv-analytics', driftCard(ctx, p, base), metalCard(ctx)),
      adviceTeaser(ctx));
  },
};
