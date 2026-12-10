// اسأل ميزان: a chat with Claude about the user's own numbers (SPEC 14.4). Works only inside Claude (ctx.claude.sample).
// The conversation lives in ctx.viewState, so it survives re-renders and navigation. Assistant text is plain text.
// Accessibility: the message list is updated in place (a streamed answer only changes its own text node), the list is
// aria-busy with its live region off while an answer streams, and the finished answer is read once by a separate
// status line. Focus follows the controls: Send -> Stop while answering, back to the text box when done.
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
const THINKING_TEXT = 'بيفكّر…';
const STOPPED_TEXT = 'اتوقّفت الإجابة.';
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

    const list = h('div.assistant-list', {
      role: 'log', ariaLabel: 'المحادثة', attrs: { 'aria-live': vs.busy ? 'off' : 'polite', 'aria-busy': vs.busy ? 'true' : 'false' },
    });
    // reads the finished answer (or the error) once; the list itself stays quiet while an answer streams
    const status = h('p.sr-only.assistant-status', { role: 'status', attrs: { 'aria-live': 'polite', 'aria-atomic': 'true' } });
    const ta = h('textarea.textarea.assistant-input', {
      name: 'assistant-input', rows: 1, placeholder: 'اسأل عن فلوسك… مثلًا: صرفت كام على الأكل الشهر ده؟', maxLength: 1000, value: vs.input,
      attrs: { 'aria-label': 'اكتب سؤالك' },
    });
    const sendBtn = h('button.btn.btn-primary.btn-md.assistant-send', { type: 'submit', ariaLabel: 'إرسال' }, icon('arrowUp', { size: 18 }), h('span.btn-label', 'ابعت'));
    const stopBtn = h('button.btn.btn-secondary.btn-md.assistant-stop', { type: 'button', ariaLabel: 'إيقاف', onClick: () => stop(vs) }, icon('x', { size: 18 }), h('span.btn-label', 'إيقاف'));
    stopBtn.hidden = !vs.busy;
    sendBtn.hidden = vs.busy;
    const partial = h('p.assistant-partial.small.muted', { hidden: true });
    // shown as soon as there is a conversation (the list is updated in place, without a new render)
    const newBtn = button('محادثة جديدة', { variant: 'ghost', icon: 'refresh', onClick: () => reset(vs), cls: 'assistant-new' });
    newBtn.hidden = !vs.msgs.length;
    const refs = {
      list, ta, sendBtn, stopBtn, partial, status, newBtn, root: null, mic: null,
      nodes: new Map(), welcome: null, thinking: null, wasBusy: vs.busy, // what paint() keeps between frames
    };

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
          newBtn),
      }),
      list,
      composer,
      status,
      h('p.assistant-foot.small.muted',
        'الإجابات من Claude بناءً على بياناتك، وممكن تغلط، فراجع الأرقام المهمة. ده إرشاد عام مش فتوى؛ للحالات المعقدة أو الخاصة بيك اسأل عالِم تثق فيه.'));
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

/** Send/Stop visibility, the list's live-region mode, and focus when an answer starts or ends. */
function syncControls(vs) {
  const r = vs.refs;
  if (!r || !r.root || !r.root.isConnected) return;
  const active = document.activeElement;
  const lost = !active || active === document.body; // e.g. the suggestion chip that was tapped is gone
  const onSend = active === r.sendBtn;
  const onStop = active === r.stopBtn;
  r.sendBtn.hidden = vs.busy;
  r.stopBtn.hidden = !vs.busy;
  if (r.newBtn) r.newBtn.hidden = !vs.msgs.length;
  r.list.setAttribute('aria-busy', vs.busy ? 'true' : 'false');
  r.list.setAttribute('aria-live', vs.busy ? 'off' : 'polite');
  if (r.wasBusy === vs.busy) return; // focus moves only when an answer starts or ends
  r.wasBusy = vs.busy;
  if (vs.busy && (onSend || lost)) r.stopBtn.focus();
  else if (!vs.busy && (onStop || lost)) r.ta.focus({ preventScroll: true });
}

/** Says `text` once through the status line (cleared first, so the same sentence twice is read again). A newer
 *  announcement replaces one that is still waiting (a quick answer is never followed by a late "بيفكّر…"). */
function announce(vs, text) {
  const r = vs.refs;
  const el = r && r.status;
  if (!el || !el.isConnected) return;
  clearTimeout(r.announceTimer);
  el.textContent = '';
  if (!text) return;
  r.announceTimer = setTimeout(() => { if (el.isConnected) el.textContent = text; }, 100);
}

// ---------------------------------------------------------------------------------------------------------
// Rendering of the message list: in place. A message node is rebuilt only when its structure changed; a streamed
// answer only updates the text of its bubble; nodes are never moved or re-created for an unchanged message.
// ---------------------------------------------------------------------------------------------------------

function welcomeNode(vs) {
  return h('div.assistant-welcome',
    h('div.assistant-welcome-icon', icon('sparkles', { size: 26 })),
    h('h2.assistant-welcome-title', 'أهلًا! اسألني عن فلوسك'),
    h('p.muted', 'بجاوب من أرقامك اللي في ميزان: الرصيد، المصروفات، الزكاة، والفلوس المركونة. وتقدر تقولي صرفت إيه وأنا أجهّزلك المعاملة.'),
    h('div.assistant-suggestions', { role: 'group', ariaLabel: 'أسئلة مقترحة' },
      SUGGESTIONS.map((q) => h('button.assistant-chip', { type: 'button', disabled: vs.busy, onClick: () => ask(vs, q) }, q))));
}

function thinkingNode() {
  return h('div.assistant-msg.is-assistant', { dataset: { state: 'thinking' } },
    h('div.assistant-bubble.assistant-thinking',
      h('span.assistant-dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', THINKING_TEXT)));
}

const focusables = (el) => [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]')]
  .filter((x) => !x.disabled && x.tabIndex >= 0);

function paint(vs) {
  const r = vs.refs;
  if (!r || !r.list) return;
  const { list } = r;
  if (!vs.msgs.length) {
    for (const rec of r.nodes.values()) rec.el.remove();
    r.nodes.clear();
    if (r.thinking) r.thinking.remove();
    if (!r.welcome) { list.textContent = ''; r.welcome = welcomeNode(vs); list.append(r.welcome); }
    for (const chip of r.welcome.querySelectorAll('.assistant-chip')) chip.disabled = vs.busy;
    return;
  }
  if (r.welcome) { r.welcome.remove(); r.welcome = null; }

  // messages that are gone (a retried error, a cancelled empty answer)
  const ids = new Set(vs.msgs.map((m) => m.id));
  for (const [id, rec] of r.nodes) if (!ids.has(id)) { rec.el.remove(); r.nodes.delete(id); }

  // each message keeps its node; only the parts that changed are touched
  for (const m of vs.msgs) {
    let rec = r.nodes.get(m.id);
    if (!rec) {
      rec = m.role === 'user'
        ? { el: h('div.assistant-msg.is-user', h('div.assistant-bubble', digitize(m.text))), parts: null }
        : { el: h('div.assistant-msg.is-assistant'), parts: new Map(), textEl: null, text: null };
      r.nodes.set(m.id, rec);
    }
    if (rec.parts) updateParts(vs, rec, m);
  }

  // order: the messages (an answer with nothing to show yet stays out), then the thinking bubble; nothing else
  let anchor = list.firstChild;
  for (const m of vs.msgs) {
    const { el } = r.nodes.get(m.id);
    if (!el.firstChild) { if (el.parentNode) el.remove(); continue; }
    if (el === anchor) anchor = anchor.nextSibling;
    else list.insertBefore(el, anchor);
  }
  while (anchor) { const after = anchor.nextSibling; if (anchor !== r.thinking) anchor.remove(); anchor = after; }
  if (vs.busy && vs.thinking) {
    if (!r.thinking) r.thinking = thinkingNode();
    if (list.lastChild !== r.thinking) list.append(r.thinking);
  } else if (r.thinking && r.thinking.isConnected) r.thinking.remove();
}

/** The parts of an answer in order, as [key, build]: a part is built once and replaced only when its key changes. */
function partsOf(vs, m) {
  const out = [];
  if (m.text) out.push(['text', null]); // its text is updated in place while it streams
  for (const dr of m.drafts) {
    if (dr.status !== 'dismissed') out.push([`draft:${dr.id}:${dr.status}`, () => draftCard(vs, dr)]);
  }
  if (m.note) out.push([`note:${m.note}`, () => h('p.assistant-note.small.muted', m.note)]);
  if (m.error) out.push([`error:${m.retry ? 1 : 0}:${m.error}`, () => errorBox(vs, m)]);
  return out;
}

function updateParts(vs, rec, m) {
  const active = document.activeElement;
  const at = active && rec.el.contains(active) ? focusables(rec.el).indexOf(active) : -1;
  const next = new Map();
  const els = partsOf(vs, m).map(([key, build]) => {
    let el = rec.parts.get(key);
    if (key === 'text') {
      if (!el) {
        rec.textEl = h('div.assistant-text');
        rec.text = null;
        el = h('div.assistant-bubble', { dataset: { role: 'assistant' } }, rec.textEl);
      }
      if (rec.text !== m.text) { rec.textEl.textContent = digitize(m.text); rec.text = m.text; }
    } else if (!el) el = build();
    next.set(key, el);
    return el;
  });
  for (const [key, el] of rec.parts) if (!next.has(key)) el.remove();
  rec.parts = next;
  let anchor = rec.el.firstChild;
  for (const el of els) {
    if (el === anchor) anchor = anchor.nextSibling;
    else rec.el.insertBefore(el, anchor);
  }
  while (anchor) { const after = anchor.nextSibling; anchor.remove(); anchor = after; }
  // a replaced card (saved, dismissed) held the focus: keep it on the same place in this answer
  if (at >= 0 && !rec.el.contains(document.activeElement)) {
    const list = focusables(rec.el);
    const target = list[Math.min(at, list.length - 1)] || rec.el;
    if (target === rec.el) rec.el.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}

function draftCard(vs, dr) {
  return draftSummary(vs.ctx, dr.draft, {
    status: dr.status,
    actions: dr.status === 'saved' ? null : [
      button('سجّلها', {
        variant: 'primary', size: 'sm', icon: 'check',
        onClick: () => openTxForm(vs.ctx, { prefill: { ...dr.draft.payload }, onSaved: () => { dr.status = 'saved'; schedulePaint(vs); } }),
      }),
      button('تجاهل', { variant: 'ghost', size: 'sm', onClick: () => { dr.status = 'dismissed'; schedulePaint(vs); } }),
    ],
  });
}

function errorBox(vs, m) {
  const box = alertBox({
    tone: 'warning', message: m.error,
    action: m.retry ? { label: 'جرّب تاني', onClick: () => retry(vs, m) } : undefined, cls: 'assistant-error',
  });
  box.removeAttribute('role'); // read once by the status line, not again whenever the list is drawn
  return box;
}

/** What the status line reads when an answer ends. */
function spokenEnd(msg, kept, cancelled) {
  if (!kept) return cancelled ? STOPPED_TEXT : '';
  if (msg.error) return msg.error;
  const drafts = msg.drafts.length && msg.text !== FALLBACK_TEXT
    ? (msg.drafts.length === 1 ? 'وجهّزتلك معاملة تراجعها قبل ما تتسجّل.' : 'وجهّزتلك معاملات تراجعها قبل ما تتسجّل.')
    : '';
  return digitize([msg.text, drafts, msg.note].filter(Boolean).join(' '));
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
  syncControls(vs); // the list goes quiet (aria-busy, live off) before the question and the thinking bubble appear
  paint(vs);
  announce(vs, `ميزان ${THINKING_TEXT}`);
  scrollToEnd(vs);
  let cancelled = false;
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
      cancelled = true;
      if (!msg.text.trim() && !msg.drafts.length) vs.msgs = vs.msgs.filter((m) => m !== msg);
      else msg.note = STOPPED_TEXT;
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
    vs.thinking = false;
    vs.ctl = null;
  }
  if (vs.disabled) { vs.busy = false; ctx.rerender(); return; }
  try {
    paint(vs); // the final text, cards and errors land while the list is still quiet
  } finally {
    vs.busy = false;
  }
  syncControls(vs);
  paint(vs); // the suggestion chips (if any) are enabled again
  announce(vs, spokenEnd(msg, vs.msgs.includes(msg), cancelled));
  scrollToEnd(vs);
}

function scrollToEnd(vs) {
  const r = vs.refs;
  if (!r || !r.root || !r.root.isConnected) return;
  requestAnimationFrame(() => { try { r.ta.scrollIntoView({ block: 'end' }); } catch { /* ignore */ } });
}
