// Tiny DOM helpers. Text is always inserted as text nodes (never innerHTML).
//
// Safety: stored data (names, icons, notes) can reach the props slot of h() by mistake (h('span', item.icon) with an
// object icon). So props never create inline event handlers (on* attributes: only real functions become listeners),
// never set script URLs, skip attribute names the DOM would reject, and only real Nodes are appended as children.

const SVG_NS = 'http://www.w3.org/2000/svg';

const ATTR_ALIASES = { ariaLabel: 'aria-label', htmlFor: 'for', tabIndex: 'tabindex', className: 'class' };
const DIRECT_PROPS = new Set([
  'value', 'checked', 'disabled', 'type', 'placeholder', 'href', 'title', 'role', 'name', 'id', 'selected',
  'readOnly', 'required', 'min', 'max', 'step', 'rows', 'cols', 'autofocus', 'multiple', 'target', 'rel',
  'src', 'alt', 'inputMode', 'autocomplete', 'maxLength', 'hidden', 'draggable', 'lang', 'dir',
]);
const BOOL_ATTRS = new Set(['checked', 'disabled', 'selected', 'readOnly', 'required', 'autofocus', 'multiple', 'hidden']);

const EVENT_ATTR = /^on/i; // onclick, onAnimationStart, ... : inline handlers are never written as attributes
const ATTR_NAME = /^[A-Za-z_][\w.:-]*$/; // names setAttribute accepts (others throw and would break the screen)
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'background']);
const SCRIPT_URL = /^[\s\u0000-\u001f]*(?:javascript|vbscript|data)\s*:/i;
const IMAGE_DATA_URL = /^\s*data:image\/(?:png|gif|jpe?g|webp|avif|bmp);/i;

/** Whether `value` may be written to attribute `name` (never a handler, never a script or document URL). */
function attrAllowed(name, value) {
  if (!ATTR_NAME.test(name) || EVENT_ATTR.test(name)) return false;
  if (!URL_ATTRS.has(name.toLowerCase())) return true;
  const url = String(value).replace(/[\t\n\r]/g, ''); // browsers ignore these inside a scheme ("java\tscript:")
  return !SCRIPT_URL.test(url) || (name.toLowerCase() === 'src' && IMAGE_DATA_URL.test(url));
}

/** True for real DOM nodes only (a stored object like { nodeType: 1 } is not one). */
export const isNode = (v) => typeof Node !== 'undefined' && v instanceof Node;

// CSS values that load a resource (url(), image-set(), ...) or could escape the declaration. Colors from stored data
// reach inline styles (category colors, chart colors); such values are dropped so a crafted color cannot make requests.
const UNSAFE_CSS = /[\\@;{}<>]|\/\*|(?:url|image(?:-set)?|-webkit-image-set|cross-fade|element|expression|src)\s*\(/i;
/** Whether `v` is a safe inline CSS value (string or number). */
export function cssValueAllowed(v) {
  return typeof v === 'number' || (typeof v === 'string' && !UNSAFE_CSS.test(v));
}
const LOCAL_REF = /^\s*url\(\s*#[\w-]+\s*\)\s*$/; // SVG paint server in the same document: fill="url(#grad)"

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
    else if (isNode(c)) parent.appendChild(c);
    // any other object (stored data in a child slot) is skipped: it is neither text nor a node
  }
}

function setAttr(el, name, value) {
  if (attrAllowed(name, value)) el.setAttribute(name, value);
}

function applyProps(el, props, isSvg) {
  for (const key of Object.keys(props)) {
    const v = props[key];
    if (v === undefined || v === null) continue;
    if (key === 'class' || key === 'className') {
      const cls = classList(v);
      if (cls) el.setAttribute('class', [el.getAttribute('class'), cls].filter(Boolean).join(' '));
    } else if (key === 'style') {
      if (typeof v === 'string') { if (cssValueAllowed(v.replace(/;/g, ' '))) el.style.cssText = v; }
      else if (typeof v === 'object') {
        for (const k of Object.keys(v)) {
          if (v[k] === null || v[k] === undefined || !cssValueAllowed(v[k])) continue;
          if (k.startsWith('--') || k.includes('-')) el.style.setProperty(k, String(v[k]));
          else el.style[k] = v[k];
        }
      }
    } else if (key === 'dataset') {
      if (typeof v === 'object') {
        for (const k of Object.keys(v)) {
          if (v[k] === null || v[k] === undefined || !/^[a-z][\w]*$/i.test(k)) continue;
          el.dataset[k] = String(v[k]);
        }
      }
    } else if (key === 'attrs') {
      if (typeof v === 'object') {
        for (const k of Object.keys(v)) {
          if (v[k] !== null && v[k] !== undefined && v[k] !== false) setAttr(el, k, v[k] === true ? '' : String(v[k]));
        }
      }
    } else if (EVENT_ATTR.test(key)) {
      if (/^on[A-Z]/.test(key) && typeof v === 'function') el.addEventListener(key.slice(2).toLowerCase(), v);
      // a non-function or lower-case on* key is never written (it would be an inline script handler)
    } else if (ATTR_ALIASES[key]) {
      el.setAttribute(ATTR_ALIASES[key], String(v));
    } else if (!isSvg && DIRECT_PROPS.has(key)) {
      if (BOOL_ATTRS.has(key)) { if (v) el[key] = true; else el[key] = false; }
      else if (key === 'value') el.value = v;
      else if (key === 'href' || key === 'src') setAttr(el, key, String(v));
      else if (key === 'title' || key === 'role' || key === 'type' || key === 'name' || key === 'id') el.setAttribute(key, String(v));
      else el[key] = v;
    } else if (v === false) {
      // skip false attributes
    } else {
      setAttr(el, key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), v === true ? '' : String(v));
    }
  }
}

/** h('div.card#id', { class, style, dataset, onClick, ... }, ...children). Pass null as props before data children. */
export function h(tag, props, ...children) {
  const { name, classes, id } = parseTag(tag);
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  if (id) el.id = id;
  if (props && typeof props === 'object' && !Array.isArray(props) && !isNode(props)) applyProps(el, props, false);
  else if (props !== undefined && props !== null) children.unshift(props);
  appendChildren(el, children);
  return el;
}

/** svg('path', { d: '...' }) creates an element in the SVG namespace. */
export function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs && typeof attrs === 'object' && !isNode(attrs) && !Array.isArray(attrs)) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (EVENT_ATTR.test(k)) { if (/^on[A-Z]/.test(k) && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); }
      else if (k === 'class' || k === 'className') el.setAttribute('class', classList(v));
      else if (k === 'style') { if (typeof v === 'object') for (const s of Object.keys(v)) { if (cssValueAllowed(v[s])) el.style.setProperty(s, String(v[s])); } }
      else if (k === 'ariaLabel') el.setAttribute('aria-label', String(v));
      else if (typeof v === 'object') continue; // stored objects are never attribute values
      else if (/url\s*\(/i.test(String(v)) && !LOCAL_REF.test(String(v))) continue; // fill/stroke/... only reference this document
      else setAttr(el, k, String(v));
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

// ----- focus keeping across re-renders -----------------------------------------------------------------------------
// The shell rebuilds a screen on every store change, and a modal can outlive the element that opened it. A snapshot
// remembers the focused element by data-focus-key / name, else by what it is (tag, role, label) and its position, so
// the equivalent element of the new DOM can take focus again.

function labelOf(el) {
  const raw = el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 80);
}
const signatureOf = (el) => [el.tagName, el.getAttribute('role') || '', el.getAttribute('type') || '', labelOf(el)].join('|');
const cssEscape = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));
const byAttr = (root, attr, value) => root.querySelectorAll(`[${attr}="${cssEscape(value)}"]`);
// Elements of the same kind as the snapshot: same tag and same role (a list row with role=button is not any div).
const sameKind = (root, snap) => root.querySelectorAll(snap.role ? `${snap.tag}[role="${cssEscape(snap.role)}"]` : `${snap.tag}:not([role])`);

/** focusSnapshot(root, el = document.activeElement) -> snapshot of the focused element inside root, or null. */
export function focusSnapshot(root, el = typeof document !== 'undefined' ? document.activeElement : null) {
  if (!root || !el || el === root || !el.getAttribute || !root.contains(el)) return null;
  const snap = { tag: el.tagName, role: el.getAttribute('role') || '', sig: signatureOf(el), start: null, end: null, dir: null };
  for (const attr of ['data-focus-key', 'name']) {
    const v = el.getAttribute(attr);
    if (v) { snap.key = { attr, value: v }; snap.keyIndex = Math.max(0, Array.from(byAttr(root, attr, v)).indexOf(el)); break; }
  }
  snap.sigIndex = Math.max(0, Array.from(sameKind(root, snap)).filter((n) => signatureOf(n) === snap.sig).indexOf(el));
  const path = [];
  for (let n = el; n && n !== root; n = n.parentElement) {
    if (!n.parentElement) break;
    path.unshift(Array.prototype.indexOf.call(n.parentElement.children, n));
  }
  snap.path = path;
  try { snap.start = el.selectionStart; snap.end = el.selectionEnd; snap.dir = el.selectionDirection; } catch { /* not a text control */ }
  return snap;
}

function canFocus(el) {
  if (!el || typeof el.focus !== 'function' || el.disabled || (el.closest && el.closest('[hidden], [inert]'))) return false;
  return el.tabIndex >= 0 || (el.matches && el.matches('a[href], button, input, select, textarea, summary, [tabindex]'));
}

/** Focuses the element of root that matches the snapshot (same key, else same kind and label, else same place). -> element | null */
export function restoreFocusSnapshot(root, snap) {
  if (!root || !snap) return null;
  let el = null;
  if (snap.key) {
    const list = byAttr(root, snap.key.attr, snap.key.value);
    el = list[snap.keyIndex] || list[0] || null;
  }
  if (!el) {
    const same = Array.from(sameKind(root, snap)).filter((n) => signatureOf(n) === snap.sig);
    el = same[snap.sigIndex] || same[same.length - 1] || null;
  }
  if (!el && snap.path) {
    let n = root;
    for (const i of snap.path) { n = n && n.children ? n.children[i] : null; }
    if (n && n.tagName === snap.tag && (n.getAttribute('role') || '') === snap.role) el = n;
  }
  if (!canFocus(el)) return null;
  el.focus({ preventScroll: true });
  if (snap.start !== null && snap.start !== undefined) {
    try { el.setSelectionRange(snap.start, snap.end, snap.dir || 'none'); } catch { /* not a text control */ }
  }
  return el;
}
