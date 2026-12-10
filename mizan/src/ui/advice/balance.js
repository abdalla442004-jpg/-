// Advice screen, balance tab (SPEC §15.4): the allocation against the target, a rebalancing plan (new money and,
// when allowed, sells down to the target only) and the concentration checks. All plan amounts are in the base
// currency; a sell row also shows the amount in the holding's own currency, which is what the sell form takes.
import { h } from '../dom.js';
import {
  card, badge, button, emptyState, progressBar, alertBox, kv,
} from '../components/widgets.js';
import { field, amountInput } from '../components/form.js';
import { money, pct, num } from '../format.js';
import { baseCurrency } from '../../core/fx.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { ASSET_CLASSES } from '../../core/constants.js';
import { rebalancePlan } from '../../domain/rebalance.js';
import { getAdvice } from '../../domain/advice.js';
import { openHoldingForm } from '../forms/holdingForm.js';
import { openInvestTxForm } from '../forms/investTxForm.js';
import { executePlanAction } from '../views/plan.js';
import { provenanceChip, sourceLinks } from '../components/sourceLinks.js';
import { sourcesFor } from '../../core/sources.js';
import { adviceCitations } from '../../core/adviceSources.js';
import { liveRegion, checkbox } from './common.js';

const HEADLINES = {
  balanced: { tone: 'success', text: 'محفظتك في الحدود' },
  plan: { tone: 'success', text: 'الخطة دي ترجّع محفظتك للتوزيع المستهدف' },
  partial: { tone: 'warning', text: 'الخطة دي بتقرّبك، ولسه محتاج فلوس أكتر أو توافق على البيع' },
  needs_sells: { tone: 'warning', text: 'ضيف فلوس جديدة أو وافق على البيع علشان نقترح خطة' },
  needs_cash: { tone: 'warning', text: 'محتاج فلوس جديدة علشان ترجع للتوازن' },
};

const clsLabel = (assetClass, label) => `${(ASSET_CLASSES[assetClass] || {}).icon || ''} ${label}`.trim();
const curOf = (code, base) => (isCurrencyCode(code) ? code : base);
/** A class's share now and its target, each named, so the two numbers cannot be read the wrong way round. */
const shareText = (row) => `الحالي ${pct(row.currentPct, 0)} · المستهدف ${pct(row.targetPct, 0)}`;
/** The same after the plan: the share the class will have, then its target. */
const afterText = (row) => `هيبقى ${pct(row.currentPct, 0)} · المستهدف ${pct(row.targetPct, 0)}`;

function driftCard(plan) {
  const band = plan.bandPct;
  const rows = plan.before.drift.filter((r) => r.targetPct > 0 || r.currentPct > 0).map((r) => {
    const out = plan.before.outsideBand.includes(r.assetClass);
    return h('div.advice-drift-row', { dataset: { cls: r.assetClass, side: out ? (r.diffPct > 0 ? 'over' : 'under') : 'within' } },
      h('div.row.row-between',
        h('span.strong', clsLabel(r.assetClass, r.label)),
        h('span.small', { class: out ? 'advice-off' : 'muted' }, shareText(r))),
      progressBar({ value: r.currentPct, max: 100, tone: out ? 'warning' : 'primary', label: `${r.label}: النسبة الحالية` }),
      out ? h('div', badge(r.diffPct > 0 ? 'أكتر من المستهدف' : 'أقل من المستهدف', 'warning')) : null);
  });
  return card({
    title: 'توزيعك والمستهدف', icon: 'scale',
    children: h('div.stack', rows, h('p.small.muted', `الحد المسموح ±${num(band, 0)} نقاط (افتراض من ميزان)`)),
  });
}

/**
 * Holdings Mizan's Sharia rules say to leave (§11). The heading states no ruling: each row carries the "من قواعد ميزان
 * الشرعية" chip and the verified sources the tips tab cites for the same exit (by the holding's asset class).
 */
function exitsBlock(ctx, plan, base) {
  if (!plan.exits.length) return null;
  return h('div.advice-block', { dataset: { block: 'exits' } }, h('h3.advice-block-title', 'استثمارات لازم تخرج منها'),
    plan.exits.map((e) => {
      const cur = curOf(e.currency, base);
      const cited = adviceCitations('exit-noncompliant', { assetClass: e.assetClass });
      return h('div.advice-plan-row', { dataset: { holding: e.holdingId } },
        h('div.strong', e.name),
        h('div.small.muted', clsLabel(e.assetClass, ASSET_CLASSES[e.assetClass]?.short || '')),
        kv('القيمة', money(e.value, { currency: base })),
        kv('رأس المال', money(e.capital, { currency: base })),
        kv('يتطهّر', cur === base ? money(e.toPurify, { currency: base }) : `${money(e.toPurifyNative, { currency: cur })} (${money(e.toPurify, { currency: base })})`),
        e.locked ? h('p.small.muted', 'الاستثمار ده مقيّد بمدة، اخرج منه عند الاستحقاق.') : null,
        h('div.advice-row-meta', provenanceChip('mizan_rule', ctx), sourceLinks(sourcesFor(cited.sourceIds), { compact: true })));
    }));
}

function sellsBlock(ctx, plan, base) {
  if (!plan.sells.length) return null;
  return h('div.advice-block', { dataset: { block: 'sells' } }, h('h3.advice-block-title', 'بيع'),
    plan.sells.map((s) => h('div.advice-plan-row',
      h('div.row.row-between', h('span.strong', clsLabel(s.assetClass, s.label)), h('span.strong', money(s.amount, { currency: base }))),
      h('p.small.muted', s.reason),
      h('div.advice-row-meta', provenanceChip('mizan_default', ctx)),
      s.holdings.map((x) => {
        const cur = curOf(x.currency, base);
        return h('div.advice-plan-sub',
          h('div.advice-plan-sub-main', h('span', x.name), h('span.small.muted', cur === base
            ? money(x.amount, { currency: base }) : `${money(x.nativeAmount, { currency: cur })} (${money(x.amount, { currency: base })})`)),
          button('سجّل البيع', {
            variant: 'soft', size: 'sm',
            onClick: () => openInvestTxForm(ctx, { holdingId: x.holdingId, type: 'sell', prefill: { amount: x.nativeAmount } }),
          }));
      }))));
}

function buysBlock(ctx, plan, base) {
  if (!plan.buys.length) return null;
  return h('div.advice-block', { dataset: { block: 'buys' } }, h('h3.advice-block-title', 'شراء'),
    plan.buys.map((b) => h('div.advice-plan-row',
      h('div.row.row-between', h('span.strong', clsLabel(b.assetClass, b.label)), h('span.strong', money(b.amount, { currency: base }))),
      h('p.small.muted', b.reason),
      b.expectedReturnPct ? h('p.small.muted', `العائد المتوقع حوالي ${pct(b.expectedReturnPct, 1)} في السنة (متوقع مش مضمون)`) : null,
      h('div.advice-row-meta', provenanceChip('mizan_default', ctx)),
      h('div', button('نفّذ', {
        variant: 'primary', size: 'sm',
        onClick: () => executePlanAction(ctx, { step: 'long', assetClass: b.assetClass, amount: b.amount, fromAccounts: [] }),
      })))));
}

function afterBlock(plan) {
  if (!plan.buys.length && !plan.sells.length) return null;
  const rows = plan.after.drift.filter((r) => r.targetPct > 0 || r.currentPct > 0);
  return h('div.advice-block', { dataset: { block: 'after' } }, h('h3.advice-block-title', 'بعد التنفيذ'),
    rows.map((r) => kv(clsLabel(r.assetClass, r.label), afterText(r))),
    plan.after.withinBand ? h('p.small', badge('جوه الحد المسموح', 'success')) : null);
}

function planResult(ctx, plan, base) {
  const head = HEADLINES[plan.status];
  return [
    head ? alertBox({ tone: head.tone, title: head.text }) : null,
    exitsBlock(ctx, plan, base),
    sellsBlock(ctx, plan, base),
    buysBlock(ctx, plan, base),
    plan.leftover > 0 ? h('div.advice-block', h('h3.advice-block-title', 'يفضل معاك'), h('p', money(plan.leftover, { currency: base }))) : null,
    afterBlock(plan),
    plan.notes.length ? h('div.stack-sm', plan.notes.map((n) => h('p.small.muted', n.message))) : null,
  ];
}

function concentrationCard(a) {
  const items = a.concentration.items;
  return card({
    title: 'التركيز', icon: 'layers',
    children: items.length
      ? h('div.stack-sm', items.map((c) => h('div.advice-conc-row', { class: `is-${c.severity}` },
        h('span', c.label), h('span.small', `${pct(c.pct, 1)} (الحد ${pct(c.limitPct, 0)})`))))
      : h('p.muted', 'مفيش تركيز زيادة عن حدود ميزان'),
  });
}

export function renderBalanceTab(ctx) {
  const vs = ctx.viewState;
  const base = baseCurrency(ctx.state.settings);
  const d = ctx.d;
  const compute = () => rebalancePlan(ctx.state, ctx.today, {
    newMoney: vs.newMoney > 0 ? vs.newMoney : 0, allowSells: !!vs.allowSells, portfolio: d.portfolio,
  });
  const first = compute();
  if (!(d.portfolio.longTerm.value > 0) && first.exits.length === 0) {
    return emptyState({
      icon: 'layers', title: 'لسه مفيش استثمارات طويلة الأجل',
      message: 'لما تسجّل استثماراتك هنقارنها بالتوزيع المستهدف ونقولك توازنها إزاي.',
      action: { label: 'سجّل استثمار', onClick: () => openHoldingForm(ctx, { prefill: { bucket: 'long' } }) },
    });
  }
  const result = liveRegion(() => planResult(ctx, compute(), base), 'stack');
  const money$ = amountInput({
    name: 'newMoney', value: vs.newMoney || undefined, allowZero: true,
    onChange: (v) => { vs.newMoney = v > 0 ? v : null; result.update(); checkText(); },
  });
  const numErr = h('p.field-error', { role: 'alert', hidden: true }, 'اكتب رقم صحيح');
  const checkText = () => {
    const inp = money$.querySelector('input');
    numErr.hidden = !(inp && inp.value.trim() && money$.getValue() === null);
  };
  money$.addEventListener('input', checkText);
  const sells = checkbox({
    name: 'allowSells', checked: !!vs.allowSells, label: 'أوافق على البيع لو لازم، ولحد المستهدف بس',
    onChange: (on) => { vs.allowSells = on; result.update(); },
  });
  return h('div.stack',
    driftCard(first),
    card({
      title: 'خطة التوازن', icon: 'sparkles',
      children: h('div.stack',
        field({ label: 'فلوس جديدة هتستثمرها (اختياري)', control: money$, name: 'newMoney', hint: 'بالعملة الأساسية' }),
        numErr,
        sells,
        result.el),
    }),
    concentrationCard(getAdvice(ctx.state, ctx.today)));
}
