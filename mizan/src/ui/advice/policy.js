// Advice screen, policy tab (SPEC §15.4): the suggested monthly investment and the written investment policy,
// with copy and save. Every amount is in the base currency.
import { h } from '../dom.js';
import { card, button, kv } from '../components/widgets.js';
import { openModal } from '../components/modal.js';
import { sourceLinks, provenanceChip, sourcesText } from '../components/sourceLinks.js';
import { money } from '../format.js';
import { baseCurrency } from '../../core/fx.js';
import { sourcesFor } from '../../core/sources.js';
import { ADVICE_DISCLAIMER } from '../../core/investGuide.js';
import { getAdvice } from '../../domain/advice.js';
import { buildInvestmentPolicy } from '../../domain/policy.js';
import { investText, settingNumber } from '../../domain/investHelpers.js';

const STEP_LABELS = { emergency: 'صندوق الطوارئ', goal: 'أهدافك', long: 'استثمار طويل الأجل' };
const ASK_FOR_INCOME = 'سجّل دخلك ومصاريفك علشان نقترح مبلغ';
/** The Unicode isolates formatMoney puts around numbers: right on screen, odd marks in a plain-text editor. */
const ISOLATES = /[⁦-⁩]/g;

/** Where the suggested amount comes from; with no amount, why (the same words as the policy's monthly section). */
function sourceLine(ctx, c, t) {
  const s = c.suggested;
  const none = !(c.amount > 0);
  if (s.source === 'savings') {
    return none ? `متوسط اللي فضل معاك آخر ${t.months(s.months)} مش بيكفي مبلغ شهري دلوقتي`
      : `متوسط اللي فضل معاك آخر ${t.months(s.months)}`;
  }
  if (s.source === 'target' && !none) return `${t.pct(settingNumber(ctx.state.settings, 'savingsTargetPct'))} من دخلك المتوقع`;
  return ASK_FOR_INCOME;
}

function contributionCard(ctx, a) {
  const c = a.contribution;
  const t = investText(ctx.state.settings);
  const base = baseCurrency(ctx.state.settings);
  const amount = c.amount > 0 ? c.amount : 0;
  const months = c.monthsToBand && c.monthsToBand.months > 0 ? c.monthsToBand.months : 0;
  const steps = Object.keys(STEP_LABELS).filter((k) => c.byStep && c.byStep[k] > 0);
  // No amount yet: say so in words (a big "0" reads like a suggestion to invest nothing) and, unless the recorded
  // income is what leaves nothing over, offer the place to enter income and expenses.
  const askIncome = !amount && c.suggested.source !== 'savings';
  return card({
    title: 'استثمارك الشهري', icon: 'piggy',
    children: h('div.stack', { dataset: { block: 'contribution' } },
      amount ? h('div.advice-big', money(amount, { currency: base })) : h('p.advice-none', 'لسه مفيش مبلغ مقترح'),
      h('p.small.muted', sourceLine(ctx, c, t)),
      steps.length ? h('div.stack-sm', steps.map((k) => kv(STEP_LABELS[k], money(c.byStep[k], { currency: base })))) : null,
      c.longTermSplit && c.longTermSplit.length
        ? h('div.stack-sm', h('div.small.strong', 'توزيع الاستثمار طويل الأجل'),
          c.longTermSplit.map((x) => kv(x.label, money(x.amount, { currency: base })))) : null,
      months ? h('p.small', `لو استثمرت المبلغ ده كل شهر هتوصل للتوازن في حوالي ${t.months(months)} (لو الأسعار ثابتة)`) : null,
      amount ? h('div', button('وزّعه دلوقتي', { variant: 'primary', onClick: () => ctx.navigate('plan', { mode: 'manual', amount }) })) : null,
      askIncome ? h('div', button('اكتب دخلك ومصاريفك', {
        variant: 'primary', onClick: () => ctx.navigate('settings', { section: 'income' }),
      })) : null),
  });
}

/**
 * The policy as one plain text, the same for the copy and the saved file: the policy text, each section that cites
 * verified sources followed by an "المصادر: …" line (title, publisher, year, number and link, as the screen shows them),
 * then ADVICE_DISCLAIMER last. The bidi isolates around the amounts are dropped: plain-text editors show them as marks.
 */
export function policyFileText(policy) {
  const sections = Array.isArray(policy?.sections) ? policy.sections : [];
  const notes = sections.map((s) => sourcesText(sourcesFor(s.sourceIds)));
  // policy.text is a title line, then one blank-line-separated block per section, in section order (SPEC §15.3.5).
  const blocks = String(policy?.text ?? '').split('\n\n');
  if (blocks.length === sections.length + 1) notes.forEach((note, i) => { if (note) blocks[i + 1] += `\n${note}`; });
  else if (notes.some(Boolean)) blocks.push(notes.filter(Boolean).join('\n'));
  return `${blocks.join('\n\n')}\n\n${ADVICE_DISCLAIMER}`.replace(ISOLATES, '');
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
  const text = policyFileText(policy);
  return card({
    title: 'سياسة الاستثمار بتاعتك', subtitle: 'ملخص مكتوب لقواعدك، ارجعله قبل أي قرار', icon: 'book',
    children: h('div.stack',
      policy.sections.map((s) => h('div.advice-policy-section', { dataset: { section: s.id } },
        h('h3.advice-block-title', s.title),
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
