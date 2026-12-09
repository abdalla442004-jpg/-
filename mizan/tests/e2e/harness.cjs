// Reusable Playwright helpers for Mizan e2e tests (CommonJS).
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const SHOT_DIR = '/tmp/claude-0/s/859148235283/scratchpad/shots';
const SERVE = path.resolve(__dirname, '../../scripts/serve.mjs');

let browser = null;
let server = null;
const opened = [];

/** startServer(port) -> { server, url } using scripts/serve.mjs */
async function startServer(port = 5199) {
  const mod = await import(SERVE);
  server = await mod.startServer(port);
  return { server, url: `http://localhost:${port}` };
}

/**
 * openPage({ url, viewport: { width, height }, theme: 'light'|'dark'|'auto', locale })
 * -> page with page.consoleErrors / page.pageErrors arrays.
 */
async function openPage({ url, viewport = { width: 390, height: 844 }, theme = 'light', locale = 'ar-EG', colorScheme } = {}) {
  if (!browser) browser = await chromium.launch();
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, locale, timezoneId: 'Africa/Cairo',
    colorScheme: colorScheme || (theme === 'dark' ? 'dark' : 'light'),
    hasTouch: viewport.width < 640, isMobile: false,
  });
  if (theme === 'dark' || theme === 'light') {
    await context.addInitScript((t) => { try { localStorage.setItem('mizan-theme', t); } catch { /* ignore */ } }, theme);
  }
  const page = await context.newPage();
  page.consoleErrors = [];
  page.pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') page.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => page.pageErrors.push(String(e && e.stack ? e.stack : e)));
  page.on('requestfailed', (r) => page.consoleErrors.push(`requestfailed: ${r.url()}`));
  opened.push(context);
  if (url) await page.goto(url, { waitUntil: 'load' });
  if (theme === 'dark' || theme === 'light') {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  }
  return page;
}

/** shot(page, name, opts) -> saves SHOT_DIR/<name>.png (deviceScaleFactor 1). */
async function shot(page, name, { fullPage = true, ...rest } = {}) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const file = path.join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage, ...rest });
  return file;
}

/** close() -> closes every page context, the browser and the server. */
async function close() {
  for (const c of opened.splice(0)) await c.close().catch(() => {});
  if (browser) { await browser.close().catch(() => {}); browser = null; }
  if (server) { await new Promise((r) => server.close(r)); server = null; }
}

function errorsOf(page) { return [...page.consoleErrors, ...page.pageErrors]; }

module.exports = { startServer, openPage, shot, close, errorsOf, SHOT_DIR };
