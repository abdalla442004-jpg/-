// Investment advice journey (SPEC 15.4): sources notice and external links, readiness and tips, rebalancing plan,
// stock screen and purification calculator, policy copy, learn tab, the investments and dashboard entry points, and the
// same screen in fake-Claude mode (plain #advice hash).
const RESERVED = /^#(settings|sidebar|customize|upgrade|downloads|comment-.*)$/;
const tab = (page, n) => page.locator(`.advice-tabs .tab:nth-child(${n})`).click();

async function setup(h) {
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'حساب البنك', type: 'bank', openingBalance: 5000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'account/add', account: { name: 'مدخرات', type: 'savings', openingBalance: 10000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'settings/update', patch: { estimatedMonthlyExpenses: 1000000 } });
  const base = { openingDate: '2026-01-01', priceDate: '2026-12-01' };
  const add = (holding) => h.dispatch({ type: 'holding/add', holding: { ...base, ...holding } });
  await add({ assetClass: 'gold', name: 'ذهب', unit: 'gram', openingQuantity: 10, price: 400000, openingCost: 3000000 });
  await add({ assetClass: 'equity_fund', name: 'صندوق أسهم', unit: 'unit', openingQuantity: 300, price: 10000, openingCost: 3000000 });
  await add({ assetClass: 'sukuk', name: 'صكوك', unit: 'unit', openingQuantity: 200, price: 10000, openingCost: 2000000 });
  await add({ assetClass: 'islamic_deposit', name: 'شهادة إسلامية', unit: 'money', openingQuantity: 10000, price: 100, openingCost: 1000000, liquidity: 'locked' });
}

async function sources({ page, h, assert }) {
  await h.goto('advice');
  await h.expectText('عن مصادر النصايح');
  await h.expectText('قبل ما تستثمر');
  await h.expectText('وازن محفظتك');
  const links = await page.locator('main a[href]').evaluateAll((els) => els.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') || '',
  })));
  assert.ok(links.length > 0, 'source links are shown');
  for (const l of links) {
    assert.ok(l.href.startsWith('https://'), `https link: ${l.href}`);
    assert.equal(l.target, '_blank');
    assert.ok(l.rel.includes('noopener'), `rel: ${l.rel}`);
  }
  await h.shot('advice-tips.png', { fullPage: true });
  await page.locator('.advice-sources-details summary').click();
  const publisher = await page.locator('.advice-sources-details .source-meta').first().evaluate((el) => el.textContent.split(' · ')[0]);
  assert.ok(publisher && publisher.length > 1, 'a publisher name is rendered');
  assert.ok((await h.mainText()).includes(publisher), `publisher shown: ${publisher}`);
  await page.locator('.advice-sources-details summary').click();
}

async function balance({ page, h }) {
  await tab(page, 2);
  await h.expectText('ذهب');
  await h.expectText('40');
  await h.fill('newMoney', '20000');
  await h.expectText('الخطة دي بتقرّبك');
  await h.fill('allowSells', true);
  await h.expectText('الخطة دي ترجّع محفظتك');
  await h.expectText('سجّل البيع');
  await h.shot('advice-balance.png', { fullPage: true });
}

async function screen({ page, h }) {
  await tab(page, 3);
  await h.fill('business', 'حلال');
  await h.fill('interestDebt', '900');
  await h.fill('denominator', '3000');
  await h.fill('interestDeposits', '450');
  await h.fill('impermissibleIncome', '37');
  await h.fill('totalRevenue', '3000');
  await h.expectText('متوافق حسب النسب دي');
  await h.expectText('1.24');
  await h.fill('dividends', '1234.56');
  await h.fill('pct', '2.5');
  await h.expectText('30.86');
  await h.shot('advice-screen.png', { fullPage: true });
}

async function policy({ page, h }) {
  await tab(page, 4);
  await h.expectText('التوزيع المستهدف');
  await h.expectText('إعادة التوازن');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true }));
  await h.click('انسخ');
  await h.expectToast('اتنسخت');
}

async function learn({ page, h }) {
  await tab(page, 5);
  await page.locator('.advice-guide-section summary').first().click();
  await h.expectText('افتراض من ميزان');
  await h.shot('advice-learn.png', { fullPage: true });
}

async function entryPoints({ h }) {
  await h.goto('investments');
  await h.click('افتح النصايح');
  await h.expectText('قبل ما تستثمر');
  await h.goto('dashboard');
  await h.expectText('نصيحة استثمار');
  await h.expectText('حدد ملفك الاستثماري');
}

module.exports = {
  name: 'advice',
  async run(ctx) {
    const { page, h, assert, openApp } = ctx;
    await setup(h);
    await sources(ctx);
    await balance(ctx);
    await screen(ctx);
    await policy(ctx);
    await learn(ctx);
    await entryPoints(ctx);

    // fake-Claude mode: the same screen, with a plain #advice hash
    const app = await openApp({ claude: true });
    await setup(app.h);
    await app.page.evaluate(() => window.__mizan.navigate('investments'));
    await app.h.waitView('investments');
    await app.h.click('افتح النصايح');
    await app.h.waitView('advice');
    await app.h.expectText('قبل ما تستثمر');
    const hash = await app.h.hash();
    assert.equal(hash, '#advice');
    assert.ok(!RESERVED.test(hash));
    await app.page.locator('.advice-tabs .tab:nth-child(2)').click();
    await app.h.expectText('ذهب');
    await app.h.fill('newMoney', '20000');
    await app.h.expectText('الخطة دي بتقرّبك');
    await app.page.locator('.advice-tabs .tab:nth-child(3)').click();
    await app.h.expectText('افحص سهم');
    assert.equal(await app.h.hash(), '#advice');
    assert.ok(page);
  },
};
