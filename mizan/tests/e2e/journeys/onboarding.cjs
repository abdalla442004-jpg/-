// Onboarding journey: the six-step wizard on a fresh state (validation, back/next keeps the draft, skip, the risk quiz,
// zakat, the summary and the final dispatches), a past hawl start (balances dated on it), the demo shortcut, the Sharia
// guide a new user reads next (verified references only, its outline and wording, reduced motion), the Saudi riyal flow
// (needs SPEC 13 domain) and the same wizard inside fake Claude.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../../..');
/** ESM modules of the repo (read only): the verified sources registry and the §15 term check. */
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const noJunk = (assert, text, where) => assert.ok(!/(^|[^\p{L}\p{N}_])(undefined|NaN|null)([^\p{L}\p{N}_]|$)/u.test(text), `${where}: found undefined/NaN/null in "${text.slice(0, 200)}"`);

const sel = (name) => `[data-name="${name}"] input`;

async function type(page, h, selector, value) {
  const el = page.locator(selector).first();
  await el.fill(String(value));
  await h.settle(40);
}

async function onbText(page) { return page.locator('.onboarding').innerText(); }

async function expectOnb(page, text) {
  await page.waitForFunction((t) => (document.querySelector('.onboarding') || {}).innerText && document.querySelector('.onboarding').innerText.includes(t), text, { timeout: 8000 });
}

async function next(h, label = 'التالي') { await h.click(label); await h.settle(60); }

async function answerQuiz(page, h, picks) {
  for (const t of picks) { await h.click(t); await h.settle(30); }
}

const GROWTH = ['أقل من 30 سنة', 'بعد أكثر من 10 سنين', 'ثابت ومعاه مصادر إضافية', 'أشتري أكتر لأن السعر رخص', 'كبيرة'];

async function freshEgpFlow({ page, h, assert, shotsDir }) {
  // Welcome
  assert.equal(await page.locator('h1').first().innerText(), 'أهلًا بيك في ميزان');
  const welcome = await onbText(page);
  for (const t of ['سجّل كل جنيه', 'خلّي عندك سيولة تكفيك', 'وزّع الفلوس المركونة على استثمارات حلال', 'بياناتك بتفضل على جهازك']) assert.ok(welcome.includes(t), `welcome has "${t}"`);
  assert.ok(!welcome.includes('Claude'), 'outside Claude: no Claude copy');
  assert.equal(await page.locator('.bottom-nav, .app-sidebar').count(), 0, 'onboarding is bare (no nav)');
  noJunk(assert, welcome, 'welcome');
  await h.shot('onboarding-1-welcome.png');

  // Step 2: income, validation, draft survives a re-render and back/next
  await h.click('ابدأ');
  await expectOnb(page, 'دخلك ومصاريفك');
  await type(page, h, sel('income'), '١٥٠٠٠');
  await type(page, h, sel('expenses'), '9000');
  await type(page, h, sel('payday'), '40');
  await next(h);
  await expectOnb(page, 'يوم الراتب لازم يكون بين 1 و31');
  assert.ok((await onbText(page)).includes('دخلك ومصاريفك'), 'still on step 2 after the error');
  await type(page, h, sel('payday'), '28');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await h.settle(120);
  assert.equal(await page.locator(sel('income')).inputValue(), '15000', 'income survives a re-render');
  assert.equal(await page.locator(sel('payday')).inputValue(), '28');
  await h.shot('onboarding-2-income.png', { fullPage: true });
  await next(h);
  await expectOnb(page, 'حساباتك');

  // Step 3: accounts (validation, presets, emergency fund, custom)
  assert.ok((await onbText(page)).includes('لسه مضفتش حساب'), 'empty accounts hint');
  await h.click('حساب تاني');
  await next(h);
  await expectOnb(page, 'اكتب اسم الحساب');
  await page.locator('input[name^="acc-name-"]').first().fill('جمعية الشغل');
  await type(page, h, '[data-name^="acc-balance-"] input', '2500');
  await h.click('كاش');
  await type(page, h, '[data-account] >> nth=0 >> [data-name^="acc-balance-"] input', '1500');
  await h.click('حساب توفير إسلامي');
  await type(page, h, '[data-account] >> nth=1 >> [data-name^="acc-balance-"] input', '50000');
  const emergencyOn = await page.locator('[data-account] >> nth=1 >> .toggle input').isChecked();
  assert.equal(emergencyOn, true, 'the savings account is the emergency fund by default');
  // only one emergency account at a time
  await page.locator('[data-account] >> nth=0 >> .toggle').click();
  await h.settle(80);
  assert.equal(await page.locator('[data-account] >> nth=1 >> .toggle input').isChecked(), false, 'only one emergency account');
  assert.equal(await page.locator('[data-account] >> nth=0 >> .toggle input').isChecked(), true);
  await expectOnb(page, '54,000');
  await h.shot('onboarding-3-accounts.png', { fullPage: true });
  // removing a custom account
  await page.locator('[data-account] >> nth=2 >> button[aria-label^="إزالة"]').click();
  await h.settle(60);
  assert.equal(await page.locator('[data-account]').count(), 2);
  await next(h);
  await expectOnb(page, 'ملفك الاستثماري');

  // Step 4: the risk quiz
  await next(h, 'السؤال اللي بعده');
  await h.expectToast('اختار إجابة الأول');
  await answerQuiz(page, h, GROWTH.slice(0, 2));
  await expectOnb(page, 'سؤال 3 من 5');
  await h.click('رجوع');
  await expectOnb(page, 'سؤال 2 من 5');
  await next(h, 'السؤال اللي بعده');
  await answerQuiz(page, h, GROWTH.slice(2));
  await expectOnb(page, 'نمو');
  assert.equal(await page.locator('.onboarding .chart-donut svg').count(), 1, 'allocation donut');
  await h.shot('onboarding-4-risk.png', { fullPage: true });
  await h.click('متوازن');
  await expectOnb(page, 'توازن بين الأمان والنمو');
  await next(h);
  await expectOnb(page, 'الزكاة');

  // Step 5: zakat
  await h.click('تاريخ معين');
  await next(h);
  await expectOnb(page, 'اختار تاريخ بداية الحول');
  await h.click('النهارده');
  await expectOnb(page, 'الحول بيخلص تقريبًا');
  assert.ok(!(await onbText(page)).includes('هنسجّل أرصدة حساباتك'), 'a hawl starting today dates nothing back');
  // The nisab choice: one neutral hint for both bases (Mizan's weights, the difference only said to exist, no basis ranked).
  const nisabHint = () => page.locator('.onboarding .field[data-field="nisab"] .field-hint').innerText();
  const goldHint = await nisabHint();
  assert.ok(goldHint.includes('ميزان بيحسب النصاب بالذهب (85 جرام) أو بالفضة (595 جرام)') && goldHint.includes('خلاف معروف بين العلماء'), `the nisab hint: Mizan's weights, a known difference (${goldHint})`);
  assert.ok(!/المعتمد|أغلب الفقهاء|الأحوط|أنفع|الأفضل|الأرجح/.test(goldHint), `the nisab hint ranks no view (${goldHint})`);
  // The gold karat (settings.nisabGoldKarat): 21 by default, Dar al-Ifta's figure, its note names it and links fatwas
  // 8087 and 8848; 24 (pure gold) is an option no verified page states: its note says only that scholars differ on the
  // karat, names no one and links nothing. The price asked is the chosen karat's, without workmanship.
  const { sourcesFor } = await esm('src/core/sources.js');
  const karatField = page.locator('.onboarding .field[data-field="karat"]');
  const karatState = () => karatField.locator('button[role="radio"]').evaluateAll((els) => els.map((b) => `${b.dataset.value}:${b.getAttribute('aria-checked')}:${b.textContent.trim()}`));
  const karatLinks = () => karatField.locator('a.source-link').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
  const priceLabel = () => page.locator('.onboarding .field[data-field="price"] .field-label').first().innerText();
  assert.deepEqual(await karatState(), ['21:true:عيار 21', '24:false:عيار 24 (ذهب خالص)'], 'the karat field: 21 by default, 24 offered');
  assert.equal(await karatField.locator('.field-hint').innerText(), 'رقم دار الإفتاء المصرية: النصاب قيمة 85 جرام ذهب عيار 21 غير مشغول، وميزان بيحسبه بسعر الجرام من غير مصنعية.');
  assert.deepEqual(await karatLinks(), sourcesFor(['ifta-fatwa-8087', 'ifta-fatwa-8848']).map((s) => s.url), 'karat 21 links fatwas 8087 and 8848');
  assert.ok((await priceLabel()).includes('سعر جرام الذهب عيار 21'), 'the 21K price is asked');
  assert.ok((await page.locator('.onboarding .field[data-field="price"] .field-hint').innerText()).includes('من غير مصنعية'), 'the price without workmanship');
  await page.locator('.onboarding .field[data-field="karat"] button[data-value="24"]').click();
  await h.settle(40);
  assert.deepEqual(await karatState(), ['21:false:عيار 21', '24:true:عيار 24 (ذهب خالص)'], 'karat 24 chosen');
  assert.equal(await karatField.locator('.field-hint').innerText(), 'قيمة 85 جرام ذهب خالص. والعلماء مختلفين في العيار اللي يتحسب بيه النصاب.');
  assert.deepEqual(await karatLinks(), [], 'karat 24 names no one and links nothing');
  assert.ok((await priceLabel()).includes('سعر جرام الذهب عيار 24'), 'the 24K price is asked');
  await page.locator('.onboarding .field[data-field="karat"] button[data-value="21"]').click();
  await h.settle(40);
  assert.deepEqual(await karatState(), ['21:true:عيار 21', '24:false:عيار 24 (ذهب خالص)'], 'back to 21');
  await h.click('الفضة (595 جرام)');
  assert.equal(await nisabHint(), goldHint, 'the same hint for both choices');
  assert.equal(await karatField.count(), 0, 'no karat on the silver basis');
  await type(page, h, sel('price'), '78');
  await h.shot('onboarding-5-zakat.png', { fullPage: true });
  await next(h);

  // Step 6: summary + final dispatches
  await expectOnb(page, 'جاهز تبدأ');
  const summary = await onbText(page);
  for (const t of ['15,000', '9,000', 'متوازن', 'كاش', 'حساب توفير إسلامي', 'نصاب الفضة']) assert.ok(summary.includes(t), `summary has "${t}"`);
  noJunk(assert, summary, 'summary');
  await h.shot('onboarding-6-ready.png', { fullPage: true });
  assert.equal((await h.state()).meta.onboarded, false, 'nothing is saved before the end');
  await h.click('شوف لوحة التحكم');
  await h.waitView('dashboard');
  const st = await h.state();
  assert.equal(st.meta.onboarded, true);
  assert.equal(st.settings.estimatedMonthlyIncome, 1500000);
  assert.equal(st.settings.estimatedMonthlyExpenses, 900000);
  assert.equal(st.settings.payday, 28);
  assert.equal(st.settings.riskProfile, 'balanced');
  assert.deepEqual(st.settings.riskAnswers, { age: 0, horizon: 3, income: 3, drawdown: 3, experience: 3 });
  assert.equal(st.settings.nisabBasis, 'silver');
  assert.equal(st.settings.metalPrices.silver, 7800);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(st.settings.hawlStartDate), 'hawl starts today');
  assert.deepEqual(st.accounts.map((a) => [a.name, a.openingBalance, a.isEmergencyFund]), [['كاش', 150000, true], ['حساب توفير إسلامي', 5000000, false]]);
  assert.ok(st.accounts.every((a) => a.openingDate === st.settings.hawlStartDate), 'a hawl starting today: the balances are dated today');
  await h.expectToast('جاهز');
}

// A past hawl start: the opening balances are dated on it, so balances read before today (zakat, reports, history)
// are the ones the user typed instead of an empty ledger. The date only repaints its hints (no re-render).
async function pastHawlFlow({ page, h, assert }) {
  const { netWorth } = await esm('src/domain/ledger.js');
  await h.reset();
  await page.waitForSelector('.onboarding');
  await h.click('ابدأ');
  await h.click('تخطّي'); // income
  await expectOnb(page, 'لسه مضفتش حساب');
  await h.click('كاش');
  await type(page, h, '[data-account] [data-name^="acc-balance-"] input', '60000');
  await next(h);
  await expectOnb(page, 'ملفك الاستثماري');
  await h.click('تخطّي'); // risk
  await expectOnb(page, 'بداية الحول');
  await h.click('تاريخ معين');
  assert.ok(!(await onbText(page)).includes('الحول بيخلص تقريبًا'), 'no end date before a day is picked');
  const start = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 100);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const dateEl = page.locator('.onboarding input[name="hawlDate"]');
  await dateEl.evaluate((el) => { el.dataset.before = '1'; });
  await dateEl.fill(start);
  await h.settle(60);
  await expectOnb(page, 'الحول بيخلص تقريبًا');
  await expectOnb(page, 'هنسجّل أرصدة حساباتك من يوم بداية الحول');
  assert.equal(await page.locator('.onboarding input[name="hawlDate"][data-before]').count(), 1, 'picking a day does not rebuild the step');
  await h.shot('onboarding-5-zakat-past.png', { fullPage: true });
  await next(h);
  await expectOnb(page, 'جاهز تبدأ');
  const summary = await onbText(page);
  assert.ok(summary.includes('الأرصدة من'), `the summary says from when the balances count (${summary})`);
  noJunk(assert, summary, 'past-hawl summary');
  await h.shot('onboarding-6-ready-past.png', { fullPage: true });
  await h.click('شوف لوحة التحكم');
  await h.waitView('dashboard');
  const st = await h.state();
  assert.equal(st.settings.hawlStartDate, start);
  assert.deepEqual(st.accounts.map((a) => [a.name, a.openingBalance, a.openingDate]), [['كاش', 6000000, start]]);
  assert.equal(netWorth(st, start).total, 6000000, 'the wealth on the hawl start is the balance typed, not zero');
}

async function skipFlow({ page, h, assert }) {
  await h.reset();
  await page.waitForSelector('.onboarding');
  await h.click('تخطّي');
  await expectOnb(page, 'جاهز تبدأ');
  const text = await onbText(page);
  assert.ok(text.includes('لسه: تقدر تضبطه من الإعدادات'), 'skipped income shows as todo');
  noJunk(assert, text, 'skipped summary');
  await h.click('رجوع');
  await expectOnb(page, 'الزكاة');
  await h.click('تخطّي');
  await h.click('رجوع');
  await h.click('رجوع');
  await expectOnb(page, 'ملفك الاستثماري');
  await h.click('تخطّي');
  await h.click('تخطّي');
  await expectOnb(page, 'جاهز تبدأ');
  await h.click('وزّع فلوسك');
  await h.waitView('plan');
  const st = await h.state();
  assert.equal(st.meta.onboarded, true);
  assert.equal(st.accounts.length, 0, 'zero accounts is fine');
  assert.equal(st.settings.estimatedMonthlyIncome, 0);

  // No metal price yet: the guide's zakat section says so and opens the prices form in place.
  await h.goto('learn');
  await page.locator('#learn-zakat > summary').click();
  await h.settle(60);
  const zakat = await page.locator('#learn-zakat').innerText();
  // the gold nisab: 85 g of 21K, Dar al-Ifta's figure (fatwas 8087 and 8848), by default; 24K offered saying only that
  // scholars differ on the karat, named for no one
  assert.ok(zakat.includes('دار الإفتاء المصرية بتقدّره بالذهب عيار 21 غير المشغول أو ما يساويه من العيارات التانية (فتوى 8087 و8848)')
    && zakat.includes('والعلماء مختلفين في العيار، فتقدر تختار بدله من الإعدادات 85 جرام ذهب خالص (عيار 24).')
    && zakat.includes('وميزان بيحسب دلوقتي على قيمة 85 جرام ذهب عيار 21 حسب اختيارك'), `gold basis wording (${zakat.slice(0, 600)})`);
  assert.ok(zakat.includes('ادخل سعر جرام الذهب عيار 21 (أو سعر عيار 24 ونحسب منه) عشان يظهر لك النصاب'), `the missing price names the 21K price (${zakat.slice(0, 900)})`);
  await h.click('سجّل أسعار الذهب والفضة');
  await page.waitForSelector('.modal');
  assert.ok((await h.modal().innerText()).includes('أسعار الذهب والفضة'), 'the metal prices form opens');
  await h.closeModal();
  assert.equal(await h.hash().then((x) => x.replace(/^#\/?/, '').split('?')[0]), 'learn', 'the user stays on the guide');
}

async function demoFlow({ page, h, assert }) {
  await h.reset();
  await page.waitForSelector('.onboarding');
  await h.click('جرّب ببيانات تجريبية');
  await h.waitView('dashboard');
  const st = await h.state();
  assert.equal(st.meta.onboarded, true);
  assert.equal(st.meta.demo, true);
  assert.ok(st.transactions.length > 100, 'demo transactions loaded');
}

// The verified sources (src/core/sources.js) each references line of the guide names and links (SPEC 15.0).
const LEARN_REFS = {
  invest: ['aaoifi-ss17', 'aaoifi-ss21', 'iifa-63', 'iifa-84', 'iifa-178', 'ifta-fatwa-3397', 'ifta-fatwa-5075',
    'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018'],
  prohibited: ['aaoifi-ss21', 'iifa-63', 'iifa-84', 'iifa-178', 'ifta-fatwa-5075', 'ifta-fatwa-820', 'ifta-fatwa-4001', 'ifta-fatwa-5018'],
  zakat: ['aaoifi-ss35', 'iifa-28', 'iifa-121', 'ifta-fatwa-8767', 'ifta-fatwa-8087', 'ifta-fatwa-8848'],
  purify: ['aaoifi-ss21'],
  currencies: ['iifa-63', 'iifa-84'],
};

// After the demo shortcut: the Sharia guide. Its references name only verified sources and link them, zakat on shares
// cites the Academy's own resolution numbers and states Dar al-Ifta's view, zakat al-fitr names no school or fatwa
// (no verified page), and the table of contents jumps without animation when the user asked for reduced motion.
async function learnGuideFlow({ page, h, assert }) {
  const [{ sourcesFor }, { findUnverifiedTerms }] = await Promise.all([esm('src/core/sources.js'), esm('tests/unit/_investTerms.js')]);
  await h.goto('learn');
  await page.evaluate(() => document.querySelectorAll('details.learn-section').forEach((d) => { d.open = true; }));
  await h.settle(60);
  const nums = (t) => (String(t ?? '').match(/\d+/g) || []).map(Number);
  let total = 0;
  for (const [id, ids] of Object.entries(LEARN_REFS)) {
    const sources = sourcesFor(ids);
    assert.equal(sources.length, ids.length, `${id}: every referenced id is in SOURCES`);
    const refs = page.locator(`#learn-${id} .learn-refs`);
    assert.equal(await refs.count(), 1, `${id}: one references block`);
    const line = await refs.locator('.learn-source').innerText();
    const links = await refs.locator('a.source-link').evaluateAll((els) => els.map((a) => ({ href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') || '' })));
    assert.deepEqual(links.map((l) => l.href), sources.map((s) => s.url), `${id}: links the verified sources it names, in order`);
    for (const l of links) assert.ok(l.target === '_blank' && l.rel.includes('noopener'), `${id}: external link ${l.href}`);
    assert.deepEqual(findUnverifiedTerms(line, sources).map(String), [], `${id}: names only the bodies it links`);
    // every standard, resolution or fatwa number in the line is one of the linked sources (5 = SS 21's 5% income limit)
    const allowed = new Set([...sources.flatMap((s) => nums(s.number)), 5]);
    assert.deepEqual(nums(line).filter((n) => !allowed.has(n)), [], `${id}: unverified number in "${line}"`);
    // and every source it links is named in it by its number
    const named = new Set(nums(line));
    assert.deepEqual(sources.filter((s) => !named.has(nums(s.number)[0])).map((s) => s.id), [], `${id}: links a source the line does not name ("${line}")`);
    total += links.length;
  }
  const debtsLine = await page.locator('#learn-debts .learn-source').innerText();
  assert.deepEqual(findUnverifiedTerms(debtsLine).map(String), [], 'debts: no body named (only the verse and Mizan rules)');
  assert.deepEqual(nums(debtsLine), [282], 'debts: Al-Baqarah 282 only');
  assert.equal(await page.locator('main a[href]').count(), total, 'the only links are the source links');
  // Every source an asset card's conditions or a prohibited item cites is named (and linked) in its section's line.
  const { ASSET_CLASSES, PROHIBITED_INSTRUMENTS } = await esm('src/core/constants.js');
  const cited = (lists) => [...new Set(lists.flat(2))];
  const investCited = cited(Object.values(ASSET_CLASSES).filter((a) => a.status === 'compliant').map((a) => a.conditionSourceIds));
  assert.deepEqual(investCited.filter((id) => !LEARN_REFS.invest.includes(id)), [], 'invest: a condition cites a source the line does not name');
  const prohibitedCited = cited(PROHIBITED_INSTRUMENTS.map((x) => x.sourceIds));
  assert.deepEqual(prohibitedCited.filter((id) => !LEARN_REFS.prohibited.includes(id)), [], 'prohibited: an item cites a source the line does not name');

  // Outline: h1 (the page) > h2 (each section, inside its summary) > h3 (subheadings, cards); no level is skipped.
  const outline = await page.evaluate(() => Array.from(document.querySelectorAll('main h1, main h2, main h3, main h4, main h5, main h6')).map((x) => Number(x.tagName[1])));
  assert.equal(outline[0], 1, `the page title comes first (${outline.join(',')})`);
  outline.forEach((lvl, i) => { if (i) assert.ok(lvl <= outline[i - 1] + 1, `heading level ${lvl} right after level ${outline[i - 1]} (${outline.join(',')})`); });
  const titles = await page.locator('main details.learn-section > summary').evaluateAll((els) => els.map((s) => (s.querySelector(':scope > h2') || {}).textContent || ''));
  assert.ok(titles.length >= 8 && titles.every((t) => t.trim()), `every section's summary holds its h2 (${titles.join(' | ')})`);

  // The copy fixed in review: the nisab basis (the demo counts on silver), the hawl conditional, bank interest as
  // Mizan's choice, purification that is not alms, and no English word.
  const zakatText = await page.locator('#learn-zakat').innerText();
  assert.ok(zakatText.includes('وميزان بيحسب دلوقتي على قيمة 595 جرام فضة حسب اختيارك') && zakatText.includes('أما نصاب الفضة فميزان بيحسبه 595 جرام فضة')
    && zakatText.includes('والعلماء مختلفين في العيار، فتقدر تختار بدله من الإعدادات 85 جرام ذهب خالص (عيار 24).'), `nisab basis wording (${zakatText.slice(0, 600)})`);
  assert.ok(zakatText.includes('يفضل الحول شغّال') && !/بـ(الفضة|الذهب)|جرام الفضة\)|وفضل الحول/.test(zakatText), 'no broken phrases in the zakat section');
  // Who holds a view (SPEC 15.0): a paragraph that names a school or the majority cites fatwa 8848, which names them.
  // The hawl's continuity names no one (no verified page does) and labels the view Mizan applies as Mizan's.
  const SCHOOLS = /حنفي|حنيفة|أحناف|مالكي|الشافعي|شوافع|الحنابلة|حنبلي|الإمام أحمد|جمهور|مذهب/;
  const blocks = await page.locator('main p, main li').allInnerTexts();
  const naming = blocks.filter((t) => SCHOOLS.test(t));
  assert.ok(naming.length === 1 && naming[0].includes('(فتوى 8848)') && naming[0].includes('دار الإفتاء المصرية اختارت للفتوى'),
    `learn: who holds a view only where fatwa 8848 is cited (${naming.join(' | ')})`);
  const hawlText = blocks.find((t) => t.includes('يفضل الحول شغّال')) || '';
  assert.ok(!SCHOOLS.test(hawlText) && hawlText.includes('رأيين معروفين عند العلماء') && hawlText.includes('وميزان ماشي على الرأي الأول'),
    `hawl: both views, no holders, Mizan's choice labelled (${hawlText})`);
  // zakat every hawl on real estate bought for trade is disputed (fatwa 6851): Mizan's rule, labelled, no holders
  const estateText = blocks.find((t) => t.includes('العقار اللي اشتريته بنية التجارة')) || '';
  assert.ok(!SCHOOLS.test(estateText) && estateText.includes('بقيمته السوقية كل حول') && estateText.includes('ودي قاعدة ميزان، والعلماء مختلفين في زكاته قبل ما يتباع'),
    `trade real estate: the yearly rule labelled as Mizan's, the dispute stated (${estateText})`);
  // the jewelry setting in force: the demo keeps Mizan's default, said as Mizan's and not as the user's choice
  const jewelryAlert = await page.locator('#learn-zakat .alert').filter({ hasText: 'الإعداد الحالي' }).innerText();
  assert.ok(jewelryAlert.includes('ميزان بيمشي عليه افتراضيًا') && !jewelryAlert.includes('اختيارك'),
    `jewelry: Mizan's default labelled as Mizan's (${jewelryAlert})`);
  const purify = await page.locator('#learn-purify').innerText();
  assert.ok(purify.includes('ميزان بيعامل الفائدة الثابتة') && purify.includes('خلاف معروف بين العلماء المعاصرين') && purify.includes('اختيار ميزان'), 'bank interest as riba is labelled as Mizan\'s choice');
  assert.ok(!purify.includes('هي ربا، وليست دخلًا'), 'no unlabelled ruling on bank interest');
  const currencies = await page.locator('#learn-currencies').innerText();
  assert.ok(currencies.includes('بنية التخلص مش بنية الصدقة') && !currencies.includes('تتصدق'), 'purifying in another currency is not alms');
  assert.deepEqual(currencies.match(/[A-Za-z]+/g) || [], [], 'the currencies section shows no English');
  assert.ok(currencies.includes('عقود الصرف الآجلة'), 'forward contracts named in Arabic');

  const shares = await page.locator('#learn-zakat li', { hasText: 'الأسهم والصناديق' }).innerText();
  assert.ok(shares.includes('28 (4/3)') && shares.includes('121 (13/3)'), `zakat on shares: the Academy numbers resolutions 28 (4/3) and 121 (13/3) (${shares})`);
  assert.ok(!/\(3\/4\)|\(3\/13\)|120/.test(shares), `zakat on shares: no mis-numbered resolutions (${shares})`);
  assert.ok(shares.includes('فتوى 8767'), "zakat on shares: Dar al-Ifta's differing view is stated");
  // with its condition: the profit-only view is for a non-commercial company; a commercial one's shares at market value
  assert.ok(shares.includes('سهم الشركة غير التجارية (خدمية أو إنتاجية أو صناعية)') && shares.includes('أما سهم الشركة التجارية فبيتزكّى زي عروض التجارة بقيمته السوقية'), `zakat on shares: Dar al-Ifta's view keeps its condition (${shares})`);
  assert.ok(!shares.includes('السهم غير التجاري'), 'zakat on shares: no "non-commercial share" without the company');
  // the intro claims no blanket "cautious view" (some of Mizan's defaults are not the cautious choice)
  const intro = await page.locator('main .learn-layout').evaluate((el) => el.previousElementSibling ? el.previousElementSibling.textContent : '');
  const guide = await page.locator('main#main').innerText();
  assert.ok(guide.includes('كل قسم بيذكر المعايير والقرارات والفتاوى اللي اتراجع نصها، مع بيان الخلاف في مواضعه'), `learn intro (${intro.slice(0, 300)})`);
  assert.ok(!guide.includes('ماشي على الرأي الأحوط') && !guide.includes('يأخذ بالرأي الأحوط'), 'learn: no blanket "cautious view" claim');
  const fitr = await page.evaluate(() => {
    const head = Array.from(document.querySelectorAll('#learn-zakat .learn-h3')).find((x) => x.textContent.trim() === 'زكاة الفطر');
    return head && head.nextElementSibling ? head.nextElementSibling.textContent : '';
  });
  assert.ok(fitr.includes('خلاف معروف بين العلماء'), `zakat al-fitr: the difference is stated without positions (${fitr})`);
  assert.deepEqual(findUnverifiedTerms(fitr).map(String), [], 'zakat al-fitr: no fatwa body named');
  assert.ok(!/الحنفية|المالكية|الشافعية|الحنابلة|الجمهور|وعليه الفتوى/.test(fitr), 'zakat al-fitr: no school position without a verified page');
  await h.shot('learn-guide.png', { fullPage: true });

  // Reduced motion: the table of contents jumps at once (an explicit smooth scroll from script would ignore the CSS rule).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { document.querySelectorAll('details.learn-section').forEach((d, i) => { d.open = i === 0; }); window.scrollTo(0, 0); });
  await h.settle(60);
  const jump = await page.evaluate(async () => {
    const btn = Array.from(document.querySelectorAll('.learn-toc-link')).find((b) => b.textContent.includes('الجنيه والريال'));
    const at = () => Math.round(document.scrollingElement.scrollTop);
    const start = at();
    btn.click();
    const now = at();
    for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));
    const sec = document.getElementById('learn-currencies');
    return { start, now, later: at(), open: sec.open, focused: document.activeElement === sec.querySelector('summary') };
  });
  assert.ok(jump.now > jump.start, `the section is reached at once (${JSON.stringify(jump)})`);
  assert.equal(jump.later, jump.now, `no scroll animation under reduced motion (${JSON.stringify(jump)})`);
  assert.ok(jump.open && jump.focused, 'the section opens and its heading takes focus');
  await page.emulateMedia({ reducedMotion: null });
}

// needs SPEC 13 domain: settings/setBaseCurrency, fx/setRate and the account currency field
async function sarFlow({ page, h, assert }) {
  await h.reset();
  await page.waitForSelector('.onboarding');
  await h.click('ابدأ');
  await type(page, h, sel('income'), '20000');
  // the riyal question appears with an indicative, clearly labelled rate
  await h.click('عندك فلوس بالريال السعودي كمان؟');
  await expectOnb(page, '1 ريال = … جنيه');
  await expectOnb(page, 'تقريبي');
  assert.equal(await page.locator(sel('rate')).inputValue(), '14.33');
  await type(page, h, sel('rate'), '0');
  await next(h);
  await expectOnb(page, 'اكتب سعر صحيح للريال بالجنيه');
  await type(page, h, sel('rate'), '14.4');
  await next(h);
  await expectOnb(page, 'حساباتك');
  await h.click('حساب الراجحي (ريال)');
  assert.equal(await page.locator('[data-account] .currency-switch [aria-checked="true"]').innerText(), 'ر.س');
  await type(page, h, '[data-account] [data-name^="acc-balance-"] input', '5000');
  await h.click('كاش');
  await type(page, h, '[data-account] >> nth=0 >> [data-name^="acc-balance-"] input', '1000');
  // base equivalent: 5,000 SAR x 14.4 + 1,000 EGP = 73,000
  await expectOnb(page, '73,000');
  await h.shot('onboarding-sar-accounts.png', { fullPage: true });
  await next(h);
  await h.click('تخطّي');
  await h.click('تخطّي');
  await expectOnb(page, 'جاهز تبدأ');
  assert.ok((await onbText(page)).includes('1 ريال = 14.4 جنيه'));
  await h.click('شوف لوحة التحكم');
  await h.waitView('dashboard');
  const st = await h.state();
  assert.equal(st.settings.currency, 'EGP');
  assert.ok(st.settings.fxRates.some((r) => r.currency === 'SAR' && r.rate === 14.4), 'rate saved');
  const sar = st.accounts.find((a) => a.name === 'حساب الراجحي (ريال)');
  assert.equal(sar.currency, 'SAR');
  assert.equal(sar.openingBalance, 500000);
  await h.goto('accounts');
  await h.expectText('ر.س');
}

async function claudeFlow({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await page.waitForSelector('.onboarding');
  const text = await onbText(page);
  assert.ok(text.includes('محفوظة في حسابك على Claude'), 'storage copy inside Claude');
  assert.ok(text.includes('أي محادثة'), 'mentions recording from any chat');
  assert.ok(!text.includes('بتفضل على جهازك'));
  await h.click('ابدأ');
  for (let i = 0; i < 4; i++) await h.click('تخطّي');
  await expectOnb(page, 'جاهز تبدأ');
  await h.click('شوف لوحة التحكم');
  await h.waitView('dashboard');
  assert.equal((await h.state()).meta.onboarded, true);
}

module.exports = {
  name: 'onboarding',
  async run(ctx) {
    await freshEgpFlow(ctx);
    await skipFlow(ctx);
    await pastHawlFlow(ctx);
    await demoFlow(ctx);
    await learnGuideFlow(ctx);
    await claudeFlow(ctx);
    await sarFlow(ctx); // needs SPEC 13 domain
  },
};
