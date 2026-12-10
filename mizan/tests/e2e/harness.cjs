// Shared Playwright helpers for Mizan e2e tests (CommonJS). Chromium is preinstalled: never run "playwright install".
//
// Everything here is parallel-safe: servers listen on port 0, bundles are built into fresh temp dirs and
// screenshots go to SHOTS_DIR (env, default <os tmp>/mizan-shots).
//
// JOURNEY CONTRACT (tests/e2e/journeys/<name>.cjs, run by tests/e2e/run.cjs against the built bundle via file://)
//
//   module.exports = {
//     name: 'transactions',                       // must equal the file name, used by --only
//     async run({ page, h, errors, assert, shotsDir }) { ... }
//   };
//
//   page      Playwright Page, mobile viewport (390x844), app booted (html[data-ready]), fresh empty state
//             (onboarding is showing). Call `await h.loadDemo()` or `await h.finishOnboarding()` first.
//   h         helper object, see h(page) below.
//   errors    live array of console errors / page errors (strings); the runner fails the journey if it is
//             non-empty at the end. Journeys may assert on it earlier.
//   assert    node:assert/strict.
//   shotsDir  directory for screenshots (h.shot('name.png') saves inside it).
//   browser, url, openApp(opts)   (run.cjs only) open another app in a new context at the same bundle, e.g.
//             const app = await openApp({ claude: true, seed: {...} }); app.h.goto(...). Its errors fail the journey too.
//   Throw (or let a Playwright timeout throw) to fail. Journeys must not touch the repo's files.
//   Run one:  node tests/e2e/run.cjs --only transactions
//
// FAKE CLAUDE MODE: openApp(browser, { url, claude: true, seed, uid, features, persist }) injects tests/e2e/fakeClaude.js
//   (window.claude.use(...) with in-memory db, user, sample, dictation and downloads) before the app loads, so the app boots
//   exactly as it does inside Claude: data lives in the fake db under data/users/<uid>/..., the assistant route exists, exports
//   go through the fake `downloads`. `seed` is { 'data/users/fake-user-1/...': body } (applied on the first load only: the
//   fake db persists across page.reload() through sessionStorage unless persist:false). features: { db, user, sample,
//   dictation, downloads } set to false makes that capability unavailable. Control it from a journey with h.fake():
//     await h.fake('queueAnswer', '[{"type":"expense"}]')     // next sample answer
//     await h.fake('queueInbox', { type: 'tx/add', payload: { tx } }, { note: 'غدا' })   // a chat inbox item for the app to apply
//     await h.fake('dump', 'data/users/fake-user-1/')          // { path: body } of the fake db
//     await h.fake('get', path) / h.fake('remoteSet', path, body) / h.fake('setOffline', true) / h.fake('failNext', 'set', 'quota_exceeded')
//     (await h.fake('downloads')) -> [{ filename, data }] saved through downloads.save
//   fake members are listed at the top of tests/e2e/fakeClaude.js. h.claudeUid() is the fake user id.
//
// h(page) members (all async unless noted):
//   goto(route, params?, { wait = true })  set location.hash to '#/route?k=v' and wait for main[data-view=route]
//   waitView(id)                            wait until main#main has data-view=id
//   loadDemo() / reset() / finishOnboarding()   drive window.__mizan (dispatches state/replace, state/reset, meta/update)
//   dispatch(action)                        run store.dispatch(action) in the page, resolves to true or throws the error message
//   state()                                 current state object (serialised copy)
//   click(textOrSelector)                   CSS selector (starts with . # [ or contains > : ) or visible text of a
//                                           button/link/label/text; clicks the first visible match
//   fill(name, value)                       sets a form control by name / data-name: input, textarea, select (by value
//                                           or label), checkbox (boolean), segmented/chips (clicks the option by text)
//   submit()                                clicks the visible submit button (inside the open modal if any)
//   modal() -> Locator for the top modal    closeModal() presses Escape and waits for the top modal to go; when a
//                                           changed form asks 'تتجاهل اللي كتبته؟' it answers 'تجاهل' (discard)
//   expectText(text, { timeout })           wait until the page text contains text, else throw
//   expectToast(text, { timeout })          wait for a .toast containing text
//   mainText()                              innerText of main#main
//   shot(fileName)                          screenshot into shotsDir (or an absolute path)
//   settle(ms = 120)                        wait two animation frames plus ms
//   fake(method, ...args)                   call window.__fakeClaude[method] (or read the property) in the page (Claude mode only)
//   claudeUid()                             the fake user id ('fake-user-1' unless openApp got uid)
//   hash()                                  current location.hash
//
// Top level exports: startServer, buildBundle, launch, openApp, h, closeAll, plus the legacy helpers used by
// gallery.cjs (openPage, shot, close, errorsOf, SHOT_DIR).

const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
const SERVE = path.join(ROOT, 'scripts/serve.mjs');
const SHOTS_DIR = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'mizan-shots');
const SHOT_DIR = SHOTS_DIR;

/** Every real route of the app (onboarding excluded: it only shows before onboarding is done). */
const ROUTES = ['dashboard', 'transactions', 'plan', 'investments', 'advice', 'accounts', 'budget', 'zakat', 'goals', 'debts', 'reports', 'learn', 'settings'];
/** Routes in Claude mode (the assistant only exists there). */
const CLAUDE_ROUTES = [...ROUTES.slice(0, 3), 'assistant', ...ROUTES.slice(3)];
const FAKE_CLAUDE = path.join(__dirname, 'fakeClaude.js');

const VIEWPORTS = { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };

const servers = [];
const browsers = [];
const contexts = [];
const tmpDirs = [];

/** startServer() -> { url(path), close() } on a free port (scripts/serve.mjs, port 0). */
async function startServer() {
  const mod = await import(SERVE);
  const server = await mod.startServer(0);
  const port = server.address().port;
  const handle = {
    server,
    port,
    url: (p = '/') => `http://localhost:${port}${String(p).startsWith('/') ? p : `/${p}`}`,
    close: () => new Promise((r) => { servers.splice(servers.indexOf(handle), 1); server.close(() => r()); server.closeAllConnections && server.closeAllConnections(); }),
  };
  servers.push(handle);
  return handle;
}

/** buildBundle({ min }) -> file:// URL of a freshly built single-file index.html in a temp dir (repo is never written). */
function buildBundle({ min = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-bundle-'));
  tmpDirs.push(dir);
  const out = path.join(dir, 'index.html');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs'), '--out', out, ...(min ? ['--min'] : [])], { cwd: ROOT, stdio: 'pipe' });
  // The page references the manifest and icons relatively: copy them so file:// loads stay error free.
  fs.copyFileSync(path.join(ROOT, 'manifest.webmanifest'), path.join(dir, 'manifest.webmanifest'));
  fs.cpSync(path.join(ROOT, 'icons'), path.join(dir, 'icons'), { recursive: true });
  return pathToFileURL(out).href;
}

/** launch() -> Browser (headless Chromium). */
async function launch() {
  const browser = await chromium.launch();
  browsers.push(browser);
  return browser;
}

const IGNORED_ERRORS = [/Manifest fetch|manifest\.webmanifest/i, /favicon/i];
const isIgnored = (text) => IGNORED_ERRORS.some((re) => re.test(text));

/**
 * openApp(browser, { url, viewport: 'mobile'|'desktop'|{width,height}, colorScheme: 'light'|'dark', hash })
 * -> { page, context, errors }. Waits for html[data-ready].
 */
async function openApp(browser, { url, viewport = 'mobile', colorScheme = 'light', hash = '', claude = false, seed, uid, features, persist } = {}) {
  const vp = typeof viewport === 'string' ? VIEWPORTS[viewport] : viewport;
  const context = await browser.newContext({
    viewport: vp, deviceScaleFactor: 1, locale: 'ar-EG', timezoneId: 'Africa/Cairo', colorScheme,
    hasTouch: vp.width < 640, isMobile: false, acceptDownloads: true,
  });
  contexts.push(context);
  if (claude) {
    const c = typeof claude === 'object' ? claude : {};
    const fakeOptions = { uid: uid || c.uid, seed: seed || c.seed, features: features || c.features, persist: persist === undefined ? c.persist : persist };
    await context.addInitScript((o) => { window.__FAKE_CLAUDE_OPTIONS__ = o; }, fakeOptions);
    await context.addInitScript({ path: FAKE_CLAUDE });
  }
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !isIgnored(m.text())) errors.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e && e.stack ? e.stack : e}`));
  page.on('requestfailed', (r) => { const u = r.url(); if (!isIgnored(u) && !/\.(woff2?|ttf)$/.test(u)) errors.push(`requestfailed: ${u}`); });
  await page.goto(url + (hash ? (hash.startsWith('#') ? hash : `#${hash}`) : ''), { waitUntil: 'load' });
  await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 15000 });
  return { page, context, errors };
}

/** Anything without Arabic letters is treated as a CSS selector; Arabic text is matched by visible label. */
const looksLikeSelector = (s) => !/[\u0600-\u06FF]/.test(s);

/** h(page, { shotsDir }) -> helper object (see the header of this file). */
function h(page, { shotsDir = SHOTS_DIR } = {}) {
  const self = {
    async settle(ms = 120) {
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (ms) await page.waitForTimeout(ms);
    },
    async waitView(id) {
      await page.waitForSelector(`main#main[data-view="${id}"]`, { state: 'attached', timeout: 10000 });
    },
    async goto(route, params, { wait = true } = {}) {
      const qs = new URLSearchParams(params || {}).toString();
      const hash = `#/${route}${qs ? `?${qs}` : ''}`;
      await page.evaluate((x) => { if (location.hash !== x) location.hash = x; }, hash);
      if (wait) await self.waitView(route);
      await self.settle(40);
    },
    async dispatch(action) {
      const res = await page.evaluate((a) => { try { window.__mizan.store.dispatch(a); return { ok: true }; } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; } }, action);
      if (!res.ok) throw new Error(`dispatch ${action.type} failed: ${res.error}`);
      await self.settle(40);
      return true;
    },
    async fake(method, ...args) {
      return page.evaluate(([m, a]) => {
        const f = window.__fakeClaude;
        if (!f) throw new Error('fake Claude is not active (open the app with claude: true)');
        const v = f[m];
        return typeof v === 'function' ? v.apply(f, a) : JSON.parse(JSON.stringify(v === undefined ? null : v));
      }, [method, args]);
    },
    claudeUid() { return 'fake-user-1'; },
    async hash() { return page.evaluate(() => location.hash); },
    async state() { return page.evaluate(() => JSON.parse(JSON.stringify(window.__mizan.store.getState()))); },
    async loadDemo() { await page.evaluate(() => window.__mizan.loadDemo()); await self.settle(60); },
    async reset() { await page.evaluate(() => window.__mizan.reset()); await self.settle(60); },
    async finishOnboarding() {
      await page.evaluate(() => window.__mizan.store.dispatch({ type: 'meta/update', patch: { onboarded: true } }));
      await self.settle(60);
    },
    async click(textOrSelector) {
      let loc;
      if (looksLikeSelector(textOrSelector)) loc = page.locator(textOrSelector);
      else {
        const t = textOrSelector;
        loc = page.getByRole('button', { name: t }).or(page.getByRole('link', { name: t })).or(page.getByRole('tab', { name: t })).or(page.getByRole('radio', { name: t })).or(page.getByText(t, { exact: true }));
      }
      await loc.filter({ visible: true }).first().click({ timeout: 8000 });
      await self.settle(60);
    },
    async fill(name, value) {
      const scope = (await self.modal().count()) ? self.modal() : page.locator('body');
      const sel = `[name="${name}"], [data-name="${name}"]`;
      const el = scope.locator(sel).filter({ visible: true }).first();
      await el.waitFor({ state: 'attached', timeout: 8000 });
      const info = await el.evaluate((n) => ({ tag: n.tagName.toLowerCase(), type: n.type || '', control: n.dataset ? n.dataset.control || '' : '' }));
      if (info.control === 'segmented' || info.control === 'chips') {
        await el.getByRole(info.control === 'segmented' ? 'radio' : 'radio', { name: String(value) }).or(el.getByText(String(value), { exact: true })).first().click();
      } else if (info.tag === 'select') {
        try { await el.selectOption({ value: String(value) }, { timeout: 1500 }); } catch { await el.selectOption({ label: String(value) }); }
      } else if (info.tag === 'input' && info.type === 'checkbox') {
        await el.setChecked(!!value);
      } else if (info.tag === 'input' || info.tag === 'textarea') {
        await el.fill(String(value));
      } else {
        // wrapper (amount/quantity/date/select control): find the inner control
        const inner = el.locator('input, select, textarea').first();
        const tag = await inner.evaluate((n) => n.tagName.toLowerCase());
        if (tag === 'select') {
          try { await inner.selectOption({ value: String(value) }, { timeout: 1500 }); } catch { await inner.selectOption({ label: String(value) }); }
        } else await inner.fill(String(value));
      }
      await self.settle(30);
    },
    async submit() {
      const scope = (await self.modal().count()) ? self.modal() : page.locator('body');
      await scope.locator('button[type="submit"]').filter({ visible: true }).first().click({ timeout: 8000 });
      await self.settle(80);
    },
    modal() { return page.locator('.modal').last(); },
    async closeModal() {
      const n = await page.locator('.modal').count();
      if (!n) return;
      await page.keyboard.press('Escape');
      // A modal whose fields were changed asks first ('تتجاهل اللي كتبته؟'): answer 'تجاهل' (discard).
      const outcome = await page.waitForFunction((c) => {
        const ask = Array.from(document.querySelectorAll('.modal-backdrop.is-open > .modal[role="alertdialog"]')).some((m) => m.textContent.includes('تتجاهل اللي كتبته؟'));
        if (ask) return 'ask';
        return document.querySelectorAll('.modal').length < c ? 'closed' : false;
      }, n, { timeout: 5000 }).then((r) => r.jsonValue());
      if (outcome === 'ask') {
        await self.modal().getByRole('button', { name: 'تجاهل', exact: true }).click({ timeout: 5000 });
        await page.waitForFunction((c) => document.querySelectorAll('.modal').length < c, n, { timeout: 5000 });
      }
    },
    async expectText(text, { timeout = 8000 } = {}) {
      try {
        await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });
      } catch {
        throw new Error(`expected page text not found: "${text}"`);
      }
    },
    async expectToast(text, { timeout = 8000 } = {}) {
      try {
        await page.locator('.toast', { hasText: text }).first().waitFor({ state: 'visible', timeout });
      } catch {
        throw new Error(`expected toast not found: "${text}"`);
      }
    },
    async mainText() { return page.locator('main#main').innerText(); },
    async shot(fileName, opts = {}) {
      const file = path.isAbsolute(fileName) ? fileName : path.join(shotsDir, fileName);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await page.screenshot({ path: file, fullPage: false, ...opts });
      return file;
    },
  };
  return self;
}

/** closeAll() -> closes contexts, browsers, servers, removes temp bundles. */
async function closeAll() {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  for (const b of browsers.splice(0)) await b.close().catch(() => {});
  for (const s of [...servers]) await s.close().catch(() => {});
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  if (legacyBrowser) legacyBrowser = null;
}

// ---- legacy helpers (gallery.cjs) -----------------------------------------------------------

let legacyBrowser = null;

async function openPage({ url, viewport = { width: 390, height: 844 }, theme = 'light', locale = 'ar-EG', colorScheme } = {}) {
  if (!legacyBrowser) legacyBrowser = await launch();
  const context = await legacyBrowser.newContext({
    viewport, deviceScaleFactor: 1, locale, timezoneId: 'Africa/Cairo',
    colorScheme: colorScheme || (theme === 'dark' ? 'dark' : 'light'),
    hasTouch: viewport.width < 640, isMobile: false,
  });
  if (theme === 'dark' || theme === 'light') {
    await context.addInitScript((t) => { try { localStorage.setItem('mizan-theme', t); } catch { /* ignore */ } }, theme);
  }
  contexts.push(context);
  const page = await context.newPage();
  page.consoleErrors = [];
  page.pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') page.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => page.pageErrors.push(String(e && e.stack ? e.stack : e)));
  page.on('requestfailed', (r) => page.consoleErrors.push(`requestfailed: ${r.url()}`));
  if (url) await page.goto(url, { waitUntil: 'load' });
  if (theme === 'dark' || theme === 'light') {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  }
  return page;
}

/** shot(page, name, opts) -> saves SHOTS_DIR/<name>.png */
async function shot(page, name, { fullPage = true, ...rest } = {}) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage, ...rest });
  return file;
}

const close = closeAll;
function errorsOf(page) { return [...(page.consoleErrors || []), ...(page.pageErrors || [])]; }

module.exports = { startServer, buildBundle, launch, openApp, h, closeAll, assert, VIEWPORTS, ROUTES, CLAUDE_ROUTES, SHOTS_DIR, SHOT_DIR, openPage, shot, close, errorsOf };
