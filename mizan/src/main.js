// Boot sequence: cached theme -> storage -> store -> app. Also the global error panel and service worker.
import { h } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { toast } from './ui/components/toast.js';
import { startApp } from './ui/app.js';
import { APP_NAME, APP_VERSION } from './core/constants.js';
import { todayISO } from './core/dates.js';
import { openStorage } from './data/storage.js';
import { createStore } from './state/store.js';
import { buildDemoState } from './data/demo.js';
import { serializeBackup, backupFileName, downloadText } from './data/backup.js';

// 1. Theme before anything else, to avoid a flash.
try {
  const cached = localStorage.getItem('mizan-theme');
  if (cached === 'light' || cached === 'dark') document.documentElement.dataset.theme = cached;
} catch { /* storage may be blocked */ }

let store = null;
let fatalPanel = null;

function actionButton(label, variant, onClick) {
  return h('button.btn.btn-md', { type: 'button', class: `btn-${variant}`, onClick }, label);
}

function downloadBackup() {
  try {
    if (!store) return;
    const state = store.getState();
    downloadText(backupFileName(todayISO()), serializeBackup(state, new Date().toISOString()));
  } catch (e) {
    console.error(e);
  }
}

function showFatal() {
  if (fatalPanel || !document.body) return;
  fatalPanel = h('div.fatal-panel', { role: 'alertdialog', ariaLabel: 'حصل خطأ غير متوقع' },
    h('div.fatal-card',
      h('span.fatal-icon', icon('alert', { size: 28 })),
      h('h2.fatal-title', 'حصل خطأ غير متوقع'),
      h('p.fatal-text', 'متقلقش، بياناتك محفوظة على جهازك. نزّل نسخة احتياطية للاطمئنان، وبعدها أعد تحميل الصفحة.'),
      h('div.fatal-actions',
        store ? actionButton('تنزيل نسخة احتياطية', 'secondary', downloadBackup) : null,
        actionButton('إعادة تحميل', 'primary', () => location.reload()))));
  document.body.appendChild(fatalPanel);
}

const IGNORED = /ResizeObserver loop/i;
window.addEventListener('error', (e) => {
  if (e && IGNORED.test(String(e.message))) return;
  // Resource load failures (images, fonts) arrive here without an error object: not fatal.
  if (e && !e.error && !e.message) return;
  showFatal();
});
window.addEventListener('unhandledrejection', () => showFatal());

function showBootError(root, err) {
  console.error(err);
  root.replaceChildren(h('div.boot-error',
    h('div.fatal-card',
      h('span.fatal-icon', icon('alert', { size: 28 })),
      h('h1.fatal-title', `تعذّر تشغيل ${APP_NAME}`),
      h('p.fatal-text', 'حصلت مشكلة وإحنا بنحمّل التطبيق. بياناتك لسه على جهازك، جرّب تحاول تاني.'),
      h('div.fatal-actions', actionButton('إعادة المحاولة', 'primary', () => location.reload())))));
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  if (/dev\.html$/.test(location.pathname)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('sw registration failed', e));
  });
}

async function boot() {
  const root = document.getElementById('app');
  try {
    const storage = await openStorage();
    store = createStore({ storage });
    await store.init();
    startApp({ store, root });
    const err = store.status().error;
    if (err) toast(String(err.message || err), { type: 'warning', duration: 0 });
    Promise.resolve(storage.requestPersistence && storage.requestPersistence()).catch(() => {});
    window.__mizan = {
      store,
      version: APP_VERSION,
      loadDemo: () => store.dispatch({ type: 'state/replace', state: buildDemoState({ today: todayISO() }) }),
      reset: () => store.dispatch({ type: 'state/reset' }),
    };
    registerServiceWorker();
  } catch (e) {
    showBootError(root, e);
  }
}

boot();
