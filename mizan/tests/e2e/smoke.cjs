// Smoke test: every route, mobile + desktop, light + dark, with demo data and with an empty state.
// Usage: node tests/e2e/smoke.cjs [--built [--min]] [--claude] [--only <route>] [--quick]
//   --built   use a freshly built single-file bundle via file:// instead of dev.html over http
//   --min     with --built: the bundle is built with --min (the smaller one meant for publishing)
//   --claude  run in fake-Claude mode (tests/e2e/fakeClaude.js): db storage, the assistant route is visited too
//   --only    visit a single route
//   --quick   mobile + light only
// Screenshots: $SHOTS_DIR/smoke (default /tmp/claude-0/s/859148235283/scratchpad/shots/smoke).
const path = require('node:path');
const fs = require('node:fs');
const { startServer, buildBundle, launch, openApp, h, closeAll, ROUTES, CLAUDE_ROUTES } = require('./harness.cjs');

const args = process.argv.slice(2);
const built = args.includes('--built');
const quick = args.includes('--quick');
const claude = args.includes('--claude');
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
const SHOTS_NAME = claude ? 'smoke-claude' : 'smoke';
const SHOTS = process.env.SHOTS_DIR ? path.join(process.env.SHOTS_DIR, SHOTS_NAME) : `/tmp/claude-0/s/859148235283/scratchpad/shots/${SHOTS_NAME}`;
const BAD_TEXT = /(^|[^\p{L}\p{N}_])(undefined|NaN|null)([^\p{L}\p{N}_]|$)/u;
const NEG_ZERO = /[-−]‎?[0٠](?:[.,٫][0٠]+)?\s*(?:ج\.م|%)/;

const failures = [];
const fail = (ctx, msg) => failures.push(`[${ctx}] ${msg}`);

async function checkRoute(page, hh, errors, ctx, route, shotName) {
  const before = errors.length;
  try {
    await hh.goto(route);
    await hh.settle(200);
  } catch (e) {
    fail(ctx, `could not show route ${route}: ${e.message.split('\n')[0]}`);
    return;
  }
  const data = await page.evaluate(() => {
    const main = document.querySelector('main#main');
    const de = document.documentElement;
    const h1 = main ? Array.from(main.querySelectorAll('h1')).filter((e) => e.offsetParent !== null) : [];
    return {
      view: main && main.dataset.view,
      text: document.body.innerText,
      overflow: de.scrollWidth - window.innerWidth,
      h1: h1.length,
      boundary: !!(main && main.querySelector('.view-error')),
    };
  });
  const c = `${ctx} ${route}`;
  if (data.view !== route) fail(c, `main[data-view] is "${data.view}"`);
  const m = BAD_TEXT.exec(data.text);
  if (m) fail(c, `visible text contains "${m[2]}"`);
  if (NEG_ZERO.test(data.text)) fail(c, 'visible text contains a negative zero');
  if (data.overflow > 1) fail(c, `horizontal overflow ${data.overflow}px`);
  if (!data.h1) fail(c, 'missing h1');
  if (data.boundary) fail(c, 'view rendered the error boundary (.view-error)');
  for (const e of errors.slice(before)) fail(c, `error: ${e.split('\n')[0]}`);
  try {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${shotName}-${route}.png`), fullPage: true });
  } catch { /* screenshots are best effort */ }
}

(async () => {
  let server = null;
  let url;
  if (built) url = buildBundle({ min: args.includes('--min') });
  else { server = await startServer(); url = server.url('/dev.html'); }
  const browser = await launch();
  const routes = only ? [only] : (claude ? CLAUDE_ROUTES : ROUTES);
  const viewports = quick ? ['mobile'] : ['mobile', 'desktop'];
  const schemes = quick ? ['light'] : ['light', 'dark'];
  let visits = 0;
  try {
    for (const viewport of viewports) {
      for (const scheme of schemes) {
        const ctxName = `${viewport}/${scheme}`;
        const { page, errors } = await openApp(browser, { url, viewport, colorScheme: scheme, claude });
        const hh = h(page);
        const theme = await page.evaluate(() => document.documentElement.dataset.theme);
        if (theme !== scheme) fail(ctxName, `theme should follow colorScheme (got ${theme})`);
        // fresh state -> onboarding
        const view = await page.evaluate(() => document.querySelector('main#main').dataset.view);
        if (view !== 'onboarding') fail(ctxName, `fresh state should show onboarding, got ${view}`);
        const nav = await page.locator('.bottom-nav, .app-sidebar').count();
        if (nav) fail(ctxName, 'onboarding must not show the navigation');
        await page.screenshot({ path: path.join((fs.mkdirSync(SHOTS, { recursive: true }), SHOTS), `${viewport}-${scheme}-onboarding.png`), fullPage: true });
        // demo data
        await hh.loadDemo();
        for (const r of routes) { await checkRoute(page, hh, errors, `demo ${ctxName}`, r, `demo-${viewport}-${scheme}`); visits += 1; }
        // empty state
        await hh.reset();
        await hh.finishOnboarding();
        for (const r of routes) { await checkRoute(page, hh, errors, `empty ${ctxName}`, r, `empty-${viewport}-${scheme}`); visits += 1; }
        await page.context().close();
      }
    }
  } catch (e) {
    fail('smoke', `crashed: ${e.stack || e}`);
  } finally {
    await closeAll();
  }
  if (failures.length) {
    console.error(`smoke FAILED: ${failures.length} problem(s) in ${visits} visits\n  - ${failures.join('\n  - ')}`);
    process.exit(1);
  }
  console.log(`smoke OK: ${visits} route visits (${built ? 'built bundle' : 'dev.html'}${claude ? ', fake Claude' : ''}), screenshots in ${SHOTS}`);
})();
