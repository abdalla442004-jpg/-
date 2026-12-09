// Boot sequence: cached theme -> storage -> store -> app. Also the global error panel and service worker.
import { h } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { toast } from './ui/components/toast.js';
import { startApp } from './ui/app.js';
import { APP_NAME, APP_VERSION } from './core/constants.js';
import { todayISO } from './core/dates.js';
import { uid as newUid } from './core/ids.js';
import { openStorage } from './data/storage.js';
import { openDbStorage } from './data/dbstorage.js';
import { createStore } from './state/store.js';
import { getDerived } from './domain/derive.js';
import { buildDemoState } from './data/demo.js';
import { serializeBackup, backupFileName } from './data/backup.js';
import { isClaudeHost, useCapability } from './claude/runtime.js';
import { startClaudeIntegration } from './claude/integration.js';
import { saveFile } from './ui/files.js';

// 1. Theme before anything else, to avoid a flash.
try {
  const cached = localStorage.getItem('mizan-theme');
  if (cached === 'light' || cached === 'dark') document.documentElement.dataset.theme = cached;
} catch { /* storage may be blocked */ }

let store = null;
let fatalPanel = null;
const claudeMode = isClaudeHost();

function actionButton(label, variant, onClick) {
  return h('button.btn.btn-md', { type: 'button', class: `btn-${variant}`, onClick }, label);
}

async function downloadBackup() {
  try {
    if (!store) return;
    const state = store.getState();
    const res = await saveFile({ filename: backupFileName(todayISO()), data: serializeBackup(state, new Date().toISOString()), mime: 'application/json' });
    if (!res.ok) toast(res.error, { type: 'danger' });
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
      h('p.fatal-text', claudeMode
        ? 'متقلقش، بياناتك محفوظة في حسابك. نزّل نسخة احتياطية للاطمئنان، وبعدها أعد تحميل الصفحة.'
        : 'متقلقش، بياناتك محفوظة على جهازك. نزّل نسخة احتياطية للاطمئنان، وبعدها أعد تحميل الصفحة.'),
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
  if (claudeMode) return; // sandboxed frame: no service workers
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  if (/dev\.html$/.test(location.pathname)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('sw registration failed', e));
  });
}

function showLoading(root) {
  root.replaceChildren(h('div.boot-loading', { role: 'status' },
    h('span.brand-mark', icon('scale', { size: 34 })),
    h('div.boot-spinner'),
    h('p.boot-loading-text', 'بنفتح بياناتك من حسابك في Claude…')));
}

function deviceId() {
  try {
    let id = localStorage.getItem('mizan-device');
    if (!id) { id = newUid('dev'); localStorage.setItem('mizan-device', id); }
    return id;
  } catch { return newUid('dev'); }
}

/** Claude mode: the user's db + id decide where data lives. -> { storage, db, uid } (db/uid null = local fallback). */
async function openClaudeStorage() {
  const [db, user] = await Promise.all([useCapability('db'), useCapability('user')]);
  let uid = null;
  try { uid = user && typeof user.id === 'function' ? await user.id() : null; } catch { uid = null; }
  if (db && uid) {
    try {
      return { storage: await openDbStorage({ db, uid, deviceId: deviceId() }), db, uid };
    } catch (e) { console.warn('db storage unavailable, using local storage', e); }
  }
  return { storage: await openStorage(), db: null, uid: null };
}

async function boot() {
  const root = document.getElementById('app');
  try {
    let storage;
    let db = null;
    let uid = null;
    if (claudeMode) {
      showLoading(root);
      ({ storage, db, uid } = await openClaudeStorage());
    } else {
      storage = await openStorage();
    }
    store = createStore({ storage });
    await store.init();
    const api = {
      store,
      version: APP_VERSION,
      claude: claudeMode,
      integration: null,
      navigate: null,
      loadDemo: () => store.dispatch({ type: 'state/replace', state: buildDemoState({ today: todayISO() }) }),
      reset: () => store.dispatch({ type: 'state/reset' }),
    };
    window.__mizan = api;
    const app = startApp({ store, root, claude: { host: claudeMode, storage: storage.kind === 'claude' ? 'claude' : 'local' } });
    api.navigate = app.navigate;
    if (claudeMode && db && uid) {
      api.integration = startClaudeIntegration({ store, db, uid, getDerivedFor: getDerived, today: () => todayISO(), toast });
    }
    const err = store.status().error;
    if (err) toast(String(err.message || err), { type: 'warning', duration: 0 });
    Promise.resolve(storage.requestPersistence && storage.requestPersistence()).catch(() => {});
    registerServiceWorker();
  } catch (e) {
    showBootError(root, e);
  }
}

boot();
