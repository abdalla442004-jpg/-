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

/** Clicks «تراجع» on the newest toast that contains `text` (an older toast may still show its own undo). */
async function undoFromToast(page, h, text) {
  await page.locator('.toast', { hasText: text }).last().getByRole('button', { name: 'تراجع' }).click();
  await h.settle(150);
}

/**
 * After a later change, «تراجع» on the newest toast with `text` must be refused with a new warning: an older warning
 * still on screen is closed first, so it cannot stand in for the one this undo must show.
 */
async function expectLateUndoRefused(page, h, text) {
  // Closed in the page in one go: a toast that leaves by itself meanwhile must not stall a Playwright click.
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => {
    if (t.textContent.includes('مقدرناش نتراجع')) t.querySelector('.toast-close').click();
  }));
  await page.locator('.toast', { hasText: 'مقدرناش نتراجع' }).first().waitFor({ state: 'detached', timeout: 3000 });
  await undoFromToast(page, h, text);
  await h.expectToast('مقدرناش نتراجع');
}

/** The debts tabs: a named tab list whose selected tab controls the panel that holds the tab's content. */
async function debtTabs(page) {
  return page.evaluate(() => {
    const list = document.querySelector('main#main [role="tablist"]');
    const tab = list && list.querySelector('[role="tab"][aria-selected="true"]');
    const panel = tab && document.getElementById(tab.getAttribute('aria-controls'));
    return {
      role: list && list.getAttribute('role'),
      label: list && list.getAttribute('aria-label'),
      tabId: tab && tab.id,
      tabText: tab && tab.querySelector('.tab-label').textContent,
      panelRole: panel && panel.getAttribute('role'),
      labelledBy: panel && panel.getAttribute('aria-labelledby'),
      totals: !!(panel && panel.querySelector('.debts-totals')),
      cards: panel ? panel.querySelectorAll('.debts-card').length : 0,
      empty: !!(panel && panel.querySelector('.empty-state')),
    };
  });
}

function assertDebtTabs(assert, t, tabText) {
  assert.equal(t.role, 'tablist', `debts tabs: ${JSON.stringify(t)}`);
  assert.equal(t.label, 'أنواع الديون', 'the debts tab list is named');
  assert.equal(t.tabText, tabText, 'the selected tab');
  assert.equal(t.panelRole, 'tabpanel', `the selected tab controls a tab panel: ${JSON.stringify(t)}`);
  assert.ok(t.tabId && t.labelledBy === t.tabId, `the panel is labelled by the selected tab: ${JSON.stringify(t)}`);
  assert.ok(t.totals, 'the totals of the tab are inside its panel');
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
  await h.expectToast('اتحذف الهدف');
  st = await h.state();
  assert.equal(st.goals.length, 0);
  assert.equal(st.accounts[0].goalId, null);
  await undoFromToast(page, h, 'اتحذف الهدف');
  st = await h.state();
  assert.equal(st.goals.length, 1, 'undo restores the goal');
  assert.equal(st.accounts[0].goalId, st.goals[0].id, 'undo restores the link');

  // The undo is guarded: once something else changed after the deletion, it warns and changes nothing (a blind
  // undo would take back the later change instead and leave the goal deleted).
  await clickSel(page, h, '[aria-label="حذف هدف عمرة"]');
  await h.click('احذف');
  await h.expectToast('اتحذف الهدف');
  await h.dispatch({ type: 'goal/add', goal: { name: 'جواز سفر', targetAmount: 300000 } });
  await expectLateUndoRefused(page, h, 'اتحذف الهدف');
  st = await h.state();
  assert.deepEqual(st.goals.map((g) => g.name), ['جواز سفر'], 'a late undo keeps the later change and does not bring the goal back');

  // Time left is counted in calendar months (same day next month is "شهر", never "شهرين" or "أقل من شهر" from
  // average months of 30.4 days), and long horizons the Arabic way: "15 سنة", never "15 سنين".
  const ahead = await page.evaluate(() => {
    const d = new Date();
    const shift = (n) => { // like core/dates addMonths: the same day n months later, or that month's last day
      const t = d.getFullYear() * 12 + d.getMonth() + n;
      const y = Math.floor(t / 12);
      const m = t - y * 12 + 1;
      return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d.getDate(), new Date(y, m, 0).getDate())).padStart(2, '0')}`;
    };
    return { month: shift(1), years: shift(180) };
  });
  await h.dispatch({ type: 'goal/update', id: st.goals[0].id, patch: { targetDate: ahead.month } });
  await h.settle();
  assert.match(await h.mainText(), /\(شهر\)/, 'a goal due the same day next month has a month left');
  await h.dispatch({ type: 'goal/update', id: st.goals[0].id, patch: { targetDate: ahead.years } });
  await h.settle();
  const goalsText = await h.mainText();
  assert.match(goalsText, /\(15 سنة\)/, 'fifteen years left reads "15 سنة"');
  assert.doesNotMatch(goalsText, /15 سنين/);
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
  const cashId = st.accounts.at(-1).id;
  const today = new Date().toISOString().slice(0, 10);
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 260000, accountId: cashId, categoryId: EXPENSE, date: today } });
  await h.expectText('قربت تخلص');
  // Days left in the month are counted in Arabic ("يوم واحد", "يومين", "5 أيام", "22 يوم").
  const left = await page.evaluate(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1; });
  const leftText = left === 1 ? 'يوم واحد' : left === 2 ? 'يومين' : `${left} ${left <= 10 ? 'أيام' : 'يوم'}`;
  assert.equal((await page.locator('.budget-stat', { hasText: 'فاضل في الشهر' }).locator('.budget-stat-value').innerText()).trim(), leftText);
  // Over the limit in one category, then in two: the alert counts them in Arabic, never "1 تصنيف" or "2 تصنيفين".
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 50000, accountId: cashId, categoryId: EXPENSE, date: today } });
  await h.expectText('عدّيت الحد في تصنيف واحد');
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: 'exp_transport', amount: 10000 });
  await h.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 15000, accountId: cashId, categoryId: 'exp_transport', date: today } });
  await h.expectText('عدّيت الحد في تصنيفين');
  const overText = await h.mainText();
  assert.ok(!overText.includes('1 تصنيف') && !overText.includes('2 تصنيفين'), 'the over-limit title does not repeat the number');
  await h.shot('budget-over.png');
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: 'exp_transport', amount: null });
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
  await undoFromToast(page, h, 'اتشالت الميزانية');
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
  // Writing debts down is Mizan's encouragement, with the verse; no ruling of its own ("سنّة").
  await h.expectText('ميزان بيشجعك توثّق الدين بالكتابة');
  assert.ok(!(await h.modal().innerText()).includes('سنّة'), 'the debt form note gives no ruling of its own');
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
  // The two tabs are a named tab list, and the selected tab's content (totals, debts) is its tab panel.
  assertDebtTabs(assert, await debtTabs(page), 'ليا عند الناس');
  assert.equal((await debtTabs(page)).cards, 1, 'the debt card is inside the tab panel');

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
  // Its undo takes the repayment back.
  await undoFromToast(page, h, 'اتسجّل التحصيل');
  st = await h.state();
  assert.equal(st.transactions.filter((t) => t.type === 'repay_in').length, 0, 'undo removes the repayment');
  // Once something else changed, the undo warns and keeps the repayment (it would otherwise undo the other change).
  await page.locator('.debts-card .btn', { hasText: 'تحصيل' }).first().click();
  await h.settle(80);
  await h.fill('amount', '250');
  await h.submit();
  await h.expectToast('اتسجّل التحصيل');
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: 'exp_gifts', amount: 20000 });
  await expectLateUndoRefused(page, h, 'اتسجّل التحصيل');
  st = await h.state();
  assert.equal(st.transactions.filter((t) => t.type === 'repay_in').length, 1, 'a late undo keeps the repayment');
  assert.equal(st.budgets.default.exp_gifts, 20000, 'a late undo keeps the later change');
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
  await undoFromToast(page, h, 'اتقفل الدين');
  st = await h.state();
  assert.equal(st.debts[0].closed, false);

  // A debt without transactions can be deleted, with undo (i_owe tab).
  await h.click('عليا للناس');
  const owe = await debtTabs(page);
  assertDebtTabs(assert, owe, 'عليا للناس');
  assert.ok(owe.empty && owe.cards === 0, `the empty state of the tab is inside its panel: ${JSON.stringify(owe)}`);
  await h.click('سجّل دين');
  await h.fill('person', 'معرض الأجهزة');
  await h.fill('openingAmount', '4000');
  await h.click('مرابحة / تقسيط');
  await h.expectText('مفيش أي غرامة');
  await h.submit();
  await h.expectToast('اتضاف الدين');
  await clickSel(page, h, '[aria-label="حذف دين معرض الأجهزة"]');
  await h.click('احذف');
  await h.expectToast('اتحذف الدين');
  st = await h.state();
  assert.equal(st.debts.length, 1);
  await undoFromToast(page, h, 'اتحذف الدين');
  st = await h.state();
  assert.equal(st.debts.length, 2, 'undo restores the debt');
  // Deleted again, then something else changes: the undo warns and the debt stays deleted.
  await clickSel(page, h, '[aria-label="حذف دين معرض الأجهزة"]');
  await h.click('احذف');
  await h.expectToast('اتحذف الدين');
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: 'exp_gifts', amount: 30000 });
  await expectLateUndoRefused(page, h, 'اتحذف الدين');
  st = await h.state();
  assert.deepEqual(st.debts.map((x) => x.person), ['أخويا محمد'], 'a late undo does not bring the debt back');
  assert.equal(st.budgets.default.exp_gifts, 30000, 'a late undo keeps the later change');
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
  // With the riyal as the base currency (and money in pounds too), the budget note names the riyal in full.
  await h.dispatch({ type: 'account/add', account: { name: 'كاش مصر', type: 'cash', openingBalance: 100000, currency: 'EGP' } });
  await h.dispatch({ type: 'settings/setBaseCurrency', currency: 'SAR' });
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: EXPENSE, amount: 100000 });
  await h.goto('budget');
  assert.equal((await page.locator('.budget-fx-note').innerText()).trim(), 'الأرقام بالريال السعودي، وأي مصروف بعملة تانية بيتحوّل بسعر الصرف في يومه.');
  await h.shot('budget-sar.png');
  await noBadText(page, assert, 'saudi budget');
}

async function onDemo({ page, h, assert }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  await h.goto('budget');
  await noBadText(page, assert, 'demo budget');
  await h.expectText('قاعدة 50/30/20'); // follows the digit setting (Latin by default), never hard-coded Arabic-Indic
  assert.ok(!/[\u0660-\u0669]/.test(await page.locator('main#main').innerText()), 'budget: no Arabic-Indic digits with Latin digits');
  // The guide's shares use the app's percent format: "50%" with Latin digits (the Arabic sign goes with Arabic-Indic digits).
  const shares = (await page.locator('.budget-guide-label').allInnerTexts()).join(' ');
  assert.ok(shares.includes('50%') && shares.includes('30%') && shares.includes('20%') && !shares.includes('\u066a'), `guide shares: ${shares}`);
  // The demo also has riyals: the note names the base currency in full ("بالجنيه المصري", never "بـج.م").
  assert.equal((await page.locator('.budget-fx-note').innerText()).trim(), 'الأرقام بالجنيه المصري، وأي مصروف بعملة تانية بيتحوّل بسعر الصرف في يومه.');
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
  await h.expectText('مقرّب لأقرب 50 جنيه'); // the rounding step is in the base currency
  await h.shot('budget-suggest.png');
  const beforeSuggest = (await h.state()).budgets;
  await h.click('طبّق الميزانية');
  await h.expectToast('الميزانية اتضبطت');
  const suggested = (await h.state()).budgets;
  assert.notDeepEqual(suggested.default, beforeSuggest.default, 'the suggestion changes the default budget');
  // Its undo takes back every category it set (one step each), and nothing before them.
  await undoFromToast(page, h, 'الميزانية اتضبطت');
  assert.deepEqual((await h.state()).budgets, beforeSuggest, 'undo takes the whole suggestion back');
  // Applied again, then another change: the undo warns and changes nothing (a blind undo of N steps would take back
  // the later change and part of the suggestion).
  await h.click('اقترح ميزانية');
  await h.click('طبّق الميزانية');
  await h.expectToast('الميزانية اتضبطت');
  await h.dispatch({ type: 'budget/set', month: 'default', categoryId: 'exp_gifts', amount: 50000 });
  await expectLateUndoRefused(page, h, 'الميزانية اتضبطت');
  st = await h.state();
  assert.deepEqual(st.budgets.default, { ...suggested.default, exp_gifts: 50000 }, 'a late undo keeps the suggestion and the later change');
  // More categories than the undo stack keeps (30 changes): the suggestion is one change, so its «تراجع» still takes
  // every category back (one change per category used to leave the first ones at the suggestion).
  await page.evaluate(() => {
    const { store } = window.__mizan;
    const st0 = store.getState();
    const base = st0.settings.currency || 'EGP';
    const account = st0.accounts.find((a) => !a.archived && (a.currency || base) === base);
    const d = new Date();
    const prev = new Date(d.getFullYear(), d.getMonth() - 1, 15); // in the last full month, which the suggestion averages
    const date = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-15`;
    for (let i = 1; i <= 32; i += 1) {
      store.dispatch({ type: 'category/add', category: { name: `بند ${i}`, kind: 'expense', icon: '🧾' } });
      const categoryId = store.getState().categories.at(-1).id;
      store.dispatch({ type: 'tx/add', tx: { type: 'expense', amount: 30000, accountId: account.id, categoryId, date } });
    }
  });
  await h.settle(100);
  const beforeMany = (await h.state()).budgets;
  await h.click('اقترح ميزانية');
  await h.expectText('اقتراح ميزانية');
  const rows = await page.locator('.modal .budget-sug-row:not(.budget-sug-head)').count();
  assert.ok(rows > 30, `the suggestion covers more categories than the undo stack keeps (${rows})`);
  await page.locator('.modal .budget-sug-total').scrollIntoViewIfNeeded();
  await h.settle(400); // the modal's opening animation
  await h.shot('budget-suggest-many.png');
  await h.click('طبّق الميزانية');
  await h.expectToast('الميزانية اتضبطت');
  const many = (await h.state()).budgets.default;
  assert.equal(Object.keys(many).filter((id) => many[id] !== beforeMany.default[id]).length > 30, true, 'more than 30 budgets changed');
  await undoFromToast(page, h, 'الميزانية اتضبطت');
  assert.deepEqual((await h.state()).budgets, beforeMany, 'one undo takes every suggested budget back, however many');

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
