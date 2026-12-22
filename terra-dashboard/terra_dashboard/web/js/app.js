// The frame around the pages: menu, period, currency, and staying up to date.
import { h, icon, app, get, post, keep, period, agoText, UNITS } from './lib.js';
import { button, busy, periodPicker, segmented, toast, empty } from './ui.js';

const PAGES = {
  home: ['house', 'الرئيسية', true], ads: ['megaphone', 'الإعلانات', true], products: ['package', 'المنتجات', true],
  expenses: ['receipt', 'المصروفات', false], visitors: ['footprints', 'الزوّار', true], merchant: ['shopping-bag', 'ميرشنت', true],
  reports: ['file-text', 'التقارير', false], settings: ['plug', 'الربط والإعدادات', false],
};
const view = h('div', { id: 'view' });
const heading = h('h1');
const filters = h('div', { class: 'filters' });
const status = h('div', { class: 'side-status' });
const menu = h('nav', { 'aria-label': 'صفحات اللوحة' });
let current = { page: 'home', query: {} };
let drawn = 0;
let seen = '';
let typed = false;  // something half written in a form on the page

export function go(page, query = {}) {
  const text = new URLSearchParams(query).toString();
  const target = `#/${page}${text ? `?${text}` : ''}`;
  if (location.hash === target) show(); else location.hash = target;
}

function route() {
  const [page, query] = location.hash.replace(/^#\/?/, '').split('?');
  return { page: PAGES[page] ? page : 'home', query: Object.fromEntries(new URLSearchParams(query || '')) };
}

// Loads and draws the page. The old one stays, dimmed, until the new is ready.
async function show({ quiet = false } = {}) {
  current = route();
  const turn = ++drawn;
  const [, name, dated] = PAGES[current.page];
  heading.textContent = name;
  document.title = `${name} | لوحة تيرا ستور`;
  if (app.stale) {
    app.stale = false;
    try { app.state = await get('state'); } catch { /* the page itself will say what is wrong */ }
    if (turn !== drawn) return;
    drawStatus();
    pollSoon();
  }
  drawMenu();
  drawFilters(dated);
  if (!quiet) view.classList.add('loading');
  try {
    const page = await import(`./pages/${current.page}.js`);
    const content = await page.draw({ query: current.query, period: period(), reload: show, go });
    if (turn !== drawn) return;
    const scroll = quiet || view.dataset.page === current.page ? window.scrollY : 0;
    view.replaceChildren(...[content].flat().filter(Boolean));
    view.dataset.page = current.page;
    typed = false;
    window.scrollTo(0, scroll);
  } catch (error) {
    if (turn !== drawn) return;
    console.error(error);
    view.replaceChildren(empty('الصفحة مفتحتش', error.message, button('جرّب تاني', { kind: 'primary', onClick: () => show() })));
  } finally {
    if (turn === drawn) view.classList.remove('loading');
  }
}

function drawMenu() {
  const waiting = app.state.setup.filter((step) => !step.done).length;
  menu.replaceChildren(...Object.entries(PAGES).map(([key, [name, label]]) => h('a', {
    href: `#/${key}`, 'aria-current': key === current.page ? 'page' : undefined,
  }, icon(name, 19), h('span', null, label), key === 'settings' && Object.values(app.state.sources).some((source) => source.problem && source.ready)
    ? h('i', { class: 'spot', title: 'فيه ربط محتاج مراجعة' }) : null, key === 'home' && waiting && !app.state.setup_hidden ? h('i', { class: 'left' }, String(waiting)) : null)));
}

function drawFilters(dated) {
  const usable = app.state.rates.EGP;
  filters.replaceChildren(...[
    usable ? segmented([['SAR', UNITS.SAR], ['EGP', UNITS.EGP]], app.currency, (code) => {
      app.currency = code;
      keep('currency', code);
      show();
    }, 'عملة العرض') : null,
    dated ? periodPicker(() => show()) : null,
  ].filter(Boolean));
}

function drawStatus() {
  const { sources, busy: working } = app.state;
  const running = Object.values(sources).find((source) => source.running);
  const ready = Object.values(sources).filter((source) => source.ready);
  const times = ready.map((source) => source.last_good).filter(Boolean).sort();
  const share = running?.running.share;
  status.replaceChildren(...[
    h('div', { class: 'status-text' }, working ? [h('strong', null, `${running.name}`), h('span', null, running.running.text)]
      : [h('strong', null, 'آخر تحديث'), h('span', null, times.length ? agoText(times[times.length - 1]) : 'لسه مفيش')]),
    button(working ? '' : 'حدّث', { name: 'refresh-cw', small: true, kind: working ? 'ghost spinning' : 'ghost', title: 'حدّث الأرقام', disabled: working,
      onClick: (event) => busy(event.currentTarget, async () => { await post('sync'); await poll(); }) }),
    working ? h('div', { class: 'progress' }, h('i', { class: share === null || share === undefined ? 'moving' : '', style: { '--share': `${Math.round((share || 0) * 100)}%` } })) : null,
  ].filter(Boolean));
}

// Reads the state often while something is loading and rarely when idle, and
// redraws the page when new numbers arrive.
let timer;
function pollSoon() {
  clearTimeout(timer);
  timer = setTimeout(poll, document.hidden ? 60000 : app.state?.busy ? 1500 : 20000);
}

export async function poll() {
  clearTimeout(timer);
  try {
    app.state = await get('state');
    const mark = JSON.stringify(Object.values(app.state.sources).map((source) => [source.last_good, source.problem?.at]));
    drawStatus();
    drawMenu();
    const writing = typed || document.querySelector('dialog[open]') || view.contains(document.activeElement?.closest('input, select, textarea'));
    if (!seen) seen = mark;
    if (mark !== seen && !writing) {
      seen = mark;
      show({ quiet: true });
    }
  } catch (error) {
    if (error.code === 'closed') status.replaceChildren(h('div', { class: 'status-text' }, h('strong', null, 'اللوحة مقفولة'), h('span', null, 'افتحها من سطح المكتب')));
  }
  pollSoon();
}

function theme(next) {
  app.theme = next;
  keep('theme', next);
  if (next) document.documentElement.dataset.theme = next; else delete document.documentElement.dataset.theme;
}

function themeButton() {
  const dark = () => app.theme === 'dark' || (!app.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const node = button('', { kind: 'ghost', small: true, title: 'فاتح أو غامق', onClick: () => { theme(dark() ? 'light' : 'dark'); draw(); } });
  const draw = () => node.replaceChildren(icon(dark() ? 'sun' : 'moon', 17));
  draw();
  return node;
}

async function start() {
  theme(app.theme);
  const root = document.getElementById('app');
  try {
    app.state = await get('state');
  } catch (error) {
    root.replaceChildren(h('p', { class: 'boot' }, error.message));
    return;
  }
  root.replaceChildren(
    h('aside', { class: 'side' },
      h('a', { class: 'brand', href: '#/home' }, h('img', { src: '/icon.svg', alt: '', width: 34, height: 34 }), h('span', null, h('strong', null, 'لوحة تيرا'), h('small', null, 'تيرا ستور'))),
      menu, h('div', { class: 'side-foot' }, status, themeButton())),
    h('main', null, h('header', { class: 'top' }, heading, filters), view));
  root.className = 'app';
  const { google } = route().query;
  if (google) {
    if (google === 'ok') toast('جوجل اتربط. اختار الحسابات اللي تحت.');
    history.replaceState(null, '', '#/settings');
  }
  view.addEventListener('input', (event) => { if (event.target.closest('form, .entry')) typed = true; });
  window.addEventListener('hashchange', () => show());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  await poll();
  await show();
}

start();
