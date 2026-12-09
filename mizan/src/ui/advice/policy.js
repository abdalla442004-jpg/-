// Advice screen, policy tab (SPEC §15.4): the suggested monthly investment and the written investment policy,
// with copy and save. Every amount is in the base currency.
import { h } from '../dom.js';
import { card, button, kv } from '../components/widgets.js';
import { openModal } from '../components/modal.js';
import { sourceLinks, provenanceChip } from '../components/sourceLinks.js';
import { money, digitize } from '../format.js';
import { baseCurrency } from '../../core/fx.js';
import { sourcesFor } from '../../core/sources.js';
import { ADVICE_DISCLAIMER } from '../../core/investGuide.js';
import { getAdvice } from '../../domain/advice.js';
import { buildInvestmentPolicy } from '../../domain/policy.js';

const STEP_LABELS = { emergency: 'صندوق الطوارئ', goal: 'أهدافك', long: 'استثمار طويل الأجل' };

function sourceLine(ctx, c) {
  const s = c.suggested;
  if (s.source === 'savings') return `متوسط اللي فضل معاك آخر ${digitize(String(s.months))} شهور`;
  if (s.source === 'target') return `${digitize(String(ctx.state.settings.savingsTargetPct ?? 20))}% من دخلك المتوقع`;
  return 'سجّل دخلك ومصاريفك علشان نقترح مبلغ';
}

function contributionCard(ctx, a) {
  const c = a.contribution;
  const base = baseCurrency(ctx.state.settings);
  const months = c.monthsToBand && c.monthsToBand.months > 0 ? c.monthsToBand.months : 0;
  const steps = Object.keys(STEP_LABELS).filter((k) => c.byStep && c.byStep[k] > 0);
  return card({
    title: 'استثمارك الشهري', icon: 'piggy',
    children: h('div.stack', { dataset: { block: 'contribution' } },
      h('div.advice-big', money(c.suggested.amount, { currency: base })),
      h('p.small.muted', sourceLine(ctx, c)),
      steps.length ? h('div.stack-sm', steps.map((k) => kv(STEP_LABELS[k], money(c.byStep[k], { currency: base })))) : null,
      c.longTermSplit && c.longTermSplit.length
        ? h('div.stack-sm', h('div.small.strong', 'توزيع الاستثمار طويل الأجل'),
          c.longTermSplit.map((x) => kv(x.label, money(x.amount, { currency: base })))) : null,
      months ? h('p.small', `لو استثمرت المبلغ ده كل شهر هتوصل للتوازن في حوالي ${digitize(String(months))} شهور (لو الأسعار ثابتة)`) : null,
      c.amount > 0 ? h('div', button('وزّعه دلوقتي', { variant: 'primary', onClick: () => ctx.navigate('plan', { mode: 'manual', amount: c.amount }) })) : null),
  });
}

function showCopyModal(text) {
  const ta = h('textarea.input.textarea', { rows: 12, readOnly: true, value: text, dir: 'rtl' });
  ta.value = text;
  openModal({ title: 'انسخ النص', body: h('div.stack', h('p.small.muted', 'النسخ التلقائي مش متاح هنا. حدّد النص وانسخه بإيدك.'), ta) });
  setTimeout(() => { try { ta.focus(); ta.select(); } catch { /* ignore */ } }, 50);
}

async function copyPolicy(ctx, text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ctx.toast('اتنسخت', { type: 'success' });
      return;
    }
  } catch { /* fall back to the modal */ }
  showCopyModal(text);
}

async function savePolicy(ctx, policy, text) {
  const res = await ctx.claude.saveFile({ filename: `mizan-policy-${policy.asOf}.txt`, data: text, mime: 'text/plain' });
  if (!res.ok) { ctx.toast(res.error || 'مقدرناش نحفظ الملف', { type: 'danger' }); return; }
  ctx.toast('اتحفظ الملف', { type: 'success' });
}

function policyCard(ctx) {
  const policy = buildInvestmentPolicy(ctx.state, ctx.today, ctx.d);
  const text = `${policy.text}\n\n${ADVICE_DISCLAIMER}`;
  return card({
    title: 'سياسة الاستثمار بتاعتك', subtitle: 'ملخص مكتوب لقواعدك، ارجعله قبل أي قرار', icon: 'book',
    children: h('div.stack',
      policy.sections.map((s) => h('div.advice-policy-section', { dataset: { section: s.id } },
        h('h4.advice-block-title', s.title),
        h('ul.advice-policy-lines', s.lines.map((l) => h('li', l))),
        h('div.advice-row-meta', provenanceChip(s.provenance, ctx), sourceLinks(sourcesFor(s.sourceIds), { compact: true })))),
      h('p.small.muted', ADVICE_DISCLAIMER),
      h('div.row',
        button('انسخ', { variant: 'secondary', icon: 'layers', onClick: () => copyPolicy(ctx, text) }),
        button('حفظ كملف', { variant: 'secondary', icon: 'download', onClick: () => savePolicy(ctx, policy, text) }))),
  });
}

export function renderPolicyTab(ctx) {
  const a = getAdvice(ctx.state, ctx.today);
  return h('div.stack', contributionCard(ctx, a), policyCard(ctx));
}
