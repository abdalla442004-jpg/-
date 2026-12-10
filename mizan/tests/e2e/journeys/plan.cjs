// Plan journey: the dashboard and the "وزّع فلوسك" screen on a fresh state (first-run card readable in both themes) and
// on demo data, guided execution, pending recurring post / skip with undo, hidden amounts, a Saudi-riyal case (riyals
// as the base currency too), then the same screens inside (fake) Claude.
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

// Lowest WCAG contrast ratio of the visible text inside `sel` against what is painted behind it. A gradient counts at
// each of its colour stops, so text on a light-to-dark card has to pass at both ends.
async function minContrast(page, sel) {
  return page.evaluate((s) => {
    const parse = (c) => {
      const m = String(c).match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
    };
    const lin = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
    const backdrops = (el) => {
      const layers = [];
      let bottom = [{ r: 255, g: 255, b: 255, a: 1 }];
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        const stops = cs.backgroundImage !== 'none' ? (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parse) : [];
        if (stops.length) { bottom = stops; break; }
        const c = parse(cs.backgroundColor);
        if (c && c.a >= 1) { bottom = [c]; break; }
        if (c && c.a > 0) layers.push(c);
      }
      return bottom.map((b) => layers.reduceRight((acc, layer) => over(layer, acc), b));
    };
    let worst = { ratio: Infinity, text: '' };
    const walker = document.createTreeWalker(document.querySelector(s), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.getClientRects().length) continue;
      const fg = parse(getComputedStyle(el).color);
      for (const bg of backdrops(el)) {
        const a = lum(over(fg, bg));
        const b = lum(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < worst.ratio) worst = { ratio: Math.round(ratio * 100) / 100, text: n.textContent.trim().slice(0, 40) };
      }
    }
    return worst;
  }, sel);
}

// With "hide amounts" on: amounts in main that are still readable, i.e. a text node with digits next to a currency
// symbol (or a grouped number like 12,345.67) that no ancestor blurs. `allow` lists selectors that may stay readable.
async function readableAmounts(page, allow = []) {
  return page.evaluate((skip) => {
    const amount = /[0-9\u0660-\u0669][\u2066-\u2069\s]*(ج\.م|ر\.س)|[0-9\u0660-\u0669]{1,3}([,\u066C][0-9\u0660-\u0669]{3})+/;
    const blurred = (el) => { for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).filter.includes('blur')) return true; return false; };
    const out = [];
    const walker = document.createTreeWalker(document.querySelector('main#main'), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!amount.test(n.textContent) || !el.getClientRects().length) continue;
      if (skip.some((sel) => el.closest(sel)) || blurred(el)) continue;
      out.push(`${n.textContent.trim().slice(0, 80)} <${el.className || el.tagName.toLowerCase()}>`);
    }
    const titles = [...document.querySelectorAll('main#main [title]')].map((e) => e.getAttribute('title')).filter((t) => amount.test(t));
    return out.concat(titles.map((t) => `title="${t}"`));
  }, allow);
}

async function openDetails(page, h) {
  await page.evaluate(() => document.querySelectorAll('main#main details').forEach((d) => { d.open = true; }));
  await h.settle(80);
}

// The same obligation can come once per currency (zakat on pounds and on riyals): each line must still read differently.
async function distinctLabels(page, assert, sel, where) {
  const labels = (await page.locator(sel).allInnerTexts()).map((t) => t.trim());
  assert.equal(new Set(labels).size, labels.length, `${where}: repeated obligation labels ${JSON.stringify(labels)}`);
  return labels;
}

// First-run card: it is the same teal in both themes, so its buttons and hints must not take the light-theme surface
// colours (they were white on white).
async function checklistContrast(page, h, assert, theme) {
  await h.goto('dashboard');
  await h.expectText('يلا نبدأ');
  const worst = await minContrast(page, '.dashboard-checklist');
  assert.ok(worst.ratio >= 4.5, `fresh checklist (${theme}): contrast ${worst.ratio}:1 on "${worst.text}"`);
  const btn = await page.locator('.dashboard-checklist .btn').first().evaluate((b) => {
    const cs = getComputedStyle(b);
    return { color: cs.color, background: cs.backgroundColor };
  });
  assert.notEqual(btn.color, btn.background, `fresh checklist (${theme}): button text and background are the same colour`);
}

async function fresh({ page, h, assert, openApp }) {
  await checklistContrast(page, h, assert, 'light');
  const dark = await openApp({ colorScheme: 'dark' });
  await dark.h.finishOnboarding();
  await checklistContrast(dark.page, dark.h, assert, 'dark');
  await dark.context.close();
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
  // The demo owes this year's zakat on its pounds and on its riyals: two lines that name their currency.
  const upcoming = await distinctLabels(page, assert, '[data-group="obligations"] .dashboard-up-main strong', 'demo dashboard');
  assert.ok(upcoming.some((t) => t.includes('بالجنيه')) && upcoming.some((t) => t.includes('بالريال')), `zakat lines name their currency: ${JSON.stringify(upcoming)}`);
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
  assert.equal(await page.locator('.plan-summary .plan-sum-note').count(), 1, 'the summary card says its figures are expected, not guaranteed');
  const planObligations = await distinctLabels(page, assert, '.plan-row[data-row="obligations"] .plan-obl-label', 'demo plan');
  assert.ok(planObligations.some((t) => t.includes('بالريال')), `plan zakat lines name their currency: ${JSON.stringify(planObligations)}`);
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

  // Riyals as the base currency: the pound line shows the cross rate (1 ج.م = 1/14.33 ر.س), not a pound-per-unit number.
  await h.dispatch({ type: 'settings/setBaseCurrency', currency: 'SAR' });
  await h.goto('dashboard');
  const rates = await page.locator('.dashboard-currencies .dashboard-cur-rate').allInnerTexts();
  assert.ok(rates.some((t) => t.includes('0.0698') && t.includes('ج.م')), `SAR base: pound rate ${JSON.stringify(rates)}`);
  await noBadText(page, assert, 'saudi dashboard, SAR base');
  await h.shot('dashboard-saudi-sar-base.png');
  await h.goto('plan');
  await noBadText(page, assert, 'saudi plan, SAR base');
}

// "Hide amounts" blurs every amount on the dashboard and the plan: sentences, equations, the plan's steps and buttons.
// Exchange rates are prices, and the manual-amount field echoes what the user is typing (form control): both stay readable.
async function hiddenAmounts({ page, h, assert }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  await h.dispatch({ type: 'settings/update', patch: { hideAmounts: true } });
  await h.goto('dashboard');
  await openDetails(page, h);
  assert.deepEqual(await readableAmounts(page, ['.dashboard-cur-rate']), [], 'dashboard amounts readable while hidden');
  await h.shot('dashboard-hidden.png');
  await h.goto('plan');
  await openDetails(page, h);
  assert.deepEqual(await readableAmounts(page), [], 'plan amounts readable while hidden');
  await h.shot('plan-hidden.png');
  await h.click('مبلغ أحدده');
  await h.fill('manualAmount', '30000');
  await h.click('وزّع المبلغ');
  await h.expectText('خطوات التوزيع');
  await openDetails(page, h);
  assert.deepEqual(await readableAmounts(page, ['.numeric-preview']), [], 'manual plan amounts readable while hidden');
  await h.click('فلوسي المركونة');
  await h.dispatch({ type: 'settings/update', patch: { hideAmounts: false } });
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
    await hiddenAmounts(ctx);
    await inClaude(ctx);
    // Last, so a domain that predates SPEC 13 does not hide the other steps.
    await saudi(ctx); // needs SPEC 13 domain
  },
};
