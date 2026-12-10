import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVENANCE_LABELS, SOURCES_PENDING_NOTE, ADVICE_DISCLAIMER, INVEST_GUIDE, renderGuideText, findTip,
} from '../../src/core/investGuide.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { SOURCES, CLAIMS, claimById, sourcesFor, sourceIdsForClaims } from '../../src/core/sources.js';
import { DEFAULT_SETTINGS } from '../../src/core/constants.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const SECTION_TIPS = {
  before: ['before-liquidity', 'before-emergency', 'before-interest-debt', 'before-soon-money', 'before-zakat-purify',
    'before-risk-profile'],
  build: ['build-diversify', 'build-profile', 'build-costs', 'build-licensed', 'build-expected'],
  manage: ['manage-band', 'manage-new-money', 'manage-monthly', 'manage-concentration', 'manage-review'],
  sharia: ['sharia-no-riba', 'sharia-prohibited', 'sharia-stocks', 'sharia-purify', 'sharia-certificates',
    'sharia-not-fatwa'],
  protect: ['protect-guaranteed', 'protect-understand', 'protect-records'],
  egypt: ['egypt-options', 'egypt-inflation'],
  saudi: ['saudi-options', 'saudi-currency'],
};
const ROUTES = ['dashboard', 'transactions', 'plan', 'investments', 'advice', 'accounts', 'budget', 'zakat', 'goals',
  'debts', 'reports', 'learn', 'settings'];
const SETTINGS_SECTIONS = ['appearance', 'income', 'liquidity', 'investing', 'zakat', 'metals', 'fx', 'categories',
  'recurring', 'data', 'claude', 'about'];
const ADVICE_TABS = ['tips', 'balance', 'screen', 'policy', 'learn'];
// placeholder → the key a tip using it lists in settingsUsed or defaultsUsed (HORIZONS placeholders list none)
const PLACEHOLDER_KEYS = {
  emergencyMonths: ['settingsUsed', 'emergencyMonths'],
  savingsTargetPct: ['settingsUsed', 'savingsTargetPct'],
  inflationPct: ['settingsUsed', 'inflationPct'],
  minActionAmount: ['settingsUsed', 'minActionAmount'],
  rebalanceBandPct: ['defaultsUsed', 'rebalanceBandPct'],
  singleHoldingMaxPct: ['defaultsUsed', 'singleHoldingMaxPct'],
  volatileClassMaxPct: ['defaultsUsed', 'volatileClassMaxPct'],
  screenDebtPct: ['defaultsUsed', 'screen'],
  screenDepositsPct: ['defaultsUsed', 'screen'],
  screenIncomePct: ['defaultsUsed', 'screen'],
  reviewEveryMonths: ['defaultsUsed', 'reviewEveryMonths'],
  shortHorizonMonths: null,
  mediumHorizonMonths: null,
};
const PLACEHOLDER_RE = /\{([A-Za-z]+)\}/g;
const NUMBER_RE = /[0-9٠-٩]+(?:[.,٫٬][0-9٠-٩]+)*/g;
const ARAB = { latn: '0123456789', arab: '٠١٢٣٤٥٦٧٨٩' };

const allTips = () => INVEST_GUIDE.flatMap((s) => s.tips);
const tipText = (t) => `${t.title}\n${t.body}`;
const numbersIn = (text) => String(text).match(NUMBER_RE) || [];
const sentences = (text) => text.split(/[.؟!](?=\s|$)/).filter((x) => x.trim()).length;

test('sections and tips have the fixed ids, in order, each tip once', () => {
  assert.deepEqual(INVEST_GUIDE.map((s) => s.id), Object.keys(SECTION_TIPS));
  for (const sec of INVEST_GUIDE) assert.deepEqual(sec.tips.map((t) => t.id), SECTION_TIPS[sec.id], sec.id);
  const ids = allTips().map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 29);
});

test('everything is frozen and the labels cover every provenance', () => {
  assert.ok(Object.isFrozen(INVEST_GUIDE));
  assert.ok(Object.isFrozen(PROVENANCE_LABELS));
  assert.deepEqual(Object.keys(PROVENANCE_LABELS).sort(), [...PROVENANCES].sort());
  assert.equal(PROVENANCE_LABELS.data, 'محسوبة من بياناتك');
  assert.equal(PROVENANCE_LABELS.mizan_default, 'افتراض من ميزان');
  for (const sec of INVEST_GUIDE) {
    assert.ok(Object.isFrozen(sec) && Object.isFrozen(sec.tips), sec.id);
    assert.ok(sec.title && sec.icon && sec.intro, sec.id);
    for (const t of sec.tips) {
      assert.ok(Object.isFrozen(t) && Object.isFrozen(t.claimIds) && Object.isFrozen(t.sourceIds), t.id);
      if (t.action) assert.ok(Object.isFrozen(t.action) && (!t.action.params || Object.isFrozen(t.action.params)), t.id);
    }
  }
});

test('provenance and citations: claims are verified, sourceIds follow them, and "source" always has a source', () => {
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  const sourceIds = new Set(SOURCES.map((s) => s.id));
  let sourced = 0;
  for (const t of allTips()) {
    assert.ok(PROVENANCES.includes(t.provenance), `${t.id}: provenance ${t.provenance}`);
    for (const id of t.claimIds) assert.ok(claimIds.has(id), `${t.id}: claim ${id}`);
    for (const id of t.sourceIds) assert.ok(sourceIds.has(id), `${t.id}: source ${id}`);
    assert.deepEqual([...t.sourceIds], sourceIdsForClaims(t.claimIds), t.id);
    if (t.provenance === 'source') {
      assert.ok(t.sourceIds.length > 0, `${t.id}: provenance source needs a source`);
      sourced += 1;
    }
  }
  assert.ok(sourced > 0);
});

test('Mizan numbers are placeholders; a written number belongs to a quote the tip cites', () => {
  for (const sec of INVEST_GUIDE) {
    for (const text of [sec.title, sec.intro]) assert.doesNotMatch(text, /[0-9٠-٩]/, sec.id);
  }
  for (const t of allTips()) {
    const quoted = new Set(t.claimIds.flatMap((id) => numbersIn(claimById(id).quote)));
    for (const n of numbersIn(tipText(t).replace(PLACEHOLDER_RE, ''))) {
      assert.ok(quoted.has(n), `${t.id}: the number ${n} is not in the quote of a cited claim`);
    }
  }
  // a tip with no claim has no digit at all
  for (const t of allTips().filter((x) => x.claimIds.length === 0)) {
    assert.doesNotMatch(tipText(t).replace(PLACEHOLDER_RE, ''), /[0-9٠-٩]/, t.id);
  }
});

test('placeholders are known, filled from settings and defaults, and listed in settingsUsed/defaultsUsed', () => {
  for (const t of allTips()) {
    for (const [, name] of tipText(t).matchAll(PLACEHOLDER_RE)) {
      assert.ok(Object.prototype.hasOwnProperty.call(PLACEHOLDER_KEYS, name), `${t.id}: unknown placeholder ${name}`);
      const need = PLACEHOLDER_KEYS[name];
      if (need) assert.ok((t[need[0]] || []).includes(need[1]), `${t.id}: ${need[0]} lists ${need[1]}`);
    }
    for (const k of t.defaultsUsed || []) assert.ok(Object.prototype.hasOwnProperty.call(INVEST_DEFAULTS, k), `${t.id}: ${k}`);
    for (const k of t.settingsUsed || []) assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k), `${t.id}: ${k}`);
  }
  const texts = INVEST_GUIDE.flatMap((s) => [s.title, s.intro, ...s.tips.flatMap((t) => [t.title, t.body])]);
  for (const text of texts) {
    assert.doesNotMatch(renderGuideText(text, DEFAULT_SETTINGS), /\{[^}]*\}/, text.slice(0, 40));
    assert.doesNotMatch(renderGuideText(text, { ...DEFAULT_SETTINGS, digits: 'arab' }), /[0-9]/, text.slice(0, 40));
  }
});

test('renderGuideText formats numbers per settings.digits and leaves unknown placeholders', () => {
  assert.equal(renderGuideText('{rebalanceBandPct}', DEFAULT_SETTINGS), '5');
  assert.equal(renderGuideText('{rebalanceBandPct}', { ...DEFAULT_SETTINGS, digits: 'arab' }), '٥');
  assert.equal(renderGuideText('{screenDebtPct}/{screenDepositsPct}/{screenIncomePct}%', DEFAULT_SETTINGS), '30/30/5%');
  assert.equal(renderGuideText('{shortHorizonMonths} {mediumHorizonMonths}', DEFAULT_SETTINGS), '12 36');
  assert.equal(renderGuideText('{emergencyMonths}', { ...DEFAULT_SETTINGS, emergencyMonths: 9 }), '9');
  assert.equal(renderGuideText('{emergencyMonths}', { ...DEFAULT_SETTINGS, emergencyMonths: 'x' }), '6');
  assert.equal(renderGuideText('{inflationPct}', { ...DEFAULT_SETTINGS, inflationPct: 12.5 }), '12.5');
  assert.ok(renderGuideText('{minActionAmount}', DEFAULT_SETTINGS).includes('500'));
  assert.ok(renderGuideText('{minActionAmount}', { ...DEFAULT_SETTINGS, currency: 'SAR' }).includes('ر.س'));
  assert.equal(renderGuideText('{nope} و{reviewEveryMonths}', DEFAULT_SETTINGS), '{nope} و12');
  assert.equal(renderGuideText('100,000 و2.5', DEFAULT_SETTINGS), '100,000 و2.5');
  assert.equal(renderGuideText('100,000 و2.5', { ...DEFAULT_SETTINGS, digits: 'arab' }), '١٠٠٬٠٠٠ و٢٫٥');
  assert.equal(renderGuideText('{rebalanceBandPct}'), '5');
  assert.equal(renderGuideText(null, DEFAULT_SETTINGS), '');
  for (const d of ['latn', 'arab']) {
    const out = renderGuideText(findTip('manage-band').tip.body, { ...DEFAULT_SETTINGS, digits: d });
    assert.ok(out.includes(String(INVEST_DEFAULTS.rebalanceBandPct).replace(/\d/g, (c) => ARAB[d][Number(c)])), d);
  }
});

test('outside bodies: named only when verified, and a tip names only bodies it cites', () => {
  const plain = [SOURCES_PENDING_NOTE, ADVICE_DISCLAIMER, ...INVEST_GUIDE.flatMap((s) => [s.title, s.intro])];
  for (const text of plain) {
    assert.deepEqual(findUnverifiedTerms(text, []), [], text.slice(0, 40));
    assert.equal(hasUnnegatedGuarantee(text), false, text.slice(0, 40));
  }
  for (const t of allTips()) {
    for (const text of [tipText(t), renderGuideText(tipText(t), DEFAULT_SETTINGS)]) {
      assert.deepEqual(findUnverifiedTerms(text, SOURCES), [], `${t.id}: verified sources only`);
      assert.deepEqual(findUnverifiedTerms(text, sourcesFor(t.sourceIds)), [], `${t.id}: names only cited bodies`);
      assert.equal(hasUnnegatedGuarantee(text), false, `${t.id}: no promise of a guarantee`);
    }
  }
  assert.match(findTip('protect-guaranteed').tip.body, /«[^»]*مضمون[^»]*»/);
});

test('Sharia copy states differing views fairly and never turns an index or a programme into a ruling', () => {
  for (const t of allTips()) {
    const text = tipText(t);
    if (/MSCI/.test(text)) assert.match(text, /مش فتوى/, `${t.id}: an index methodology is not a fatwa`);
    const shariaPublishers = new Set(sourcesFor(t.sourceIds).filter((s) => s.kind === 'sharia').map((s) => s.publisher));
    if (shariaPublishers.size > 1 && shariaPublishers.has('دار الإفتاء المصرية')) {
      assert.match(text, /ميزان ماشي على/, `${t.id}: says which view Mizan follows`);
      assert.match(text, /اسأل عالم تثق فيه/, `${t.id}: sends the user to a trusted scholar`);
    }
    if (/«صح»/.test(text)) {
      assert.doesNotMatch(text, /%/, `${t.id}: no rate for a government programme`);
      assert.match(text, /يتغير من إصدار للتاني/, `${t.id}: says the return can change per issue`);
    }
    assert.doesNotMatch(text, /يجب شرع/, t.id);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `${t.id}: no emoji`);
  }
  for (const id of ['sharia-certificates', 'sharia-not-fatwa']) assert.match(findTip(id).tip.body, /اسأل عالم تثق فيه/);
  assert.equal(findTip('sharia-certificates').tip.claimIds.length, 0);
  assert.doesNotMatch(findTip('sharia-certificates').tip.body, /دار الإفتاء|مجمع|أيوف/);
  // no verified source states the scholars' positions on certificates or capital gains, so the tips state none
  assert.doesNotMatch(findTip('sharia-certificates').tip.body, /عقد تمويل|ربا|الأحوط/);
  assert.match(findTip('sharia-purify').tip.body, /ما اتكلمش عن تطهير الأرباح الرأسمالية/);
  assert.doesNotMatch(findTip('sharia-purify').tip.body, /رأيين/);
  // Mizan's purification (a share of the distributions) is a simpler method than SS 21's (3/4/6/4)
  assert.match(findTip('sharia-purify').tip.body, /ميزان بيحسب التطهير كنسبة من التوزيعات اللي تاخدها، ودي طريقة أبسط من طريقة معيار أيوفي/);
  // Dar al-Ifta 5075 is scoped to the contract in its question; the Sah programme is described as dated announcements
  assert.match(findTip('sharia-prohibited').tip.body, /اللي وردت في السؤال/);
  assert.match(findTip('saudi-options').tip.body, /أعلنت في 2024/);
  assert.match(findTip('saudi-options').tip.body, /لسه بتتصدر/);
});

test('tone and actions: two to four sentences, known routes, sections and tabs', () => {
  for (const t of allTips()) {
    const n = sentences(t.body);
    assert.ok(n >= 2 && n <= 4, `${t.id}: ${n} sentences`);
    if (!t.action) continue;
    assert.ok(t.action.label, t.id);
    assert.ok(ROUTES.includes(t.action.route), `${t.id}: route ${t.action.route}`);
    if (t.action.route === 'settings') assert.ok(SETTINGS_SECTIONS.includes(t.action.params.section), t.id);
    if (t.action.route === 'advice') assert.ok(ADVICE_TABS.includes(t.action.params.tab), t.id);
  }
  assert.equal(findTip('before-risk-profile').tip.action.params.section, 'investing');
});

test('findTip finds a tip with its section, or null', () => {
  const hit = findTip('manage-band');
  assert.equal(hit.section.id, 'manage');
  assert.equal(hit.tip.id, 'manage-band');
  assert.equal(findTip('nope'), null);
  assert.equal(findTip(undefined), null);
});
