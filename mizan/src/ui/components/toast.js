// Toasts: stacked at the bottom above the bottom nav, auto-dismissed.
import { h } from '../dom.js';
import { icon } from '../icons.js';

const ICONS = { info: 'info', success: 'check', warning: 'alert', danger: 'alert' };
let region = null;

function getRegion() {
  if (!region || !document.body.contains(region)) {
    region = h('div.toast-region', { attrs: { 'aria-live': 'polite' } });
    document.body.appendChild(region);
  }
  return region;
}

/** toast(message, { type, duration = 4000, action: { label, onClick } }) -> { dismiss } */
export function toast(message, { type = 'info', duration, action } = {}) {
  const ms = duration === undefined ? (action ? 6000 : 3800) : duration;
  let timer = null;
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    el.classList.remove('is-in');
    el.classList.add('is-out');
    setTimeout(() => el.remove(), 220);
  };
  const el = h('div.toast', { role: 'status', class: `toast-${type}` },
    h('span.toast-icon', icon(ICONS[type] || 'info', { size: 18 })),
    h('span.toast-msg', message),
    action ? h('button.toast-action', { type: 'button', onClick: () => { try { action.onClick && action.onClick(); } finally { dismiss(); } } }, action.label) : null,
    h('button.toast-close', { type: 'button', ariaLabel: 'إغلاق', onClick: dismiss }, icon('x', { size: 16 })));
  const r = getRegion();
  r.appendChild(el);
  while (r.children.length > 4) r.firstChild.remove();
  requestAnimationFrame(() => el.classList.add('is-in'));
  if (ms > 0) {
    timer = setTimeout(dismiss, ms);
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, 1800); });
  }
  return { dismiss, el };
}
