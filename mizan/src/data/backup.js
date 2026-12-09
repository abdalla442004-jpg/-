// Backup files: JSON wrapper, optional password encryption (WebCrypto), CSV export, download helper.

import { migrate, validateState } from '../core/schema.js';
import { TX_TYPES } from '../core/constants.js';

export const BACKUP_APP = 'mizan';
export const BACKUP_FORMAT = 1;
export const KDF_ITERATIONS = 210000;

const ERR = {
  notJson: 'الملف ليس ملف نسخة احتياطية صالحًا (JSON).',
  notMizan: 'هذا الملف ليس نسخة احتياطية من ميزان.',
  newer: 'هذه النسخة الاحتياطية من إصدار أحدث من التطبيق. حدّث التطبيق أولًا.',
  encrypted: 'النسخة مشفّرة. اكتب كلمة السر لفتحها.',
  badPassword: 'كلمة السر غير صحيحة',
  badEncrypted: 'الملف المشفّر تالف أو غير مكتمل.',
  noCrypto: 'التشفير غير مدعوم في هذا المتصفح. افتح التطبيق من اتصال آمن أو استخدم متصفحًا حديثًا.',
  noPassword: 'اكتب كلمة سر للتشفير.',
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------------------
// Plain backup
// ---------------------------------------------------------------------------

/** JSON text of the backup wrapper. `now` is an ISO timestamp (defaults to the current time). */
export function serializeBackup(state, now = new Date().toISOString()) {
  return JSON.stringify({
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    exportedAt: now,
    schemaVersion: state.schemaVersion,
    state,
  }, null, 2);
}

const looksLikeState = (o) => isObj(o) && isObj(o.settings) && Array.isArray(o.accounts) && Array.isArray(o.transactions);

/**
 * Parses a backup file. Accepts the wrapper, a raw state object, or (rejects with encrypted: true)
 * an encrypted wrapper. Always runs migrate() then validateState().
 * Returns { ok: true, state, warnings: string[] } or { ok: false, error, encrypted? }.
 */
export function parseBackup(text) {
  if (typeof text !== 'string') return { ok: false, error: ERR.notJson };
  let obj;
  try { obj = JSON.parse(text.replace(/^﻿/, '')); } catch { return { ok: false, error: ERR.notJson }; }
  if (!isObj(obj)) return { ok: false, error: ERR.notMizan };

  let raw;
  if (obj.app === BACKUP_APP) {
    if (obj.encrypted) return { ok: false, encrypted: true, error: ERR.encrypted };
    if (Number.isInteger(obj.format) && obj.format > BACKUP_FORMAT) return { ok: false, error: ERR.newer };
    if (!isObj(obj.state)) return { ok: false, error: ERR.notMizan };
    raw = obj.state;
  } else if (looksLikeState(obj)) {
    raw = obj;
  } else {
    return { ok: false, error: ERR.notMizan };
  }

  let state;
  try { state = migrate(raw); } catch (e) { return { ok: false, error: e.message || ERR.notMizan }; }
  const v = validateState(state);
  if (!v.ok) {
    const first = v.errors.slice(0, 3).map((e) => e.message).join('، ');
    return { ok: false, error: `النسخة الاحتياطية تالفة: ${first}` };
  }
  return { ok: true, state, warnings: v.warnings.map((w) => w.message) };
}

// ---------------------------------------------------------------------------
// Encryption: PBKDF2-SHA256 -> AES-GCM 256
// ---------------------------------------------------------------------------

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') throw new Error(ERR.noCrypto);
  return c;
}

async function deriveKey(c, password, salt, iterations, usage) {
  const material = await c.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return c.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/** Encrypts backup text with a password. Resolves with the JSON text of the encrypted wrapper. */
export async function encryptBackup(text, password) {
  if (!password) throw new Error(ERR.noPassword);
  const c = subtle();
  const salt = c.getRandomValues(new Uint8Array(16));
  const iv = c.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(c, password, salt, KDF_ITERATIONS, 'encrypt');
  const cipher = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return JSON.stringify({
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    encrypted: true,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_ITERATIONS },
    iv: toBase64(iv),
    salt: toBase64(salt),
    data: toBase64(cipher),
  });
}

/** Resolves { ok: true, text } or { ok: false, error } (wrong password, damaged or not encrypted). */
export async function decryptBackup(text, password) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^﻿/, '')); } catch { return { ok: false, error: ERR.notJson }; }
  if (!isObj(obj) || obj.app !== BACKUP_APP) return { ok: false, error: ERR.notMizan };
  if (!obj.encrypted) return { ok: false, error: ERR.badEncrypted };
  const iterations = obj.kdf?.iterations;
  if (obj.kdf?.name !== 'PBKDF2' || obj.kdf?.hash !== 'SHA-256' || !Number.isInteger(iterations)
    || iterations < 1000 || iterations > 5000000
    || typeof obj.iv !== 'string' || typeof obj.salt !== 'string' || typeof obj.data !== 'string') {
    return { ok: false, error: ERR.badEncrypted };
  }
  let c;
  try { c = subtle(); } catch (e) { return { ok: false, error: e.message }; }
  let iv; let salt; let data;
  try { iv = fromBase64(obj.iv); salt = fromBase64(obj.salt); data = fromBase64(obj.data); } catch { return { ok: false, error: ERR.badEncrypted }; }
  if (iv.length !== 12 || salt.length < 8 || data.length < 16) return { ok: false, error: ERR.badEncrypted };
  try {
    const key = await deriveKey(c, String(password ?? ''), salt, iterations, 'decrypt');
    const plain = await c.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return { ok: true, text: new TextDecoder().decode(plain) };
  } catch {
    return { ok: false, error: ERR.badPassword }; // AES-GCM authentication failed
  }
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

export const CSV_HEADERS = ['التاريخ', 'النوع', 'المبلغ', 'الحساب', 'إلى حساب', 'التصنيف', 'الاستثمار', 'الكمية', 'ملاحظة'];

/** Minor units -> "1250.50" (integer math, no float rounding). */
function poundsText(minor) {
  const n = Math.round(Number(minor) || 0);
  const abs = Math.abs(n);
  return `${n < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Escapes one CSV cell and neutralizes spreadsheet formulas (=, +, -, @, tab, CR at the start). */
export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function newestFirst(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ca = a.createdAt || ''; const cb = b.createdAt || '';
  if (ca !== cb) return ca < cb ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** CSV text (UTF-8 BOM, CRLF) of transactions, newest first. `txs` defaults to all transactions. */
export function transactionsToCSV(state, txs = state.transactions || []) {
  const names = (list) => new Map((list || []).map((x) => [x.id, x.name]));
  const accounts = names(state.accounts);
  const categories = names(state.categories);
  const holdings = names(state.holdings);
  const rows = [CSV_HEADERS.map(csvCell).join(',')];
  for (const t of [...txs].sort(newestFirst)) {
    rows.push([
      t.date,
      TX_TYPES[t.type]?.label || t.type,
      poundsText(t.amount),
      accounts.get(t.accountId) || '',
      t.type === 'transfer' ? accounts.get(t.toAccountId) || '' : '',
      t.categoryId ? categories.get(t.categoryId) || '' : '',
      t.holdingId ? holdings.get(t.holdingId) || '' : '',
      typeof t.quantity === 'number' ? String(t.quantity) : '',
      t.note || '',
    ].map(csvCell).join(','));
  }
  return `﻿${rows.join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** "mizan-backup-2026-12-09.json" (".enc.json" for encrypted backups). */
export function backupFileName(today, { encrypted = false } = {}) {
  return `mizan-backup-${today}${encrypted ? '.enc' : ''}.json`;
}

/** Triggers a browser download. Returns false outside a browser. */
export function downloadText(filename, text, mime = 'application/json') {
  const doc = globalThis.document;
  if (!doc || typeof Blob === 'undefined' || !globalThis.URL?.createObjectURL) return false;
  const url = URL.createObjectURL(new Blob([text], { type: mime.includes(';') ? mime : `${mime};charset=utf-8` }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  doc.body.appendChild(a);
  a.click();
  a.remove();
  const timer = setTimeout(() => URL.revokeObjectURL(url), 10000);
  if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
  return true;
}
