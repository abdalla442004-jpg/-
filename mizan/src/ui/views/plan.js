// وزّع فلوسك: the liquidity picture in plain words, then concrete Sharia-compliant actions for the idle
// money (or an amount the user types), each with a guided, safe "نفّذ". The plan recomputes after every step.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import {
  pageHeader, card, badge, button, emptyState, alertBox, progressBar, amountText, details, tabs,
} from '../components/widgets.js';
import { field, amountInput, readForm, setErrors } from '../components/form.js';
import { openModal } from '../components/modal.js';
import { sourceLinks } from '../components/sourceLinks.js';
import {
  money, pct, num, relative, digitize,
} from '../format.js';
import { ASSET_CLASSES, DEFAULT_SETTINGS, SHARIA_DISCLAIMER } from '../../core/constants.js';
import { CURRENCIES, isCurrencyCode } from '../../core/currencies.js';
import { convert, currenciesInUse } from '../../core/fx.js';
import { sourcesFor } from '../../core/sources.js';
import { resolveHoldingBucket, activeGoalIds } from '../../domain/ledger.js';
import { buildAllocationPlan } from '../../domain/allocation.js';
import { investText } from '../../domain/investHelpers.js';
import { openAccountForm } from '../forms/accountForm.js';
import { openTxForm } from '../forms/txForm.js';
import { openHoldingForm } from '../forms/holdingForm.js';
import { openInvestTxForm, openMetalPricesForm } from '../forms/investTxForm.js';

const HORIZON_WORD = { short: 'قصير', medium: 'متوسط', long: 'طويل' };
const KIND_ICON = { debt: 'handshake', zakat: 'moon', recurring: 'repeat', purification: 'shield' };
const STEPS = [
  { id: 'emergency', label: 'الطوارئ', icon: 'shield' },
  { id: 'goal', label: 'الأهداف', icon: 'target' },
  { id: 'long', label: 'طويل الأجل', icon: 'trendingUp' },
];

const baseOf = (ctx) => (isCurrencyCode(ctx.state.settings?.currency) ? ctx.state.settings.currency : 'EGP');
const curOfAccount = (ctx, account) => (isCurrencyCode(account?.currency) ? account.currency : baseOf(ctx));
const settingNum = (settings, key) => {
  const v = settings?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTINGS[key];
};
/** Never show -0 / NaN. */
const safe = (n) => (Number.isFinite(Number(n)) && Math.abs(Number(n)) >= 0.5 ? Math.round(Number(n)) : 0);

// ---------------------------------------------------------------------------------------------
// Shared with the dashboard: amounts inside text, and obligation labels
// ---------------------------------------------------------------------------------------------

/** Money inside a sentence or an equation: blurs with "إخفاء المبالغ" (body.hide-amounts .sensitive). */
const sens = (text) => h('span.sensitive', text);
const sm = (minor, opts) => sens(money(minor, opts));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// An amount formatMoney wrote into text: an isolated (or bare) number in Latin or Arabic digits, an optional
// compact word, then a currency symbol. Percentages (no symbol after them) and dates do not match.
const MONEY_IN_TEXT = new RegExp(
  `(?:\\u2066[^\\u2066\\u2069]*\\u2069|[+\\-]?[0-9\\u0660-\\u0669][0-9\\u0660-\\u0669,.\\u066B\\u066C]*)(?: (?:ألف|مليون))? (?:${Object.values(CURRENCIES).map((c) => escapeRe(c.symbol)).join('|')})`,
  'g',
);

/**
 * Text written elsewhere (insights, advice, plan reasons and warnings) as nodes whose amounts blur with
 * "إخفاء المبالغ" while the words stay readable. Text without an amount comes back unchanged.
 */
export function sensitiveText(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const match of s.matchAll(MONEY_IN_TEXT)) {
    if (match.index > last) out.push(s.slice(last, match.index));
    out.push(sens(match[0]));
    last = match.index + match[0].length;
  }
  if (!out.length) return s;
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/**
 * One label per obligation item, in order. Liquidity reports zakat and purification once per currency they are owed
 * in (SPEC §13.4), all under one label, so when a label appears in more than one currency each row names its own:
 * "زكاة الحول الحالي (على أموالك بالريال)", "فلوس تطهير … (فوائد أو أرباح غير مشروعة، بالجنيه)".
 */
export function obligationLabels(items, base) {
  const cur = (it) => (isCurrencyCode(it.currency) ? it.currency : base);
  const key = (it) => `${it.kind}|${it.label}`;
  const currencies = new Map();
  for (const it of items) {
    if (!currencies.has(key(it))) currencies.set(key(it), new Set());
    currencies.get(key(it)).add(cur(it));
  }
  return items.map((it) => {
    const label = String(it.label ?? '');
    if (currencies.get(key(it)).size < 2) return label;
    const short = CURRENCIES[cur(it)]?.short || '';
    const which = it.kind === 'zakat' ? `على أموالك بال${short}` : `بال${short}`;
    return label.endsWith(')') ? `${label.slice(0, -1)}، ${which})` : `${label} (${which})`;
  });
}

/**
 * Months of expenses as a count: "شهر", "شهرين", "6 شهور", "12 شهر" for a whole number (the way the insights count
 * them), "1.5 شهر" for a fraction (rounded to one decimal first, so 1.96 is "شهرين", never "2 شهر").
 */
export function monthsText(settings, months) {
  const n = Math.round((Number(months) || 0) * 10) / 10;
  return Number.isInteger(n) && n >= 1 ? investText(settings).months(n) : `${num(n, 1)} شهر`;
}

/**
 * The emergency fund as the plan and the dashboard show it. Money in another currency is valued at a rate and moves
 * in whole halalas (or piasters), so a fund filled from a riyal account can end a few piasters short of its target
 * (2,697.84 ر.س is 37,499.98 ج.م at 13.90): with more than one currency in use, a gap of at most one minor unit of a
 * currency in use (valued in the base currency) is that rounding, not money still to put aside, and the fund counts
 * as complete. With one currency every amount is exact and nothing is snapped.
 * -> { status, gap, residue (the gap left out, 0 when none), minorName (of the currency behind the tolerance) }
 */
export function emergencyShown(ctx, em) {
  const { state } = ctx;
  const base = baseOf(ctx);
  let tolerance = 0;
  let minorName = '';
  for (const code of currenciesInUse(state)) {
    if (code === base || !CURRENCIES[code]) continue;
    const perUnit = convert(100, code, base, state.settings, ctx.today) / 100; // base minor units in one minor unit of code
    const t = Math.max(1, Math.floor(perUnit));
    if (Number.isFinite(t) && t > tolerance) { tolerance = t; minorName = CURRENCIES[code].minorName; }
  }
  if (em.status === 'building' && em.target > 0 && em.gap > 0 && em.gap <= tolerance) {
    return { status: 'complete', gap: 0, residue: em.gap, minorName };
  }
  return { status: em.status, gap: em.gap, residue: 0, minorName };
}

function stepLabel(a) {
  if (a.step === 'emergency') return 'صندوق الطوارئ';
  if (a.step === 'goal') return `هدف «${a.goalName || 'هدف'}» · أفق ${HORIZON_WORD[a.horizon] || HORIZON_WORD.long}`;
  return 'طويل الأجل';
}

/** One native amount with its own symbol plus a base equivalent when the currency differs. */
function nativeAmount(ctx, minor, currency, baseMinor) {
  const base = baseOf(ctx);
  const cur = isCurrencyCode(currency) ? currency : base;
  return h('span.plan-native',
    amountText(minor, { tone: 'neutral', currency: cur }),
    cur !== base && baseMinor !== undefined && baseMinor !== null
      ? h('span.plan-native-base.muted.small', '≈ ', amountText(baseMinor, { tone: 'neutral', currency: base })) : null);
}

function how(summary, ...lines) {
  return details({ summary, cls: 'plan-how', children: h('div.plan-formula', lines) });
}
/** An equation line: strings for the words and operators, sm(...) for the amounts. */
const eq = (...parts) => h('p.plan-eq', parts);

// ---------------------------------------------------------------------------------------------
// The liquidity picture
// ---------------------------------------------------------------------------------------------

function planRow({ label, value, hint, tone, children, how: howNode, id }) {
  return h('div.plan-row', { class: tone ? `plan-row-${tone}` : '', dataset: { row: id } },
    h('div.plan-row-head', h('span.plan-row-label', label), h('span.plan-row-value', value)),
    hint ? h('p.plan-row-hint', hint) : null,
    children || null,
    howNode || null);
}

/**
 * The accounts behind a total, one line each. A negative balance (an overdraft or a card) is not part of the money
 * available: liquidity reserves it as an obligation due now, so its line says where it is counted.
 */
function accountLines(ctx, rows, key = 'balance') {
  const base = baseOf(ctx);
  const list = (rows || []).filter((r) => safe(r[key]) !== 0);
  if (!list.length) return null;
  return h('ul.plan-lines', list.map((r) => {
    const cur = curOfAccount(ctx, r.account);
    const negative = safe(r[key]) < 0;
    return h('li', { class: negative ? 'is-negative' : '' },
      h('span.plan-line-name', r.account.name,
        negative ? h('span.plan-line-note.muted.small', 'محسوب في الالتزامات') : null),
      nativeAmount(ctx, r[key], cur, cur !== base ? (r.balanceBase ?? null) : null));
  }));
}

function liquidityPicture(ctx, liq) {
  const { state } = ctx;
  const settings = state.settings || {};
  const base = baseOf(ctx);
  const op = liq.operating;
  const em = liq.emergency;
  const avg = liq.avgExpenses?.amount || 0;
  const payday = Number(settings.payday);
  const hasPayday = Number.isInteger(payday) && payday >= 1 && payday <= 31 && op.daysToPayday !== null;
  const bufferPct = settingNum(settings, 'operatingBufferPct');
  const minPct = settingNum(settings, 'minOperatingPct');
  const accountsById = new Map(state.accounts.map((a) => [a.id, a]));

  const rows = [];

  // 1. available: each positive balance, a foreign one with the base value that is summed.
  const availableTerms = op.accounts.filter((r) => safe(r.balance) > 0).flatMap((r, i) => {
    const cur = curOfAccount(ctx, r.account);
    return [i ? ' + ' : '', `${r.account.name} `, sm(r.balance, { currency: cur }),
      cur !== base && Number.isFinite(r.balanceBase) ? [' (≈ ', sm(r.balanceBase, { currency: base }), ')'] : null];
  });
  rows.push(planRow({
    id: 'available',
    label: 'المتاح للصرف دلوقتي',
    value: amountText(op.available, { tone: 'neutral', big: true }),
    hint: 'مجموع حساباتك التشغيلية: اللي بتصرف منه يوم بيوم.',
    children: accountLines(ctx, op.accounts),
    how: how('إزاي اتحسبت؟',
      h('p', 'المتاح = مجموع أرصدة الحسابات التشغيلية (الأرصدة الموجبة بس)، محوّلة للعملة الأساسية.'),
      eq(availableTerms.length ? availableTerms : sm(0), ' = ', sm(op.available))),
  }));

  // 2. operating target
  let targetHint;
  if (liq.needsEstimate) targetHint = 'لسه مش عارفين متوسط مصاريفك، فمش قادرين نحدد المبلغ ده بدقة.';
  else if (hasPayday) targetHint = `فاضل ${digitize(String(op.daysToPayday))} ${op.daysToPayday >= 3 && op.daysToPayday <= 10 ? 'أيام' : 'يوم'} على القبض (يوم ${digitize(String(payday))} من الشهر)، فبنسيب لك مصاريف الفترة دي بس سائلة، مش شهر كامل.`;
  else targetHint = 'ماحددتش يوم قبض، فبنسيب لك مصاريف شهر كامل سائلة علشان تطمّن.';
  const cycleLine = hasPayday
    ? `نسبة الفترة الباقية = ${digitize(String(op.daysToPayday))} يوم ÷ طول دورة القبض = ${pct(op.cycleFraction * 100, 0)}`
    : 'من غير يوم قبض بنعتبر النسبة 100% (شهر كامل).';
  rows.push(planRow({
    id: 'target',
    label: 'محتاجه سائل للتشغيل',
    value: amountText(op.target, { tone: 'neutral', big: true }),
    hint: targetHint,
    how: how('إزاي اتحسبت؟',
      h('p', 'المطلوب للتشغيل = الأكبر من: الحد الأدنى، أو مصاريف الفترة الباقية مضافًا لها هامش أمان.'),
      eq(`الحد الأدنى = ${pct(minPct, 0)} × متوسط المصاريف `, sm(avg), ' = ', sm(op.minTarget)),
      h('p', cycleLine),
      eq('متوسط المصاريف ', sm(avg), ` × ${pct(op.cycleFraction * 100, 0)} × (1 + هامش ${pct(bufferPct, 0)}) = `,
        sm(Math.round(avg * op.cycleFraction * (1 + bufferPct / 100)))),
      eq('المطلوب = ', sm(op.target))),
  }));

  // 3. near obligations (zakat and purification come once per currency they are owed in: see obligationLabels)
  const obl = liq.obligations;
  const oblLabels = obligationLabels(obl.items, base);
  rows.push(planRow({
    id: 'obligations',
    label: 'التزامات في الـ 30 يوم الجايين',
    value: amountText(obl.total, { tone: 'neutral', big: true }),
    hint: obl.items.length ? 'فلوس ليها ميعاد قريب، فبنحجزها قبل ما نعتبر أي مبلغ مركون.' : 'مفيش التزامات قريبة. ممتاز.',
    children: obl.items.length ? h('ul.plan-lines.plan-obls', obl.items.map((it, i) => h('li', { dataset: { kind: it.kind } },
      h('span.plan-obl-main', icon(KIND_ICON[it.kind] || 'clock', { size: 16 }),
        h('span.plan-obl-label', oblLabels[i]),
        it.dueDate && it.kind !== 'purification'
          ? h('span.muted.small', it.overdue ? 'متأخر' : relative(it.dueDate, ctx.today)) : null),
      nativeAmount(ctx, it.amount, it.currency ?? base, it.currency && it.currency !== base ? it.amountBase ?? null : null)))) : null,
    how: obl.items.length ? how('إزاي اتحسبت؟',
      h('p', 'الالتزامات = أقساط وديون مستحقة + زكاة قربت + عمليات متكررة كبيرة + فلوس تطهير لازم تتخلص منها، لحد 30 يوم.'),
      eq(obl.items.flatMap((it, i) => [i ? ' + ' : '', sm(it.amountBase ?? it.amount)]), ' = ', sm(obl.total))) : null,
  }));

  // 4. emergency fund (a gap left only by currency rounding counts as complete: see emergencyShown)
  const shown = emergencyShown(ctx, em);
  const emTone = shown.status === 'complete' ? 'success' : shown.status === 'none' ? 'danger' : 'warning';
  const emBadge = shown.status === 'complete' ? badge('مكتمل', 'success') : shown.status === 'none' ? badge('لسه مفيش', 'danger') : badge('بيتبني', 'warning');
  const coverage = `بيغطي ${monthsText(settings, em.coverageMonths)} من ${monthsText(settings, em.targetMonths)} مصاريف`;
  let emHint = 'هيتحدد الهدف أول ما نعرف متوسط مصاريفك.';
  if (em.target > 0 && shown.residue > 0) emHint = [coverage, '. الفرق ', sm(shown.residue), ' كسور من تحويل العملة، فالصندوق مكتمل.'];
  else if (em.target > 0) emHint = [coverage, shown.gap > 0 ? ['، وناقصه ', sm(shown.gap)] : null, '.'];
  rows.push(planRow({
    id: 'emergency',
    label: h('span.plan-inline', 'صندوق الطوارئ', emBadge),
    value: h('span.plan-ratio', amountText(em.current, { tone: 'neutral', big: true }),
      em.target > 0 ? h('span.muted.small', ' من ', amountText(em.target, { tone: 'neutral' })) : null),
    hint: emHint,
    children: em.target > 0
      ? progressBar({ value: shown.residue > 0 ? em.target : em.current, max: em.target, tone: emTone, label: 'تقدم صندوق الطوارئ' })
      : null,
    how: how('إزاي اتحسبت؟',
      h('p', 'هدف الصندوق = متوسط المصاريف الشهرية × عدد شهور الطوارئ اللي اخترتها.'),
      eq(sm(avg), ` × ${monthsText(settings, em.targetMonths)} = `, sm(em.target)),
      eq('الناقص = ', sm(em.target), ' − ', sm(em.current), ' = ', sm(em.gap)),
      shown.residue > 0
        ? h('p', `الفرق ده أقل من ${shown.minorName} واحدة بسعر الصرف، وجاي من تحويل العملة، فبنعتبر الصندوق مكتمل.`)
        : null),
  }));

  // 5. idle money or deficit
  const idle = liq.idle;
  if (liq.deficit > 0) {
    rows.push(planRow({
      id: 'deficit',
      tone: 'danger',
      label: 'عجز في السيولة',
      value: amountText(liq.deficit, { tone: 'out', big: true }),
      hint: 'سيولتك ناقصة عن اللي محتاجه. غطّي العجز الأول قبل ما تستثمر أي حاجة.',
      how: how('إزاي اتحسبت؟', eq('العجز = ', sm(op.target), ' + ', sm(obl.total), ' − ', sm(op.available), ' = ', sm(liq.deficit))),
    }));
  } else {
    const sources = (idle.byAccount || []).filter((s) => s.amount > 0);
    rows.push(planRow({
      id: 'idle',
      tone: idle.amount > 0 ? 'gold' : 'ok',
      label: 'مركونة (من غير شغل)',
      value: amountText(idle.amount, { tone: 'neutral', big: true }),
      hint: idle.amount > 0
        ? ['ركنتها ممكن تكلّفك حوالي ', sm(idle.lostMonthlyProfit), ' ربح متوقع ضايع في الشهر، والتضخم بياكل ',
          sm(idle.inflationMonthlyLoss), ' من قيمتها في الشهر.']
        : (liq.needsEstimate ? 'هنحسبها أول ما نعرف متوسط مصاريفك.' : 'مفيش فلوس زيادة عن احتياجك. فلوسك شغالة.'),
      children: sources.length ? h('ul.plan-lines', sources.map((s) => {
        const acc = accountsById.get(s.accountId);
        const cur = isCurrencyCode(s.currency) ? s.currency : curOfAccount(ctx, acc);
        return h('li', h('span', `من: ${acc ? acc.name : 'حساب'}`), nativeAmount(ctx, s.amount, cur, cur !== base ? s.amountBase : null));
      })) : null,
      how: how('إزاي اتحسبت؟',
        h('p', 'المركونة = المتاح − المطلوب للتشغيل − الالتزامات القريبة (ومش أقل من صفر).'),
        eq(sm(op.available), ' − ', sm(op.target), ' − ', sm(obl.total), ' = ', sm(idle.amount)),
        h('p', `الربح الضايع (متوقع) = المركونة × عائد مرجعي متوقع ${pct(idle.referenceReturnPct, 1)} ÷ 12 شهر = `, sm(idle.lostMonthlyProfit)),
        h('p', `خسارة التضخم = المركونة × تضخم ${pct(settingNum(settings, 'inflationPct'), 1)} ÷ 12 شهر = `, sm(idle.inflationMonthlyLoss))),
    }));
  }
  return card({
    title: 'صورة سيولتك',
    subtitle: 'قبل ما نوزّع أي جنيه، لازم نتأكد إنك مش هتحتاجه.',
    icon: 'scale',
    cls: 'plan-picture',
    children: h('div.plan-rows', rows),
  });
}

function waterfall() {
  return h('div.plan-waterfall', { role: 'list', attrs: { 'aria-label': 'ترتيب التوزيع' } },
    STEPS.flatMap((s, i) => [
      h('span.plan-wf-step', { role: 'listitem' }, h('span.plan-wf-num', digitize(String(i + 1))), icon(s.icon, { size: 16 }), h('span', s.label)),
      i < STEPS.length - 1 ? h('span.plan-wf-arrow', { attrs: { 'aria-hidden': 'true' } }, icon('chevronLeft', { size: 16 })) : null,
    ]));
}

// ---------------------------------------------------------------------------------------------
// Guided execution
// ---------------------------------------------------------------------------------------------

const noteFor = (action) => `من خطة وزّع فلوسك: ${stepLabel(action)}`;

function stepsOf(ctx, action) {
  if (action.fromAccounts && action.fromAccounts.length) {
    const accounts = new Map(ctx.state.accounts.map((a) => [a.id, a]));
    return action.fromAccounts.map((f) => ({
      accountId: f.accountId,
      amount: f.amount,
      currency: isCurrencyCode(f.currency) ? f.currency : curOfAccount(ctx, accounts.get(f.accountId)),
    }));
  }
  return [{ accountId: null, amount: action.amount, currency: baseOf(ctx) }];
}

function findSavingsAccount(ctx, action, step) {
  const st = ctx.store.getState();
  return st.accounts.find((a) => {
    if (a.archived || a.type !== 'savings' || a.id === step.accountId) return false;
    if (curOfAccount(ctx, a) !== step.currency) return false;
    if (action.step === 'emergency') return !!a.isEmergencyFund && !a.goalId;
    if (action.step === 'goal') return a.goalId === action.goalId;
    return !a.isEmergencyFund && !a.goalId;
  });
}

function findHoldings(ctx, action, step) {
  const st = ctx.store.getState();
  const goals = activeGoalIds(st);
  return st.holdings.filter((x) => {
    if (x.archived || x.assetClass !== action.assetClass) return false;
    if ((isCurrencyCode(x.currency) ? x.currency : baseOf(ctx)) !== step.currency) return false;
    if (action.step === 'goal') return x.goalId === action.goalId;
    const bucket = resolveHoldingBucket(x, goals);
    return action.step === 'emergency' ? bucket === 'emergency' : bucket === 'long' && !x.goalId;
  });
}

function chooseHolding(ctx, action, holdings, onPick, onNew) {
  let picked = false;
  const modal = openModal({
    title: 'تشتري في أنهي استثمار؟',
    size: 'sm',
    body: (close) => h('div.plan-choose',
      h('p.muted', `عندك استثمار من نوع «${ASSET_CLASSES[action.assetClass].short || ASSET_CLASSES[action.assetClass].label}» في نفس الغرض. الأحسن تزوّد عليه بدل ما تفتح واحد جديد.`),
      h('div.stack-sm', holdings.map((x) => h('button.plan-choice', {
        type: 'button', dataset: { holdingId: x.id },
        onClick: () => { picked = true; close(); onPick(x); },
      }, h('span.emoji', ASSET_CLASSES[x.assetClass].icon), h('span.grow', x.name), icon('chevronLeft', { size: 16 })))),
      button('استثمار جديد', { variant: 'soft', icon: 'plus', block: true, onClick: () => { picked = true; close(); onNew(); } })),
  });
  return { modal, wasPicked: () => picked };
}

/** The whole guided flow: one transfer / purchase per source account, each step re-reading fresh state. */
export function executePlanAction(ctx, action) {
  const steps = stepsOf(ctx, action);
  const cls = ASSET_CLASSES[action.assetClass];
  const vs = ctx.viewState;

  const done = () => {
    if (vs) vs.executed = true;
    ctx.toast('خلّصت خطوات التنفيذ. الخطة اتحدّثت بالأرقام الجديدة.', { type: 'success' });
  };

  const run = (i) => {
    if (i >= steps.length) { done(); return; }
    const step = steps[i];
    const next = () => run(i + 1);
    if (cls.asAccount) {
      const go = (account) => openTxForm(ctx, {
        type: 'transfer',
        prefill: {
          type: 'transfer', amount: step.amount, accountId: step.accountId || undefined, toAccountId: account.id, note: noteFor(action),
        },
        onSaved: next,
      });
      const existing = findSavingsAccount(ctx, action, step);
      if (existing) { go(existing); return; }
      openAccountForm(ctx, {
        prefill: {
          type: 'savings', name: 'حساب توفير إسلامي', currency: step.currency,
          isEmergencyFund: action.step === 'emergency', goalId: action.step === 'goal' ? action.goalId : undefined,
        },
        onSaved: go,
      });
      return;
    }
    const buy = (holding) => openInvestTxForm(ctx, {
      holdingId: holding.id,
      type: 'buy',
      prefill: { amount: step.amount, accountId: step.accountId || undefined },
      onSaved: (tx) => { if (tx) next(); },
    });
    const create = () => openHoldingForm(ctx, {
      prefill: {
        assetClass: action.assetClass,
        bucket: action.step === 'emergency' ? 'emergency' : 'long',
        goalId: action.step === 'goal' ? action.goalId : undefined,
        currency: step.currency,
      },
      onSaved: buy,
    });
    const existing = findHoldings(ctx, action, step);
    if (existing.length) chooseHolding(ctx, action, existing, buy, create);
    else create();
  };
  run(0);
}

// ---------------------------------------------------------------------------------------------
// Actions list
// ---------------------------------------------------------------------------------------------

/**
 * The verified sources behind each of an action's conditions, aligned with action.conditions: the action's own
 * conditionSourceIds when the plan carries them, else its asset class's (the plan copies the class's conditions in
 * order). [] for a condition that cites nothing, and for every condition when the lists do not line up.
 */
function conditionSources(action) {
  const conditions = action.conditions || [];
  const cls = ASSET_CLASSES[action.assetClass];
  const own = Array.isArray(action.conditionSourceIds) && action.conditionSourceIds.length === conditions.length
    ? action.conditionSourceIds : null;
  const fromClass = cls && Array.isArray(cls.conditionSourceIds) && cls.conditionSourceIds.length === conditions.length
    && (cls.conditions || []).every((c, i) => c === conditions[i]) ? cls.conditionSourceIds : null;
  const ids = own || fromClass;
  return conditions.map((_, i) => (ids && Array.isArray(ids[i]) ? ids[i] : []));
}

function actionCard(ctx, action, index) {
  const base = baseOf(ctx);
  const cls = ASSET_CLASSES[action.assetClass] || ASSET_CLASSES.other;
  const accounts = new Map(ctx.state.accounts.map((a) => [a.id, a]));
  const from = (action.fromAccounts || []).map((f) => {
    const acc = accounts.get(f.accountId);
    const cur = isCurrencyCode(f.currency) ? f.currency : curOfAccount(ctx, acc);
    return { name: acc ? acc.name : 'حساب', amount: f.amount, currency: cur, base: f.amountBase ?? (cur === base ? f.amount : null) };
  });
  const verb = cls.asAccount ? 'حوّل' : 'اشتري';
  const condSources = conditionSources(action);
  return h('article.card.plan-action', {
    dataset: { action: action.id, step: action.step },
    style: { '--plan-color': cls.color },
  },
  h('div.plan-action-top',
    h('span.plan-action-icon', h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, cls.icon)),
    h('div.plan-action-title',
      h('div.plan-action-badges',
        badge(stepLabel(action), action.step === 'emergency' ? 'warning' : action.step === 'goal' ? 'gold' : 'primary'),
        h('span.muted.small', `الخطوة ${digitize(String(index + 1))}`)),
      h('h3', action.label)),
    h('div.plan-action-amount', amountText(action.amount, { tone: 'neutral', big: true }),
      h('span.muted.small', 'بالعملة الأساسية'))),
  h('div.plan-profit',
    h('div.plan-profit-item', h('span.muted.small', 'عائد متوقع'), h('strong', `${pct(action.expectedReturnPct, 1)} سنويًا`)),
    h('div.plan-profit-item', h('span.muted.small', 'ربح متوقع شهريًا'), h('strong', sm(safe(action.expectedMonthlyProfit), { currency: base }))),
    h('div.plan-profit-item', h('span.muted.small', 'ربح متوقع سنويًا'), h('strong', sm(safe(action.expectedAnnualProfit), { currency: base })))),
  h('p.plan-reason', sensitiveText(action.reason)),
  cls.contract ? h('p.plan-contract.muted.small', `نوع العقد: ${cls.contract}`) : null,
  from.length ? h('div.plan-from',
    h('span.plan-from-label', 'من:'),
    h('ul', from.map((f) => h('li', h('span.plan-from-name', f.name), nativeAmount(ctx, f.amount, f.currency, f.currency !== base ? f.base : null))))) : null,
  action.conditions && action.conditions.length ? h('div.plan-conds',
    h('h4', 'قبل ما تنفّذ اتأكد من'),
    h('ul.plan-checks', action.conditions.map((c, i) => {
      // A condition that names a standard, a resolution or a fatwa links its verified sources right under it.
      const links = sourceLinks(sourcesFor(condSources[i]), { compact: true });
      return h('li', icon('check', { size: 16 }), h('div.plan-check-text', h('span', c), links));
    }))) : null,
  action.vehicles && action.vehicles.length ? details({
    summary: 'أمثلة تنفّذ بيها',
    cls: 'plan-vehicles',
    children: h('ul.plan-vehicle-list', action.vehicles.map((v) => h('li', v))),
  }) : null,
  h('div.plan-action-foot',
    button(['نفّذ: ', verb, ' ', sm(action.amount, { currency: base })], {
      variant: 'primary', icon: cls.asAccount ? 'transfer' : 'plus', cls: 'plan-exec',
      ariaLabel: `نفّذ ${action.label}`,
      onClick: () => executePlanAction(ctx, action),
    }),
    from.length > 1 ? h('span.muted.small', `هتتنفّذ على ${digitize(String(from.length))} خطوات، واحدة لكل حساب.`) : null));
}

/** The step every plan amount is rounded down to (base minor units), read the way allocation.js reads it. */
const roundingStepOf = (ctx) => Math.max(1, Math.floor(settingNum(ctx.state.settings, 'roundingStep')));

function summaryCard(ctx, plan) {
  const base = baseOf(ctx);
  const s = plan.summary;
  const step = roundingStepOf(ctx);
  return card({
    cls: 'plan-summary', tone: 'primary',
    children: [
      h('div.plan-summary-grid',
        h('div', h('div.plan-sum-label', plan.mode === 'idle' ? 'اللي هنوزّعه' : 'المبلغ اللي هتوزّعه'), amountText(s.allocated, { tone: 'neutral', big: true, currency: base })),
        h('div', h('div.plan-sum-label', 'ربح متوقع في الشهر'), amountText(safe(s.expectedMonthlyProfit), { tone: 'neutral', big: true, currency: base })),
        h('div', h('div.plan-sum-label', 'ربح متوقع في السنة'), amountText(safe(s.expectedAnnualProfit), { tone: 'neutral', big: true, currency: base })),
        h('div', h('div.plan-sum-label', 'متوسط العائد المتوقع'), h('span.plan-sum-pct', pct(s.blendedReturnPct, 1)))),
      h('p.plan-sum-note', 'كل الأرقام دي متوقعة مش مضمونة: بتتغير مع أرباح الجهات الفعلية.'),
      // Each step is rounded down on its own, so the total can be a little under the money planned.
      step > 1 ? h('p.plan-sum-round', 'المبالغ مقرّبة لتحت لأقرب ', sm(step, { currency: base }), '.') : null,
    ],
  });
}

/** What the plan leaves liquid, and why: rounding each step down, and parts under the minimum for one step. */
function leftoverLine(ctx, plan) {
  const base = baseOf(ctx);
  const step = roundingStepOf(ctx);
  const min = settingNum(ctx.state.settings, 'minActionAmount');
  const why = step > 1
    ? [': من تقريب المبالغ لتحت، ومن أي جزء أقل من الحد الأدنى للتنفيذ (', sm(min, { currency: base }), ').']
    : [' لأنه أقل من الحد الأدنى للتنفيذ (', sm(min, { currency: base }), ').'];
  return h('p.plan-leftover.muted.small', 'الباقي ', sm(plan.summary.leftover, { currency: base }), ' هيفضل سائل عندك', why);
}

function warningNode(ctx, w) {
  const tone = w.code === 'deficit' || w.code === 'noncompliant_holdings' ? 'danger' : 'warning';
  let action;
  if (w.code === 'deficit') action = { label: 'راجع حساباتك', onClick: () => ctx.navigate('accounts') };
  else if (w.code === 'needs_estimate') action = { label: 'اكتب تقدير مصاريفك', onClick: () => ctx.navigate('settings', { section: 'liquidity' }) };
  else if (w.code === 'noncompliant_holdings') action = { label: 'افتح الاستثمارات', onClick: () => ctx.navigate('investments') };
  else if (w.code === 'no_metal_price') action = { label: 'سجّل سعر المعادن', onClick: () => openMetalPricesForm(ctx) };
  const title = {
    deficit: 'سيولتك مش كفاية', needs_estimate: 'محتاجين نعرف مصاريفك', noncompliant_holdings: 'استثمار غير متوافق', no_metal_price: 'سعر المعادن مش مسجّل',
  }[w.code];
  const extra = w.code === 'deficit'
    ? 'اللي تعمله: أجّل المشتريات اللي مش ضرورية، أو حوّل من حساب توفير سهل السحب لحسابك التشغيلي، وبعدها ارجع هنا.' : null;
  return h('div.plan-warning', { dataset: { warning: w.code } },
    alertBox({ tone, title, message: sensitiveText(w.message), action }),
    extra ? h('p.plan-warning-extra.small', extra) : null);
}

function manualForm(ctx, vs) {
  const control = amountInput({
    name: 'manualAmount', value: vs.manualAmount || null,
    placeholder: 'مثلًا 20000',
    onChange: (v) => { vs.manualDraft = v; },
  });
  const form = h('form.plan-manual-form', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const v = readForm(form).manualAmount;
      if (!v || v <= 0) { setErrors(form, { manualAmount: 'اكتب مبلغ أكبر من صفر' }); return; }
      setErrors(form, {});
      vs.manualAmount = v;
      ctx.rerender();
    },
  },
  field({ label: 'المبلغ اللي عايز توزّعه', hint: 'بالعملة الأساسية. مش لازم يكون من فلوسك المركونة: ممكن مكافأة أو مبلغ جالك.', control, name: 'manualAmount' }),
  h('div.plan-manual-actions',
    button('وزّع المبلغ', { type: 'submit', icon: 'sparkles' }),
    vs.manualAmount ? button('امسح', { variant: 'ghost', onClick: () => { vs.manualAmount = null; vs.manualDraft = null; ctx.rerender(); } }) : null));
  return card({ title: 'مبلغ عايز توزّعه', icon: 'plus', cls: 'plan-manual', children: form });
}

// ---------------------------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------------------------

export const view = {
  id: 'plan',
  title: 'وزّع فلوسك',
  icon: 'sparkles',
  render(ctx) {
    const vs = ctx.viewState || {};
    // Params from the advice screen ({ mode: 'manual', amount }), applied once per navigation.
    const paramsToken = `${ctx.params.mode || ''}|${ctx.params.amount || ''}|${location.hash}`;
    if (vs.paramsToken !== paramsToken) {
      vs.paramsToken = paramsToken;
      if (ctx.params.mode === 'manual') {
        vs.mode = 'manual';
        const amount = Number(ctx.params.amount);
        if (Number.isSafeInteger(amount) && amount > 0) { vs.manualAmount = amount; vs.manualDraft = null; }
      }
    }
    const mode = vs.mode === 'manual' ? 'manual' : 'idle';
    const { state } = ctx;
    const liq = ctx.d.liquidity;
    const hasAccounts = state.accounts.some((a) => !a.archived);
    const manual = mode === 'manual';
    const plan = manual
      ? (vs.manualAmount > 0 ? buildAllocationPlan(state, ctx.today, { amount: vs.manualAmount, liquidity: liq }) : null)
      : ctx.d.plan;

    // Everything under the tabs is the tab panel: tabs() gives it role="tabpanel", labels it with the active tab and
    // points that tab's aria-controls at it.
    const panel = h('div.plan-panel', { dataset: { mode } });
    const root = h('div.page.plan-page',
      pageHeader({
        title: 'وزّع فلوسك',
        subtitle: 'ولا جنيه واقف من غير شغل، ومن غير ما نلمس السيولة اللي محتاجها.',
      }),
      tabs({
        items: [{ id: 'idle', label: 'فلوسي المركونة' }, { id: 'manual', label: 'مبلغ أحدده' }],
        active: mode,
        cls: 'plan-tabs',
        label: 'أقسام الخطة',
        panel,
        onChange: (id) => { vs.mode = id; ctx.rerender(); },
      }),
      panel);

    if (!hasAccounts && !manual) {
      panel.append(emptyState({
        icon: 'wallet', title: 'لسه مفيش حسابات',
        message: 'ضيف حساباتك وأرصدتها الأول، وميزان يعرف كام فلوس مركونة ويقولك توزّعها إزاي.',
        action: { label: 'ضيف أول حساب', icon: 'plus', onClick: () => openAccountForm(ctx) },
      }));
      return root;
    }

    panel.append(liquidityPicture(ctx, liq), h('div.stack-sm', waterfall(), h('p.muted.small.plan-wf-note', 'بنكمّل صندوق الطوارئ الأول، وبعدها أهدافك، والباقي استثمار طويل الأجل.')));

    if (manual) panel.append(manualForm(ctx, vs));

    if (plan) {
      for (const w of plan.warnings) panel.append(warningNode(ctx, w));
    }

    if (manual && !plan) {
      panel.append(emptyState({ icon: 'sparkles', title: 'اكتب المبلغ وهنقولك توزّعه إزاي', message: 'هنرتّبه: الطوارئ الأول، بعدين أهدافك، وبعدها استثمار طويل الأجل.' }));
    } else if (plan && plan.actions.length) {
      panel.append(summaryCard(ctx, plan));
      if (manual) {
        panel.append(alertBox({ tone: 'info', message: 'اختار الحساب اللي هتحوّل منه وانت بتنفّذ كل خطوة. لو حسابك بعملة غير الأساسية اكتب المبلغ بعملته.' }));
      }
      panel.append(h('section.plan-actions', { ariaLabel: 'خطوات التوزيع' },
        h('div.section-title', h('h2', 'خطوات التوزيع')),
        h('div.stack', plan.actions.map((a, i) => actionCard(ctx, a, i)))));
      if (plan.summary.leftover > 0) panel.append(leftoverLine(ctx, plan));
    } else if (plan && !plan.warnings.some((w) => w.code === 'deficit' || w.code === 'needs_estimate')) {
      const done = !manual && vs.executed;
      panel.append(card({
        tone: 'success', cls: 'plan-allgood',
        children: h('div.plan-allgood-body', h('span.plan-allgood-icon', icon('check', { size: 26 })),
          h('div', h('h3', done ? 'خلّصت التوزيع. فلوسك كلها شغالة ✓' : 'فلوسك كلها شغالة ✓'),
            h('p.muted', manual
              ? 'المبلغ ده أقل من الحد الأدنى للتنفيذ، فخلّيه سائل أو زوّده الأول.'
              : 'مفيش فلوس مركونة زيادة عن احتياجك دلوقتي. لو جالك مبلغ جديد، جرّب «مبلغ أحدده».'),
            manual ? null : button('مبلغ أحدده', { variant: 'soft', size: 'sm', onClick: () => { vs.mode = 'manual'; ctx.rerender(); } }))),
      }));
    }

    panel.append(card({
      cls: 'plan-disclaimer',
      children: h('div.plan-disclaimer-body',
        icon('info', { size: 18 }),
        h('div',
          h('p', 'العوائد المذكورة هنا متوقعة مش مضمونة: بتتغير حسب الأرباح الفعلية للجهة اللي بتستثمر فيها، وممكن تقل أو تزيد. راجع شروط كل منتج قبل ما تنفّذ.'),
          h('p.muted.small', SHARIA_DISCLAIMER),
          button('اتعلّم أكتر', { variant: 'ghost', size: 'sm', icon: 'book', onClick: () => ctx.navigate('learn') }))),
    }));
    return root;
  },
};
