// اسأل ميزان: a chat with Claude about the user's own numbers (SPEC 14.4). Works only inside Claude (ctx.claude.sample).
// The conversation lives in ctx.viewState, so it survives re-renders and navigation. Assistant text is plain text.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { digitize } from '../format.js';
import { pageHeader, card, button, iconButton, emptyState, alertBox } from '../components/widgets.js';
import { openTxForm } from '../forms/txForm.js';
import { draftSummary, openSmartEntry, registerEntryEditor } from '../forms/smartEntryForm.js';
import { askAssistant } from '../../claude/assistant.js';
import { createDictation } from '../../claude/smartEntry.js';
import { claudeErrorMessage } from '../../claude/runtime.js';
import { getDerived } from '../../domain/derive.js';

// The smart-entry form cannot import the transaction form (import cycle): hand it over here.
registerEntryEditor(openTxForm);

export const SUGGESTIONS = [
  'كام فلوسي المركونة؟',
  'هل عليّ زكاة؟',
  'صرفت كام الشهر ده؟',
  'إيه أكتر حاجة بصرف عليها؟',
  'أنا ماشي مظبوط في الميزانية؟',
];
const HIDE_CODES = ['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'];
const FALLBACK_TEXT = 'جهّزتلك المعاملة، راجعها واضغط «سجّلها» لو مظبوطة.';
let seq = 0;

function freshState() {
  return { turns: [], msgs: [], busy: false, thinking: false, ctl: null, input: '', disabled: false, refs: null, ctx: null, dict: null, dictFor: null };
}

export const view = {
  id: 'assistant',
  title: 'اسأل ميزان',
  icon: 'sparkles',
  render(ctx) {
    const vs = ctx.viewState || (ctx.viewState = {});
    if (!vs.turns) Object.assign(vs, freshState());
    vs.ctx = ctx;
    const claude = ctx.claude || {};

    if (!claude.sample || vs.disabled) return unavailable(ctx, claude, vs);

    const list = h('div.assistant-list', { role: 'log', ariaLabel: 'المحادثة', attrs: { 'aria-live': 'polite' } });
    const ta = h('textarea.textarea.assistant-input', {
      name: 'assistant-input', rows: 1, placeholder: 'اسأل عن فلوسك… مثلًا: صرفت كام على الأكل الشهر ده؟', maxLength: 1000, value: vs.input,
      attrs: { 'aria-label': 'اكتب سؤالك' },
    });
    const sendBtn = h('button.btn.btn-primary.btn-md.assistant-send', { type: 'submit', ariaLabel: 'إرسال' }, icon('arrowUp', { size: 18 }), h('span.btn-label', 'ابعت'));
    const stopBtn = h('button.btn.btn-secondary.btn-md.assistant-stop', { type: 'button', ariaLabel: 'إيقاف', onClick: () => stop(vs) }, icon('x', { size: 18 }), h('span.btn-label', 'إيقاف'));
    stopBtn.hidden = !vs.busy;
    sendBtn.hidden = vs.busy;
    const partial = h('p.assistant-partial.small.muted', { hidden: true });
    const refs = { list, ta, sendBtn, stopBtn, partial, root: null, mic: null };

    const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; };
    ta.addEventListener('input', () => { vs.input = ta.value; autosize(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
        e.preventDefault();
        submit(vs, ta);
      }
    });

    // mic: dictation.start() runs synchronously in the click handler
    let mic = null;
    if (claude.dictation) {
      if (!vs.dict || vs.dictFor !== claude.dictation) {
        if (vs.dict) vs.dict.dispose();
        vs.dict = createDictation(claude.dictation, {});
        vs.dictFor = claude.dictation;
      }
      mic = h('button.btn.btn-soft.btn-md.assistant-mic', { type: 'button', ariaLabel: 'إملاء صوتي', attrs: { 'aria-pressed': vs.dict.listening ? 'true' : 'false' }, onClick: () => vs.dict.toggle() },
        h('span.emoji', { 'aria-hidden': 'true' }, '🎤'));
      mic.classList.toggle('is-listening', vs.dict.listening);
      refs.mic = mic;
      vs.dict.set({
        onState: (on) => {
          const r = vs.refs;
          if (!r || !r.mic) return;
          r.mic.classList.toggle('is-listening', on);
          r.mic.setAttribute('aria-pressed', on ? 'true' : 'false');
        },
        onPartial: (t) => { const r = vs.refs; if (r) { r.partial.textContent = t; r.partial.hidden = !t; } },
        onFinal: (t) => {
          const r = vs.refs;
          if (!t) return;
          const sep = vs.input && !/\s$/.test(vs.input) && !/^\s/.test(t) ? ' ' : '';
          vs.input = (vs.input + sep + t).slice(0, 1000);
          if (r && r.ta.isConnected) { r.ta.value = vs.input; r.ta.dispatchEvent(new Event('input')); }
        },
        onError: (msg) => vs.ctx.toast(msg, { type: 'warning' }),
      });
    }

    const composer = h('form.assistant-composer', { noValidate: true, onSubmit: (e) => { e.preventDefault(); submit(vs, ta); } },
      partial,
      h('div.assistant-composer-row', ta, mic, sendBtn, stopBtn));

    const root = h('div.page.assistant-page',
      pageHeader({
        title: 'اسأل ميزان',
        subtitle: 'اسأل عن فلوسك بكلامك العادي، وميزان يجاوب من أرقامك.',
        actions: h('div.row', { style: { gap: 'var(--space-2)' } },
          button('اكتبها بكلامك', { variant: 'soft', icon: 'plus', onClick: () => openSmartEntry(vs.ctx) }),
          vs.msgs.length ? button('محادثة جديدة', { variant: 'ghost', icon: 'refresh', onClick: () => reset(vs) }) : null),
      }),
      list,
      composer,
      h('p.assistant-foot.small.muted',
        'الإجابات من Claude بناءً على بياناتك، وممكن تغلط، فراجع الأرقام المهمة. ده إرشاد عام مش فتوى؛ للحالات المعقدة اسأل عالِم أو دار الإفتاء.'));
    refs.root = root;
    vs.refs = refs;
    paint(vs);
    syncControls(vs);
    requestAnimationFrame(autosize);
    return root;
  },
};

// ---------------------------------------------------------------------------------------------------------

function unavailable(ctx, claude, vs) {
  const host = !!claude.host;
  const learn = button('اقرا دليل ميزان', { variant: 'secondary', icon: 'book', onClick: () => ctx.navigate('learn') });
  let state;
  if (vs && vs.disabled) {
    state = emptyState({
      icon: 'sparkles', title: 'الميزة دي مقفولة دلوقتي',
      message: 'Claude مش متاح للميزة دي في حسابك، أو الإذن اتقفل. فعّل الإذن من إعدادات Claude وافتح الصفحة تاني.',
      action: learn,
    });
  } else if (host) {
    state = emptyState({
      icon: 'sparkles', title: 'بنجهّز الاتصال بـ Claude…',
      message: 'لو الرسالة دي فضلت كتير، يبقى الإذن لسه ما اتفعّلش. وافق عليه من Claude وارجع هنا.',
      action: learn,
    });
  } else {
    state = emptyState({
      icon: 'sparkles', title: 'اسأل ميزان بيشتغل جوّه Claude',
      message: 'لما تفتح ميزان من جوّه Claude هتقدر تسأل عن فلوسك بكلامك العادي، وتكتب معاملاتك بجملة واحدة. بياناتك فضلت عندك ومحدش بيشوفها غيرك.',
      action: learn,
    });
  }
  return h('div.page.assistant-page', pageHeader({ title: 'اسأل ميزان' }), card({ children: state, cls: 'assistant-unavailable' }));
}

function reset(vs) {
  if (vs.ctl) vs.ctl.abort();
  Object.assign(vs, { turns: [], msgs: [], busy: false, thinking: false, ctl: null, input: '' });
  vs.ctx.rerender();
}

function stop(vs) { if (vs.ctl) vs.ctl.abort(); }

function submit(vs, ta) {
  const text = (ta.value || '').trim();
  if (!text || vs.busy) return;
  ask(vs, text);
  ta.value = '';
  vs.input = '';
  ta.style.height = 'auto';
}

let rafId = 0;
function schedulePaint(vs) {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = 0; paint(vs); syncControls(vs); });
}

function syncControls(vs) {
  const r = vs.refs;
  if (!r || !r.root || !r.root.isConnected) return;
  r.sendBtn.hidden = vs.busy;
  r.stopBtn.hidden = !vs.busy;
}

// ---------------------------------------------------------------------------------------------------------
// Rendering of the message list
// ---------------------------------------------------------------------------------------------------------

function paint(vs) {
  const r = vs.refs;
  if (!r || !r.list) return;
  const list = r.list;
  list.textContent = '';
  if (!vs.msgs.length) {
    list.append(h('div.assistant-welcome',
      h('div.assistant-welcome-icon', icon('sparkles', { size: 26 })),
      h('h2.assistant-welcome-title', 'أهلًا! اسألني عن فلوسك'),
      h('p.muted', 'بجاوب من أرقامك اللي في ميزان: الرصيد، المصروفات، الزكاة، والفلوس المركونة. وتقدر تقولي صرفت إيه وأنا أجهّزلك المعاملة.'),
      h('div.assistant-suggestions', { role: 'group', ariaLabel: 'أسئلة مقترحة' },
        SUGGESTIONS.map((q) => h('button.assistant-chip', { type: 'button', disabled: vs.busy, onClick: () => ask(vs, q) }, q)))));
    return;
  }
  for (const m of vs.msgs) list.append(messageNode(vs, m));
  if (vs.busy && vs.thinking) {
    list.append(h('div.assistant-msg.is-assistant', { dataset: { state: 'thinking' } },
      h('div.assistant-bubble.assistant-thinking', { role: 'status' },
        h('span.assistant-dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', 'بيفكّر…'))));
  }
}

function messageNode(vs, m) {
  if (m.role === 'user') {
    return h('div.assistant-msg.is-user', h('div.assistant-bubble', digitize(m.text)));
  }
  const parts = [];
  if (m.text) parts.push(h('div.assistant-bubble', { dataset: { role: 'assistant' } }, h('div.assistant-text', digitize(m.text))));
  for (const dr of m.drafts) {
    if (dr.status === 'dismissed') continue;
    parts.push(draftSummary(vs.ctx, dr.draft, {
      status: dr.status,
      actions: dr.status === 'saved' ? null : [
        button('سجّلها', {
          variant: 'primary', size: 'sm', icon: 'check',
          onClick: () => openTxForm(vs.ctx, { prefill: { ...dr.draft.payload }, onSaved: () => { dr.status = 'saved'; schedulePaint(vs); } }),
        }),
        button('تجاهل', { variant: 'ghost', size: 'sm', onClick: () => { dr.status = 'dismissed'; schedulePaint(vs); } }),
      ],
    }));
  }
  if (m.note) parts.push(h('p.assistant-note.small.muted', m.note));
  if (m.error) {
    parts.push(alertBox({
      tone: 'warning', message: m.error,
      action: m.retry ? { label: 'جرّب تاني', onClick: () => retry(vs, m) } : undefined, cls: 'assistant-error',
    }));
  }
  return h('div.assistant-msg.is-assistant', parts);
}

// ---------------------------------------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------------------------------------

function ask(vs, text) {
  if (vs.busy) return;
  vs.msgs.push({ id: `u${++seq}`, role: 'user', text });
  vs.turns.push({ role: 'user', content: text });
  run(vs);
}

function retry(vs, failed) {
  if (vs.busy) return;
  vs.msgs = vs.msgs.filter((m) => m !== failed);
  run(vs);
}

async function run(vs) {
  const ctx = vs.ctx;
  const claude = ctx.claude || {};
  const msg = { id: `a${++seq}`, role: 'assistant', text: '', drafts: [], error: null, note: null, retry: false };
  vs.msgs.push(msg);
  vs.busy = true;
  vs.thinking = true;
  vs.ctl = new AbortController();
  const ctl = vs.ctl;
  paint(vs); syncControls(vs);
  scrollToEnd(vs);
  const state = ctx.store && ctx.store.getState ? ctx.store.getState() : ctx.state;
  try {
    const res = await askAssistant({
      sample: claude.sample, turns: vs.turns.slice(), state, d: getDerived(state, ctx.today), today: ctx.today, signal: ctl.signal,
      onText: ({ text }) => { msg.text = text; vs.thinking = false; schedulePaint(vs); },
      onDraft: (draft) => { msg.drafts.push({ id: `d${++seq}`, draft, status: 'open' }); vs.thinking = false; schedulePaint(vs); },
    });
    msg.text = res.text || msg.text;
    if (!msg.text.trim() && msg.drafts.length) msg.text = FALLBACK_TEXT;
    if (res.truncated) msg.note = 'الإجابة اتقطعت لأنها طويلة. اسأل عن جزء أصغر.';
    if (msg.text.trim()) vs.turns.push({ role: 'assistant', content: msg.text });
  } catch (e) {
    const code = e && typeof e === 'object' && typeof e.code === 'string' ? e.code : 'sample_failed';
    if (e && typeof e.text === 'string' && e.text.trim()) msg.text = e.text;
    if (code === 'cancelled') {
      if (!msg.text.trim() && !msg.drafts.length) vs.msgs = vs.msgs.filter((m) => m !== msg);
      else msg.note = 'اتوقّفت الإجابة.';
    } else if (HIDE_CODES.includes(code)) {
      vs.disabled = true;
      vs.msgs = vs.msgs.filter((m) => m !== msg);
      vs.turns.pop();
      vs.msgs.pop();
    } else {
      msg.error = claudeErrorMessage(code);
      msg.retry = true;
    }
  } finally {
    vs.busy = false;
    vs.thinking = false;
    vs.ctl = null;
  }
  if (vs.disabled) { ctx.rerender(); return; }
  paint(vs); syncControls(vs);
  scrollToEnd(vs);
}

function scrollToEnd(vs) {
  const r = vs.refs;
  if (!r || !r.root || !r.root.isConnected) return;
  requestAnimationFrame(() => { try { r.ta.scrollIntoView({ block: 'end' }); } catch { /* ignore */ } });
}
