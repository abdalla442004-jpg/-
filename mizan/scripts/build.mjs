#!/usr/bin/env node
// Zero-dependency bundler: inlines every ES module under src/ plus the CSS into ONE
// self-contained index.html that works offline and from file:// (double-click).
//
// Usage:  node scripts/build.mjs              -> writes index.html
//         node scripts/build.mjs --check      -> exits 1 if index.html is out of date
//         node scripts/build.mjs --out <file> -> writes the bundle elsewhere (e2e runs use a temp file)
//
// Supported module syntax (enforced, the build fails otherwise):
//   import { a, b as c } from './x.js';     import * as ns from './x.js';     import './x.js';
//   export function f() {} / export async function f() {} / export const x = ... / export class C {}
//   export { a, b as c };
// Not supported: export default, export let/var, export * / export {..} from, dynamic import(),
// bare package imports, import cycles, and the identifier __m.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = join(ROOT, 'dev.html');
const OUT = join(ROOT, 'index.html');

const IMPORT_RE = /^import\s+(?:(\{[^}]*\})|\*\s+as\s+([A-Za-z_$][\w$]*))\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const SIDE_IMPORT_RE = /^import\s+['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_DECL_RE = /^export\s+(?:async\s+function\s*\*?\s*([A-Za-z_$][\w$]*)|function\s*\*?\s*([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*))/gm;
const EXPORT_LIST_RE = /^export\s*\{([^}]*)\};?[ \t]*$/gm;

class BuildError extends Error {}

const rel = (abs) => relative(ROOT, abs).split(sep).join('/');

function read(abs) {
  if (!existsSync(abs)) throw new BuildError(`File not found: ${rel(abs)}`);
  return readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
}

function resolveSpec(fromAbs, spec, where) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    throw new BuildError(`${where}: only relative imports are supported (got "${spec}")`);
  }
  if (!spec.endsWith('.js')) throw new BuildError(`${where}: import paths must end with .js (got "${spec}")`);
  return resolve(dirname(fromAbs), spec);
}

function parseModule(abs) {
  const src = read(abs);
  const where = rel(abs);
  const forbidden = [
    [/^export\s+default\b/m, 'export default is not supported'],
    [/^export\s+(let|var)\b/m, 'export let/var is not supported (use const or a function)'],
    [/^export\s*\*/m, 'export * is not supported'],
    [/^export\s*\{[^}]*\}\s*from\b/m, 're-exports are not supported'],
    [/(^|[^.\w$])import\s*\(/m, 'dynamic import() is not supported'],
    [/\b__m\b/, 'the identifier __m is reserved by the bundler'],
  ];
  for (const [re, msg] of forbidden) if (re.test(src)) throw new BuildError(`${where}: ${msg}`);

  const deps = [];
  let code = src.replace(IMPORT_RE, (_, braces, ns, spec) => {
    const target = resolveSpec(abs, spec, where);
    deps.push(target);
    if (ns) return `const ${ns} = __m[${JSON.stringify(rel(target))}];`;
    const inner = braces.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => s.replace(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/, '$1: $2'));
    return `const { ${inner.join(', ')} } = __m[${JSON.stringify(rel(target))}];`;
  });
  code = code.replace(SIDE_IMPORT_RE, (_, spec) => {
    deps.push(resolveSpec(abs, spec, where));
    return '';
  });
  if (/^import\s/m.test(code)) throw new BuildError(`${where}: unsupported import statement form`);

  const exportsMap = []; // [exportedName, localName]
  code = code.replace(EXPORT_DECL_RE, (m, a, b, c, d) => {
    const name = a || b || c || d;
    exportsMap.push([name, name]);
    return m.replace(/^export\s+/, '');
  });
  code = code.replace(EXPORT_LIST_RE, (_, list) => {
    for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
      const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (!mm) throw new BuildError(`${where}: cannot parse export list entry "${part}"`);
      exportsMap.push([mm[2] || mm[1], mm[1]]);
    }
    return '';
  });
  if (/^export\s/m.test(code)) throw new BuildError(`${where}: unsupported export statement form`);
  const seen = new Set();
  for (const [name] of exportsMap) {
    if (seen.has(name)) throw new BuildError(`${where}: duplicate export "${name}"`);
    seen.add(name);
  }
  return { abs, deps, code, exportsMap };
}

function collect(entryAbs) {
  const modules = new Map();
  const order = [];
  const state = new Map(); // abs -> 'visiting' | 'done'
  const stack = [];
  function visit(abs) {
    const s = state.get(abs);
    if (s === 'done') return;
    if (s === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(abs)), abs].map(rel).join(' -> ');
      throw new BuildError(`Import cycle: ${cycle}`);
    }
    state.set(abs, 'visiting');
    stack.push(abs);
    const mod = parseModule(abs);
    modules.set(abs, mod);
    for (const dep of mod.deps) visit(dep);
    stack.pop();
    state.set(abs, 'done');
    order.push(abs);
  }
  visit(entryAbs);
  return order.map((abs) => modules.get(abs));
}

function bundle(entryAbs) {
  const mods = collect(entryAbs);
  const parts = ['(function () {', "'use strict';", 'const __m = Object.create(null);'];
  for (const m of mods) {
    const ret = m.exportsMap.map(([name, local]) => (name === local ? name : `${name}: ${local}`)).join(', ');
    parts.push(`// ---- ${rel(m.abs)}`);
    parts.push(`__m[${JSON.stringify(rel(m.abs))}] = (function () {`);
    parts.push(m.code.trimEnd());
    parts.push(`return { ${ret} };`);
    parts.push('})();');
  }
  parts.push('})();');
  return { js: parts.join('\n'), count: mods.length };
}

function inlineCss(abs, seen = new Set()) {
  if (seen.has(abs)) return '';
  seen.add(abs);
  const css = read(abs);
  return css.replace(/^@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;[ \t]*$/gm, (_, spec) => inlineCss(resolve(dirname(abs), spec), seen));
}

const scriptSafe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

export function buildHtml() {
  let html = read(TEMPLATE);
  html = html.replace(/<link\s+rel="stylesheet"\s+href="(\.\/[^"]+)"\s*\/?>/g, (_, href) => {
    const css = inlineCss(resolve(ROOT, href));
    return `<style>\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`;
  });
  let moduleCount = 0;
  html = html.replace(/<script\s+type="module"\s+src="(\.\/[^"]+)"\s*><\/script>/g, (_, src) => {
    const { js, count } = bundle(resolve(ROOT, src));
    moduleCount += count;
    return `<script>\n${scriptSafe(js)}\n</script>`;
  });
  if (!moduleCount) throw new BuildError('dev.html has no <script type="module" src="./..."> entry');
  html = html.replace(/<!DOCTYPE html>\n?/i, '<!DOCTYPE html>\n<!-- Generated by scripts/build.mjs from dev.html + src/. Do not edit by hand: edit src/ and run "node scripts/build.mjs". -->\n');
  return { html, moduleCount };
}

function main() {
  const check = process.argv.includes('--check');
  const outIdx = process.argv.indexOf('--out');
  const out = outIdx > 0 && process.argv[outIdx + 1] ? resolve(process.argv[outIdx + 1]) : OUT;
  try {
    const { html, moduleCount } = buildHtml();
    if (check) {
      const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
      if (current !== html) {
        console.error('index.html is out of date. Run: node scripts/build.mjs');
        process.exit(1);
      }
      console.log('index.html is up to date.');
      return;
    }
    writeFileSync(out, html);
    console.log(`Built ${out === OUT ? 'index.html' : out}: ${moduleCount} modules, ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB`);
  } catch (e) {
    if (e instanceof BuildError) {
      console.error(`Build failed: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
