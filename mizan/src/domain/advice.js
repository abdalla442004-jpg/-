// Investment advice (SPEC §15.3.4). Each item says where it comes from (`provenance`): the user's data, a Mizan
// default (INVEST_DEFAULTS), one of the Sharia rules Mizan follows (§11) or Mizan's general guidance. An item cites a
// source only through adviceCitations (verified claims: ADVICE_CLAIMS, and by asset class for exits and for a
// concentration item about one stock), names an outside body only when it cites that body, and `sources` lists exactly
// the sources the items cite. The readiness checks live in readiness.js (the SPEC allows the move).
//
// Currencies (SPEC §13): amounts are in the base currency (settings.currency) unless a row says otherwise;
// purification stays in the currency it was earned in. Pure functions with an explicit asOf; no Date.
import { ASSET_CLASSES, RISK_PROFILES, RISK_QUESTIONS } from '../core/constants.js';
import { INVEST_DEFAULTS } from '../core/investDefaults.js';
import { sourcesFor } from '../core/sources.js';
import { adviceCitations } from '../core/adviceSources.js';
import { getDerived } from './derive.js';
import { concentrationChecks, contributionPlan, exitFigures, rebalancePlan } from './rebalance.js';
import { investReadiness as readinessOf } from './readiness.js';
import { investText, purificationText, quoted, settingNumber } from './investHelpers.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const classOf = (cls) => (own(ASSET_CLASSES, cls) ? ASSET_CLASSES[cls] : ASSET_CLASSES.other);
const QUESTION_WORDS = ['سؤال', 'سؤالين', 'أسئلة', 'سؤال'];
// Copy whose wording was checked against the cited claims; keep it verbatim.
const EXIT_PURIFY = 'والربح يتطهّر حسب قاعدة ميزان';
// The idle-money item cites portfolio:vanguard-lump-sum-vs-dca ("not delaying when funds are available").
const IDLE_MONEY_RESEARCH = 'وأبحاث Vanguard على بيانات عالمية بتقول إن المستثمر بيستفيد لما ما يأخّرش '
  + 'استثمار الفلوس المتاحة، وده بعد ما السيولة والطوارئ يكملوا.';

/**
 * Readiness to invest (SPEC §15.3.4) → { ready, blockingCount, items }; see readiness.js. Kept here too because the
 * SPEC lists it with the advice API.
 */
export function investReadiness(state, asOf, d = getDerived(state, asOf)) {
  return readinessOf(state, asOf, d);
}

// ---------------------------------------------------------------------------
// Advice
// ---------------------------------------------------------------------------

const BALANCE = Object.freeze({ route: 'advice', params: { tab: 'balance' } });

/** context: what the item is about ({ assetClass }), for the rules whose claims depend on it (see adviceSources.js). */
function adviceItem(id, priority, tone, fields, context) {
  const { claimIds, sourceIds } = adviceCitations(id, context);
  return {
    id,
    priority,
    tone,
    title: fields.title,
    body: fields.body,
    action: fields.action || null,
    sourceIds: [...sourceIds],
    claimIds: [...claimIds],
    provenance: fields.provenance,
    defaultsUsed: fields.defaultsUsed || [],
    settingsUsed: fields.settingsUsed || [],
    insightId: fields.insightId ?? null,
    data: fields.data ?? {},
  };
}

function byPriorityThenId(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** The target class with the largest drift (ties: drift-row order). */
function largestDrift(rows) {
  let worst = null;
  for (const r of rows) {
    if (!r.inTarget) continue;
    if (!worst || Math.abs(r.diffPct) > Math.abs(worst.diffPct) + 1e-9) worst = r;
  }
  return worst;
}

/** "a، b و c" */
function joinLabels(labels) {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join('، ')} و${labels[labels.length - 1]}`;
}

function exitAdvice(P, settings, t) {
  return (P.noncompliant || []).map((it) => {
    const ex = exitFigures(it, settings);
    const long = it.bucket === 'long';
    const capitalNative = ex.nativeValue - ex.toPurifyNative;
    const profit = ex.toPurifyNative > 0 ? `، واللي زيادة عنه (حوالي ${t.money(ex.toPurifyNative, ex.currency)}) ربح` : '';
    return adviceItem(`exit-noncompliant:${it.holding.id}`, 10, 'danger', {
      title: `${quoted(it.holding.name)} مش متوافق`,
      body: `اخرج منه في أقرب فرصة: رأس مالك (حوالي ${t.money(capitalNative, ex.currency)}) يرجع لخطتك${profit}، ${EXIT_PURIFY}.`,
      action: long
        ? { label: 'شوف خطة التوازن', ...BALANCE }
        : { label: 'افتح الاستثمار', route: 'investments', params: { holdingId: it.holding.id } },
      provenance: 'mizan_rule',
      insightId: `noncompliant:${it.holding.id}`,
      data: {
        holdingId: it.holding.id, bucket: it.bucket, value: ex.value, capital: ex.capital, toPurify: ex.toPurify,
        currency: ex.currency, capitalNative, toPurifyNative: ex.toPurifyNative,
      },
    }, { assetClass: it.assetClass });
  });
}

function soonMoneyAdvice(list, t) {
  return list.map((x) => {
    const label = classOf(x.assetClass).short;
    let body;
    if (x.reason === 'emergency') {
      body = `ده جوه صندوق الطوارئ وسعره بيتحرك (${label}). فلوس الطوارئ الأحسن تكون في وعاء سهل السحب وقليل المخاطرة.`;
    } else {
      const left = isNum(x.monthsLeft) && x.monthsLeft > 0
        ? `فاضله حوالي ${t.months(Math.ceil(x.monthsLeft - 1e-9))}` : 'ميعاده قرّب';
      body = `ده لهدف ${quoted(x.goalName)} اللي ${left}، وسعره بيتحرك (${label}). الفلوس اللي محتاجها قريب الأحسن تكون في وعاء قليل المخاطرة.`;
    }
    return adviceItem(`soon-money:${x.holdingId}`, 22, 'warning', {
      title: `${quoted(x.name)} فلوس محتاجها قريب`,
      body,
      action: { label: 'افتح الاستثمار', route: 'investments', params: { holdingId: x.holdingId } },
      provenance: 'mizan_default',
      defaultsUsed: ['soonMoneyMaxRisk'],
      data: { ...x },
    });
  });
}

function rebalanceAdvice(rb, ct, t) {
  if (!rb.before.outsideBand.length) return [];
  const worst = largestDrift(rb.before.drift);
  const under = rb.before.drift.filter((r) => r.inTarget && r.diffPct < -1e-9).map((r) => r.label);
  const parts = [
    `${worst.label}: ${t.pct(worst.currentPct)} من محفظتك الطويلة والمستهدف ${t.pct(worst.targetPct)} (الفرق ${t.points(Math.round(Math.abs(worst.diffPct) * 10) / 10)} والحد المسموح ${t.num(rb.bandPct, 1)}).`,
  ];
  if (under.length) parts.push(`وجّه فلوسك الجديدة لـ ${joinLabels(under)}.`);
  const months = ct.monthsToBand.months;
  const defaultsUsed = ['rebalanceBandPct'];
  if (isNum(months) && months > 0) {
    parts.push(`لو استثمرت ${t.money(ct.monthsToBand.monthly)} كل شهر هتوصل للتوازن في حوالي ${t.months(months)}.`);
    defaultsUsed.push('monthsToBandCap');
  }
  if (rb.status === 'needs_sells') parts.push('ولو حابب تبيع، ميزان يقدر يقترح بيع لحد المستهدف بس.');
  return [adviceItem('rebalance', 32, 'warning', {
    title: 'وازن محفظتك',
    body: parts.join(' '),
    action: { label: 'شوف خطة التوازن', ...BALANCE },
    provenance: 'mizan_default',
    defaultsUsed,
    settingsUsed: rb.settingsUsed,
    insightId: 'rebalance',
    data: {
      assetClass: worst.assetClass, currentPct: worst.currentPct, targetPct: worst.targetPct, diffPct: worst.diffPct,
      bandPct: rb.bandPct, outsideBand: rb.before.outsideBand, status: rb.status,
      monthsToBand: ct.monthsToBand.months, monthly: ct.monthsToBand.monthly,
    },
  })];
}

function concentrationAdvice(cc, t, classOfHolding) {
  const out = cc.items.map((x) => {
    const where = x.kind === 'holding' ? 'شركة واحدة' : 'فئة واحدة سعرها بيتحرك';
    return adviceItem(`concentration:${x.kind}:${x.id}`, 34, x.severity === 'info' ? 'info' : 'warning', {
      title: `${quoted(x.label)} واخد حتة كبيرة`,
      body: `${t.pct(x.pct)} من استثماراتك، وميزان بيفضّل ماتعدّيش ${t.pct(x.limitPct)} في ${where}. وجّه فلوسك الجديدة لحاجات تانية.`,
      action: { label: 'شوف خطة التوازن', ...BALANCE },
      provenance: 'mizan_default',
      defaultsUsed: x.kind === 'holding'
        ? ['singleHoldingMaxPct', 'singleHoldingClasses', 'concentrationMinTotalMultiple']
        : ['volatileRiskMin', 'volatileClassMaxPct', 'rebalanceBandPct', 'concentrationMinTotalMultiple'],
      settingsUsed: ['minActionAmount'],
      data: { kind: x.kind, id: x.id, value: x.value, pct: x.pct, limitPct: x.limitPct, severity: x.severity },
    }, { assetClass: x.kind === 'holding' ? classOfHolding.get(x.id) : x.id });
  });
  for (const w of cc.targetWarnings) {
    out.push(adviceItem(`concentration:target:${w.assetClass}`, 35, 'info', {
      title: 'توزيعك المخصص مركّز',
      body: `توزيعك المخصص حاطط ${t.pct(w.targetPct)} في ${w.label}: ده اختيارك، بس سعرها بيتحرك.`,
      action: { label: 'عدّل التوزيع', route: 'settings', params: { section: 'investing' } },
      provenance: 'mizan_default',
      defaultsUsed: ['volatileRiskMin', 'volatileClassMaxPct'],
      settingsUsed: ['customAllocation'],
      data: { ...w },
    }));
  }
  return out;
}

function contributionAdvice(ct, t, min) {
  const s = ct.suggested;
  if (!(s.amount >= min) || !(s.amount > 0)) return [];
  const body = s.source === 'savings'
    ? `اللي بيفضل معاك في المتوسط آخر ${t.months(s.months)} حوالي ${t.money(s.avgNet)}. استثمار ${t.money(s.amount)} كل شهر أسهل من إنك تستنى الوقت المناسب.`
    : `على أساس دخلك المتوقع وهدف الادخار، ممكن تستثمر حوالي ${t.money(s.amount)} كل شهر. سجّل دخلك ومصاريفك علشان نحسبه من بياناتك.`;
  return [adviceItem('contribution', 40, 'info', {
    title: 'استثمر مبلغ ثابت كل شهر',
    body,
    action: { label: 'وزّع المبلغ', route: 'plan', params: { mode: 'manual', amount: s.amount } },
    provenance: ct.provenance,
    defaultsUsed: ['savingsLookbackMonths'],
    settingsUsed: ct.settingsUsed,
    data: { amount: s.amount, source: s.source, months: s.months, avgNet: s.avgNet, byStep: { ...ct.byStep } },
  })];
}

/**
 * Advice (SPEC §15.3.4): readiness, the plans it is based on (rebalance, contribution, concentration) and the items,
 * sorted by priority then id. `d` is a derive() result for (state, asOf).
 */
export function buildAdvice(state, asOf, d = getDerived(state, asOf)) {
  const settings = state?.settings || {};
  const t = investText(settings);
  const min = settingNumber(settings, 'minActionAmount');
  const P = d.portfolio;
  const liq = d.liquidity;
  const readiness = investReadiness(state, asOf, d);
  const status = Object.fromEntries(readiness.items.map((x) => [x.id, x]));
  const rb = rebalancePlan(state, asOf, { portfolio: P });
  const ct = contributionPlan(state, asOf, { liquidity: liq, portfolio: P });
  const cc = concentrationChecks(state, asOf, { portfolio: P });
  const items = [];

  items.push(...exitAdvice(P, settings, t));

  const pur = d.purification || {};
  const purRemaining = pur.remainingBase ?? pur.remaining ?? 0;
  if (purRemaining > 0) {
    items.push(adviceItem('purify-first', 12, 'warning', {
      title: 'طهّر الأول',
      body: `عليك تطهير حوالي ${purificationText(pur, t)} لسه ماتخرجش. خرّجه قبل ما تستثمر فلوس جديدة.`,
      action: { label: 'افتح التطهير', route: 'zakat' },
      provenance: 'mizan_rule', settingsUsed: ['purifyCapitalGains'], insightId: 'purification',
      data: { remaining: purRemaining, byCurrency: pur.byCurrency || null },
    }));
  }

  const zakatOwed = status.zakat_purification.data.zakatOwed;
  if (zakatOwed > 0) {
    items.push(adviceItem('zakat-first', 13, 'danger', {
      title: 'الزكاة المستحقة الأول',
      body: `عليك زكاة حوالي ${t.money(zakatOwed)}. أخرجها الأول وبعدين استثمر اللي يفضل.`,
      action: { label: 'افتح الزكاة', route: 'zakat' },
      provenance: 'mizan_rule', insightId: 'zakat-due', data: { zakatOwed },
    }));
  }

  if (liq.deficit > 0) {
    items.push(adviceItem('liquidity-first', 14, 'danger', {
      title: 'غطّي مصاريفك الأول',
      body: `سيولتك ناقصة حوالي ${t.money(liq.deficit)} عن مصاريفك لحد القبض الجاي والتزاماتك القريبة.`,
      action: { label: 'افتح الخطة', route: 'plan' },
      provenance: 'data', insightId: 'liquidity-deficit', data: { deficit: liq.deficit },
    }));
  }

  if (status.interest_debt.status === 'todo') {
    const debts = status.interest_debt.data.debts;
    const total = debts.reduce((s, x) => s + x.outstandingBase, 0);
    items.push(adviceItem('interest-debt', 15, 'danger', {
      title: 'خلّص الدين اللي بفايدة',
      body: `الفايدة ربا، وتكلفتها مؤكدة، أما أي عائد من الاستثمار فمتوقع بس. سدّ الدين (حوالي ${t.money(total)}) الأول وبعدين استثمر.`,
      action: { label: 'افتح الديون', route: 'debts' },
      provenance: 'mizan_rule', data: { outstanding: total, debts },
    }));
  }

  if (liq.needsEstimate) {
    items.push(adviceItem('estimate-expenses', 19, 'info', {
      title: 'عرّفنا مصاريفك',
      body: 'علشان نحدد صندوق الطوارئ والسيولة اللي تكفيك، سجّل مصاريفك أو اكتب تقدير لمصاريفك الشهرية.',
      action: { label: 'اكتب التقدير', route: 'settings', params: { section: 'income' } },
      provenance: 'mizan_guidance', settingsUsed: ['estimatedMonthlyExpenses'], data: {},
    }));
  }

  const emStatus = status.emergency.status;
  if (emStatus === 'partial' || emStatus === 'todo') {
    const em = liq.emergency;
    items.push(adviceItem('emergency-first', 20, 'warning', {
      title: 'كمّل صندوق الطوارئ',
      body: `فيه ${t.money(em.current)} من ${t.money(em.target)} (${t.months(em.targetMonths)} مصاريف). كمّله الأول في وعاء سهل السحب.`,
      action: { label: 'كمّل الصندوق', route: 'plan' },
      provenance: 'data', settingsUsed: ['emergencyMonths'], insightId: 'emergency-fund',
      data: { current: em.current, target: em.target, gap: em.gap, targetMonths: em.targetMonths },
    }));
  }

  items.push(...soonMoneyAdvice(status.soon_money.data.items, t));

  if (status.risk_profile.status === 'todo') {
    const label = RISK_PROFILES[status.risk_profile.data.profile].label;
    items.push(adviceItem('risk-profile', 30, 'info', {
      title: 'حدد ملفك الاستثماري',
      body: `جاوب على ${t.count(RISK_QUESTIONS.length, QUESTION_WORDS)} علشان التوزيع يناسب سنك وهدفك وتحمّلك. لحد ما تجاوب ميزان شغال بالملف ${quoted(label)}.`,
      action: { label: 'جاوب الأسئلة', route: 'settings', params: { section: 'investing' } },
      provenance: 'mizan_guidance', settingsUsed: ['riskAnswers', 'riskProfile'],
      data: { ...status.risk_profile.data },
    }));
  }

  items.push(...rebalanceAdvice(rb, ct, t));
  items.push(...concentrationAdvice(cc, t, new Map((P.items || []).map((it) => [it.holding.id, it.assetClass]))));

  if (P.review?.length) {
    const names = P.review.slice(0, 3).map((it) => quoted(it.holding.name)).join('، ');
    items.push(adviceItem('review-holdings', 36, 'info', {
      title: 'استثمارات محتاجة مراجعة',
      body: `${names}: تصنيفها «محتاج مراجعة». افحصها، ولو طلعت مش متوافقة ميزان هيقترح تخرج منها.`,
      action: { label: 'افحص السهم', route: 'advice', params: { tab: 'screen' } },
      provenance: 'mizan_rule', data: { holdingIds: P.review.map((it) => it.holding.id) },
    }));
  }

  if (readiness.ready) {
    items.push(...contributionAdvice(ct, t, min));
    const idle = liq.idle?.amount || 0;
    if (idle >= min && idle > 0) {
      items.push(adviceItem('idle-money', 42, 'info', {
        title: 'عندك فلوس مركونة',
        body: `${t.money(idle)} زيادة عن احتياجك وعن صندوق الطوارئ. ${IDLE_MONEY_RESEARCH} وزّعها من صفحة الخطة.`,
        action: { label: 'وزّع فلوسك', route: 'plan' },
        provenance: 'data', settingsUsed: ['minActionAmount'], insightId: 'idle-money', data: { idle },
      }));
    }
    if ((P.longTerm?.value || 0) === 0 && idle < min && ct.suggested.amount > 0) {
      items.push(adviceItem('start-investing', 44, 'info', {
        title: 'ابدأ استثمارك',
        body: 'لسه مفيش استثمارات طويلة. ابدأ بمبلغ صغير كل شهر حسب سياسة الاستثمار بتاعتك.',
        action: { label: 'شوف سياستك', route: 'advice', params: { tab: 'policy' } },
        provenance: 'mizan_guidance', data: { suggested: ct.suggested.amount },
      }));
    }
  }

  if (status.interest_debt.status === 'check') {
    items.push(adviceItem('confirm-debt-kind', 45, 'info', {
      title: 'الدين ده بفايدة؟',
      body: 'لو عليه فايدة الأولوية إنك تسدّه؛ لو من غير فايدة غيّر نوعه.',
      action: { label: 'افتح الديون', route: 'debts' },
      provenance: 'mizan_rule', data: { debts: status.interest_debt.data.debts },
    }));
  }

  const unscreened = (P.items || []).filter((it) => it.assetClass === 'stock' && it.position?.quantity > 0
    && it.holding.shariaStatus !== 'noncompliant' && it.holding.purificationPct == null);
  if (unscreened.length) {
    const names = unscreened.slice(0, 3).map((it) => quoted(it.holding.name)).join('، ');
    items.push(adviceItem('screen-stocks', 46, 'info', {
      title: 'احسب نسبة التطهير لأسهمك',
      body: `${names}: لسه نسبة التطهير مش محددة. أداة الفحص بتحسبها من القوائم المالية للشركة. ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم ${t.num(21)}.`,
      action: { label: 'احسب النسبة', route: 'advice', params: { tab: 'screen', holdingId: unscreened[0].holding.id } },
      provenance: 'mizan_rule', defaultsUsed: ['screen'], insightId: 'purification-pct-missing',
      data: { holdingIds: unscreened.map((it) => it.holding.id) },
    }));
  }

  if (!items.some((x) => x.tone === 'danger' || x.tone === 'warning')) {
    items.push(adviceItem('all-good', 90, 'success', {
      title: 'ماشي تمام',
      body: `راجعها مرة كل ${t.months(INVEST_DEFAULTS.reviewEveryMonths)} مع الزكاة، وكل ما تضيف فلوس.`,
      provenance: 'mizan_default', defaultsUsed: ['reviewEveryMonths'], data: {},
    }));
  }

  items.sort(byPriorityThenId);
  const sourceIds = [];
  for (const it of items) for (const id of it.sourceIds) if (!sourceIds.includes(id)) sourceIds.push(id);

  return {
    asOf,
    currency: t.base,
    items,
    readiness,
    rebalance: rb,
    contribution: ct,
    concentration: cc,
    sources: sourcesFor(sourceIds),
  };
}

const memo = new WeakMap();

/** Memoized buildAdvice: one result per (state identity, asOf). A new state object means a fresh result. */
export function getAdvice(state, asOf) {
  let byDate = memo.get(state);
  if (!byDate) {
    byDate = new Map();
    memo.set(state, byDate);
  }
  let result = byDate.get(asOf);
  if (!result) {
    result = buildAdvice(state, asOf, getDerived(state, asOf));
    byDate.set(asOf, result);
  }
  return result;
}

/**
 * The advice item for the dashboard: the first one (in order) that is not a success and that no insight on the
 * dashboard already says (insightId null or absent from insights[].id). null when there is none.
 */
export function pickDashboardAdvice(advice, insights) {
  const shown = new Set((insights || []).map((x) => x && x.id));
  for (const it of advice?.items || []) {
    if (it.tone === 'success') continue;
    if (it.insightId === null || it.insightId === undefined || !shown.has(it.insightId)) return it;
  }
  return null;
}
