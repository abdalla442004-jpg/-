// The few kinds of Markdown an assistant writes, turned into elements. Its words
// go in as text only: no markup, no pictures, and links only to web pages.
import { h } from './lib.js';

const MARKS = /(`[^`\n]+`)|\*\*(?=\S)([^\n]+?)\*\*|(?<![\w*])\*(?=[^\s*])([^*\n]+?)\*(?![\w*])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/;

function inline(text) {
  const parts = [];
  let rest = text;
  for (let found = MARKS.exec(rest); found; found = MARKS.exec(rest)) {
    if (found.index) parts.push(rest.slice(0, found.index));
    const [whole, code, bold, soft, label, address] = found;
    if (code) parts.push(h('bdi', { class: 'code' }, code.slice(1, -1)));
    else if (bold) parts.push(h('strong', null, inline(bold)));
    else if (soft) parts.push(h('em', null, inline(soft)));
    else parts.push(h('a', { href: address, target: '_blank', rel: 'noopener noreferrer' }, label));
    rest = rest.slice(found.index + whole.length);
  }
  if (rest) parts.push(rest);
  return parts;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
const isRule = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || '') && line.includes('-');
const ITEM = /^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/;

// A name can hold the sign that parts the columns, and names are written first.
const fitted = (row, width) => (row.length > width ? [row.slice(0, row.length - width + 1).join(' | '), ...row.slice(row.length - width + 1)] : row);

function table(rows) {
  const [head, ...body] = rows.map(cells);
  return h('div', { class: 'scroller', tabindex: '0' }, h('table', null,
    h('thead', null, h('tr', null, head.map((cell) => h('th', { scope: 'col', dir: 'auto' }, inline(cell))))),
    h('tbody', null, body.map((row) => h('tr', null, head.map((_, index, { length }) => h('td', { dir: 'auto' }, inline(fitted(row, length)[index] || ''))))))));
}

// Lines of a list, where a deeper one belongs to the one before it.
function list(lines) {
  const root = { deep: -1, items: [] };
  const open = [root];
  for (const line of lines) {
    const found = ITEM.exec(line);
    if (!found) { const last = open[open.length - 1].last; if (last) last.text += `\n${line.trim()}`; continue; }
    const deep = found[1].replaceAll('\t', '  ').length;
    while (open.length > 1 && deep < open[open.length - 1].deep) open.pop();
    let level = open[open.length - 1];
    if (level === root || deep > level.deep + 1) {
      const inner = { deep, ordered: Boolean(found[2]), start: Number(found[2]) || 1, items: [] };
      (level.last || root).inner = [...((level.last || root).inner || []), inner];
      open.push(inner);
      level = inner;
    }
    level.last = { text: found[3] };
    level.items.push(level.last);
  }
  const build = (level) => h(level.ordered ? 'ol' : 'ul', { start: level.ordered && level.start > 1 ? level.start : undefined },
    level.items.map((item) => h('li', null, broken(item.text), (item.inner || []).map(build))));
  return (root.inner || []).map(build);
}

const broken = (text) => text.split('\n').flatMap((line, index) => [index ? h('br') : null, ...inline(line)]);

export function markdown(text) {
  const lines = text.replaceAll('\r', '').split('\n');
  const blocks = [];
  for (let at = 0; at < lines.length;) {
    const line = lines[at];
    const take = (test) => { const from = at; do at += 1; while (at < lines.length && test(lines[at])); return lines.slice(from, at); };
    if (!line.trim()) at += 1;
    else if (/^\s*```/.test(line)) {
      const [, ...inside] = take((next) => !/^\s*```/.test(next));
      at += 1;
      blocks.push(h('pre', { dir: 'auto' }, inside.join('\n')));
    } else if (/^\s*(\*\s*){3,}$|^\s*(-\s*){3,}$/.test(line)) { at += 1; blocks.push(h('hr')); }
    else if (/^\s*#{1,6}\s/.test(line)) { at += 1; blocks.push(h('h3', null, inline(line.replace(/^\s*#+\s*/, '').replace(/\s#+$/, '')))); }
    else if (line.includes('|') && isRule(lines[at + 1])) {
      const [head, , ...rows] = take((next) => next.includes('|') && next.trim());
      blocks.push(table([head, ...rows]));
    } else if (ITEM.test(line)) blocks.push(...list(take((next) => ITEM.test(next) || (/^\s{2,}\S/.test(next)))));
    else blocks.push(h('p', null, broken(take((next) => next.trim() && !ITEM.test(next) && !/^\s*(#{1,6}\s|```)/.test(next)).join('\n').replace(/^>\s?/gm, ''))));
  }
  return blocks;
}
