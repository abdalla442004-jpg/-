// Settings + reports journey: immediate saves with validation, the digits sample, risk quiz, custom allocation and
// expected returns (inputs named by their class), zakat hints (no unverified positions), categories (add, edit,
// delete + undo), recurring rules (add, post, skip, pause, delete + undo), backup export / import (plain, encrypted,
// broken, too big), reports, the Saudi riyal rate and recurring flow (needs SPEC 13 domain) and the same data card
// inside fake Claude.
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

  // zakat choices
  await h.click('الفضة (595 جرام)');
  assert.equal((await h.state()).settings.nisabBasis, 'silver');
  await h.click('الحُلي فيه زكاة');
  assert.equal((await h.state()).settings.zakatJewelry, 'zakatable');
  await commit(page, h, '[data-name="hawlStartDate"] input', '2026-01-17');
  assert.equal((await h.state()).settings.hawlStartDate, '2026-01-17');
  await h.expectText('ينتهي الحول');
  // the zakat hints attribute no position to scholars or bodies without a verified page (SPEC §15.0, §15.2)
  const zakatText = await page.locator('#settings-zakat').innerText();
  assert.ok(zakatText.includes('ما اتكلمش عن الأرباح الرأسمالية') && zakatText.includes('اسأل عالم تثق فيه'), 'capital-gains hint: the standard is silent, the choice is yours');
  assert.ok(!/عند (?:كثير من |بعض )?العلماء|الأشهر في الفتاوى/.test(zakatText), `no position attributed to scholars or fatwas:\n${zakatText}`);
  const [{ findUnverifiedTerms }, { sourcesFor }] = await Promise.all([esm('tests/unit/_investTerms.js'), esm('src/core/sources.js')]);
  assert.deepEqual(findUnverifiedTerms(zakatText, sourcesFor(['aaoifi-ss21'])).map(String), [], 'the zakat card names only the standard its hint relies on');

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

  // recurring: needs an account
  await h.dispatch({ type: 'account/add', account: { name: 'بنك مصر', type: 'bank', openingBalance: 1000000 } });
  await h.click('معاملة متكررة جديدة');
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
  await h.dispatch({ type: 'state/reset' });
  await h.finishOnboarding();
  await h.goto('settings');
  await page.locator('input[name="importFile"]').setInputFiles(plain.file);
  await h.expectText('استيراد نسخة احتياطية');
  await h.expectText('فترة المعاملات');
  await h.shot('import-summary.png');
  await h.click('استبدل بياناتي');
  await h.expectToast('اتم الاستيراد');
  assert.equal((await h.state()).transactions.length, txCount);

  // a broken file is refused with an Arabic message
  const bad = tmp('bad.json');
  fs.writeFileSync(bad, 'مش json');
  await page.locator('input[name="importFile"]').setInputFiles(bad);
  await h.expectToast('نسخة');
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
  await h.expectToast('اتم الاستيراد');
  assert.equal((await h.state()).transactions.length, txCount);

  // CSV of everything
  const csv = await download(page, () => page.locator('button:has-text("تصدير المعاملات (CSV)")').click());
  assert.match(csv.name, /\.csv$/);
  assert.ok(fs.readFileSync(csv.file, 'utf8').includes('التاريخ'));

  // automatic backups are listed and can be restored
  await h.goto('settings');
  await page.waitForSelector('[data-testid="backups"] [data-backup-id]', { timeout: 8000 });
  const n = await page.locator('[data-testid="backups"] [data-backup-id]').count();
  assert.ok(n >= 1);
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
  for (const p of ['هذا الشهر', '6 شهور', '12 شهر', 'هذه السنة', 'آخر 3 شهور']) { await h.click(p); noJunk(assert, await h.mainText(), `reports ${p}`); }
  await page.getByRole('tab', { name: 'الدخل', exact: true }).click();
  await h.settle(150);
  await h.expectText('منين جه دخلك');
  await page.getByRole('tab', { name: 'المصروفات', exact: true }).click();
  await h.settle(150);
  await h.expectText('أكبر 5 مصروفات');
  await h.expectText('الزكاة والصدقات');
  await h.shot('reports-demo.png', { fullPage: true });
  const rep = await download(page, () => page.locator('button:has-text("تصدير المعاملات CSV")').click());
  assert.match(rep.name, /^mizan-transactions-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);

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

async function claudeMode({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.loadDemo();
  await h.goto('settings');
  await h.expectText('ميزان مع Claude');
  await h.expectText('في حسابك على Claude ومتزامنة على أجهزتك');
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
  await page.locator('button:has-text("تصدير المعاملات (CSV)")').first().click();
  await h.expectToast('اتصدّرت المعاملات');
  files = await h.fake('downloads');
  assert.match(files[1].filename, /\.csv$/);
  assert.ok((await h.state()).settings.lastBackupAt);

  await h.goto('reports');
  await page.locator('button:has-text("تصدير المعاملات CSV")').click();
  await h.settle(500);
  assert.equal((await h.fake('downloads')).length, 3);

  await h.goto('settings');
  await page.waitForSelector('[data-testid="backups"]', { timeout: 8000 });
  await h.settle(300);
  noJunkText(assert, await h.mainText());
}
function noJunkText(assert, t) { noJunk(assert, t, 'claude settings'); }

module.exports = {
  name: 'settings',
  async run(c) {
    await basics(c);
    await demoData(c);
    await claudeMode(c);
    await c.h.dispatch({ type: 'state/reset' });
    await c.h.finishOnboarding();
    // needs SPEC 13 domain: runs for real once fx/setRate and account currency exist in the reducer.
    const landed = await c.h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 14.5, date: '2026-01-01' }).then(() => true, () => false);
    if (landed) await saudi(c);
    else console.warn('settings: SAR steps skipped, needs SPEC 13 domain (fx/setRate not in reducer yet)');
  },
};
