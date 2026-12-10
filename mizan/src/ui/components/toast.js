// Toasts: stacked at the bottom above the bottom nav, auto-dismissed.
// Accessibility: the visual stack is not a live region (it holds buttons); each message is spoken by a screen-reader-only
// announcer created at startup (ensureToastRegion): polite for info/success, assertive (role=alert) for warning/danger.
// A toast pauses while it has the pointer or keyboard focus; one with an action stays at least 8 s, and an error
// (danger) stays until it is closed unless a duration is given.
import { h } from '../dom.js';
import { icon } from '../icons.js';

const ICONS = { info: 'info', success: 'check', warning: 'alert', danger: 'alert' };
const MAX_TOASTS = 4;
const ACTION_MIN_MS = 8000;
let region = null;
let politeEl = null;
let assertiveEl = null;

const alive = (el) => el && document.body && document.body.contains(el);

/** Creates the toast region and the live announcers once (call at startup so screen readers already watch them). */
export function ensureToastRegion() {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!alive(region)) {
    region = h('div.toast-region');
    document.body.appendChild(region);
  }
  if (!alive(politeEl)) {
    politeEl = h('div.sr-only.toast-announcer', { attrs: { 'aria-live': 'polite', 'aria-atomic': 'true' } });
    document.body.appendChild(politeEl);
  }
  if (!alive(assertiveEl)) {
    assertiveEl = h('div.sr-only.toast-announcer', { role: 'alert', attrs: { 'aria-atomic': 'true' } });
    document.body.appendChild(assertiveEl);
  }
  return region;
}

function announce(text, urgent) {
  const el = urgent ? assertiveEl : politeEl;
  if (!el) return;
  el.textContent = '';
  // A short delay so the same sentence twice in a row is announced again, and a just-created region is already watched.
  setTimeout(() => { el.textContent = text; }, 120);
}

/** Reading time for a message: longer sentences stay longer (4-10 s). */
function readingMs(message) {
  const n = String(message || '').length;
  return Math.min(10000, Math.max(4000, 2500 + 55 * n));
}

/** toast(message, { type, duration, action: { label, onClick } }) -> { dismiss, el }. duration 0 = until closed. */
export function toast(message, { type = 'info', duration, action } = {}) {
  let ms;
  if (duration === undefined) ms = type === 'danger' && !action ? 0 : readingMs(message);
  else ms = Number(duration) || 0;
  if (action && ms > 0) ms = Math.max(ACTION_MIN_MS, ms);
  let timer = null;
  let gone = false;
  let hovered = false;
  let focused = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    el.classList.remove('is-in');
    el.classList.add('is-out');
    setTimeout(() => el.remove(), 220);
  };
  const pause = () => { clearTimeout(timer); timer = null; };
  const resume = (after) => { if (!gone && ms > 0 && !hovered && !focused) { clearTimeout(timer); timer = setTimeout(dismiss, after); } };
  const el = h('div.toast', { class: `toast-${ICONS[type] ? type : 'info'}` },
    h('span.toast-icon', null, icon(ICONS[type] || 'info', { size: 18 })),
    h('span.toast-msg', null, message),
    action ? h('button.toast-action', { type: 'button', onClick: () => { try { if (action.onClick) action.onClick(); } finally { dismiss(); } } }, action.label) : null,
    h('button.toast-close', { type: 'button', ariaLabel: 'إغلاق', title: 'إغلاق', onClick: dismiss }, icon('x', { size: 16 })));
  const r = ensureToastRegion();
  if (!r) return { dismiss: () => {}, el };
  r.appendChild(el);
  while (r.children.length > MAX_TOASTS) r.firstChild.remove();
  announce(action && action.label ? `${message} — ${action.label}` : String(message), type === 'danger' || type === 'warning');
  requestAnimationFrame(() => el.classList.add('is-in'));
  el.addEventListener('mouseenter', () => { hovered = true; pause(); });
  el.addEventListener('mouseleave', () => { hovered = false; resume(2500); });
  el.addEventListener('focusin', () => { focused = true; pause(); });
  el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) { focused = false; resume(2500); } });
  if (ms > 0) timer = setTimeout(dismiss, ms);
  return { dismiss, el };
}

export const MSG_UNDO_TOO_LATE = 'مقدرناش نتراجع لأن في تعديل تاني حصل بعدها.';
const MSG_UNDO_READONLY = 'الحفظ متوقف دلوقتي، فمقدرناش نتراجع. شوف الرسالة اللي فوق الصفحة.';

/**
 * undoAction(store, count = 1, { label, tooLate, onDone }) -> a toast action that takes back the last `count` changes.
 * Call it right after the dispatch(es) it undoes: it remembers the state they left and undoes only while the data is
 * still exactly that. Once anything else changed it (the user, a Claude request, another device), undoing would remove
 * that later change instead, so it warns (`tooLate`) and changes nothing. onDone(n) runs after n steps were undone.
 * While saving is stopped (read-only) it changes nothing either, like every other edit then.
 */
export function undoAction(store, count = 1, { label = 'تراجع', tooLate = MSG_UNDO_TOO_LATE, onDone } = {}) {
  const after = store.getState();
  const steps = Math.max(1, Math.floor(Number(count)) || 1);
  const readOnly = () => { try { return typeof store.status === 'function' && !!store.status().readOnly; } catch { return false; } };
  return {
    label,
    onClick: () => {
      if (readOnly()) { toast(MSG_UNDO_READONLY, { type: 'warning' }); return; }
      if (store.getState() !== after) { toast(tooLate, { type: 'warning' }); return; }
      let undone = 0;
      while (undone < steps && store.undo()) undone += 1;
      if (!undone) { toast(tooLate, { type: 'warning' }); return; }
      if (typeof onDone === 'function') onDone(undone);
    },
  };
}
