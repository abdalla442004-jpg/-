// Presentational widgets. All text goes through text nodes.
import { h, svg, domId } from '../dom.js';
import { icon, ICON_NAMES } from '../icons.js';
import { money, pct as fmtPct, digitize, currencySymbol } from '../format.js';

const TONE_ICONS = { info: 'info', success: 'check', warning: 'alert', danger: 'alert', primary: 'sparkles', gold: 'sparkles', neutral: 'info' };

/** Icon name -> svg; Node -> as is; other string (emoji) -> text span. */
export function iconNode(x, size = 20) {
  if (!x) return null;
  if (typeof x === 'object' && x.nodeType) return x;
  if (ICON_NAMES.includes(x)) return icon(x, { size });
  return h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, x);
}

function actionNode(action, variant = 'secondary', size = 'sm') {
  if (!action) return null;
  if (action.nodeType) return action;
  return button(action.label, { variant, size, onClick: action.onClick, icon: action.icon });
}

export function card({ title, subtitle, icon: ic, actions, children, cls, tone, flush = false } = {}) {
  const head = (title || actions) ? h('div.card-head',
    ic ? h('span.card-icon', iconNode(ic, 20)) : null,
    h('div.card-titles', title ? h('h3.card-title', title) : null, subtitle ? h('p.card-subtitle', subtitle) : null),
    actions ? h('div.card-actions', actions) : null) : null;
  return h('section.card', { class: [tone ? `card-${tone}` : '', flush ? 'card-flush' : '', cls] }, head, children);
}

export function statCard({ label, value, sub, icon: ic, tone = 'neutral', cls } = {}) {
  return h('div.stat-card', { class: [`stat-${tone}`, cls] },
    h('div.stat-head', h('span.stat-label', label), ic ? h('span.stat-icon', iconNode(ic, 18)) : null),
    h('div.stat-value', value),
    sub ? h('div.stat-sub', sub) : null);
}

export function badge(text, tone = 'neutral') {
  return h('span.badge', { class: `badge-${tone}` }, text);
}

export function button(label, { variant = 'primary', icon: ic, onClick, size = 'md', type = 'button', disabled, block, cls, ariaLabel, title } = {}) {
  return h('button.btn', {
    type, disabled, onClick, ariaLabel, title,
    class: [`btn-${variant}`, `btn-${size}`, block ? 'btn-block' : '', cls],
  }, ic ? iconNode(ic, size === 'sm' ? 16 : 18) : null, label !== undefined && label !== null && label !== '' ? h('span.btn-label', label) : null);
}

export function iconButton(name, { label, onClick, variant = 'ghost', size = 20, cls, disabled } = {}) {
  return h('button.icon-btn', {
    type: 'button', onClick, disabled, ariaLabel: label, title: label, class: [`icon-btn-${variant}`, cls],
  }, iconNode(name, size));
}

export function sectionTitle(text, action) {
  return h('div.section-title', h('h2', text), action ? actionNode(action, 'ghost', 'sm') : null);
}

export function emptyState({ icon: ic = 'sparkles', title, message, action } = {}) {
  return h('div.empty-state',
    h('div.empty-icon', iconNode(ic, 30)),
    title ? h('h3.empty-title', title) : null,
    message ? h('p.empty-message', message) : null,
    action ? h('div.empty-action', actionNode(action, 'primary', 'md')) : null);
}

export function listItem({ icon: ic, iconBg, title, subtitle, trailing, trailingSub, onClick, badges, cls } = {}) {
  const clickable = typeof onClick === 'function';
  const el = h('div.list-item', {
    class: [clickable ? 'is-clickable' : '', cls],
    role: clickable ? 'button' : undefined, tabIndex: clickable ? 0 : undefined, onClick: clickable ? onClick : undefined,
    onKeydown: clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e); } } : undefined,
  },
  ic ? h('span.list-icon', { style: iconBg ? { background: iconBg } : undefined }, iconNode(ic, 20)) : null,
  h('div.list-main',
    h('div.list-title', title, badges && badges.length ? h('span.list-badges', badges) : null),
    subtitle ? h('div.list-sub', subtitle) : null),
  (trailing !== undefined && trailing !== null) || trailingSub
    ? h('div.list-trailing', trailing !== undefined && trailing !== null ? h('div.list-amount', trailing) : null, trailingSub ? h('div.list-trailing-sub', trailingSub) : null) : null,
  clickable ? h('span.list-chev', icon('chevronLeft', { size: 16 })) : null);
  return el;
}

/** amountText(minor, { tone: 'auto'|'in'|'out'|'neutral', signed, big, compact, decimals, currency }) - currency: 'EGP'|'SAR', default = base */
export function amountText(minor, { tone = 'auto', signed = false, big = false, compact = false, decimals, currency, cls } = {}) {
  const v = Number(minor) || 0;
  const t = tone === 'auto' ? (v > 0 ? 'in' : v < 0 ? 'out' : 'neutral') : tone;
  const opts = { currency: false, sign: signed, compact };
  if (decimals !== undefined) opts.decimals = decimals;
  return h('span.amount', { class: [`amount-${t}`, big ? 'amount-big' : '', cls] },
    h('span.amount-num', money(minor, opts)), h('span.amount-cur', currencySymbol(currency)));
}

export function kv(label, value) {
  return h('div.kv', h('span.kv-label', label), h('span.kv-value', value));
}

/** tabs({ items: [{ id, label, count? }], active, onChange }) */
export function tabs({ items = [], active, onChange, cls } = {}) {
  let current = active === undefined && items.length ? items[0].id : active;
  const btns = [];
  const root = h('div.tabs', { role: 'tablist', class: cls });
  const paint = () => btns.forEach(({ id, el }) => {
    el.setAttribute('aria-selected', String(id === current));
    el.classList.toggle('is-active', id === current);
    el.tabIndex = id === current ? 0 : -1;
  });
  const select = (id) => { current = id; paint(); if (onChange) onChange(id); };
  items.forEach((it, i) => {
    const el = h('button.tab', {
      type: 'button', role: 'tab', onClick: () => select(it.id),
      onKeydown: (e) => {
        const rtl = getComputedStyle(root).direction === 'rtl';
        let d = 0;
        if (e.key === 'ArrowRight') d = rtl ? -1 : 1; else if (e.key === 'ArrowLeft') d = rtl ? 1 : -1; else return;
        e.preventDefault();
        const n = btns[(i + d + btns.length) % btns.length];
        n.el.focus(); select(n.id);
      },
    }, h('span', it.label), it.count !== undefined && it.count !== null ? h('span.tab-count', digitize(String(it.count))) : null);
    btns.push({ id: it.id, el });
    root.appendChild(el);
  });
  paint();
  root.setActive = (id) => { current = id; paint(); };
  Object.defineProperty(root, 'value', { get: () => current });
  return root;
}

export function alertBox({ tone = 'info', title, message, action, cls } = {}) {
  return h('div.alert', { class: [`alert-${tone}`, cls], role: tone === 'danger' || tone === 'warning' ? 'alert' : 'status' },
    h('span.alert-icon', icon(TONE_ICONS[tone] || 'info', { size: 20 })),
    h('div.alert-body', title ? h('div.alert-title', title) : null, message ? h('div.alert-message', message) : null),
    action ? h('div.alert-action', actionNode(action, 'secondary', 'sm')) : null);
}

export function progressBar({ value = 0, max = 100, tone = 'primary', label, cls } = {}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return h('div.progress', {
    class: [`progress-${tone}`, cls], role: 'progressbar',
    attrs: { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100), 'aria-label': label },
  }, h('div.progress-fill', { style: { width: `${(ratio * 100).toFixed(1)}%` } }));
}

/** ring({ value, max, size, tone, label }) -> circular progress with a centered label (default: percent) */
export function ring({ value = 0, max = 100, size = 72, tone = 'primary', label, stroke, cls } = {}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const sw = stroke || Math.max(6, Math.round(size / 9));
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  const text = label !== undefined && label !== null ? label : fmtPct(ratio * 100, 0);
  return h('div.ring', { class: [`ring-${tone}`, cls], style: { width: `${size}px`, height: `${size}px` }, role: 'img', ariaLabel: `${Math.round(ratio * 100)}%` },
    svg('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
      svg('circle', { class: 'ring-track', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': sw }),
      svg('circle', {
        class: 'ring-fill', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': sw, 'stroke-linecap': 'round',
        'stroke-dasharray': `${(c * ratio).toFixed(2)} ${c.toFixed(2)}`, transform: `rotate(-90 ${size / 2} ${size / 2})`,
      })),
    h('span.ring-label', { style: { fontSize: `${Math.max(11, Math.round(size / 5))}px` } }, text));
}

export function pageHeader({ title, subtitle, actions } = {}) {
  return h('header.page-header',
    h('div.page-header-text', h('h1.page-title', title), subtitle ? h('p.page-subtitle', subtitle) : null),
    actions ? h('div.page-actions', actions) : null);
}

export function details({ summary, children, open = false, cls } = {}) {
  return h('details.details', { class: cls, open }, h('summary', h('span', summary), icon('chevronDown', { size: 18, cls: 'details-chev' })), h('div.details-body', children));
}

/** Extra helpers */
export function divider() { return h('hr.divider'); }
export function skeleton({ width, height = 16 } = {}) { return h('div.skeleton', { style: { width, height: `${height}px` } }); }
export function avatar(text, { color, size = 40 } = {}) {
  return h('span.avatar', { style: { width: `${size}px`, height: `${size}px`, background: color } }, text);
}
