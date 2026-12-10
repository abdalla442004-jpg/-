// Modal: bottom sheet on mobile (< 640px), centered dialog on desktop.
// A form the user has changed is not lost to an accidental dismissal (Esc, a tap on the backdrop, a swipe down): those
// ask first (confirmDialog). The close button and the form's own buttons close at once.
import { h, domId, isNode, focusSnapshot, restoreFocusSnapshot } from '../dom.js';
import { icon } from '../icons.js';

const stack = [];
let lockCount = 0;
let savedOverflow = '';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function lockScroll() {
  if (lockCount === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('modal-open');
  }
  lockCount += 1;
}
function unlockScroll() {
  lockCount = Math.max(0, lockCount - 1);
  if (lockCount === 0) {
    document.body.style.overflow = savedOverflow;
    document.body.classList.remove('modal-open');
  }
}

function focusables(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => !el.hidden && el.offsetParent !== null || el === document.activeElement);
}

function onKeydown(e) {
  const top = stack[stack.length - 1];
  if (!top) return;
  if (e.key === 'Escape') {
    if (top.dismissable) { e.preventDefault(); e.stopPropagation(); top.dismiss(); }
    return;
  }
  if (e.key !== 'Tab') return;
  const items = focusables(top.dialog);
  if (!items.length) { e.preventDefault(); top.dialog.focus(); return; }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (!top.dialog.contains(active)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && (active === first || active === top.dialog)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
}

/** What the user can change in a modal: values of fields and the state of option buttons, as one string. */
function formSnapshot(root) {
  const parts = [];
  root.querySelectorAll('input, select, textarea, [role="radio"], [role="checkbox"], [role="switch"], [aria-pressed]').forEach((el) => {
    if (el.type === 'hidden' || el.type === 'submit' || el.type === 'button' && el.tagName === 'INPUT') return;
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) parts.push(el.checked ? '1' : '0');
    else if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') parts.push(el.value);
    else parts.push(el.getAttribute('aria-checked') || el.getAttribute('aria-pressed') || '');
  });
  return `${parts.length}\u0001${parts.join('\u0001')}`;
}

const DISCARD = { title: 'تتجاهل اللي كتبته؟', message: 'المعلومات اللي دخلتها مش هتتحفظ.', confirmLabel: 'تجاهل', cancelLabel: 'كمّل', danger: true };

/**
 * openModal({ title, body: Node | (close) => Node, footer?: Node | (close) => Node,
 *             size: 'sm'|'md'|'lg', onClose, dismissable = true, isDirty?, confirmDiscard = true, role, describedBy }) -> { close, el }
 * Esc, the backdrop and a swipe down ask before discarding changes: isDirty() decides when given, otherwise the modal
 * compares its fields with how they were before the user's first interaction (confirmDiscard: false turns this off).
 * role: 'dialog' (default) or 'alertdialog'. describedBy: id of the element that describes the dialog.
 */
export function openModal({
  title = '', body, footer, size = 'md', onClose, dismissable = true, cls = '', isDirty, confirmDiscard = true, role = 'dialog', describedBy,
} = {}) {
  const previouslyFocused = document.activeElement;
  // Remembers the opener by what it is, so focus can go back to its replacement if a re-render removed it meanwhile.
  const openerSnap = previouslyFocused && previouslyFocused !== document.body ? focusSnapshot(document.body, previouslyFocused) : null;
  const titleId = domId('modal-title');
  let closed = false;
  let baseline = null;
  let asking = false;
  const parentEntry = stack[stack.length - 1] || null; // the modal this one opens on top of, if any

  const close = (result) => {
    if (closed) return;
    closed = true;
    const idx = stack.indexOf(entry);
    if (idx >= 0) stack.splice(idx, 1);
    if (!stack.length) document.removeEventListener('keydown', onKeydown, true);
    backdrop.classList.remove('is-open');
    const finish = () => {
      backdrop.remove();
      unlockScroll();
      // Reveal the modal underneath again.
      const below = stack[stack.length - 1];
      if (below) below.backdrop.removeAttribute('inert');
      // Give focus back only if no other modal opened meanwhile (it has focus now and keeps it).
      if ((stack[stack.length - 1] || null) === parentEntry) restoreOpenerFocus();
      if (typeof onClose === 'function') onClose(result);
    };
    if (reducedMotion()) finish(); else setTimeout(finish, 220);
  };

  function restoreOpenerFocus() {
    if (previouslyFocused && previouslyFocused.focus && document.contains(previouslyFocused)) { previouslyFocused.focus(); return; }
    if (restoreFocusSnapshot(document.body, openerSnap)) return;
    const main = document.getElementById('main');
    if (main && openerSnap) main.focus({ preventScroll: true });
  }

  const dirty = () => {
    if (typeof isDirty === 'function') { try { return !!isDirty(); } catch { return false; } }
    return confirmDiscard && baseline !== null && formSnapshot(dialog) !== baseline;
  };
  // Esc, backdrop, swipe: ask before throwing away changes.
  const dismiss = async () => {
    if (closed || asking) return;
    if (dirty()) {
      asking = true;
      const discard = await confirmDialog(DISCARD);
      asking = false;
      if (!discard || closed) return;
    }
    close();
  };

  const closeBtn = h('button.icon-btn.modal-close', { type: 'button', ariaLabel: 'إغلاق', title: 'إغلاق', onClick: () => close() }, icon('x', { size: 20 }));
  const bodyEl = h('div.modal-body');
  const dialog = h('div.modal', {
    role: role === 'alertdialog' ? 'alertdialog' : 'dialog',
    attrs: { 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': typeof describedBy === 'string' && describedBy ? describedBy : null }, tabIndex: -1,
    class: [`modal-${size}`, cls],
  },
  h('div.modal-handle', { attrs: { 'aria-hidden': 'true' } }),
  h('div.modal-header', null, h('h2.modal-title', { id: titleId }, title), dismissable ? closeBtn : null),
  bodyEl);
  const backdrop = h('div.modal-backdrop', {
    onMouseDown: (e) => { if (e.target === backdrop && dismissable) dismiss(); },
  }, dialog);
  // The fields as they were just before the user's first key, tap or typed input (dictation and some pastes only send
  // beforeinput). Whatever the form sets up on its own before that is part of the baseline.
  const markBaseline = (e) => { if (e.isTrusted && baseline === null) baseline = formSnapshot(dialog); };
  ['pointerdown', 'keydown', 'beforeinput'].forEach((type) => dialog.addEventListener(type, markBaseline, true));

  const entry = { close, dismiss, dialog, backdrop, dismissable };
  const content = typeof body === 'function' ? body(close) : body;
  if (content !== null && content !== undefined && content !== false) bodyEl.appendChild(isNode(content) ? content : document.createTextNode(String(content)));
  const footerContent = typeof footer === 'function' ? footer(close) : footer;
  if (footerContent) dialog.appendChild(h('div.modal-footer', null, footerContent));

  // Make everything underneath inert for assistive tech.
  const below = stack[stack.length - 1];
  if (below) below.backdrop.setAttribute('inert', '');
  if (!stack.length) document.addEventListener('keydown', onKeydown, true);
  stack.push(entry);
  lockScroll();
  document.body.appendChild(backdrop);

  // Mobile swipe-down on the handle/header closes the sheet.
  let startY = null;
  const header = dialog.querySelector('.modal-header');
  const touchTargets = [dialog.querySelector('.modal-handle'), header];
  touchTargets.forEach((t) => {
    t.addEventListener('touchstart', (e) => { startY = e.touches[0].clientY; }, { passive: true });
    t.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      const dy = Math.max(0, e.touches[0].clientY - startY);
      dialog.style.transform = `translateY(${dy}px)`;
      dialog.style.transition = 'none';
    }, { passive: true });
    t.addEventListener('touchend', (e) => {
      if (startY === null) return;
      const dy = e.changedTouches[0].clientY - startY;
      startY = null;
      dialog.style.transition = '';
      dialog.style.transform = '';
      if (dy > 90 && dismissable) dismiss();
    });
  });

  requestAnimationFrame(() => {
    backdrop.classList.add('is-open');
    const target = dialog.querySelector('[autofocus]') || dialog.querySelector('.modal-body input, .modal-body select, .modal-body textarea') || closeBtn;
    (target && target.focus ? target : dialog).focus({ preventScroll: true });
  });

  return { close, el: dialog };
}

/**
 * confirmDialog({ title, message, confirmLabel, cancelLabel, danger }) -> Promise<boolean>.
 * The message describes the dialog (aria-describedby). A danger confirmation is an alertdialog that starts on the
 * cancel button, so an Enter pressed out of habit never deletes or discards anything.
 */
export function confirmDialog({ title = 'تأكيد', message = '', confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const msgId = domId('confirm-msg');
    openModal({
      title,
      size: 'sm',
      cls: danger ? 'modal-danger' : '',
      role: danger ? 'alertdialog' : 'dialog',
      describedBy: message ? msgId : undefined,
      confirmDiscard: false,
      onClose: () => resolve(answer),
      body: h('div.confirm-body', null,
        danger ? h('div.confirm-icon', null, icon('alert', { size: 26 })) : null,
        h('p.confirm-message', { id: msgId }, message)),
      footer: (close) => [
        h('button.btn.btn-md', {
          type: 'button', class: danger ? 'btn-danger' : 'btn-primary', autofocus: !danger,
          onClick: () => { answer = true; close(); },
        }, confirmLabel),
        h('button.btn.btn-secondary.btn-md', { type: 'button', autofocus: danger, onClick: () => close() }, cancelLabel),
      ],
    });
  });
}

export function closeAllModals() {
  while (stack.length) stack[stack.length - 1].close();
}
