// Investments + zakat journey: holding form, buy/sell/profit, price, metal prices, details sheet, delete + undo,
// zakat hawl, payment, closing the hawl, purification, a Saudi-riyal case, and the same screens in fake-Claude mode.
const SAR_NOTE = '// needs SPEC 13 domain';

async function sarSupported(h) {
  await h.dispatch({ type: 'account/add', account: { name: 'اختبار العملة', type: 'bank', openingBalance: 100, currency: 'SAR' } });
  const st = await h.state();
  const acc = st.accounts.find((a) => a.name === 'اختبار العملة');
  const ok = acc && acc.currency === 'SAR';
  await h.dispatch({ type: 'account/delete', id: acc.id });
  return !!ok;
}

// Closes the top modal. A form the user changed asks 'تتجاهل اللي كتبته؟' first: h.closeModal() answers 'تجاهل'.
async function closeTop(h) {
  await h.closeModal();
  await h.settle(250);
}

async function fillHolding(h, { name, cls }) {
  await h.click(`.hf-class[data-value="${cls}"]`);
  await h.fill('name', name);
}

async function core({ page, h, assert }) {
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'حساب البنك', type: 'bank', openingBalance: 5000000, openingDate: '2025-01-01' } });
  await h.dispatch({ type: 'account/add', account: { name: 'مدخرات', type: 'savings', openingBalance: 100000000, openingDate: '2025-01-01' } });

  // ---- empty states
  await h.goto('investments');
  await h.expectText('ابدأ بأول استثمار حلال');
  await h.goto('zakat');
  await h.expectText('الحول مش محدد');

  // ---- metal prices: validation, auto-fill of 21K and 18K
  await h.goto('investments');
  await h.click('سجّل الأسعار');
  await h.submit();
  await h.expectText('اكتب سعر واحد على الأقل');
  await h.fill('gold24', '6600');
  await h.click('احسب عيار 21 و18 من عيار 24');
  assert.equal(await page.locator('.modal [data-name="gold21"] input').inputValue(), '5775');
  assert.equal(await page.locator('.modal [data-name="gold18"] input').inputValue(), '4950');
  await h.fill('silver', '78');
  await h.submit();
  await h.expectToast('اتحدّثت أسعار المعادن');
  let st = await h.state();
  assert.equal(st.settings.metalPrices.gold21, 577500);
  assert.equal(st.settings.metalPrices.silver, 7800);

  // ---- holding form: validation error, then create
  await h.click('استثمار جديد');
  await h.click('.hf-class[data-value="islamic_deposit"]');
  await h.submit();
  await h.expectText('اكتب اسم الاستثمار');
  await h.fill('name', 'شهادة البركة');
  await h.click('عندي الاستثمار ده من قبل ما أستخدم ميزان');
  await h.fill('openingCost', '10000');
  await h.fill('openingDate', '2026-06-01');
  await h.submit();
  await h.expectToast('اتضاف الاستثمار');
  st = await h.state();
  const cert = st.holdings.find((x) => x.name === 'شهادة البركة');
  assert.ok(cert, 'holding saved');
  assert.equal(cert.openingCost, 1000000);
  await h.expectText('شهادة البركة');

  // ---- gold holding with the auto price + buy with implied price
  await h.click('استثمار جديد');
  await fillHolding(h, { name: 'سبائك ذهب', cls: 'gold' });
  await h.submit();
  await h.expectToast('اتضاف الاستثمار');
  st = await h.state();
  const gold = st.holdings.find((x) => x.name === 'سبائك ذهب');
  assert.equal(gold.priceSource, 'gold21');
  await h.click('سبائك ذهب');
  await h.click('شراء المزيد');
  await h.fill('amount', '5775');
  await h.fill('quantity', '1');
  await h.expectText('سعر الوحدة المحسوب');
  await h.submit();
  await h.expectToast('اتسجل الشراء');
  // sell more than held -> Arabic error on the quantity
  await h.click('بيع');
  await h.fill('amount', '20000');
  await h.fill('quantity', '5');
  await h.submit();
  await h.expectText('الكمية أكبر من اللي عندك');
  await h.click('الكل');
  await h.fill('amount', '6000');
  await h.expectText('ربح محقق');
  await closeTop(h);
  await closeTop(h);
  await h.click('شهادة البركة');
  await h.click('تسجيل أرباح');
  await h.fill('amount', '150');
  await h.submit();
  await h.expectToast('اتسجلت الأرباح');
  // update the price of a manual holding
  await h.click('تحديث السعر');
  await h.expectText('القيمة الحالية الإجمالية');
  await h.fill('price', '10200');
  await h.submit();
  await h.expectToast('اتحدّث السعر');
  // edit then delete with undo (a holding with transactions cannot be deleted: error toast, then archive)
  await h.click('تعديل');
  await h.fill('institution', 'بنك البركة');
  await h.submit();
  await h.expectToast('اتحفظت التعديلات');
  st = await h.state();
  assert.equal(st.holdings.find((x) => x.name === 'شهادة البركة').institution, 'بنك البركة');
  await h.click('حذف');
  await h.click('احذف');
  await h.expectToast('عليه معاملات');
  await h.click('أرشفة');
  await h.expectToast('اتأرشف الاستثمار');
  await h.click('تراجع');
  st = await h.state();
  assert.equal(st.holdings.find((x) => x.name === 'شهادة البركة').archived, false);
  await closeTop(h);
  // delete an empty holding and undo
  await h.dispatch({ type: 'holding/add', holding: { name: 'استثمار فاضي', assetClass: 'sukuk' } });
  await h.click('استثمار فاضي');
  await h.click('حذف');
  await h.click('احذف');
  await h.expectToast('اتحذف الاستثمار');
  await h.click('تراجع');
  st = await h.state();
  assert.ok(st.holdings.some((x) => x.name === 'استثمار فاضي'));
  await h.shot('investments-core.png');

  // ---- zakat: hawl form, due, close hawl, pay
  await h.goto('zakat');
  await h.click('حدد بداية الحول');
  await h.fill('hawlStartDate', '');
  await h.submit();
  await h.expectText('اختار تاريخ بداية الحول');
  await h.fill('hawlStartDate', '2025-11-01');
  await h.fill('zakatCalendar', 'ميلادي');
  await h.submit();
  await h.expectToast('اتحفظ الحول');
  st = await h.state();
  assert.equal(st.settings.hawlStartDate, '2025-11-01');
  await h.expectText('حان موعد الزكاة');
  await h.click('اقفل الحول');
  await h.click('.modal-danger, .modal .btn-primary');
  await h.expectToast('اتقفل الحول');
  await h.click('بعدين');
  await h.expectText('سجل الحولات');
  await h.click('.zk-record button');
  await h.fill('amount', '1');
  await h.submit();
  await h.expectToast('اتسجلت دفعة الزكاة');
  st = await h.state();
  assert.ok(st.transactions.some((t) => t.type === 'zakat' && t.hawlKey));

  // ---- purification: interest income, then give it away from the prefilled form (account + amount owed)
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: 20000, accountId: st.accounts[0].id, categoryId: 'inc_interest', date: '2026-12-01' } });
  await h.goto('zakat');
  await h.expectText('فوائد ربوية');
  await h.click('سجّل تطهير');
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '200');
  assert.equal(await h.modal().locator('input[name="purification"]').isChecked(), true, 'the purification switch is on');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  st = await h.state();
  const disposal = st.transactions.find((t) => t.type === 'charity' && t.purification);
  assert.ok(disposal && disposal.amount === 20000 && disposal.accountId === st.accounts[0].id, 'disposal of the whole interest from the EGP account');
  assert.equal(await page.locator('.zk-purify button', { hasText: 'سجّل تطهير' }).count(), 0, 'nothing left to purify');
}

async function saudi({ page, h, assert }) {
  const st0 = await h.state();
  const bank = await h.dispatch({ type: 'account/add', account: { name: 'الراجحي', type: 'bank', openingBalance: 500000, currency: 'SAR' } });
  assert.ok(bank);
  await h.dispatch({ type: 'holding/add', holding: { name: 'صندوق ريال', assetClass: 'money_market', currency: 'SAR', unit: 'unit', price: 1000 } });
  await h.goto('investments');
  await h.click('صندوق ريال');
  await h.click('شراء المزيد');
  // only SAR accounts are offered
  const opts = await page.locator('.modal select[name="accountId"] option').allTextContents();
  assert.ok(opts.length === 1 && /الراجحي/.test(opts[0]) && /ر\.س/.test(opts[0]), `SAR account only: ${opts}`);
  await h.fill('amount', '1000');
  await h.fill('quantity', '100');
  await h.submit();
  await h.expectToast('اتسجل الشراء');
  await h.expectText('ر.س');
  await h.expectText('≈');
  void st0;
}

module.exports = {
  name: 'investments',
  async run(ctx) {
    await core(ctx);
    if (await sarSupported(ctx.h)) await saudi(ctx);
    else console.log(`investments journey: Saudi riyal steps skipped ${SAR_NOTE}`);
    // fake-Claude mode: the screens and a form work the same; exports are not used here.
    const app = await ctx.openApp({ claude: true });
    await app.h.finishOnboarding();
    await app.h.goto('investments');
    await app.h.expectText('ابدأ بأول استثمار حلال');
    await app.h.click('استثمار جديد');
    await app.h.click('.hf-class[data-value="sukuk"]');
    await app.h.fill('name', 'صكوك تجريبية');
    await app.h.submit();
    await app.h.expectToast('اتضاف الاستثمار');
    await app.h.goto('zakat');
    await app.h.expectText('الزكاة والتطهير');
  },
};
