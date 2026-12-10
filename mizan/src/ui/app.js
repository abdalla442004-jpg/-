// App shell: hash router, layout (sidebar / top bar / bottom nav / FAB), render loop, theme, focus + scroll keeping.
// Contract for screens: docs in the header of tests/e2e/harness.cjs and SPEC 9.2. A view is
// { id, title, icon, render(ctx) -> Node }; the shell calls render on every store change.
import { h, svg, focusSnapshot, restoreFocusSnapshot } from './dom.js';
import { icon } from './icons.js';
import { setFormatOptions, date as fmtDate, hijri as fmtHijri } from './format.js';
import { iconButton, alertBox, button, pageHeader, detailsKey } from './components/widgets.js';
import { openModal, confirmDialog, closeAllModals } from './components/modal.js';
import { toast, ensureToastRegion } from './components/toast.js';
import { startupNotices } from './components/startupNotices.js';
import { todayISO } from '../core/dates.js';
import { isClaudeHost, useCapability } from '../claude/runtime.js';
import { saveFile as saveFileImpl } from './files.js';
import { APP_NAME } from '../core/constants.js';
import { getDerived } from '../domain/derive.js';
import { ValidationError } from '../state/reducer.js';
import { openTxForm } from './forms/txForm.js';
import { view as dashboard } from './views/dashboard.js';
import { view as transactions } from './views/transactions.js';
import { view as plan } from './views/plan.js';
import { view as investments } from './views/investments.js';
import { view as advice } from './views/advice.js';
import { view as accounts } from './views/accounts.js';
import { view as budget } from './views/budget.js';
import { view as zakat } from './views/zakat.js';
import { view as goals } from './views/goals.js';
import { view as debts } from './views/debts.js';
import { view as reports } from './views/reports.js';
import { view as learn } from './views/learn.js';
import { view as assistant } from './views/assistant.js';
import { view as settings } from './views/settings.js';
import { view as onboarding } from './views/onboarding.js';

// Order of the sidebar and the more sheet. `assistant` only exists inside Claude (see routesFor).
const BASE_VIEWS = [dashboard, transactions, plan, investments, advice, accounts, budget, zakat, goals, debts, reports, learn, settings];
const ALL_VIEWS = { onboarding, assistant };
for (const v of BASE_VIEWS) ALL_VIEWS[v.id] = v;

function routesFor(host) {
  if (!host) return BASE_VIEWS;
  const out = [...BASE_VIEWS];
  out.splice(out.indexOf(plan) + 1, 0, assistant);
  return out;
}

/** claude.ai reserves the hashes settings, sidebar, customize, upgrade, downloads and comment-*: in Claude mode `settings` is written as `preferences`, no other route uses one. */
const CLAUDE_HASH_OF = { settings: 'preferences' };
const ROUTE_OF_CLAUDE_HASH = { preferences: 'settings' };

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

/** Reads '#route', '#/route' and '#/route?k=v' (any mode). Claude's 'preferences' hash maps back to settings. */
function parseHash(hash) {
  let raw = String(hash || '').replace(/^#\/?/, '');
  const q = raw.indexOf('?');
  const query = q >= 0 ? raw.slice(q + 1) : '';
  if (q >= 0) raw = raw.slice(0, q);
  const params = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  const id = raw.replace(/\/+$/, '');
  return { id: ROUTE_OF_CLAUDE_HASH[id] || id, params, hasQuery: q >= 0 };
}

/** Normal mode: '#/route?k=v'. Claude mode: a plain '#route' (params are kept in memory by the router). */
function buildHash(route, params, host = false) {
  if (host) return `#${CLAUDE_HASH_OF[route] || route}`;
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

/** Every <details> of root with a stable key (data-details-key, else its summary text without digits; repeats numbered). */
function detailsEntries(root) {
  const seen = new Map();
  return Array.from(root.querySelectorAll('details')).map((d) => {
    const summary = d.querySelector(':scope > summary');
    const base = d.getAttribute('data-details-key') || detailsKey(summary ? summary.textContent : '');
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return [d, `${base}#${n}`];
  });
}

const MSG_SKIP = 'الانتقال للمحتوى الرئيسي';
const EYE_LABEL = 'إخفاء المبالغ'; // a toggle button: the name stays, aria-pressed says whether amounts are hidden

const MSG_LOCAL_ONLY = 'البيانات محفوظة على الجهاز ده بس — سجّل دخولك في Claude عشان تتحفظ في حسابك';
const MSG_STALE_DEVICE = 'البيانات اتعدلت من جهاز تاني';
const MSG_STALE_TAB = 'البيانات اتعدلت في نافذة تانية';
const MSG_READONLY = 'البيانات مفتوحة للقراءة بس، ومش هنحفظ أي تعديل لحد ما المشكلة تتحل.';
const MSG_RELOAD_FAILED = 'لسه مقدرناش نوصل لبياناتك. اتأكد من الاتصال وجرّب تاني بعد شوية.';
const MSG_RELOADED = 'اتحمّلت بياناتك';
/** What a form hears when it tries to save while the store is read-only (the banner above the page says why). */
const MSG_READONLY_EDIT = 'الحفظ متوقف دلوقتي، فالتعديل ده مش هيتسجّل. شوف الرسالة اللي فوق الصفحة.';
/** Settings that only change how the screen looks: they still apply (in memory) while saving is stopped. */
const VIEW_SETTINGS = new Set(['hideAmounts', 'theme', 'digits']);

/**
 * Actions a read-only store still takes from the screens: an explicit import or reset (they take the storage slot
 * over and end the read-only mode, SPEC 7.2; the store itself refuses them while the saved data was never read,
 * status().loadFailed) and view-only settings. Anything else would show its success message and then be lost when
 * the page closes.
 */
function allowedWhileReadOnly(action) {
  if (!action || typeof action !== 'object') return false;
  if (action.type === 'state/replace' || action.type === 'state/reset') return true;
  if (action.type === 'settings/update' && action.patch && typeof action.patch === 'object') {
    const keys = Object.keys(action.patch);
    return keys.length > 0 && keys.every((k) => VIEW_SETTINGS.has(k));
  }
  return false;
}

/**
 * startApp({ store, root, claude? }) -> { navigate, rerender, destroy }
 * claude: { host, storage } from main.js (defaults: host = isClaudeHost(), storage = 'local').
 */
export function startApp({ store, root, claude: claudeOpt } = {}) {
  const host = claudeOpt && claudeOpt.host !== undefined ? !!claudeOpt.host : isClaudeHost();
  ensureToastRegion(); // live announcers exist before the first message
  const claude = {
    host,
    storage: (claudeOpt && claudeOpt.storage) || 'local',
    sample: null,
    dictation: null,
    downloads: null,
    saveFile: (args) => saveFileImpl(args, { claude: host }),
  };
  const NAV_VIEWS = routesFor(host);
  const VIEWS = { onboarding };
  for (const v of NAV_VIEWS) VIEWS[v.id] = v;

  const viewStates = {};
  const cleanups = [];
  const statusEls = [];
  let shell = null; // { mode, main, el }
  let lastRouteId = null;
  let raf = 0;
  let firstRender = true;
  let destroyed = false;
  let externalSeen = false;
  let topbarTitle = null;
  let topbarDate = null;
  let routeTitle = '';
  let titleRaf = 0;
  let navTarget = null; // the hash navigate() is moving to: it already closed the modals of the screen it leaves
  const navEls = []; // { id, els: [] }
  let eyeBtns = [];
  let moreBtn = null;
  let moreModal = null;
  let mem = { route: null, params: {} }; // Claude mode keeps route params here (the hash is a plain '#route')

  // ----- ctx helpers --------------------------------------------------------

  const readOnlyNow = () => { try { return !!store.status().readOnly; } catch { return false; } };

  function dispatch(action) {
    if (readOnlyNow() && !allowedWhileReadOnly(action)) return { ok: false, error: MSG_READONLY_EDIT, readOnly: true };
    try {
      const next = store.dispatch(action);
      return { ok: true, state: next };
    } catch (e) {
      if (e instanceof ValidationError || (e && e.name === 'ValidationError')) return { ok: false, error: e.message, field: e.field };
      console.error(e);
      return { ok: false, error: UNEXPECTED };
    }
  }

  const hashFor = (route, params) => buildHash(route, params, host);

  // A modal belongs to the screen it was opened on: going to another screen (a button, a link, browser back)
  // closes it before the new screen shows, instead of leaving it on top of the wrong screen.
  function navigate(route, params) {
    const target = VIEWS[route] ? route : 'dashboard';
    if (host) mem = { route: target, params: params || {} };
    const hash = hashFor(target, params);
    closeAllModals();
    if (location.hash === hash) render();
    else { navTarget = hash; location.hash = hash; }
  }

  function onHashChange() {
    // navigate() closed the modals already; one open now was opened after it (on the new screen) and stays
    if (navTarget === null || location.hash !== navTarget) closeAllModals();
    navTarget = null;
    render();
  }

  // ----- theme / settings ---------------------------------------------------

  function applySettings(s) {
    setFormatOptions({ digits: s.digits, currency: s.currency });
    const resolved = s.theme === 'dark' || s.theme === 'light' ? s.theme : (prefersDark() ? 'dark' : 'light');
    document.documentElement.dataset.theme = resolved;
    try { localStorage.setItem(THEME_KEY, resolved); } catch { /* storage may be unavailable (sandboxed frame) */ }
    document.body.classList.toggle('hide-amounts', !!s.hideAmounts);
  }

  // ----- banners (local-only, read-only, stale) ------------------------------

  const bannerBox = h('div.app-banners');
  document.body.appendChild(bannerBox);
  const bannerEls = new Map(); // key -> { el, sig }

  function measureBanners() {
    const px = bannerBox.offsetHeight || 0;
    document.body.style.setProperty('--banner-h', `${px}px`);
    document.body.classList.toggle('has-banner', px > 0);
  }

  function setBanner(key, spec) {
    const cur = bannerEls.get(key);
    if (!spec) {
      if (cur) { cur.el.remove(); bannerEls.delete(key); }
      return;
    }
    const sig = JSON.stringify([spec.text, spec.action && spec.action.label, spec.tone]);
    if (cur && cur.sig === sig) return;
    if (cur) cur.el.remove();
    const el = h('div.app-banner', { role: 'status', class: `app-banner-${spec.tone || 'warning'}`, dataset: { banner: key } },
      icon(spec.icon || 'alert', { size: 20 }),
      h('span.app-banner-text', spec.text),
      spec.action ? button(spec.action.label, { size: 'sm', variant: 'primary', onClick: spec.action.onClick }) : null);
    bannerBox.appendChild(el);
    bannerEls.set(key, { el, sig });
  }

  async function reloadStore() {
    let ok = false;
    try { ok = await store.reload(); } catch { ok = false; }
    if (ok) toast(MSG_RELOADED, { type: 'success' });
    else toast(MSG_RELOAD_FAILED, { type: 'warning' });
    return ok;
  }

  function updateBanners() {
    const st = store.status();
    setBanner('local', host && claude.storage === 'local' ? { text: MSG_LOCAL_ONLY, tone: 'info', icon: 'info' } : null);
    setBanner('readonly', st.readOnly
      ? { text: `${MSG_READONLY}${st.error ? ` ${String(st.error.message || st.error)}` : ''}`, tone: 'warning', action: { label: 'إعادة المحاولة', onClick: reloadStore } }
      : null);
    const stale = st.stale && !st.readOnly;
    if (host) {
      setBanner('stale', stale ? { text: MSG_STALE_DEVICE, tone: 'warning', action: { label: 'تحديث', onClick: reloadStore } } : null);
      setBanner('external', null);
    } else {
      setBanner('stale', null);
      setBanner('external', externalSeen || stale
        ? { text: MSG_STALE_TAB, tone: 'warning', action: { label: 'تحديث', onClick: () => location.reload() } }
        : null);
    }
    measureBanners();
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
        href: hashFor(v.id), class: { 'is-active': v.id === current }, attrs: v.id === current ? { 'aria-current': 'page' } : {},
        onClick: () => { if (host) mem = { route: v.id, params: {} }; if (moreModal) moreModal.close(); },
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

    // skip link (first Tab stop): straight to the screen's content
    const skip = h('button.skip-link', { type: 'button', onClick: () => shell.main.focus() }, MSG_SKIP);

    // sidebar
    const eyeSide = h('button.sidebar-link', { type: 'button', onClick: toggleHide });
    eyeBtns.push({ el: eyeSide, side: true });
    const sidebar = h('aside.app-sidebar',
      h('div.sidebar-brand', brandMark(), h('div', h('div.sidebar-brand-name', APP_NAME), h('div.sidebar-brand-tag', 'إدارة فلوسك بالحلال'))),
      h('nav.sidebar-nav', { ariaLabel: 'التنقل الرئيسي' }, NAV_VIEWS.map((v) => {
        const a = h('a.sidebar-link', { href: hashFor(v.id) }, icon(v.icon, { size: 20 }), h('span', navLabel(v)));
        registerNav(v.id, a);
        return a;
      })),
      h('div.sidebar-foot', eyeSide, statusNode(false)));

    // top bar
    topbarTitle = h('div.topbar-title', { attrs: { 'aria-hidden': 'true' } }); // visual only: the brand link and the page h1 name it
    topbarDate = h('div.topbar-date');
    const eyeTop = iconButton('eye', { label: EYE_LABEL, onClick: toggleHide, variant: 'ghost', cls: 'eye-btn' });
    eyeBtns.push({ el: eyeTop, side: false });
    const topbar = h('header.app-topbar',
      h('a.topbar-brand', { href: hashFor('dashboard'), ariaLabel: APP_NAME }, brandMark()),
      topbarTitle, topbarDate,
      h('div.topbar-actions', statusNode(true), eyeTop));

    // bottom nav
    const navItem = (v, label) => {
      const a = h('a.bottom-nav-item', { href: hashFor(v.id) }, icon(v.icon, { size: 22 }), h('span', label));
      registerNav(v.id, a);
      return a;
    };
    const bv = BOTTOM_IDS.map((id) => VIEWS[id]);
    moreBtn = h('button.bottom-nav-item', { type: 'button', onClick: openMore, ariaLabel: 'المزيد' }, icon('more', { size: 22 }), h('span', 'المزيد'));
    const nav = h('nav.bottom-nav', { ariaLabel: 'التنقل' },
      navItem(bv[0], navLabel(bv[0])), navItem(bv[1], navLabel(bv[1])), h('span.bottom-nav-spacer'),
      navItem(bv[2], navLabel(bv[2])), moreBtn);

    const fab = h('button.fab', { type: 'button', ariaLabel: 'إضافة معاملة', title: 'إضافة معاملة', onClick: () => openTxForm(makeCtx(currentRouteInfo().params)) }, icon('plus', { size: 28 }));

    const el = h('div.app', null, skip, sidebar, h('div.app-main', null, topbar, main), nav, fab);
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
    routeTitle = title;
    paintTopbarTitle();
    // '، ' and not a middle dot: with Arabic digits a dot next to the year reads like a zero
    topbarDate.textContent = `${fmtDate(today, 'long')}، ${fmtHijri(today)}`;
    const hidden = !!s.hideAmounts;
    for (const { el, side } of eyeBtns) {
      el.replaceChildren(icon(hidden ? 'eyeOff' : 'eye', { size: 20 }), ...(side ? [h('span', null, EYE_LABEL)] : []));
      if (side) el.removeAttribute('aria-label'); else el.setAttribute('aria-label', EYE_LABEL);
      el.setAttribute('aria-pressed', String(hidden));
      el.title = EYE_LABEL;
    }
    updateStatus();
  }

  /**
   * Phones: the top bar shows the app name while the screen's own h1 is in view (no title twice), and the screen's
   * title once that heading has scrolled up under the bar. Desktop hides this title (the sidebar marks the screen).
   */
  function paintTopbarTitle() {
    if (!shell || shell.mode !== 'full' || !topbarTitle) return;
    const heading = shell.main.querySelector('h1');
    const bar = topbarTitle.parentElement;
    const scrolled = !heading || !bar || heading.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom;
    const text = scrolled ? routeTitle : APP_NAME;
    if (topbarTitle.textContent !== text) topbarTitle.textContent = text;
    topbarTitle.classList.toggle('is-route', scrolled);
  }

  function onScroll() {
    if (titleRaf || destroyed) return;
    titleRaf = requestAnimationFrame(() => { titleRaf = 0; paintTopbarTitle(); });
  }

  // ----- routing + render ---------------------------------------------------

  function currentRouteInfo() {
    const { id, params, hasQuery } = parseHash(location.hash);
    // A store that could not read the saved data is read-only with an empty fallback state: onboarding would only
    // collect entries that cannot be saved, so the screens stay reachable (settings has the backups and the import for
    // damaged data; when the data could not be read at all, they wait for the retry in the banner).
    const onboarded = !!store.getState().meta.onboarded || readOnlyNow();
    let routeId = id;
    if (!onboarded) routeId = 'onboarding';
    else if (id === 'onboarding' || !VIEWS[id]) {
      routeId = 'dashboard';
      if (id === 'onboarding' || (id && id !== 'dashboard')) {
        try { history.replaceState(null, '', hashFor('dashboard')); } catch { /* sandboxed frames may refuse */ }
      }
    }
    let p = routeId === id ? params : {};
    if (host && routeId === id && !hasQuery) p = mem.route === id ? mem.params : {};
    return { routeId, params: p };
  }

  const currentRouteId = () => currentRouteInfo().routeId;

  function makeCtx(params, state = store.getState(), today = todayISO()) {
    return {
      state, today, params,
      get d() { return getDerived(state, today); },
      store, dispatch, navigate, rerender: () => render(),
      viewState: null, toast, openModal, confirm: confirmDialog, claude,
    };
  }

  // Focus inside the screen survives the re-render of every store change: the same element (data-focus-key, name,
  // else same kind + label, else same place) takes focus again; if it is gone, the screen itself does (never <body>).
  function captureFocus() {
    return shell ? focusSnapshot(shell.main) : null;
  }

  function restoreFocus(f) {
    if (!f) return;
    if (!restoreFocusSnapshot(shell.main, f)) shell.main.focus({ preventScroll: true });
  }

  // Disclosures the user opened or closed keep that state across re-renders of the same screen.
  function captureDetails() {
    const out = new Map();
    for (const [d, key] of detailsEntries(shell.main)) out.set(key, d.open);
    return out;
  }

  function restoreDetails(map) {
    if (!map || !map.size) return;
    for (const [d, key] of detailsEntries(shell.main)) if (map.has(key) && d.open !== map.get(key)) d.open = map.get(key);
  }

  function renderError(v, err) {
    console.error(err);
    return h('div.page.view-error',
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
    const routeChanged = routeId !== lastRouteId;
    const scrollY = window.scrollY;
    const focus = routeChanged ? null : captureFocus();
    const disclosures = routeChanged || !shell.main.firstChild ? null : captureDetails();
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
    restoreDetails(disclosures);
    updateChrome(routeId, v.title, state.settings, today);
    updateBanners();
    document.title = `${v.title} · ${APP_NAME}`;
    if (routeChanged) window.scrollTo(0, 0); else window.scrollTo(0, scrollY);
    if (!routeChanged) restoreFocus(focus);
    else if (!firstRender) shell.main.focus({ preventScroll: true });
    lastRouteId = routeId;
    if (firstRender) { firstRender = false; document.documentElement.dataset.ready = '1'; }
  }

  function schedule() {
    if (raf || destroyed) return;
    raf = requestAnimationFrame(() => { raf = 0; render(); });
  }

  // ----- wiring --------------------------------------------------------------

  const listen = (target, type, fn) => { target.addEventListener(type, fn); cleanups.push(() => target.removeEventListener(type, fn)); };

  const notices = startupNotices({ store, getCtx: () => makeCtx(currentRouteInfo().params) });
  cleanups.push(store.subscribe(() => schedule()));
  cleanups.push(store.onStatus(() => { updateStatus(); updateBanners(); notices.onStatus(); }));
  listen(window, 'hashchange', onHashChange);
  listen(window, 'resize', () => { measureBanners(); onScroll(); });
  listen(window, 'scroll', onScroll);
  listen(document, 'visibilitychange', () => { if (document.visibilityState === 'visible') render(); });
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => { applySettings(store.getState().settings); };
    if (mq.addEventListener) listen(mq, 'change', onScheme);
  }
  if (!host && store.storage && typeof store.storage.onExternalSave === 'function') {
    cleanups.push(store.storage.onExternalSave(() => { externalSeen = true; updateBanners(); }));
  }
  if (host) {
    for (const name of ['sample', 'dictation', 'downloads']) {
      useCapability(name).then((cap) => { if (cap && !destroyed) { claude[name] = cap; schedule(); } }, () => {});
    }
  }

  render();
  notices.start(); // repaired data, recurring entries posted on their own (with undo) and the ones waiting for the user

  return {
    navigate,
    rerender: () => render(),
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      if (titleRaf) cancelAnimationFrame(titleRaf);
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
      bannerBox.remove();
      document.body.style.removeProperty('--banner-h');
      document.body.classList.remove('has-banner');
      root.replaceChildren();
    },
  };
}
