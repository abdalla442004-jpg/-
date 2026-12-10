// Optional "linked data file" (File System Access API, Chrome/Edge on desktop).
// The user picks a JSON file once; every save can then also be written to it (e.g. a folder
// synced by OneDrive or Google Drive). The file handle is kept in IndexedDB.
// Everything degrades gracefully: when unsupported, functions report it instead of throwing.
// Imports cleanly in Node.

import { openIdb, idbRun } from './storage.js';
import { backupSizeError, parseBackup } from './backup.js';

const DB_NAME = 'mizan-filelink';
const STORE = 'handles';
const KEY = 'datafile';
const FILE_TYPES = [{ description: 'ملف بيانات ميزان', accept: { 'application/json': ['.json'] } }];

const MSG_UNSUPPORTED = 'متصفحك لا يدعم ربط ملف على الجهاز. استخدم كروم أو إيدج على الكمبيوتر، أو اعتمد على النسخ الاحتياطي اليدوي.';
const MSG_NO_LINK = 'لا يوجد ملف مربوط.';
const MSG_DENIED = 'لم تُمنح صلاحية الكتابة على الملف المربوط.';
const MSG_WRITE = 'تعذّرت الكتابة على الملف المربوط.';
const MSG_EXISTING = 'الملف اللي اخترته فيه بيانات. لو ربطناه هنكتب فوقها. اختار تحميل البيانات منه أو الكتابة فوقه.';
const MSG_BAD_TEXT = 'النص المطلوب كتابته مش نسخة احتياطية صالحة، فمكتبناش حاجة في الملف.';

let cachedHandle = null;
let pendingHandle = null; // picked file that already has content: linked only after the user decides
let writeQueue = Promise.resolve(); // writes are serialized so two writables never overlap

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

/**
 * Asks the user to pick (or create) the data file. Resolves { ok, name } or { ok: false, error, cancelled? }.
 * If the picked file already has content it is NOT linked (the next save would overwrite it unread):
 * resolves { ok: false, needsDecision: true, name, mtime, existing: state | null, encrypted?, error } instead.
 * The UI then either loads `existing` (state/replace, which takes its own safety backup) and/or calls
 * confirmLinkDataFile() to link the file (and overwrite it), or cancelPendingLink().
 * A file over MAX_BACKUP_BYTES (backup.js) is neither read nor linked: { ok: false, error } with parseBackup's error.
 */
export async function linkDataFile() {
  if (!fileLinkSupported()) return { ok: false, error: MSG_UNSUPPORTED };
  let handle;
  try {
    handle = await g('showSaveFilePicker')({ suggestedName: 'mizan-data.json', types: FILE_TYPES });
  } catch (e) {
    if (isAbort(e)) return { ok: false, cancelled: true, error: 'تم إلغاء اختيار الملف.' };
    return { ok: false, error: 'تعذّر ربط الملف.' };
  }
  try {
    const file = typeof handle.getFile === 'function' ? await handle.getFile() : null;
    if (file && file.size > 0) {
      const tooLarge = backupSizeError(file.size);
      if (tooLarge) {
        pendingHandle = null; // never overwritten by a link: it is not a Mizan file
        return { ok: false, error: tooLarge };
      }
      const text = await file.text();
      const parsed = parseBackup(text);
      pendingHandle = handle;
      return {
        ok: false,
        needsDecision: true,
        name: handle.name,
        mtime: Number.isFinite(file.lastModified) ? new Date(file.lastModified).toISOString() : null,
        existing: parsed.ok ? parsed.state : null,
        encrypted: !!parsed.encrypted,
        error: MSG_EXISTING,
      };
    }
  } catch { /* unreadable: fall through and treat it as a new file only when empty is certain */ return { ok: false, error: 'تعذّر قراءة الملف المختار.' }; }
  return finishLink(handle);
}

async function finishLink(handle) {
  try {
    await storeHandle(handle);
    cachedHandle = handle;
    pendingHandle = null;
    return { ok: true, name: handle.name };
  } catch { return { ok: false, error: 'تعذّر ربط الملف.' }; }
}

/** Links the file picked by the last linkDataFile() that reported needsDecision. */
export async function confirmLinkDataFile() {
  if (!pendingHandle) return { ok: false, error: MSG_NO_LINK };
  return finishLink(pendingHandle);
}

/** Drops the file picked by a linkDataFile() that reported needsDecision. */
export function cancelPendingLink() { pendingHandle = null; }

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

async function writeNow(text) {
  const handle = await getHandle();
  if (!handle) return { ok: false, error: MSG_NO_LINK };
  if ((await permissionOf(handle, false)) !== 'granted') {
    return { ok: false, needsPermission: true, error: MSG_DENIED };
  }
  let writable = null;
  try {
    writable = await handle.createWritable();
    await writable.write(text);
    await writable.close(); // the browser swaps the file atomically on close
    return { ok: true };
  } catch {
    // an unclosed writable keeps the swap file locked and makes later createWritable() calls fail
    try { if (writable && typeof writable.abort === 'function') await writable.abort(); } catch { /* ignore */ }
    return { ok: false, error: MSG_WRITE };
  }
}

/**
 * Writes the text to the linked file. Calls are serialized (the last call wins, in call order) and the
 * text must be valid JSON (a backup wrapper, plain or encrypted). Resolves { ok } or { ok: false, error, needsPermission? }.
 */
export async function writeLinkedFile(text) {
  if (!fileLinkSupported()) return { ok: false, error: MSG_UNSUPPORTED };
  try { JSON.parse(String(text).replace(/^﻿/, '')); } catch { return { ok: false, error: MSG_BAD_TEXT }; }
  const run = writeQueue.then(() => writeNow(text), () => writeNow(text));
  writeQueue = run.catch(() => {});
  return run;
}

/**
 * Lets the user pick a data file and returns its text; null when cancelled or unsupported. A file over
 * MAX_BACKUP_BYTES (backup.js) is not read: rejects with an Error whose message is parseBackup's error for it
 * (`tooLarge: true`), the error the text would have got from parseBackup.
 */
export async function openDataFile() {
  const picker = g('showOpenFilePicker');
  if (typeof picker !== 'function') return null;
  let file;
  try {
    const [handle] = await picker({ types: FILE_TYPES, multiple: false });
    if (!handle) return null;
    file = await handle.getFile();
  } catch { return null; }
  const tooLarge = file ? backupSizeError(file.size) : null;
  if (tooLarge) throw Object.assign(new Error(tooLarge), { tooLarge: true });
  try {
    return await file.text();
  } catch { return null; }
}
