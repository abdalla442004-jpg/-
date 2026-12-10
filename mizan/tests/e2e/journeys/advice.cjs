// Investment advice journey (SPEC 15.4): the fresh state (the readiness steps counted in words, no suggested amount
// yet and the way to the income card in settings), sources notice and external links, readiness and tips, the tab list
// and its panel, heading levels, rebalancing plan, stock screen (with its context sources) and purification calculator
// (Mizan's method next to AAOIFI SS 21), policy copy and saved file (the same plain text, each section with its
// sources), learn tab, the investments and dashboard entry points, the exits block, one readable column on desktop,
// and the same screen in fake-Claude mode (plain #advice hash, the saved policy file).
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../../..');
/** ESM modules of the repo (read only): the verified sources registry, the §15 term check, citations, the disclaimer. */
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const RESERVED = /^#(settings|sidebar|customize|upgrade|downloads|comment-.*)$/;
const tab = (page, n) => page.locator(`.advice-tabs .tab:nth-child(${n})`).click();
/** innerText without the bidi isolates formatMoney and pct put around numbers. */
const plain = (s) => String(s).replace(/[⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
const ISOLATES = /[\u2066-\u2069]/;
const BASE = { openingDate: '2026-01-01', priceDate: '2026-12-01' };
const hrefs = (loc) => loc.locator('a[href]').evaluateAll((els) => els.map((a) => a.getAttribute('href')));

/** Each jump of more than one heading level down among the headings a reader reaches in main (closed <details> hide theirs). */
const headingSkips = (page) => page.locator('main#main').evaluate((main) => {
  const skips = [];
  let prev = 0;
  for (const el of main.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (!el.getClientRects().length) continue;
    const level = Number(el.tagName[1]);
    if (prev && level > prev + 1) skips.push(`${el.tagName} "${el.textContent.trim()}" after h${prev}`);
    prev = level;
  }
  return skips;
});

/** The tab list has a name; the active tab controls the panel, and the panel is labelled by the active tab. */
async function assertTabPanel(page, assert) {
  const t = await page.evaluate(() => {
    const list = document.querySelector('.advice-tabs');
    const active = list.querySelector('[role="tab"][aria-selected="true"]');
    const panel = document.querySelector('.advice-body');
    return {
      role: list.getAttribute('role'), label: list.getAttribute('aria-label'), activeId: active && active.id,
      controls: active && active.getAttribute('aria-controls'), panelId: panel.id, panelRole: panel.getAttribute('role'),
      labelledby: panel.getAttribute('aria-labelledby'),
    };
  });
  assert.equal(t.role, 'tablist');
  assert.equal(t.label, 'أقسام النصايح', 'the tab list is named');
  assert.equal(t.panelRole, 'tabpanel');
  assert.ok(t.panelId && t.controls === t.panelId, `the active tab controls the panel: ${JSON.stringify(t)}`);
  assert.ok(t.activeId && t.labelledby === t.activeId, `the active tab labels the panel: ${JSON.stringify(t)}`);
}

async function setup(h) {
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'حساب البنك', type: 'bank', openingBalance: 5000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'account/add', account: { name: 'مدخرات', type: 'savings', openingBalance: 10000000, openingDate: '2026-01-01' } });
  await h.dispatch({ type: 'settings/update', patch: { estimatedMonthlyExpenses: 1000000 } });
  const add = (holding) => h.dispatch({ type: 'holding/add', holding: { ...BASE, ...holding } });
  await add({ assetClass: 'gold', name: 'ذهب', unit: 'gram', openingQuantity: 10, price: 400000, openingCost: 3000000 });
  await add({ assetClass: 'equity_fund', name: 'صندوق أسهم', unit: 'unit', openingQuantity: 300, price: 10000, openingCost: 3000000 });
  await add({ assetClass: 'sukuk', name: 'صكوك', unit: 'unit', openingQuantity: 200, price: 10000, openingCost: 2000000 });
  await add({ assetClass: 'islamic_deposit', name: 'شهادة إسلامية', unit: 'money', openingQuantity: 10000, price: 100, openingCost: 1000000, liquidity: 'locked' });
}

async function fresh({ page, h, assert }) {
  await h.finishOnboarding();
  await h.goto('advice');
  // The open steps are counted in words: "فاضل خطوتين", never "فاضل 2 خطوتين".
  assert.equal(plain(await page.locator('.advice-readiness .card-subtitle').innerText()), 'فاضل خطوتين قبل ما تستثمر');
  await assertTabPanel(page, assert);
  await tab(page, 4);
  await assertTabPanel(page, assert);
  // No suggested amount yet: said in words (a big "0" reads like advice to invest nothing), with the way to the
  // income and expenses it needs.
  const block = page.locator('[data-block="contribution"]');
  const text = plain(await block.innerText());
  assert.ok(text.startsWith('لسه مفيش مبلغ مقترح') && text.includes('سجّل دخلك ومصاريفك علشان نقترح مبلغ'), text);
  assert.equal(await block.locator('.advice-big').count(), 0, 'no big amount without a suggestion');
  assert.ok(!text.includes('وزّعه دلوقتي'), `nothing to distribute yet: ${text}`);
  await h.shot('advice-fresh-policy.png');
  await h.click('اكتب دخلك ومصاريفك');
  await h.waitView('settings');
  const hash = await h.hash();
  assert.ok(hash.includes('section=income'), hash);
  // The section exists: settings scrolls its income card into view.
  await page.waitForFunction(() => {
    const el = document.getElementById('settings-income');
    const top = el ? el.getBoundingClientRect().top : -1;
    return top >= 0 && top < window.innerHeight / 2;
  }, null, { timeout: 5000 });
  await h.goto('advice');
  await tab(page, 1);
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
  assert.deepEqual(await headingSkips(page), [], 'tips tab: no skipped heading level');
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
  await assertTabPanel(page, assert);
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
  // The plan's blocks are h3 under the card's h2 (they were h4).
  const titles = await page.locator('main .advice-block-title').evaluateAll((els) => els.map((e) => e.tagName));
  assert.ok(titles.length >= 3 && titles.every((t) => t === 'H3'), `plan block titles: ${titles.join(', ')}`);
  assert.deepEqual(await headingSkips(page), [], 'balance tab: no skipped heading level');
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
  assert.ok(plain(await page.locator('[data-verdict]').innerText()).includes('نسبة التطهير: 1.24%'), 'the purification ratio reads as a percentage');
  const [{ sourcesFor }, { findUnverifiedTerms }] = await Promise.all([esm('src/core/sources.js'), esm('tests/unit/_investTerms.js')]);
  // Every result carries the context sources (IIFA 63, Dar al-Ifta fatwa 3397) with the note that they set no ratios.
  const context = page.locator('[data-block="screen-context"]');
  const contextText = plain(await context.innerText());
  const contextSources = sourcesFor(['iifa-63', 'ifta-fatwa-3397']);
  assert.ok(contextText.startsWith('للسياق: قرار مجمع الفقه الإسلامي الدولي 63') && contextText.includes('فتوى دار الإفتاء المصرية 3397'), contextText);
  assert.deepEqual((await hrefs(context)).sort(), contextSources.map((s) => s.url).sort(), 'the note links the resolution and the fatwa');
  assert.deepEqual(findUnverifiedTerms(contextText, contextSources).map(String), [], 'the note names only the bodies it links');
  await h.fill('dividends', '1234.56');
  await h.fill('pct', '2.5');
  await h.expectText('30.86');
  // The calculator says its method is simpler than AAOIFI SS 21's (claim sharia:aaoifi-ss21-purification) and links it.
  const ss21 = sourcesFor(['aaoifi-ss21'])[0];
  const method = page.locator('[data-block="purify-method"]');
  const methodText = plain(await method.innerText());
  assert.ok(methodText.includes('ميزان بيحسب التطهير كنسبة من التوزيعات، ودي طريقة أبسط من طريقة المعيار الشرعي لأيوفي رقم 21'), methodText);
  assert.deepEqual(await hrefs(method), [ss21.url]);
  // No verified page states scholars' views on purifying capital gains: the hint names none (SPEC 15.0, 15.2); SS 21
  // is silent on them (the same words as the setting's hint).
  await h.expectText('المعيار الشرعي لأيوفي رقم 21 ما اتكلمش عن الأرباح الرأسمالية، وتطهيرها اختيارك، ولو محتار اسأل عالم تثق فيه');
  assert.ok(!(await h.mainText()).includes('رأيين'), 'no claim about the number of scholarly views');
  const purifyText = await page.locator('.card').filter({ has: method }).innerText();
  assert.deepEqual(findUnverifiedTerms(purifyText, [ss21]).map(String), [], 'the calculator names only the standard it links');
  assert.deepEqual(await headingSkips(page), [], 'screen tab: no skipped heading level');
  await h.shot('advice-screen.png', { fullPage: true });
}

async function policy({ page, h, assert }) {
  await tab(page, 4);
  await h.expectText('التوزيع المستهدف');
  await h.expectText('إعادة التوازن');
  const titles = await page.locator('main .advice-block-title').evaluateAll((els) => els.map((e) => e.tagName));
  assert.ok(titles.length > 5 && titles.every((t) => t === 'H3'), `policy section titles: ${titles.join(', ')}`);
  assert.deepEqual(await headingSkips(page), [], 'policy tab: no skipped heading level');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }));
  await h.click('انسخ');
  await h.expectToast('اتنسخت');
  // Plain text for an editor: no bidi isolate marks, each section followed by its sources, the disclaimer last.
  const copied = await page.evaluate(() => window.__copied);
  const [{ sourcesFor }, { ADVICE_DISCLAIMER }] = await Promise.all([esm('src/core/sources.js'), esm('src/core/investGuide.js')]);
  const ss21 = sourcesFor(['aaoifi-ss21'])[0];
  assert.ok(typeof copied === 'string' && !ISOLATES.test(copied), 'the copied policy has no bidi isolate marks');
  assert.ok(copied.endsWith(`\n\n${ADVICE_DISCLAIMER}`), 'the disclaimer closes the policy text');
  const zakat = copied.split('\n\n').find((b) => b.startsWith('الزكاة والتطهير')) || '';
  const sourcesLine = zakat.split('\n').pop();
  assert.ok(sourcesLine.startsWith('المصادر: المعيار الشرعي للأوراق المالية (الأسهم والسندات)') && sourcesLine.includes(ss21.url),
    `the zakat section ends with its sources: ${zakat}`);
  // The saved file is the same text. (On a phone the toast sits over the buttons: close it first.)
  const copiedToast = page.locator('.toast', { hasText: 'اتنسخت' });
  await copiedToast.locator('.toast-close').click();
  await copiedToast.waitFor({ state: 'detached', timeout: 3000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), h.click('حفظ كملف')]);
  assert.ok(/^mizan-policy-.+\.txt$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  assert.equal(fs.readFileSync(await dl.path(), 'utf8'), copied, 'the saved file and the copy are the same text');
  await h.expectToast('اتحفظ الملف');
}

async function learn({ page, h, assert }) {
  await tab(page, 5);
  await page.locator('.advice-guide-section summary').first().click();
  await h.expectText('افتراض من ميزان');
  const tips = await page.locator('main .advice-tip-title').evaluateAll((els) => els.map((e) => e.tagName));
  assert.ok(tips.length > 0 && tips.every((t) => t === 'H3'), `tip titles: ${tips.join(', ')}`);
  assert.equal(await page.locator('main h4, main h5, main h6').count(), 0, 'no h4 or lower on the advice screen');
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

async function exits({ page, h, assert }) {
  await h.dispatch({ type: 'holding/add', holding: { ...BASE, assetClass: 'stock', name: 'سهم بنك تقليدي', unit: 'share', openingQuantity: 100, price: 10000, openingCost: 800000, shariaStatus: 'noncompliant' } });
  await h.goto('advice');
  await tab(page, 2);
  const block = page.locator('[data-block="exits"]');
  await block.waitFor({ state: 'visible', timeout: 8000 });
  // The heading states no ruling ("خروج واجب" read as one); each row carries Mizan's rule chip and the verified sources
  // the tips tab cites for the same exit.
  const text = plain(await block.innerText());
  assert.ok(text.startsWith('استثمارات لازم تخرج منها') && text.includes('سهم بنك تقليدي'), text);
  assert.ok(!(await h.mainText()).includes('خروج واجب'), 'the old heading is gone');
  assert.equal(await block.locator('h3.advice-block-title').count(), 1);
  assert.equal(await block.locator('button.advice-chip', { hasText: 'من قواعد ميزان الشرعية' }).count(), 1, 'the exit is labelled as Mizan\'s rule');
  const [{ sourcesFor }, { adviceCitations }] = await Promise.all([esm('src/core/sources.js'), esm('src/core/adviceSources.js')]);
  const cited = sourcesFor(adviceCitations('exit-noncompliant', { assetClass: 'stock' }).sourceIds).map((s) => s.url);
  assert.ok(cited.length > 0, 'a stock exit cites a verified source');
  assert.deepEqual(await hrefs(block), cited);
  assert.deepEqual(await headingSkips(page), [], 'balance tab with exits: no skipped heading level');
  await block.scrollIntoViewIfNeeded();
  await h.shot('advice-exits.png');
}

/** Desktop: the advice tabs read in one column of at most 720px, like settings, not stretched across the screen. */
async function desktop({ openApp, assert }) {
  const app = await openApp({ viewport: 'desktop' });
  await setup(app.h);
  await app.h.goto('advice');
  for (const n of [1, 2, 3, 4, 5]) {
    await tab(app.page, n);
    await app.h.settle(40);
    const widths = await app.page.locator('.advice-body .card, .advice-body .details').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    assert.ok(widths.length > 0 && widths.every((w) => w >= 600 && w <= 721), `tab ${n}: card widths ${widths.join(', ')}`);
    if (n === 3) await app.h.shot('advice-desktop-screen.png');
  }
}

module.exports = {
  name: 'advice',
  async run(ctx) {
    const { page, h, assert, openApp } = ctx;
    await fresh(ctx);
    await setup(h);
    await sources(ctx);
    await balance(ctx);
    await screen(ctx);
    await policy(ctx);
    await learn(ctx);
    await entryPoints(ctx);
    await exits(ctx);
    await desktop(ctx);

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
    // The policy file saved through Claude is the same plain text: no isolate marks, sources lines, the disclaimer last.
    await app.page.locator('.advice-tabs .tab:nth-child(4)').click();
    await app.h.click('حفظ كملف');
    await app.h.expectToast('اتحفظ الملف');
    const { ADVICE_DISCLAIMER } = await esm('src/core/investGuide.js');
    const saved = (await app.h.fake('downloads')).pop();
    assert.ok(saved && /^mizan-policy-.+\.txt$/.test(saved.filename), `saved ${saved && saved.filename}`);
    assert.ok(typeof saved.data === 'string' && !ISOLATES.test(saved.data) && saved.data.includes('\nالمصادر: ')
      && saved.data.endsWith(`\n\n${ADVICE_DISCLAIMER}`), `the saved policy text:\n${saved.data}`);
    assert.equal(await app.h.hash(), '#advice');
    assert.ok(page);
  },
};
