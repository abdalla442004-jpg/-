// Presentational widgets. All text goes through text nodes; texts and icons that may come from stored data are always
// passed as children (h(tag, null, text)), never in the props slot of h().
import { h, svg, domId, isNode } from '../dom.js';
import { icon, ICON_NAMES } from '../icons.js';
import { money, pct as fmtPct, digitize, currencySymbol, currencyName } from '../format.js';

const TONE_ICONS = { info: 'info', success: 'check', warning: 'alert', danger: 'alert', primary: 'sparkles', gold: 'sparkles', neutral: 'info' };

/** Icon name -> svg; Node -> as is; other string or number (emoji) -> text span; anything else (stored objects) -> nothing. */
export function iconNode(x, size = 20) {
  if (x === null || x === undefined || x === false || x === '') return null;
  if (isNode(x)) return x;
  if (typeof x !== 'string' && typeof x !== 'number') return null;
  const s = String(x);
  if (ICON_NAMES.includes(s)) return icon(s, { size });
  return h('span.emoji', { attrs: { 'aria-hidden': 'true' } }, s);
}

function actionNode(action, variant = 'secondary', size = 'sm') {
  if (!action) return null;
  if (isNode(action)) return action;
  if (typeof action !== 'object') return null;
  return button(action.label, { variant, size, onClick: action.onClick, icon: action.icon });
}

/** card({ title, subtitle, icon, actions, children, cls, tone, flush, headingLevel = 2 }): the title is an h2 under the page h1. */
export function card({ title, subtitle, icon: ic, actions, children, cls, tone, flush = false, headingLevel = 2 } = {}) {
  const level = Math.min(6, Math.max(2, Math.round(Number(headingLevel)) || 2));
  const head = (title || actions) ? h('div.card-head',
    ic ? h('span.card-icon', null, iconNode(ic, 20)) : null,
    h('div.card-titles', null, title ? h(`h${level}.card-title`, null, title) : null, subtitle ? h('p.card-subtitle', null, subtitle) : null),
    actions ? h('div.card-actions', null, actions) : null) : null;
  const el = h('section.card', { class: [tone ? `card-${tone}` : '', flush ? 'card-flush' : '', cls] }, head, children);
  if (title) nestEmptyTitles(el, level + 1);
  return el;
}

/** An empty state inside a titled card sits one level below the card title (on its own it is a section of the page). */
function nestEmptyTitles(root, level) {
  root.querySelectorAll('.empty-title').forEach((t) => {
    if (Number(t.tagName.slice(1)) >= level || level > 6) return;
    t.replaceWith(h(`h${level}.empty-title`, null, ...Array.from(t.childNodes)));
  });
}

export function statCard({ label, value, sub, icon: ic, tone = 'neutral', cls } = {}) {
  return h('div.stat-card', { class: [`stat-${tone}`, cls] },
    h('div.stat-head', null, h('span.stat-label', null, label), ic ? h('span.stat-icon', null, iconNode(ic, 18)) : null),
    h('div.stat-value', null, value),
    sub ? h('div.stat-sub', null, sub) : null);
}

export function badge(text, tone = 'neutral') {
  return h('span.badge', { class: `badge-${tone}` }, text);
}

export function button(label, { variant = 'primary', icon: ic, onClick, size = 'md', type = 'button', disabled, block, cls, ariaLabel, title } = {}) {
  return h('button.btn', {
    type, disabled, onClick, ariaLabel, title,
    class: [`btn-${variant}`, `btn-${size}`, block ? 'btn-block' : '', cls],
  }, ic ? iconNode(ic, size === 'sm' ? 16 : 18) : null, label !== undefined && label !== null && label !== '' ? h('span.btn-label', null, label) : null);
}

export function iconButton(name, { label, onClick, variant = 'ghost', size = 20, cls, disabled } = {}) {
  return h('button.icon-btn', {
    type: 'button', onClick, disabled, ariaLabel: label, title: label, class: [`icon-btn-${variant}`, cls],
  }, iconNode(name, size));
}

export function sectionTitle(text, action) {
  return h('div.section-title', null, h('h2', null, text), action ? actionNode(action, 'ghost', 'sm') : null);
}

/** emptyState({ icon, title, message, action, headingLevel = 2 }): inside a titled card() it moves one level below the card title. */
export function emptyState({ icon: ic = 'sparkles', title, message, action, headingLevel = 2 } = {}) {
  const level = Math.min(6, Math.max(2, Math.round(Number(headingLevel)) || 2));
  return h('div.empty-state', null,
    h('div.empty-icon', null, iconNode(ic, 30)),
    title ? h(`h${level}.empty-title`, null, title) : null,
    message ? h('p.empty-message', null, message) : null,
    action ? h('div.empty-action', null, actionNode(action, 'primary', 'md')) : null);
}

export function listItem({ icon: ic, iconBg, title, subtitle, trailing, trailingSub, onClick, badges, cls } = {}) {
  const clickable = typeof onClick === 'function';
  const el = h('div.list-item', {
    class: [clickable ? 'is-clickable' : '', cls],
    role: clickable ? 'button' : undefined, tabIndex: clickable ? 0 : undefined, onClick: clickable ? onClick : undefined,
    onKeydown: clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e); } } : undefined,
  },
  ic ? h('span.list-icon', { style: typeof iconBg === 'string' && iconBg ? { background: iconBg } : undefined }, iconNode(ic, 20)) : null,
  h('div.list-main', null,
    h('div.list-title', null, title, badges && badges.length ? h('span.list-badges', null, badges) : null),
    subtitle ? h('div.list-sub', null, subtitle) : null),
  (trailing !== undefined && trailing !== null) || trailingSub
    ? h('div.list-trailing', null, trailing !== undefined && trailing !== null ? h('div.list-amount', null, trailing) : null, trailingSub ? h('div.list-trailing-sub', null, trailingSub) : null) : null,
  clickable ? h('span.list-chev', null, icon('chevronLeft', { size: 16 })) : null);
  return el;
}

/**
 * amountText(minor, { tone: 'auto'|'in'|'out'|'neutral', signed, big, compact, decimals, currency }) - currency: 'EGP'|'SAR', default = base.
 * The short symbol is shown; screen readers hear the full currency name instead ("جنيه مصري", not "ج.م").
 */
export function amountText(minor, { tone = 'auto', signed = false, big = false, compact = false, decimals, currency, cls } = {}) {
  const v = Number(minor) || 0;
  const t = tone === 'auto' ? (v > 0 ? 'in' : v < 0 ? 'out' : 'neutral') : tone;
  const opts = { currency: false, sign: signed, compact };
  if (decimals !== undefined) opts.decimals = decimals;
  return h('span.amount', { class: [`amount-${t}`, big ? 'amount-big' : '', cls] },
    h('span.amount-num', null, money(minor, opts)),
    h('span.amount-cur', { attrs: { 'aria-hidden': 'true' } }, currencySymbol(currency)),
    h('span.sr-only', null, ` ${currencyName(currency)}`));
}

export function kv(label, value) {
  return h('div.kv', null, h('span.kv-label', null, label), h('span.kv-value', null, value));
}

// ----- tab lists wider than their place: edge fades + the selected tab kept in view ---------------------------------

const TAB_FADE_PX = 36; // width of the edge fade (components.css .tabs.is-clipped-*)
let tabsObserver = null;

/** is-clipped-left / is-clipped-right: tabs are hidden past that edge (whatever the writing direction). */
function paintTabClip(root) {
  if (!root.isConnected) return;
  const box = root.getBoundingClientRect();
  let minLeft = Infinity;
  let maxRight = -Infinity;
  for (const el of [root.firstElementChild, root.lastElementChild]) {
    if (!el) continue;
    const r = el.getBoundingClientRect();
    minLeft = Math.min(minLeft, r.left);
    maxRight = Math.max(maxRight, r.right);
  }
  root.classList.toggle('is-clipped-left', minLeft < box.left - 1);
  root.classList.toggle('is-clipped-right', maxRight > box.right + 1);
}

/** Scrolls the tab list itself (never the page) so the selected tab is fully visible, clear of the edge fade. */
function revealActiveTab(root) {
  if (!root.isConnected) return;
  const el = root.querySelector('.tab.is-active');
  if (!el) return;
  const box = root.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const room = Math.min(TAB_FADE_PX, Math.max(0, (box.width - r.width) / 2));
  if (r.left < box.left + room) root.scrollLeft -= box.left + room - r.left;
  else if (r.right > box.right - room) root.scrollLeft += r.right - (box.right - room);
}

function watchTabs(root) {
  let frame = 0;
  root.addEventListener('scroll', () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; paintTabClip(root); });
  }, { passive: true });
  // The list is built before the screen puts it on the page: measure once it is there (before the next paint).
  let tries = 0;
  const settle = () => {
    if (!root.isConnected) {
      if (tries < 3 && typeof requestAnimationFrame === 'function') { tries += 1; requestAnimationFrame(settle); }
      return;
    }
    revealActiveTab(root);
    paintTabClip(root);
    // One observer for every tab list on the page: repaints the fades when a list changes size and lets go of lists
    // that left the page (screens are rebuilt often). Lists are observed only once they are on the page.
    if (typeof ResizeObserver !== 'function') return;
    if (!tabsObserver) {
      tabsObserver = new ResizeObserver((entries) => {
        for (const e of entries) {
          if (e.target.isConnected) paintTabClip(e.target); else tabsObserver.unobserve(e.target);
        }
      });
    }
    tabsObserver.observe(root);
  };
  queueMicrotask(settle);
}

/**
 * tabs({ items: [{ id, label, count? }], active, onChange, cls, label, panel }) -> role=tablist.
 * label: accessible name of the tab list. panel: the element showing the active tab's content (role=tabpanel,
 * labelled by the active tab); it can also be connected later with root.setPanel(el) once it exists.
 * Each tab keeps a stable data-focus-key, so keyboard focus survives the re-render a tab change causes.
 * When the tabs do not fit, the list scrolls sideways with a fade on the edge where more tabs are hidden, and the
 * selected tab is scrolled into view (on a phone it could otherwise sit off-screen).
 */
export function tabs({ items = [], active, onChange, cls, label, panel } = {}) {
  let current = active === undefined && items.length ? items[0].id : active;
  let panelEl = null;
  const btns = [];
  const group = items.map((it) => String(it.id)).join(',');
  const root = h('div.tabs', { role: 'tablist', class: cls, attrs: { 'aria-label': typeof label === 'string' && label ? label : null } });
  const paint = () => {
    let activeId = null;
    btns.forEach(({ id, el }) => {
      const on = id === current;
      el.setAttribute('aria-selected', String(on));
      el.classList.toggle('is-active', on);
      el.tabIndex = on ? 0 : -1;
      if (on) activeId = el.id;
      if (on && panelEl) el.setAttribute('aria-controls', panelEl.id); else el.removeAttribute('aria-controls');
    });
    if (panelEl) {
      if (activeId) panelEl.setAttribute('aria-labelledby', activeId); else panelEl.removeAttribute('aria-labelledby');
    }
  };
  const select = (id) => {
    current = id;
    paint();
    revealActiveTab(root);
    if (onChange) onChange(id);
  };
  items.forEach((it, i) => {
    const hasCount = it.count !== undefined && it.count !== null && it.count !== '';
    const countText = hasCount ? digitize(String(it.count)) : '';
    const el = h('button.tab', {
      type: 'button', role: 'tab', id: domId('tab'),
      dataset: { focusKey: `tab:${group}:${it.id}` },
      attrs: { 'aria-label': hasCount ? `${it.label} (${countText})` : null },
      onClick: () => select(it.id),
      onKeydown: (e) => {
        const rtl = getComputedStyle(root).direction === 'rtl';
        let d = 0;
        if (e.key === 'ArrowRight') d = rtl ? -1 : 1;
        else if (e.key === 'ArrowLeft') d = rtl ? 1 : -1;
        else if (e.key === 'Home') d = -i;
        else if (e.key === 'End') d = btns.length - 1 - i;
        else return;
        e.preventDefault();
        const n = btns[(i + d + btns.length) % btns.length];
        n.el.focus(); select(n.id);
      },
    }, h('span.tab-label', null, it.label), hasCount ? h('span.tab-count', { attrs: { 'aria-hidden': 'true' } }, countText) : null);
    btns.push({ id: it.id, el });
    root.appendChild(el);
  });
  root.setPanel = (el) => {
    if (panelEl && panelEl !== el) { panelEl.removeAttribute('aria-labelledby'); if (panelEl.getAttribute('role') === 'tabpanel') panelEl.removeAttribute('role'); }
    panelEl = isNode(el) ? el : null;
    if (panelEl) {
      if (!panelEl.id) panelEl.id = domId('tabpanel');
      panelEl.setAttribute('role', 'tabpanel');
    }
    paint();
    return root;
  };
  if (panel) root.setPanel(panel); else paint();
  root.setActive = (id) => { current = id; paint(); revealActiveTab(root); };
  if (typeof document !== 'undefined') watchTabs(root);
  Object.defineProperty(root, 'value', { get: () => current });
  return root;
}

export function alertBox({ tone = 'info', title, message, action, cls } = {}) {
  return h('div.alert', { class: [`alert-${tone}`, cls], role: tone === 'danger' || tone === 'warning' ? 'alert' : 'status' },
    h('span.alert-icon', null, icon(TONE_ICONS[tone] || 'info', { size: 20 })),
    h('div.alert-body', null, title ? h('div.alert-title', null, title) : null, message ? h('div.alert-message', null, message) : null),
    action ? h('div.alert-action', null, actionNode(action, 'secondary', 'sm')) : null);
}

export function progressBar({ value = 0, max = 100, tone = 'primary', label, cls } = {}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return h('div.progress', {
    class: [`progress-${tone}`, cls], role: 'progressbar',
    attrs: { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100), 'aria-label': label },
  }, h('div.progress-fill', { style: { width: `${(ratio * 100).toFixed(1)}%` } }));
}

/**
 * ring({ value, max, size, tone, label, subject }) -> circular progress with a centered label (default: percent).
 * subject: what the ring measures ("ميزانية الأكل"); the ring is then an image named "subject: 13%". Without a subject the
 * ring is decorative (hidden from screen readers): use it next to text or a labelled progress bar that says the same.
 */
export function ring({ value = 0, max = 100, size = 72, tone = 'primary', label, stroke, cls, subject } = {}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const sw = stroke || Math.max(6, Math.round(size / 9));
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  const text = label !== undefined && label !== null ? label : fmtPct(ratio * 100, 0);
  const named = typeof subject === 'string' && subject.trim() !== '';
  const spoken = isNode(text) ? text.textContent : String(text);
  const a11y = named ? { role: 'img', ariaLabel: `${subject.trim()}: ${spoken}` } : { attrs: { 'aria-hidden': 'true' } };
  return h('div.ring', { class: [`ring-${tone}`, cls], style: { width: `${size}px`, height: `${size}px` }, ...a11y },
    svg('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
      svg('circle', { class: 'ring-track', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': sw }),
      svg('circle', {
        class: 'ring-fill', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': sw, 'stroke-linecap': 'round',
        'stroke-dasharray': `${(c * ratio).toFixed(2)} ${c.toFixed(2)}`, transform: `rotate(-90 ${size / 2} ${size / 2})`,
      })),
    h('span.ring-label', { style: { fontSize: `${Math.max(11, Math.round(size / 5))}px` } }, text));
}

export function pageHeader({ title, subtitle, actions } = {}) {
  return h('header.page-header', null,
    h('div.page-header-text', null, h('h1.page-title', null, title), subtitle ? h('p.page-subtitle', null, subtitle) : null),
    actions ? h('div.page-actions', null, actions) : null);
}

const plainText = (x) => {
  if (isNode(x)) return x.textContent;
  if (typeof x === 'string' || typeof x === 'number') return String(x);
  return Array.isArray(x) ? x.map(plainText).join('') : '';
};
/** Stable key of a disclosure from its summary (text, node or array of both; digits ignored), so the shell can keep it
 * open across re-renders. */
export function detailsKey(summary) {
  return plainText(summary).replace(/[0-9٠-٩۰-۹]+([.,٫٬][0-9٠-٩۰-۹]+)*/g, '#').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** details({ summary, children, open, cls, key }) -> <details>; key (default: the summary text) keeps it open across re-renders. */
export function details({ summary, children, open = false, cls, key } = {}) {
  const k = typeof key === 'string' && key ? key : detailsKey(summary);
  return h('details.details', { class: cls, open, dataset: k ? { detailsKey: k } : undefined },
    h('summary', { dataset: k ? { focusKey: `details:${k}` } : undefined }, h('span', null, summary), icon('chevronDown', { size: 18, cls: 'details-chev' })),
    h('div.details-body', null, children));
}

/** Extra helpers */
export function divider() { return h('hr.divider'); }
export function skeleton({ width, height = 16 } = {}) { return h('div.skeleton', { style: { width, height: `${height}px` } }); }
export function avatar(text, { color, size = 40 } = {}) {
  return h('span.avatar', { style: { width: `${size}px`, height: `${size}px`, background: typeof color === 'string' ? color : undefined } }, text);
}
