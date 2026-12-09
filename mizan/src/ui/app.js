// App shell: hash router, layout (sidebar / top bar / bottom nav / FAB), render loop, theme, focus + scroll keeping.
// Contract for screens: docs in the header of tests/e2e/harness.cjs and SPEC 9.2. A view is
// { id, title, icon, render(ctx) -> Node }; the shell calls render on every store change.
import { h, svg } from './dom.js';
import { icon } from './icons.js';
import { setFormatOptions, date as fmtDate, hijri as fmtHijri } from './format.js';
import { iconButton, alertBox, button, pageHeader } from './components/widgets.js';
import { openModal, confirmDialog } from './components/modal.js';
import { toast } from './components/toast.js';
import { todayISO } from '../core/dates.js';
import { APP_NAME } from '../core/constants.js';
import { getDerived } from '../domain/derive.js';
import { ValidationError } from '../state/reducer.js';
import { openTxForm } from './forms/txForm.js';
import { view as dashboard } from './views/dashboard.js';
import { view as transactions } from './views/transactions.js';
import { view as plan } from './views/plan.js';
import { view as investments } from './views/investments.js';
import { view as accounts } from './views/accounts.js';
import { view as budget } from './views/budget.js';
import { view as zakat } from './views/zakat.js';
import { view as goals } from './views/goals.js';
import { view as debts } from './views/debts.js';
import { view as reports } from './views/reports.js';
import { view as learn } from './views/learn.js';
import { view as settings } from './views/settings.js';
import { view as onboarding } from './views/onboarding.js';

const NAV_VIEWS = [dashboard, transactions, plan, investments, accounts, budget, zakat, goals, debts, reports, learn, settings];
const VIEWS = {};
for (const v of [...NAV_VIEWS, onboarding]) VIEWS[v.id] = v;

/** Labels used in the navigation when they differ from the view title. */
const NAV_LABELS = { plan: 'وزّع فلوسك' };
const BOTTOM_IDS = ['dashboard', 'transactions', 'plan'];
const THEME_KEY = 'mizan-theme';
const UNEXPECTED = 'حصل خطأ غير متوقع، جرّب تاني';
const MSG_VIEW_ERROR = 'حصلت مشكلة وإحنا بنعرض الشاشة دي. بياناتك سليمة ومحفوظة، جرّب ترجع للرئيسية.';

const navLabel = (v) => NAV_LABELS[v.id] || v.title;

function prefersDark() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

function parseHash(hash) {
  let raw = String(hash || '').replace(/^#\/?/, '');
  const q = raw.indexOf('?');
  const query = q >= 0 ? raw.slice(q + 1) : '';
  if (q >= 0) raw = raw.slice(0, q);
  const params = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  return { id: raw.replace(/\/+$/, ''), params };
}

function buildHash(route, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return `#/${route}${s ? `?${s}` : ''}`;
}

/** The scale artwork of icons/icon.svg without its background tile. */
function logoMark() {
  const gold = '#f5c542';
  return svg('svg', { viewBox: '60 90 392 340', width: 22, height: 22, 'aria-hidden': 'true' },
    svg('g', { fill: 'none', stroke: gold, 'stroke-width': 26, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
      svg('path', { d: 'M256 128v262' }), svg('path', { d: 'M180 392h152' }), svg('path', { d: 'M132 170h248' }),
      svg('path', { d: 'M132 170l-50 118M132 170l50 118' }), svg('path', { d: 'M380 170l-50 118M380 170l50 118' })),
    svg('path', { d: 'M74 288h116a58 40 0 0 1-116 0z', fill: gold }),
    svg('path', { d: 'M322 288h116a58 40 0 0 1-116 0z', fill: gold }),
    svg('circle', { cx: 256, cy: 124, r: 24, fill: gold }));
}

function brandMark() { return h('span.brand-mark', logoMark()); }

function focusKeyOf(el) {
  if (!el || !el.getAttribute) return null;
  const key = el.getAttribute('data-focus-key');
  if (key) return { attr: 'data-focus-key', value: key };
  const name = el.getAttribute('name');
  if (name) return { attr: 'name', value: name };
  return null;
}

const sel = (k) => `[${k.attr}="${CSS.escape(k.value)}"]`;

/** startApp({ store, root }) -> { navigate, rerender, destroy } */
export function startApp({ store, root }) {
  const viewStates = {};
  const cleanups = [];
  const statusEls = [];
  let shell = null; // { mode, main, ... }
  let lastRouteId = null;
  let lastHash = null;
  let raf = 0;
  let firstRender = true;
  let destroyed = false;
  let externalBanner = null;
  let topbarTitle = null;
  let topbarDate = null;
  const navEls = []; // { id, els: [] }
  let eyeBtns = [];
  let moreBtn = null;
  let moreModal = null;

  // ----- ctx helpers --------------------------------------------------------

  function dispatch(action) {
    try {
      const next = store.dispatch(action);
      return { ok: true, state: next };
    } catch (e) {
      if (e instanceof ValidationError || (e && e.name === 'ValidationError')) return { ok: false, error: e.message, field: e.field };
      console.error(e);
      return { ok: false, error: UNEXPECTED };
    }
  }

  function navigate(route, params) {
    const hash = buildHash(route, params);
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  // ----- theme / settings ---------------------------------------------------

  function applySettings(s) {
    setFormatOptions({ digits: s.digits });
    const resolved = s.theme === 'dark' || s.theme === 'light' ? s.theme : (prefersDark() ? 'dark' : 'light');
    document.documentElement.dataset.theme = resolved;
    try { localStorage.setItem(THEME_KEY, resolved); } catch { /* storage may be unavailable */ }
    document.body.classList.toggle('hide-amounts', !!s.hideAmounts);
  }

  // ----- shell building -----------------------------------------------------

  function statusNode(compact) {
    const dot = h('span.save-dot');
    const label = h('span.save-label');
    const retry = button('إعادة المحاولة', { size: 'sm', variant: 'soft', cls: 'save-retry', onClick: () => store.flush() });
    const el = h('div.save-status', { class: compact ? 'is-compact' : '', role: 'status' }, dot, label, retry);
    statusEls.push(el);
    return el;
  }

  function updateStatus() {
    const st = store.status();
    const kind = st.kind === 'saving' || st.kind === 'dirty' ? 'saving' : st.kind === 'error' ? 'error' : 'saved';
    const text = kind === 'saving' ? 'جارٍ الحفظ…' : kind === 'error' ? 'تعذّر الحفظ' : 'محفوظ';
    for (const el of statusEls) {
      el.dataset.kind = kind;
      el.querySelector('.save-label').textContent = text;
      el.title = kind === 'error' && st.error ? String(st.error.message || st.error) : text;
      el.querySelector('.save-retry').hidden = kind !== 'error';
    }
  }

  function toggleHide() {
    const cur = !!store.getState().settings.hideAmounts;
    dispatch({ type: 'settings/update', patch: { hideAmounts: !cur } });
  }

  function openMore() {
    const current = currentRouteId();
    const items = NAV_VIEWS.filter((v) => !BOTTOM_IDS.includes(v.id));
    moreModal = openModal({
      title: 'المزيد',
      size: 'md',
      onClose: () => { moreModal = null; },
      body: h('div.more-sheet', items.map((v) => h('a.more-item', {
        href: buildHash(v.id), class: { 'is-active': v.id === current }, attrs: v.id === current ? { 'aria-current': 'page' } : {},
        onClick: () => { if (moreModal) moreModal.close(); },
      }, icon(v.icon, { size: 26 }), h('span', navLabel(v)))),
      ),
    });
  }

  function buildShell(mode) {
    statusEls.length = 0;
    navEls.length = 0;
    eyeBtns = [];
    const main = h('main.app-content#main', { tabIndex: -1 });
    if (mode === 'bare') {
      const el = h('div.app.app-bare', main);
      root.replaceChildren(el);
      shell = { mode, main, el };
      return;
    }
    const registerNav = (id, el) => {
      let e = navEls.find((x) => x.id === id);
      if (!e) { e = { id, els: [] }; navEls.push(e); }
      e.els.push(el);
    };

    // sidebar
    const eyeSide = h('button.sidebar-link', { type: 'button', onClick: toggleHide });
    eyeBtns.push({ el: eyeSide, side: true });
    const sidebar = h('aside.app-sidebar',
      h('div.sidebar-brand', brandMark(), h('div', h('div.sidebar-brand-name', APP_NAME), h('div.sidebar-brand-tag', 'إدارة فلوسك بالحلال'))),
      h('nav.sidebar-nav', { ariaLabel: 'التنقل الرئيسي' }, NAV_VIEWS.map((v) => {
        const a = h('a.sidebar-link', { href: buildHash(v.id) }, icon(v.icon, { size: 20 }), h('span', navLabel(v)));
        registerNav(v.id, a);
        return a;
      })),
      h('div.sidebar-foot', eyeSide, statusNode(false)));

    // top bar
    topbarTitle = h('div.topbar-title');
    topbarDate = h('div.topbar-date');
    const eyeTop = iconButton('eye', { label: 'إخفاء المبالغ', onClick: toggleHide, variant: 'ghost', cls: 'eye-btn' });
    eyeBtns.push({ el: eyeTop, side: false });
    const topbar = h('header.app-topbar',
      h('a.topbar-brand', { href: buildHash('dashboard'), ariaLabel: APP_NAME }, brandMark()),
      topbarTitle, topbarDate,
      h('div.topbar-actions', statusNode(true), eyeTop));

    // bottom nav
    const navItem = (v, label) => {
      const a = h('a.bottom-nav-item', { href: buildHash(v.id) }, icon(v.icon, { size: 22 }), h('span', label));
      registerNav(v.id, a);
      return a;
    };
    const bv = BOTTOM_IDS.map((id) => VIEWS[id]);
    moreBtn = h('button.bottom-nav-item', { type: 'button', onClick: openMore, ariaLabel: 'المزيد' }, icon('more', { size: 22 }), h('span', 'المزيد'));
    const nav = h('nav.bottom-nav', { ariaLabel: 'التنقل' },
      navItem(bv[0], navLabel(bv[0])), navItem(bv[1], navLabel(bv[1])), h('span.bottom-nav-spacer'),
      navItem(bv[2], navLabel(bv[2])), moreBtn);

    const fab = h('button.fab', { type: 'button', ariaLabel: 'إضافة معاملة', title: 'إضافة معاملة', onClick: () => openTxForm(makeCtx(currentRouteInfo().params)) }, icon('plus', { size: 28 }));

    const el = h('div.app', sidebar, h('div.app-main', topbar, main), nav, fab);
    root.replaceChildren(el);
    shell = { mode, main, el };
  }

  function updateChrome(routeId, title, s, today) {
    if (shell.mode !== 'full') return;
    for (const e of navEls) {
      for (const el of e.els) {
        const on = e.id === routeId;
        el.classList.toggle('is-active', on);
        if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
      }
    }
    moreBtn.classList.toggle('is-active', !BOTTOM_IDS.includes(routeId));
    topbarTitle.textContent = title;
    topbarDate.textContent = `${fmtDate(today, 'long')} · ${fmtHijri(today)}`;
    const hidden = !!s.hideAmounts;
    for (const { el, side } of eyeBtns) {
      const label = hidden ? 'إظهار المبالغ' : 'إخفاء المبالغ';
      el.replaceChildren(icon(hidden ? 'eyeOff' : 'eye', { size: 20 }), ...(side ? [h('span', label)] : []));
      el.setAttribute('aria-label', label);
      el.setAttribute('aria-pressed', String(hidden));
      el.title = label;
    }
    updateStatus();
  }

  // ----- routing + render ---------------------------------------------------

  function currentRouteInfo() {
    const { id, params } = parseHash(location.hash);
    const onboarded = !!store.getState().meta.onboarded;
    let routeId = id;
    if (!onboarded) routeId = 'onboarding';
    else if (id === 'onboarding' || !VIEWS[id]) {
      routeId = 'dashboard';
      if (id === 'onboarding' || (id && id !== 'dashboard')) {
        try { history.replaceState(null, '', buildHash('dashboard')); } catch { /* ignore */ }
      }
    }
    return { routeId, params: routeId === id ? params : {} };
  }

  const currentRouteId = () => currentRouteInfo().routeId;

  function makeCtx(params, state = store.getState(), today = todayISO()) {
    return {
      state, today, params,
      get d() { return getDerived(state, today); },
      store, dispatch, navigate, rerender: () => render(),
      viewState: null, toast, openModal, confirm: confirmDialog,
    };
  }

  function captureFocus() {
    const a = document.activeElement;
    if (!shell || !a || !shell.main.contains(a)) return null;
    const key = focusKeyOf(a);
    if (!key) return null;
    const index = Array.from(shell.main.querySelectorAll(sel(key))).indexOf(a);
    let start = null; let end = null; let dir = null;
    try { start = a.selectionStart; end = a.selectionEnd; dir = a.selectionDirection; } catch { /* not a text control */ }
    return { key, index: Math.max(0, index), start, end, dir };
  }

  function restoreFocus(f) {
    if (!f) return;
    const list = shell.main.querySelectorAll(sel(f.key));
    const el = list[f.index] || list[0];
    if (!el) return;
    el.focus({ preventScroll: true });
    if (f.start !== null && f.start !== undefined) {
      try { el.setSelectionRange(f.start, f.end, f.dir || 'none'); } catch { /* ignore */ }
    }
  }

  function renderError(v, err) {
    console.error(err);
    return h('div.page',
      pageHeader({ title: v.title || APP_NAME }),
      alertBox({ tone: 'danger', title: 'حصلت مشكلة', message: MSG_VIEW_ERROR, action: button('رجوع للرئيسية', { variant: 'primary', onClick: () => navigate('dashboard') }) }));
  }

  function render() {
    if (destroyed) return;
    const state = store.getState();
    applySettings(state.settings);
    const { routeId, params } = currentRouteInfo();
    const v = VIEWS[routeId];
    const mode = routeId === 'onboarding' ? 'bare' : 'full';
    if (!shell || shell.mode !== mode || !root.contains(shell.el)) buildShell(mode);
    const hash = location.hash;
    const routeChanged = routeId !== lastRouteId;
    const hashChanged = hash !== lastHash;
    const scrollY = window.scrollY;
    const focus = routeChanged ? null : captureFocus();
    const today = todayISO();
    const ctx = makeCtx(params, state, today);
    ctx.viewState = viewStates[routeId] || (viewStates[routeId] = {});

    let node;
    try {
      node = v.render(ctx);
      if (!(node instanceof Node)) throw new Error(`view ${routeId} did not return a Node`);
    } catch (e) {
      node = renderError(v, e);
    }
    shell.main.dataset.view = routeId;
    shell.main.replaceChildren(node);
    updateChrome(routeId, v.title, state.settings, today);
    document.title = `${v.title} · ${APP_NAME}`;
    if (routeChanged) window.scrollTo(0, 0); else window.scrollTo(0, scrollY);
    if (!routeChanged && !hashChanged) restoreFocus(focus);
    else if (routeChanged && !firstRender) shell.main.focus({ preventScroll: true });
    lastRouteId = routeId;
    lastHash = hash;
    if (firstRender) { firstRender = false; document.documentElement.dataset.ready = '1'; }
  }

  function schedule() {
    if (raf || destroyed) return;
    raf = requestAnimationFrame(() => { raf = 0; render(); });
  }

  // ----- banner: another tab saved -----------------------------------------

  function showExternalBanner() {
    if (externalBanner) return;
    externalBanner = h('div.app-banner', { role: 'alert' },
      icon('alert', { size: 20 }), h('span.app-banner-text', 'البيانات اتعدلت في نافذة تانية'),
      button('تحديث', { size: 'sm', variant: 'primary', onClick: () => location.reload() }));
    document.body.appendChild(externalBanner);
    document.body.classList.add('has-banner');
  }

  // ----- wiring --------------------------------------------------------------

  const listen = (target, type, fn) => { target.addEventListener(type, fn); cleanups.push(() => target.removeEventListener(type, fn)); };

  cleanups.push(store.subscribe(() => schedule()));
  cleanups.push(store.onStatus(() => updateStatus()));
  listen(window, 'hashchange', () => render());
  listen(document, 'visibilitychange', () => { if (document.visibilityState === 'visible') render(); });
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => { applySettings(store.getState().settings); };
    if (mq.addEventListener) listen(mq, 'change', onScheme);
  }
  if (store.storage && typeof store.storage.onExternalSave === 'function') {
    cleanups.push(store.storage.onExternalSave(showExternalBanner));
  }

  render();

  return {
    navigate,
    rerender: () => render(),
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
      if (externalBanner) externalBanner.remove();
      document.body.classList.remove('has-banner');
      root.replaceChildren();
    },
  };
}
