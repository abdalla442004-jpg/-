// Backup files: JSON wrapper, optional password encryption (WebCrypto), CSV export, download helper.

import { loadableState } from '../core/schema.js';
import { TX_TYPES } from '../core/constants.js';
import { currencyInfo } from '../core/currencies.js';
import { itemCurrency } from '../core/fx.js';

export const BACKUP_APP = 'mizan';
export const BACKUP_FORMAT = 1;
export const KDF_ITERATIONS = 600000; // OWASP guidance for PBKDF2-HMAC-SHA256 (files store their own count)
export const MIN_PASSWORD_LENGTH = 8;
/**
 * The largest backup Mizan reads, in bytes (the import screen has the same limit). A bigger file is refused with the
 * usual "not a Mizan backup" error before it is read or parsed: no backup of a personal ledger comes near it, and a
 * wrong file picked by mistake must not freeze the page (or run it out of memory) in file.text() and JSON.parse.
 */
export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const MAX_KDF_ITERATIONS = 2000000; // a hostile file must not be able to stall decryption

const ERR = {
  notJson: 'الملف ليس ملف نسخة احتياطية صالحًا (JSON).',
  notMizan: 'هذا الملف ليس نسخة احتياطية من ميزان.',
  newer: 'هذه النسخة الاحتياطية من إصدار أحدث من التطبيق. حدّث التطبيق أولًا.',
  encrypted: 'النسخة مشفّرة. اكتب كلمة السر لفتحها.',
  badPassword: 'كلمة السر غير صحيحة',
  badEncrypted: 'الملف المشفّر تالف أو غير مكتمل.',
  noCrypto: 'التشفير غير مدعوم في هذا المتصفح. افتح التطبيق من اتصال آمن أو استخدم متصفحًا حديثًا.',
  noPassword: 'اكتب كلمة سر للتشفير.',
  shortPassword: 'كلمة السر لازم تكون 8 حروف على الأقل.',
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
 * parseBackup's error for a file of `bytes` bytes when it is over MAX_BACKUP_BYTES, else null: callers that know the
 * size of a file (File.size) refuse it with the same error before reading it.
 */
export function backupSizeError(bytes) {
  return Number(bytes) > MAX_BACKUP_BYTES ? ERR.notMizan : null;
}

/**
 * Parses a backup file. Accepts the wrapper, a raw state object, or (rejects with encrypted: true)
 * an encrypted wrapper. Always runs migrate(), validateState() and the repair of out-of-range values (schema
 * loadableState: what was repaired is listed in the warnings, like state/replace does on import). A text longer
 * than MAX_BACKUP_BYTES is refused unparsed (each UTF-16 unit is at least one byte of the file).
 * Returns { ok: true, state, warnings: string[] } or { ok: false, error, encrypted? }.
 */
export function parseBackup(text) {
  if (typeof text !== 'string') return { ok: false, error: ERR.notJson };
  if (text.length > MAX_BACKUP_BYTES) return { ok: false, error: ERR.notMizan };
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

  let loaded;
  try { loaded = loadableState(raw); } catch (e) { return { ok: false, error: e.message || ERR.notMizan }; }
  if (!loaded.state || loaded.errors.length) {
    const first = loaded.errors.slice(0, 3).map((e) => e.message).join('، ');
    return { ok: false, error: `النسخة الاحتياطية تالفة: ${first}` };
  }
  const repaired = [...new Set(loaded.fixes.map((f) => f.message))];
  return { ok: true, state: loaded.state, warnings: [...repaired, ...loaded.warnings.map((w) => w.message)] };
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

const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

/** Same password typed with different keyboards/digit sets: NFKC + Arabic-Indic and Persian digits to ASCII. */
function normalizePassword(password) {
  return String(password).normalize('NFKC').replace(/[٠-٩۰-۹]/g, (d) => DIGITS[d]);
}

/** Header bound to the ciphertext as AES-GCM additional data (files with pwNorm: 1), in a fixed key order. */
function headerAad(h) {
  return new TextEncoder().encode(JSON.stringify({
    app: h.app,
    format: h.format,
    encrypted: true,
    kdf: { name: h.kdf.name, hash: h.kdf.hash, iterations: h.kdf.iterations },
    pwNorm: 1,
    iv: h.iv,
    salt: h.salt,
  }));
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
  if ([...String(password)].length < MIN_PASSWORD_LENGTH) throw new Error(ERR.shortPassword);
  const c = subtle();
  const salt = c.getRandomValues(new Uint8Array(16));
  const iv = c.getRandomValues(new Uint8Array(12));
  const header = {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    encrypted: true,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_ITERATIONS },
    pwNorm: 1, // password normalized and header authenticated (older files have neither)
    iv: toBase64(iv),
    salt: toBase64(salt),
  };
  const key = await deriveKey(c, normalizePassword(password), salt, KDF_ITERATIONS, 'encrypt');
  const cipher = new Uint8Array(await c.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: headerAad(header) }, key, new TextEncoder().encode(text),
  ));
  return JSON.stringify({ ...header, data: toBase64(cipher) });
}

/** Resolves { ok: true, text } or { ok: false, error } (wrong password, damaged or not encrypted). */
export async function decryptBackup(text, password) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^﻿/, '')); } catch { return { ok: false, error: ERR.notJson }; }
  if (!isObj(obj) || obj.app !== BACKUP_APP) return { ok: false, error: ERR.notMizan };
  if (!obj.encrypted) return { ok: false, error: ERR.badEncrypted };
  const iterations = obj.kdf?.iterations;
  if (obj.kdf?.name !== 'PBKDF2' || obj.kdf?.hash !== 'SHA-256' || !Number.isInteger(iterations)
    || iterations < 1000 || iterations > MAX_KDF_ITERATIONS
    || typeof obj.iv !== 'string' || typeof obj.salt !== 'string' || typeof obj.data !== 'string') {
    return { ok: false, error: ERR.badEncrypted };
  }
  let c;
  try { c = subtle(); } catch (e) { return { ok: false, error: e.message }; }
  let iv; let salt; let data;
  try { iv = fromBase64(obj.iv); salt = fromBase64(obj.salt); data = fromBase64(obj.data); } catch { return { ok: false, error: ERR.badEncrypted }; }
  if (iv.length !== 12 || salt.length < 8 || data.length < 16) return { ok: false, error: ERR.badEncrypted };
  try {
    const modern = obj.pwNorm === 1;
    const pw = String(password ?? '');
    const key = await deriveKey(c, modern ? normalizePassword(pw) : pw, salt, iterations, 'decrypt');
    const params = modern ? { name: 'AES-GCM', iv, additionalData: headerAad(obj) } : { name: 'AES-GCM', iv };
    const plain = await c.subtle.decrypt(params, key, data);
    return { ok: true, text: new TextDecoder().decode(plain) };
  } catch {
    return { ok: false, error: ERR.badPassword }; // AES-GCM authentication failed
  }
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

/**
 * SPEC §13.6: "العملة" is the code of the transaction's account currency (the currency of المبلغ); "المبلغ المستلم"
 * is a transfer's toAmount (in the currency of إلى حساب), empty otherwise.
 */
export const CSV_HEADERS = ['التاريخ', 'النوع', 'المبلغ', 'العملة', 'الحساب', 'إلى حساب', 'المبلغ المستلم', 'التصنيف', 'الاستثمار', 'الكمية', 'ملاحظة'];

/** Minor units -> "1250.50" (integer math, no float rounding); `decimals` = minor digits of the currency. */
function poundsText(minor, decimals = 2) {
  const n = Math.round(Number(minor) || 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (!(decimals > 0)) return `${sign}${abs}`;
  const unit = 10 ** decimals;
  return `${sign}${Math.floor(abs / unit)}.${String(abs % unit).padStart(decimals, '0')}`;
}

const decimalsOf = (code) => currencyInfo(code)?.decimals ?? 2;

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
  // an account without a currency (or an unknown account) is in the base currency
  const accountById = new Map((state.accounts || []).map((a) => [a.id, a]));
  const currencyOf = (id) => itemCurrency(accountById.get(id) || {}, state.settings);
  const rows = [CSV_HEADERS.map(csvCell).join(',')];
  for (const t of [...txs].sort(newestFirst)) {
    const cur = currencyOf(t.accountId);
    const received = t.type === 'transfer' && t.toAmount != null
      ? poundsText(t.toAmount, decimalsOf(currencyOf(t.toAccountId))) : '';
    rows.push([
      t.date,
      TX_TYPES[t.type]?.label || t.type,
      poundsText(t.amount, decimalsOf(cur)),
      cur,
      accounts.get(t.accountId) || '',
      t.type === 'transfer' ? accounts.get(t.toAccountId) || '' : '',
      received,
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
