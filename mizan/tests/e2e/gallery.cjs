// Screenshots gallery.html in 4 variants (390x844 / 1280x800, light / dark), plus modal + toast states.
// Exits non-zero on any console/page error.
const { startServer, openPage, shot, closeAll, errorsOf } = require('./harness.cjs');

(async () => {
  const server = await startServer();
  const url = server.url('').replace(/\/$/, '');
  let failed = 0;
  const variants = [
    ['mobile', { width: 390, height: 844 }],
    ['desktop', { width: 1280, height: 800 }],
  ];
  try {
    for (const theme of ['light', 'dark']) {
      for (const [vname, viewport] of variants) {
        const page = await openPage({ url: `${url}/gallery.html`, viewport, theme });
        await page.waitForSelector('.chart-svg');
        await page.waitForTimeout(400);
        // horizontal overflow check
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 1) { console.error(`[${theme}/${vname}] horizontal overflow: ${overflow}px`); failed += 1; }
        await shot(page, `gallery-${vname}-${theme}`);
        if (vname === 'mobile') {
          // viewport-only shots of the interactive states
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.getByRole('button', { name: 'نموذج في نافذة' }).click();
          await page.waitForSelector('.modal-backdrop.is-open');
          await page.waitForTimeout(450);
          await shot(page, `modal-${vname}-${theme}`, { fullPage: false });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(350);
          if (await page.locator('.modal-backdrop').count()) { console.error('Esc did not close modal'); failed += 1; }
          await page.getByRole('button', { name: 'إشعار نجاح' }).click();
          await page.getByRole('button', { name: 'تأكيد حذف' }).click();
          await page.waitForSelector('.modal-danger.modal, .modal-backdrop.is-open');
          await page.waitForTimeout(450);
          await shot(page, `confirm-toast-${vname}-${theme}`, { fullPage: false });
        } else {
          await page.getByRole('button', { name: 'نموذج في نافذة' }).click();
          await page.waitForSelector('.modal-backdrop.is-open');
          await page.waitForTimeout(450);
          await shot(page, `modal-${vname}-${theme}`, { fullPage: false });
        }
        const errs = errorsOf(page);
        if (errs.length) { console.error(`[${theme}/${vname}] errors:\n  ${errs.join('\n  ')}`); failed += 1; }
      }
    }
  } catch (e) {
    console.error(e);
    failed += 1;
  } finally {
    await closeAll();
  }
  console.log(failed ? `gallery e2e FAILED (${failed})` : 'gallery e2e OK');
  process.exit(failed ? 1 : 0);
})();
