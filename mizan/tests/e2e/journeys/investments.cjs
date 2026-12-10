// Investments + zakat journey: holding form, buy/sell/profit, price, metal prices, details sheet, delete + undo,
// zakat hawl, payment, closing the hawl, purification, a Saudi-riyal case, zakat and purification owed in pounds and
// riyals (SPEC 13.4), and the same screens in fake-Claude mode.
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

/** Waits until the first element matching `selector` has text matching `re` (the screen re-renders after a save). */
async function waitText(page, selector, re) {
  try {
    await page.waitForFunction(([sel, src]) => new RegExp(src).test((document.querySelector(sel) || {}).innerText || ''), [selector, re.source], { timeout: 5000 });
  } catch {
    const now = await page.locator(selector).first().innerText().catch(() => '(missing)');
    throw new Error(`expected ${selector} to match ${re}, it reads: ${now}`);
  }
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
  // opened from the screen: the prices are of today (the date field's default), with no note about a past day
  const priceDay = await h.modal().locator('[data-name="metalPricesUpdatedAt"] input').inputValue();
  assert.equal(await h.modal().getByText('أسعار يوم', { exact: false }).count(), 0, 'no past-day note');
  await h.submit();
  await h.expectToast('اتحدّثت أسعار الذهب والفضة');
  let st = await h.state();
  assert.equal(st.settings.metalPrices.gold21, 577500);
  assert.equal(st.settings.metalPrices.silver, 7800);
  assert.equal(st.settings.metalPricesUpdatedAt.slice(0, 10), priceDay);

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

// ---- zakat and purification owed in two currencies (a fresh app): what each currency owes, the valuation date's
// exchange rate asked for before the hawl is closed, each currency paid from its own account and exactly settled.
async function twoCurrencies({ openApp, assert }) {
  const { page, h } = await openApp();
  await h.finishOnboarding();
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold24: 660000, silver: 7800 }, nisabBasis: 'silver', zakatCalendar: 'hijri', hawlStartDate: '2025-06-01' } });
  // the only riyal rate is far from the end of the hawl: the estimate warns and closing asks for that day's rate
  await h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 13, date: '2025-01-01' });
  await h.dispatch({ type: 'account/add', account: { name: 'بنك مصر', type: 'bank', openingBalance: 10000000, openingDate: '2025-01-01' } });
  await h.dispatch({ type: 'account/add', account: { name: 'الراجحي', type: 'bank', openingBalance: 1000000, openingDate: '2025-01-01', currency: 'SAR' } });
  let st = await h.state();
  const bank = st.accounts.find((a) => a.name === 'بنك مصر');
  const rajhi = st.accounts.find((a) => a.name === 'الراجحي');

  await h.goto('zakat');
  await h.expectText('سعر الصرف قديم');
  await h.expectText('سجّل سعر يوم التقييم');
  // 2.5% of 100,000 ج.م and of 10,000 ر.س, each in its own currency
  assert.match(await page.locator('.zk-due-box .zk-cur[data-currency="EGP"]').innerText(), /زكاة الجنيه[\s\S]*2,500[\s\S]*ج\.م/);
  assert.match(await page.locator('.zk-due-box .zk-cur[data-currency="SAR"]').innerText(), /زكاة الريال[\s\S]*250[\s\S]*ر\.س/);
  await h.expectText('المتبقي بسعر النهارده');

  // closing the hawl: the rate of the valuation date first (required, can be skipped), then the confirmation
  await h.click('اقفل الحول');
  await h.expectText('سعر الصرف يوم التقييم');
  assert.equal(await h.modal().getByRole('button', { name: 'كمّل بالسعر المحفوظ' }).count(), 1);
  await h.submit();
  await h.expectText('اكتب سعرًا صحيحًا أكبر من صفر');
  await h.fill('rate_SAR', '14.5');
  await h.submit();
  await h.expectToast('اتحفظ سعر الصرف');
  const confirm = page.locator('.modal', { hasText: 'هنثبّت حساب الزكاة' });
  await confirm.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await confirm.innerText(), /2,500[\s\S]*زكاة الجنيه و[\s\S]*250[\s\S]*زكاة الريال/);
  await confirm.getByRole('button', { name: 'اقفل الحول' }).click();
  await h.expectToast('اتقفل الحول');
  await h.expectText('تدفع الزكاة دلوقتي؟');
  await h.click('بعدين');
  st = await h.state();
  const rec = st.zakatRecords[0];
  assert.deepEqual(rec.dueByCurrency, { EGP: 250000, SAR: 25000 });
  assert.equal(rec.valuationDate, rec.hawlEnd);
  assert.equal(rec.due, 612500, 'valued at the saved rate: 2,500 + 250 x 14.5');
  assert.ok(st.settings.fxRates.some((r) => r.currency === 'SAR' && r.date === rec.hawlEnd && r.rate === 14.5), 'the rate of the valuation date was saved');
  await waitText(page, '.zk-record', /المتبقي بسعر النهارده/);

  // pay 1: the pound account, the pound zakat exactly; the riyals stay owed
  await h.click('.zk-record button');
  await h.expectText('الحول المنتهي في');
  assert.equal(await h.modal().locator('select[name="accountId"]').inputValue(), bank.id);
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '2500');
  assert.match(await h.modal().locator('.zk-pay-info').innerText(), /هيفضل عليك[\s\S]*250[\s\S]*ر\.س/);
  assert.equal(await h.modal().getByRole('button', { name: /ادفع الكل من الحساب ده/ }).count(), 1);
  await h.submit();
  await h.expectToast('اتسجلت دفعة الزكاة');
  await waitText(page, '.zk-record .zk-cur[data-currency="EGP"]', /اتسددت/);
  await waitText(page, '.zk-record .zk-cur[data-currency="SAR"]', /متبقي[\s\S]*250[\s\S]*ر\.س/);

  // pay 2: the riyal account, the riyal zakat exactly
  await h.click('.zk-record button');
  assert.equal(await h.modal().locator('select[name="accountId"]').inputValue(), rajhi.id);
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '250');
  assert.match(await h.modal().locator('.zk-pay-info').innerText(), /الدفعة دي بتغطي المتبقي كله/);
  await h.submit();
  await h.expectToast('اتسجلت دفعة الزكاة');
  await waitText(page, '.zk-record', /اتسددت/);
  assert.equal(await page.locator('.zk-record button', { hasText: 'ادفع' }).count(), 0, 'nothing left to pay for that hawl');
  st = await h.state();
  const pays = st.transactions.filter((t) => t.type === 'zakat' && t.hawlKey === rec.hawlEnd).map((t) => `${t.accountId}:${t.amount}`).sort();
  assert.deepEqual(pays, [`${bank.id}:250000`, `${rajhi.id}:25000`].sort());

  // purification owed in both currencies: one button per currency, each from an account in that currency
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: 20000, accountId: bank.id, categoryId: 'inc_interest', date: '2026-12-01' } });
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: 5000, accountId: rajhi.id, categoryId: 'inc_interest', date: '2026-12-01' } });
  await h.goto('zakat');
  await h.expectText('تطهير الريال');
  assert.equal(await page.locator('.zk-purify button', { hasText: 'سجّل تطهير' }).count(), 0, 'no single button for two currencies');
  await h.click('سجّل تطهير الريال');
  assert.equal(await h.modal().locator('select[name="accountId"]').inputValue(), rajhi.id);
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '50');
  assert.equal(await h.modal().locator('input[name="purification"]').isChecked(), true);
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  // only pounds are left: the single button again, prefilled from the pound account
  await waitText(page, '.zk-purify', /سجّل تطهير/);
  await h.click('سجّل تطهير');
  assert.equal(await h.modal().locator('select[name="accountId"]').inputValue(), bank.id);
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '200');
  await h.submit();
  await h.expectToast('اتسجّلت المعاملة');
  st = await h.state();
  const disposals = st.transactions.filter((t) => t.type === 'charity' && t.purification).map((t) => `${t.accountId}:${t.amount}`).sort();
  assert.deepEqual(disposals, [`${bank.id}:20000`, `${rajhi.id}:5000`].sort());
  await h.shot('zakat-two-currencies.png');
}

module.exports = {
  name: 'investments',
  async run(ctx) {
    await core(ctx);
    if (await sarSupported(ctx.h)) {
      await saudi(ctx);
      await twoCurrencies(ctx);
    } else console.log(`investments journey: Saudi riyal steps skipped ${SAR_NOTE}`);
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
