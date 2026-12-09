// Runs every journey in tests/e2e/journeys/*.cjs against a freshly built bundle (file://), mobile viewport,
// each in a fresh browser context. Usage: node tests/e2e/run.cjs [--only <name>[,<name>]]
// Journey contract: see the header of tests/e2e/harness.cjs. Besides { page, h, errors, assert, shotsDir } a journey
// also receives { browser, url, openApp(opts) -> { page, context, errors, h } } to open more apps (e.g. openApp({ claude: true, seed })).
const fs = require('node:fs');
const path = require('node:path');
const { buildBundle, launch, openApp, h, assert, closeAll, SHOTS_DIR } = require('./harness.cjs');

const JOURNEYS_DIR = path.join(__dirname, 'journeys');
const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? String(args[onlyIdx + 1] || '').split(',').filter(Boolean) : null;

(async () => {
  let files = fs.readdirSync(JOURNEYS_DIR).filter((f) => f.endsWith('.cjs')).sort();
  if (only) files = files.filter((f) => only.includes(f.replace(/\.cjs$/, '')));
  if (!files.length) { console.error(`no journeys found${only ? ` for --only ${only.join(',')}` : ''}`); process.exit(1); }

  const url = buildBundle();
  const browser = await launch();
  const rows = [];
  for (const file of files) {
    const started = Date.now();
    let journey;
    let status = 'PASS';
    let detail = '';
    let ctx = null;
    try {
      journey = require(path.join(JOURNEYS_DIR, file));
      assert.equal(typeof journey.run, 'function', 'journey must export run()');
      const shotsDir = path.join(SHOTS_DIR, 'journeys', journey.name || file);
      fs.mkdirSync(shotsDir, { recursive: true });
      ctx = await openApp(browser, { url, viewport: 'mobile' });
      // Extra apps a journey opens (for example in fake-Claude mode) have their errors checked too.
      const extra = [];
      const openMore = async (o = {}) => {
        const app = await openApp(browser, { url, viewport: 'mobile', ...o });
        extra.push(app);
        return { ...app, h: h(app.page, { shotsDir }) };
      };
      await journey.run({ page: ctx.page, h: h(ctx.page, { shotsDir }), errors: ctx.errors, assert, shotsDir, browser, url, openApp: openMore });
      const all = [...ctx.errors, ...extra.flatMap((a) => a.errors)];
      if (all.length) { status = 'FAIL'; detail = `console/page errors:\n      ${all.map((e) => e.split('\n')[0]).join('\n      ')}`; }
    } catch (e) {
      status = 'FAIL';
      detail = String(e && e.stack ? e.stack.split('\n').slice(0, 12).join('\n      ') : e);
    } finally {
      if (ctx) await ctx.context.close().catch(() => {});
    }
    rows.push({ name: (journey && journey.name) || file.replace(/\.cjs$/, ''), status, ms: Date.now() - started, detail });
  }
  await closeAll();

  const w = Math.max(...rows.map((r) => r.name.length), 7);
  console.log(`${'journey'.padEnd(w)}  result  time`);
  for (const r of rows) console.log(`${r.name.padEnd(w)}  ${r.status}    ${(r.ms / 1000).toFixed(1)}s`);
  const bad = rows.filter((r) => r.status !== 'PASS');
  for (const r of bad) console.error(`\n${r.name}: ${r.detail}`);
  console.log(bad.length ? `\n${bad.length} of ${rows.length} journeys FAILED` : `\nall ${rows.length} journeys passed`);
  process.exit(bad.length ? 1 : 0);
})();
