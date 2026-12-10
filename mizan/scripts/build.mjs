#!/usr/bin/env node
// Zero-dependency bundler: inlines every ES module under src/ plus the CSS into ONE
// self-contained index.html that works offline and from file:// (double-click).
//
// Usage:  node scripts/build.mjs              -> writes index.html
//         node scripts/build.mjs --check      -> exits 1 if index.html is out of date
//         node scripts/build.mjs --out <file> -> writes the bundle elsewhere (e2e runs use a temp file)
//         node scripts/build.mjs --min --out <file> -> a smaller bundle for publishing (the Claude artifact): drops
//                                              comment-only lines, blank lines and indentation of the JS and CSS.
//                                              index.html itself stays the readable build that --check compares.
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
import { Script } from 'node:vm';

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

// ---- --min ---------------------------------------------------------------------------------------------------------
// Line based and conservative: a line that starts in plain code loses its indentation, and is dropped when it holds only
// a comment or nothing. A line that starts inside a template literal, a string or a comment that began on an earlier
// line is kept exactly. A small scanner follows strings, templates (with nested ${...}), regex literals and comments.

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const isWordChar = (c) => /[\w$\u0080-\uffff]/.test(c);

/** minifyJs(code) -> code without comment-only lines, blank lines and indentation (see above). */
export function minifyJs(code) {
  const out = [];
  const stack = []; // 'tpl' | depth of the `{` that opened a ${...}
  let depth = 0;
  let block = false; // inside /* */
  let quote = null; // inside a '...' or "..." continued with a backslash
  let prev = ''; // last significant token: a punctuator, a word, or '' at the start
  let dropping = false; // the open block comment began a line that was dropped: its other lines go as well
  for (const line of code.split('\n')) {
    const inTemplate = stack.length > 0 && stack[stack.length - 1] === 'tpl';
    const startedInBlock = block;
    const startedInQuote = quote !== null;
    const plain = !inTemplate && !block && !quote;
    const n = line.length;
    let i = 0;
    if (plain) while (i < n && (line[i] === ' ' || line[i] === '\t')) i += 1;
    const start = i;
    let codeAt = -1; // first character outside comments and whitespace
    let blockEnd = -1; // end of a block comment that began on an earlier line
    while (i < n) {
      const c = line[i];
      if (block) {
        const end = line.indexOf('*/', i);
        if (end < 0) { i = n; break; }
        block = false; i = end + 2;
        if (startedInBlock && blockEnd < 0) blockEnd = i;
        continue;
      }
      if (quote) {
        if (c === '\\') { i += 2; continue; }
        if (c === quote) { quote = null; prev = 'str'; }
        i += 1; continue;
      }
      if (stack.length && stack[stack.length - 1] === 'tpl') {
        if (codeAt < 0) codeAt = i;
        if (c === '\\') { i += 2; continue; }
        if (c === '`') { stack.pop(); prev = 'str'; i += 1; continue; }
        if (c === '$' && line[i + 1] === '{') { stack.push(depth); depth += 1; prev = '{'; i += 2; continue; }
        i += 1; continue;
      }
      if (c === ' ' || c === '\t' || c === '\r') { i += 1; continue; }
      if (c === '/' && line[i + 1] === '/') break;
      if (c === '/' && line[i + 1] === '*') { block = true; i += 2; continue; }
      if (codeAt < 0) codeAt = i;
      if (c === "'" || c === '"') { quote = c; i += 1; continue; }
      if (c === '`') { stack.push('tpl'); i += 1; continue; }
      if (c === '{') { depth += 1; prev = '{'; i += 1; continue; }
      if (c === '}') {
        depth -= 1;
        if (stack.length && stack[stack.length - 1] === depth) stack.pop(); // back inside the template
        prev = '}'; i += 1; continue;
      }
      if (c === '/') {
        if (prev === '' || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || REGEX_AFTER_WORD.has(prev)) {
          let j = i + 1;
          let cls = false;
          for (; j < n; j += 1) {
            const d = line[j];
            if (d === '\\') { j += 1; continue; }
            if (cls) { if (d === ']') cls = false; continue; }
            if (d === '[') { cls = true; continue; }
            if (d === '/') break;
          }
          if (j < n) { // a regex literal: skip it with its flags
            j += 1;
            while (j < n && /[a-z]/i.test(line[j])) j += 1;
            prev = 'regex'; i = j; continue;
          }
        }
        prev = '/'; i += 1; continue;
      }
      if (isWordChar(c)) {
        let j = i + 1;
        while (j < n && isWordChar(line[j])) j += 1;
        prev = line.slice(i, j); i = j; continue;
      }
      prev = c; i += 1;
    }
    if (quote && !line.endsWith('\\')) quote = null; // only a backslash continues a string on the next line
    if (inTemplate || startedInQuote) { out.push(line); continue; }
    if (startedInBlock) {
      if (!dropping) { out.push(line); continue; } // a comment that began after code: kept as it is
      if (codeAt < 0) { dropping = block; continue; } // still inside the dropped comment (or another one)
      dropping = false;
      out.push(line.slice(blockEnd).replace(/^[ \t]+/, ''));
      continue;
    }
    if (codeAt < 0) { dropping = block; continue; } // blank or comment only
    out.push(line.slice(start));
  }
  return out.join('\n');
}

/** minifyCss(css) -> css without comments, blank lines and indentation (strings are left alone). */
export function minifyCss(css) {
  let res = '';
  for (let i = 0; i < css.length;) {
    const c = css[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== '\n') j += css[j] === '\\' ? 2 : 1;
      res += css.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2; continue;
    }
    res += c; i += 1;
  }
  return res.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

function bundle(entryAbs, { min = false } = {}) {
  const mods = collect(entryAbs);
  const parts = ['(function () {', "'use strict';", 'const __m = Object.create(null);'];
  for (const m of mods) {
    const ret = m.exportsMap.map(([name, local]) => (name === local ? name : `${name}: ${local}`)).join(', ');
    parts.push(`// ---- ${rel(m.abs)}`);
    parts.push(`__m[${JSON.stringify(rel(m.abs))}] = (function () {`);
    parts.push(min ? minifyJs(m.code.trimEnd()) : m.code.trimEnd());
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

export function buildHtml({ min = false } = {}) {
  let html = read(TEMPLATE);
  html = html.replace(/<link\s+rel="stylesheet"\s+href="(\.\/[^"]+)"\s*\/?>/g, (_, href) => {
    const css = min ? minifyCss(inlineCss(resolve(ROOT, href))) : inlineCss(resolve(ROOT, href));
    return `<style>\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`;
  });
  let moduleCount = 0;
  html = html.replace(/<script\s+type="module"\s+src="(\.\/[^"]+)"\s*><\/script>/g, (_, src) => {
    const { js, count } = bundle(resolve(ROOT, src), { min });
    if (min) {
      try { new Script(js, { filename: 'bundle.min.js' }); } catch (e) { throw new BuildError(`--min produced invalid JavaScript (${e.message})`); }
    }
    moduleCount += count;
    return `<script>\n${scriptSafe(js)}\n</script>`;
  });
  if (!moduleCount) throw new BuildError('dev.html has no <script type="module" src="./..."> entry');
  html = html.replace(/<!DOCTYPE html>\n?/i, '<!DOCTYPE html>\n<!-- Generated by scripts/build.mjs from dev.html + src/. Do not edit by hand: edit src/ and run "node scripts/build.mjs". -->\n');
  return { html, moduleCount };
}

function main() {
  const check = process.argv.includes('--check');
  const min = process.argv.includes('--min');
  const outIdx = process.argv.indexOf('--out');
  const out = outIdx > 0 && process.argv[outIdx + 1] ? resolve(process.argv[outIdx + 1]) : OUT;
  try {
    if (min && (check || out === OUT)) throw new BuildError('--min needs --out <file> (index.html stays the readable build that --check compares)');
    const { html, moduleCount } = buildHtml({ min });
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
