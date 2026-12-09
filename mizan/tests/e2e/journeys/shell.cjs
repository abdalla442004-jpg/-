// Shell journey: navigation (bottom nav + more sheet), hide amounts, theme, FAB, persistence across reload.
module.exports = {
  name: 'shell',
  async run({ page, h, assert, errors }) {
    // Fresh state: onboarding, no navigation.
    await h.waitView('onboarding');
    assert.equal(await page.locator('.bottom-nav').count(), 0, 'onboarding has no nav');
    await h.goto('settings', null, { wait: false });
    await h.waitView('onboarding'); // still onboarding for any route

    await h.finishOnboarding();
    await h.goto('dashboard');
    assert.equal(await page.locator('main#main').getAttribute('id'), 'main');

    // Bottom nav items.
    for (const [href, id] of [['#/transactions', 'transactions'], ['#/plan', 'plan'], ['#/dashboard', 'dashboard']]) {
      await h.click(`.bottom-nav a[href="${href}"]`);
      await h.waitView(id);
      assert.equal(await page.locator(`.bottom-nav a[href="${href}"]`).getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('.bottom-nav [aria-current="page"]').count(), 1);
    }
    assert.equal(await page.locator('.bottom-nav > :nth-child(3)').getAttribute('class'), 'bottom-nav-spacer');

    // More sheet reaches every other route.
    const more = ['investments', 'accounts', 'budget', 'zakat', 'goals', 'debts', 'reports', 'learn', 'settings'];
    for (const id of more) {
      await h.click('المزيد');
      await page.waitForSelector('.more-sheet', { timeout: 5000 });
      assert.equal(await page.locator('.more-sheet .more-item').count(), more.length);
      await h.click(`.more-sheet a[href="#/${id}"]`);
      await h.waitView(id);
      await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
      assert.match(await page.title(), /· ميزان$/);
    }
    // Back to the top: scroll position is reset on route change.
    await h.goto('dashboard');
    assert.equal(await page.evaluate(() => window.scrollY), 0);

    // Hide amounts toggle.
    await h.click('.app-topbar .eye-btn');
    assert.equal(await page.evaluate(() => document.body.classList.contains('hide-amounts')), true);
    assert.equal((await h.state()).settings.hideAmounts, true);
    await h.click('.app-topbar .eye-btn');
    assert.equal(await page.evaluate(() => document.body.classList.contains('hide-amounts')), false);

    // Theme follows the OS (settings.theme = auto), explicit setting wins.
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    assert.equal(await theme(), 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await h.settle(100);
    assert.equal(await theme(), 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await h.settle(100);
    assert.equal(await theme(), 'light');
    await h.dispatch({ type: 'settings/update', patch: { theme: 'dark' } });
    assert.equal(await theme(), 'dark');
    assert.equal(await page.evaluate(() => localStorage.getItem('mizan-theme')), 'dark');
    await h.dispatch({ type: 'settings/update', patch: { theme: 'auto' } });
    assert.equal(await theme(), 'light');

    // Unknown route and onboarding redirect go to the dashboard.
    await h.goto('no-such-page', null, { wait: false });
    await h.waitView('dashboard');
    await h.goto('onboarding', null, { wait: false });
    await h.waitView('dashboard');

    // FAB opens the add-transaction form (a modal; before the form exists it explains itself with a toast).
    await h.click('.fab');
    await page.waitForSelector('.modal, .toast', { timeout: 5000 });
    if (await page.locator('.modal').count()) await h.closeModal();

    // Data survives a reload.
    await h.dispatch({ type: 'account/add', account: { name: 'حساب الاختبار', type: 'cash', openingBalance: 150000 } });
    await page.evaluate(() => window.__mizan.store.flush());
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('html[data-ready]', { state: 'attached' });
    const st = await h.state();
    assert.ok(st.accounts.some((a) => a.name === 'حساب الاختبار'), 'account persisted after reload');
    assert.equal(st.meta.onboarded, true);
    await h.waitView('dashboard');
    await h.shot('shell-dashboard.png');
    assert.deepEqual(errors, []);
  },
};
