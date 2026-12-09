// Plan journey: the dashboard and the "وزّع فلوسك" screen on a fresh state and on demo data, guided execution,
// pending recurring post / skip with undo, a Saudi-riyal case, then the same screens inside (fake) Claude.
const today = () => new Date().toISOString().slice(0, 10);

async function noBadText(page, assert, where) {
  const text = await page.locator('main#main').innerText();
  for (const bad of ['undefined', 'NaN', 'null', '-0 ']) {
    const i = text.indexOf(bad);
    assert.ok(i < 0, `${where}: main text contains "${bad}" near: ${JSON.stringify(text.slice(Math.max(0, i - 60), i + 40))}`);
  }
}

async function noOverflow(page, assert, where) {
  const w = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(w <= 1, `${where}: horizontal overflow ${w}px`);
}

async function fresh({ page, h, assert }) {
  await h.goto('dashboard');
  await h.expectText('يلا نبدأ');
  await h.expectText('ضيف حساباتك وأرصدتها');
  await h.shot('dashboard-fresh.png');
  await noBadText(page, assert, 'fresh dashboard');
  // Quick action opens the form (no account: offers to create one).
  await h.click('مصروف');
  await h.settle(100);
  assert.ok(await page.locator('.modal').count() > 0, 'quick action opens a modal');
  await h.closeModal();
  // Checklist button opens the account form.
  await h.click('ضيف حساب');
  await h.expectText('اسم الحساب');
  await h.closeModal();

  // Plan: no accounts -> empty state, manual mode still works with a validation error first.
  await h.goto('plan');
  await h.expectText('لسه مفيش حسابات');
  await h.shot('plan-fresh.png');
  await h.click('مبلغ أحدده');
  await h.expectText('المبلغ اللي عايز توزّعه');
  await h.click('وزّع المبلغ');
  await h.expectText('اكتب مبلغ أكبر من صفر');
  await h.fill('manualAmount', '20000');
  await h.click('وزّع المبلغ');
  await h.expectText('خطوات التوزيع');
  await h.expectText('نفّذ');
  await h.expectText('متوقعة مش مضمونة');
  const first = await page.locator('.plan-action').count();
  assert.ok(first >= 1, 'manual plan shows actions');
  await h.shot('plan-manual.png');
  await noBadText(page, assert, 'manual plan');
  await noOverflow(page, assert, 'manual plan');
  await h.click('امسح');
  await h.expectText('اكتب المبلغ وهنقولك توزّعه إزاي');
  await h.click('فلوسي المركونة');
}

async function demo({ page, h, assert }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  await h.goto('dashboard');
  await h.expectText('ميزان السيولة');
  await h.expectText('مركونة');
  await h.expectText('وزّعها');
  await h.expectText('صافي ثروتك');
  await h.expectText('الزكاة');
  assert.ok(await page.locator('.dashboard-seg').count() >= 3, 'liquidity bar has segments');
  assert.ok(await page.locator('.dashboard-insight').count() <= 5, 'at most five insights');
  await noBadText(page, assert, 'demo dashboard');
  await noOverflow(page, assert, 'demo dashboard');
  await h.shot('dashboard-demo.png');
  // The formula explains itself.
  await page.locator('.dashboard-networth summary').first().click();
  await h.expectText('صافي الثروة = السيولة');

  // Insight action button navigates.
  const insightBtn = page.locator('.dashboard-insight .btn').first();
  const label = (await insightBtn.innerText()).trim();
  assert.ok(label.length > 0);
  await insightBtn.click();
  await h.settle(150);
  assert.notEqual(await page.locator('main#main').getAttribute('data-view'), 'dashboard', 'insight action leaves the dashboard');

  // Idle card -> plan.
  await h.goto('dashboard');
  await h.click('وزّعها');
  await h.waitView('plan');
  await h.expectText('صورة سيولتك');
  await h.expectText('إزاي اتحسبت؟');
  await h.expectText('قبل ما تنفّذ اتأكد من');
  await h.expectText('الطوارئ');
  const actions = await page.locator('.plan-action').count();
  assert.ok(actions >= 2, 'demo plan has actions');
  await noBadText(page, assert, 'demo plan');
  await noOverflow(page, assert, 'demo plan');
  await h.shot('plan-demo.png');

  // Guided execution: the first action is a transfer to the emergency savings account.
  const beforeIds = new Set((await h.state()).transactions.map((t) => t.id));
  const before = beforeIds.size;
  const idleBefore = await page.locator('.plan-row[data-row="idle"] .plan-row-value').innerText();
  await page.locator('.plan-exec').first().click();
  await h.settle(150);
  await h.expectText('تحويل');
  const amount = await page.locator('.modal [name="amount"], .modal [data-name="amount"]').first().evaluate((n) => (n.querySelector ? (n.querySelector('input') || n).value : n.value));
  assert.ok(String(amount).length > 0, 'transfer amount is prefilled');
  await h.shot('plan-exec-form.png');
  await h.submit();
  await h.settle(200);
  const st = await h.state();
  assert.equal(st.transactions.length, before + 1, 'one transfer was recorded');
  const added = st.transactions.filter((t) => !beforeIds.has(t.id));
  assert.equal(added.length, 1);
  assert.equal(added[0].type, 'transfer');
  assert.ok(added[0].toAccountId && added[0].accountId, 'transfer has both accounts');
  await h.expectText('خلّصت خطوات التنفيذ');
  await h.settle(150);
  const idleAfter = await page.locator('.plan-row[data-row="idle"] .plan-row-value').innerText();
  assert.notEqual(idleAfter, idleBefore, 'idle money shrinks after executing a step');
  assert.ok(await page.locator('.plan-action').count() <= actions, 'the plan never grows after executing a step');
  await h.shot('plan-after-exec.png');

  // Holding action: choose an existing holding or create one, then the buy form opens.
  const holdingBtn = page.locator('.plan-action', { has: page.locator('.plan-exec', { hasText: 'اشتري' }) }).locator('.plan-exec').first();
  if (await holdingBtn.count()) {
    await holdingBtn.click();
    await h.settle(150);
    const chooser = page.locator('.plan-choice').first();
    if (await chooser.count()) await chooser.click(); else assert.ok(await page.locator('.modal').count() > 0);
    await h.settle(150);
    assert.ok(await page.locator('.modal').count() > 0, 'a holding or purchase form is open');
    await h.shot('plan-exec-holding.png');
    await h.closeModal();
    await h.closeModal();
  }

  // Manual mode on demo.
  await h.click('مبلغ أحدده');
  await h.fill('manualAmount', '30000');
  await h.click('وزّع المبلغ');
  await h.expectText('خطوات التوزيع');
  await h.shot('plan-manual-demo.png');
  await h.click('فلوسي المركونة');

  // Pending recurring: post (undo) and skip.
  const acc = (await h.state()).accounts[0];
  await h.dispatch({ type: 'recurring/add', rule: { name: 'اشتراك تجريبي', frequency: 'monthly', startDate: '2026-11-01', nextDate: '2026-11-01', template: { type: 'expense', amount: 15000, accountId: acc.id, categoryId: 'exp_other' } } });
  await h.goto('dashboard');
  await h.expectText('عمليات متكررة مستنياك');
  await h.expectText('اشتراك تجريبي');
  const n0 = (await h.state()).transactions.length;
  await page.locator('[aria-label="سجّل اشتراك تجريبي"]').first().click();
  await h.expectToast('اتسجّلت العملية');
  assert.equal((await h.state()).transactions.length, n0 + 1);
  await h.click('تراجع');
  await h.settle(150);
  assert.equal((await h.state()).transactions.length, n0, 'undo removes the posted transaction');
  await h.expectText('اشتراك تجريبي');
  await page.locator('[aria-label="تخطّي اشتراك تجريبي"]').first().click();
  await h.expectToast('اتخطّينا');
  await h.settle(150);
  const rule = (await h.state()).recurring.find((r) => r.name === 'اشتراك تجريبي');
  assert.ok(rule.nextDate > '2026-11-01', 'skip moves the rule forward');
}

async function saudi({ page, h, assert }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  const st0 = await h.state();
  if (!st0.accounts.some((a) => a.currency === 'SAR')) {
    await h.dispatch({ type: 'account/add', account: { name: 'الراجحي (ريال)', type: 'bank', currency: 'SAR', openingBalance: 1200000 } });
  }
  await h.dispatch({ type: 'fx/setRate', currency: 'SAR', rate: 14.33, date: today() }); // needs SPEC 13 domain
  await h.goto('dashboard');
  await h.expectText('فلوسك حسب العملة');
  await h.expectText('ر.س');
  await h.expectText('≈');
  await noBadText(page, assert, 'saudi dashboard');
  await h.shot('dashboard-saudi.png');
  await h.goto('plan');
  await h.expectText('صورة سيولتك');
  await h.expectText('ر.س');
  await noBadText(page, assert, 'saudi plan');
  await h.shot('plan-saudi.png');
}

async function inClaude({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.loadDemo();
  await h.goto('dashboard');
  await h.expectText('اكتبها بكلامك');
  await h.expectText('اسأل ميزان');
  await h.click('وزّعها');
  await h.waitView('plan');
  await h.expectText('خطوات التوزيع');
  await page.locator('.plan-exec').first().click();
  await h.settle(150);
  await h.expectText('تحويل');
  await h.closeModal();
  await noBadText(page, assert, 'claude plan');
  // Without the sample capability the Claude buttons are hidden.
  const plain = await openApp({ claude: true, features: { sample: false } });
  await plain.h.finishOnboarding();
  await plain.h.loadDemo();
  await plain.h.goto('dashboard');
  assert.equal(await plain.page.getByText('اكتبها بكلامك').count(), 0, 'smart entry hidden without sample');
}

module.exports = {
  name: 'plan',
  async run(ctx) {
    const { h } = ctx;
    await h.finishOnboarding();
    await fresh(ctx);
    await demo(ctx);
    await inClaude(ctx);
    // Last, so a domain that predates SPEC 13 does not hide the other steps.
    await saudi(ctx); // needs SPEC 13 domain
  },
};
