// The gold nisab's karat (settings.nisabGoldKarat, SPEC §6.2 and §11): 85 g of 21K gold by default, the figure Dar
// al-Ifta gives (fatwas 8087 and 8848, ZAKAT_NISAB_CLAIMS); 85 g of 24K (pure) gold on request, named for no one.
// One function, nisabInfo, values it for every screen; the karat only moves the threshold, never the amount due.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp, sar, sarRates } from './_helpers.js';
import { reduce, ValidationError } from '../../src/state/reducer.js';
import {
  SCHEMA_VERSION, createEmptyState, migrate, repairState, settingsPatchErrors, validateState,
} from '../../src/core/schema.js';
import {
  DEFAULT_SETTINGS, NISAB_GOLD_GRAMS, NISAB_GOLD_KARATS, NISAB_GOLD_KARAT_OPTIONS, ZAKAT_NISAB_CLAIMS,
} from '../../src/core/constants.js';
import { claimById, sourceById, sourceIdsForClaims } from '../../src/core/sources.js';
import { roundMinor } from '../../src/core/money.js';
import { nisabInfo, nisabGoldKarat, computeZakat, buildZakatRecord } from '../../src/domain/zakat.js';

const PRICES = Object.freeze({ gold24: egp(6600), gold21: egp(5775), gold18: egp(4950), silver: egp(78) });
const NISAB_21 = 85 * egp(5775); // 490,875 EGP
const NISAB_24 = 85 * egp(6600); // 561,000 EGP
const NISAB_SILVER = 595 * egp(78); // 46,410 EGP

/** A whole Hijri hawl (2026-01-01 -> 2026-12-21) with one bank balance held since 2025. */
function hawl(balance, settings = {}) {
  const f = fixture({
    today: '2026-12-09',
    settings: { metalPrices: { ...PRICES }, metalPricesUpdatedAt: '2026-12-05', hawlStartDate: '2026-01-01', ...settings },
  });
  f.account({ type: 'bank', openingBalance: balance, openingDate: '2025-01-01' });
  return f;
}

test('the karat setting: 21 (the default) or 24, nothing else', () => {
  assert.deepEqual([...NISAB_GOLD_KARATS], [21, 24]);
  assert.equal(DEFAULT_SETTINGS.nisabGoldKarat, 21);
  assert.equal(NISAB_GOLD_GRAMS, 85);
  assert.equal(createEmptyState({ now: '2026-12-10T00:00:00.000Z' }).settings.nisabGoldKarat, 21);
  assert.deepEqual(Object.keys(NISAB_GOLD_KARAT_OPTIONS), ['21', '24']);
  assert.equal(NISAB_GOLD_KARAT_OPTIONS[21].metal, 'gold21');
  assert.equal(NISAB_GOLD_KARAT_OPTIONS[24].metal, 'gold24');
});

test('karat 21 is Dar al-Ifta\'s figure: its claims quote the 21K sentence of fatwas 8087 and 8848; 24K cites nothing', () => {
  assert.deepEqual([...ZAKAT_NISAB_CLAIMS], ['sharia:ifta-8087-gold-nisab-21', 'sharia:ifta-8848-gold-nisab-21-or-equivalent']);
  const [c8087, c8848] = ZAKAT_NISAB_CLAIMS.map(claimById);
  assert.ok(c8087.quote.endsWith('أن النصاب هو ما يعادل خمسة وثمانين جرامًا مِن الذهب غير المشغول عيار (21).'), c8087.quote);
  assert.ok(c8848.quote.includes('خمسة وثمانون جرامًا من الذهب عيار واحد وعشرين أو ما يساويه من العيارات الأخرى'), c8848.quote);
  assert.deepEqual([sourceById(c8087.sourceId).number, sourceById(c8848.sourceId).number], ['8087', '8848']);
  for (const c of [c8087, c8848]) assert.equal(sourceById(c.sourceId).publisher, 'دار الإفتاء المصرية');
  assert.deepEqual([...NISAB_GOLD_KARAT_OPTIONS[21].claimIds], [...ZAKAT_NISAB_CLAIMS]);
  assert.deepEqual([...NISAB_GOLD_KARAT_OPTIONS[21].sourceIds], sourceIdsForClaims(ZAKAT_NISAB_CLAIMS));
  assert.match(NISAB_GOLD_KARAT_OPTIONS[21].note, /^رقم دار الإفتاء المصرية: .*من غير مصنعية\.$/);
  // 24K: no verified page states it, so it is offered without naming anyone or claiming a standing ("the other known
  // figure"): its note says only that scholars differ on the karat (SPEC §15.0)
  assert.deepEqual([[...NISAB_GOLD_KARAT_OPTIONS[24].claimIds], [...NISAB_GOLD_KARAT_OPTIONS[24].sourceIds]], [[], []]);
  assert.doesNotMatch(NISAB_GOLD_KARAT_OPTIONS[24].note + NISAB_GOLD_KARAT_OPTIONS[24].label, /دار الإفتاء|مجمع|أيوفي|جمهور|مذهب|المعروف/);
  assert.equal(NISAB_GOLD_KARAT_OPTIONS[24].note, 'قيمة 85 جرام ذهب خالص. والعلماء مختلفين في العيار اللي يتحسب بيه النصاب.');
});

test('karat 21 with a 21K price: 85 x the 21K gram price', () => {
  const n = nisabInfo({ metalPrices: PRICES });
  assert.deepEqual([n.basis, n.karat, n.metal, n.priceKey, n.fromGold24], ['gold', 21, 'gold21', 'gold21', false]);
  assert.equal(n.pricePerGram, egp(5775));
  assert.equal(n.value, NISAB_21);
  assert.equal(n.label, 'قيمة 85 جرام ذهب عيار 21');
  assert.equal(n.priceName, 'سعر جرام الذهب عيار 21');
  assert.deepEqual([...n.sourceIds], ['ifta-fatwa-8087', 'ifta-fatwa-8848']);
  // the digits setting reaches the label
  assert.equal(nisabInfo({ digits: 'arab', metalPrices: PRICES }).label, 'قيمة ٨٥ جرام ذهب عيار ٢١');
});

test('karat 21 without a 21K price: 85 x 21/24 x the 24K price, rounded once, and the label says so', () => {
  const n = nisabInfo({ metalPrices: { gold24: 660100, gold21: 0, gold18: egp(4950), silver: 0 } });
  assert.deepEqual([n.karat, n.metal, n.priceKey, n.fromGold24, n.missingPrice], [21, 'gold21', 'gold24', true, false]);
  assert.equal(n.pricePerGram, 577587.5, '6,601 x 21 / 24 = 5,775.875 EGP a gram, not rounded per gram');
  assert.equal(n.value, roundMinor(85 * 577587.5));
  assert.equal(n.value, 49094938, '85 x 577,587.5 = 49,094,937.5 -> half away from zero');
  assert.equal(n.label, 'قيمة 85 جرام ذهب عيار 21 (سعر جرامه محسوب من سعر عيار 24 × 21 ÷ 24)');
  assert.deepEqual([...n.sourceIds], ['ifta-fatwa-8087', 'ifta-fatwa-8848']);
  // a missing key, a negative or a non-number 21K price falls back the same way
  for (const gold21 of [undefined, -5, 'x', Number.NaN]) {
    assert.equal(nisabInfo({ metalPrices: { gold24: egp(6600), gold21 } }).value, 85 * egp(5775), String(gold21));
  }
  // a saved 21K price always wins over the 24K one
  assert.equal(nisabInfo({ metalPrices: { gold24: egp(9999), gold21: egp(5775) } }).value, NISAB_21);
  // prices in riyals: 480 x 21 / 24 = 420 riyals x 14.33 = 6,018.60 EGP a gram -> 511,581 EGP, as a 21K price of 420
  const sarSettings = { metalPricesCurrency: 'SAR', fxRates: sarRates() };
  const from24 = nisabInfo({ ...sarSettings, metalPrices: { gold24: sar(480) } }, '2026-12-21');
  assert.equal(from24.value, egp(511581));
  assert.equal(from24.value, nisabInfo({ ...sarSettings, metalPrices: { gold21: sar(420) } }, '2026-12-21').value);
});

test('karat 24: 85 x the 24K gram price; a 21K price alone does not give it', () => {
  const n = nisabInfo({ nisabGoldKarat: 24, metalPrices: PRICES });
  assert.deepEqual([n.basis, n.karat, n.metal, n.priceKey, n.fromGold24], ['gold', 24, 'gold24', 'gold24', false]);
  assert.equal(n.value, NISAB_24);
  assert.equal(n.label, 'قيمة 85 جرام ذهب عيار 24 (ذهب خالص)');
  assert.equal(n.priceName, 'سعر جرام الذهب عيار 24');
  assert.deepEqual([[...n.claimIds], [...n.sourceIds]], [[], []]);
  const only21 = nisabInfo({ nisabGoldKarat: 24, metalPrices: { gold24: 0, gold21: egp(5775) } });
  assert.deepEqual([only21.missingPrice, only21.value, only21.fromGold24], [true, 0, false]);
});

test('silver: 595 x the silver price, whatever the karat', () => {
  for (const nisabGoldKarat of [21, 24, undefined]) {
    const n = nisabInfo({ nisabBasis: 'silver', nisabGoldKarat, metalPrices: PRICES });
    assert.deepEqual([n.basis, n.karat, n.metal, n.priceKey, n.value], ['silver', null, 'silver', 'silver', NISAB_SILVER]);
    assert.equal(n.label, 'قيمة 595 جرام فضة');
    assert.deepEqual([...n.sourceIds], []);
  }
  // the gold prices never fill a missing silver price
  assert.equal(nisabInfo({ nisabBasis: 'silver', metalPrices: { ...PRICES, silver: 0 } }).missingPrice, true);
});

test('missing prices: no nisab, no zakat judged, as before; the warning names the price to enter', () => {
  const none = { gold24: 0, gold21: 0, gold18: egp(4950), silver: 0 };
  for (const settings of [{ metalPrices: none }, { nisabGoldKarat: 24, metalPrices: none }, { nisabBasis: 'silver', metalPrices: none }, {}, undefined]) {
    const n = nisabInfo(settings);
    assert.deepEqual([n.missingPrice, n.value, n.pricePerGram], [true, 0, 0], JSON.stringify(settings));
  }
  const f = hawl(egp(10000000), { metalPrices: none });
  const z = computeZakat(f.state, f.today);
  assert.deepEqual([z.aboveNisab, z.due, z.warnings.map((w) => w.code)], [false, 0, ['missing_price']]);
  assert.match(z.warnings[0].message, /أدخل من الإعدادات سعر جرام الذهب عيار 21 \(أو سعر عيار 24 ليُحسب منه\)\.$/);
  const rec = buildZakatRecord(f.state, f.today, f.env());
  assert.deepEqual([rec.nisab, rec.due], [0, 0]);
  assert.match(rec.note, /لم يكن سعر الذهب مُدخلًا/);
});

test('saved data without the key gets the default (21K); the schema version stays', () => {
  assert.equal(SCHEMA_VERSION, 2);
  const saved = { schemaVersion: 2, settings: { nisabBasis: 'gold', metalPrices: { ...PRICES } }, accounts: [] };
  assert.equal('nisabGoldKarat' in saved.settings, false);
  const m = migrate(saved);
  assert.equal(m.schemaVersion, 2);
  assert.equal(m.settings.nisabGoldKarat, 21);
  assert.equal(validateState(m).ok, true);
  assert.equal(nisabInfo(m.settings).value, NISAB_21);
  // a saved choice is kept
  assert.equal(migrate({ ...saved, settings: { ...saved.settings, nisabGoldKarat: 24 } }).settings.nisabGoldKarat, 24);
  // older data (schema 1) gets it too
  assert.equal(migrate({ schemaVersion: 1, settings: {}, accounts: [] }).settings.nisabGoldKarat, 21);
});

test('bad karat values: refused on update, reset to 21 on load, read as 21', () => {
  const f = fixture();
  const run = (patch) => reduce(f.state, { type: 'settings/update', patch }, f.env());
  for (const v of [18, 22, '24', '21', 21.5, 0, null, true, [24]]) {
    assert.throws(() => run({ nisabGoldKarat: v }), (e) => e instanceof ValidationError && e.field === 'nisabGoldKarat'
      && e.message === 'قيمة غير مدعومة في خانة عيار نصاب الذهب', `nisabGoldKarat ${JSON.stringify(v)}`);
    assert.deepEqual(settingsPatchErrors({ nisabGoldKarat: v }).map((e) => e.path), ['nisabGoldKarat']);
    // a broken saved value is repaired to the default, with a note
    const { state, fixes } = repairState({ settings: { ...f.state.settings, nisabGoldKarat: v } });
    assert.equal(state.settings.nisabGoldKarat, 21);
    assert.deepEqual(fixes.map((x) => x.path), ['settings.nisabGoldKarat']);
    // and anything that is not 21 or 24 is read as 21
    assert.equal(nisabGoldKarat({ nisabGoldKarat: v }), 21);
    assert.equal(nisabInfo({ nisabGoldKarat: v, metalPrices: PRICES }).value, NISAB_21);
  }
  assert.equal(run({ nisabGoldKarat: 24 }).settings.nisabGoldKarat, 24);
  assert.equal(run({ nisabGoldKarat: 21 }).settings.nisabGoldKarat, 21);
  assert.equal(nisabGoldKarat(undefined), 21);
});

test('the karat moves only the threshold: above both figures the amount due is the same; between them only 21K reaches it', () => {
  // 600,000 EGP is above 85 g of 21K (490,875), of 24K (561,000) and the silver nisab: 2.5% = 15,000 EGP every time
  const rich = [{}, { nisabGoldKarat: 24 }, { nisabBasis: 'silver' }].map((s) => computeZakat(hawl(egp(600000), s).state, '2026-12-09'));
  assert.deepEqual(rich.map((z) => z.nisab.value), [NISAB_21, NISAB_24, NISAB_SILVER]);
  assert.deepEqual(rich.map((z) => [z.aboveNisab, z.due, z.totals.net]), Array(3).fill([true, egp(15000), egp(600000)]));
  // 500,000 EGP sits between the two gold figures: zakat on 85 g of 21K, none on 85 g of 24K
  const mid21 = computeZakat(hawl(egp(500000)).state, '2026-12-09');
  const mid24 = computeZakat(hawl(egp(500000), { nisabGoldKarat: 24 }).state, '2026-12-09');
  assert.deepEqual([mid21.aboveNisab, mid21.due], [true, egp(12500)]);
  assert.deepEqual([mid24.aboveNisab, mid24.due], [false, 0]);
  assert.ok(mid24.warnings.some((w) => w.code === 'below_nisab'));
  // a saved hawl keeps the nisab of the karat in force
  const f = hawl(egp(500000));
  assert.equal(buildZakatRecord(f.state, f.today, f.env()).nisab, NISAB_21);
  f.state.settings.nisabGoldKarat = 24;
  assert.equal(buildZakatRecord(f.state, f.today, f.env()).nisab, NISAB_24);
});
