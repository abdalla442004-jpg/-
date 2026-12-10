// docs/claude-guide.md tells Claude in a chat how to read the data and queue requests. These checks keep it in step
// with the code it describes: the storage layout (format 2), the inbox protocol and its limits, and the summary fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROFILE_FORMAT, ENTITY_DOCS } from '../../src/data/dbstorage.js';
import {
  INBOX_ACTIONS, INBOX_SETTINGS_KEYS, INBOX_LIMITS, INBOX_DAILY_LIMITS, INBOX_DESTRUCTIVE, INBOX_CLAIM_TTL_MS,
} from '../../src/claude/inbox.js';
import { zakatByCurrency, ZAKAT_RECORDS_MAX } from '../../src/claude/summary.js';

const guide = readFileSync(fileURLToPath(new URL('../../docs/claude-guide.md', import.meta.url)), 'utf8');
const section = (title) => {
  const start = guide.indexOf(title);
  assert.ok(start >= 0, `section ${title}`);
  const next = guide.indexOf('\n## ', start + title.length);
  return guide.slice(start, next < 0 ? undefined : next);
};

test('claude guide: describes storage format 2 (profile.docs -> lists/data/<id>), not the old layout', () => {
  assert.equal(PROFILE_FORMAT, 2);
  const raw = section('## 3. Read the raw documents');
  assert.match(raw, /format: 2/);
  assert.match(raw, /lists\/data\/<id>/);
  assert.match(raw, /profile\.docs\[part\]/);
  assert.match(raw, /Never list or read the `lists\/data` collection as a whole/);
  for (const name of ENTITY_DOCS) assert.ok(raw.includes(`\`${name}\``), `part ${name}`);
  assert.match(raw, /`budgets`/);
  assert.match(raw, /`tx:YYYY-MM`/);
  assert.doesNotMatch(guide, /lists\/tx/, 'the format-1 month collection is gone');
});

test('claude guide: the inbox protocol, whitelist and limits match the processor', () => {
  const inbox = section('## 4. Queue an action in the inbox');
  for (const type of INBOX_ACTIONS) assert.ok(inbox.includes(`\`${type}\``), `whitelist lists ${type}`);
  for (const key of INBOX_SETTINGS_KEYS) assert.ok(inbox.includes(`\`${key}\``), `settings key ${key}`);
  assert.match(inbox, new RegExp(`at most ${INBOX_LIMITS.maxRequestBytes / 1024} KB`));
  assert.match(inbox, new RegExp(`at most ${INBOX_LIMITS.maxTextLength} characters`));
  assert.match(inbox, new RegExp(`at most ${INBOX_LIMITS.maxListLength} items`));
  assert.match(inbox, new RegExp(`at most ${INBOX_DAILY_LIMITS.deletes} \`tx/delete\` requests are applied a day`));
  assert.match(inbox, new RegExp(`at most ${INBOX_DAILY_LIMITS.requests} requests of any kind are applied a day`));
  const backup = inbox.slice(inbox.indexOf("Before the\nday's first request"));
  for (const type of INBOX_DESTRUCTIVE) assert.ok(backup.includes(`\`${type}\``), `the backup sentence names ${type}`);
  assert.match(inbox, /"createdAt": "[^"]+",\s+\/\/ required/);
  assert.match(inbox, /Never edit, overwrite, reuse or delete a request that is no longer `pending`/);
  assert.match(inbox, /`tx\/delete` is `\{ "type": "tx\/delete", "payload": \{ "id": "<tx id>" \} \}`/);
  const result = section('## 5. Check the result');
  for (const s of ['pending', 'claimed', 'applied', 'rejected']) assert.ok(result.includes(`\`status: '${s}'\``), s);
  assert.match(result, /`appliedHash`/);
  assert.equal(INBOX_CLAIM_TTL_MS, 2 * 60 * 1000, 'the guide says a claim is taken over after about two minutes');
  assert.match(result, /after about two minutes/);
});

test('claude guide: no rule forbids what an example does (deleting a transaction)', () => {
  const never = section('## 6. What never to do');
  assert.doesNotMatch(never, /Never delete data/);
  assert.match(never, /Never delete anything except a transaction the user clearly asked you to delete and confirmed/);
  assert.match(guide, /queue one `tx\/delete` with its id/);
});

test('claude guide: the zakat summary fields include the per-currency ones', () => {
  const summary = section('## 2. Read the summary first');
  for (const key of Object.keys(zakatByCurrency({}))) assert.ok(summary.includes(key), `zakat.${key}`);
  // the nisab, its basis and the gold karat (settings.nisabGoldKarat) that summary.js writes
  for (const key of ['nisab', 'nisabBasis', 'nisabGoldKarat']) assert.ok(summary.includes(key), `zakat.${key}`);
  assert.match(summary, /`nisabGoldKarat` \(21 or\s+24\) is the karat of the 85 grams of gold the nisab is worth/);
  // a metal price sent from a chat: per gram without workmanship, and the 21K one is what the default nisab is valued from
  const inbox = section('## 4. Queue an action in the inbox');
  assert.match(inbox, /Metal prices are per gram without workmanship \(من غير مصنعية\)/);
  assert.match(inbox, /With `nisabGoldKarat` 21 \(the default\) the gold nisab is\s+valued from `gold21` \(with no `gold21`, from `gold24` × 21 \/ 24\)/);
  assert.match(summary, new RegExp(`at most ${ZAKAT_RECORDS_MAX}`));
  assert.match(summary, /remaining \+ unpaidRecordsTotal/);
});

test('claude guide: Sharia wording (the screening note and the trusted-scholar rule)', () => {
  assert.match(guide, /When the figures use\s+market capitalization and the ratios are the unchanged defaults \(30\/30\/5\), its note cites AAOIFI Shari'ah Standard 21/);
  assert.match(guide, /with total assets or other ratios it cites no standard/);
  assert.match(guide, /suggest\s+asking a scholar the user trusts \(عالم تثق فيه\)/);
  assert.match(guide, /Where no source is\s+listed \(bank certificates, purifying capital gains\), say only that scholars differ/);
  assert.doesNotMatch(guide, /Dar al-Ifta|دار الإفتاء|qualified scholar/);
});

test('claude guide: exchange of currencies, gold and silver is hand to hand (Mizan\'s rule); nothing deferred is suggested', () => {
  const answer = section('## 7. How to answer questions');
  const rule = answer.slice(answer.indexOf('- Exchange'), answer.indexOf('\n   - For zakat details'));
  assert.ok(rule.startsWith('- Exchange (Mizan\'s rule)'), 'section 7 has the exchange rule, just before the point on differing views');
  const flat = rule.replace(/\s+/g, ' ');
  assert.match(flat, /exchanging one currency for another \(pounds, riyals, dollars\), or buying or selling gold or silver for money, is done only hand to hand at the day's price/);
  assert.match(flat, /Never suggest a forward, deferred, installment or leveraged exchange, or fixing a rate now for delivery later/);
  assert.match(flat, /Queue a `tx\/add` transfer between a riyal and a pound account only for an exchange that already happened/);
  assert.match(flat, /`fx\/setRate` only for the rate of today or an earlier day, never for a rate agreed now for an exchange later/);
  assert.match(flat, /give this as the rule Mizan follows and handle differing views as the next point says/);
  const never = section('## 6. What never to do').replace(/\s+/g, ' ');
  assert.match(never, /or a deferred or forward exchange of currencies, gold or silver \(section 7\)/);
});
