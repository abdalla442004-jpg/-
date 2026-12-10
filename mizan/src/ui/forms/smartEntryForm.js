// Smart entry ("اكتبها بكلامك"): type or dictate what happened, Claude turns it into drafts, the user confirms each one.
// openSmartEntry(ctx, { text, editor }) -> modal handle. Nothing is saved before "حفظ الكل".
// "عدّل" hands one draft to the transaction form (openTxForm). That form imports this module, so it cannot be imported
// here (no import cycles): the assistant view registers it with registerEntryEditor(), or the caller passes `editor`.
import { h } from '../dom.js';
import { openModal } from '../components/modal.js';
import { field, textarea, setErrors } from '../components/form.js';
import { alertBox, button, amountText, badge } from '../components/widgets.js';
import { icon } from '../icons.js';
import { digitize, date as fmtDate, money } from '../format.js';
import { TX_TYPES } from '../../core/constants.js';
import { isCurrencyCode } from '../../core/currencies.js';
import { baseCurrency, convert } from '../../core/fx.js';
import { runSmartEntry, createDictation, entryTypeLabel, MAX_ENTRY_TEXT } from '../../claude/smartEntry.js';

export const ENTRY_EXAMPLES = [
  'صرفت 150 ريال بنزين من الراجحي النهارده',
  'قبضت المرتب 12000 ريال',
  'حوّلت 3000 ريال لأهلي مصر وصلوا 42800 جنيه',
];

let registeredEditor = null;
/** Registers the function that opens the transaction form: (ctx, { prefill }) => void. */
export function registerEntryEditor(fn) { registeredEditor = typeof fn === 'function' ? fn : null; }

const stateOf = (ctx) => (ctx.store && ctx.store.getState ? ctx.store.getState() : ctx.state);
const accountOf = (state, id) => (state.accounts || []).find((a) => a.id === id) || null;
const currencyOfAccount = (state, id) => {
  const a = accountOf(state, id);
  return a && isCurrencyCode(a.currency) ? a.currency : baseCurrency(state.settings);
};

/** Arabic count with the user's digits: 1 -> one, 2 -> two (stands alone), 3-10 -> "n few", otherwise "n many". */
function counted(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${digitize(String(n))} ${n >= 3 && n <= 10 ? few : many}`;
}
const TX_WORDS = ['معاملة واحدة', 'معاملتين', 'معاملات', 'معاملة'];

/** "اتسجّلت X معاملة" with the right Arabic number form. */
export function savedMessage(n) {
  return `اتسجّلت ${counted(n, TX_WORDS)}`;
}

/** The review title for n drafts: "لقيت معاملة واحدة، راجعها…", "لقيت معاملتين، راجعهم…", "لقيت ٣ معاملات…", "لقيت ١١ معاملة…". */
export function foundMessage(n) {
  return n === 1 ? 'لقيت معاملة واحدة، راجعها قبل الحفظ' : `لقيت ${counted(n, TX_WORDS)}، راجعهم قبل الحفظ`;
}

/** The warning for n items Claude sent that could not become a transaction (singular or plural pronouns to match). */
export function droppedMessage(n) {
  return n === 1
    ? 'في عنصر واحد مقدرناش نفهمه فاتجاهلناه.'
    : `في ${counted(n, ['عنصر واحد', 'عنصرين', 'عناصر', 'عنصر'])} مقدرناش نفهمهم فاتجاهلناهم.`;
}

export const MSG_UNDO_TOO_LATE = 'مقدرناش نتراجع لأن في تعديل حصل بعد الحفظ. امسح اللي مش عايزه من المعاملات.';

/**
 * The toast's undo for the `count` entries just saved: it undoes them only while the data is still exactly what the
 * save left (`after`). Once anything else changed it (the user, a Claude request, another device), undoing `count`
 * steps would remove other entries, so it warns instead.
 */
export function undoSaved(ctx, count) {
  const after = ctx.store.getState();
  return {
    label: 'تراجع',
    onClick: () => {
      if (ctx.store.getState() !== after) { ctx.toast(MSG_UNDO_TOO_LATE, { type: 'warning' }); return; }
      for (let i = 0; i < count; i += 1) ctx.store.undo();
    },
  };
}

/** Read-only summary of one draft ({ payload, warnings, currency }); used here and by the assistant view. */
export function draftSummary(ctx, draft, { actions, error, status } = {}) {
  const state = stateOf(ctx);
  const p = draft.payload;
  const base = baseCurrency(state.settings);
  const cur = draft.currency || currencyOfAccount(state, p.accountId);
  const meta = TX_TYPES[p.type] || {};
  const tone = meta.flow === 'in' ? 'in' : meta.flow === 'out' ? 'out' : 'neutral';
  const acc = accountOf(state, p.accountId);
  const to = p.toAccountId ? accountOf(state, p.toAccountId) : null;
  const cat = p.categoryId ? (state.categories || []).find((c) => c.id === p.categoryId) : null;
  const rows = [];
  const row = (label, value) => rows.push(h('div.assistant-draft-row', h('span.assistant-draft-label', label), h('span.assistant-draft-value', value)));

  if (p.type === 'transfer') {
    row('من', acc ? acc.name : '—');
    row('إلى', to ? to.name : '—');
    if (p.toAmount) row('المستلم', amountText(p.toAmount, { currency: currencyOfAccount(state, p.toAccountId), tone: 'neutral' }));
  } else {
    const inbound = ['income', 'profit', 'borrow', 'repay_in'].includes(p.type);
    row(inbound ? 'داخل على' : 'من حساب', acc ? acc.name : '—');
    if (p.type === 'expense' || p.type === 'income') row('التصنيف', cat ? `${cat.icon || ''} ${cat.name}`.trim() : 'من غير تصنيف');
  }
  row('التاريخ', fmtDate(p.date, 'short'));
  if (p.note) row('ملاحظة', p.note);

  let baseHint = null;
  if (cur !== base) {
    const eq = convert(p.amount, cur, base, state.settings, p.date);
    if (eq > 0) baseHint = h('span.assistant-draft-eq.muted.small', '≈ ', h('span.amount', money(eq, { currency: base })));
  }
  return h('div.assistant-draft', { dataset: { type: p.type } },
    h('div.assistant-draft-head',
      h('span.assistant-draft-type', h('span.emoji', meta.icon || '•'), h('strong', entryTypeLabel(p.type))),
      h('div.assistant-draft-amount', amountText(p.amount, { currency: cur, tone, big: false }), baseHint)),
    h('div.assistant-draft-rows', rows),
    draft.warnings && draft.warnings.length
      ? h('ul.assistant-draft-warnings', draft.warnings.map((w) => h('li', icon('alert', { size: 14 }), h('span', w))))
      : null,
    status === 'saved' ? h('div.assistant-draft-status', badge('اتسجّلت', 'success')) : null,
    error ? alertBox({ tone: 'danger', message: error, cls: 'assistant-draft-error' }) : null,
    actions ? h('div.assistant-draft-actions', actions) : null);
}

export function openSmartEntry(ctx, { text, editor } = {}) {
  const claude = ctx.claude || {};
  const root = h('div.assistant-entry');
  let phase = 'input';
  let notice = null; // { tone, message }
  let drafts = []; // [{ draft, error }]
  let droppedCount = 0;
  let ctl = null;
  let closed = false;
  let current = String(text || '');
  let dict = null;
  let taRef = null;
  let partialEl = null;

  const handle = openModal({
    title: 'اكتبها بكلامك',
    body: root,
    size: 'md',
    onClose: () => { closed = true; if (ctl) ctl.abort(); if (dict) dict.dispose(); },
  });

  const openEditor = editor || registeredEditor;

  function paint() {
    root.textContent = '';
    if (!claude.sample) root.append(unavailable());
    else if (phase === 'input') root.append(inputPhase());
    else if (phase === 'busy') root.append(busyPhase());
    else root.append(reviewPhase());
  }

  // ----- unavailable ------------------------------------------------------------------------------
  function unavailable() {
    return h('div.stack',
      alertBox({
        tone: 'info', title: 'الميزة دي بتشتغل جوّه Claude',
        message: 'افتح ميزان من Claude وسمح بالإذن، وبعدها تكتب العملية بكلامك وهنحوّلها لمعاملة تراجعها قبل الحفظ.',
      }),
      h('div.form-actions', button('تمام', { variant: 'primary', onClick: () => handle.close() })));
  }

  // ----- input ------------------------------------------------------------------------------------
  function inputPhase() {
    const ta = textarea({ name: 'text', value: current, rows: 4, placeholder: 'مثال: صرفت 150 ريال بنزين من الراجحي النهارده', maxLength: MAX_ENTRY_TEXT });
    ta.addEventListener('input', () => { current = ta.value; });
    taRef = ta;
    const mic = claude.dictation ? micButton() : null;
    const form = h('form.form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); analyze(); } },
      notice ? alertBox({ tone: notice.tone, message: notice.message }) : null,
      field({
        label: 'اكتب اللي حصل', name: 'text', control: ta,
        hint: 'ممكن تكتب أكتر من عملية في جملة واحدة. بنفهم الجنيه والريال.',
      }),
      mic,
      partialEl = h('p.assistant-partial.small.muted', { hidden: true }),
      h('div.assistant-examples', { role: 'group', ariaLabel: 'أمثلة' },
        h('span.small.muted', 'جرّب:'),
        ENTRY_EXAMPLES.map((ex) => h('button.assistant-example', {
          type: 'button',
          onClick: () => { current = ex; ta.value = ex; ta.focus(); },
        }, ex))),
      h('div.form-actions',
        button('حلّل', { variant: 'primary', type: 'submit', icon: 'sparkles' }),
        button('إلغاء', { variant: 'ghost', onClick: () => handle.close() })));
    return form;
  }

  function micButton() {
    if (!dict) {
      dict = createDictation(claude.dictation, {});
    }
    const btn = h('button.btn.btn-soft.btn-md.assistant-mic', { type: 'button', ariaLabel: 'إملاء صوتي', attrs: { 'aria-pressed': dict.listening ? 'true' : 'false' } },
      h('span.emoji', { 'aria-hidden': 'true' }, '🎤'), h('span.btn-label', dict.listening ? 'بيسمعك… اضغط للإيقاف' : 'قولها بصوتك'));
    dict.set({
      onState: (on) => {
        btn.classList.toggle('is-listening', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        const lbl = btn.querySelector('.btn-label');
        if (lbl) lbl.textContent = on ? 'بيسمعك… اضغط للإيقاف' : 'قولها بصوتك';
      },
      onPartial: (t) => { if (partialEl) { partialEl.textContent = t; partialEl.hidden = !t; } },
      onFinal: (t) => {
        if (!taRef || !t) return;
        const sep = taRef.value && !/\s$/.test(taRef.value) && !/^\s/.test(t) ? ' ' : '';
        taRef.value = (taRef.value + sep + t).slice(0, MAX_ENTRY_TEXT);
        current = taRef.value;
      },
      onError: (msg) => ctx.toast(msg, { type: 'warning' }),
    });
    // dictation.start() must run synchronously inside the click.
    btn.addEventListener('click', () => dict.toggle());
    return btn;
  }

  // ----- busy -------------------------------------------------------------------------------------
  function busyPhase() {
    return h('div.assistant-busy', { role: 'status' },
      h('span.assistant-dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      h('p.strong', 'بنحلّل كلامك…'),
      h('p.small.muted', current.length > 90 ? `${current.slice(0, 90)}…` : current),
      h('div.form-actions', button('إيقاف', { variant: 'secondary', onClick: () => { if (ctl) ctl.abort(); } })));
  }

  async function analyze() {
    const value = (taRef ? taRef.value : current).trim();
    current = value;
    if (!value) { setErrors(root, { text: 'اكتب العملية الأول' }); return; }
    if (dict) dict.stop();
    ctl = new AbortController();
    phase = 'busy'; notice = null;
    paint();
    const r = await runSmartEntry({ sample: claude.sample, state: stateOf(ctx), text: value, today: ctx.today, signal: ctl.signal });
    const aborted = ctl && ctl.signal.aborted;
    ctl = null;
    if (closed) return;
    if (aborted || (r && r.code === 'cancelled')) { phase = 'input'; paint(); return; }
    if (r.error) {
      phase = 'input';
      notice = { tone: 'danger', message: r.error };
      paint();
      return;
    }
    droppedCount = r.dropped.length;
    if (!r.drafts.length) {
      phase = 'input';
      notice = { tone: 'info', message: droppedCount ? 'لقينا كلام عن فلوس بس مقدرناش نكوّن منه معاملة صحيحة. جرّب تكتب المبلغ والحساب بوضوح أكتر.' : 'مفهمتش دي معاملة. اكتب اللي صرفته أو قبضته مع المبلغ، مثلًا: دفعت 200 جنيه كهربا.' };
      paint();
      return;
    }
    drafts = r.drafts.map((draft) => ({ draft, error: null }));
    phase = 'review';
    paint();
  }

  // ----- review -----------------------------------------------------------------------------------
  function reviewPhase() {
    const n = drafts.length;
    return h('div.stack', { dataset: { phase: 'review' } },
      h('p.assistant-entry-title', foundMessage(n)),
      droppedCount ? alertBox({ tone: 'warning', message: droppedMessage(droppedCount) }) : null,
      h('div.assistant-cards', drafts.map((item) => draftSummary(ctx, item.draft, {
        error: item.error,
        actions: [
          button('عدّل', { variant: 'soft', size: 'sm', icon: 'edit', onClick: () => editOne(item) }),
          button('شيل', { variant: 'ghost', size: 'sm', icon: 'x', onClick: () => { drafts = drafts.filter((x) => x !== item); if (!drafts.length) { phase = 'input'; } paint(); } }),
        ],
      }))),
      h('div.form-actions.assistant-entry-actions',
        button(n > 1 ? `حفظ الكل (${digitize(String(n))})` : 'حفظ', { variant: 'primary', icon: 'check', onClick: saveAll }),
        button('عدّل الكلام', { variant: 'secondary', onClick: () => { phase = 'input'; notice = null; paint(); } }),
        button('إلغاء', { variant: 'ghost', onClick: () => handle.close() })));
  }

  function editOne(item) {
    const prefill = { ...item.draft.payload };
    handle.close();
    if (openEditor) openEditor(ctx, { prefill });
    else ctx.toast('مش قادر أفتح شاشة التعديل دلوقتي', { type: 'warning' });
  }

  function saveAll() {
    let saved = 0;
    for (let i = 0; i < drafts.length; i += 1) {
      const res = ctx.dispatch({ type: 'tx/add', tx: { ...drafts[i].draft.payload } });
      if (!res.ok) {
        drafts = drafts.slice(i);
        drafts[0].error = res.error || 'حصل خطأ، جرّب تاني';
        if (saved) ctx.toast(savedMessage(saved), { type: 'success', action: undoSaved(ctx, saved) });
        paint();
        return;
      }
      saved += 1;
    }
    ctx.toast(savedMessage(saved), { type: 'success', action: undoSaved(ctx, saved) });
    handle.close();
  }

  paint();
  return handle;
}
