// Shell journey: navigation (bottom nav + more sheet), hide amounts, theme, FAB, persistence across reload,
// then the same shell inside (fake) Claude: db persistence, plain hashes, inbox, banners, downloads, assistant route.
const addAccount = (name = 'حساب الاختبار') => ({ type: 'account/add', account: { name, type: 'cash', openingBalance: 150000 } });
const dbPath = (h, p) => `data/users/${h.claudeUid()}/${p}`;

async function normalMode({ page, h, assert, errors }) {
  // Fresh state: onboarding, no navigation.
  await h.waitView('onboarding');
  assert.equal(await page.locator('.bottom-nav').count(), 0, 'onboarding has no nav');
  await h.goto('settings', null, { wait: false });
  await h.waitView('onboarding'); // still onboarding for any route

  await h.finishOnboarding();
  await h.goto('dashboard');
  assert.equal(await page.locator('main#main').getAttribute('id'), 'main');
  assert.equal(await page.locator('main#main').getAttribute('data-view'), 'dashboard');

  // Bottom nav items.
  for (const [href, id] of [['#/transactions', 'transactions'], ['#/plan', 'plan'], ['#/dashboard', 'dashboard']]) {
    await h.click(`.bottom-nav a[href="${href}"]`);
    await h.waitView(id);
    assert.equal(await page.locator(`.bottom-nav a[href="${href}"]`).getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.bottom-nav [aria-current="page"]').count(), 1);
  }
  assert.equal(await page.locator('.bottom-nav > :nth-child(3)').getAttribute('class'), 'bottom-nav-spacer');
  assert.equal(await page.locator('.fab').getAttribute('aria-label'), 'إضافة معاملة');

  // More sheet reaches every other route (the assistant only exists inside Claude).
  const more = ['investments', 'advice', 'accounts', 'budget', 'zakat', 'goals', 'debts', 'reports', 'learn', 'settings'];
  for (const id of more) {
    await h.click('المزيد');
    await page.waitForSelector('.more-sheet', { timeout: 5000 });
    assert.equal(await page.locator('.more-sheet .more-item').count(), more.length);
    assert.equal(await page.locator('.more-sheet a[href*="assistant"]').count(), 0, 'no assistant outside Claude');
    await h.click(`.more-sheet a[href="#/${id}"]`);
    await h.waitView(id);
    await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
    assert.match(await page.title(), /· ميزان$/);
    assert.equal(await page.locator('.bottom-nav-item.is-active').count(), 1, 'the more button is active on a more route');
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

  // Unknown routes, onboarding and the Claude-only assistant route go to the dashboard.
  await h.goto('no-such-page', null, { wait: false });
  await h.waitView('dashboard');
  await h.goto('onboarding', null, { wait: false });
  await h.waitView('dashboard');
  await h.goto('assistant', null, { wait: false });
  await h.waitView('dashboard');
  // Both hash forms are accepted when reading.
  await page.evaluate(() => { location.hash = '#accounts'; });
  await h.waitView('accounts');
  await h.goto('dashboard');

  // FAB opens the add-transaction form (a modal; while the form is a placeholder it explains itself with a toast).
  await h.click('.fab');
  await page.waitForSelector('.modal, .toast', { timeout: 5000 });
  if (await page.locator('.modal').count()) await h.closeModal();

  // Data survives a reload.
  await h.dispatch(addAccount());
  await page.evaluate(() => window.__mizan.store.flush());
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached' });
  const st = await h.state();
  assert.ok(st.accounts.some((a) => a.name === 'حساب الاختبار'), 'account persisted after reload');
  assert.equal(st.meta.onboarded, true);
  await h.waitView('dashboard');
  await h.shot('shell-dashboard.png');
  assert.deepEqual(errors, []);
}

async function claudeMode({ openApp, assert }) {
  const app = await openApp({ claude: true });
  const { page, h } = app;
  await h.waitView('onboarding');
  assert.equal(await page.evaluate(() => window.__mizan.claude), true);
  assert.equal(await page.locator('.app-banner').count(), 0, 'no banner when the db is available');
  await h.finishOnboarding();
  await h.goto('dashboard');

  // Plain hashes, 'settings' is written as 'preferences', params stay in memory.
  await h.click('.bottom-nav a[href="#transactions"]');
  await h.waitView('transactions');
  assert.equal(await h.hash(), '#transactions');
  await h.click('المزيد');
  await page.waitForSelector('.more-sheet');
  assert.ok(await page.locator('.more-sheet a[href="#assistant"]').count(), 'assistant is in the more sheet');
  assert.ok(await page.locator('.more-sheet a[href="#preferences"]').count(), 'settings uses the preferences hash');
  assert.equal(await page.locator('.more-sheet a[href="#settings"]').count(), 0);
  await h.click('.more-sheet a[href="#assistant"]');
  await h.waitView('assistant');
  assert.equal(await h.hash(), '#assistant');
  await page.evaluate(() => window.__mizan.navigate('settings', { tab: 'claude' }));
  await h.waitView('settings');
  assert.equal(await h.hash(), '#preferences');
  await page.evaluate(() => { location.hash = '#/accounts?x=1'; });
  await h.waitView('accounts');
  await page.evaluate(() => window.__mizan.navigate('transactions', { q: 'x' }));
  await h.waitView('transactions');
  assert.equal(await h.hash(), '#transactions', 'params are not written to the hash');
  await h.goto('dashboard');

  // Data lives in the fake db and survives a reload.
  await h.dispatch(addAccount('حساب Claude'));
  await page.evaluate(() => window.__mizan.store.flush());
  const profile = await h.fake('get', dbPath(h, 'profile'));
  assert.equal(profile && profile.app, 'mizan', 'profile written to the db');
  const accountsDoc = await h.fake('get', dbPath(h, 'accounts'));
  assert.ok(accountsDoc.items.some((a) => a.name === 'حساب Claude'));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached' });
  try { await h.waitView('dashboard'); } catch (e) {
    const info = await page.evaluate(() => JSON.stringify({ view: document.querySelector('main') && document.querySelector('main').dataset.view, hash: location.hash, status: window.__mizan.store.status(), keys: Object.keys(window.__fakeClaude.data), writes: window.__fakeClaude.writes.map((w) => w.op + ' ' + w.path.replace(/.*users\/[^/]+\//, '')), text: document.body.innerText.slice(0, 200) }));
    throw new Error(`dashboard not shown after reload: ${info}`);
  }
  assert.ok((await h.state()).accounts.some((a) => a.name === 'حساب Claude'), 'account still there after reload');

  // An inbox item queued by Claude is applied, with a toast and an undo.
  const st = await h.state();
  const acc = st.accounts.find((a) => a.name === 'حساب Claude');
  const cat = st.categories.find((c) => c.kind === 'expense');
  const before = st.transactions.length;
  const date = await page.evaluate(() => new Date().toISOString().slice(0, 10));
  await h.fake('queueInbox', { type: 'tx/add', payload: { tx: { type: 'expense', amount: 7500, accountId: acc.id, categoryId: cat.id, date, note: 'من Claude' } } }, { note: 'غدا' });
  await h.expectToast('سجّلت');
  assert.equal((await h.state()).transactions.length, before + 1);
  await h.settle(200);
  const inbox = await h.fake('dump', dbPath(h, 'lists/inbox/'));
  assert.equal(Object.values(inbox)[0].status, 'applied', 'inbox doc marked applied');
  await h.click('.toast-action');
  await h.settle(100);
  assert.equal((await h.state()).transactions.length, before, 'undo removes the applied transaction');

  // While a modal is open, toasts appear at the top so they never cover the modal buttons.
  await h.click('المزيد');
  await page.waitForSelector('.more-sheet');
  await h.fake('queueInbox', { type: 'tx/add', payload: { tx: { type: 'expense', amount: 1000, accountId: acc.id, categoryId: cat.id, date } } });
  await h.expectToast('سجّلت');
  const top = await page.evaluate(() => document.querySelector('.toast-region').getBoundingClientRect().top);
  assert.ok(top < 120, `toast is at the top while a modal is open (top=${top})`);
  await h.closeModal();

  // The summary document gets written (debounced).
  await page.waitForFunction(() => window.__mizan.integration && window.__mizan.integration.summaryStatus().writes >= 0);
  assert.ok(await page.evaluate(() => window.__mizan.integration.flush().then(() => true)));
  assert.ok(await h.fake('get', dbPath(h, 'summary')), 'summary doc exists');

  // Export goes through the downloads capability (the global error panel offers a backup).
  await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'اختبار', error: new Error('اختبار') })));
  await page.waitForSelector('.fatal-panel');
  await h.click('تنزيل نسخة احتياطية');
  await page.waitForFunction(() => window.__fakeClaude.downloads.length > 0);
  const saved = await h.fake('downloads');
  assert.match(saved[0].filename, /^mizan-backup-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(JSON.parse(saved[0].data).app, 'mizan');
  await h.shot('shell-claude.png');
  await app.context.close();

  // Stale: another device saved while this one has unsaved changes -> banner, "تحديث" reloads from the db.
  const app2 = await openApp({ claude: true });
  const h2 = app2.h;
  await h2.finishOnboarding();
  await app2.page.evaluate(() => window.__mizan.store.flush());
  await h2.dispatch(addAccount('تعديل محلي'));
  const prof = await h2.fake('get', dbPath(h2, 'profile'));
  await h2.fake('remoteSet', dbPath(h2, 'profile'), { ...prof, savedAt: new Date(Date.now() + 60000).toISOString(), writer: 'other-device' });
  await app2.page.waitForSelector('.app-banner[data-banner="stale"]', { timeout: 8000 });
  assert.match(await app2.page.locator('.app-banner[data-banner="stale"]').innerText(), /البيانات اتعدلت من جهاز تاني/);
  await h2.click('.app-banner[data-banner="stale"] button');
  await app2.page.waitForSelector('.app-banner[data-banner="stale"]', { state: 'detached', timeout: 8000 });
  await app2.context.close();

  // Read-only: unreadable stored data -> banner with a retry that works once the data is fixed.
  const profilePath = `data/users/fake-user-1/profile`;
  const app3 = await openApp({ claude: true, seed: { [profilePath]: { junk: true } } });
  await app3.page.waitForSelector('.app-banner[data-banner="readonly"]', { timeout: 8000 });
  assert.ok(await app3.page.locator('.app-banner[data-banner="readonly"] button').count(), 'retry button');
  await app3.h.fake('remoteDelete', profilePath);
  await app3.h.click('.app-banner[data-banner="readonly"] button');
  await app3.page.waitForSelector('.app-banner[data-banner="readonly"]', { state: 'detached', timeout: 8000 });
  await app3.context.close();

  // No db capability: local storage plus the persistent "local only" banner.
  const app4 = await openApp({ claude: true, features: { db: false } });
  await app4.page.waitForSelector('.app-banner[data-banner="local"]');
  assert.match(await app4.page.locator('.app-banner[data-banner="local"]').innerText(), /البيانات محفوظة على الجهاز ده بس/);
  assert.equal(Object.keys(await app4.h.fake('dump', 'data/')).length, 0, 'nothing written to the db');
  await app4.context.close();
}

module.exports = {
  name: 'shell',
  async run(ctx) {
    await normalMode(ctx);
    await claudeMode(ctx);
  },
};
