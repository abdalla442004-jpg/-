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

  // ----- every option group of the form is named for screen readers: the type switch (no visible label) and the
  // category chips (the field label names the host around them, which is left unnamed so the name is heard once) ----
  const txForm = page.locator('.modal').last();
  assert.equal(await txForm.getByRole('radiogroup', { name: 'نوع المعاملة', exact: true }).count(), 1, 'the type switch is named');
  assert.equal(await txForm.getByRole('radiogroup', { name: 'التصنيف', exact: true }).count(), 1, 'the category chips are named');
  assert.equal(await txForm.getByRole('group', { name: 'التصنيف', exact: true }).count(), 0, 'the category name is not doubled');
  assert.ok(await txForm.getByRole('radiogroup', { name: 'التصنيف', exact: true }).evaluate((g) => (g.getAttribute('aria-describedby') || '')
    .split(/\s+/).some((id) => id && document.getElementById(id) && document.getElementById(id).classList.contains('field-error'))), 'the field error describes the chips');
  const unnamedGroups = () => txForm.locator('[role="radiogroup"]').evaluateAll((els) => els
    .filter((e) => e.offsetParent && !(e.getAttribute('aria-label') || '').trim() && !(e.getAttribute('aria-labelledby') || '').trim()).length);
  assert.equal(await unnamedGroups(), 0, 'no visible radio group without a name');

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

  // ... and only that deletion: when another change lands while its toast is open (a Claude request, another device),
  // the undo refuses with a warning instead of taking that later change back in its place
  const today = (await txs(h))[0].date; // the form's default date
  const cashId = (await h.state()).accounts[0].id;
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 2500, accountId: cashId, date: today, categoryId: 'exp_food', note: 'تجربة التراجع' } });
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.locator('.transactions-row', { hasText: 'تجربة التراجع' }).click();
  await expectModalText(page, 'تعديل معاملة');
  await page.locator('.modal').last().getByRole('button', { name: 'حذف' }).click();
  await expectModalText(page, 'حذف المعاملة');
  await h.click('احذف');
  await h.expectToast('اتحذف');
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 4000, accountId: cashId, date: today, categoryId: 'exp_food', note: 'طلب لاحق' } });
  await page.locator('.toast', { hasText: 'اتحذف' }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.expectToast('مقدرناش نتراجع');
  list = await txs(h);
  assert.ok(!list.some((t) => t.note === 'تجربة التراجع'), 'the deletion stays');
  const later = list.find((t) => t.note === 'طلب لاحق');
  assert.ok(later, 'the later change is kept');
  await h.dispatch({ type: 'tx/delete', id: later.id });
  assert.equal((await txs(h)).length, 1);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // toasts float over the page

  // ----- save and add another keeps the form open --------------------------------------------------------------
  await openFab(page, h);
  await h.fill('type', 'دخل');
  assert.equal(await page.locator('.modal').last().getByRole('radiogroup', { name: 'التصنيف', exact: true }).count(), 1, 'the rebuilt chips are named too');
  await h.fill('amount', '3000');
  await pickCategory(page, 'راتب');
  await page.locator('.modal').last().getByRole('button', { name: 'حفظ وإضافة آخر' }).click();
  await h.settle(100);
  assert.equal((await txs(h)).length, 2);
  assert.equal(await page.locator('.modal').count(), 1, 'form stays open');
  assert.equal(await page.locator('.modal [data-name="amount"] input').inputValue(), '', 'amount cleared');
  assert.equal(await page.locator('.modal [data-name="note"], .modal input[name="note"]').first().inputValue(), '');
  await h.closeModal();

  // ----- paying more than the account holds: a warning under the amount that never blocks saving ---------------
  // كاش اختبار now holds 5,000 − 175 + 3,000 = 7,825
  const warning = async () => (await page.locator('.modal .transactions-overdraft').innerText()).replace(/[\u2066-\u2069\u200e\u200f]/g, '').trim();
  await openFab(page, h);
  await h.fill('amount', '7825');
  assert.equal(await warning(), '', 'no warning when the balance covers the amount exactly');
  await h.fill('amount', '7826');
  await expectModalText(page, 'والمبلغ أكبر منه فالحساب هيبقى بالسالب');
  assert.match(await warning(), /«كاش اختبار» 7,825 ج\.م/, 'names the account and its balance');
  assert.match(await warning(), /\(-1 ج\.م\)/, 'and the balance it would leave');
  await h.fill('type', 'دخل');
  assert.equal(await warning(), '', 'money coming in never warns');
  await h.fill('type', 'مصروف');
  await expectModalText(page, 'هيبقى بالسالب');
  await pickCategory(page, 'أكل وبقالة');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة'); // the warning does not block saving
  await modalGone(page);
  const over = (await txs(h)).find((t) => t.amount === 782600);
  assert.ok(over, 'the payment was saved');
  // editing it: its own amount is not counted against the balance
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.locator('.transactions-row', { hasText: '7,826' }).first().click();
  await expectModalText(page, 'تعديل معاملة');
  assert.match(await warning(), /7,825 ج\.م/, 'compared with the balance before this transaction');
  await h.fill('amount', '7825');
  assert.equal(await warning(), '');
  await h.closeModal();
  await h.dispatch({ type: 'tx/delete', id: over.id });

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
  assert.equal(await page.locator('.modal').last().getByRole('radiogroup', { name: 'اتجاه التسوية', exact: true }).count(), 1, 'the direction switch is named by its field');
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
  // the hint before a balance is typed has the form's hint style
  await card('كاش اختبار').getByRole('button', { name: 'تسوية الرصيد' }).click();
  await expectModalText(page, 'اكتب الرصيد الفعلي عشان نحسب الفرق');
  assert.equal(await page.locator('.modal .accounts-diff p.field-hint').count(), 1);
  // its toast's undo takes the adjustment back right away ...
  await h.fill('real', '100000');
  await h.submit();
  await h.expectToast('اتسوّى الرصيد');
  await modalGone(page);
  await page.locator('.toast', { hasText: 'اتسوّى الرصيد' }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.settle(80);
  assert.equal((await txs(h)).filter((t) => t.note === 'تسوية رصيد').length, 1, 'undone');
  // ... but never a change that landed after it (a Claude request): it refuses and says so
  await card('كاش اختبار').getByRole('button', { name: 'تسوية الرصيد' }).click();
  await h.fill('real', '100000');
  await h.submit();
  await h.expectToast('اتسوّى الرصيد');
  await modalGone(page);
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 1000, accountId: cashId, date: today, categoryId: 'exp_food', note: 'طلب لاحق' } });
  await page.locator('.toast', { hasText: 'اتسوّى الرصيد' }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.expectToast('مقدرناش نتراجع');
  list = await txs(h);
  assert.equal(list.filter((t) => t.note === 'تسوية رصيد').length, 2, 'the adjustment stays');
  assert.ok(list.some((t) => t.note === 'طلب لاحق'), 'and so does the later change');
  for (const t of list.filter((x) => x.note === 'طلب لاحق' || (x.note === 'تسوية رصيد' && x.id !== adj[0].id))) {
    await h.dispatch({ type: 'tx/delete', id: t.id }); // back to one adjustment
  }
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // toasts float over the cards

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
  // the archive toast's undo takes back the archiving only: once another change landed, it refuses and says so
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 1000, accountId: cashId, date: today, categoryId: 'exp_food', note: 'طلب لاحق ٢' } });
  await page.locator('.toast', { hasText: 'اتأرشف الحساب' }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.expectToast('مقدرناش نتراجع');
  assert.equal((await h.state()).accounts.find((a) => a.name === 'بنك اختبار ٢').archived, true, 'still archived');
  assert.ok((await txs(h)).some((t) => t.note === 'طلب لاحق ٢'), 'the later change is kept');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // toasts float over the list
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
  // ... and that undo too takes back only the deletion: once another change landed, it refuses and says so
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await card('حساب مؤقت').getByRole('button', { name: 'حذف' }).click();
  await h.click('احذف');
  await h.expectToast('اتحذف');
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 1000, accountId: cashId, date: today, categoryId: 'exp_food', note: 'طلب لاحق ٣' } });
  await page.locator('.toast', { hasText: 'اتحذف' }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.expectToast('مقدرناش نتراجع');
  assert.ok(!(await h.state()).accounts.some((a) => a.name === 'حساب مؤقت'), 'the deletion stays');
  assert.ok((await txs(h)).some((t) => t.note === 'طلب لاحق ٣'), 'the later change is kept');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));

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
  // the by-currency card says which prices it updates (gold and silver prices have their own button elsewhere)
  const fxButton = page.locator('.accounts-bycur').getByRole('button', { name: 'تحديث سعر الصرف', exact: true });
  assert.equal(await fxButton.count(), 1);
  assert.equal(await page.locator('.accounts-bycur').getByRole('button', { name: 'تحديث الأسعار', exact: true }).count(), 0);
  await fxButton.click();
  await h.waitView('settings');
  assert.match(await page.evaluate(() => location.hash), /section=fx/);
  await h.goto('transactions');
  await openFab(page, h);
  await h.fill('type', 'تحويل');
  await h.fill('accountId', sar.id);
  // with two currencies in use, every account option names its currency
  assert.equal(await page.locator('.modal select[name="accountId"] option:checked').innerText(), 'راجحي اختبار (ر.س)');
  assert.ok(await page.locator('.modal select[name="toAccountId"] option', { hasText: `${egp.name} (ج.م)` }).count(), 'the pound account is labelled too');
  assert.match(await page.locator('.modal [data-name="amount"]').innerText(), /ر\.س/);
  await h.fill('toAccountId', egp.id);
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

  // ----- hidden amounts: what a transfer delivered and the pound value under a riyal amount blur with the rest -------
  assert.ok(await page.locator('.transactions-row .list-trailing-sub', { hasText: 'وصل' }).count(), 'the transfer shows what it delivered');
  assert.ok(await page.locator('.transactions-row .list-trailing-sub', { hasText: '≈' }).count(), 'a riyal row shows its value in pounds');
  await h.dispatch({ type: 'settings/update', patch: { hideAmounts: true } });
  await h.settle(60);
  const readableAmounts = await page.$$eval('.transactions-row .list-trailing-sub', (els) => els.filter((el) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!/\d/.test(n.textContent)) continue;
      let blurred = false;
      for (let p = n.parentElement; p && !blurred && p !== el.parentElement; p = p.parentElement) blurred = getComputedStyle(p).filter.includes('blur');
      if (!blurred) return true;
    }
    return false;
  }).length);
  assert.equal(readableAmounts, 0, 'no amount under a row stays readable');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // toasts float over the rows
  await page.locator('.transactions-row', { hasText: 'وصل' }).first().evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await h.shot('04b-sar-hidden.png');
  await h.dispatch({ type: 'settings/update', patch: { hideAmounts: false } });

  // ----- purification is owed per currency: the hint shows what is left in the paying account's currency -----------
  const purifyHint = async () => (await page.locator('.modal [data-field="purification"] .field-hint').innerText()).replace(/[⁦-⁩‎‏]/g, '');
  const openPurification = async () => {
    await openFab(page, h);
    await h.fill('type', 'أنواع أخرى');
    await h.fill('otherType', 'charity');
    await page.locator('.modal').last().locator('label.toggle').click();
  };
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: 5000, accountId: sar.id, date: cross.date, categoryId: 'inc_interest', note: 'فايدة اختبار' } });
  const ribaSar = (await txs(h)).find((t) => t.note === 'فايدة اختبار');
  await openPurification();
  await h.fill('accountId', sar.id);
  assert.match(await purifyHint(), /المتبقي عليك تتخلص منه بالريال \(50 ر\.س\)/, 'what is left in riyals, not the total in pounds');
  assert.equal(await page.locator('.modal [data-field="purification"] .field-hint .sensitive').count(), 1, 'the amount blurs with the others');
  await h.fill('accountId', egp.id); // the hint follows the account
  assert.match(await purifyHint(), /المتبقي عليك تتخلص منه بالجنيه \([\d,.]+ ج\.م\)/, 'what is left in pounds');
  await h.fill('accountId', sar.id);
  await h.fill('amount', '50');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  const disposal = (await txs(h)).find((t) => t.type === 'charity' && t.purification && t.accountId === sar.id);
  assert.equal(disposal.amount, 5000);
  // nothing is left in riyals now: a riyal payment goes, converted, to what is left in pounds
  await openPurification();
  await h.fill('accountId', sar.id);
  assert.match(await purifyHint(), /مفيش عليك تطهير بالريال، فالمبلغ هيتحوّل بسعر يوم الدفع ويتخصم من المتبقي بالجنيه \([\d,.]+ ج\.م\)/);
  await h.closeModal();
  // editing the disposal: what was left before it, so the hint says what it settles
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.locator('.transactions-row', { hasText: 'راجحي اختبار' }).filter({ hasText: 'تطهير مال غير مشروع' }).first().click();
  await expectModalText(page, 'تعديل معاملة');
  assert.match(await purifyHint(), /المتبقي عليك تتخلص منه بالريال \(50 ر\.س\)/, 'editing: what was left before this disposal');
  await h.closeModal();
  await h.dispatch({ type: 'tx/delete', id: disposal.id });
  await h.dispatch({ type: 'tx/delete', id: ribaSar.id });

  // ----- zakat from the quick form: the amount left follows the hawl and the paying account ---------------------
  const amountNow = async () => Number(await page.locator('.modal [data-name="amount"] input').inputValue());
  const accountNow = async () => page.locator('.modal select[name="accountId"]').inputValue();
  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'zakat');
  const dueEgp = await amountNow();
  assert.ok(dueEgp > 0, 'what is left of the zakat is filled in');
  await h.fill('accountId', sar.id);
  const dueSar = await amountNow();
  assert.ok(Math.abs(dueSar - dueEgp / 14.25) < 0.02, `converted into riyals at the saved rate (${dueEgp} -> ${dueSar})`);
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  const paid = (await txs(h)).find((t) => t.type === 'zakat' && t.accountId === sar.id);
  assert.equal(paid.amount, Math.round(dueSar * 100));
  // paying that amount settled the zakat of every currency: nothing is left to fill in
  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'zakat');
  assert.equal(await page.locator('.modal [data-name="amount"] input').inputValue(), '', 'no rounding remainder left');
  await h.fill('amount', '50'); // typed by the user: kept when the account changes
  await h.fill('accountId', egp.id);
  assert.equal(await amountNow(), 50);
  await h.closeModal();

  // a hawl closed in pounds still owes pounds after the base currency becomes the riyal; zakat defaults to the
  // operating account with the most money in the base currency (not the most used pound account)
  await h.dispatch({
    type: 'zakat/closeHawl',
    record: {
      hawlStart: '2025-01-10', hawlEnd: '2026-01-01', nisab: 4000000, rate: 2.5, zakatable: 40000000, deductions: 0,
      net: 40000000, due: 1000000, currency: 'EGP', dueByCurrency: { EGP: 1000000 }, valuationDate: '2026-01-01',
    },
  });
  await h.dispatch({ type: 'settings/setBaseCurrency', currency: 'SAR' });
  const rajhi = (await h.state()).accounts.find((a) => a.name === 'الراجحي (ريال)');
  await openFab(page, h);
  const usual = await accountNow();
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'zakat');
  assert.equal(await accountNow(), rajhi.id, 'zakat comes from the riyal account with the most money');
  const old = page.locator('.modal select[name="hawlKey"] option', { hasText: 'حول انتهى 1 يناير 2026' });
  assert.match((await old.innerText()).replace(/[\u2066-\u2069]/g, ''), /متبقي 10,000 ج\.م\)/, 'the closed hawl shows what it owes in its own currency');
  await h.fill('hawlKey', '2026-01-01');
  assert.ok(Math.abs((await amountNow()) - 10000 / 14.25) < 0.02, 'its amount is converted into the paying account currency');
  await h.fill('type', 'مصروف');
  assert.equal(await accountNow(), usual, 'other types go back to the usual account');
  assert.equal(await page.locator('.modal [data-name="amount"] input').inputValue(), '', 'the zakat amount filled in by the form is cleared');
  await h.shot('05-zakat-hawl.png');
  await h.closeModal();
  // paid back-dated, the amount follows the date: the pounds owed convert at the payment date's rate, the rate the
  // zakat is credited at, so paying what is filled in settles the closed hawl
  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'zakat');
  await h.fill('hawlKey', '2026-01-01');
  const atToday = await amountNow();
  await h.fill('date', '2026-07-15');
  assert.notEqual(await amountNow(), atToday, 'the amount follows the payment date');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  await modalGone(page);
  await openFab(page, h);
  await h.fill('type', 'أنواع أخرى');
  await h.fill('otherType', 'zakat');
  assert.equal(await page.locator('.modal select[name="hawlKey"] option', { hasText: 'حول انتهى 1 يناير 2026' }).count(), 0, 'nothing is left on the closed hawl');
  await h.closeModal();

  // ----- accounts in a riyal base: saved rates are pounds per riyal, so the pound account is priced with the cross
  // rate of the riyal's saved rate (14.25 today), never as "no saved rate" or "بسعر 1" -----------------------------
  const plain = (s) => s.replace(/[⁦-⁩‎‏]/g, '');
  await h.goto('accounts');
  const poundRow = plain(await page.locator('.accounts-curitem', { hasText: 'جنيه مصري' }).innerText());
  assert.match(poundRow, /1 جنيه = 0\.0702 ريال/, 'the pound row gives the rate in riyals');
  assert.doesNotMatch(poundRow, /مفيش سعر محفوظ/, 'the riyal rate is saved');
  assert.match(plain(await page.locator('.accounts-curitem', { hasText: 'ريال سعودي' }).innerText()), /العملة الأساسية/);
  const poundCard = plain(await page.locator('.accounts-card', { hasText: 'حساب جاري بنك مصر' }).innerText());
  assert.match(poundCard, /بسعر 0\.0702/, 'the pound account card uses the same rate');
  assert.doesNotMatch(poundCard, /بسعر تقريبي/);
  await page.locator('.accounts-bycur').evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await h.shot('06-accounts-sar-base.png');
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
