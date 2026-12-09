// Sources registry (SPEC 15.1). Every piece of advice that names an outside body cites a source from here.
// Admission rule: a source enters SOURCES only together with at least one claim whose `quote` was copied from the
// page as opened on `checkedAt` — never from memory, a search snippet, a guessed URL, number or year.
// Ids match /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/ and stay stable once published. Entries are frozen.
import { isValidISO } from './dates.js';

export const SOURCE_KINDS = Object.freeze({
  sharia: Object.freeze({ label: 'جهة شرعية' }),
  regulator: Object.freeze({ label: 'جهة رقابية' }),
  research: Object.freeze({ label: 'أبحاث ودراسات' }),
  provider: Object.freeze({ label: 'مقدّم خدمة' }),
});

// Source: { id, name (Arabic), publisher, title, number: string|null, year: number|null, url (https://…),
//           kind (SOURCE_KINDS key), lang: 'ar'|'en', checkedAt (ISO date) }
export const SOURCES = Object.freeze([]);

// Claim: { id, sourceId, summary (Arabic: what Mizan takes from it), quote (verbatim from the opened page),
//          locator (section/page/paragraph or null), checkedAt (ISO date) }
export const CLAIMS = Object.freeze([]);

const ID_RE = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/;

const blank = (v) => typeof v !== 'string' || v.trim() === '';

/** The source with this id, or null. */
export function sourceById(id) {
  return SOURCES.find((s) => s.id === id) || null;
}

/** Unique sources for the given ids, in the order given; unknown ids are dropped. */
export function sourcesFor(ids) {
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (seen.has(id)) continue;
    const s = sourceById(id);
    if (s) { seen.add(id); out.push(s); }
  }
  return out;
}

/** The claim with this id, or null. */
export function claimById(id) {
  return CLAIMS.find((c) => c.id === id) || null;
}

/** Unique source ids of the known claims, in order. */
export function sourceIdsForClaims(claimIds) {
  const out = [];
  for (const id of Array.isArray(claimIds) ? claimIds : []) {
    const c = claimById(id);
    if (c && !out.includes(c.sourceId)) out.push(c.sourceId);
  }
  return out;
}

/** Error messages for a registry; [] when valid. */
export function validateRegistry(sources = SOURCES, claims = CLAIMS) {
  const errors = [];
  const srcIds = new Set();
  for (const s of sources || []) {
    const id = s && s.id;
    const tag = `source ${String(id)}`;
    if (!s || typeof id !== 'string' || !ID_RE.test(id)) errors.push(`${tag}: bad id format`);
    if (srcIds.has(id)) errors.push(`${tag}: duplicate id`);
    srcIds.add(id);
    if (!s) continue;
    if (!Object.prototype.hasOwnProperty.call(SOURCE_KINDS, s.kind)) errors.push(`${tag}: unknown kind ${String(s.kind)}`);
    if (typeof s.url !== 'string' || !s.url.startsWith('https://')) errors.push(`${tag}: url must start with https://`);
    for (const k of ['name', 'publisher', 'title']) if (blank(s[k])) errors.push(`${tag}: empty ${k}`);
    if (s.year !== null && s.year !== undefined && !(Number.isInteger(s.year) && s.year >= 1900 && s.year <= 2100)) {
      errors.push(`${tag}: year must be an integer from 1900 to 2100 or null`);
    }
    if (s.lang !== undefined && s.lang !== 'ar' && s.lang !== 'en') errors.push(`${tag}: lang must be 'ar' or 'en'`);
    if (!isValidISO(s.checkedAt)) errors.push(`${tag}: invalid checkedAt`);
  }
  const claimIds = new Set();
  const backed = new Set();
  for (const c of claims || []) {
    const id = c && c.id;
    const tag = `claim ${String(id)}`;
    if (!c || typeof id !== 'string' || !ID_RE.test(id)) errors.push(`${tag}: bad id format`);
    if (claimIds.has(id)) errors.push(`${tag}: duplicate id`);
    claimIds.add(id);
    if (!c) continue;
    if (!srcIds.has(c.sourceId)) errors.push(`${tag}: unknown sourceId ${String(c.sourceId)}`);
    else backed.add(c.sourceId);
    if (blank(c.quote)) errors.push(`${tag}: empty quote`);
    if (blank(c.summary)) errors.push(`${tag}: empty summary`);
    if (!isValidISO(c.checkedAt)) errors.push(`${tag}: invalid checkedAt`);
  }
  for (const s of sources || []) {
    if (s && srcIds.has(s.id) && !backed.has(s.id)) errors.push(`source ${String(s.id)}: has no claim`);
  }
  return errors;
}
