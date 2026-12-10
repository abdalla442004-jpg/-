// Investment advice journey (SPEC 15.4): sources notice and external links, readiness and tips, rebalancing plan,
// stock screen and purification calculator, policy copy, learn tab, the investments and dashboard entry points, and the
// same screen in fake-Claude mode (plain #advice hash).
const RESERVED = /^#(settings|sidebar|customize|upgrade|downloads|comment-.*)$/;
const tab = (page, n) => page.locator(`.advice-tabs .tab:nth-child(${n})`).click();
/** innerText without the bidi isolates formatMoney and pct put around numbers. */
const plain = (s) => String(s).replace(/[⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();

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
  await h.expectText('جنب كل نصيحة مكتوب هي جاية منين');
  await h.expectText('اعرف مصدر كل نصيحة');
  await h.expectText('قبل ما تستثمر');
  await h.expectText('وازن محفظتك');
  // The notice is one sentence and a toggle: the full note and the list stay closed, so the tabs start near the top.
  const notice = await page.locator('.advice-sources').evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.ok(notice < 160, `the sources notice is compact (${notice}px)`);
  assert.ok(!(await h.mainText()).includes('مش كل النصايح ليها مصدر لسه'), 'the full note waits behind the toggle');
  const links = await page.locator('main a[href]').evaluateAll((els) => els.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') || '',
  })));
  assert.ok(links.length > 0, 'source links are shown');
  for (const l of links) {
    assert.ok(l.href.startsWith('https://'), `https link: ${l.href}`);
    assert.equal(l.target, '_blank');
    assert.ok(l.rel.includes('noopener'), `rel: ${l.rel}`);
  }
  // Touch targets (WCAG 2.5.8): the provenance chip's own box is at least 24px tall.
  const chips = await page.locator('button.badge.advice-chip').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  assert.ok(chips.length > 0 && chips.every((x) => x >= 24), `chip heights: ${chips.join(', ')}`);
  await h.shot('advice-tips.png', { fullPage: true });
  await h.click('اعرف مصدر كل نصيحة');
  await h.expectText('مش كل النصايح ليها مصدر لسه');
  // Each source names its publisher once: on the meta line (tied to the link), never again in the link text.
  const items = await page.locator('.advice-sources-details .source-item').evaluateAll((els) => els.map((li) => {
    const a = li.querySelector('a.source-link');
    const meta = li.querySelector('.source-meta');
    // Reading order of the meta line, from the rendered word boxes: its parts ("FINRA الأمريكية", the year, the number)
    // run right to left, and inside a part with an Arabic letter the first word sits right of the last one.
    const order = [];
    if (meta) {
      const parts = [[]];
      const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        for (const m of t.data.matchAll(/\S+/g)) {
          if (m[0] === '·') { parts.push([]); continue; }
          const r = document.createRange();
          r.setStart(t, m.index);
          r.setEnd(t, m.index + m[0].length);
          parts[parts.length - 1].push({ text: m[0], box: r.getBoundingClientRect() });
        }
      }
      const oneLine = (ws) => ws.every((w) => Math.abs(w.box.top - ws[0].box.top) < 4);
      parts.forEach((ws, i) => {
        const text = ws.map((w) => w.text).join(' ');
        if (ws.length > 1 && /[؀-ۿ]/.test(text) && oneLine(ws) && ws[0].box.right <= ws[ws.length - 1].box.right) order.push(`"${text}" reads backwards`);
        const next = parts[i + 1] || [];
        if (ws.length && next.length && oneLine([...ws, ...next])
          && Math.max(...next.map((w) => w.box.right)) > Math.min(...ws.map((w) => w.box.left)) + 1) order.push(`"${text}" runs into the part after it`);
      });
    }
    return { link: a.textContent, meta: meta ? meta.textContent : '', described: !!meta && a.getAttribute('aria-describedby') === meta.id, order };
  }));
  const count = await page.locator('.advice-source-count').innerText();
  assert.ok(items.length > 0 && count.includes(String(items.length)), `listed ${items.length}, heading "${count}"`);
  for (const it of items) {
    const publisher = it.meta.split(' · ')[0];
    assert.ok(publisher.length > 1, `a publisher is shown for "${it.link}"`);
    assert.ok(!it.link.includes(publisher) && !it.link.includes(': '), `the link text does not repeat the publisher: "${it.link}" / "${it.meta}"`);
    assert.ok(it.described, `the meta line describes the link "${it.link}"`);
    assert.ok(!it.order.length, `the meta line of "${it.link}" reads right to left: ${it.order.join('; ')}`);
  }
  await h.shot('advice-sources.png', { fullPage: true });
  await h.click('اعرف مصدر كل نصيحة');
}

async function balance({ page, h, assert }) {
  await tab(page, 2);
  await h.expectText('ذهب');
  await h.expectText('40');
  // Each drift row names the current share and the target; the badge says which side of the target the class is on.
  const row = async (cls) => plain(await page.locator(`.advice-drift-row[data-cls="${cls}"]`).innerText());
  const gold = await row('gold');
  assert.ok(gold.includes('الحالي 40%') && gold.includes('المستهدف 20%') && gold.includes('أكتر من المستهدف'), gold);
  const deposit = await row('islamic_deposit');
  assert.ok(deposit.includes('الحالي 10%') && deposit.includes('المستهدف 20%') && deposit.includes('أقل من المستهدف'), deposit);
  const sukuk = await row('sukuk');
  assert.ok(!sukuk.includes('من المستهدف'), `a class within the band has no badge: ${sukuk}`);
  assert.ok(!(await h.mainText()).includes('برّه الحد المسموح'), 'the old badge is gone');
  await h.fill('newMoney', '20000');
  await h.expectText('الخطة دي بتقرّبك');
  await h.fill('allowSells', true);
  await h.expectText('الخطة دي ترجّع محفظتك');
  await h.expectText('سجّل البيع');
  const after = plain(await page.locator('[data-block="after"]').innerText());
  assert.ok(after.includes('هيبقى 20%') && after.includes('المستهدف 20%') && !after.includes(' من '), `the after-plan rows are labelled: ${after}`);
  const box = await page.locator('input[name="allowSells"]').evaluate((e) => e.getBoundingClientRect().height);
  assert.ok(box >= 24, `checkbox ${box}px`);
  await h.shot('advice-balance.png', { fullPage: true });
}

async function screen({ page, h, assert }) {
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
  // No verified page states scholars' views on purifying capital gains: the hint names none (SPEC 15.0, 15.2).
  await h.expectText('تطهير الأرباح الرأسمالية اختيارك، ولو محتار اسأل عالم تثق فيه');
  assert.ok(!(await h.mainText()).includes('رأيين'), 'no claim about the number of scholarly views');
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
