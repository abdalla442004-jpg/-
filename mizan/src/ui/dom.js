// Tiny DOM helpers. Text is always inserted as text nodes (never innerHTML).

const SVG_NS = 'http://www.w3.org/2000/svg';

const ATTR_ALIASES = { ariaLabel: 'aria-label', htmlFor: 'for', tabIndex: 'tabindex', className: 'class' };
const DIRECT_PROPS = new Set([
  'value', 'checked', 'disabled', 'type', 'placeholder', 'href', 'title', 'role', 'name', 'id', 'selected',
  'readOnly', 'required', 'min', 'max', 'step', 'rows', 'cols', 'autofocus', 'multiple', 'target', 'rel',
  'src', 'alt', 'inputMode', 'autocomplete', 'maxLength', 'hidden', 'draggable', 'lang', 'dir',
]);
const BOOL_ATTRS = new Set(['checked', 'disabled', 'selected', 'readOnly', 'required', 'autofocus', 'multiple', 'hidden']);

function classList(v) {
  if (!v) return '';
  if (Array.isArray(v)) return v.flat(Infinity).filter(Boolean).join(' ');
  if (typeof v === 'object') return Object.keys(v).filter((k) => v[k]).join(' ');
  return String(v);
}

function parseTag(tag) {
  const m = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/.exec(tag);
  if (!m) return { name: tag, classes: [], id: '' };
  const classes = [];
  let id = '';
  for (const part of m[2].match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') classes.push(part.slice(1)); else id = part.slice(1);
  }
  return { name: m[1] || 'div', classes, id };
}

function appendChildren(parent, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === true) continue;
    if (Array.isArray(c)) appendChildren(parent, c);
    else if (typeof c === 'string' || typeof c === 'number') parent.appendChild(document.createTextNode(String(c)));
    else if (c && c.nodeType) parent.appendChild(c);
  }
}

function applyProps(el, props, isSvg) {
  for (const key of Object.keys(props)) {
    const v = props[key];
    if (v === undefined || v === null) continue;
    if (key === 'class' || key === 'className') {
      const cls = classList(v);
      if (cls) el.setAttribute('class', [el.getAttribute('class'), cls].filter(Boolean).join(' '));
    } else if (key === 'style') {
      if (typeof v === 'string') el.style.cssText = v;
      else for (const k of Object.keys(v)) {
        if (v[k] === null || v[k] === undefined) continue;
        if (k.startsWith('--') || k.includes('-')) el.style.setProperty(k, String(v[k]));
        else el.style[k] = v[k];
      }
    } else if (key === 'dataset') {
      for (const k of Object.keys(v)) if (v[k] !== null && v[k] !== undefined) el.dataset[k] = String(v[k]);
    } else if (key === 'attrs') {
      for (const k of Object.keys(v)) if (v[k] !== null && v[k] !== undefined && v[k] !== false) el.setAttribute(k, v[k] === true ? '' : String(v[k]));
    } else if (/^on[A-Z]/.test(key) && typeof v === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), v);
    } else if (ATTR_ALIASES[key]) {
      el.setAttribute(ATTR_ALIASES[key], String(v));
    } else if (!isSvg && DIRECT_PROPS.has(key)) {
      if (BOOL_ATTRS.has(key)) { if (v) el[key] = true; else el[key] = false; }
      else if (key === 'value') el.value = v;
      else if (key === 'href' || key === 'title' || key === 'role' || key === 'type' || key === 'name' || key === 'id') el.setAttribute(key, String(v));
      else el[key] = v;
    } else if (v === false) {
      // skip false attributes
    } else {
      el.setAttribute(key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`).replace(/^aria-/, 'aria-'), v === true ? '' : String(v));
    }
  }
}

/** h('div.card#id', { class, style, dataset, onClick, ... }, ...children) */
export function h(tag, props, ...children) {
  const { name, classes, id } = parseTag(tag);
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  if (id) el.id = id;
  if (props && typeof props === 'object' && !Array.isArray(props) && !props.nodeType) applyProps(el, props, false);
  else if (props !== undefined && props !== null) children.unshift(props);
  appendChildren(el, children);
  return el;
}

/** svg('path', { d: '...' }) creates an element in the SVG namespace. */
export function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs && typeof attrs === 'object' && !attrs.nodeType && !Array.isArray(attrs)) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (/^on[A-Z]/.test(k) && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class' || k === 'className') el.setAttribute('class', classList(v));
      else if (k === 'style' && typeof v === 'object') for (const s of Object.keys(v)) el.style.setProperty(s, String(v[s]));
      else if (k === 'ariaLabel') el.setAttribute('aria-label', String(v));
      else el.setAttribute(k, String(v));
    }
  } else if (attrs !== undefined && attrs !== null) children.unshift(attrs);
  appendChildren(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function qs(sel, root = document) { return root.querySelector(sel); }
export function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

export function debounce(fn, ms = 200) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

let uidCounter = 0;
/** Unique DOM id for label/aria wiring. */
export function domId(prefix = 'mz') { uidCounter += 1; return `${prefix}-${uidCounter}`; }
