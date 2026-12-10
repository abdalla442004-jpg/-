// Plan journey: the dashboard and the "وزّع فلوسك" screen on a fresh state (first-run card readable in both themes) and
// on demo data, guided execution, pending recurring post / skip with undo, hidden amounts, a Saudi-riyal case (riyals
// as the base currency too), then the same screens inside (fake) Claude. Also: an earlier hawl's unpaid zakat on the
// dashboard (and a hawl closed on its due day: due today, not late), the first tracked month's net worth, the plan at
// 320px, an emergency fund short only by currency rounding (complete for the readiness and the advice too), days
// counted in Arabic on the dashboard zakat card and in the plan's payday hint, and the plan's pure helpers (in Node).
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// Arabic counting: 3 to 10 months take the plural ("6 شهور"), never "6 شهر"; 11 and up the singular ("12 شهر").
function badMonthCount(text) {
  const m = String(text).match(/(?:^|[^\d.,])(?:[3-9]|10) شهر(?!ي)/);
  return m ? m[0].trim() : null;
}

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

async function demo({ page, h, assert, shotsDir }) {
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
  // The two tabs are a labelled tablist, and everything under them is the panel of the selected tab.
  const tabsA11y = async () => page.evaluate(() => {
    const list = document.querySelector('main#main [role="tablist"]');
    const tab = list && list.querySelector('[role="tab"][aria-selected="true"]');
    const panel = tab && document.getElementById(tab.getAttribute('aria-controls'));
    return {
      label: list && list.getAttribute('aria-label'),
      panelRole: panel && panel.getAttribute('role'),
      labelledBy: panel && panel.getAttribute('aria-labelledby'),
      tabId: tab && tab.id,
      holdsSteps: !!(panel && panel.querySelector('.plan-row, .plan-manual, .empty-state')),
    };
  });
  let tabs = await tabsA11y();
  assert.equal(tabs.label, 'أقسام الخطة', 'the plan tabs are labelled');
  assert.equal(tabs.panelRole, 'tabpanel', `the selected tab controls a tab panel: ${JSON.stringify(tabs)}`);
  assert.equal(tabs.labelledBy, tabs.tabId, 'the panel is labelled by the selected tab');
  assert.ok(tabs.holdsSteps, 'the plan content is inside the tab panel');
  // Steps are rounded down one by one: the summary says to what, and the leftover line says where the rest went.
  const round = await page.locator('.plan-summary .plan-sum-round').innerText();
  assert.ok(round.includes('المبالغ مقرّبة لتحت لأقرب'), `rounding note: ${round}`);
  if (await page.locator('.plan-leftover').count()) await h.expectText('من تقريب المبالغ لتحت');
  // Months are counted in Arabic ("6 شهور", "1.5 شهر"); the dashboard meter is checked in roundingResidue.
  const emRow = await page.locator('.plan-row[data-row="emergency"]').innerText();
  assert.ok(emRow.includes('شهور') && !badMonthCount(emRow), `emergency months wording: ${emRow}`);
  // "قبل ما تنفّذ اتأكد من" is text on the warning tint: AA contrast.
  const condsHead = await minContrast(page, '.plan-conds h4');
  assert.ok(condsHead.ratio >= 4.5, `conditions heading contrast ${condsHead.ratio}:1`);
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
  tabs = await tabsA11y();
  assert.ok(tabs.panelRole === 'tabpanel' && tabs.labelledBy === tabs.tabId, `manual tab panel: ${JSON.stringify(tabs)}`);
  await h.fill('manualAmount', '30000');
  await h.click('وزّع المبلغ');
  await h.expectText('خطوات التوزيع');
  await h.shot('plan-manual-demo.png');
  // A bigger amount reaches sukuk and gold: a condition that names a standard or a fatwa links its verified source.
  await h.fill('manualAmount', '500000');
  await h.click('وزّع المبلغ');
  await h.expectText('خطوات التوزيع');
  const sourced = page.locator('.plan-action .plan-checks li', { has: page.locator('.source-link') });
  assert.ok(await sourced.count() >= 2, 'sukuk and gold conditions link their sources');
  for (const step of ['sukuk', 'gold']) {
    const card = page.locator(`.plan-action[data-action$=":${step}"]`).first();
    if (await card.count()) assert.ok(await card.locator('.plan-checks .source-link').count() >= 1, `${step} conditions link a source`);
  }
  await noOverflow(page, assert, 'manual plan with sourced conditions');
  await sourced.first().screenshot({ path: path.join(shotsDir, 'plan-manual-sources.png') });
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

  // An undo button takes back only its own change: after another change it warns and undoes nothing.
  await h.dispatch({ type: 'recurring/add', rule: { name: 'اشتراك تاني', frequency: 'monthly', startDate: today(), nextDate: today(), template: { type: 'expense', amount: 12000, accountId: acc.id, categoryId: 'exp_other' } } });
  await h.goto('dashboard');
  const n1 = (await h.state()).transactions.length;
  await page.locator('[aria-label="سجّل اشتراك تاني"]').first().click();
  await h.expectToast('اتسجّلت العملية');
  await h.dispatch({ type: 'account/add', account: { name: 'حساب بعد التسجيل', type: 'cash', currency: 'EGP', openingBalance: 1000 } });
  await page.locator('.toast', { hasText: 'اتسجّلت العملية' }).last().locator('.toast-action').click();
  await h.expectToast('مقدرناش نتراجع');
  const st2 = await h.state();
  assert.equal(st2.transactions.length, n1 + 1, 'a late undo keeps the posted entry');
  assert.ok(st2.accounts.some((a) => a.name === 'حساب بعد التسجيل'), 'a late undo keeps the later change');
}

// Zakat of an earlier hawl that is still owed has its own row (paid oldest first), in every hawl state; the current
// hawl's estimate never takes it in.
async function zakatOverdue({ page, h, assert, shotsDir }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  await h.goto('dashboard');
  const estimate = async () => Number((await page.locator('.dashboard-zakat .dashboard-zakat-due .amount-num').innerText()).replace(/[^\d.]/g, ''));
  await h.expectText('الزكاة التقديرية للحول الحالي');
  assert.equal(await page.locator('.dashboard-zakat-overdue').count(), 0, 'no overdue row without an unpaid earlier hawl');
  const before = await estimate();
  const start = (await h.state()).settings.hawlStartDate;
  const record = (hawlStart, hawlEnd, due) => ({
    hawlStart, hawlEnd, nisab: 4641000, zakatable: due * 40, deductions: 0, net: due * 40, due, rate: 2.5,
    currency: 'EGP', dueByCurrency: { EGP: due }, valuationDate: hawlEnd,
  });
  // The hawl that ended where the current one started, closed and never paid: 5,000 ج.م.
  await h.dispatch({ type: 'zakat/closeHawl', record: record(addDays(start, -354), start, 500000) });
  assert.equal((await h.state()).settings.hawlStartDate, start, 'closing the earlier hawl keeps the current hawl');
  await h.goto('dashboard');
  const row = page.locator('.dashboard-zakat-overdue');
  let text = await row.innerText();
  assert.ok(text.includes('زكاة متأخرة من حول سابق') && text.includes('5,000'), `overdue row: ${text}`);
  const after = await estimate();
  assert.ok(after <= before, `the current hawl's estimate does not take in the earlier hawl: ${before} -> ${after}`);
  for (const theme of ['light', 'dark']) {
    await h.dispatch({ type: 'settings/update', patch: { theme } });
    await h.settle(300);
    const worst = await minContrast(page, '.dashboard-zakat-overdue');
    assert.ok(worst.ratio >= 4.5, `overdue zakat row (${theme}): contrast ${worst.ratio}:1 on "${worst.text}"`);
  }
  await h.dispatch({ type: 'settings/update', patch: { theme: 'light' } });
  // One more, a hawl older still (closing it moves the hawl start: put it back): 'ادفع' opens the oldest.
  await h.dispatch({ type: 'zakat/closeHawl', record: record(addDays(start, -708), addDays(start, -354), 300000) });
  await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: start } });
  await h.goto('dashboard');
  text = await row.innerText();
  assert.ok(text.includes('زكاة متأخرة من حولات سابقة') && text.includes('8,000') && text.includes('أقدمها'), `two overdue hawls: ${text}`);
  await page.locator('.dashboard-zakat').screenshot({ path: path.join(shotsDir, 'dashboard-zakat-overdue.png') });
  await row.getByRole('button', { name: /^ادفع/ }).click();
  await h.settle(200);
  const hawlDate = (await h.modal().locator('.zk-pay-hawl-date').innerText()).trim();
  assert.ok(hawlDate && text.includes(hawlDate), `the pay form opens the oldest hawl: "${hawlDate}" / "${text}"`);
  await h.closeModal();
  // With no hawl set (it lapsed), the earlier hawls' zakat still shows.
  await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: null } });
  await h.goto('dashboard');
  assert.equal(await row.count(), 1, 'overdue row without a current hawl');
  await h.expectText('ولسه ماحددتش بداية الحول الحالي');
  await noBadText(page, assert, 'dashboard with overdue zakat');
  await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: start } });
}

// A hawl closed on the day it completed (the zakat screen asks for it that day) and left for later ('بعدين'): its
// zakat is due today, not late (late from the next day, as the plan counts it). With an earlier hawl still unpaid as
// well, the row is late again.
async function zakatDueToday({ page, h, assert, shotsDir }) {
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  // the app's today (the device's own date) and a Gregorian hawl that completes on it
  const day = await page.evaluate(() => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  });
  if (day.slice(5) === '02-29') { console.log('plan journey: the hawl-due-today step skipped (29 February has no date a year back)'); return; }
  const yearsBack = (n) => `${Number(day.slice(0, 4)) - n}${day.slice(4)}`;
  await h.dispatch({ type: 'settings/update', patch: { zakatCalendar: 'gregorian', hawlStartDate: yearsBack(1) } });
  await h.goto('zakat');
  await h.expectText('حان موعد الزكاة');
  await h.click('اقفل الحول');
  // a rate of the valuation day may be asked for first: keep the saved one
  const confirm = page.locator('.modal', { hasText: 'هنثبّت حساب الزكاة' });
  const rates = page.locator('.modal', { hasText: 'كمّل بالسعر المحفوظ' });
  await confirm.or(rates).first().waitFor({ state: 'visible', timeout: 5000 });
  if (await rates.count()) await rates.getByRole('button', { name: 'كمّل بالسعر المحفوظ' }).click();
  await confirm.getByRole('button', { name: 'اقفل الحول' }).click();
  await h.expectToast('اتقفل الحول');
  await h.expectText('تدفع الزكاة دلوقتي؟');
  await h.click('بعدين');
  const st = await h.state();
  const rec = st.zakatRecords.find((r) => r.hawlEnd === day);
  assert.ok(rec && rec.due > 0, `the hawl closed today owes zakat: ${JSON.stringify(st.zakatRecords)}`);
  assert.equal(st.settings.hawlStartDate, day, 'the next hawl starts the day the last one completed');
  await h.goto('dashboard');
  const row = page.locator('.dashboard-zakat-overdue');
  const rowText = async () => (await row.innerText()).replace(/[⁦-⁩]/g, '').replace(/\s+/g, ' ');
  let text = await rowText();
  assert.ok(text.includes('زكاة الحول اللي خلص النهارده') && text.includes('حان موعدها النهارده'), `due today: ${text}`);
  assert.ok(!text.includes('متأخرة'), `not late on the day it falls due: ${text}`);
  assert.equal(await row.getAttribute('data-hawl'), day);
  const shown = Number((await row.locator('.amount-num').innerText()).replace(/[^\d.]/g, ''));
  assert.ok(Math.abs(Math.round(shown * 100) - rec.due) <= 1, `the row shows that hawl's zakat: ${shown} / ${rec.due}`);
  // toasts still up from earlier steps would cover the card in the picture
  for (const close of await page.locator('.toast .toast-close').all()) await close.click({ timeout: 2000 }).catch(() => {});
  await h.settle(300);
  await page.locator('.dashboard-zakat').screenshot({ path: path.join(shotsDir, 'dashboard-zakat-due-today.png') });
  // an earlier hawl, ended a year before, still unpaid too (closing it moves the hawl start: put it back)
  await h.dispatch({
    type: 'zakat/closeHawl',
    record: {
      hawlStart: yearsBack(2), hawlEnd: yearsBack(1), nisab: 4641000, zakatable: 12000000, deductions: 0, net: 12000000,
      due: 300000, rate: 2.5, currency: 'EGP', dueByCurrency: { EGP: 300000 }, valuationDate: yearsBack(1),
    },
  });
  await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: day } });
  await h.goto('dashboard');
  text = await rowText();
  assert.ok(text.includes('زكاة متأخرة من حولات سابقة') && text.includes('أقدمها'), `with an earlier hawl unpaid: ${text}`);
  assert.equal(await row.getAttribute('data-hawl'), yearsBack(1), "'ادفع' pays the late hawl first");
}

// The first tracked month: the months before it are "not tracked yet", not a net worth of zero, so no change is
// claimed against last month.
async function firstMonth({ page, h, assert }) {
  await h.reset();
  await h.finishOnboarding();
  await h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', currency: 'EGP', openingBalance: 500000 } });
  await h.goto('dashboard');
  await h.expectText('صافي ثروتك');
  assert.equal(await page.locator('.dashboard-networth .dashboard-delta').count(), 0, 'no change against a month before tracking began');
  const label = await page.locator('.dashboard-networth .sparkline').getAttribute('aria-label');
  assert.ok(!label.includes('12'), `sparkline label covers the tracked month only: ${label}`);
}

// 320px wide: a big emergency fund and an overdrawn account still fit; the negative balance says where it is counted.
async function narrowPlan({ openApp, assert, shotsDir }) {
  const app = await openApp({ viewport: { width: 320, height: 640 } });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.loadDemo();
  const st = await h.state();
  const em = st.accounts.find((a) => a.isEmergencyFund) || st.accounts.find((a) => a.type === 'savings');
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: 123456789, accountId: em.id, categoryId: 'inc_other', date: today(), note: 'مبلغ كبير' } });
  await h.dispatch({ type: 'account/add', account: { name: 'بطاقة على المكشوف', type: 'bank', currency: 'EGP', openingBalance: -250000 } });
  await h.goto('plan');
  await h.settle(150);
  await noOverflow(page, assert, 'plan at 320px with a big emergency fund');
  const negative = await page.locator('.plan-row[data-row="available"] .plan-lines li.is-negative').innerText();
  assert.ok(negative.includes('بطاقة على المكشوف') && negative.includes('محسوب في الالتزامات'), `negative balance line: ${negative}`);
  await page.locator('.plan-row[data-row="available"]').screenshot({ path: path.join(shotsDir, 'plan-320-available.png') });
  await page.locator('.plan-row[data-row="emergency"]').screenshot({ path: path.join(shotsDir, 'plan-320-emergency.png') });
  await h.goto('dashboard');
  await h.settle(150);
  const meter = await page.locator('main#main').innerText();
  assert.ok(!badMonthCount(meter), `dashboard months wording: ${badMonthCount(meter)}`);
  await app.context.close();
}

// A fund a few piasters short only because riyals were converted (the demo holds riyals) is complete in the domain
// (liquidity.emergency: gap 0, the shortfall reported as residue), so the plan, the dashboard meter, the readiness
// checklist and the advice all agree: no "still short" hint and no "complete the fund" advice. The gap is computed in
// Node from the page's own state.
async function roundingResidue({ page, h, assert, shotsDir }) {
  const src = (p) => pathToFileURL(path.join(__dirname, '..', '..', '..', 'src', p)).href;
  const { getDerived } = await import(src('domain/derive.js'));
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  const day = today();
  const st = await h.state();
  const gap = getDerived(st, day).liquidity.emergency.gap;
  const fund = st.accounts.find((a) => a.isEmergencyFund);
  assert.ok(gap > 100 && fund, `the demo fund is short (${gap}) and has an account`);
  await h.dispatch({ type: 'tx/add', tx: { type: 'income', amount: gap - 3, accountId: fund.id, categoryId: 'inc_other', date: day, note: 'تكملة الطوارئ' } });
  const em = getDerived(await h.state(), day).liquidity.emergency;
  assert.deepEqual([em.status, em.gap, em.residue, em.residueCurrency], ['complete', 0, 3, 'SAR'],
    'the fund is 3 piasters short only by riyal rounding: complete, with the residue reported');
  await h.goto('plan');
  const emRow = page.locator('.plan-row[data-row="emergency"]');
  const row = await emRow.innerText();
  assert.ok(row.includes('مكتمل') && row.includes('كسور من تحويل العملة') && !row.includes('ناقصه'), `plan emergency row: ${row}`);
  await emRow.locator('summary').first().click();
  const how = await emRow.innerText();
  // the equation still shows the real difference, then says why it does not count
  const shortLine = how.slice(how.indexOf('الناقص ='));
  assert.ok(shortLine.split('\n')[0].includes('0.03') && how.includes('مش أكتر من هللة واحدة بسعر الصرف'), `plan emergency how: ${how}`);
  await emRow.screenshot({ path: path.join(shotsDir, 'plan-emergency-rounding.png') });
  await h.goto('dashboard');
  const legend = await page.locator('.dashboard-legend-item[data-legend="emergency"]').innerText();
  assert.ok(legend.includes('مكتمل') && legend.includes('6 شهور'), `dashboard meter: ${legend}`);
  assert.ok(!(await h.mainText()).includes('صندوق الطوارئ لسه ناقص'), 'no "still short" hint for a rounding gap');
  // readiness and advice read the same result: the fund is done and nothing asks to complete it
  await h.goto('advice');
  const ready = page.locator('.advice-ready-row[data-item="emergency"]');
  assert.equal(await ready.getAttribute('data-status'), 'ok', 'readiness: the emergency fund is complete');
  assert.ok((await ready.innerText()).includes('مكتمل'), await ready.innerText());
  assert.equal(await page.locator('.advice-item[data-advice="emergency-first"]').count(), 0, 'no "complete the fund" advice');
  assert.ok(!(await h.mainText()).includes('كمّل صندوق الطوارئ'), 'no "complete the fund" text');
  await page.locator('.advice-readiness').screenshot({ path: path.join(shotsDir, 'advice-readiness-rounding.png') });
}

// Days are counted the Arabic way (SPEC §6.12) on the dashboard zakat card and in the plan's payday hint: one day is
// "يوم واحد" and two are "يومين", with no figure ("1 يوم" and "2 يوم" are wrong); 3–10 take "أيام", 11 and up "يوم".
// The hawl start and the payday that give each count are found in Node with the domain's own hawlInfo and payCycle.
async function dayCounts({ page, h, assert, shotsDir }) {
  const src = (p) => pathToFileURL(path.join(__dirname, '..', '..', '..', 'src', p)).href;
  const { hawlInfo } = await import(src('domain/zakat.js'));
  const { payCycle } = await import(src('domain/liquidity.js'));
  await h.reset();
  await h.loadDemo();
  await h.finishOnboarding();
  const day = await page.evaluate(() => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  });
  const settings = (await h.state()).settings;
  const startFor = (daysLeft) => {
    for (let k = -420; k <= -300; k += 1) {
      const hawlStartDate = addDays(day, k);
      if (hawlInfo({ settings: { ...settings, hawlStartDate } }, day).daysLeft === daysLeft) return hawlStartDate;
    }
    throw new Error(`no hawl start ${daysLeft} days from ${day}`);
  };
  const plainText = async (loc) => (await loc.innerText()).replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  const zakatDays = page.locator('.dashboard-zakat .dashboard-zakat-days');
  for (const [daysLeft, want] of [[1, 'يوم واحد على حولان الحول'], [2, 'يومين على حولان الحول'], [3, '3 أيام على حولان الحول'],
    [11, '11 يوم على حولان الحول'], [-1, 'حلّ ميعادها من يوم واحد'], [-2, 'حلّ ميعادها من يومين']]) {
    await h.dispatch({ type: 'settings/update', patch: { hawlStartDate: startFor(daysLeft) } });
    await h.goto('dashboard');
    const text = await plainText(zakatDays);
    assert.equal(text, want, `dashboard zakat card, ${daysLeft} days`);
    assert.ok(!/(^|\D)[12] يوم/.test(text), `no "1 يوم" or "2 يوم": ${text}`);
    if (daysLeft === 2) await page.locator('.dashboard-zakat').screenshot({ path: path.join(shotsDir, 'dashboard-zakat-two-days.png') });
  }
  const paydayFor = (n) => {
    for (let p = 1; p <= 31; p += 1) if (payCycle(day, p)?.daysToPayday === n) return p;
    throw new Error(`no payday ${n} days from ${day}`);
  };
  const targetRow = page.locator('.plan-row[data-row="target"] .plan-row-hint');
  for (const [n, want] of [[1, 'فاضل يوم واحد على القبض'], [2, 'فاضل يومين على القبض'], [5, 'فاضل 5 أيام على القبض']]) {
    await h.dispatch({ type: 'settings/update', patch: { payday: paydayFor(n) } });
    await h.goto('plan');
    const text = await plainText(targetRow);
    assert.ok(text.startsWith(want), `plan payday hint, ${n} days: ${text}`);
    if (n === 1) {
      const row = page.locator('.plan-row[data-row="target"]');
      await row.evaluate((el) => el.scrollIntoView({ block: 'center' })); // clear of the bottom bar
      await row.screenshot({ path: path.join(shotsDir, 'plan-payday-one-day.png') });
    }
  }
}

// The plan's pure helpers, in Node: months are counted in Arabic, and the emergency fund is shown as the domain
// computed it, naming the minor unit behind a rounding residue.
async function planHelpers({ assert }) {
  const src = (p) => pathToFileURL(path.join(__dirname, '..', '..', '..', 'src', p)).href;
  const { emergencyShown, monthsText } = await import(src('ui/views/plan.js'));
  const { buildDemoState } = await import(src('data/demo.js'));
  const day = today();
  const state = buildDemoState({ today: day });
  const s = state.settings;
  assert.deepEqual([6, 2, 1, 12, 1.46, 0.96, 0.3].map((n) => monthsText(s, n)),
    ['6 شهور', 'شهرين', 'شهر', '12 شهر', '1.5 شهر', 'شهر', '0.3 شهر'], 'months are counted in Arabic');
  assert.ok(state.accounts.some((a) => a.currency === 'SAR'), 'the demo holds riyals');
  const ctx = { state, today: day };
  const em = (gap, residue = 0, residueCurrency = null) => ({
    status: gap > 0 ? 'building' : 'complete', target: 3750000, current: 3750000 - gap - residue, gap, residue, residueCurrency,
  });
  const snapped = emergencyShown(ctx, em(0, 2, 'SAR'));
  assert.deepEqual([snapped.status, snapped.gap, snapped.residue, snapped.minorName], ['complete', 0, 2, 'هللة'], 'a 2-piaster residue from riyal rounding');
  const real = emergencyShown(ctx, em(5000));
  assert.deepEqual([real.status, real.gap, real.residue, real.minorName], ['building', 5000, 0, ''], 'a real gap stays building');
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
    await planHelpers(ctx);
    await fresh(ctx);
    await demo(ctx);
    await zakatOverdue(ctx);
    await zakatDueToday(ctx);
    await firstMonth(ctx);
    await narrowPlan(ctx);
    await roundingResidue(ctx);
    await dayCounts(ctx);
    await hiddenAmounts(ctx);
    await inClaude(ctx);
    // Last, so a domain that predates SPEC 13 does not hide the other steps.
    await saudi(ctx); // needs SPEC 13 domain
  },
};
