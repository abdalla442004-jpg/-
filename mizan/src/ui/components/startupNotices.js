// Start-up notices of the shell (SPEC 7.2): what the store did while opening the data, said once per page load.
// - repaired data (status().warning), also when a later reload repairs it;
// - recurring entries posted on their own (status().autoPost.posted), with one guarded undo for all of them;
// - recurring rules that fell more than a month behind (status().autoPost.held): nothing was posted for them, and a
//   dialog lets the user decide for each one: record every missed occurrence, or continue from the next date.
import { h } from '../dom.js';
import { button, amountText } from './widgets.js';
import { openModal } from './modal.js';
import { toast, undoAction } from './toast.js';
import { date as fmtDate, digitize } from '../format.js';
import { dueOccurrences, firstOccurrenceFrom } from '../../domain/recurring.js';
import { itemCurrency } from '../../core/fx.js';
import { addDays } from '../../core/dates.js';
import { AUTO_POST_WINDOW_DAYS } from '../../state/store.js';

const MAX_DUE = 5000; // the store's own limit when it counts held occurrences
const UNDO_STEPS = 30; // the store keeps 30 undo states
const BACKUP_OVER = 3; // like the store: more postings than this at once are preceded by a 'before-autopost' backup

export const MSG_HELD = 'في معاملات متكررة فاتت ومستنية قرارك.';
const MSG_AUTOPOST_UNDONE = 'رجّعنا المعاملات دي. معادها لسه فايت، فهتتسجّل تاني لوحدها أول ما تفتح ميزان، إلا لو سجّلتها أو تخطّيتها بنفسك من الإعدادات.';
const MSG_NOT_BEHIND = 'مبقاش فيه معاملات متكررة فايتة مستنية قرارك.';
const MSG_GENERIC = 'حصل خطأ غير متوقع، جرّب تاني';
const TITLE = 'معاملات متكررة فاتت';

/** 1 -> "مرة واحدة", 2 -> "مرتين", 3-10 -> "n مرات", 11+ -> "n مرة". */
export function timesText(n) {
  if (n === 1) return 'مرة واحدة';
  if (n === 2) return 'مرتين';
  return `${digitize(String(n))} ${n <= 10 ? 'مرات' : 'مرة'}`;
}

/** "اتسجّلت معاملة واحدة" ... with the right Arabic number form. */
export function postedText(n) {
  if (n === 1) return 'اتسجّلت معاملة واحدة';
  if (n === 2) return 'اتسجّلت معاملتين';
  return `اتسجّلت ${digitize(String(n))} ${n <= 10 ? 'معاملات' : 'معاملة'}`;
}

const ruleOf = (state, id) => (state.recurring || []).find((r) => r && r.id === id) || null;

/**
 * The held rules that are still held now: [{ rule, dates, next }]. Held means what it means for the store: the oldest
 * pending occurrence is more than AUTO_POST_WINDOW_DAYS old (a rule that continues from today is not held any more).
 */
function stillHeld(state, today, held) {
  const cutoff = addDays(today, -AUTO_POST_WINDOW_DAYS);
  const out = [];
  for (const item of held || []) {
    const rule = ruleOf(state, item.ruleId);
    if (!rule || rule.active === false) continue;
    let dates = [];
    try { dates = dueOccurrences(rule, today, MAX_DUE); } catch { dates = []; }
    if (!dates.length || !(dates[0] < cutoff)) continue;
    let next = null;
    try { next = firstOccurrenceFrom(rule, today); } catch { next = null; }
    out.push({ rule, dates, next });
  }
  return out;
}

/**
 * openMissedRecurring(getCtx, held) -> modal handle or null. getCtx() returns a fresh shell ctx (state, today, store,
 * dispatch, navigate). Each row: the rule, how many times it was missed, "سجّلها كلها" and "ابدأ من الجاية".
 */
export function openMissedRecurring(getCtx, held) {
  const first = getCtx();
  if (!stillHeld(first.state, first.today, held).length) { toast(MSG_NOT_BEHIND, { type: 'info' }); return null; }
  const list = h('ul.catchup-list');
  let modal = null;
  let busy = false;

  const paint = () => {
    const ctx = getCtx();
    const rows = stillHeld(ctx.state, ctx.today, held);
    if (!rows.length) { if (modal) modal.close(); return; }
    list.replaceChildren(...rows.map((r) => ruleRow(ctx, r)));
  };

  async function postAll(ruleId) {
    if (busy) return;
    const ctx = getCtx();
    const row = stillHeld(ctx.state, ctx.today, [{ ruleId }])[0];
    if (!row) { paint(); return; }
    const st = ctx.store.status();
    if (st.readOnly || st.stale) {
      const res = ctx.dispatch({ type: 'recurring/post', id: ruleId, date: row.dates[0] }); // refused: says why
      toast(res.ok ? MSG_GENERIC : res.error, { type: 'danger' });
      return;
    }
    busy = true;
    let backedUp = false;
    try {
      if (row.dates.length > BACKUP_OVER && ctx.store.storage && typeof ctx.store.storage.saveBackup === 'function') {
        try { await ctx.store.storage.saveBackup(ctx.store.getState(), 'before-autopost'); backedUp = true; } catch { backedUp = false; }
      }
      let posted = 0;
      let error = null;
      for (const date of row.dates) {
        const res = getCtx().dispatch({ type: 'recurring/post', id: ruleId, date });
        if (!res.ok) { error = res.error || MSG_GENERIC; break; }
        posted += 1;
      }
      const name = row.rule.name;
      if (posted) {
        let msg = `${postedText(posted)} من «${name}».`;
        if (error) msg += ` الباقي متسجّلش: ${error}`;
        const opts = { type: error ? 'warning' : 'success' };
        if (posted <= UNDO_STEPS) opts.action = undoAction(ctx.store, posted, { onDone: () => paint() });
        else if (backedUp) msg += ' لو عايز ترجع عنها، فيه نسخة احتياطية اتعملت قبلها في الإعدادات.';
        toast(msg, opts);
      } else toast(error || MSG_GENERIC, { type: 'danger' });
    } finally {
      busy = false;
      paint();
    }
  }

  function startNext(ruleId) {
    if (busy) return;
    const ctx = getCtx();
    const row = stillHeld(ctx.state, ctx.today, [{ ruleId }])[0];
    if (!row) { paint(); return; }
    if (!row.next) { toast(MSG_GENERIC, { type: 'danger' }); return; }
    const res = ctx.dispatch({ type: 'recurring/update', id: ruleId, patch: { nextDate: row.next } });
    if (!res.ok) { toast(res.error || MSG_GENERIC, { type: 'danger' }); return; }
    toast(`«${row.rule.name}» هتكمّل من ${fmtDate(row.next, 'long')}، واللي فات مش هيتسجّل.`, {
      type: 'success', action: undoAction(ctx.store, 1, { onDone: () => paint() }),
    });
    paint();
  }

  function ruleRow(ctx, { rule, dates, next }) {
    const account = (ctx.state.accounts || []).find((a) => a.id === (rule.template && rule.template.accountId));
    const currency = itemCurrency(account, ctx.state.settings);
    const span = dates.length > 1
      ? `فاتت ${timesText(dates.length)}، من ${fmtDate(dates[0], 'long')} لحد ${fmtDate(dates[dates.length - 1], 'long')}.`
      : `فاتت مرة واحدة، يوم ${fmtDate(dates[0], 'long')}.`;
    return h('li.catchup-rule', { dataset: { rule: rule.id } },
      h('div.catchup-head', null,
        h('strong.catchup-name', null, rule.name),
        amountText(rule.template && rule.template.amount, { tone: 'neutral', currency })),
      h('p.catchup-span.small', null, span),
      h('div.catchup-actions', null,
        button(dates.length > 1 ? `سجّلها كلها (${digitize(String(dates.length))})` : 'سجّلها', { variant: 'primary', size: 'sm', onClick: () => postAll(rule.id) }),
        next ? button('ابدأ من الجاية', { variant: 'secondary', size: 'sm', onClick: () => startNext(rule.id) }) : null),
      next ? h('p.catchup-next.small.muted', null, `الجاية يوم ${fmtDate(next, 'long')}، ولو بدأت منها اللي فات مش هيتسجّل.`) : null);
  }

  const settingsLink = h('button.catchup-link', {
    type: 'button',
    onClick: () => { if (modal) modal.close(); getCtx().navigate('settings', { section: 'recurring' }); },
  }, 'راجعها واحدة واحدة في الإعدادات');
  const body = h('div.stack.catchup', null,
    h('p.catchup-intro', null, 'المعاملات دي متظبّطة تتسجّل لوحدها، بس معادها فات من أكتر من شهر، فميزان مسجّلش حاجة منها من غير ما تقرّر. اختار لكل واحدة:'),
    list,
    h('p.small.muted', null, 'أو ', settingsLink));
  paint();
  modal = openModal({ title: TITLE, body, size: 'md', confirmDiscard: false });
  return modal;
}

/**
 * startupNotices({ store, getCtx }) -> { start(), onStatus() }. start(): once, after the first render: the load or save
 * error the store opened with, the repair warning and the auto-post notice. onStatus(): on every store status change:
 * a repair warning that appears later (a reload that had to repair the data).
 */
export function startupNotices({ store, getCtx }) {
  let started = false;
  let shownWarning = null;

  const status = () => { try { return store.status(); } catch { return null; } };
  const warn = (st) => {
    if (st && st.warning && st.warning !== shownWarning) {
      shownWarning = st.warning;
      toast(st.warning, { type: 'warning', duration: 0 });
    }
  };

  function announceAutoPost(ap) {
    const posted = Array.isArray(ap.posted) ? ap.posted : [];
    const held = Array.isArray(ap.held) ? ap.held : [];
    const review = held.length ? { label: 'راجعها', onClick: () => openMissedRecurring(getCtx, held) } : undefined;
    if (ap.message) {
      const action = posted.length
        ? undoAction(store, 1, {
          onDone: () => toast(MSG_AUTOPOST_UNDONE, {
            duration: 12000, action: { label: 'الإعدادات', onClick: () => getCtx().navigate('settings', { section: 'recurring' }) },
          }),
        })
        : review;
      toast(ap.message, { type: held.length ? 'warning' : 'success', duration: 0, action });
    }
    // with postings the first toast carries their undo, so the decision on the held rules gets its own toast
    if (held.length && (posted.length || !ap.message)) toast(MSG_HELD, { type: 'warning', duration: 0, action: review });
  }

  return {
    start() {
      if (started) return;
      started = true;
      const st = status();
      if (!st) return;
      if (st.error) toast(String(st.error.message || st.error), { type: 'warning', duration: 0 });
      warn(st);
      if (st.autoPost) announceAutoPost(st.autoPost);
    },
    onStatus() { if (started) warn(status()); },
  };
}
