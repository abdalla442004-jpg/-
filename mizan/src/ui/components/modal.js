// Modal: bottom sheet on mobile (< 640px), centered dialog on desktop.
import { h, domId } from '../dom.js';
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
    if (top.dismissable) { e.preventDefault(); e.stopPropagation(); top.close(); }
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

/**
 * openModal({ title, body: Node | (close) => Node, footer?: Node | (close) => Node,
 *             size: 'sm'|'md'|'lg', onClose, dismissable = true }) -> { close, el }
 */
export function openModal({ title = '', body, footer, size = 'md', onClose, dismissable = true, cls = '' } = {}) {
  const previouslyFocused = document.activeElement;
  const titleId = domId('modal-title');
  let closed = false;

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
      if (previouslyFocused && previouslyFocused.focus && document.contains(previouslyFocused)) previouslyFocused.focus();
      if (typeof onClose === 'function') onClose(result);
    };
    if (reducedMotion()) finish(); else setTimeout(finish, 220);
  };

  const closeBtn = h('button.icon-btn.modal-close', { type: 'button', ariaLabel: 'إغلاق', title: 'إغلاق', onClick: () => close() }, icon('x', { size: 20 }));
  const bodyEl = h('div.modal-body');
  const dialog = h('div.modal', {
    role: 'dialog', attrs: { 'aria-modal': 'true', 'aria-labelledby': titleId }, tabIndex: -1,
    class: [`modal-${size}`, cls],
  },
  h('div.modal-handle', { attrs: { 'aria-hidden': 'true' } }),
  h('div.modal-header', h('h2.modal-title', { id: titleId }, title), dismissable ? closeBtn : null),
  bodyEl);
  const backdrop = h('div.modal-backdrop', {
    onMouseDown: (e) => { if (e.target === backdrop && dismissable) close(); },
  }, dialog);

  const entry = { close, dialog, backdrop, dismissable };
  const content = typeof body === 'function' ? body(close) : body;
  if (content) bodyEl.appendChild(content.nodeType ? content : document.createTextNode(String(content)));
  const footerContent = typeof footer === 'function' ? footer(close) : footer;
  if (footerContent) dialog.appendChild(h('div.modal-footer', footerContent));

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
      if (dy > 90 && dismissable) close();
    });
  });

  requestAnimationFrame(() => {
    backdrop.classList.add('is-open');
    const target = dialog.querySelector('[autofocus]') || dialog.querySelector('.modal-body input, .modal-body select, .modal-body textarea') || closeBtn;
    (target && target.focus ? target : dialog).focus({ preventScroll: true });
  });

  return { close, el: dialog };
}

/** confirmDialog({ title, message, confirmLabel, cancelLabel, danger }) -> Promise<boolean> */
export function confirmDialog({ title = 'تأكيد', message = '', confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const msgId = domId('confirm-msg');
    openModal({
      title,
      size: 'sm',
      cls: danger ? 'modal-danger' : '',
      onClose: () => resolve(answer),
      body: h('div.confirm-body',
        danger ? h('div.confirm-icon', icon('alert', { size: 26 })) : null,
        h('p.confirm-message', { id: msgId }, message)),
      footer: (close) => [
        h('button.btn.btn-md', {
          type: 'button', class: danger ? 'btn-danger' : 'btn-primary', autofocus: true,
          onClick: () => { answer = true; close(); },
        }, confirmLabel),
        h('button.btn.btn-secondary.btn-md', { type: 'button', onClick: () => close() }, cancelLabel),
      ],
    });
  });
}

export function closeAllModals() {
  while (stack.length) stack[stack.length - 1].close();
}
