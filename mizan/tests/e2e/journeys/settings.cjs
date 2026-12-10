// Settings + reports journey: immediate saves with validation, the digits sample, risk quiz, custom allocation and
// expected returns (inputs named by their class), zakat hints (no unverified positions), the gold nisab's karat (21
// by default with Dar al-Ifta's fatwas linked, 24 naming no one, the missing 21K price hint), categories (add, edit,
// delete + undo, the undo refused after a later change), recurring rules (no account yet: add one from the form; add,
// post, skip, pause, delete + undo; a past start with auto-posting asks first and the next start does what it said),
// backup export / import (plain, encrypted, broken, too big; the import's undo refused after a later change), backup
// reason labels, headings and named tab panels, reports, the Saudi riyal rate and recurring flow (needs SPEC 13
// domain) and the same data card inside fake Claude, with the latest Claude requests and their outcomes. A CSV export is
// not recorded as a backup; after a load that could not read the saved data, the data card writes nothing over it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../../..');
const tmp = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-settings-')), name);
const noJunk = (assert, text, where) => assert.ok(!/(^|[^\p{L}\p{N}_])(undefined|NaN|null)([^\p{L}\p{N}_]|$)/u.test(text), `${where}: found undefined/NaN/null in "${text.slice(0, 200)}"`);
const arabDigits = (t) => String(t).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
/** ESM modules of the repo (read only): the §15 term check and the verified sources registry. */
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
/** Every textbox in an aria snapshot has an accessible name ('- textbox "ذهب": "12"', never '- textbox: "12"'). */
const assertNamedTextboxes = (assert, snap, where) => assert.ok(snap.includes('- textbox "') && !/- textbox(?! ")/.test(snap), `${where}: a textbox without a name\n${snap}`);
/** Screenshot style: the fixed chrome (top bar, bottom nav, add button, toasts) is hidden so a card shows whole. */
const NO_CHROME = '.toast-region, .app-topbar, .bottom-nav, .fab, .skip-link { visibility: hidden !important; }';
/** Local ISO dates `n` days before the page's today, one per argument. */
const daysAgo = (page, ...ns) => page.evaluate((list) => {
  const d = new Date();
  return list.map((n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).toLocaleDateString('en-CA'));
}, ns);

/** The tab list named `label` controls a role="tabpanel" element labelled by its selected tab. -> { tab, text } */
async function assertTabPanel(page, assert, label, where) {
  const p = await page.evaluate((name) => {
    const list = [...document.querySelectorAll('[role="tablist"]')].find((l) => l.getAttribute('aria-label') === name);
    if (!list) return { error: 'no tab list with this name' };
    const tab = list.querySelector('[role="tab"][aria-selected="true"]');
    const panel = tab && document.getElementById(tab.getAttribute('aria-controls') || '');
    if (!panel) return { error: 'the selected tab controls no element' };
    return { tab: tab.textContent.trim(), role: panel.getAttribute('role'), labelled: panel.getAttribute('aria-labelledby') === tab.id, text: panel.innerText };
  }, label);
  assert.ok(!p.error, `${where} (${label}): ${p.error}`);
  assert.equal(p.role, 'tabpanel', `${where}: the element the selected tab controls is its tab panel`);
  assert.ok(p.labelled, `${where}: the tab panel is labelled by the selected tab`);
  return p;
}

async function commit(page, h, selector, value) {
  const el = page.locator(selector).first();
  await el.fill(String(value));
  await el.press('Tab');
  await h.settle(120);
}

async function download(page, trigger) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), trigger()]);
  const file = tmp(dl.suggestedFilename());
  await dl.saveAs(file);
  return { name: dl.suggestedFilename(), file };
}

async function basics({ page, h, assert, shotsDir }) {
  await h.finishOnboarding();
  await h.goto('settings');
  assert.equal(await page.locator('main h1').innerText(), 'الإعدادات');
  noJunk(assert, await h.mainText(), 'settings fresh');
  await h.shot('settings-fresh.png', { fullPage: true });

  // headings: a block inside a card is an h3 under the card's h2 (no level skipped); the kind tabs of the categories
  // are named and their list is the tab panel
  assert.equal(await page.locator('main h4').count(), 0, 'no h4 on the settings screen');
  assert.ok(await page.locator('main .card h3.settings-h4').count() >= 8, 'card blocks are headed by h3');
  assert.equal((await assertTabPanel(page, assert, 'نوع التصنيفات', 'settings categories')).tab, 'المصروفات');
  // copy: the metal prices button names the currency, the storage has no technical name, the hawl start hint
  await h.expectText('تحديث أسعار الذهب والفضة (جنيه مصري)');
  const storageText = await page.locator('#settings-data').innerText();
  assert.ok(storageText.includes('قاعدة بيانات المتصفح') && !storageText.includes('IndexedDB'), `storage label:\n${storageText.slice(0, 300)}`);
  await h.expectText('التاريخ اللي بلغت فيه فلوسك النصاب لأول مرة، أو تاريخ تمام آخر حول زكّيت عنه (مش اليوم اللي دفعت فيه).');

  // immediate save + Arabic validation error next to the field
  await commit(page, h, '[data-name="payday"] input', 15);
  await h.expectToast('اتحفظ');
  assert.equal((await h.state()).settings.payday, 15);
  await commit(page, h, '[data-name="payday"] input', 40);
  await h.expectText('يوم الراتب لازم يكون بين 0 و31');
  assert.equal((await h.state()).settings.payday, 15, 'invalid value is not saved');
  await commit(page, h, '[data-name="payday"] input', 'abc');
  await h.expectText('اكتب رقمًا صحيحًا');
  await commit(page, h, '[data-name="payday"] input', 0);
  assert.equal((await h.state()).settings.payday, 0);

  await commit(page, h, '[data-name="estimatedMonthlyIncome"] input', '12000');
  assert.equal((await h.state()).settings.estimatedMonthlyIncome, 1200000);

  // theme + digits; the digits sample shows an amount and today's date, with no thousands separator in the year
  await h.click('داكن');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await h.click('تلقائي');
  const sample = () => page.locator('[data-testid="digits-sample"]').innerText();
  const year = await page.evaluate(() => String(new Date().getFullYear()));
  let sampleText = await sample();
  assert.ok(sampleText.includes(year) && sampleText.includes('1,234,567.89'), `digits sample (latn): ${sampleText}`);
  await h.click('١٢٣٤ (عربية)');
  assert.equal((await h.state()).settings.digits, 'arab');
  sampleText = await sample();
  assert.ok(sampleText.includes(arabDigits(year)) && sampleText.includes('١٬٢٣٤٬٥٦٧٫٨٩'), `digits sample (arab): ${sampleText}`);
  await h.click('1234 (إنجليزية)');
  assert.equal((await h.state()).settings.digits, 'latn');

  // risk quiz: validation then a result
  await h.click('قيّم مستواي (5 أسئلة)');
  await h.submit();
  await h.expectText('اختار إجابة');
  for (const t of ['أقل من 30 سنة', 'بعد أكثر من 10 سنين', 'ثابت ومعاه مصادر إضافية', 'أشتري أكتر لأن السعر رخص', 'كبيرة']) await h.click(t);
  await h.shot('risk-quiz.png');
  await h.submit();
  await h.expectToast('نمو');
  const s1 = (await h.state()).settings;
  assert.equal(s1.riskProfile, 'growth');
  assert.ok(s1.riskAnswers && s1.riskAnswers.age === 0);

  // custom allocation with a live total; each input is named by its visible class name
  await h.click('خصّص التوزيع');
  await h.expectText('المجموع');
  assertNamedTextboxes(assert, await page.locator('.settings-alloc').ariaSnapshot(), 'custom allocation');
  for (const k of await page.locator('input[name^="alloc_"]').evaluateAll((els) => els.map((e) => e.name))) await commit(page, h, `input[name="${k}"]`, 0);
  await h.expectText('لازم يبقى 100%');
  assert.equal(await page.locator('button:has-text("حفظ التوزيع")').isDisabled(), true);
  await commit(page, h, 'input[name="alloc_islamic_deposit"]', 60);
  await commit(page, h, 'input[name="alloc_gold"]', 40);
  await h.expectText('✓');
  await h.click('حفظ التوزيع');
  assert.deepEqual((await h.state()).settings.customAllocation, { islamic_deposit: 60, gold: 40 });
  await h.click('رجّع التوزيع الجاهز');
  assert.equal((await h.state()).settings.customAllocation, null);

  // expected returns: every input is named by its class (the unit stays its description), and a change saves
  await page.locator('#settings-investing details > summary').first().click();
  await h.settle(100);
  const returnsSnap = await page.locator('.settings-returns').ariaSnapshot();
  assertNamedTextboxes(assert, returnsSnap, 'expected returns');
  assert.ok(returnsSnap.includes('textbox "ذهب"'), `the gold return input is named "ذهب"\n${returnsSnap}`);
  await commit(page, h, 'input[name="ret_gold"]', 9);
  assert.equal((await h.state()).settings.expectedReturns.gold, 9);
  // foreign currency has no return of its own (fixed at 0): nothing to set, whatever an older copy saved for it
  assert.equal(await page.locator('input[name="ret_foreign_currency"]').count(), 0, 'no expected-return input for foreign currency');
  assert.ok(!returnsSnap.includes('عملة أجنبية'), `no foreign-currency row\n${returnsSnap}`);

  // zakat choices
  // The gold nisab's karat (settings.nisabGoldKarat), shown with the gold basis only: 21 by default, Dar al-Ifta's
  // figure (its note names Dar al-Ifta and the field links fatwas 8087 and 8848, outside the option buttons); 24, pure
  // gold, is an option no verified page states: its note says only that scholars differ on the karat and names no one.
  // With no 21K price saved, a hint says the nisab has no price (or, with a 24K price, that the 21K gram is worked out
  // from it) and its button opens the metal prices form.
  const [{ findUnverifiedTerms }, { sourcesFor }] = await Promise.all([esm('tests/unit/_investTerms.js'), esm('src/core/sources.js')]);
  const karatField = page.locator('[data-field="nisabGoldKarat"]');
  const karatState = () => karatField.locator('button.settings-option').evaluateAll((els) => els.map((b) => `${b.dataset.value}:${b.getAttribute('aria-checked')}`));
  const karatMissing = () => karatField.locator('.settings-karat-missing');
  assert.equal((await h.state()).settings.nisabGoldKarat, 21, 'karat 21 by default');
  assert.deepEqual(await karatState(), ['21:true', '24:false'], 'the karat field shows 21 chosen');
  const karatText = await karatField.innerText();
  assert.ok(karatText.includes('85 جرام عيار 21') && karatText.includes('رقم دار الإفتاء المصرية: النصاب قيمة 85 جرام ذهب عيار 21 غير مشغول، وميزان بيحسبه بسعر الجرام من غير مصنعية.'), `karat 21 option:\n${karatText}`);
  assert.ok(karatText.includes('85 جرام عيار 24 (ذهب خالص)') && karatText.includes('قيمة 85 جرام ذهب خالص. والعلماء مختلفين في العيار اللي يتحسب بيه النصاب.'), `karat 24 option:\n${karatText}`);
  assert.ok(karatText.includes('النصاب قيمة 85 جرام ذهب من العيار اللي تختاره، بسعر الجرام من غير مصنعية.'), `karat hint:\n${karatText}`);
  assert.deepEqual(findUnverifiedTerms(karatText, sourcesFor(['ifta-fatwa-8087', 'ifta-fatwa-8848'])).map(String), [], 'the karat field names only the fatwas it links');
  const karatLinks = await karatField.locator('a.source-link').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
  assert.deepEqual(karatLinks, sourcesFor(['ifta-fatwa-8087', 'ifta-fatwa-8848']).map((x) => x.url), 'the karat field links fatwas 8087 and 8848');
  assert.equal(await karatField.locator('button a').count(), 0, 'the links stay outside the option buttons');
  assert.equal(await karatMissing().locator('.field-hint').innerText(), 'سعر جرام الذهب عيار 21 مش متسجل، فالنصاب مش متحسب. سجّله من غير مصنعية في أسعار المعادن.');
  await page.locator('#settings-zakat').scrollIntoViewIfNeeded();
  await page.locator('#settings-zakat').screenshot({ path: path.join(shotsDir, 'settings-zakat-karat-21.png'), style: NO_CHROME });
  await h.click('[data-field="nisabGoldKarat"] [data-value="24"]');
  await h.expectToast('اتحفظ');
  assert.equal((await h.state()).settings.nisabGoldKarat, 24);
  assert.deepEqual(await karatState(), ['21:false', '24:true'], 'karat 24 chosen');
  assert.ok((await page.locator('[data-field="nisabBasis"]').innerText()).includes('الذهب (85 جرام عيار 24)'), 'the gold basis names the karat');
  assert.equal(await karatMissing().count(), 0, 'karat 24 needs no 21K price');
  await page.locator('#settings-zakat').screenshot({ path: path.join(shotsDir, 'settings-zakat-karat-24.png'), style: NO_CHROME });
  await h.click('[data-field="nisabGoldKarat"] [data-value="21"]');
  assert.equal((await h.state()).settings.nisabGoldKarat, 21);
  assert.ok((await page.locator('[data-field="nisabBasis"]').innerText()).includes('الذهب (85 جرام عيار 21)'), 'back to 21');
  await h.click('سجّل سعر عيار 21');
  await page.waitForSelector('.modal');
  assert.ok((await h.modal().innerText()).includes('أسعار الذهب والفضة'), 'the hint opens the metal prices form');
  // the form names the price the nisab is valued from, without workmanship, and the 24K price as the fallback
  const metalHint = (k) => h.modal().locator(`.field[data-field="${k}"] .field-hint`).innerText();
  assert.equal(await metalHint('gold21'), 'النصاب (85 جرام عيار 21) بيتحسب من السعر ده. اكتب سعر الجرام من غير مصنعية.');
  assert.equal(await metalHint('gold24'), 'لو سعر عيار 21 فاضي، النصاب بيتحسب من السعر ده × 21 ÷ 24.');
  await h.closeModal();
  // a 24K price alone: the 21K gram is worked out from it (x 21 / 24), and the hint says so
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold24: 660000 } } });
  await h.settle(120);
  assert.equal(await karatMissing().locator('.field-hint').innerText(), 'سعر جرام الذهب عيار 21 مش متسجل، فبنحسبه دلوقتي من سعر عيار 24 (× 21 ÷ 24). سجّل سعر عيار 21 من غير مصنعية في أسعار المعادن عشان النصاب يبقى بسعر السوق.');
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold21: 577500 } } });
  await h.settle(120);
  assert.equal(await karatMissing().count(), 0, 'a 21K price saved: no hint');
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold24: 0, gold21: 0 } } });
  await h.settle(120);
  await h.click('الفضة (595 جرام)');
  assert.equal((await h.state()).settings.nisabBasis, 'silver');
  assert.equal(await karatField.count(), 0, 'no karat on the silver basis');
  // on the silver basis the metal prices form still says which gold price the gold nisab would be valued from
  await h.click('تحديث أسعار الذهب والفضة (جنيه مصري)');
  await page.waitForSelector('.modal');
  assert.equal(await metalHint('gold21'), 'لو اخترت نصاب الذهب، النصاب (85 جرام عيار 21) بيتحسب من السعر ده. اكتب سعر الجرام من غير مصنعية.');
  assert.equal(await metalHint('gold24'), 'لو سعر عيار 21 فاضي، نصاب الذهب بيتحسب من السعر ده × 21 ÷ 24.');
  assert.match(await metalHint('silver'), /لو بتحسب النصاب بالفضة \(595 جرام\) اكتب سعر الجرام النقي/);
  await h.closeModal();
  // each basis says what it does, and neither is called better (no verified page ranks them)
  const basisText = await page.locator('[data-field="nisabBasis"]').innerText();
  assert.ok(basisText.includes('النصاب أقل، فالزكاة بتجب على ناس أكتر.') && basisText.includes('النصاب أعلى، فالزكاة بتجب على ناس أقل.'), basisText);
  assert.ok(!/أنفع|أفضل|الأحوط/.test(basisText), `the nisab basis ranks no choice: ${basisText}`);
  await h.click('الحُلي فيه زكاة');
  assert.equal((await h.state()).settings.zakatJewelry, 'zakatable');
  await commit(page, h, '[data-name="hawlStartDate"] input', '2026-01-17');
  assert.equal((await h.state()).settings.hawlStartDate, '2026-01-17');
  await h.expectText('ينتهي الحول');
  // the zakat hints attribute no position to scholars or bodies without a verified page (SPEC §15.0, §15.2)
  const zakatText = await page.locator('#settings-zakat').innerText();
  assert.ok(zakatText.includes('ما اتكلمش عن الأرباح الرأسمالية') && zakatText.includes('اسأل عالم تثق فيه'), 'capital-gains hint: the standard is silent, the choice is yours');
  assert.ok(!/عند (?:كثير من |بعض )?العلماء|الأشهر في الفتاوى/.test(zakatText), `no position attributed to scholars or fatwas:\n${zakatText}`);
  assert.deepEqual(findUnverifiedTerms(zakatText, sourcesFor(['aaoifi-ss21', 'ifta-fatwa-8848'])).map(String), [],
    'the zakat card names only the standard its hint relies on and the fatwa its jewelry notes cite');
  // the jewelry notes name who holds each view as Dar al-Ifta fatwa 8848 names them, and the field links that fatwa
  const jewelryField = page.locator('[data-field="zakatJewelry"]');
  const jewelryText = await jewelryField.innerText();
  assert.ok(jewelryText.includes('رأي جمهور الفقهاء (المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب)')
    && jewelryText.includes('رأي الحنفية، وقول للإمام الشافعي ورواية عن الإمام أحمد'), `jewelry notes:\n${jewelryText}`);
  const jewelryLinks = await jewelryField.locator('a.source-link').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
  assert.deepEqual(jewelryLinks, sourcesFor(['ifta-fatwa-8848']).map((x) => x.url), 'the jewelry field links fatwa 8848');
  assert.equal(await jewelryField.locator('button a').count(), 0, 'the link stays outside the option buttons');

  // categories: add (validation), edit, delete + undo
  await h.click('تصنيف جديد');
  await h.submit();
  await h.expectText('اكتب اسم التصنيف');
  await h.fill('name', 'صدقات الأسرة');
  await page.locator('.catform-emoji[aria-label="🐾"]').click();
  await h.shot('category-form.png');
  await h.submit();
  await h.expectToast('اتضاف التصنيف');
  await h.expectText('صدقات الأسرة');
  let cats = (await h.state()).categories.filter((c) => c.name === 'صدقات الأسرة');
  assert.equal(cats.length, 1);
  assert.equal(cats[0].icon, '🐾');
  await page.locator('button[aria-label="تعديل صدقات الأسرة"]').click();
  await h.fill('name', 'صدقات البيت');
  await h.submit();
  await h.expectText('صدقات البيت');
  await page.locator('button[aria-label="أرشفة صدقات البيت"]').click();
  await h.expectText('مؤرشف');
  await page.locator('button[aria-label="استرجاع صدقات البيت"]').click();
  await page.locator('button[aria-label="حذف صدقات البيت"]').click();
  await h.expectText('مفيش معاملات عليه');
  await h.click('احذف');
  await h.expectToast('اتحذف');
  assert.equal((await h.state()).categories.some((c) => c.name === 'صدقات البيت'), false);
  await h.click('تراجع');
  await h.settle(150);
  assert.equal((await h.state()).categories.some((c) => c.name === 'صدقات البيت'), true, 'undo restores the category');
  // once anything else changed the data the undo is refused: it never takes back that later change instead
  await page.locator('button[aria-label="حذف صدقات البيت"]').click();
  await h.click('احذف');
  await h.expectToast('اتحذف');
  await h.dispatch({ type: 'settings/update', patch: { payday: 5 } });
  await page.locator('.toast', { hasText: 'اتحذف' }).last().locator('.toast-action').click();
  await h.expectToast('مقدرناش نتراجع لأن في تعديل تاني حصل بعدها');
  const refused = await h.state();
  assert.equal(refused.categories.some((c) => c.name === 'صدقات البيت'), false, 'the refused undo leaves the category deleted');
  assert.equal(refused.settings.payday, 5, 'and keeps the later change');

  // recurring: with no account yet the form explains and offers to add one, then opens on the new account
  await h.click('معاملة متكررة جديدة');
  await h.expectText('محتاج حساب الأول عشان تسجّل عليه الفلوس: كاش، حساب بنك، أو محفظة.');
  await h.settle(400);
  await h.shot('recurring-no-account.png');
  await page.locator('.modal').getByRole('button', { name: 'إضافة حساب' }).click();
  await page.locator('.modal', { hasText: 'حساب جديد' }).waitFor({ timeout: 5000 });
  await h.fill('name', 'بنك مصر');
  await h.submit();
  await h.expectToast('اتضاف الحساب');
  await page.locator('.modal', { hasText: 'معاملة متكررة جديدة' }).waitFor({ timeout: 5000 });
  const bank = (await h.state()).accounts.find((a) => a.name === 'بنك مصر');
  assert.ok(bank, 'the account was added from the recurring form');
  assert.equal(await page.locator('.modal select[name="accountId"]').inputValue(), bank.id, 'the recurring form opens on the new account');
  await h.submit();
  await h.expectText('اكتب المبلغ');
  await h.fill('name', 'إيجار الشقة');
  await page.locator('.modal [data-name="amount"] input').fill('6000');
  await h.fill('startDate', '2026-12-01');
  await h.shot('recurring-form.png');
  await h.submit();
  await h.expectToast('اتضافت المعاملة المتكررة');
  await h.expectText('إيجار الشقة');
  await h.expectText('مستحقة');
  let st = await h.state();
  assert.equal(st.recurring.length, 1);
  assert.equal(st.recurring[0].template.amount, 600000);
  await h.click('سجّل الآن');
  await h.expectToast('اتسجّلت المعاملة');
  st = await h.state();
  assert.equal(st.transactions.length, 1);
  assert.notEqual(st.recurring[0].nextDate, '2026-12-01');
  await h.click('تخطّي');
  const afterSkip = (await h.state()).recurring[0].nextDate;
  assert.ok(afterSkip > st.recurring[0].nextDate);
  await h.click('إيقاف');
  await h.expectText('متوقفة');
  assert.equal((await h.state()).recurring[0].active, false);
  await h.click('تشغيل');
  await page.locator('button[aria-label="تعديل إيجار الشقة"]').click();
  await h.fill('name', 'إيجار المحل');
  await h.submit();
  await h.expectText('إيجار المحل');
  await page.locator('button[aria-label="حذف إيجار المحل"]').click();
  await h.click('احذف');
  await h.expectToast('اتحذفت');
  assert.equal((await h.state()).recurring.length, 0);
  await h.click('تراجع');
  await h.settle(150);
  assert.equal((await h.state()).recurring.length, 1, 'undo restores the rule');

  // a start in the past with auto-posting on asks first and says what the next start does with the dates gone by
  const [start60, start27] = await daysAgo(page, 60, 27);
  await page.locator('#settings-recurring button:has-text("جديدة")').first().click();
  await h.fill('name', 'اشتراك النادي');
  await page.locator('.modal [data-name="amount"] input').fill('300');
  await page.locator('.modal').getByRole('radio', { name: 'أسبوعي' }).click();
  await page.locator('.modal input[name="autoPost"]').check();
  await h.fill('startDate', start60);
  await h.submit();
  const ask = page.locator('.modal', { hasText: 'تاريخ البداية قبل النهارده' });
  await ask.waitFor({ timeout: 5000 });
  let askText = await ask.innerText();
  // weekly from 60 days ago: 9 dates, the oldest past the store's 31-day window, so it posts none of them by itself
  assert.match(askText, /فيه 9 مرات جه ميعادها من .+ لحد النهارده/);
  assert.ok(askText.includes('أقدمها فات عليه أكتر من 31 يوم') && askText.includes('هيسألك تسجّلها كلها ولا تبدأ من الجاية'), askText);
  await h.settle(400);
  await h.shot('recurring-past-start.png');
  await ask.getByRole('button', { name: 'أرجع أعدّل' }).click();
  await ask.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await h.state()).recurring.length, 1, 'nothing is saved while the user goes back to edit');
  assert.ok(await page.locator('.modal', { hasText: 'معاملة متكررة جديدة' }).isVisible(), 'the form stays open');
  // weekly from 27 days ago: 4 dates, all inside the window: the next start records them all
  await h.fill('startDate', start27);
  await h.submit();
  await ask.waitFor({ timeout: 5000 });
  askText = await ask.innerText();
  assert.match(askText, /فيه 4 مرات جه ميعادها من .+ لحد النهارده/);
  assert.ok(askText.includes('أول ما تفتح ميزان تاني هيسجّلها كلها لوحده بتواريخها'), askText);
  await ask.getByRole('button', { name: 'احفظ كده' }).click();
  await h.expectToast('اتضافت المعاملة المتكررة');
  const club = (await h.state()).recurring.find((r) => r.name === 'اشتراك النادي');
  assert.ok(club && club.autoPost && club.nextDate === start27, 'saved as entered, nothing recorded yet');
  // ... and the next start does what the question said (more than 3 at once: the store keeps a backup first)
  await page.evaluate(() => window.__mizan.store.flush());
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached' });
  await h.waitView('settings');
  const posted = (await h.state()).transactions.filter((t) => t.recurringId === club.id).map((t) => t.date).sort();
  assert.deepEqual(posted, (await daysAgo(page, 27, 20, 13, 6)).sort(), 'the next start recorded the 4 dates');
  // the start-up notice (the store's wording, with its undo) stays until closed: close it, so the undo buttons the
  // rest of this journey clicks are the ones of its own toasts
  await page.locator('.toast').filter({ has: page.locator('.toast-action', { hasText: 'تراجع' }) }).first().locator('.toast-close').click();
  await page.waitForFunction(() => ![...document.querySelectorAll('.toast-action')].some((b) => b.textContent === 'تراجع'), null, { timeout: 5000 });
  const kept = await page.evaluate(async () => {
    for (let i = 0; i < 50; i += 1) {
      const list = (await window.__mizan.store.storage.listBackups()) || [];
      if (list.some((b) => b.reason === 'before-autopost')) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  });
  assert.ok(kept, 'a before-autopost backup was taken');
  await h.goto('dashboard');
  await h.goto('settings');
  await page.locator('[data-testid="backups"] .badge', { hasText: 'قبل التسجيل التلقائي' }).first().waitFor({ timeout: 8000 });

  // reset needs the typed word
  await h.click('مسح كل البيانات');
  await h.settle(200);
  assert.equal(await page.locator('.modal button:has-text("امسح كل حاجة")').isDisabled(), true);
  await page.locator('.modal input[name="resetConfirm"]').fill('امسح');
  assert.equal(await page.locator('.modal button:has-text("امسح كل حاجة")').isDisabled(), false);
  await h.closeModal();
  assert.equal((await h.state()).accounts.length, 1, 'closing the dialog keeps the data');
}

async function demoData({ page, h, assert }) {
  await h.loadDemo();
  await h.goto('settings');
  noJunk(assert, await h.mainText(), 'settings demo');
  await h.shot('settings-demo.png', { fullPage: true });

  // deleting a used category explains where its transactions go
  await h.dispatch({ type: 'category/add', category: { name: 'رحلات', kind: 'expense', icon: '✈️', color: '#0ea5e9' } });
  const st0a = await h.state();
  const cat = st0a.categories.find((c) => c.name === 'رحلات');
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 50000, accountId: st0a.accounts[0].id, categoryId: cat.id, date: new Date().toISOString().slice(0, 10) } });
  await h.goto('settings');
  // the count under a category takes its Arabic number form
  const tripsRow = page.locator('#settings-categories .list-item', { hasText: 'رحلات' });
  assert.ok((await tripsRow.innerText()).includes('معاملة واحدة'), await tripsRow.innerText());
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 20000, accountId: st0a.accounts[0].id, categoryId: cat.id, date: new Date().toISOString().slice(0, 10) } });
  assert.ok((await tripsRow.innerText()).includes('معاملتين'), await tripsRow.innerText());
  const st0 = await h.state();
  assert.ok(cat, 'custom category exists');
  const before = st0.transactions.filter((t) => t.categoryId === cat.id).length;
  await page.locator(`button[aria-label="حذف ${cat.name}"]`).click();
  await h.expectText('هتتنقل لتصنيف');
  await h.click('احذف');
  await h.settle(150);
  const st1 = await h.state();
  assert.equal(st1.transactions.filter((t) => t.categoryId === 'exp_other').length >= before, true);
  await h.click('تراجع');
  await h.settle(150);
  assert.ok((await h.state()).categories.some((c) => c.id === cat.id));

  // backup export (plain), import round trip
  await page.locator('#settings-data input[name="backupPassword"]').fill('');
  const plain = await download(page, () => page.locator('button:has-text("تنزيل نسخة احتياطية")').click());
  assert.match(plain.name, /^mizan-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await h.expectToast('اتحفظت النسخة الاحتياطية');
  assert.ok((await h.state()).settings.lastBackupAt, 'lastBackupAt is set after an export');
  const txCount = (await h.state()).transactions.length;
  // the import dialog says how many transactions would be replaced, in the right number form (11+: singular noun)
  await page.locator('input[name="importFile"]').setInputFiles(plain.file);
  await h.expectText(`بياناتك دلوقتي (${txCount} معاملة) هتتحوّل لبيانات الملف`);
  await h.closeModal();
  assert.equal((await h.state()).transactions.length, txCount, 'closing the import dialog changes nothing');
  await h.dispatch({ type: 'state/reset' });
  await h.finishOnboarding();
  await h.goto('settings');
  await page.locator('input[name="importFile"]').setInputFiles(plain.file);
  await h.expectText('استيراد نسخة احتياطية');
  await h.expectText('فترة المعاملات');
  await h.shot('import-summary.png');
  await h.click('استبدل بياناتي');
  await h.expectToast('تم الاستيراد');
  assert.equal(await page.locator('.toast', { hasText: 'اتم الاستيراد' }).count(), 0, 'the import toast says تم الاستيراد');
  assert.equal((await h.state()).transactions.length, txCount);
  // after another change its undo is refused, and the warning says where the data from before the import is kept
  await h.dispatch({ type: 'settings/update', patch: { payday: 3 } });
  await page.locator('.toast', { hasText: 'تم الاستيراد' }).last().locator('.toast-action').click();
  await h.expectToast('«النسخ التلقائية»');
  assert.equal((await h.state()).transactions.length, txCount, 'the refused undo keeps the imported data');

  // a broken file is refused with an Arabic message
  const bad = tmp('bad.json');
  fs.writeFileSync(bad, 'مش json');
  await page.locator('input[name="importFile"]').setInputFiles(bad);
  await h.expectToast('الملف ليس ملف نسخة احتياطية صالحًا');
  assert.equal((await h.state()).transactions.length, txCount);

  // a file far bigger than any backup is refused before it is read (a sparse 21 MB file: no disk used)
  const huge = tmp('huge.json');
  fs.writeFileSync(huge, '');
  fs.truncateSync(huge, 21 * 1024 * 1024);
  await page.locator('input[name="importFile"]').setInputFiles(huge);
  await h.expectToast('الملف كبير قوي (أكتر من 20 ميجا)');
  assert.equal(await page.locator('.modal-backdrop.is-open').count(), 0, 'no import dialog for a huge file');
  assert.equal((await h.state()).transactions.length, txCount);

  // encrypted export: short password rejected, then a good one, then import with a wrong and a right password
  await page.locator('#settings-data input[name="backupPassword"]').fill('123');
  await page.locator('button:has-text("تنزيل نسخة احتياطية")').click();
  await h.expectText('8 حروف على الأقل');
  await page.locator('#settings-data input[name="backupPassword"]').fill('kalima-sirr-1');
  const enc = await download(page, () => page.locator('button:has-text("تنزيل نسخة احتياطية")').click());
  assert.match(enc.name, /\.enc\.json$/);
  assert.ok(!fs.readFileSync(enc.file, 'utf8').includes('بنك'), 'the encrypted file hides the data');
  await h.dispatch({ type: 'state/reset' });
  await h.finishOnboarding();
  await h.goto('settings');
  await page.locator('input[name="importFile"]').setInputFiles(enc.file);
  await h.expectText('نسخة مشفّرة');
  await page.locator('.modal input[name="importPassword"]').fill('wrong-password');
  await h.submit();
  await h.expectText('كلمة السر');
  await page.locator('.modal input[name="importPassword"]').fill('kalima-sirr-1');
  await h.submit();
  await h.expectText('فترة المعاملات');
  await h.click('استبدل بياناتي');
  await h.expectToast('تم الاستيراد');
  assert.equal(await page.locator('.toast', { hasText: 'اتم الاستيراد' }).count(), 0, 'the import toast says تم الاستيراد');
  assert.equal((await h.state()).transactions.length, txCount);

  // CSV of everything. It holds the transactions only and the import refuses it, so it is not a backup (D2): the last
  // backup date, its warning and the backup reminder stay as they were (here a backup 40 days old)
  const { computeInsights } = await esm('src/domain/insights.js');
  const [old, today] = await daysAgo(page, 40, 0);
  const oldBackup = `${old}T10:00:00.000Z`;
  await h.dispatch({ type: 'settings/update', patch: { lastBackupAt: oldBackup } });
  const reminded = async () => computeInsights(await h.state(), today).some((i) => i.id === 'backup');
  assert.ok(await reminded(), 'a 40-day-old backup is reminded');
  const csv = await download(page, () => page.locator('button:has-text("تصدير المعاملات (CSV)")').click());
  assert.match(csv.name, /\.csv$/);
  assert.ok(fs.readFileSync(csv.file, 'utf8').includes('التاريخ'));
  await h.expectToast('اتصدّرت المعاملات. الملف ده للجداول بس ومينفعش يرجّع بياناتك، فخد نسخة احتياطية كمان.');
  assert.equal((await h.state()).settings.lastBackupAt, oldBackup, 'a CSV export is not recorded as a backup');
  assert.ok(await reminded(), 'the backup reminder stays after a CSV export');
  const lastBackupText = await page.locator('#settings-data .settings-block', { hasText: 'آخر نسخة احتياطية' }).innerText();
  assert.ok(lastBackupText.includes('منذ 40 يومًا') && lastBackupText.includes('عدّى وقت على آخر نسخة') && !lastBackupText.includes('(اليوم)'),
    `the last backup is still the old one:\n${lastBackupText}`);
  await h.shot('settings-csv-export.png');
  const refusedBefore = await page.locator('.toast', { hasText: 'الملف ليس ملف نسخة احتياطية صالحًا' }).count();
  await page.locator('input[name="importFile"]').setInputFiles(csv.file);
  await page.waitForFunction(([t, n]) => [...document.querySelectorAll('.toast')].filter((e) => e.textContent.includes(t)).length > n,
    ['الملف ليس ملف نسخة احتياطية صالحًا', refusedBefore], { timeout: 8000 });
  assert.equal(await page.locator('.modal-backdrop.is-open').count(), 0, 'the CSV cannot be imported back');

  // automatic backups are listed and can be restored
  await h.goto('settings');
  await page.waitForSelector('[data-testid="backups"] [data-backup-id]', { timeout: 8000 });
  const n = await page.locator('[data-testid="backups"] [data-backup-id]').count();
  assert.ok(n >= 1);
  const backupsText = await page.locator('[data-testid="backups"]').innerText();
  assert.ok(backupsText.includes('قبل استبدال البيانات') && !/before-|autopost|corrupt/.test(backupsText), `backup reasons are labelled:\n${backupsText}`);
  await page.locator('[data-testid="backups"] [data-backup-id] button:has-text("استرجاع")').first().click();
  await h.expectText('استرجاع نسخة');
  await h.closeModal();

  // demo load asks for confirmation
  await h.click('حمّل بيانات تجريبية');
  await h.expectText('هنستبدل بياناتك الحالية');
  await h.click('استبدل ببيانات تجريبية');
  await h.expectToast('اتحمّلت البيانات التجريبية');

  // reports
  await h.goto('reports');
  noJunk(assert, await h.mainText(), 'reports demo');
  await h.expectText('التدفق النقدي');
  // the period tabs control the report under them, the category tabs the breakdown under them
  assert.ok((await assertTabPanel(page, assert, 'فترة التقرير', 'reports periods')).text.includes('التدفق النقدي'), 'the period panel holds the report');
  for (const p of ['هذا الشهر', '6 شهور', '12 شهر', 'هذه السنة', 'آخر 3 شهور']) { await h.click(p); noJunk(assert, await h.mainText(), `reports ${p}`); }
  await page.getByRole('tab', { name: 'الدخل', exact: true }).click();
  await h.settle(150);
  await h.expectText('منين جه دخلك');
  const incomePanel = await assertTabPanel(page, assert, 'نوع التصنيفات', 'reports categories');
  assert.ok(incomePanel.tab === 'الدخل' && incomePanel.text.includes('إجمالي الدخل'), `the income tab controls its breakdown: ${incomePanel.text.slice(0, 120)}`);
  await page.getByRole('tab', { name: 'المصروفات', exact: true }).click();
  await h.settle(150);
  await h.expectText('أكبر 5 مصروفات');
  await h.expectText('الزكاة والصدقات');
  await h.shot('reports-demo.png', { fullPage: true });
  const rep = await download(page, () => page.locator('button:has-text("تصدير المعاملات CSV")').click());
  assert.match(rep.name, /^mizan-transactions-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
  await h.expectToast('اتصدّرت');
  assert.match(await page.locator('.toast', { hasText: 'اتصدّرت' }).last().innerText(), /اتصدّرت (?:معاملة واحدة|معاملتين|\d+ معاملات|\d{2,} معاملة)/);

  // reports empty state
  await h.dispatch({ type: 'state/reset' });
  await h.finishOnboarding();
  await h.goto('reports');
  await h.expectText('مفيش بيانات نعمل منها تقارير');
}

// needs SPEC 13 domain: the riyal account, the rate form and a riyal recurring rule
async function saudi({ page, h, assert }) {
  await h.dispatch({ type: 'account/add', account: { name: 'الراجحي', type: 'bank', openingBalance: 500000, currency: 'SAR' } });
  await h.goto('settings');
  await h.expectText('ريال سعودي (ر.س)');
  await h.expectText('1 ريال =');
  await page.locator('[data-currency="SAR"] input[name="fxRate_SAR"]').fill('14.5');
  await page.locator('[data-currency="SAR"] button:has-text("حفظ السعر")').click();
  await h.expectToast('اتحفظ سعر الصرف');
  const rate = (await h.state()).settings.fxRates.find((r) => r.currency === 'SAR');
  assert.equal(rate.rate, 14.5);
  // the rate in the app's number style (as on the accounts and transfer screens), Arabic digits included
  await h.expectText('1 ريال = 14.5 جنيه');
  await h.dispatch({ type: 'settings/update', patch: { digits: 'arab' } });
  await h.expectText('١ ريال = ١٤٫٥ جنيه');
  await h.dispatch({ type: 'settings/update', patch: { digits: 'latn' } });
  await page.locator('[data-currency="SAR"] input[name="fxRate_SAR"]').fill('0');
  await page.locator('[data-currency="SAR"] button:has-text("حفظ السعر")').click();
  await h.expectText('اكتب سعرًا صحيحًا');
  await page.locator('[data-currency="SAR"] summary').click();
  await page.locator('[data-currency="SAR"] .settings-fx-hist button').first().click();
  await h.expectToast('اتحذف السعر');
  await h.click('تراجع');
  await h.settle(150);
  assert.ok((await h.state()).settings.fxRates.some((r) => r.currency === 'SAR'));

  // recurring rule on the riyal account: amount shows ر.س
  await h.click('معاملة متكررة جديدة');
  await h.fill('name', 'إيجار الرياض');
  await h.fill('accountId', 'الراجحي (ريال سعودي)');
  await page.locator('.modal [data-name="amount"] input').fill('1500');
  await h.expectText('ر.س');
  await h.submit();
  await h.expectToast('اتضافت المعاملة المتكررة');
  const row = page.locator('.settings-rule', { hasText: 'إيجار الرياض' });
  assert.match(await row.innerText(), /ر\.س/);
  assert.equal((await h.state()).recurring.find((r) => r.name === 'إيجار الرياض').template.amount, 150000);

  // base currency change asks first
  await page.locator('select[name="baseCurrency"]').selectOption('SAR');
  await h.expectText('تغيير العملة الأساسية');
  await h.click('غيّر العملة');
  await h.settle(200);
  assert.equal((await h.state()).settings.currency, 'SAR');
}

async function claudeMode({ openApp, assert, shotsDir }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.loadDemo();
  await h.goto('settings');
  await h.expectText('ميزان مع Claude');
  await h.expectText('في حسابك على Claude ومتزامنة على أجهزتك');
  // the latest requests from chats: none yet
  await h.expectText('آخر طلبات Claude');
  await h.expectText('مفيش طلبات من Claude لسه');
  await h.expectText('سجّل في ميزان: دفعت 300 ريال إيجار');
  await h.expectText('كام فلوسي المركونة؟');
  assert.equal(await page.locator('[data-testid="link-block"]').count(), 0, 'no linked file inside Claude');
  assert.equal(await page.locator('button:has-text("اسأل ميزان")').count() > 0, true);
  await h.shot('settings-claude.png', { fullPage: true });

  await page.locator('button:has-text("تنزيل نسخة احتياطية")').click();
  await h.expectToast('اتحفظت النسخة الاحتياطية');
  let files = await h.fake('downloads');
  assert.equal(files.length, 1);
  assert.match(files[0].filename, /^mizan-backup-.*\.json$/);
  const backedUpAt = (await h.state()).settings.lastBackupAt;
  assert.ok(backedUpAt, 'the JSON backup is recorded');
  await page.waitForTimeout(20); // a CSV export that set lastBackupAt would now give a later time
  await page.locator('button:has-text("تصدير المعاملات (CSV)")').first().click();
  await h.expectToast('اتصدّرت المعاملات');
  files = await h.fake('downloads');
  assert.match(files[1].filename, /\.csv$/);
  assert.equal((await h.state()).settings.lastBackupAt, backedUpAt, 'the CSV export is not recorded as a backup');

  await h.goto('reports');
  await page.locator('button:has-text("تصدير المعاملات CSV")').click();
  await h.settle(500);
  assert.equal((await h.fake('downloads')).length, 3);

  await h.goto('settings');
  await page.waitForSelector('[data-testid="backups"]', { timeout: 8000 });
  await h.settle(300);
  noJunkText(assert, await h.mainText());

  // requests queued from chats are listed with their outcome: applied ones green, refused ones red with the reason
  const st = await h.state();
  const account = st.accounts.find((a) => !a.archived);
  const victim = st.transactions.find((t) => t.type === 'expense');
  const [today] = await daysAgo(page, 0);
  await h.fake('queueInbox', { type: 'tx/add', payload: { tx: { type: 'expense', amount: 30000, accountId: account.id, date: today, note: 'إيجار' } } }, { note: 'دفعت 300 جنيه إيجار' });
  await h.fake('queueInbox', { type: 'state/reset', payload: {} }, { note: 'امسح كل حاجة' });
  await h.fake('queueInbox', { type: 'tx/delete', payload: { id: victim.id } }, { note: 'امسح مصروف القهوة' });
  const requests = page.locator('[data-testid="claude-requests"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="claude-requests"] [data-request-id]').length === 3, null, { timeout: 15000 });
  assert.equal(await requests.locator('[data-status="applied"]').count(), 2);
  const added = await requests.locator('[data-status="applied"]', { hasText: 'دفعت 300 جنيه إيجار' }).innerText();
  assert.ok(added.includes('اتنفّذ') && added.includes('تسجيل معاملة'), added);
  const refusedRow = requests.locator('[data-status="rejected"]');
  assert.equal(await refusedRow.count(), 1);
  const refusedText = await refusedRow.innerText();
  assert.ok(refusedText.includes('امسح كل حاجة') && refusedText.includes('اترفض'), refusedText);
  assert.equal(await refusedRow.locator('.settings-request-error').innerText(), 'نوع العملية دي مش مسموح بيه من Claude');
  assert.equal(await requests.locator('[data-status="applied"] .settings-request-error').count(), 0, 'no reason under an applied request');
  assert.equal(await requests.locator('.badge-success', { hasText: 'اتنفّذ' }).count(), 2);
  assert.equal(await requests.locator('.badge-danger', { hasText: 'اترفض' }).count(), 1);
  // the deletion was the day's first change to recorded data: a backup was taken first, labelled in the list
  await page.locator('[data-testid="backups"] .badge', { hasText: 'قبل طلبات Claude' }).first().waitFor({ timeout: 8000 });
  // only the newest 10 are listed, newest first (older handled requests, as another device would leave them)
  const base = Date.now() - 60 * 60 * 1000;
  for (let i = 0; i < 12; i += 1) {
    const at = new Date(base + i * 60000).toISOString();
    await h.fake('remoteSet', `data/users/${h.claudeUid()}/lists/inbox/older${i}`, {
      createdAt: at, source: 'claude', note: `طلب قديم ${i}`, status: 'applied', appliedAt: at, action: { type: 'goal/add', payload: {} },
    });
  }
  await page.waitForFunction(() => document.querySelector('[data-testid="claude-requests"] [data-request-id="older11"]'), null, { timeout: 8000 });
  const shown = await requests.locator('[data-request-id]').evaluateAll((els) => els.map((e) => e.dataset.requestId));
  assert.equal(shown.length, 10, `10 requests listed: ${shown}`);
  assert.deepEqual(shown.slice(3), ['older11', 'older10', 'older9', 'older8', 'older7', 'older6', 'older5'], `newest first: ${shown}`);
  assert.ok((await requests.locator('[data-request-id="older11"]').innerText()).includes('إضافة هدف'), 'the action is named when the request has a note');
  await page.locator('#settings-claude').scrollIntoViewIfNeeded();
  await page.locator('#settings-claude').screenshot({ path: path.join(shotsDir, 'settings-claude-requests.png'), style: NO_CHROME });
  noJunkText(assert, await h.mainText());
}
function noJunkText(assert, t) { noJunk(assert, t, 'claude settings'); }

// D1: the saved data cannot be read (in Claude, listing its data docs fails while its profile reads): the store keeps an
// empty stand-in page, read-only, and nothing in the data card may write over the unread data (demo, reset, import,
// restore, which the store refuses too) or export the empty page; «إعادة المحاولة» in the banner brings the data back.
async function unreadData({ openApp, assert, shotsDir }) {
  const app = await openApp({ claude: true });
  const { page, context, h } = app;
  await h.loadDemo();
  await h.dispatch({ type: 'account/add', account: { name: 'حسابي الحقيقي', type: 'bank', openingBalance: 123456700 } });
  assert.equal(await page.evaluate(() => window.__mizan.store.flush()), true);
  /** The stored profile's savedAt, the accounts it points to and the number of backup docs. */
  const stored = () => page.evaluate((p) => {
    const d = window.__fakeClaude.data;
    const prof = d[`${p}/profile`];
    const names = [];
    for (const [part, id] of Object.entries((prof && prof.docs) || {})) {
      if (part.startsWith('accounts')) for (const a of ((d[`${p}/lists/data/${id}`] || {}).items || [])) names.push(a.name);
    }
    return { savedAt: prof && prof.savedAt, names, backups: Object.keys(d).filter((k) => k.startsWith(`${p}/lists/backups/`)).length };
  }, `data/users/${h.claudeUid()}`);
  const before = await stored();
  assert.ok(before.names.includes('حسابي الحقيقي'), JSON.stringify(before));
  // from the next page load on, listing the data docs fails ('unavailable') until the page clears the flag
  await context.addInitScript(() => {
    window.__failDataDocs = true;
    const use = window.claude.use.bind(window.claude);
    window.claude.use = async (name) => {
      const cap = await use(name);
      if (name !== 'db') return cap;
      return {
        ...cap,
        collection(p) {
          const c = cap.collection(p);
          if (!String(p).endsWith('/lists/data')) return c;
          return { ...c, get: () => (window.__failDataDocs ? Promise.reject({ code: 'unavailable', message: 'unavailable' }) : c.get()) };
        },
      };
    };
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 30000 });
  await page.waitForFunction(() => window.__mizan && window.__mizan.store.status().kind !== 'loading', null, { timeout: 30000 });
  const st = await page.evaluate(() => window.__mizan.store.status());
  assert.ok(st.readOnly && st.loadFailed, `read-only after the failed load: ${JSON.stringify(st)}`);
  const banner = page.locator('.app-banner[data-banner="readonly"]');
  assert.ok((await banner.innerText()).includes('البيانات مفتوحة للقراءة بس'));

  await h.goto('settings', { section: 'data' });
  await h.expectText('الحفظ متوقف لأن بياناتك المحفوظة متقرتش. دوس «إعادة المحاولة» اللي فوق الصفحة الأول.');
  const card = page.locator('#settings-data');
  for (const label of ['تنزيل نسخة احتياطية', 'استيراد نسخة', 'تصدير المعاملات (CSV)', 'حمّل بيانات تجريبية', 'مسح كل البيانات']) {
    assert.ok(await card.locator('button', { hasText: label }).first().isDisabled(), `«${label}» waits until the data is read`);
  }
  // the empty stand-in's settings do not say when the last backup was, nor ask for one that cannot be taken now
  const whereText = await card.locator('.settings-block', { hasText: 'مكان البيانات' }).innerText();
  assert.ok(whereText.includes('مش معروف لسه') && !whereText.includes('لسه مفيش') && !whereText.includes('خد نسخة احتياطية'), whereText);
  await page.waitForSelector('[data-testid="backups"] [data-backup-id]', { timeout: 8000 });
  const restores = await page.evaluate(() => [...document.querySelectorAll('[data-testid="backups"] [data-backup-id] button')]
    .filter((b) => b.textContent.includes('استرجاع')).map((b) => b.disabled));
  assert.ok(restores.length >= 1 && restores.every(Boolean), `every «استرجاع» waits until the data is read: ${restores}`);
  // the store refuses by itself too (the path of the demo button, the import, the restore and the reset)
  const refused = await page.evaluate(() => { try { window.__mizan.loadDemo(); return null; } catch (e) { return e.message; } });
  assert.equal(refused, 'بياناتك المحفوظة لسه متقرتش، فمش هنكتب فوقها. دوس «إعادة المحاولة» اللي فوق الصفحة الأول.');
  await page.waitForTimeout(600);
  assert.deepEqual(await stored(), before, 'nothing was written: no new profile, no backup of the empty page');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: path.join(shotsDir, 'settings-data-unread.png'), style: NO_CHROME });

  // the data docs read again: «إعادة المحاولة» brings the data back and the card works again
  await page.evaluate(() => { window.__failDataDocs = false; });
  await banner.locator('button', { hasText: 'إعادة المحاولة' }).click();
  await h.expectToast('اتحمّلت بياناتك');
  const after = await page.evaluate(() => window.__mizan.store.status());
  assert.ok(!after.readOnly && !after.loadFailed, JSON.stringify(after));
  assert.ok((await h.state()).accounts.some((a) => a.name === 'حسابي الحقيقي'));
  await h.settle(200);
  assert.equal(await page.locator('#settings-data', { hasText: 'متقرتش' }).count(), 0, 'the notice is gone');
  for (const label of ['حمّل بيانات تجريبية', 'استيراد نسخة', 'مسح كل البيانات']) {
    assert.ok(!(await card.locator('button', { hasText: label }).first().isDisabled()), `«${label}» works again`);
  }
}

module.exports = {
  name: 'settings',
  async run(c) {
    await basics(c);
    await demoData(c);
    await claudeMode(c);
    await unreadData(c);
    await c.h.dispatch({ type: 'state/reset' });
    await c.h.finishOnboarding();
    // needs SPEC 13 domain: runs for real once fx/setRate and account currency exist in the reducer.
    const landed = await c.h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 14.5, date: '2026-01-01' }).then(() => true, () => false);
    if (landed) await saudi(c);
    else console.warn('settings: SAR steps skipped, needs SPEC 13 domain (fx/setRate not in reducer yet)');
  },
};
