// Optional "linked data file" (File System Access API, Chrome/Edge on desktop).
// The user picks a JSON file once; every save can then also be written to it (e.g. a folder
// synced by OneDrive or Google Drive). The file handle is kept in IndexedDB.
// Everything degrades gracefully: when unsupported, functions report it instead of throwing.
// Imports cleanly in Node.

import { openIdb, idbRun } from './storage.js';

const DB_NAME = 'mizan-filelink';
const STORE = 'handles';
const KEY = 'datafile';
const FILE_TYPES = [{ description: 'ملف بيانات ميزان', accept: { 'application/json': ['.json'] } }];

const MSG_UNSUPPORTED = 'متصفحك لا يدعم ربط ملف على الجهاز. استخدم كروم أو إيدج على الكمبيوتر، أو اعتمد على النسخ الاحتياطي اليدوي.';
const MSG_NO_LINK = 'لا يوجد ملف مربوط.';
const MSG_DENIED = 'لم تُمنح صلاحية الكتابة على الملف المربوط.';
const MSG_WRITE = 'تعذّرت الكتابة على الملف المربوط.';

let cachedHandle = null;

function g(key) {
  try { return globalThis[key]; } catch { return undefined; }
}

const isAbort = (e) => e && (e.name === 'AbortError' || e.name === 'NotAllowedError' && /abort|cancel/i.test(e.message || ''));

/** True when the File System Access API (save picker + IndexedDB for the handle) is available. */
export function fileLinkSupported() {
  return typeof g('showSaveFilePicker') === 'function' && typeof g('showOpenFilePicker') === 'function' && !!g('indexedDB');
}

function openDb() {
  return openIdb(g('indexedDB'), DB_NAME, 3000, (db) => {
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
  });
}

async function withDb(work) {
  const db = await openDb();
  try { return await work(db); } finally { try { db.close(); } catch { /* ignore */ } }
}

async function storeHandle(handle) {
  await withDb((db) => idbRun(db, [STORE], 'readwrite', (s) => s.put(handle, KEY)));
}

async function getHandle() {
  if (cachedHandle) return cachedHandle;
  if (!fileLinkSupported()) return null;
  try {
    cachedHandle = (await withDb((db) => idbRun(db, [STORE], 'readonly', (s) => s.get(KEY)))) || null;
  } catch { cachedHandle = null; }
  return cachedHandle;
}

async function permissionOf(handle, request) {
  if (!handle) return 'none';
  const mode = { mode: 'readwrite' };
  try {
    if (typeof handle.queryPermission !== 'function') return 'granted'; // older implementations
    let p = await handle.queryPermission(mode);
    if (p !== 'granted' && request && typeof handle.requestPermission === 'function') {
      p = await handle.requestPermission(mode);
    }
    return p;
  } catch { return 'denied'; }
}

/** Asks the user to pick (or create) the data file. Resolves { ok, name } or { ok: false, error, cancelled? }. */
export async function linkDataFile() {
  if (!fileLinkSupported()) return { ok: false, error: MSG_UNSUPPORTED };
  try {
    const handle = await g('showSaveFilePicker')({ suggestedName: 'mizan-data.json', types: FILE_TYPES });
    await storeHandle(handle);
    cachedHandle = handle;
    return { ok: true, name: handle.name };
  } catch (e) {
    if (isAbort(e)) return { ok: false, cancelled: true, error: 'تم إلغاء اختيار الملف.' };
    return { ok: false, error: 'تعذّر ربط الملف.' };
  }
}

/** Forgets the linked file (the file itself is not touched). */
export async function unlinkDataFile() {
  cachedHandle = null;
  if (!fileLinkSupported()) return;
  try { await withDb((db) => idbRun(db, [STORE], 'readwrite', (s) => s.delete(KEY))); } catch { /* ignore */ }
}

/** { linked, name, permission: 'granted'|'prompt'|'denied'|'none'|'unsupported' } (does not prompt). */
export async function linkedFileInfo() {
  if (!fileLinkSupported()) return { linked: false, name: '', permission: 'unsupported' };
  const handle = await getHandle();
  if (!handle) return { linked: false, name: '', permission: 'none' };
  return { linked: true, name: handle.name || '', permission: await permissionOf(handle, false) };
}

/** Re-requests write permission (must run from a user gesture). Resolves true when granted. */
export async function ensurePermission() {
  const handle = await getHandle();
  if (!handle) return false;
  return (await permissionOf(handle, true)) === 'granted';
}

/** Writes the text to the linked file. Resolves { ok } or { ok: false, error, needsPermission? }. */
export async function writeLinkedFile(text) {
  if (!fileLinkSupported()) return { ok: false, error: MSG_UNSUPPORTED };
  const handle = await getHandle();
  if (!handle) return { ok: false, error: MSG_NO_LINK };
  if ((await permissionOf(handle, false)) !== 'granted') {
    return { ok: false, needsPermission: true, error: MSG_DENIED };
  }
  try {
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close(); // the browser swaps the file atomically on close
    return { ok: true };
  } catch { return { ok: false, error: MSG_WRITE }; }
}

/** Lets the user pick a data file and returns its text; null when cancelled or unsupported. */
export async function openDataFile() {
  const picker = g('showOpenFilePicker');
  if (typeof picker !== 'function') return null;
  try {
    const [handle] = await picker({ types: FILE_TYPES, multiple: false });
    if (!handle) return null;
    return await (await handle.getFile()).text();
  } catch { return null; }
}
