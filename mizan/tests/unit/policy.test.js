import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, egp } from './_helpers.js';
import { TODAY, addR, addF, deepFreeze } from './_investFixtures.js';
import { buildInvestmentPolicy } from '../../src/domain/policy.js';
import { derive } from '../../src/domain/derive.js';
import { INVEST_DEFAULTS, PROVENANCES } from '../../src/core/investDefaults.js';
import { SOURCES, CLAIMS, sourceIdsForClaims, sourcesFor } from '../../src/core/sources.js';
import { DEFAULT_SETTINGS, PROHIBITED_INSTRUMENTS, RISK_QUESTIONS } from '../../src/core/constants.js';
import { findUnverifiedTerms, hasUnnegatedGuarantee } from './_investTerms.js';

const SECTION_IDS = ['goals', 'risk', 'allocation', 'liquidity', 'instruments', 'rebalancing', 'contributions', 'limits',
  'zakat', 'review'];
const sectionOf = (p, id) => p.sections.find((s) => s.id === id);

function assertPolicy(p) {
  assert.deepEqual(p.sections.map((s) => s.id), SECTION_IDS);
  const sourceIds = new Set(SOURCES.map((s) => s.id));
  const claimIds = new Set(CLAIMS.map((c) => c.id));
  for (const s of p.sections) {
    assert.ok(PROVENANCES.includes(s.provenance), `${s.id}: ${s.provenance}`);
    for (const key of s.defaultsUsed) assert.ok(key in INVEST_DEFAULTS, `${s.id}: ${key}`);
    for (const key of s.settingsUsed) assert.ok(key in DEFAULT_SETTINGS, `${s.id}: ${key}`);
    for (const id of s.sourceIds) assert.ok(sourceIds.has(id), id);
    for (const id of s.claimIds) assert.ok(claimIds.has(id), id);
    assert.deepEqual(s.sourceIds, sourceIdsForClaims(s.claimIds), s.id);
    assert.ok(s.lines.length > 0, s.id);
    for (const line of [s.title, ...s.lines]) {
      assert.equal(typeof line, 'string');
      assert.equal(hasUnnegatedGuarantee(line), false, line);
      // a section names an outside body only when it cites that body's claim
      assert.deepEqual(findUnverifiedTerms(line, sourcesFor(s.sourceIds)).map(String), [], `${s.id}: ${line}`);
      // no scholars' positions without a verified page, and no default or plan credited to FINRA or Vanguard
      assert.doesNotMatch(line, /رأيين|العلماء ليهم|FINRA|Vanguard/i, `${s.id}: ${line}`);
    }
  }
  // text: title line, then per section a blank line, its title and its lines prefixed "- "
  const expected = [p.text.split('\n')[0]];
  for (const s of p.sections) expected.push('', s.title, ...s.lines.map((l) => `- ${l}`));
  assert.equal(p.text, expected.join('\n'));
  assert.ok(!p.text.includes('مش جهة فتوى'), 'the disclaimer is appended by the UI, not here');
}

test('sections in order; the balanced allocation; rebalancing names the band', () => {
  const f = fixture({ today: TODAY });
  const p = buildInvestmentPolicy(f.state, TODAY);
  assert.equal(p.asOf, TODAY);
  assert.equal(p.currency, 'EGP');
  assert.ok(p.text.startsWith('سياسة الاستثمار — ميزان (9 ديسمبر 2026)'), p.text.split('\n')[0]);
  const alloc = sectionOf(p, 'allocation');
  assert.equal(alloc.title, 'التوزيع المستهدف');
  assert.equal(alloc.lines.length, 5);
  assert.ok(alloc.lines[0].includes('صندوق أسهم: 35%'), alloc.lines[0]);
  for (const line of alloc.lines.slice(1, 4)) assert.ok(line.includes(': 20%'), line);
  assert.ok(alloc.lines[1].includes('شهادة إسلامية'), 'ties follow the ASSET_CLASSES order');
  assert.ok(alloc.lines[2].includes('صكوك'));
  assert.ok(alloc.lines[3].includes('ذهب'));
  assert.ok(alloc.lines[4].includes('صندوق نقدي: 5%'), alloc.lines[4]);
  assert.equal(alloc.provenance, 'mizan_default');
  const reb = sectionOf(p, 'rebalancing');
  assert.ok(reb.lines.join(' ').includes('5'));
  assert.ok(reb.lines.join(' ').includes('500'), 'the smallest action amount');
  assert.deepEqual(reb.defaultsUsed, ['rebalanceBandPct']);
  assert.deepEqual(sectionOf(p, 'goals').lines, ['مفيش أهداف مسجّلة: الاستثمار هنا للمدى الطويل']);
  assert.deepEqual(sectionOf(p, 'contributions').lines, ['سجّل دخلك ومصاريفك علشان نقترح مبلغ']);
  assert.ok(sectionOf(p, 'zakat').lines.includes('الحول مش محدد'));
  assert.ok(sectionOf(p, 'zakat').lines.some((l) => l.includes('نسب شائعة الاستخدام، افتراض من ميزان')));
  assert.ok(sectionOf(p, 'review').lines[0].includes('12'));
  const instruments = sectionOf(p, 'instruments');
  assert.equal(instruments.title, 'بنستثمر في / مش بنستثمر في');
  for (const x of PROHIBITED_INSTRUMENTS) assert.ok(instruments.lines[1].includes(x.name), x.name);
  assertPolicy(p);
});

test('a goal is listed; the data sections use the records', () => {
  const f = fixture({ today: TODAY });
  addF(f);
  addR(f);
  f.goal({ name: 'عربية', targetAmount: egp(300000), targetDate: '2028-06-01' });
  const p = buildInvestmentPolicy(f.state, TODAY);
  const goals = sectionOf(p, 'goals');
  assert.equal(goals.lines.length, 1);
  assert.ok(goals.lines[0].startsWith('عربية: '), goals.lines[0]);
  assert.ok(goals.lines[0].includes('300,000'));
  assert.ok(goals.lines[0].includes('يونيو 2028'));
  assert.ok(goals.lines[0].includes('أفق متوسط'));
  const liq = sectionOf(p, 'liquidity');
  assert.ok(liq.lines.some((l) => l.includes('6 شهور') && l.includes('84,000')), liq.lines.join(' | '));
  assert.ok(liq.lines.some((l) => l.includes('12 شهر')));
  const ct = sectionOf(p, 'contributions');
  assert.ok(ct.lines[0].includes('6,000'), ct.lines[0]);
  assert.equal(ct.provenance, 'data');
  assertPolicy(p);
});

test('where the risk profile comes from', () => {
  const answered = fixture({ today: TODAY, settings: { riskAnswers: Object.fromEntries(RISK_QUESTIONS.map((q) => [q.id, 0])) } });
  const a = sectionOf(buildInvestmentPolicy(answered.state, TODAY), 'risk');
  assert.ok(a.lines[1].includes('من إجاباتك'), a.lines[1]);
  assert.equal(a.provenance, 'data');

  const custom = fixture({ today: TODAY, settings: { customAllocation: { gold: 60, sukuk: 40 } } });
  const cp = buildInvestmentPolicy(custom.state, TODAY);
  assert.ok(sectionOf(cp, 'risk').lines[1].includes('مخصص'));
  assert.deepEqual(sectionOf(cp, 'allocation').lines, ['ذهب: 60%', 'صكوك: 40%']);
  assert.deepEqual(sectionOf(cp, 'allocation').settingsUsed, ['customAllocation']);

  const plain = sectionOf(buildInvestmentPolicy(fixture({ today: TODAY }).state, TODAY), 'risk');
  assert.ok(plain.lines[0].startsWith('متوازن: '), plain.lines[0]);
  assert.equal(plain.provenance, 'mizan_default');
});

test('digits: arab turns every digit into Arabic-Indic', () => {
  const f = fixture({ today: TODAY, settings: { digits: 'arab', hawlStartDate: '2026-03-01' } });
  addF(f);
  f.goal({ name: 'عربية', targetAmount: egp(300000), targetDate: '2028-06-01' });
  const p = buildInvestmentPolicy(f.state, TODAY);
  assert.ok(!/[0-9]/.test(p.text), p.text.split('\n').filter((l) => /[0-9]/.test(l)).join(' | '));
  assert.ok(p.text.includes('٣٥%'));
  assert.ok(sectionOf(p, 'zakat').lines[0].startsWith('موعد الزكاة الجاي: '));
  assertPolicy(p);
});

test('purity: a deep-frozen state gives the same policy', () => {
  const build = () => {
    const f = fixture({ today: TODAY, settings: { purifyCapitalGains: true } });
    addF(f);
    addR(f);
    f.goal({ name: 'عربية', targetAmount: egp(300000), targetDate: '2028-06-01' });
    return f.state;
  };
  const plain = build();
  const frozen = deepFreeze(build());
  const before = JSON.stringify(frozen);
  const p = buildInvestmentPolicy(frozen, TODAY, derive(frozen, TODAY));
  assert.deepEqual(p, buildInvestmentPolicy(plain, TODAY));
  assert.equal(JSON.stringify(frozen), before);
  assert.ok(sectionOf(p, 'zakat').lines[1].includes('الأرباح الرأسمالية'));
  assertPolicy(p);
});

test('purification: the choice in the settings, and Mizan\'s method is simpler than AAOIFI SS 21\'s (cited)', () => {
  const POLICY_ON = 'بنطهّر التوزيعات والأرباح الرأسمالية بنسبة التطهير (تطهير الأرباح الرأسمالية اختيارك)';
  const POLICY_OFF = 'بنطهّر التوزيعات بنسبة التطهير، والأرباح الرأسمالية لأ (وتقدر تغيّر اختيارك من الإعدادات)';
  for (const [purifyCapitalGains, expected] of [[true, POLICY_ON], [false, POLICY_OFF], [undefined, POLICY_OFF]]) {
    const p = buildInvestmentPolicy(fixture({ today: TODAY, settings: { purifyCapitalGains } }).state, TODAY);
    const z = sectionOf(p, 'zakat');
    assert.equal(z.lines[1], expected);
    assert.equal(z.lines[2], 'التطهير بنسبة من التوزيعات طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21، اللي بيحسب نصيب '
      + 'السهم من الدخل المحرم للشركة ويضربه في عدد أسهمك في نهاية الفترة المالية، وزّعت الشركة أرباح أو لأ');
    assert.deepEqual(z.claimIds, ['sharia:aaoifi-ss21-purification']);
    assert.deepEqual(z.sourceIds, ['aaoifi-ss21']);
    assert.equal(z.provenance, 'mizan_rule');
    // the screen ratios are a Mizan default here: not credited to SS 21
    assert.ok(z.lines[3].includes('افتراض من ميزان'), z.lines[3]);
    for (const s of p.sections) if (s.id !== 'zakat') assert.deepEqual([s.claimIds, s.sourceIds], [[], []], s.id);
    assertPolicy(p);
  }
  const arab = buildInvestmentPolicy(fixture({ today: TODAY, settings: { digits: 'arab' } }).state, TODAY);
  assert.ok(sectionOf(arab, 'zakat').lines[2].includes('رقم ٢١'));
});
