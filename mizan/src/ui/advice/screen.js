// Advice screen, screen tab (SPEC §15.4): a stock screen on the company's own figures and the purification
// calculator. The ratios are Mizan's defaults (commonly cited, methodologies differ), never a fatwa. The result
// updates live in its own region, so the fields keep their focus while the user types.
import { h } from '../dom.js';
import {
  card, badge, button, alertBox, kv,
} from '../components/widgets.js';
import {
  field, amountInput, quantityInput, segmented, select,
} from '../components/form.js';
import { confirmDialog } from '../components/modal.js';
import { sourceLinks } from '../components/sourceLinks.js';
import { money, pct, digitize } from '../format.js';
import { parseQuantity } from '../../core/money.js';
import { CURRENCIES, isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency } from '../../core/fx.js';
import { sourcesFor, sourceIdsForClaims } from '../../core/sources.js';
import { screenCitations } from '../../core/adviceSources.js';
import { INVEST_DEFAULTS } from '../../core/investDefaults.js';
import { screenStock, purificationCalc } from '../../domain/screening.js';
import { liveRegion, checkbox } from './common.js';

const INTRO = 'حط أرقام الشركة من آخر قوايم مالية بأي وحدة (المهم نفس الوحدة). النسب دي شائعة الاستخدام، '
  + 'والمنهجيات بتختلف في النسب وفي المقام. دي افتراضات ميزان، مش فتوى.';
const VERDICTS = {
  pass: { text: 'متوافق حسب النسب دي', tone: 'success' },
  fail: { text: 'مش متوافق حسب النسب دي', tone: 'danger' },
  incomplete: { text: 'ناقص بيانات', tone: 'warning' },
};
const FIELD_LABELS = {
  business: 'نشاط الشركة', denominatorKind: 'المقام', interestDebt: 'الديون اللي بفايدة', denominator: 'المقام',
  interestDeposits: 'الودائع اللي بفايدة', impermissibleIncome: 'الإيراد غير المباح', totalRevenue: 'إجمالي الإيراد',
  'thresholds.debtPct': 'حد الديون', 'thresholds.depositsPct': 'حد الودائع', 'thresholds.impermissiblePct': 'حد الإيراد غير المباح',
};
const FIGURES = ['interestDebt', 'denominator', 'interestDeposits', 'impermissibleIncome', 'totalRevenue'];
const LIMITS = ['debtPct', 'depositsPct', 'impermissiblePct'];
// AAOIFI SS 21 3/4/6/4: the amount to purify is the company's whole prohibited income per share times the shares held,
// distributed or not. Mizan's calculator (dividends × a ratio) is a simpler method and says so (SPEC §11, 15.0).
const PURIFY_METHOD_CLAIMS = ['sharia:aaoifi-ss21-purification'];

/** A threshold field's hint: Mizan's default for it (INVEST_DEFAULTS.screen), in the user's digits. */
const defaultHint = (key) => `الافتراضي ${digitize(String(INVEST_DEFAULTS.screen[key]))}`;

/** '' → undefined (not given); a number; or the raw text, so screenStock reports it as an invalid number. */
function figureOf(ctrl) {
  const raw = ctrl.input.value.trim();
  if (!raw) return undefined;
  const v = parseQuantity(raw, { allowZero: true });
  return v === null ? raw : v;
}

/**
 * The context sources every screen result cites (IIFA 63 and Dar al-Ifta fatwa 3397), which set no ratios, with the
 * note that says so; nothing when they left the registry. screenStock copies them onto its result once the domain does
 * (contextNote, contextSourceIds); until then they come from screenCitations, the function that computes them.
 */
function contextView(r) {
  const c = typeof r.contextNote === 'string' && Array.isArray(r.contextSourceIds) ? r : screenCitations(r);
  const sources = sourcesFor(c.contextSourceIds);
  if (!c.contextNote || !sources.length) return null;
  return h('div.stack-sm.advice-screen-context', { dataset: { block: 'screen-context' } },
    h('p.small.muted', digitize(c.contextNote)),
    sourceLinks(sources, { compact: true }));
}

function verdictView(ctx, r) {
  const v = VERDICTS[r.verdict];
  return h('div.stack', { dataset: { verdict: r.verdict } },
    alertBox({ tone: v.tone, title: v.text }),
    sourceLinks(sourcesFor(r.sourceIds), { compact: true }),
    h('div.advice-checks', r.checks.map((c) => h('div.advice-check-row', { dataset: { check: c.id } },
      h('span', c.label),
      h('span.small.muted', c.valuePct === null || c.limitPct === null ? '' : `${pct(c.valuePct, 1)} من ${pct(c.limitPct, 1)}`),
      c.pass === null ? badge('مش معروف', 'neutral') : badge(c.pass ? 'تمام' : 'عدّى الحد', c.pass ? 'success' : 'danger')))),
    r.errors.length ? h('div.stack-sm', r.errors.map((e) => h('p.field-error', `${FIELD_LABELS[e.field] || e.field}: ${e.message}`))) : null,
    r.purificationPct !== null ? h('p.strong', `نسبة التطهير: ${pct(r.purificationPct, 2)}`) : null,
    contextView(r));
}

function applyPart(ctx, vs, getResult) {
  const holdings = ctx.state.holdings.filter((x) => x.assetClass === 'stock' && !x.archived);
  if (!holdings.length) return h('p.small.muted', 'مفيش أسهم مسجّلة');
  if (!holdings.some((x) => x.id === vs.screenHoldingId)) vs.screenHoldingId = holdings[0].id;
  const sel = select({
    name: 'applyHolding', value: vs.screenHoldingId, options: holdings.map((x) => ({ value: x.id, label: x.name })),
    onChange: (v) => { vs.screenHoldingId = v; },
  });
  const apply = async () => {
    const r = getResult();
    const id = vs.screenHoldingId;
    let patch = null;
    if (r.verdict === 'fail') {
      const ok = await confirmDialog({
        title: 'تأكيد', danger: true, confirmLabel: 'علّمه مش متوافق',
        message: 'السهم ده مش متوافق حسب النسب اللي دخلتها. نعلّم الاستثمار بإنه مش متوافق؟ (دي نسب ميزان الافتراضية، مش فتوى)',
      });
      if (!ok) return;
      patch = { shariaStatus: 'noncompliant' };
    } else if (r.purificationPct !== null) patch = { purificationPct: r.purificationPct };
    if (!patch) { ctx.toast('كمّل الأرقام الأول علشان نحسب نسبة التطهير', { type: 'warning' }); return; }
    const res = ctx.dispatch({ type: 'holding/update', id, patch });
    if (!res.ok) { ctx.toast(res.error, { type: 'danger' }); return; }
    ctx.toast('اتطبّق على الاستثمار', { type: 'success' });
  };
  return h('div.stack-sm',
    field({ label: 'طبّق على استثمار مسجّل', control: sel, name: 'applyHolding' }),
    button('طبّق على الاستثمار', { variant: 'secondary', onClick: apply }));
}

function screenCard(ctx) {
  const vs = ctx.viewState;
  const s = vs.screen || (vs.screen = { business: 'unknown', denominatorKind: 'marketCap' });
  let current = null;
  let result = null;
  const upd = () => { if (result) result.update(); };
  const ctrls = {};
  for (const k of FIGURES) ctrls[k] = quantityInput({ name: k, allowZero: true, onChange: upd });
  for (const k of LIMITS) ctrls[k] = quantityInput({ name: k, unit: '%', onChange: upd });
  result = liveRegion(() => {
    const thresholds = {};
    for (const k of LIMITS) { const v = figureOf(ctrls[k]); if (v !== undefined) thresholds[k] = v; }
    const input = { business: s.business, denominatorKind: s.denominatorKind, thresholds };
    for (const k of FIGURES) input[k] = figureOf(ctrls[k]);
    current = screenStock(input);
    return verdictView(ctx, current);
  });
  const seg = (name, label, options) => field({
    label, name,
    control: segmented({ name, value: s[name], options, onChange: (v) => { s[name] = v; upd(); } }),
  });
  const applyHost = h('div');
  applyHost.append(applyPart(ctx, vs, () => current));
  return card({
    title: 'افحص سهم', icon: 'search',
    children: h('div.stack',
      h('p.small.muted', INTRO),
      seg('business', 'نشاط الشركة الأساسي', [{ value: 'permissible', label: 'حلال' }, { value: 'impermissible', label: 'محرم' }, { value: 'unknown', label: 'مش متأكد' }]),
      seg('denominatorKind', 'المقام اللي هتقيس عليه', [{ value: 'marketCap', label: 'القيمة السوقية' }, { value: 'totalAssets', label: 'إجمالي الأصول' }]),
      field({ label: 'الديون اللي بفايدة', name: 'interestDebt', control: ctrls.interestDebt }),
      field({ label: 'المقام (القيمة السوقية أو إجمالي الأصول)', name: 'denominator', control: ctrls.denominator }),
      field({ label: 'الودائع والاستثمارات اللي بفايدة', name: 'interestDeposits', control: ctrls.interestDeposits }),
      field({ label: 'الإيراد من نشاط غير مباح', name: 'impermissibleIncome', control: ctrls.impermissibleIncome }),
      field({ label: 'إجمالي الإيراد', name: 'totalRevenue', control: ctrls.totalRevenue }),
      h('details.details.advice-advanced', h('summary', h('span', 'نسب متقدمة (اختياري)')),
        h('div.details-body.stack',
          field({ label: 'حد الديون %', name: 'debtPct', control: ctrls.debtPct, hint: defaultHint('debtPct') }),
          field({ label: 'حد الودائع %', name: 'depositsPct', control: ctrls.depositsPct, hint: defaultHint('depositsPct') }),
          field({ label: 'حد الإيراد غير المباح %', name: 'impermissiblePct', control: ctrls.impermissiblePct, hint: defaultHint('impermissiblePct') }))),
      result.el,
      applyHost),
  });
}

function purifyCard(ctx) {
  const base = baseCurrency(ctx.state.settings);
  const vs = ctx.viewState;
  const gains = vs.includeGains === undefined ? !!ctx.state.settings.purifyCapitalGains : vs.includeGains;
  const codes = Object.keys(CURRENCIES);
  let result = null;
  const upd = () => { if (result) result.update(); };
  let gain = null;
  const dividends = amountInput({ name: 'dividends', allowZero: true, currencies: codes, currency: base, onChange: upd,
    onCurrencyChange: (c) => { if (gain) gain.setCurrency(c, { silent: true }); upd(); } });
  const pctIn = quantityInput({ name: 'pct', unit: '%', allowZero: true, onChange: upd });
  gain = amountInput({ name: 'capitalGain', allowZero: true, currency: base, onChange: upd });
  const toggleGains = checkbox({
    name: 'includeGains', checked: gains, label: 'ضيف الأرباح الرأسمالية على التطهير',
    onChange: (on) => { vs.includeGains = on; upd(); },
  });
  result = liveRegion(() => {
    const cur = isCurrencyCode(dividends.getCurrency()) ? dividends.getCurrency() : base;
    const dv = dividends.getValue();
    const pctV = pctIn.getValue();
    if (dv === null || pctV === null) return h('p.small.muted', 'اكتب الأرباح الموزعة ونسبة التطهير');
    const r = purificationCalc({ dividends: dv, pct: pctV, capitalGain: gain.getValue() || 0, includeGains: toggleGains.checked });
    if (!r.ok) return h('p.field-error', r.errors.map((e) => e.message).join('، '));
    return h('div.stack-sm', { dataset: { result: 'purify' } },
      h('p.strong', `المبلغ اللي يتطهّر: ${money(r.amount, { currency: cur })}`),
      kv('من الأرباح الموزعة', money(r.fromDividends, { currency: cur })),
      r.includeGains ? kv('من الأرباح الرأسمالية', money(r.fromGains, { currency: cur })) : null);
  });
  // SS 21 is named only while its verified claim is in the registry; its link goes with the sentence.
  const ss21 = sourcesFor(sourceIdsForClaims(PURIFY_METHOD_CLAIMS))[0] || null;
  const standard = ss21 ? `المعيار الشرعي لأيوفي رقم ${digitize(String(ss21.number))}` : '';
  return card({
    title: 'احسب التطهير', icon: 'coins',
    children: h('div.stack',
      h('div.stack-sm', { dataset: { block: 'purify-method' } },
        h('p.small.muted', ss21
          ? `ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة أبسط من طريقة ${standard}، اللي بيحسب نصيب سهمك من الدخل المحرّم للشركة كله، وزّعت أرباح أو لأ.`
          : 'ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة مبسّطة.'),
        ss21 ? sourceLinks([ss21], { compact: true }) : null),
      field({ label: 'الأرباح الموزعة اللي استلمتها', name: 'dividends', control: dividends }),
      field({ label: 'نسبة التطهير %', name: 'pct', control: pctIn }),
      field({ label: 'أرباح رأسمالية من البيع (اختياري)', name: 'capitalGain', control: gain, hint: 'بنفس عملة الأرباح الموزعة' }),
      toggleGains,
      // SS 21 is silent on capital gains, and no verified page states scholars' views on purifying them (SPEC 15.0,
      // 15.2): name none. The same words as the setting's hint.
      h('p.small.muted', { dataset: { hint: 'gains' } }, ss21
        ? `${standard} ما اتكلمش عن الأرباح الرأسمالية، وتطهيرها اختيارك، ولو محتار اسأل عالم تثق فيه`
        : 'تطهير الأرباح الرأسمالية اختيارك، ولو محتار اسأل عالم تثق فيه'),
      result.el),
  });
}

export function renderScreenTab(ctx) {
  return h('div.stack', screenCard(ctx), purifyCard(ctx));
}
