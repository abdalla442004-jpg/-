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
    const outline = await page.evaluate(() => {
      const hs = Array.from(document.querySelectorAll('main h1, main h2, main h3, main h4, main h5, main h6'));
      return hs.filter((el, i) => el.matches('.card-title, .empty-title') && Number(el.tagName[1]) > (i ? Number(hs[i - 1].tagName[1]) : 1) + 1)
        .map((el) => `${el.tagName} ${el.textContent.trim()}`);
    });
    assert.deepEqual(outline, [], `${id}: card and empty-state headings follow the page outline`);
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

  // A modal belongs to its screen: browser back closes it with the screen; one opened after navigate() stays.
  await h.goto('transactions');
  await h.goto('dashboard');
  await h.click('.fab');
  await page.waitForSelector('.modal');
  await page.evaluate(() => history.back());
  await h.waitView('transactions');
  await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
  await page.evaluate(() => window.__mizan.navigate('dashboard'));
  await h.waitView('dashboard');
  await h.click('.fab');
  await page.waitForSelector('.modal');
  await h.settle(150);
  assert.equal(await page.locator('.modal').count(), 1, 'a modal opened on the new screen stays open');
  await h.closeModal();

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

  // Keyboard: the first Tab of a fresh page reaches the skip link (visible once focused); Enter moves focus to main.
  await page.keyboard.press('Tab');
  await h.settle(200); // it slides in
  const skip = await page.evaluate(() => {
    const a = document.activeElement;
    const r = a.getBoundingClientRect();
    return { cls: a.className, text: a.textContent, visible: r.top >= 0 && r.bottom <= innerHeight && r.width > 0 };
  });
  assert.deepEqual(skip, { cls: 'skip-link', text: 'الانتقال للمحتوى الرئيسي', visible: true });
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main', 'the skip link moves focus to main');

  // Arrow keys on tabs: the screen re-renders and the focus stays on the newly selected tab.
  await h.goto('advice');
  const selected = page.locator('.advice-tabs [role="tab"][aria-selected="true"]');
  const firstTab = await selected.getAttribute('id');
  await selected.focus();
  await page.keyboard.press('ArrowLeft');
  await h.settle(60);
  const focusedTab = await page.evaluate(() => {
    const a = document.activeElement;
    return a && a.getAttribute('role') === 'tab' ? { selected: a.getAttribute('aria-selected'), label: a.textContent } : null;
  });
  assert.ok(focusedTab && focusedTab.selected === 'true', `focus follows the selected tab (${JSON.stringify(focusedTab)})`);
  assert.notEqual(await selected.getAttribute('id'), firstTab, 'ArrowLeft selected another tab');
  await page.keyboard.press('Home');
  await h.settle(60);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-selected')), 'true');

  // Below 960px the top bar says "ميزان" while the page title is on screen, and the screen's title once it scrolled away
  // (it used to repeat the h1 right under it).
  await h.goto('settings');
  const barTitle = () => page.evaluate(() => { const t = document.querySelector('.topbar-title'); return t && [t.textContent, t.classList.contains('is-route')]; });
  assert.deepEqual(await barTitle(), ['ميزان', false]);
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.waitForFunction(() => document.querySelector('.topbar-title').classList.contains('is-route'), null, { timeout: 5000 });
  assert.deepEqual(await barTitle(), ['الإعدادات', true]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => !document.querySelector('.topbar-title').classList.contains('is-route'), null, { timeout: 5000 });

  // Tabs that do not fit (320px): a fade on the side where more tabs hide; the selected tab is scrolled into view, also
  // in the screen rebuilt after picking it.
  const vp = page.viewportSize();
  await page.setViewportSize({ width: 320, height: vp.height });
  await h.goto('advice');
  await h.settle(150);
  const bar = () => page.evaluate(() => {
    const t = document.querySelector('.advice-tabs');
    const box = t.getBoundingClientRect();
    const r = t.querySelector('.tab.is-active').getBoundingClientRect();
    return { over: t.scrollWidth > t.clientWidth, cls: t.className, inView: r.left >= box.left - 1 && r.right <= box.right + 1 };
  });
  let b = await bar();
  assert.ok(b.over && /is-clipped-left/.test(b.cls) && !/is-clipped-right/.test(b.cls) && b.inView, `advice tabs at the start: ${JSON.stringify(b)}`);
  await page.locator('.advice-tabs .tab').last().click();
  await h.settle(200);
  b = await bar();
  assert.ok(/is-clipped-right/.test(b.cls) && b.inView, `the last tab picked: in view, fade on the other side (${JSON.stringify(b)})`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, 'no sideways page scroll at 320px');
  await page.setViewportSize(vp);

  // An opened section stays open when the screen re-renders (here: hiding amounts).
  await h.goto('learn');
  const second = page.locator('details.learn-section').nth(1);
  await second.locator('summary').click();
  await second.evaluate((d) => { d.dataset.before = '1'; });
  await h.click('.app-topbar .eye-btn');
  assert.equal(await page.locator('details[data-before]').count(), 0, 'the screen was rendered again');
  assert.equal(await page.locator('details.learn-section').nth(1).evaluate((d) => d.open), true, 'the opened section is still open');
  assert.equal(await page.locator('details.learn-section').nth(0).evaluate((d) => d.open), true, 'the first section keeps its state');
  await h.click('.app-topbar .eye-btn');

  // Amounts: a third decimal is refused with one message (it was rounded silently); the preview hides with the amounts;
  // the date caption separates the dates with an Arabic comma (a middle dot read as the Arabic zero).
  await h.goto('dashboard');
  await h.click('.fab');
  await page.waitForSelector('.modal');
  const amountIn = page.locator('.modal [data-name="amount"] input');
  const preview = page.locator('.modal [data-name="amount"] .numeric-preview');
  const amountErr = page.locator('.modal .field[data-field="amount"] .field-error');
  await amountIn.fill('١٠٫٥٥٥');
  assert.equal(await preview.innerText(), 'اكتب لحد خانتين عشريتين');
  await h.submit();
  assert.equal(await amountErr.innerText(), 'اكتب لحد خانتين عشريتين');
  assert.equal(await preview.isVisible(), false, 'one message under the field, not two');
  await amountIn.fill('10.500');
  assert.equal(await amountErr.isVisible(), false, 'typing clears the message');
  assert.match(await preview.getAttribute('class'), /\bsensitive\b/, 'the preview is blurred with the other amounts');
  assert.match(await page.locator('.modal [data-name="date"] .date-caption').innerText(), /^[^·]+، .+ هـ$/);
  await h.closeModal();

  // Esc on a changed form asks before discarding it ('كمّل' keeps it, 'تجاهل' closes it); an untouched form just closes.
  await h.goto('dashboard');
  await h.click('.fab');
  await page.waitForSelector('.modal');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
  await h.click('.fab');
  await page.waitForSelector('.modal');
  const amount = page.locator('.modal [data-name="amount"] input, .modal input[name="amount"]').first();
  await amount.click();
  await page.keyboard.type('250');
  await page.keyboard.press('Escape');
  const ask = page.locator('.modal[role="alertdialog"]');
  await ask.waitFor({ timeout: 5000 });
  assert.match(await ask.innerText(), /تتجاهل اللي كتبته؟[\s\S]*المعلومات اللي دخلتها مش هتتحفظ/);
  assert.ok(await ask.getAttribute('aria-describedby'), 'the question is described by its message');
  await h.settle(60);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'كمّل', 'the safe answer has the focus');
  await h.click('كمّل');
  await ask.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.locator('.modal').count(), 1, 'the form stays open');
  assert.match(await amount.inputValue(), /250|٢٥٠/);
  await page.keyboard.press('Escape');
  await ask.waitFor({ timeout: 5000 });
  await h.click('تجاهل');
  await page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });

  // Start-up: recurring entries posted on their own are announced with an undo; a rule more than a month behind is held
  // for a decision (dialog: continue from the next date, or record them all). The undo is refused after another change.
  const days = await page.evaluate(() => {
    const d = new Date();
    const at = (n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).toLocaleDateString('en-CA');
    return { recent: at(10), old: at(95), today: at(0) };
  });
  const acc0 = (await h.state()).accounts[0];
  const rule = (name, date) => ({ type: 'recurring/add', rule: { name, frequency: 'monthly', startDate: date, nextDate: date, autoPost: true, template: { type: 'expense', amount: 10000, accountId: acc0.id } } });
  await h.dispatch(rule('اشتراك قريب', days.recent));
  await h.dispatch(rule('إيجار قديم', days.old));
  const txBefore = (await h.state()).transactions.length;
  await page.evaluate(() => window.__mizan.store.flush());
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached' });
  await h.waitView('dashboard');
  assert.equal((await h.state()).transactions.length, txBefore + 1, 'the recent occurrence was posted, the old rule was not');
  // the store's notice (its wording is the store's) carries the one undo for everything posted at start-up
  const startToast = page.locator('.toast').filter({ has: page.locator('.toast-action', { hasText: 'تراجع' }) }).first();
  await startToast.waitFor({ timeout: 8000 });
  await h.expectToast('ومستنية قرارك');
  await page.locator('.toast', { hasText: 'ومستنية قرارك' }).locator('.toast-action').click();
  const missed = page.locator('.modal', { hasText: 'معاملات متكررة فاتت' });
  await missed.waitFor({ timeout: 5000 });
  assert.match(await missed.innerText(), /إيجار قديم[\s\S]*فاتت[\s\S]*سجّلها كلها[\s\S]*ابدأ من الجاية/);
  assert.doesNotMatch(await missed.innerText(), /اشتراك قريب/);
  await missed.getByRole('button', { name: 'ابدأ من الجاية' }).click();
  await missed.waitFor({ state: 'detached', timeout: 5000 });
  const old = (await h.state()).recurring.find((r) => r.name === 'إيجار قديم');
  assert.ok(old.nextDate >= days.today, `continues from the next date (${old.nextDate})`);
  await h.expectToast('واللي فات مش هيتسجّل');
  await startToast.locator('.toast-action').click();
  await h.expectToast('مقدرناش نتراجع');
  assert.equal((await h.state()).transactions.length, txBefore + 1, 'nothing undone behind the later change');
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
  // Layout format 2: the profile names the data documents (lists/data/<id>) that hold each part.
  const accountParts = Object.entries(profile.docs || {}).filter(([part]) => /^accounts(_\d+)?$/.test(part));
  assert.ok(accountParts.length, `the profile lists the accounts documents (${Object.keys(profile.docs || {}).join(', ')})`);
  const accountDocs = await Promise.all(accountParts.map(([, id]) => h.fake('get', dbPath(h, `lists/data/${id}`))));
  assert.ok(accountDocs.some((d) => d && Array.isArray(d.items) && d.items.some((a) => a.name === 'حساب Claude')), 'account saved in the db');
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

  // An icon that is not text (from Claude's inbox, an import, a hand-edited db) never becomes markup or crashes a screen.
  const hostile = { style: 'animation: boot-spin 1ms 1', onanimationstart: 'window.__pwned = 1' };
  await h.fake('queueInbox', { type: 'goal/add', payload: { goal: { name: 'هدف أيقونته كائن', targetAmount: 500000, currency: 'EGP', icon: hostile } } });
  await h.fake('queueInbox', { type: 'goal/add', payload: { goal: { name: 'هدف أيقونته عقدة', targetAmount: 500000, currency: 'EGP', icon: { nodeType: 1 } } } });
  await page.waitForFunction((prefix) => Object.entries(window.__fakeClaude.data)
    .filter(([path]) => path.startsWith(prefix)).every(([, doc]) => doc.status !== 'pending'), dbPath(h, 'lists/inbox/'), { timeout: 10000 });
  for (const route of ['goals', 'dashboard']) {
    await h.goto(route);
    await h.settle(150);
    assert.equal(await page.locator('.view-error').count(), 0, `${route} still renders`);
    const injected = await page.evaluate(() => Array.from(document.querySelectorAll('*'))
      .filter((el) => Array.from(el.attributes).some((a) => /^on/i.test(a.name))).map((el) => el.outerHTML.slice(0, 120)));
    assert.deepEqual(injected, [], `no inline event handler on ${route}`);
    assert.equal(await page.evaluate(() => window.__pwned), undefined, 'no injected script ran');
  }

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
  await app3.h.waitView('dashboard'); // not onboarding: settings (restore a backup) must stay reachable
  await app3.h.fake('remoteDelete', profilePath);
  await app3.h.click('.app-banner[data-banner="readonly"] button');
  await app3.page.waitForSelector('.app-banner[data-banner="readonly"]', { state: 'detached', timeout: 8000 });
  await app3.context.close();

  // Saving refused for good (permission revoked): read-only, and forms stop pretending to save (no success toast,
  // nothing changed in memory); hiding amounts still works.
  const app6 = await openApp({ claude: true });
  const { page: p6, h: h6 } = app6;
  await h6.finishOnboarding();
  await h6.dispatch(addAccount('قبل سحب الإذن'));
  await p6.evaluate(() => window.__mizan.store.flush());
  await h6.fake('failNext', 'set', 'permission_denied', 50);
  await h6.fake('failNext', 'update', 'permission_denied', 50);
  await h6.dispatch(addAccount('بعد سحب الإذن'));
  await p6.evaluate(() => window.__mizan.store.flush().catch(() => {}));
  await p6.waitForSelector('.app-banner[data-banner="readonly"]', { timeout: 8000 });
  await h6.click('.app-topbar .eye-btn');
  assert.equal(await p6.evaluate(() => document.body.classList.contains('hide-amounts')), true, 'hiding amounts works while read-only');
  await h6.click('.app-topbar .eye-btn');
  const txCount = (await h6.state()).transactions.length;
  await h6.click('.fab');
  await p6.waitForSelector('.modal');
  await p6.locator('.modal [data-name="amount"] input').fill('120');
  await h6.submit();
  await h6.expectToast('الحفظ متوقف دلوقتي');
  assert.equal((await h6.state()).transactions.length, txCount, 'nothing added in memory');
  assert.equal(await p6.locator('.modal').count(), 1, 'the form stays open with what was typed');
  await app6.context.close();

  // No db capability: the app says so and lets the user retry or knowingly keep the data in this browser only.
  const app4 = await openApp({ claude: true, features: { db: false } });
  const p4 = app4.page;
  await p4.waitForSelector('.boot-choice');
  assert.match(await p4.locator('.boot-choice').innerText(), /مقدرناش نفتح بياناتك من حسابك في Claude/);
  assert.equal(await p4.evaluate(() => document.activeElement && document.activeElement.id), 'boot-choice-title', 'focus on the title');
  assert.equal(await p4.evaluate(() => typeof window.__mizan), 'undefined', 'the app waits for the choice');
  await p4.evaluate(() => { document.querySelector('.boot-choice').dataset.before = '1'; });
  await app4.h.click('جرّب تاني');
  await p4.waitForSelector('.boot-choice:not([data-before])', { timeout: 8000 }); // still unavailable: asked again
  await app4.h.shot('shell-claude-storage-choice.png');
  await app4.h.click('كمّل على الجهاز ده بس');
  await p4.waitForSelector('.app-banner[data-banner="local"]');
  assert.match(await p4.locator('.app-banner[data-banner="local"]').innerText(), /البيانات محفوظة على الجهاز ده بس/);
  assert.equal(Object.keys(await app4.h.fake('dump', 'data/')).length, 0, 'nothing written to the db');
  await app4.context.close();

  // Retry works once Claude grants the db: the data goes to the account, no banner.
  const app5 = await openApp({ claude: true, features: { db: false } });
  await app5.page.waitForSelector('.boot-choice');
  await app5.h.fake('setFeature', 'db', true);
  await app5.h.click('جرّب تاني');
  await app5.h.waitView('onboarding');
  assert.equal(await app5.page.locator('.app-banner').count(), 0, 'no banner with the db');
  await app5.h.finishOnboarding();
  await app5.page.evaluate(() => window.__mizan.store.flush());
  const prof5 = await app5.h.fake('get', dbPath(app5.h, 'profile'));
  assert.equal(prof5 && prof5.app, 'mizan', 'saved to the db after the retry');
  await app5.context.close();
}

module.exports = {
  name: 'shell',
  async run(ctx) {
    await normalMode(ctx);
    await claudeMode(ctx);
  },
};
