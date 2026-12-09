// Claude features journey (fake Claude with scripted answers): the assistant route (suggested question, streamed answer,
// draft card -> prefilled transaction form, errors with retry, dictation), smart entry (sentence -> confirm cards ->
// "حفظ الكل", validation and stop-on-first-error), a Saudi-riyal case, and the route being hidden outside Claude.
const modalGone = (page) => page.waitForSelector('.modal', { state: 'detached', timeout: 5000 });
const txCount = async (h) => (await h.state()).transactions.length;
const ASK = 'صرفت 150 جنيه بنزين';

async function ask(page, h, text) {
  await h.fill('assistant-input', text);
  await h.click('.assistant-send');
}

async function waitAnswer(page, text) {
  await page.waitForFunction((t) => [...document.querySelectorAll('.assistant-msg.is-assistant')].some((n) => n.innerText.includes(t)), text, { timeout: 8000 })
    .catch(() => { throw new Error(`assistant answer not shown: ${text}`); });
}

async function normalMode({ page, h, assert }) {
  await h.finishOnboarding();
  await h.goto('assistant', null, { wait: false });
  await h.waitView('dashboard');
  await h.click('المزيد');
  await page.waitForSelector('.more-sheet');
  assert.equal(await page.locator('.more-sheet a[href*="assistant"]').count(), 0, 'no assistant link outside Claude');
  await h.closeModal();
  await h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: 100000 } });
  await h.click('.fab');
  await page.waitForSelector('.modal .transactions-form');
  assert.equal(await page.locator('.modal', { hasText: 'اكتبها بكلامك' }).count(), 0, 'no smart entry outside Claude');
  await h.closeModal();
}

async function assistantChat({ page, h, assert }) {
  await h.loadDemo();
  const before = await txCount(h);
  await h.click('المزيد');
  await page.waitForSelector('.more-sheet');
  assert.equal(await page.locator('.more-sheet a[href*="assistant"]').count(), 1, 'assistant listed in Claude');
  await h.click('.more-sheet a[href*="assistant"]');
  await h.waitView('assistant');
  assert.equal(await page.locator('h1').first().innerText(), 'اسأل ميزان');
  await h.expectText('كام فلوسي المركونة؟');
  await h.expectText('هل عليّ زكاة؟');
  await h.shot('assistant-welcome-mobile.png');

  // ----- a suggested question gets an answer, and the model gets rules + tools -------------------------------
  await h.fake('queueAnswer', 'عندك حوالي 44,477 ج.م مركونة من غير ما تشتغل.\nالأفضل توزّعها على صندوق الطوارئ الأول.');
  await h.click('كام فلوسي المركونة؟');
  await waitAnswer(page, 'مركونة من غير ما تشتغل');
  assert.ok((await page.locator('.assistant-text').first().innerText()).includes('\n'), 'line breaks kept');
  const calls = await h.fake('sampleCalls');
  assert.equal(calls.length, 1);
  const sent = JSON.stringify(calls[0].prompt);
  assert.match(sent, /Egyptian Arabic/);
  assert.match(sent, /كام فلوسي المركونة؟/);
  assert.equal(calls[0].prompt[0].role, 'user', 'instructions turn first');
  assert.equal(calls[0].opts.modelTier, 'default');
  assert.equal(calls[0].opts.cache, false);
  assert.equal(calls[0].opts.tools.length, 10);
  await h.shot('assistant-answer-mobile.png');

  // ----- a draft card from draftTransaction: shown, never saved, opens the form prefilled --------------------
  await page.evaluate(() => {
    const acc = window.__mizan.store.getState().accounts.find((a) => a.type === 'bank');
    window.__fakeClaude.queueAnswer((prompt, o) => {
      const t = o.tools.find((x) => x.name === 'draftTransaction');
      t.execute({ type: 'expense', amount: '150', accountId: acc.id, categoryId: 'exp_transport', note: 'بنزين' });
      return 'جهّزتلك المعاملة.';
    });
  });
  await ask(page, h, ASK);
  await page.waitForSelector('.assistant-draft');
  assert.equal(await txCount(h), before, 'a draft never writes');
  const card = page.locator('.assistant-draft').first();
  assert.match(await card.innerText(), /مصروف/);
  assert.match(await card.innerText(), /150/);
  await h.shot('assistant-draft-mobile.png');
  await h.click('سجّلها');
  await page.waitForSelector('.modal .transactions-form');
  assert.equal(await page.locator('.modal [data-name="amount"] input').first().inputValue(), '150');
  await h.submit();
  await modalGone(page);
  assert.equal(await txCount(h), before + 1);
  await page.waitForFunction(() => document.querySelector('.assistant-draft-status'), null, { timeout: 5000 });

  // dismissing a draft removes the card
  await page.evaluate(() => {
    const acc = window.__mizan.store.getState().accounts.find((a) => a.type === 'bank');
    window.__fakeClaude.queueAnswer((prompt, o) => { o.tools.find((x) => x.name === 'draftTransaction').execute({ type: 'income', amount: 500, accountId: acc.id, categoryId: 'inc_salary' }); return 'تمام.'; });
  });
  await ask(page, h, 'قبضت 500 جنيه');
  await page.waitForFunction(() => document.querySelectorAll('.assistant-draft').length === 2, null, { timeout: 5000 });
  await h.click('تجاهل');
  await page.waitForFunction(() => document.querySelectorAll('.assistant-draft').length === 1, null, { timeout: 5000 });
  assert.equal(await txCount(h), before + 1);

  // ----- an error is explained in Arabic and can be retried --------------------------------------------------
  await h.fake('queueAnswer', { error: { code: 'rate_limited' } });
  await ask(page, h, 'هل عليّ زكاة؟');
  await h.expectText('الطلبات كترت');
  await h.fake('queueAnswer', 'أيوه، الحول قرّب.');
  await h.click('جرّب تاني');
  await waitAnswer(page, 'الحول قرّب');
  assert.equal(await page.locator('.assistant-error').count(), 0, 'retry removed the error');

  // ----- dictation fills the box ----------------------------------------------------------------------------
  await h.fake('queueTranscript', 'صرفت كام على الأكل؟');
  await h.click('.assistant-mic');
  await page.waitForFunction(() => document.querySelector('[name="assistant-input"]').value.includes('صرفت كام على الأكل'), null, { timeout: 5000 });
  assert.equal(await page.locator('.assistant-send').isVisible(), true);

  // ----- the conversation survives navigation, "محادثة جديدة" clears it -------------------------------------
  await h.goto('dashboard');
  await h.goto('assistant');
  await h.expectText('الحول قرّب');
  await h.click('محادثة جديدة');
  await h.expectText('أهلًا! اسألني عن فلوسك');
}

async function sarReady(h, assert) {
  await h.dispatch({ type: 'account/add', account: { name: 'الراجحي (ريال)', type: 'bank', currency: 'SAR', openingBalance: 500000 } }); // needs SPEC 13 domain
  const st = await h.state();
  const acc = st.accounts.find((a) => a.name === 'الراجحي (ريال)');
  assert.equal(acc.currency, 'SAR', 'needs SPEC 13 domain: the account keeps its currency');
  return acc;
}

async function smartEntry({ page, h, assert }) {
  await h.goto('transactions');
  const before = await txCount(h);
  const st = await h.state();
  const bank = st.accounts.find((a) => a.type === 'bank');
  const cash = st.accounts.find((a) => a.type === 'cash');
  const debt = st.debts.find((d) => d.direction === 'owed_to_me');
  const open = async () => { await h.click('.fab'); await page.waitForSelector('.modal .transactions-form'); await h.click('اكتبها بكلامك'); await page.waitForSelector('.assistant-entry'); };

  // validation: empty text
  await open();
  await h.click('حلّل');
  await h.expectText('اكتب العملية الأول');
  await h.shot('smart-entry-empty-mobile.png');

  // a sentence becomes two confirm cards, saved together
  await h.fake('queueAnswer', [
    { type: 'expense', amount: '85.5', currency: 'EGP', accountId: cash.id, categoryId: 'exp_food', date: st.meta.today || undefined, note: 'غدا' },
    { type: 'income', amount: 700, currency: 'EGP', accountId: bank.id, categoryId: 'inc_other', note: 'مكافأة' },
  ]);
  await h.fill('text', 'اتغديت بـ 85.5 جنيه وقبضت مكافأة 700');
  await h.click('حلّل');
  await page.waitForSelector('.assistant-draft');
  assert.equal(await page.locator('.assistant-draft').count(), 2);
  assert.equal(await txCount(h), before, 'nothing saved before confirmation');
  await h.shot('smart-entry-cards-mobile.png');
  await h.click('حفظ الكل');
  await modalGone(page);
  await h.expectToast('اتسجّلت معاملتين');
  assert.equal(await txCount(h), before + 2);
  assert.ok((await h.state()).transactions.some((t) => t.amount === 8550 && t.accountId === cash.id));
  // undo from the toast
  await h.click('تراجع');
  await h.settle(100);
  assert.equal(await txCount(h), before);

  // nothing found, then the model failing
  await open();
  await h.fake('queueAnswer', []);
  await h.fill('text', 'النهارده الجو حلو');
  await h.click('حلّل');
  await h.expectText('مفهمتش دي معاملة');
  await h.fake('queueAnswer', { error: { code: 'rate_limited' } });
  await h.click('حلّل');
  await h.expectText('الطلبات كترت');

  // dictation in the form, remove a card, edit a card in the transaction form
  await h.fake('queueTranscript', 'دفعت 200 كهربا');
  await h.click('.assistant-mic');
  await page.waitForFunction(() => document.querySelector('.assistant-entry [name="text"]').value.includes('دفعت 200 كهربا'), null, { timeout: 5000 });
  await h.fake('queueAnswer', [
    { type: 'expense', amount: 200, accountId: bank.id, categoryId: 'exp_utilities', note: 'كهربا' },
    { type: 'expense', amount: 30, accountId: bank.id, categoryId: 'exp_food', note: 'للحذف' },
  ]);
  await h.click('حلّل');
  await page.waitForSelector('.assistant-draft');
  await page.locator('.assistant-draft', { hasText: 'للحذف' }).getByRole('button', { name: 'شيل' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.assistant-draft').length === 1, null, { timeout: 4000 });
  await h.click('عدّل');
  await page.waitForSelector('.modal .transactions-form');
  assert.equal(await page.locator('.modal [data-name="amount"] input').first().inputValue(), '200');
  await h.closeModal();
  assert.equal(await txCount(h), before);

  // stop at the first error: the valid card is saved, the rejected one stays with its Arabic error
  await open();
  await h.fake('queueAnswer', [
    { type: 'expense', amount: 40, accountId: bank.id, categoryId: 'exp_food', note: 'سندوتش' },
    { type: 'repay_in', amount: 99999, accountId: bank.id, debtId: debt.id, note: 'سداد' },
    { type: 'expense', amount: 10, accountId: bank.id, categoryId: 'exp_food', note: 'بعد الخطأ' },
  ]);
  await h.fill('text', 'اتنين وثلاثة');
  await h.click('حلّل');
  await page.waitForSelector('.assistant-draft');
  await h.click('حفظ الكل');
  await page.waitForSelector('.assistant-draft-error');
  assert.equal(await txCount(h), before + 1, 'only the first card was saved');
  assert.equal(await page.locator('.assistant-draft').count(), 2, 'the failed card and the one after it stay');
  assert.match(await page.locator('.assistant-draft-error').innerText(), /أكبر من المتبقي/);
  await h.shot('smart-entry-error-mobile.png');
  await h.closeModal();
}

async function saudi({ page, h, assert }) {
  const sar = await sarReady(h, assert);
  const st = await h.state();
  const ahly = st.accounts.find((a) => a.type === 'bank' && a.id !== sar.id && a.currency !== 'SAR');
  const before = await txCount(h);
  await h.goto('transactions');
  await h.click('.fab');
  await page.waitForSelector('.modal .transactions-form');
  await h.click('اكتبها بكلامك');
  await page.waitForSelector('.assistant-entry');
  await h.fake('queueAnswer', [
    { type: 'expense', amount: '150', currency: 'SAR', accountId: sar.id, categoryId: 'exp_transport', note: 'بنزين' },
    { type: 'transfer', amount: '3000', currency: 'SAR', accountId: sar.id, toAccountId: ahly.id, toAmount: '42800', note: 'تحويل للأهل' },
  ]);
  await h.fill('text', 'صرفت 150 ريال بنزين من الراجحي النهارده وحوّلت 3000 ريال لأهلي مصر وصلوا 42800 جنيه');
  await h.click('حلّل');
  await page.waitForSelector('.assistant-draft');
  const cards = await page.locator('.assistant-draft').allInnerTexts();
  assert.match(cards[0], /ر\.س/, 'riyal symbol on the expense');
  assert.match(cards[0], /≈/, 'base equivalent shown');
  assert.match(cards[0], /ج\.م/);
  assert.match(cards[1], /ر\.س/);
  assert.match(cards[1], /المستلم/);
  assert.match(cards[1], /ج\.م/);
  await h.shot('smart-entry-sar-mobile.png');
  await h.click('حفظ الكل');
  await modalGone(page);
  const after = await h.state();
  assert.equal(after.transactions.length, before + 2);
  const transfer = after.transactions.find((t) => t.type === 'transfer' && t.accountId === sar.id);
  assert.equal(transfer.amount, 300000);
  assert.equal(transfer.toAmount, 4280000, 'needs SPEC 13 domain: the received amount is stored');
}

async function noSample({ openApp, assert, url }) {
  const app = await openApp({ claude: true, features: { sample: false } });
  const { page, h } = app;
  await h.finishOnboarding();
  await h.goto('assistant');
  await h.expectText('بنجهّز الاتصال بـ Claude');
  await h.click('اقرا دليل ميزان');
  await h.waitView('learn');
  await h.dispatch({ type: 'account/add', account: { name: 'كاش', type: 'cash', openingBalance: 100000 } });
  await h.click('.fab');
  await page.waitForSelector('.modal .transactions-form');
  assert.equal(await page.locator('.modal', { hasText: 'اكتبها بكلامك' }).count(), 0, 'smart entry hidden without sample');
}

module.exports = {
  name: 'assistant',
  async run(env) {
    const { page, h, openApp, assert } = env;
    await normalMode(env);
    const app = await openApp({ claude: true });
    const c = { ...env, page: app.page, h: app.h };
    await assistantChat(c);
    await smartEntry(c);
    await saudi(c); // needs SPEC 13 domain (account currency, toAmount)
    await c.h.shot('assistant-final-mobile.png');
    await noSample(env);
    assert.ok(page && h);
  },
};
