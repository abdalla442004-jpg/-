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
import { isClaudeHost, requestCapability, claudeErrorMessage } from './claude/runtime.js';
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

/** True when the page runs inside a frame (Claude shows artifacts in one); a cross-origin parent counts as framed. */
function isFramed() {
  try { return window.top !== window.self; } catch { return true; }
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

const codeOf = (e) => (e && typeof e === 'object' && typeof e.code === 'string' && e.code ? e.code : null);

/**
 * Claude mode: the user's db + id decide where data lives.
 * -> { ok: true, storage, db, uid } | { ok: false, reason: 'absent'|'rejected'|'timeout'|'signed_out'|'setup', code }.
 * Never falls back to this browser's storage by itself: that only happens when the user chooses it (askStorageChoice).
 */
async function openClaudeStorage() {
  const [dbRes, userRes] = await Promise.all([requestCapability('db'), requestCapability('user')]);
  if (!dbRes.ok) return { ok: false, reason: dbRes.reason, code: dbRes.code };
  if (!userRes.ok) return { ok: false, reason: userRes.reason, code: userRes.code };
  let uid = null;
  try {
    uid = typeof userRes.value.id === 'function' ? await userRes.value.id() : null;
  } catch (e) {
    return { ok: false, reason: 'rejected', code: codeOf(e) };
  }
  if (uid === null || uid === undefined || uid === '') return { ok: false, reason: 'signed_out', code: 'unauthenticated' };
  try {
    return { ok: true, storage: await openDbStorage({ db: dbRes.value, uid, deviceId: deviceId() }), db: dbRes.value, uid };
  } catch (e) {
    console.warn('db storage unavailable', e);
    return { ok: false, reason: e && e.setup ? 'setup' : 'rejected', code: codeOf(e) };
  }
}

const MSG_CHOICE_TITLE = 'مقدرناش نفتح بياناتك من حسابك في Claude';
const MSG_CHOICE_LOCAL = 'تقدر تجرّب تاني، أو تكمّل على الجهاز ده بس: ساعتها بياناتك هتتحفظ في المتصفح ده ومش هتظهر في حسابك ولا على أجهزتك التانية.';
const MSG_CHOICE_RETRY = 'جرّب تاني';
const MSG_CHOICE_USE_LOCAL = 'كمّل على الجهاز ده بس';

function storageFailureText(res) {
  if (res.reason === 'timeout') return 'Claude مردّش في الوقت المتوقع. اتأكد من الاتصال وجرّب تاني.';
  if (res.reason === 'absent') return claudeErrorMessage('unavailable');
  if (res.reason === 'signed_out') return claudeErrorMessage('unauthenticated');
  if (res.reason === 'setup') return 'بيانات حسابك اللي وصلت من Claude ناقصة أو مش صالحة، فمقدرناش نفتح مخزن بياناتك.';
  return claudeErrorMessage(res.code);
}

/** The account storage could not be opened: say why and let the user retry or knowingly use this browser. -> 'retry' | 'local' */
function askStorageChoice(root, res) {
  return new Promise((resolve) => {
    const title = h('h1.fatal-title#boot-choice-title', { tabIndex: -1 }, MSG_CHOICE_TITLE);
    root.replaceChildren(h('div.boot-error.boot-choice', { attrs: { 'aria-labelledby': 'boot-choice-title' }, role: 'region' },
      h('div.fatal-card', null,
        h('span.fatal-icon', null, icon('alert', { size: 28 })),
        title,
        h('p.fatal-text.boot-choice-reason', null, storageFailureText(res)),
        h('p.fatal-text.boot-choice-note', null, MSG_CHOICE_LOCAL),
        h('div.fatal-actions', null,
          actionButton(MSG_CHOICE_RETRY, 'primary', () => resolve('retry')),
          actionButton(MSG_CHOICE_USE_LOCAL, 'secondary', () => resolve('local'))))));
    document.documentElement.dataset.ready = '1'; // the page is ready: it waits for the user's choice
    // Inside Claude's frame a focus call without a user gesture is refused (and logged as a permissions-policy
    // violation): move the focus there only after the user has interacted (the retry button), and always at top level.
    if (!isFramed() || (navigator.userActivation && navigator.userActivation.hasBeenActive)) title.focus({ preventScroll: true });
  });
}

async function boot() {
  const root = document.getElementById('app');
  try {
    let storage;
    let db = null;
    let uid = null;
    if (claudeMode) {
      for (;;) {
        showLoading(root);
        const res = await openClaudeStorage();
        if (res.ok) { ({ storage, db, uid } = res); break; }
        if ((await askStorageChoice(root, res)) === 'local') { storage = await openStorage(); break; }
      }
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
    // start-up notices (a load error, repaired data, recurring entries posted on their own) are shown by startApp
    Promise.resolve(storage.requestPersistence && storage.requestPersistence()).catch(() => {});
    registerServiceWorker();
  } catch (e) {
    showBootError(root, e);
  }
}

boot();
