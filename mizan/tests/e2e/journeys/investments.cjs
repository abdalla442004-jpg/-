// Investments + zakat journey: holding form (class cards, units, linked sources), buy/sell/profit, price, metal prices,
// details sheet, delete + undo (holding and transaction), zakat hawl, payment (overdraft note), closing the hawl (its
// warnings), purification, a Saudi-riyal case, zakat and purification owed in pounds and riyals (SPEC 13.4), closing
// without a metal price and below the nisab, the prices' date and currency, the prices of the day the hawl completed
// (every price that day's zakat uses typed), a sale from the advice plan (what is held, named as on the holding
// sheet), the drift card, the Sharia copy (each view on shares' zakat with its condition, the nisab line, the
// disclaimer, the silver nisab note, the zakat al-fitr note in Ramadan), the nisab basis line for each gold karat (21 by
// default, with Dar al-Ifta's fatwas linked; 24; silver; 21 priced from 24), the expected returns every screen shows
// (foreign currency fixed at 0), and the same screens in fake-Claude mode.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../../..');
/** ESM modules of the repo (read only): the verified sources registry. */
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const SAR_NOTE = '// needs SPEC 13 domain';
/** Screenshot style: the fixed chrome (top bar, bottom nav, add button, toasts) is hidden so a card shows whole. */
const NO_CHROME = '.toast-region, .app-topbar, .bottom-nav, .fab, .skip-link { visibility: hidden !important; }';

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

  // ---- holding form: foreign currency is a hedge with no return of its own; the unit list has no legacy unit; the
  // conditions, the two views on shares' zakat and the prohibited list link their verified sources
  await h.click('استثمار جديد');
  const fcCard = await h.modal().locator('.hf-class[data-value="foreign_currency"]').innerText();
  assert.ok(fcCard.includes('مفيش عائد') && !fcCard.includes('عائد متوقع'), `foreign currency card: ${fcCard}`);
  await h.click('.hf-class[data-value="foreign_currency"]');
  const units = await h.modal().locator('select[name="unit"] option').evaluateAll((els) => els.map((o) => o.value));
  assert.ok(!units.includes('egp') && units.includes('money') && units.includes('sar'), `units of a pound holding: ${units}`);
  assert.equal(await h.modal().locator('select[name="unit"]').inputValue(), 'usd');
  await h.click('تغيير النوع');
  await h.click('.hf-class[data-value="stock"]');
  assert.ok(await h.modal().locator('.hf-zakat-hint .source-links a.source-link').count() >= 3, 'the shares zakat hint links its sources');
  assert.match(await h.modal().locator('.hf-zakat-hint').innerText(), /رأيين[\s\S]*احتياط من ميزان/);
  assert.ok(await h.modal().locator('.hf-checklist .source-links').count() >= 2, 'stock conditions link their sources');
  await h.click('تغيير النوع');
  await h.click('.hf-class[data-value="other"]');
  assert.equal(await h.modal().locator('.hf-prohibited li .source-links').count(), 3, 'margin, derivatives and deferred gold link their sources');
  // a zakatable share with a fraction is saved, and one over 100 gets the Arabic message (no silent browser check)
  await h.click('تغيير النوع');
  await h.click('.hf-class[data-value="business"]');
  await h.fill('name', 'مشروع العيلة');
  await h.fill('zakatablePct', '150');
  await h.submit();
  await h.expectText('النسبة لازم تكون بين 0 و100');
  await h.fill('zakatablePct', '37.5');
  await h.submit();
  await h.expectToast('اتضاف الاستثمار');
  st = await h.state();
  assert.equal(st.holdings.find((x) => x.name === 'مشروع العيلة').zakatablePct, 37.5);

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
  // delete the buy from the details sheet, then undo it from the toast
  await h.click('.modal .inv-tx');
  await h.modal().getByRole('button', { name: 'حذف', exact: true }).click();
  await h.click('احذف');
  await h.expectToast('اتحذفت العملية');
  st = await h.state();
  assert.ok(!st.transactions.some((t) => t.holdingId === gold.id), 'the buy is deleted');
  await h.click('تراجع');
  st = await h.state();
  assert.ok(st.transactions.some((t) => t.holdingId === gold.id && t.type === 'buy'), 'undo brings the buy back');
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
  // the calendar note gives Mizan's rate rule as Mizan's, not as a ruling (no verified page backs one)
  await h.expectText('ميزان بيحسب افتراضيًا بالحول الهجري');
  assert.ok(!(await h.modal().innerText()).includes('الأصل الشرعي'), 'no ruling stated without a source');
  await h.fill('hawlStartDate', '');
  await h.submit();
  await h.expectText('اختار تاريخ بداية الحول');
  await h.fill('hawlStartDate', '2025-11-01');
  await h.fill('zakatCalendar', 'ميلادي');
  assert.match(plain(await h.modal().innerText()), /ميزان بيحسب الزكاة 2\.577%/);
  await h.submit();
  await h.expectToast('اتحفظ الحول');
  st = await h.state();
  assert.equal(st.settings.hawlStartDate, '2025-11-01');
  await h.expectText('حان موعد الزكاة');
  // the price warning opens the price form on the day the hawl completed, empty: the prices saved today are only
  // placeholders there, never recorded as that day's by one click
  await h.click('حدّث السعر');
  const dayForm = h.modal();
  assert.equal(await dayForm.locator('[data-name="metalPricesUpdatedAt"] input').inputValue(), '2026-11-01');
  assert.equal(await dayForm.locator('[data-name="gold24"] input').inputValue(), '');
  assert.equal(await dayForm.locator('[data-name="gold24"] input').getAttribute('placeholder'), '6600');
  await h.submit();
  await h.expectText('اكتب سعر واحد على الأقل');
  // only the 24-karat price typed: the 21-karat one the nisab is valued at (karat 21, the default) would keep today's
  // number, dated that day
  assert.match(await dayForm.locator('.field[data-field="gold21"] .field-hint').innerText(), /النصاب \(85 جرام عيار 21\) بيتحسب من السعر ده\. اكتب سعر الجرام من غير مصنعية\./);
  await h.fill('gold24', '6000');
  await h.submit();
  assert.match(await dayForm.locator('.field[data-field="gold21"] .field-error').innerText(), /النصاب بيتحسب منه/);
  assert.equal(await dayForm.locator('.field[data-field="gold24"].has-error').count(), 0, 'the 24-karat price is not the one the nisab is valued at');
  st = await h.state();
  assert.equal(st.settings.metalPrices.gold24, 660000, 'nothing saved');
  assert.equal(st.settings.metalPricesUpdatedAt.slice(0, 10), priceDay, 'the date of the prices unchanged');
  // the day picked decides: on today the fields not typed show the saved prices, back on that day they empty again
  await h.fill('metalPricesUpdatedAt', priceDay);
  assert.equal(await dayForm.locator('[data-name="gold21"] input').inputValue(), '5775');
  assert.equal(await dayForm.locator('[data-name="gold24"] input').inputValue(), '6000', 'a price typed stays');
  assert.equal(await dayForm.getByText('أسعار يوم', { exact: false }).count(), 0, 'no past-day note on today');
  await h.fill('metalPricesUpdatedAt', '2026-11-01');
  assert.equal(await dayForm.locator('[data-name="gold21"] input').inputValue(), '');
  assert.match(await dayForm.innerText(), /أسعار يوم/);
  await closeTop(h);
  await h.click('اقفل الحول');
  // the price was saved today, not on the day the hawl completed: the confirmation shows that warning and a reminder
  // that a closed hawl is final, above the figures
  const closing = h.modal();
  await closing.locator('.zk-confirm-warn[data-code="stale_price"]').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await closing.locator('.zk-confirm-warn').innerText(), /السعر محتاج تحديث/);
  assert.match(await closing.locator('.zk-confirm-text').innerText(), /هنثبّت حساب الزكاة/);
  assert.match(await closing.locator('.zk-confirm-tail').innerText(), /تنبيه: سعر المعدن المستخدم مش من يوم تمام الحول/);
  await h.click('.modal-danger, .modal .btn-primary');
  await h.expectToast('اتقفل الحول');
  await h.click('بعدين');
  await h.expectText('سجل الحولات');
  await h.click('.zk-record button');
  // more than the account holds: said under the amount before saving (an overdraft is allowed, not hidden)
  await h.fill('amount', '9000000');
  await waitText(page, '.modal .zk-overdraw', /هيبقى بالسالب/);
  await h.fill('amount', '1');
  assert.equal((await h.modal().locator('.zk-overdraw').innerText()).trim(), '', 'no overdraft note within the balance');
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
  // a riyal holding is not offered 'ريال سعودي' as a unit: the currency's own unit (the first option) is the same thing
  await h.click('استثمار جديد');
  await h.click('.hf-class[data-value="money_market"]');
  await h.fill('currency', 'SAR');
  const units = await h.modal().locator('select[name="unit"] option').evaluateAll((els) => els.map((o) => `${o.value}:${o.textContent}`));
  assert.ok(units[0].startsWith('money:') && units[0].includes('ريال') && !units.some((u) => /^(sar|egp):/.test(u)), `units of a riyal holding: ${units}`);
  await closeTop(h);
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

/** innerText without the bidi isolates money and pct put around numbers. */
const plain = (s) => String(s).replace(/[⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();

/** An ISO day `n` days after `iso` (UTC arithmetic, no time zone shift). */
const addDays = (iso, n) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + n)).toISOString().slice(0, 10);

// ---- closing a hawl without a metal price, then below the nisab (a fresh app). Closing asks for the price first and
// opens the price form on the day the hawl completed; an unreadable price and a future day are refused; the prices are
// saved as that day's. The confirmation says the hawl ends there and that the balances are not of that day; the close is
// undone from its toast only while nothing else changed. With riyals supported, the prices' currency is then switched
// with a price typed in the new currency, and back with none typed (converted at the rate).
async function metalPrices({ openApp, assert }, { sar }) {
  const { page, h } = await openApp();
  await h.finishOnboarding();
  // first recorded after the hawl completed (2026-10-01): the balances of 2026-11-15 stand for that day
  await h.dispatch({ type: 'account/add', account: { name: 'بنك مصر', type: 'bank', openingBalance: 50000000, openingDate: '2026-11-15' } });
  await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: '2025-10-01', zakatCalendar: 'gregorian', nisabBasis: 'gold' } });
  const day = '2026-10-01';

  await h.goto('zakat');
  await h.expectText('سعر المعدن ناقص');
  await h.click('اقفل الحول');
  await h.expectText('أدخل سعر الذهب أو الفضة الأول');
  assert.equal(await page.locator('.confirm-message').count(), 0, 'no confirmation that the close would refuse');
  await h.modal().getByRole('button', { name: 'سجّل السعر' }).click();
  const form = page.locator('.modal', { has: page.locator('[data-name="metalPricesUpdatedAt"]') });
  await form.waitFor({ state: 'visible', timeout: 5000 });
  const dateField = form.locator('[data-name="metalPricesUpdatedAt"] input');
  assert.equal(await dateField.inputValue(), day, 'the price form opens on the day the hawl completed');
  const today = await dateField.getAttribute('max');
  assert.match(await form.innerText(), /أسعار يوم/);
  await h.settle(450); // the modal's opening animation
  await h.shot('metal-prices-day.png');
  // a price typed but unreadable is refused, not skipped as if empty: nothing is saved
  await h.fill('gold24', '7200');
  await h.fill('silver', 'abc');
  await h.submit();
  assert.equal(await form.locator('.field[data-field="silver"] .field-error').innerText(), 'اكتب رقمًا صحيحًا');
  let st = await h.state();
  assert.ok(!(st.settings.metalPrices && st.settings.metalPrices.gold24 > 0), 'nothing saved');
  // prices of a day after today are refused
  await h.fill('silver', '90');
  await h.fill('metalPricesUpdatedAt', addDays(today, 10));
  await h.submit();
  assert.equal(await form.locator('.field[data-field="metalPricesUpdatedAt"] .field-error').innerText(), 'تاريخ الأسعار مينفعش يكون بعد النهارده');
  await h.fill('metalPricesUpdatedAt', day);
  await h.submit();
  await h.expectToast('اتحدّثت أسعار الذهب والفضة');
  st = await h.state();
  assert.equal(st.settings.metalPrices.gold24, 720000);
  assert.equal(st.settings.metalPrices.silver, 9000);
  assert.equal(st.settings.metalPricesUpdatedAt.slice(0, 10), day, 'saved as the prices of the day the hawl completed');

  // the price is that day's: no price warning; the balances are of their first record, said in the warning and subtitle
  await waitText(page, 'main', /الأرصدة من أول تسجيل/);
  const main = await h.mainText();
  assert.ok(!main.includes('السعر محتاج تحديث') && !main.includes('سعر المعدن ناقص'), 'no price warning');
  assert.ok(main.includes('والأرصدة بتاريخ'), 'the breakdown names the balances date');

  // only the 24-karat price was typed: the nisab (85 g of 21K, the default karat) prices the 21K gram from it,
  // 7,200 x 21 / 24 = 6,300, and the nisab card's first-person note says so
  assert.ok(plain(main).includes('فحسبناه من سعر عيار 24 × 21 ÷ 24'), 'the nisab is priced from the 24K price');
  // 500,000 ج.م against a nisab of 85 g x 6,300 = 535,500 ج.م: no zakat, the hawl ends there
  await h.click('اقفل الحول');
  const confirm = page.locator('.modal', { hasText: 'والحول بينتهي هنا' });
  await confirm.waitFor({ state: 'visible', timeout: 5000 });
  assert.deepEqual(await confirm.locator('.zk-confirm-warn').evaluateAll((els) => els.map((e) => e.dataset.code)), ['no_data_before_valuation']);
  assert.match(await confirm.locator('.zk-confirm-text').innerText(), /500,000[\s\S]*أقل من النصاب[\s\S]*535,500[\s\S]*مفيش زكاة/);
  assert.match(await confirm.locator('.zk-confirm-tail').innerText(), /تنبيه: الأرصدة المستخدمة مش من يوم تمام الحول/);
  await h.settle(450); // the modal's opening animation
  await h.shot('zakat-close-below-nisab.png');
  await confirm.getByRole('button', { name: 'اقفل الحول' }).click();
  await h.expectToast('اتقفل الحول');
  st = await h.state();
  assert.equal(st.zakatRecords.length, 1);
  assert.equal(st.settings.hawlStartDate, null, 'below the nisab no new hawl starts');
  // undone from the toast right away: the hawl is open again
  await h.click('تراجع');
  st = await h.state();
  assert.equal(st.zakatRecords.length, 0, 'undo reopens the hawl');
  assert.equal(st.settings.hawlStartDate, '2025-10-01');
  // closed again, then anything else changed: the close is no longer undone
  await h.click('اقفل الحول');
  await confirm.waitFor({ state: 'visible', timeout: 5000 });
  await confirm.getByRole('button', { name: 'اقفل الحول' }).click();
  await h.expectToast('اتقفل الحول');
  await h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 13, date: today });
  await h.click('تراجع');
  await h.expectToast('مقدرناش نتراجع');
  st = await h.state();
  assert.equal(st.zakatRecords.length, 1, 'the close stays');
  if (!sar) return;

  // ---- the prices' currency switched with a price typed in riyals: the rest converted at today's rate
  await h.goto('investments');
  await h.click('تحديث أسعار الذهب والفضة');
  await h.fill('currency', 'SAR');
  const g24 = h.modal().locator('[data-name="gold24"] input');
  assert.equal(await g24.inputValue(), '', 'a switch empties the prices: an old number is never saved as riyals');
  assert.equal(await g24.getAttribute('placeholder'), '553.85', '7,200 ج.م at 13 ج.م a riyal');
  await h.expectText('غيّرت العملة');
  await h.fill('gold24', '460');
  await h.submit();
  await h.expectToast('اتحدّثت أسعار الذهب والفضة');
  st = await h.state();
  assert.equal(st.settings.metalPricesCurrency, 'SAR');
  assert.equal(st.settings.metalPrices.gold24, 46000, 'the price typed in riyals');
  assert.ok(Math.abs(st.settings.metalPrices.silver - 9000 / 13) < 0.01, `silver converted: ${st.settings.metalPrices.silver}`);
  assert.equal(st.settings.metalPricesUpdatedAt.slice(0, 10), today);
  // back to pounds with nothing typed: every price converted, said in the toast
  await h.click('تحديث أسعار الذهب والفضة');
  await h.fill('currency', 'EGP');
  await h.submit();
  await h.expectToast('الأسعار بقت بـجنيه');
  st = await h.state();
  assert.equal(st.settings.metalPricesCurrency, 'EGP');
  assert.equal(Math.round(st.settings.metalPrices.gold24), 598000, '460 ر.س at 13');
  assert.equal(Math.round(st.settings.metalPrices.silver), 9000);
}

// ---- the price form on the day the hawl completed, the prices saved being of another day (a fresh app): every price
// that day's zakat is valued at (the nisab's, a held investment's) must be typed, the 21 and 18 karat ones can be worked
// out from the 24; a price nothing uses keeps its number
async function pricesOfTheDay({ openApp, assert }) {
  const { page, h } = await openApp();
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'مدخرات', type: 'savings', openingBalance: 100000000, openingDate: '2025-01-01' } });
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold24: 660000, gold21: 577500, gold18: 495000, silver: 7800 }, hawlStartDate: '2025-11-01', zakatCalendar: 'gregorian', nisabBasis: 'gold' } });
  await h.dispatch({ type: 'holding/add', holding: { name: 'شبكة', assetClass: 'gold', unit: 'gram', priceSource: 'gold18', openingDate: '2025-06-01', openingQuantity: 20, openingCost: 4000000 } });
  await h.goto('zakat');
  await h.click('حدّث السعر');
  const form = page.locator('.modal', { has: page.locator('[data-name="metalPricesUpdatedAt"]') });
  await form.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await form.locator('[data-name="metalPricesUpdatedAt"] input').inputValue(), '2026-11-01');
  await h.fill('gold24', '6400');
  await h.submit();
  // the nisab (85 g of 21K, the default karat) and the 18-karat gold held then would be valued at today's prices as
  // that day's
  assert.match(await form.locator('.field[data-field="gold21"] .field-error').innerText(), /النصاب بيتحسب منه/);
  assert.match(await form.locator('.field[data-field="gold18"] .field-error').innerText(), /استثمار عندك بيتحسب بيه/);
  assert.equal(await form.locator('.field[data-field="silver"] .field-error').isVisible(), false, 'silver is not used: left empty, no error');
  let st = await h.state();
  assert.equal(st.settings.metalPrices.gold24, 660000, 'nothing saved');
  await h.settle(300);
  await h.shot('metal-prices-guard.png');
  await h.click('احسب عيار 21 و18 من عيار 24');
  await h.submit();
  await h.expectToast('اتحدّثت أسعار الذهب والفضة');
  st = await h.state();
  const p = st.settings.metalPrices;
  assert.deepEqual([p.gold24, p.gold21, p.gold18, p.silver], [640000, 560000, 480000, 7800]);
  assert.equal(st.settings.metalPricesUpdatedAt.slice(0, 10), '2026-11-01');
  // that day's prices: the zakat screen has no price warning
  await page.waitForFunction(() => !document.querySelector('main').innerText.includes('السعر محتاج تحديث'), null, { timeout: 5000 });
}

// ---- a sale from the advice balance plan (a fresh app) comes with the quantity its amount buys at the current price;
// the sale form names what is held as the holding sheet does (total cost, average cost per unit); a long-term class the
// target leaves out shows its share on the investments screen, without a target
async function sellAndDrift({ openApp, assert }) {
  const { page, h } = await openApp();
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'حساب البنك', type: 'bank', openingBalance: 5000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'account/add', account: { name: 'مدخرات', type: 'savings', openingBalance: 10000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'settings/update', patch: { estimatedMonthlyExpenses: 1000000 } });
  const add = (holding) => h.dispatch({ type: 'holding/add', holding: { openingDate: '2026-01-01', priceDate: '2026-12-01', ...holding } });
  await add({ assetClass: 'gold', name: 'ذهب', unit: 'gram', openingQuantity: 10, price: 400000, openingCost: 3000000 });
  await add({ assetClass: 'equity_fund', name: 'صندوق أسهم', unit: 'unit', openingQuantity: 300, price: 10000, openingCost: 3000000 });
  await add({ assetClass: 'sukuk', name: 'صكوك', unit: 'unit', openingQuantity: 200, price: 10000, openingCost: 2000000 });
  await add({ assetClass: 'islamic_deposit', name: 'شهادة إسلامية', unit: 'money', openingQuantity: 10000, price: 100, openingCost: 1000000, liquidity: 'locked' });

  await h.goto('advice');
  await page.locator('.advice-tabs .tab:nth-child(2)').click();
  await h.fill('allowSells', true);
  await h.click('سجّل البيع');
  // gold is 40% of 100,000 ج.م against a 20% target: 20,000 ج.م to sell, 5 grams at 4,000 ج.م a gram
  assert.equal(await h.modal().locator('[data-name="amount"] input').inputValue(), '20000');
  assert.equal(await h.modal().locator('[data-name="quantity"] input').inputValue(), '5');
  // what is held: the total cost and the average cost of one gram, each under its own name (the total was once
  // printed as the average)
  assert.equal(plain(await h.modal().locator('.inv-info-line').first().innerText()),
    'اللي عندك دلوقتي: 10 جرام (التكلفة الإجمالية 30,000 ج.م، ومتوسط التكلفة للوحدة 3,000 ج.م)');
  await h.submit();
  await h.expectToast('اتسجل البيع');
  const st = await h.state();
  assert.ok(st.transactions.some((t) => t.type === 'sell' && t.quantity === 5 && t.amount === 2000000), 'sold 5 grams for 20,000');
  // the holding sheet and its sale give the same average cost per unit; a holding counted in money has none (as on
  // its sheet)
  await h.goto('investments');
  await h.click(`.inv-row[data-holding="${st.holdings.find((x) => x.name === 'ذهب').id}"]`);
  const sheetAvg = plain(await h.modal().locator('.kv', { hasText: 'متوسط التكلفة للوحدة' }).locator('.kv-value').innerText());
  assert.equal(sheetAvg, '3,000 ج.م');
  await h.modal().getByRole('button', { name: 'بيع', exact: true }).click();
  assert.equal(plain(await h.modal().locator('.inv-info-line').first().innerText()),
    `اللي عندك دلوقتي: 5 جرام (التكلفة الإجمالية 15,000 ج.م، ومتوسط التكلفة للوحدة ${sheetAvg})`);
  await closeTop(h);
  await closeTop(h);
  await h.click(`.inv-row[data-holding="${st.holdings.find((x) => x.name === 'شهادة إسلامية').id}"]`);
  await h.modal().getByRole('button', { name: 'بيع', exact: true }).click();
  assert.equal(plain(await h.modal().locator('.inv-info-line').first().innerText()), 'اللي عندك دلوقتي: 10,000 جنيه (التكلفة الإجمالية 10,000 ج.م)');
  await closeTop(h);
  await closeTop(h);

  await add({ assetClass: 'foreign_currency', name: 'دولارات', unit: 'usd', openingQuantity: 100, price: 5000, openingCost: 500000 });
  await h.goto('investments');
  const fx = page.locator('.inv-drift-row[data-cls="foreign_currency"]');
  const fxText = plain(await fx.innerText());
  assert.ok(fxText.includes('الحالي') && fxText.includes('برا التوزيع المستهدف') && !fxText.includes('، المستهدف'), `outside the target: ${fxText}`);
  assert.equal(await fx.getAttribute('data-in-target'), 'false');
  assert.equal(await fx.locator('.inv-drift-target').count(), 0, 'no target mark');
  const gold = plain(await page.locator('.inv-drift-row[data-cls="gold"]').innerText());
  assert.ok(/الحالي \d+%، المستهدف 20%/.test(gold), `a target class: ${gold}`);
  await fx.scrollIntoViewIfNeeded();
  await h.settle(300);
  await h.shot('investments-drift.png');
}

// The Sharia copy (SPEC §11, §15.0): the profit-only view on shares' zakat keeps its condition everywhere it is offered
// (a company with no zakatable assets for AAOIFI and the IIFA; a non-commercial company for Dar al-Ifta, whose
// commercial-company shares are zakated at market value); the nisab line says the hawl ends below the nisab and a new
// one starts when the wealth reaches it again; the disclaimer ranks no view; the silver nisab note says what the choice
// does and calls neither better; in Ramadan the zakat al-fitr note says scholars differ and states no disputed condition.
async function shariaCopy({ openApp, assert, shotsDir }) {
  const app = await openApp();
  const { page, h } = app;
  await h.finishOnboarding();
  await h.dispatch({ type: 'settings/update', patch: { nisabBasis: 'silver' } });
  await h.goto('zakat');
  await page.locator('.zk-method > summary').click();
  await h.settle(100);
  const method = plain(await page.locator('.zk-method').innerText());
  for (const want of [
    'وللاقتناء فيها رأيين: بنصيبك من الأصول الزكوية للشركة، ولو ما عندهاش أصول زكوية ففي الربح بس (أيوفي ومجمع الفقه)',
    'أو لو الشركة مش تجارية (خدمية أو إنتاجية أو صناعية) ففي الربح بس، وأسهم الشركة التجارية بقيمتها السوقية (دار الإفتاء المصرية)',
    'النصاب بيتفحص في يوم تمام الحول: لو الصافي أقل منه مفيش زكاة عن الحول ده، والحول بينتهي هنا، وأول ما أموالك توصل للنصاب تاني حدّد بداية حول جديد.',
    // the disclaimer: the gold nisab is Dar al-Ifta's figure (fatwas 8087 and 8848), Mizan's default
    'ويأخذ افتراضيًا في نصاب الذهب برقم دار الإفتاء المصرية (فتوى 8087 و8848)، ويذكر رأيها حين يختلف، وفي باقي المسائل يتبع قواعده المعلنة واختياراتك في الإعدادات.',
    // the nisab in force (silver here), then the three choices: 85 g of 21K named as Dar al-Ifta's figure and Mizan's
    // default, 85 g of 24K named for no one
    'النصاب دلوقتي: قيمة 595 جرام فضة. والاختيارات في الإعدادات: قيمة 85 جرام ذهب عيار 21 (رقم دار الإفتاء المصرية، وده افتراض ميزان)، أو 85 جرام ذهب عيار 24 (ذهب خالص)، أو 595 جرام فضة. بنحسبه من سعر الجرام اللي سجلته، من غير مصنعية.',
  ]) assert.ok(method.includes(want), `zakat method: missing "${want}"\n${method}`);
  // the nisab method line links fatwas 8087 and 8848 (the 21K figure it names), whatever the basis in force
  const { sourcesFor } = await esm('src/core/sources.js');
  const nisabMethodLinks = await page.locator('.zk-method-list > li').first().locator('a.source-link').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
  assert.deepEqual(nisabMethodLinks, sourcesFor(['ifta-fatwa-8087', 'ifta-fatwa-8848']).map((x) => x.url), 'the nisab method line links fatwas 8087 and 8848');
  for (const bad of ['والحول بينتهي لحد ما', 'الأحوط', 'وللاقتناء في الربح بس']) assert.ok(!method.includes(bad), `zakat method: "${bad}"\n${method}`);
  // zakat every hawl on real estate bought for trade is disputed (fatwa 6851): Mizan's rule, labelled, no one named
  assert.ok(method.includes('بقيمته السوقية كل حول حتى لو لسه ما عرضتهوش للبيع، ودي قاعدة ميزان، والعلماء مختلفين في زكاته قبل ما يتباع.'), `zakat method: trade real estate\n${method}`);
  await page.locator('.zk-method').screenshot({ path: path.join(shotsDir, 'zakat-method.png'), style: NO_CHROME });
  // the hawl form: the silver basis says what it does, not that it is better
  await h.click('حدد بداية الحول');
  const hawlForm = plain(await h.modal().innerText());
  assert.ok(hawlForm.includes('نصاب الفضة أقل في القيمة، فالزكاة بتجب على ناس أكتر'), hawlForm);
  assert.ok(!/أنفع|أفضل|الأحوط/.test(hawlForm), `the hawl form ranks no basis: ${hawlForm}`);
  await h.closeModal();
  // the holding form: the 0% option of long-term shares keeps its condition
  await h.goto('investments');
  await h.click('استثمار جديد');
  await h.click('.hf-class[data-value="stock"]');
  const hint = plain(await h.modal().locator('.hf-zakat-hint').innerText());
  assert.ok(hint.includes('أو في الربح بس لو الشركة مش تجارية أو ما عندهاش أصول زكوية (وساعتها خليها 0%)') && hint.includes('ودي احتياط من ميزان'), `shares zakat hint: ${hint}`);
  await h.modal().locator('.hf-zakat-hint').screenshot({ path: path.join(shotsDir, 'holding-shares-zakat-hint.png') });
  // real estate bought for trade: zakat every hawl is Mizan's rule, and the hint says that scholars differ
  await h.click('تغيير النوع');
  await h.click('.hf-class[data-value="real_estate"]');
  const estateHint = plain(await h.modal().locator('.hf-zakat-hint').innerText());
  assert.ok(estateHint.includes('والعقار اللي اشتريته بنية التجارة قاعدة ميزان إنه يتزكّى كل حول بقيمته السوقية (100%)')
    && estateHint.includes('والعلماء مختلفين في المسألة دي'), `real estate zakat hint: ${estateHint}`);
  await h.closeModal();
  // Ramadan (20 February 2027 is in Ramadan 1448): the zakat al-fitr note
  await app.context.clock.install({ time: new Date('2027-02-20T10:00:00+02:00') });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 15000 });
  await h.goto('zakat');
  const fitrBox = page.locator('.alert', { hasText: 'زكاة الفطر' });
  const fitr = plain(await fitrBox.innerText());
  assert.ok(fitr.includes('والعلماء مختلفين في شروط وجوبها وفي إخراجها أكل أو فلوس') && fitr.includes('جهة رسمية أو عالم تثق فيه'), fitr);
  assert.ok(!/النصاب|ملهاش علاقة/.test(fitr), `the fitr note states no disputed condition: ${fitr}`);
  await fitrBox.screenshot({ path: path.join(shotsDir, 'zakat-fitr-ramadan.png') });
  await app.context.close();
}

// The nisab basis line on the zakat screen (nisabInfo, settings.nisabGoldKarat): 85 g of 21K by default, said to be Dar
// al-Ifta's figure with fatwas 8087 and 8848 linked beside it; 85 g of 24K (pure gold) and 595 g of silver are the
// user's choice and link nothing; with no 21K price the 21K gram is priced from the 24K one (x 21 / 24) and the card
// says so; with no price at all it names the price it needs. Only the threshold changes with the karat.
async function nisabBasisLine({ openApp, assert, shotsDir }) {
  const app = await openApp();
  const { page, h } = app;
  const { sourcesFor } = await esm('src/core/sources.js');
  const ifta = sourcesFor(['ifta-fatwa-8087', 'ifta-fatwa-8848']).map((s) => s.url);
  await h.finishOnboarding();
  await h.dispatch({ type: 'settings/update', patch: { metalPrices: { gold24: 660000, gold21: 577500, gold18: 495000, silver: 7800 } } });
  await h.goto('zakat');
  const card = page.locator('.zk-nisab');
  const line = page.locator('.zk-nisab-line');
  const read = async () => ({
    karat: await line.getAttribute('data-karat'),
    text: plain(await line.locator('span').first().innerText()),
    links: await line.locator('a.source-link').evaluateAll((els) => els.map((a) => a.getAttribute('href'))),
    card: plain(await card.innerText()),
  });
  const show = async (patch) => { await h.dispatch({ type: 'settings/update', patch }); await h.settle(150); return read(); };

  let n = await read();
  assert.equal((await h.state()).settings.nisabGoldKarat, 21, 'karat 21 by default');
  assert.equal(n.karat, '21');
  assert.equal(n.text, 'النصاب: قيمة 85 جرام ذهب عيار 21، وده رقم دار الإفتاء المصرية.');
  assert.deepEqual(n.links, ifta, 'karat 21 links fatwas 8087 and 8848 beside the line');
  assert.ok(n.card.includes('محسوب على الذهب عيار 21') && n.card.includes('الأساس الذهب عيار 21') && n.card.includes('الوزن 85 جرام'), n.card);
  assert.match(n.card, /قيمة النصاب 490,875/, '85 x 5,775');
  assert.equal(await card.locator('.zk-nisab-from24').count(), 0, 'a 21K price saved: nothing worked out from 24K');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: path.join(shotsDir, 'zakat-nisab-21.png'), style: NO_CHROME });

  n = await show({ nisabGoldKarat: 24 });
  assert.equal(n.karat, '24');
  assert.equal(n.text, 'النصاب: قيمة 85 جرام ذهب عيار 24 (ذهب خالص)، حسب اختيارك في الإعدادات.');
  assert.deepEqual(n.links, [], 'karat 24 names no one and links nothing');
  assert.ok(n.card.includes('محسوب على الذهب عيار 24') && n.card.includes('الأساس الذهب عيار 24'), n.card);
  assert.match(n.card, /قيمة النصاب 561,000/, '85 x 6,600');
  await card.screenshot({ path: path.join(shotsDir, 'zakat-nisab-24.png'), style: NO_CHROME });

  n = await show({ nisabBasis: 'silver' });
  assert.equal(n.karat, '');
  assert.equal(n.text, 'النصاب: قيمة 595 جرام فضة، حسب اختيارك في الإعدادات.');
  assert.deepEqual(n.links, [], 'silver links nothing');
  assert.match(n.card, /قيمة النصاب 46,410/, '595 x 78');

  // karat 21 with only a 24K price: the 21K gram is 6,600 x 21 / 24 = 5,775. The nisab line states only Dar al-Ifta's
  // figure; the arithmetic is Mizan's and only the card's first-person note says it, away from the attribution
  n = await show({ nisabBasis: 'gold', nisabGoldKarat: 21, metalPrices: { gold21: 0 } });
  assert.equal(n.text, 'النصاب: قيمة 85 جرام ذهب عيار 21، وده رقم دار الإفتاء المصرية.');
  assert.deepEqual(n.links, ifta);
  assert.match(n.card, /قيمة النصاب 490,875/, '85 x 6,600 x 21 / 24');
  assert.equal(plain(await card.locator('.zk-nisab-from24').innerText()), 'سعر عيار 21 مش متسجل، فحسبناه من سعر عيار 24 × 21 ÷ 24. سجّل سعر جرام عيار 21 من غير مصنعية عشان النصاب يبقى بسعر السوق.');
  // the method card's nisab line credits the figure to Dar al-Ifta and carries its sources: it states only the figure
  // too, and the arithmetic stays in the card's first-person note
  await page.locator('.zk-method > summary').click();
  await h.settle(100);
  const methodNisab = plain(await page.locator('.zk-method-list > li').first().innerText());
  assert.ok(methodNisab.startsWith('النصاب دلوقتي: قيمة 85 جرام ذهب عيار 21. والاختيارات في الإعدادات:'), `method nisab line: ${methodNisab}`);
  assert.ok(!methodNisab.includes('محسوب من سعر عيار 24'), `method nisab line says no arithmetic: ${methodNisab}`);
  await card.screenshot({ path: path.join(shotsDir, 'zakat-nisab-21-from-24.png'), style: NO_CHROME });
  // the learn screen's nisab paragraph states the same figure, and the arithmetic is only in a first-person note under it
  await h.goto('learn');
  await page.locator('#learn-zakat > summary').click();
  await h.settle(100);
  const learnZakat = plain(await page.locator('#learn-zakat').innerText());
  assert.ok(learnZakat.includes('وميزان بيحسب دلوقتي على قيمة 85 جرام ذهب عيار 21 حسب اختيارك في الإعدادات.'), `learn nisab paragraph: ${learnZakat.slice(0, 900)}`);
  assert.ok(!learnZakat.includes('محسوب من سعر عيار 24'), `learn nisab paragraph says no arithmetic: ${learnZakat.slice(0, 900)}`);
  assert.ok(learnZakat.includes('سعر عيار 21 مش متسجل، فحسبناه من سعر عيار 24 × 21 ÷ 24.'), `learn first-person note: ${learnZakat.slice(0, 1200)}`);
  await h.goto('zakat');
  await h.settle(100);

  // no gold price at all: the alert names the 21K price, and the 24K one as the other way
  n = await show({ metalPrices: { gold24: 0 } });
  assert.ok(n.card.includes('سجّل سعر جرام الذهب عيار 21 (أو سعر عيار 24 ونحسب منه سعر عيار 21): من غير سعر الجرام مش هنعرف النصاب ولا الزكاة المستحقة.'), n.card);
  assert.ok(n.card.includes('قيمة النصاب —'), n.card);
  n = await show({ nisabGoldKarat: 24 });
  assert.ok(n.card.includes('سجّل سعر جرام الذهب عيار 24: من غير سعر الجرام'), n.card);
  await app.context.close();
}

// Expected returns: every screen that shows a class's return shows the one the app uses (the user's setting, else the
// class default): the holding form's cards and hint, the investments starters, the learn cards. Foreign currency has no
// return of its own, so the 6 an older copy saved for it is never shown (0%), and settings has no input for it.
async function returnsFromSettings({ openApp, assert, shotsDir }) {
  const app = await openApp();
  const { page, h } = app;
  await h.finishOnboarding();
  await h.dispatch({ type: 'settings/update', patch: { expectedReturns: { foreign_currency: 6, sukuk: 12 } } });
  await h.goto('investments');
  const starter = plain(await page.locator('.inv-starter[data-cls="sukuk"]').innerText());
  assert.ok(starter.includes('عائد متوقع ~12%') && !starter.includes('17%'), `sukuk starter: ${starter}`);
  await h.click('استثمار جديد');
  const sukukCard = plain(await h.modal().locator('.hf-class[data-value="sukuk"]').innerText());
  assert.ok(sukukCard.includes('عائد متوقع ~12%'), `sukuk card: ${sukukCard}`);
  const fcCard = plain(await h.modal().locator('.hf-class[data-value="foreign_currency"]').innerText());
  assert.ok(fcCard.includes('مفيش عائد') && !fcCard.includes('6%'), `foreign currency card: ${fcCard}`);
  await h.click('.hf-class[data-value="foreign_currency"]');
  const fcHint = plain(await h.modal().locator('.field[data-field="expectedReturnPct"] .field-hint').innerText());
  assert.ok(fcHint.includes('(0%)') && !fcHint.includes('6%'), `foreign currency return hint: ${fcHint}`);
  assert.equal(await h.modal().locator('input[name="expectedReturnPct"]').getAttribute('placeholder'), '0');
  await h.click('تغيير النوع');
  await h.click('.hf-class[data-value="sukuk"]');
  const sukukHint = plain(await h.modal().locator('.field[data-field="expectedReturnPct"] .field-hint').innerText());
  assert.ok(sukukHint.includes('(12%)'), `sukuk return hint: ${sukukHint}`);
  await h.closeModal();
  await h.goto('learn');
  await page.locator('#learn-invest > summary').click();
  await h.settle(100);
  const learnCard = (title) => page.locator('#learn-invest article.learn-asset', { has: page.locator('h3.learn-asset-title', { hasText: title }) });
  const fcLearn = plain(await learnCard('عملة أجنبية').innerText());
  assert.ok(fcLearn.includes('عائد متوقع: 0% سنويًا') && !fcLearn.includes('6%'), `foreign currency learn card: ${fcLearn}`);
  assert.ok(plain(await learnCard('صكوك').innerText()).includes('عائد متوقع: 12% سنويًا'), 'sukuk learn card');
  await learnCard('عملة أجنبية').screenshot({ path: path.join(shotsDir, 'learn-foreign-currency.png') });
  await h.goto('settings', { section: 'investing' });
  await page.locator('#settings-investing details > summary').first().click();
  await h.settle(100);
  assert.equal(await page.locator('input[name="ret_foreign_currency"]').count(), 0, 'no expected-return input for foreign currency');
  assert.equal(await page.locator('input[name="ret_sukuk"]').inputValue(), '12');
  await app.context.close();
}

module.exports = {
  name: 'investments',
  async run(ctx) {
    await core(ctx);
    const sar = await sarSupported(ctx.h);
    if (sar) {
      await saudi(ctx);
      await twoCurrencies(ctx);
    } else console.log(`investments journey: Saudi riyal steps skipped ${SAR_NOTE}`);
    await metalPrices(ctx, { sar });
    await pricesOfTheDay(ctx);
    await sellAndDrift(ctx);
    await shariaCopy(ctx);
    await nisabBasisLine(ctx);
    await returnsFromSettings(ctx);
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
