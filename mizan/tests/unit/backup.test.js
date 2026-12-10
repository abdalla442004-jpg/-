import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import {
  serializeBackup, parseBackup, encryptBackup, decryptBackup, transactionsToCSV, csvCell, backupFileName,
  downloadText, KDF_ITERATIONS, CSV_HEADERS, MAX_BACKUP_BYTES, backupSizeError,
} from '../../src/data/backup.js';
import { createEmptyState } from '../../src/core/schema.js';

const NOW = '2026-12-09T10:00:00.000Z';

function sampleState() {
  const f = fixture();
  const bank = f.account({ name: 'حساب جاري', type: 'bank', openingBalance: egp(1000) });
  f.tx({ type: 'income', amount: egp(500), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-01', note: 'راتب' });
  return f.state;
}

test('serializeBackup wraps the state; parseBackup round-trips it', () => {
  const state = sampleState();
  const text = serializeBackup(state, NOW);
  const wrapper = JSON.parse(text);
  assert.equal(wrapper.app, 'mizan');
  assert.equal(wrapper.format, 1);
  assert.equal(wrapper.exportedAt, NOW);
  assert.equal(wrapper.schemaVersion, state.schemaVersion);
  const r = parseBackup(text);
  assert.equal(r.ok, true);
  assert.deepEqual(r.state.accounts, state.accounts);
  assert.deepEqual(r.state.transactions, state.transactions);
  assert.ok(Array.isArray(r.warnings));
});

test('parseBackup accepts a raw state, a BOM and migrates partial states', () => {
  const state = sampleState();
  assert.equal(parseBackup(JSON.stringify(state)).ok, true);
  assert.equal(parseBackup(`﻿${serializeBackup(state, NOW)}`).ok, true);
  const partial = { schemaVersion: 1, settings: {}, accounts: state.accounts, transactions: state.transactions };
  const r = parseBackup(JSON.stringify({ app: 'mizan', format: 1, state: partial }));
  assert.equal(r.ok, true);
  assert.ok(r.state.categories.length > 5, 'system categories were restored by migrate');
  assert.deepEqual(r.state.holdings, []);
});

test('parseBackup rejects non-Mizan, broken and invalid input with Arabic errors', () => {
  const arabic = /[؀-ۿ]/;
  for (const bad of ['', 'not json', '[]', '42', 'null', '{"hello":"world"}', '{"app":"other","state":{}}', '{"app":"mizan"}']) {
    const r = parseBackup(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, arabic);
  }
  assert.equal(parseBackup(undefined).ok, false);
  const newer = parseBackup(JSON.stringify({ app: 'mizan', format: 99, state: sampleState() }));
  assert.equal(newer.ok, false);
  const futureSchema = { ...sampleState(), schemaVersion: 99 };
  assert.equal(parseBackup(serializeBackup(futureSchema, NOW)).ok, false);
  // structurally a state but referencing a missing account: validateState rejects it
  const broken = sampleState();
  broken.transactions[0].accountId = 'ghost';
  const r = parseBackup(serializeBackup(broken, NOW));
  assert.equal(r.ok, false);
  assert.match(r.error, arabic);
});

test('encrypted wrapper has the documented shape and parseBackup flags it as encrypted', async () => {
  const plain = serializeBackup(sampleState(), NOW);
  const enc = await encryptBackup(plain, 'سر سري 123');
  const w = JSON.parse(enc);
  assert.equal(w.app, 'mizan');
  assert.equal(w.format, 1);
  assert.equal(w.encrypted, true);
  assert.deepEqual(w.kdf, { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 });
  assert.equal(KDF_ITERATIONS, 600000);
  assert.equal(Buffer.from(w.salt, 'base64').length, 16);
  assert.equal(Buffer.from(w.iv, 'base64').length, 12);
  assert.ok(Buffer.from(w.data, 'base64').length > plain.length, 'ciphertext + GCM tag');
  assert.ok(!enc.includes('راتب'), 'no plaintext leaks');
  const r = parseBackup(enc);
  assert.equal(r.ok, false);
  assert.equal(r.encrypted, true);
});

test('encrypt/decrypt round trip, random salt and iv, wrong password and tampering', async () => {
  const plain = serializeBackup(sampleState(), NOW);
  const a = await encryptBackup(plain, 'correct horse');
  const b = await encryptBackup(plain, 'correct horse');
  assert.notEqual(JSON.parse(a).salt, JSON.parse(b).salt);
  assert.notEqual(JSON.parse(a).iv, JSON.parse(b).iv);
  assert.notEqual(JSON.parse(a).data, JSON.parse(b).data);

  const ok = await decryptBackup(a, 'correct horse');
  assert.deepEqual(ok, { ok: true, text: plain });
  assert.equal(parseBackup(ok.text).ok, true);

  assert.deepEqual(await decryptBackup(a, 'wrong'), { ok: false, error: 'كلمة السر غير صحيحة' });
  assert.deepEqual(await decryptBackup(a, ''), { ok: false, error: 'كلمة السر غير صحيحة' });

  const w = JSON.parse(a);
  const data = Buffer.from(w.data, 'base64');
  data[0] ^= 1;
  const tampered = JSON.stringify({ ...w, data: data.toString('base64') });
  assert.equal((await decryptBackup(tampered, 'correct horse')).ok, false);

  assert.equal((await decryptBackup('nope', 'x')).ok, false);
  assert.equal((await decryptBackup(plain, 'x')).ok, false, 'not encrypted');
  assert.equal((await decryptBackup(JSON.stringify({ ...w, iv: 'AA==' }), 'correct horse')).ok, false);
  assert.equal((await decryptBackup(JSON.stringify({ ...w, kdf: { ...w.kdf, iterations: 1e9 } }), 'correct horse')).ok, false);
  await assert.rejects(() => encryptBackup(plain, ''), /كلمة سر/);
});

test('large backups encrypt and decrypt (chunked base64)', async () => {
  const big = 'x'.repeat(300000) + 'ميزان';
  const r = await decryptBackup(await encryptBackup(big, 'password1'), 'password1');
  assert.equal(r.ok, true);
  assert.equal(r.text, big);
});

// ---- CSV ------------------------------------------------------------------

test('CSV: BOM, Arabic headers, pounds with 2 decimals, names not ids, Arabic type labels, newest first', () => {
  const f = fixture();
  const bank = f.account({ name: 'بنك مصر', type: 'bank', openingBalance: egp(10000) });
  const cash = f.account({ name: 'كاش', type: 'cash' });
  const fund = f.holding({ name: 'صندوق السيولة', assetClass: 'money_market', price: 2500 });
  f.tx({ type: 'expense', amount: 12345, accountId: cash.id, categoryId: 'exp_food', date: '2026-12-01', note: 'سوبر ماركت' });
  f.tx({ type: 'income', amount: egp(28000), accountId: bank.id, categoryId: 'inc_salary', date: '2026-12-05', note: 'راتب' });
  f.tx({ type: 'transfer', amount: egp(500), accountId: bank.id, toAccountId: cash.id, date: '2026-12-05', note: 'سحب' });
  f.tx({ type: 'buy', amount: egp(1000), accountId: bank.id, holdingId: fund.id, quantity: 40.5, date: '2026-11-20' });
  const csv = transactionsToCSV(f.state);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.pop(), '', 'ends with a newline');
  assert.equal(lines[0], 'التاريخ,النوع,المبلغ,العملة,الحساب,إلى حساب,المبلغ المستلم,التصنيف,الاستثمار,الكمية,ملاحظة');
  assert.equal(lines[0], CSV_HEADERS.join(','));
  assert.equal(lines.length, 5);
  // same date: later created first; a same-currency transfer has no received amount
  assert.equal(lines[1], '2026-12-05,تحويل بين حساباتي,500.00,EGP,بنك مصر,كاش,,,,,سحب');
  assert.equal(lines[2], '2026-12-05,دخل,28000.00,EGP,بنك مصر,,,راتب,,,راتب');
  assert.equal(lines[3], '2026-12-01,مصروف,123.45,EGP,كاش,,,أكل وبقالة,,,سوبر ماركت');
  assert.equal(lines[4], '2026-11-20,شراء استثمار,1000.00,EGP,بنك مصر,,,,صندوق السيولة,40.5,');
  assert.ok(!csv.includes('acc_') && !csv.includes('hld_') && !csv.includes('exp_food'));
});

test('CSV: the currency column is the account currency; a cross-currency transfer shows the amount received', () => {
  const f = fixture({ settings: { fxRates: sarRates() } });
  const bank = f.account({ name: 'بنك مصر', type: 'bank', currency: 'EGP', openingBalance: egp(10000) });
  const rajhi = f.account({ name: 'الراجحي (ريال)', type: 'bank', currency: 'SAR', openingBalance: sar(5000) });
  const legacy = f.account({ name: 'قديم', type: 'cash' });
  delete legacy.currency; // older data: the base currency
  f.tx({ type: 'income', amount: sar(8000), accountId: rajhi.id, categoryId: 'inc_salary', date: '2026-12-01', note: 'راتب' });
  f.tx({ type: 'transfer', amount: sar(1000), toAmount: egp(14250.75), accountId: rajhi.id, toAccountId: bank.id, date: '2026-12-02', note: 'تحويل لمصر' });
  f.tx({ type: 'transfer', amount: egp(1433), toAmount: sar(100), accountId: bank.id, toAccountId: rajhi.id, date: '2026-12-03' });
  f.tx({ type: 'expense', amount: 250, accountId: legacy.id, categoryId: 'exp_food', date: '2026-12-04' });
  const lines = transactionsToCSV(f.state).slice(1).split('\r\n');
  assert.equal(lines[1], '2026-12-04,مصروف,2.50,EGP,قديم,,,أكل وبقالة,,,');
  assert.equal(lines[2], '2026-12-03,تحويل بين حساباتي,1433.00,EGP,بنك مصر,الراجحي (ريال),100.00,,,,');
  assert.equal(lines[3], '2026-12-02,تحويل بين حساباتي,1000.00,SAR,الراجحي (ريال),بنك مصر,14250.75,,,,تحويل لمصر');
  assert.equal(lines[4], '2026-12-01,دخل,8000.00,SAR,الراجحي (ريال),,,راتب,,,راتب');
  // under an SAR base an account without a currency is in riyals
  f.state.settings.currency = 'SAR';
  assert.ok(transactionsToCSV(f.state).includes('2026-12-04,مصروف,2.50,SAR,قديم,'));
});

test('CSV: escaping of commas, quotes and newlines; small amounts; custom tx list; empty state', () => {
  const f = fixture();
  const a = f.account({ name: 'حساب, "خاص"', type: 'bank' });
  f.tx({ type: 'expense', amount: 5, accountId: a.id, categoryId: 'exp_food', date: '2026-12-01', note: 'سطر 1\nسطر 2, "اقتباس"' });
  f.tx({ type: 'expense', amount: 100, accountId: a.id, categoryId: 'exp_food', date: '2026-12-02', note: 'عادي' });
  const csv = transactionsToCSV(f.state);
  assert.ok(csv.includes('"حساب, ""خاص"""'));
  assert.ok(csv.includes('"سطر 1\nسطر 2, ""اقتباس"""'));
  assert.ok(csv.includes(',0.05,'));
  assert.ok(csv.includes(',1.00,'));
  const only = transactionsToCSV(f.state, [f.state.transactions[1]]);
  assert.equal(only.slice(1).split('\r\n').length, 3);
  const empty = transactionsToCSV(createEmptyState());
  assert.equal(empty.slice(1).split('\r\n').filter(Boolean).length, 1, 'header only');
});

test('CSV: formula injection is neutralized in every text cell', () => {
  const f = fixture();
  const a = f.account({ name: '=HYPERLINK("http://evil")', type: 'bank' });
  const fund = f.holding({ name: '@SUM(A1)', assetClass: 'other' });
  f.tx({ type: 'expense', amount: 100, accountId: a.id, categoryId: 'exp_food', date: '2026-12-01', note: '=1+1' });
  f.tx({ type: 'expense', amount: 100, accountId: a.id, categoryId: 'exp_food', date: '2026-12-02', note: '+cmd|calc' });
  f.tx({ type: 'expense', amount: 100, accountId: a.id, categoryId: 'exp_food', date: '2026-12-03', note: '-2+3' });
  f.tx({ type: 'profit', amount: 100, accountId: a.id, holdingId: fund.id, date: '2026-12-04', note: '@cmd' });
  f.tx({ type: 'expense', amount: 100, accountId: a.id, categoryId: 'exp_food', date: '2026-12-05', note: 'ok = fine' });
  const rows = transactionsToCSV(f.state).slice(1).split('\r\n');
  const body = rows.join('\n');
  assert.ok(body.includes(`,'=1+1`));
  assert.ok(body.includes(`,'+cmd|calc`));
  assert.ok(body.includes(`,'-2+3`));
  assert.ok(body.includes(`,'@cmd`));
  assert.ok(body.includes(`'@SUM(A1)`));
  assert.ok(body.includes(`"'=HYPERLINK(""http://evil"")"`));
  assert.ok(body.includes(',ok = fine'), 'only leading characters matter');
  assert.equal(csvCell('=x'), "'=x");
  assert.equal(csvCell('\t=x'), "'\t=x");
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(12), '12');
  assert.equal(csvCell('a,b'), '"a,b"');
});

test('backupFileName and downloadText', () => {
  assert.equal(backupFileName('2026-12-09'), 'mizan-backup-2026-12-09.json');
  assert.equal(backupFileName('2026-12-09', { encrypted: true }), 'mizan-backup-2026-12-09.enc.json');
  assert.equal(downloadText('x.json', '{}'), false, 'no browser in Node');
});

test('downloadText builds an anchor download in a browser-like environment', () => {
  const g = globalThis;
  const saved = { document: g.document };
  const clicks = [];
  const anchor = { style: {}, click() { clicks.push({ href: this.href, download: this.download }); }, remove() {} };
  g.document = { createElement: () => anchor, body: { appendChild() {} } };
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let blob;
  URL.createObjectURL = (b) => { blob = b; return 'blob:fake'; };
  URL.revokeObjectURL = () => {};
  try {
    assert.equal(downloadText('a.csv', 'x', 'text/csv'), true);
    assert.deepEqual(clicks, [{ href: 'blob:fake', download: 'a.csv' }]);
    assert.equal(blob.type, 'text/csv;charset=utf-8');
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    if (saved.document === undefined) delete g.document; else g.document = saved.document;
  }
});

// ---- F15: encryption hardening ---------------------------------------------

test('F15: new files use 600000 PBKDF2 iterations, a password length floor and a pwNorm flag', async () => {
  const plain = serializeBackup(sampleState(), NOW);
  await assert.rejects(() => encryptBackup(plain, 'short'), /8 حروف/);
  const w = JSON.parse(await encryptBackup(plain, 'password1'));
  assert.equal(w.kdf.iterations, 600000);
  assert.equal(w.pwNorm, 1);
});

test('F15: the same password typed with Arabic-Indic digits or compatibility forms decrypts', async () => {
  const plain = serializeBackup(sampleState(), NOW);
  const enc = await encryptBackup(plain, 'كلمة سر 123456');
  assert.equal((await decryptBackup(enc, 'كلمة سر ١٢٣٤٥٦')).ok, true);
  assert.equal((await decryptBackup(enc, 'كلمة سر ۱۲۳۴۵۶')).ok, true);
  const enc2 = await encryptBackup(plain, 'ｐａｓｓｗｏｒｄ1'); // full-width letters
  assert.equal((await decryptBackup(enc2, 'password١')).ok, true);
  assert.equal((await decryptBackup(enc, 'كلمة سر 123457')).ok, false);
});

test('F15: the header is authenticated (changing kdf, flags, iv or salt breaks decryption)', async () => {
  const plain = serializeBackup(sampleState(), NOW);
  const w = JSON.parse(await encryptBackup(plain, 'password1'));
  assert.equal((await decryptBackup(JSON.stringify(w), 'password1')).ok, true);
  // lowering the count changes the derived key anyway; the flag change is what only the AAD can catch
  assert.equal((await decryptBackup(JSON.stringify({ ...w, format: 1, extra: 1 }), 'password1')).ok, true, 'unknown extra fields are not covered');
  const { pwNorm, ...legacyShape } = w;
  void pwNorm;
  assert.equal((await decryptBackup(JSON.stringify(legacyShape), 'password1')).ok, false, 'dropping pwNorm fails');
});

test('F15: files written by the previous format (210000 iterations, no pwNorm, no AAD) still open', async () => {
  const c = globalThis.crypto;
  const plain = serializeBackup(sampleState(), NOW);
  const salt = c.getRandomValues(new Uint8Array(16));
  const iv = c.getRandomValues(new Uint8Array(12));
  const material = await c.subtle.importKey('raw', new TextEncoder().encode('old pass'), 'PBKDF2', false, ['deriveKey']);
  const key = await c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210000 }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = Buffer.from(await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
  const legacy = JSON.stringify({
    app: 'mizan', format: 1, encrypted: true, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 210000 },
    iv: Buffer.from(iv).toString('base64'), salt: Buffer.from(salt).toString('base64'), data: data.toString('base64'),
  });
  assert.deepEqual(await decryptBackup(legacy, 'old pass'), { ok: true, text: plain });
});

test('F15: iteration counts above 2,000,000 are refused without deriving a key', async () => {
  const w = JSON.parse(await encryptBackup(serializeBackup(sampleState(), NOW), 'password1'));
  const t0 = Date.now();
  const r = await decryptBackup(JSON.stringify({ ...w, kdf: { ...w.kdf, iterations: 2000001 } }), 'password1');
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 < 500);
});

test('parseBackup repairs out-of-range values (an oversized price or budget) and says so in the warnings', () => {
  const s = createEmptyState({ now: '2026-12-09T09:00:00.000Z' });
  s.holdings.push({ id: 'h1', name: 'صندوق', assetClass: 'equity_fund', openingQuantity: 1, openingCost: 100, openingDate: '2026-01-01', price: 2e13, prices: [] });
  s.budgets = { default: { exp_food: 9e15 } };
  const r = parseBackup(serializeBackup(s));
  assert.equal(r.ok, true);
  assert.equal(r.state.holdings[0].price, 0);
  assert.deepEqual(r.state.budgets.default, {});
  assert.ok(r.warnings.some((w) => /سعر استثمار/.test(w)));
  assert.ok(r.warnings.some((w) => /ميزانية/.test(w)));
});

test('a backup text over MAX_BACKUP_BYTES is refused unparsed with the usual "not a Mizan backup" error', () => {
  assert.equal(MAX_BACKUP_BYTES, 20 * 1024 * 1024);
  const notMizan = parseBackup('{}').error;
  assert.match(notMizan, /[؀-ۿ]/);
  // a valid backup padded with whitespace (still valid JSON) past the limit: refused before JSON.parse
  const text = serializeBackup(sampleState(), NOW);
  const padded = text + ' '.repeat(MAX_BACKUP_BYTES - text.length + 1);
  assert.equal(padded.length, MAX_BACKUP_BYTES + 1);
  const r = parseBackup(padded);
  assert.equal(r.ok, false);
  assert.equal(r.error, notMizan);
  // at the limit it is read as usual
  assert.equal(parseBackup(padded.slice(0, MAX_BACKUP_BYTES)).ok, true);
  // the same error for callers that only know the file size
  assert.equal(backupSizeError(MAX_BACKUP_BYTES + 1), notMizan);
  assert.equal(backupSizeError(MAX_BACKUP_BYTES), null);
  assert.equal(backupSizeError(0), null);
  assert.equal(backupSizeError(undefined), null);
});
