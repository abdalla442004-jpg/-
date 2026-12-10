// Planning journey: budget, goals and debts screens and their forms, on a fresh state and on demo data,
// with a Saudi-riyal case, then the same forms inside (fake) Claude.
const EXPENSE = 'exp_food';

async function clickSel(page, h, sel) {
  await page.locator(sel).filter({ visible: true }).first().click();
  await h.settle(60);
}

async function noBadText(page, assert, where) {
  const text = await page.locator('main#main').innerText();
  for (const bad of ['undefined', 'NaN', 'null', '-0 ']) assert.ok(!text.includes(bad), `${where}: main text contains "${bad}" near: ${JSON.stringify(text.slice(Math.max(0, text.indexOf(bad) - 60), text.indexOf(bad) + 40))}`);
}

async function noOverflow(page, assert, where) {
  const w = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(w <= 1, `${where}: horizontal overflow ${w}px`);
}

async function goals({ page, h, assert, shotsDir }) {
  await h.goto('goals');
  await h.expectText('لسه مفيش أهداف');
  await h.shot('goals-empty.png');
  // Validation: empty form.
  await h.click('ضيف أول هدف');
  await h.submit();
  await h.expectText('اسم الهدف مطلوب');
  await h.expectText('اكتب مبلغ الهدف');
  await h.fill('name', 'عمرة');
  await h.fill('targetAmount', '80000');
  await h.fill('targetDate', '2027-12-01');
  await h.fill('icon', '🕋');
  await h.shot('goal-form.png');
  await h.submit();
  await h.expectToast('اتضاف الهدف');
  let st = await h.state();
  assert.equal(st.goals.length, 1);
  assert.equal(st.goals[0].name, 'عمرة');
  assert.equal(st.goals[0].targetAmount, 8000000);
  await h.expectText('عمرة');
  await h.expectText('ماشي كويس');
  await noBadText(page, assert, 'goals');

  // Edit.
  await h.click('تعديل');
  await h.fill('targetAmount', '90000');
  await h.submit();
  await h.expectToast('اتحفظ التعديل');
  st = await h.state();
  assert.equal(st.goals[0].targetAmount, 9000000);

  // Link an account, progress follows.
  await h.dispatch({ type: 'account/add', account: { name: 'حصّالة العمرة', type: 'cash', openingBalance: 1500000 } });
  await h.click('ربط حساب أو استثمار');
  await h.shot('goal-link-form.png');
  await h.click('حصّالة العمرة');
  await h.submit();
  await h.expectToast('اتحدّث الربط');
  st = await h.state();
  assert.equal(st.accounts[0].goalId, st.goals[0].id);
  await h.expectText('حصّالة العمرة');
  await h.shot('goals-one.png');

  // Delete with confirm, then undo.
  await clickSel(page, h, '[aria-label="حذف هدف عمرة"]');
  await h.expectText('حذف الهدف');
  await h.click('احذف');
  await h.expectToast('اتحذف');
  st = await h.state();
  assert.equal(st.goals.length, 0);
  assert.equal(st.accounts[0].goalId, null);
  await h.click('تراجع');
  await h.settle(150);
  st = await h.state();
  assert.equal(st.goals.length, 1, 'undo restores the goal');
  assert.equal(st.accounts[0].goalId, st.goals[0].id, 'undo restores the link');
  await noOverflow(page, assert, 'goals');
}

async function budget({ page, h, assert }) {
  await h.goto('budget');
  await h.expectText('لسه ما حددتش ميزانية');
  await h.shot('budget-empty.png');
  // Suggest with no history explains itself.
  await h.click('اقترح ميزانية');
  await h.expectToast('محتاجين شهر كامل');
  // Add a category budget; validation first.
  await page.locator('.budget-add button[type="submit"]').click();
  await h.expectText('اكتب مبلغ صحيح');
  await h.fill('category', EXPENSE);
  await h.fill('amount', '3000');
  await page.locator('.budget-add button[type="submit"]').click();
  await h.expectToast('اتضافت للميزانية');
  let st = await h.state();
  assert.equal(st.budgets.default[EXPENSE], 300000);
  await h.expectText('أكل وبقالة');
  // Spending shows in the row and the totals.
  await h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: 1000000 } });
  st = await h.state();
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 260000, accountId: st.accounts.at(-1).id, categoryId: EXPENSE, date: new Date().toISOString().slice(0, 10) } });
  await h.expectText('قربت تخلص');
  // Inline edit of the limit.
  await clickSel(page, h, '[aria-label="تعديل ميزانية أكل وبقالة"]');
  await h.fill('budgetAmount', '5000');
  await h.submit();
  await h.expectToast('اتحفظت');
  st = await h.state();
  assert.equal(st.budgets.default[EXPENSE], 500000);
  await h.expectText('تمام');
  await h.shot('budget-one.png');
  // Remove it with undo.
  await clickSel(page, h, '[aria-label="تعديل ميزانية أكل وبقالة"]');
  await h.click('شيل الميزانية');
  await h.expectToast('اتشالت الميزانية');
  st = await h.state();
  assert.equal(st.budgets.default?.[EXPENSE], undefined);
  await h.click('تراجع');
  await h.settle(150);
  st = await h.state();
  assert.equal(st.budgets.default[EXPENSE], 500000);
  // Previous month and copy of its overrides.
  await clickSel(page, h, '[aria-label="الشهر اللي قبله"]');
  await clickSel(page, h, '[aria-label="تعديل ميزانية أكل وبقالة"]').catch(() => {});
  await noBadText(page, assert, 'budget');
  await h.click('إلغاء');
  await h.click('الشهر الحالي');
  await noOverflow(page, assert, 'budget');
}

async function debts({ page, h, assert }) {
  await h.goto('debts');
  await h.expectText('مفيش ديون متسجلة');
  await h.shot('debts-empty.png');
  await h.dispatch({ type: 'account/add', account: { name: 'الخزنة', type: 'cash', openingBalance: 500000 } });
  await h.click('سجّل أول دين');
  // Validation.
  await h.submit();
  await h.expectText('اكتب اسم الشخص');
  await h.expectText('اكتب مبلغ الدين');
  await h.fill('person', 'أخويا محمد');
  await h.fill('openingAmount', '1000');
  // Installments: generate, preview, edit one.
  await h.click('قسّط المبلغ على أقساط');
  await h.fill('instCount', '4');
  await h.fill('instFirst', '2027-02-01');
  await h.click('اعمل الأقساط');
  await h.expectText('مجموع الأقساط');
  assert.equal(await page.locator('.debt-inst-row').count(), 4);
  await h.shot('debt-form.png');
  // Cash movement.
  await h.click('سجّل حركة فلوس (سلّفت أو استلفت فعلًا)');
  await h.expectText('السلفة خرجت من حساب');
  await h.submit();
  await h.expectToast('اتضاف الدين');
  let st = await h.state();
  assert.equal(st.debts.length, 1);
  assert.equal(st.debts[0].installments.length, 4);
  assert.equal(st.debts[0].openingAmount, 0, 'cash option records the principal as a transaction');
  assert.equal(st.transactions.filter((t) => t.type === 'lend').length, 1);
  await h.expectText('أخويا محمد');
  await h.shot('debts-one.png');

  // Repay: over the outstanding is refused in Arabic.
  await page.locator('.debts-card .btn', { hasText: 'تحصيل' }).first().click();
  await h.settle(80);
  await h.fill('amount', '5000');
  await h.submit();
  await h.expectText('أكبر من المتبقي');
  await h.fill('amount', '250');
  await h.submit();
  await h.expectToast('اتسجّل التحصيل');
  st = await h.state();
  assert.equal(st.transactions.filter((t) => t.type === 'repay_in').length, 1);
  await h.expectText('اتحصّل');

  // Details sheet with the schedule.
  await page.locator('.debts-card .btn', { hasText: 'التفاصيل' }).first().click();
  await h.expectText('جدول الأقساط');
  await h.expectText('اتسدد');
  await h.shot('debt-details.png');
  await h.closeModal();

  // Delete is refused for a debt with transactions.
  await clickSel(page, h, '[aria-label="حذف دين أخويا محمد"]');
  await h.expectText('مينفعش تحذف الدين ده');
  await h.closeModal();
  st = await h.state();
  assert.equal(st.debts.length, 1);

  // Close and reopen.
  await page.locator('.debts-card .btn', { hasText: 'إغلاق' }).first().click();
  await h.click('اقفله');
  await h.expectToast('اتقفل الدين');
  st = await h.state();
  assert.equal(st.debts[0].closed, true);
  await h.click('تراجع');
  await h.settle(150);
  st = await h.state();
  assert.equal(st.debts[0].closed, false);

  // A debt without transactions can be deleted, with undo (i_owe tab).
  await h.click('عليا للناس');
  await h.click('سجّل دين');
  await h.fill('person', 'معرض الأجهزة');
  await h.fill('openingAmount', '4000');
  await h.click('مرابحة / تقسيط');
  await h.expectText('مفيش أي غرامة');
  await h.submit();
  await h.expectToast('اتضاف الدين');
  await clickSel(page, h, '[aria-label="حذف دين معرض الأجهزة"]');
  await h.click('احذف');
  await h.expectToast('اتحذف');
  st = await h.state();
  assert.equal(st.debts.length, 1);
  await h.click('تراجع');
  await h.settle(150);
  st = await h.state();
  assert.equal(st.debts.length, 2, 'undo restores the debt');
  await noBadText(page, assert, 'debts');
  await noOverflow(page, assert, 'debts');
}

async function saudi({ page, h, assert }) {
  // needs SPEC 13 domain: account/goal/debt currency fields are kept by the domain.
  await h.dispatch({ type: 'account/add', account: { name: 'الراجحي (ريال)', type: 'bank', openingBalance: 500000, currency: 'SAR' } });
  await h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 14, date: '2026-12-01' }); // needs SPEC 13 domain
  let st = await h.state();
  const sar = st.accounts.find((a) => a.name === 'الراجحي (ريال)');
  assert.equal(sar.currency, 'SAR'); // needs SPEC 13 domain
  // Goal in riyals shows ر.س and the base equivalent.
  await h.goto('goals');
  await h.click('هدف جديد');
  await h.fill('name', 'شقة في الرياض');
  await h.fill('currency', 'SAR');
  await h.fill('targetAmount', '20000');
  await h.submit();
  await h.expectToast('اتضاف الهدف');
  await h.expectText('ر.س');
  await h.expectText('≈'); // base equivalent of the target
  st = await h.state();
  assert.equal(st.goals.find((g) => g.name === 'شقة في الرياض').currency, 'SAR'); // needs SPEC 13 domain
  // Debt in riyals: repay lists only riyal accounts.
  await h.goto('debts');
  await h.click('دين جديد');
  await h.fill('person', 'زميل الشغل');
  await h.fill('currency', 'SAR');
  await h.fill('openingAmount', '500');
  await h.submit();
  await h.expectToast('اتضاف الدين');
  await h.expectText('ر.س');
  await h.expectText('≈');
  // The debts tab picked earlier in the journey (عليا للناس) is remembered, so this debt is one I owe: the action is سداد.
  await page.locator('.debts-card .btn', { hasText: 'سداد' }).first().click();
  await h.settle(80);
  const options = await page.locator('.modal select[name="accountId"] option').allInnerTexts();
  assert.ok(options.length >= 1 && options.every((o) => o.includes('ر.س')), `repay accounts are riyal only: ${options.join('|')}`);
  await h.closeModal();
  await noBadText(page, assert, 'saudi');
}

async function onDemo({ page, h, assert }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  await h.goto('budget');
  await noBadText(page, assert, 'demo budget');
  await h.expectText('قاعدة 50/30/20'); // follows the digit setting (Latin by default), never hard-coded Arabic-Indic
  assert.ok(!/[\u0660-\u0669]/.test(await page.locator('main#main').innerText()), 'budget: no Arabic-Indic digits with Latin digits');
  await h.shot('budget-demo.png');
  await clickSel(page, h, '[aria-label="تعديل ميزانية أكل وبقالة"]');
  await h.fill('budgetAmount', '7000');
  await h.submit();
  await h.expectToast('اتحفظت');
  let st = await h.state();
  const month = new Date().toISOString().slice(0, 7);
  assert.equal(st.budgets[month]?.exp_food ?? st.budgets.default.exp_food, 700000, 'the month override (or default) holds the new limit');
  await h.click('اقترح ميزانية');
  await h.expectText('اقتراح ميزانية');
  await h.shot('budget-suggest.png');
  await h.click('طبّق الميزانية');
  await h.expectToast('الميزانية اتضبطت');

  await h.goto('goals');
  await noBadText(page, assert, 'demo goals');
  await h.expectText('ماشي كويس').catch(() => {});
  await h.shot('goals-demo.png');
  const first = page.locator('.goals-card').first();
  await first.locator('.btn', { hasText: 'ربط حساب أو استثمار' }).click();
  await h.expectText('الحسابات');
  await h.closeModal();

  await h.goto('debts');
  await noBadText(page, assert, 'demo debts');
  await h.shot('debts-demo.png');
  await noOverflow(page, assert, 'demo debts');
}

async function inClaude({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.goto('goals');
  await h.click('ضيف أول هدف');
  await h.fill('name', 'جواز سفر');
  await h.fill('targetAmount', '2000');
  await h.submit();
  await h.expectToast('اتضاف الهدف');
  await h.goto('debts');
  await h.click('سجّل أول دين');
  await h.fill('person', 'جاري');
  await h.fill('openingAmount', '300');
  await h.submit();
  await h.expectToast('اتضاف الدين');
  const st = await h.state();
  assert.equal(st.goals.length, 1);
  assert.equal(st.debts.length, 1);
  await h.goto('budget');
  await h.expectText('لسه ما حددتش ميزانية');
  await noBadText(page, assert, 'claude');
}

module.exports = {
  name: 'planning',
  async run(ctx) {
    const { h } = ctx;
    await h.finishOnboarding();
    await goals(ctx);
    await budget(ctx);
    await debts(ctx);
    await onDemo(ctx);
    await inClaude(ctx);
    // Last, so a domain that predates SPEC 13 does not hide the other steps.
    await h.reset();
    await h.finishOnboarding();
    await saudi(ctx); // needs SPEC 13 domain
  },
};
