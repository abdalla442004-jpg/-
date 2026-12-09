// Transactions + accounts journey: every form of the two screens end to end (create, edit, validation, delete + undo),
// the screens updating, a Saudi-riyal case (needs the SPEC 13 domain) and a run inside fake Claude.
const modalGone = (page) => page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
const modalText = (page) => page.locator('.modal').last().innerText();
const txs = async (h) => (await h.state()).transactions;

async function expectModalText(page, text) {
  await page.waitForFunction((t) => { const m = document.querySelectorAll('.modal'); return m.length && m[m.length - 1].innerText.includes(t); }, text, { timeout: 6000 })
    .catch(() => { throw new Error(`modal text not found: ${text}`); });
}

async function pickCategory(page, name) {
  await page.locator('.modal').last().getByRole('radio', { name }).first().click();
}

async function clickRow(page, h, n = 0) {
  const row = page.locator('.transactions-row').nth(n);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // toasts float over the list
  await row.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await h.settle(150);
  await row.click({ timeout: 8000 });
}

async function openFab(page, h) {
  await h.click('.fab');
  await page.waitForSelector('.modal .transactions-form', { timeout: 6000 });
  await h.settle(40);
}

async function normalMode({ page, h, assert, errors }) {
  await h.finishOnboarding();
  await h.goto('transactions');
  await h.expectText('لسه مسجّلتش أي معاملة');

  // ----- no account yet: the form sends the user to create one, then reopens ---------------------------------
  await h.click('.fab');
  await expectModalText(page, 'محتاج حساب الأول');
  await h.click('إضافة حساب');
  await expectModalText(page, 'حساب جديد');
  await h.submit();
  await expectModalText(page, 'اسم الحساب مطلوب'); // validation shown in Arabic on the field
  await h.fill('name', 'كاش اختبار');
  await h.fill('openingBalance', '5000');
  await h.submit();
  await h.expectToast('اتضاف الحساب');
  await page.waitForSelector('.modal .transactions-form', { timeout: 6000 });
  let st = await h.state();
  assert.equal(st.accounts.length, 1);
  assert.equal(st.accounts[0].openingBalance, 500000);

  // ----- add an expense: validation first, then Arabic digits --------------------------------------------------
  await h.submit();
  await expectModalText(page, 'المبلغ لازم يكون رقم صحيح أكبر من صفر');
  await h.fill('amount', '١٥٠');
  await pickCategory(page, 'أكل وبقالة');
  await h.fill('note', 'غدا');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  let list = await txs(h);
  assert.equal(list.length, 1);
  assert.equal(list[0].amount, 15000);
  assert.equal(list[0].categoryId, 'exp_food');
  await h.expectText('غدا');
  assert.match(await h.mainText(), /أكل وبقالة/);
  await h.shot('01-list.png');

  // ----- edit ------------------------------------------------------------------------------------------------
  await clickRow(page, h);
  await expectModalText(page, 'تعديل معاملة');
  await h.fill('amount', '175');
  await h.submit();
  await h.expectToast('اتحفظت التعديلات');
  await modalGone(page);
  assert.equal((await txs(h))[0].amount, 17500);

  // ----- delete + undo -----------------------------------------------------------------------------------------
  await clickRow(page, h);
  await expectModalText(page, 'تعديل معاملة');
  await page.locator('.modal').last().getByRole('button', { name: 'حذف' }).click();
  await expectModalText(page, 'حذف المعاملة');
  await h.click('احذف');
  await h.expectToast('اتحذف');
  assert.equal((await txs(h)).length, 0);
  await h.expectText('لسه مسجّلتش أي معاملة');
  await page.locator('.toast', { hasText: 'اتحذف' }).getByRole('button', { name: 'تراجع' }).click();
  await h.settle(80);
  assert.equal((await txs(h)).length, 1);

  // ----- save and add another keeps the form open --------------------------------------------------------------
  await openFab(page, h);
  await h.fill('type', 'دخل');
  await h.fill('amount', '3000');
  await pickCategory(page, 'راتب');
  await page.locator('.modal').last().getByRole('button', { name: 'حفظ وإضافة آخر' }).click();
  await h.settle(100);
  assert.equal((await txs(h)).length, 2);
  assert.equal(await page.locator('.modal').count(), 1, 'form stays open');
  assert.equal(await page.locator('.modal [data-name="amount"] input').inputValue(), '', 'amount cleared');
  assert.equal(await page.locator('.modal [data-name="note"], .modal input[name="note"]').first().inputValue(), '');
  await h.closeModal();

  // ----- transfer between two accounts, other types ------------------------------------------------------------
  await h.dispatch({ type: 'account/add', account: { name: 'بنك اختبار', type: 'bank', openingBalance: 100000 } });
  await openFab(page, h);
  await h.fill('type', 'تحويل');
  await h.fill('amount', '1000');
  await h.submit();
  await expectModalText(page, 'اختار الحساب اللي هتحوّل له');
  await h.fill('toAccountId', 'بنك اختبار');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  list = await txs(h);
  assert.equal(list.filter((t) => t.type === 'transfer').length, 1);
  assert.match(await h.mainText(), /تحويل إلى بنك اختبار/);

  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'charity');
  await expectModalText(page, 'تطهير مال غير مشروع');
  await h.fill('amount', '100');
  await page.locator('.modal').last().locator('label.toggle').click();
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  assert.equal((await txs(h)).find((t) => t.type === 'charity').purification, true);

  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'adjust');
  await page.locator('.modal').last().getByRole('radio', { name: 'نقص من الرصيد' }).click();
  await h.fill('amount', '50');
  await h.submit();
  await modalGone(page);
  assert.equal((await txs(h)).find((t) => t.type === 'adjust').direction, 'out');

  // ----- filters, search, month switcher, CSV ------------------------------------------------------------------
  await h.goto('transactions');
  await page.locator('input[name="q"]').fill('غدا');
  await h.settle(300);
  assert.equal(await page.locator('.transactions-row').count(), 1);
  await page.locator('input[name="q"]').fill('لا يوجد شيء بهذا الاسم');
  await h.settle(300);
  await h.expectText('مفيش معاملات بالشكل ده');
  await h.click('مسح الفلاتر');
  assert.ok((await page.locator('.transactions-row').count()) >= 5);
  await page.locator('select[name="type"]').selectOption('income');
  await h.settle(60);
  assert.equal(await page.locator('.transactions-row').count(), 1);
  await page.locator('select[name="type"]').selectOption('');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), h.click('تصدير CSV')]);
  assert.match(download.suggestedFilename(), /\.csv$/);
  await h.click('الشهر اللي فات');
  await h.expectText('مفيش معاملات في الشهر ده');
  await h.click('الشهر الحالي');
  assert.ok((await page.locator('.transactions-row').count()) >= 5);

  // ----- accounts screen -------------------------------------------------------------------------------------------
  await h.goto('accounts');
  await h.expectText('كاش اختبار');
  await h.expectText('إجمالي فلوسك السائلة');
  await h.expectText('تشغيلي');
  const card = (name) => page.locator('.accounts-card', { hasText: name });
  await card('كاش اختبار').getByRole('button', { name: 'تسوية الرصيد' }).click();
  await expectModalText(page, 'الرصيد المسجّل في ميزان');
  await h.submit();
  await expectModalText(page, 'اكتب الرصيد الفعلي');
  await h.fill('real', '99999');
  await expectModalText(page, 'هتتسجل زيادة');
  await h.submit();
  await h.expectToast('اتسوّى الرصيد');
  await modalGone(page);
  const adj = (await txs(h)).filter((t) => t.type === 'adjust' && t.note === 'تسوية رصيد');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].direction, 'in');
  // equal balance: nothing is recorded
  await card('كاش اختبار').getByRole('button', { name: 'تسوية الرصيد' }).click();
  await h.fill('real', '99999');
  await expectModalText(page, 'الرصيد مظبوط');
  await h.submit();
  await h.expectToast('الرصيد مظبوط');
  assert.equal((await txs(h)).filter((t) => t.note === 'تسوية رصيد').length, 1);

  // edit: currency is locked once the account has transactions (needs SPEC 13 domain for the lock itself)
  await card('بنك اختبار').getByRole('button', { name: 'تعديل' }).click();
  await expectModalText(page, 'تعديل الحساب');
  assert.equal(await page.locator('.modal select[name="currency"]').isDisabled(), true);
  await h.fill('name', 'بنك اختبار ٢');
  await h.submit();
  await h.expectToast('اتحفظت التعديلات');
  await modalGone(page);
  await h.expectText('بنك اختبار ٢');
  // transfer shortcut prefills the source account
  await card('كاش اختبار').getByRole('button', { name: 'تحويل' }).click();
  await page.waitForSelector('.modal .transactions-form');
  assert.equal(await page.locator('.modal select[name="accountId"]').inputValue(), (await h.state()).accounts[0].id);
  await h.closeModal();

  // delete refused (has transactions): reason in Arabic, archive offered
  await card('بنك اختبار ٢').getByRole('button', { name: 'حذف' }).click();
  await h.click('احذف');
  await expectModalText(page, 'مينفعش يتحذف');
  assert.match(await modalText(page), /عليه معاملات/);
  await h.click('أرشفة الحساب');
  await h.expectToast('اتأرشف الحساب');
  await h.expectText('الحسابات المؤرشفة');
  await page.locator('.accounts-archived summary, .accounts-archived .details-summary').first().click();
  await page.locator('.accounts-card', { hasText: 'بنك اختبار ٢' }).getByRole('button', { name: 'استرجاع' }).click();
  await h.expectToast('اتسترجع الحساب');
  // an unused account is deleted, with undo
  await h.dispatch({ type: 'account/add', account: { name: 'حساب مؤقت', type: 'cash' } });
  await card('حساب مؤقت').getByRole('button', { name: 'حذف' }).click();
  await h.click('احذف');
  await h.expectToast('اتحذف');
  assert.ok(!(await h.state()).accounts.some((a) => a.name === 'حساب مؤقت'));
  await page.locator('.toast', { hasText: 'اتحذف' }).getByRole('button', { name: 'تراجع' }).click();
  await h.settle(80);
  assert.ok((await h.state()).accounts.some((a) => a.name === 'حساب مؤقت'));
  await h.shot('02-accounts.png');

  // ----- demo data ---------------------------------------------------------------------------------------------------
  await h.loadDemo();
  await h.goto('transactions');
  assert.ok((await page.locator('.transactions-row').count()) > 5);
  await h.click('الشهر اللي فات');
  await h.settle(60);
  assert.ok((await page.locator('.transactions-row').count()) > 0);
  await h.click('الشهر الحالي');
  await h.expectText('نسبة الادخار');
  // riba interest category shows the purification hint
  await openFab(page, h);
  await h.fill('type', 'دخل');
  await pickCategory(page, 'فوائد ربوية (للتخلص منها)');
  await expectModalText(page, 'الفايدة البنكية مش دخل ليك');
  await h.closeModal();
  // editing an existing demo row opens the form with its values
  await clickRow(page, h);
  await expectModalText(page, 'تعديل معاملة');
  await h.closeModal();
  await h.goto('accounts');
  await h.expectText('صندوق الطوارئ');
  await h.expectText('عائد متوقع');
  await h.shot('03-accounts-demo.png');

  // ----- Saudi riyal (needs SPEC 13 domain: currency on accounts, toAmount on transfers, fx/setRate) ----------------
  const egp = (await h.state()).accounts.find((a) => a.name === 'حساب جاري بنك مصر');
  await h.dispatch({ type: 'account/add', account: { name: 'راجحي اختبار', type: 'bank', currency: 'SAR', openingBalance: 500000 } }); // needs SPEC 13 domain
  const sar = (await h.state()).accounts.find((a) => a.name === 'راجحي اختبار');
  assert.equal(sar.currency, 'SAR', 'the account keeps its currency'); // needs SPEC 13 domain
  await h.goto('accounts');
  await h.expectText('حسب العملة');
  assert.match(await page.locator('.accounts-card', { hasText: 'راجحي اختبار' }).innerText(), /ر\.س/);
  assert.match(await page.locator('.accounts-card', { hasText: 'راجحي اختبار' }).innerText(), /≈/);
  await h.goto('transactions');
  await openFab(page, h);
  await h.fill('type', 'تحويل');
  await h.fill('accountId', 'راجحي اختبار');
  assert.match(await page.locator('.modal [data-name="amount"]').innerText(), /ر\.س/);
  await h.fill('toAccountId', egp.name);
  await h.fill('amount', '100');
  await expectModalText(page, 'المبلغ اللي وصل');
  assert.ok(Number(await page.locator('.modal [data-name="toAmount"] input').inputValue()) > 1000, 'received amount is prefilled');
  await h.fill('toAmount', '1425');
  await expectModalText(page, 'سعر التحويل: 1 ريال = 14.25 جنيه');
  await h.click('احفظه كسعر النهارده');
  await h.expectToast('اتحفظ سعر');
  assert.ok((await h.state()).settings.fxRates.some((r) => r.currency === 'SAR' && Math.abs(r.rate - 14.25) < 1e-6));
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  const cross = (await txs(h)).find((t) => t.type === 'transfer' && t.accountId === sar.id);
  assert.equal(cross.toAmount, 142500);
  await h.goto('transactions');
  assert.match(await h.mainText(), /ر\.س/);
  assert.ok((await page.locator('.transactions-note').count()) === 1, 'currency note under the totals');
  await h.shot('04-sar.png');
  assert.deepEqual(errors, []);
}

async function claudeMode({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: 100000 } });
  await h.goto('transactions');
  await openFab(page, h);
  assert.ok(await page.getByRole('button', { name: /اكتبها بكلامك/ }).count(), 'smart entry button when sample exists');
  await h.fill('amount', '75');
  await pickCategory(page, 'أكل وبقالة');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  await h.click('تصدير CSV');
  await h.expectToast('اتجهّز ملف المعاملات');
  const files = await h.fake('downloads');
  assert.ok(files.some((f) => /\.csv$/.test(f.filename)), 'CSV went through the Claude downloads capability');

  const plain = await openApp({ claude: true, features: { sample: false } });
  await plain.h.finishOnboarding();
  await plain.h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash' } });
  await plain.h.goto('transactions');
  await openFab(plain.page, plain.h);
  assert.equal(await plain.page.getByRole('button', { name: /اكتبها بكلامك/ }).count(), 0, 'no smart entry without sample');
}

module.exports = {
  name: 'transactions',
  async run(ctx) {
    await claudeMode(ctx);
    await normalMode(ctx);
  },
};
