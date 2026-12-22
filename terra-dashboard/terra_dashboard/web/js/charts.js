// Charts drawn as SVG. Each has a tooltip and the same numbers as a table.
import { h, s, icon, app, dayText, digits, shown, moneyText } from './lib.js';

const HEIGHT = 230, TOP = 12, BOTTOM = 26, LEFT = 46;

// Round steps for the axis. Things that are counted never get half a step.
function nice(low, high, whole, steps = 4) {
  if (low === high) { high = low + 1; }
  const raw = Math.max((high - low) / steps, whole ? 1 : 0);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = (whole && power < 10 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((size) => size * power).find((size) => size >= raw * 0.999999);
  const first = Math.floor(low / step) * step, ticks = [];
  for (let value = first; value < high + step * 0.999; value += step) ticks.push(Number(value.toFixed(10)));
  return ticks;
}

const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
function short(value) {
  const size = Math.abs(value);
  const text = size >= 1e6 ? `${digits(size / 1e6, 1)}M` : size >= 10000 ? `${digits(size / 1000, 1)}K` : plain.format(size);
  return (value < 0 ? '−' : '') + text;
}

// Which day labels fit under the axis: always the last, then evenly backwards.
function labelled(length, width) {
  const every = Math.max(1, Math.ceil(length / Math.max(2, Math.floor(width / 74))));
  return new Set(Array.from({ length }, (_, index) => index).filter((index) => (length - 1 - index) % every === 0));
}

const shortDay = (day) => dayText(day, { year: false });
// Today is still being counted, so its bar or point is always low.
const fullDay = (day) => `${dayText(day, { weekday: true })}${day === app.state.today ? ' (لحد دلوقتي)' : ''}`;

function tooltip(box) {
  const tip = h('div', { class: 'tip', hidden: true });
  box.append(tip);
  return {
    show(x, y, title, lines) {
      tip.replaceChildren(h('div', { class: 'tip-title' }, title), ...lines.map(([label, value, color]) => h('div', { class: 'tip-line' },
        color ? h('i', { style: { background: `var(${color})` } }) : null, h('span', null, label), h('b', null, value))));
      tip.hidden = false;
      const room = box.clientWidth, wide = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(x - wide / 2, 0), room - wide)}px`;
      tip.style.top = `${Math.max(y - tip.offsetHeight - 12, 0)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

// Wraps a chart with its title, legend, and the switch to a table.
export function figure(title, { note, legend, head, rows, actions }, draw) {
  const plot = h('div', { class: 'plot' });
  const grid = h('div', { class: 'plot-table', hidden: true });
  const flip = h('button', { type: 'button', class: 'btn ghost small', 'aria-pressed': 'false', onClick: () => {
    const open = grid.hidden;
    if (open && !grid.firstChild) {
      grid.append(h('div', { class: 'scroller' }, h('table', null, h('thead', null, h('tr', null, head.map((label, index) => h('th', { scope: 'col', class: index ? 'num' : '' }, label)))),
        h('tbody', null, rows().map((row) => h('tr', null, row.map((value, index) => h('td', { class: index ? 'num' : '' }, value))))))));
    }
    grid.hidden = !open;
    plot.hidden = open;
    flip.setAttribute('aria-pressed', String(open));
    flip.lastChild.textContent = open ? 'رسم' : 'جدول';
    if (!open) draw(plot);
  } }, icon('table', 15), h('span', null, 'جدول'));
  const node = h('figure', { class: 'chart' }, h('figcaption', null,
    h('div', null, h('h2', null, title), note ? h('p', { class: 'note' }, note) : null), h('div', { class: 'actions' }, actions, flip)),
  legend ? h('div', { class: 'legend' }, legend.map(([label, color, shape]) => h('span', null, h('i', { class: shape || 'box', style: { background: `var(${color})` } }), label))) : null,
  plot, grid);
  let width = 0;
  new ResizeObserver(() => {
    if (plot.clientWidth && plot.clientWidth !== width) { width = plot.clientWidth; draw(plot); }
  }).observe(plot);
  return node;
}

function frame(plot, low, high, days, height = HEIGHT, whole = false) {
  const width = Math.max(plot.clientWidth, 260);
  const ticks = nice(low, high, whole);
  const bottom = ticks[0], top = ticks[ticks.length - 1];
  const inner = width - LEFT - 6, tall = height - TOP - BOTTOM;
  const y = (value) => TOP + tall * (1 - (value - bottom) / (top - bottom));
  const x = (index) => LEFT + inner * (index + 0.5) / days.length;
  const marks = labelled(days.length, inner);
  const root = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'svg', direction: 'ltr' },
    ticks.map((tick) => [
      s('line', { x1: LEFT, x2: width - 6, y1: y(tick), y2: y(tick), class: tick === 0 ? 'base' : 'grid' }),
      s('text', { x: LEFT - 8, y: y(tick) + 4, class: 'tick', 'text-anchor': 'end' }, short(tick)),
    ]),
    days.map((day, index) => marks.has(index) ? s('text', { x: Math.min(Math.max(x(index), LEFT + 14), width - 30), y: height - 7, class: 'tick', 'text-anchor': 'middle', direction: 'rtl' }, shortDay(day)) : null));
  plot.replaceChildren(root);
  plot.style.height = `${height}px`;
  return { root, x, y, width, step: inner / days.length, height };
}

function hover(plot, view, length, enter, leave) {
  const area = s('rect', { x: LEFT, y: 0, width: view.width - LEFT, height: view.height, fill: 'transparent' });
  view.root.append(area);
  const at = (event) => Math.min(length - 1, Math.max(0, Math.floor((event.clientX - view.root.getBoundingClientRect().left - LEFT) / view.step)));
  area.addEventListener('pointermove', (event) => enter(at(event)));
  area.addEventListener('pointerleave', leave);
}

// A bar with its far end rounded and its foot flat on the baseline.
function bar(x, width, from, to, kind) {
  const up = to <= from, height = Math.abs(to - from), radius = Math.min(4, width / 2, height);
  const turn = up ? -radius : radius;
  return s('path', { class: kind, d: `M${x} ${from}V${to - turn}Q${x} ${to} ${x + radius} ${to}H${x + width - radius}Q${x + width} ${to} ${x + width} ${to - turn}V${from}Z` });
}

// Profit of each day: up in green, down in red.
export function profitDays(title, days, { note, lines } = {}) {
  const values = days.map((day) => shown(day.profit));
  return figure(title, {
    note, head: ['اليوم', 'المبيعات', 'التكلفة والعمولة', 'الإعلانات', 'المصروفات', 'الربح'],
    rows: () => [...days].reverse().map((day) => [dayText(day.day), moneyText(day.sales), moneyText(day.cost + day.fees), moneyText(day.ads), moneyText(day.fixed), moneyText(day.profit)]),
  }, (plot) => {
    const view = frame(plot, Math.min(0, ...values), Math.max(0, ...values), days.map((day) => day.day));
    const width = Math.max(2, Math.min(24, view.step - 2));
    const bars = values.map((value, index) => Math.abs(value) < 1e-9 ? null : bar(view.x(index) - width / 2, width, view.y(0), Math.abs(view.y(value) - view.y(0)) < 1.5 ? view.y(0) - Math.sign(value) * 1.5 : view.y(value), value < 0 ? 'mark loss' : 'mark win'));
    view.root.append(...bars.filter(Boolean));
    const tip = tooltip(plot);
    hover(plot, view, days.length, (index) => {
      bars.forEach((node, place) => node?.classList.toggle('dim', place !== index));
      const day = days[index];
      tip.show(view.x(index), Math.min(view.y(values[index]), view.y(0)), fullDay(day.day), lines(day));
    }, () => { bars.forEach((node) => node?.classList.remove('dim')); tip.hide(); });
  });
}

// One or two lines sharing one axis: money, or with `whole` things counted.
export function lineDays(title, days, series, { note, height, whole, actions } = {}) {
  const format = whole ? (value) => digits(value, 0) : moneyText;
  const convert = whole ? (value) => value : shown;
  return figure(title, {
    note, actions, legend: series.length > 1 ? series.map((item) => [item.name, item.color, 'line']) : null,
    head: ['اليوم', ...series.map((item) => item.name)],
    rows: () => [...days].reverse().map((day) => [dayText(day.day), ...series.map((item) => format(item.value(day)))]),
  }, (plot) => {
    const values = series.map((item) => days.map((day) => convert(item.value(day))));
    const view = frame(plot, 0, Math.max(1, ...values.flat()), days.map((day) => day.day), height, whole);
    values.forEach((line, index) => {
      const points = line.map((value, place) => `${view.x(place).toFixed(1)} ${view.y(value).toFixed(1)}`);
      if (series.length === 1 && days.length > 1) {
        view.root.append(s('path', { d: `M${view.x(0)} ${view.y(0)}L${points.join('L')}L${view.x(days.length - 1)} ${view.y(0)}Z`, class: 'wash', style: { fill: `var(${series[index].color})` } }));
      }
      view.root.append(days.length > 1
        ? s('path', { d: `M${points.join('L')}`, class: 'line', style: { stroke: `var(${series[index].color})` } })
        : s('circle', { cx: view.x(0), cy: view.y(line[0]), r: 5, class: 'dot', style: { fill: `var(${series[index].color})` } }));
    });
    const cross = s('line', { y1: TOP, y2: view.height - BOTTOM, class: 'cross', visibility: 'hidden' });
    const dots = series.map((item) => s('circle', { r: 5, class: 'dot', visibility: 'hidden', style: { fill: `var(${item.color})` } }));
    view.root.append(cross, ...dots);
    const tip = tooltip(plot);
    const set = (node, attributes) => { for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value); };
    hover(plot, view, days.length, (index) => {
      set(cross, { x1: view.x(index), x2: view.x(index), visibility: 'visible' });
      dots.forEach((dot, place) => set(dot, { cx: view.x(index), cy: view.y(values[place][index]), visibility: 'visible' }));
      tip.show(view.x(index), Math.min(...values.map((line) => view.y(line[index]))), fullDay(days[index].day),
        series.map((item) => [item.name, format(item.value(days[index])), item.color]));
    }, () => { [cross, ...dots].forEach((node) => node.setAttribute('visibility', 'hidden')); tip.hide(); });
  });
}

// Totals of a few months, one bar each with its number on top.
export function monthBars(title, months, { note, name, value, current, lines, head, rows }) {
  return figure(title, { note, head, rows }, (plot) => {
    const values = months.map((month) => shown(value(month)));
    const height = 210, width = Math.max(plot.clientWidth, 260), top = Math.max(1, ...values), step = width / months.length;
    const y = (amount) => 26 + (height - 26 - BOTTOM) * (1 - amount / top);
    const thick = Math.min(24, step * 0.5);
    const at = (index) => step * (index + 0.5);
    const root = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'svg', direction: 'ltr' },
      s('line', { x1: 0, x2: width, y1: y(0), y2: y(0), class: 'base' }));
    const bars = months.map((month, index) => values[index] > 0 ? bar(at(index) - thick / 2, thick, y(0), Math.min(y(values[index]), y(0) - 2), `mark sales${current(month) ? '' : ' soft'}`) : null);
    root.append(...bars.filter(Boolean), ...months.flatMap((month, index) => [
      values[index] > 0 ? s('text', { x: at(index), y: y(values[index]) - 8, class: 'value', 'text-anchor': 'middle' }, step < 60 ? short(Math.round(values[index])) : digits(values[index], values[index] >= 100 ? 0 : undefined)) : null,
      s('text', { x: at(index), y: height - 7, class: `tick${current(month) ? ' strong' : ''}`, 'text-anchor': 'middle', direction: 'rtl' }, name(month)),
    ]).filter(Boolean));
    plot.replaceChildren(root);
    plot.style.height = `${height}px`;
    const tip = tooltip(plot);
    months.forEach((month, index) => {
      const area = s('rect', { x: step * index, y: 0, width: step, height, fill: 'transparent' });
      area.addEventListener('pointerenter', () => tip.show(at(index), y(values[index]) - 14, name(month), lines(month)));
      area.addEventListener('pointerleave', () => tip.hide());
      root.append(area);
    });
  });
}

// Bars that grow to either side of zero, for ranking what wins and what loses.
export function ranked(items, { value, label, cell, onPick }) {
  const most = Math.max(1, ...items.map((item) => Math.abs(value(item))));
  const both = items.some((item) => value(item) < 0) && items.some((item) => value(item) > 0);
  return h('ul', { class: `ranked${both ? ' both' : ''}` }, items.map((item) => {
    const amount = value(item), size = `${Math.max(1.5, Math.abs(amount) / most * 100)}%`;
    return h('li', null, h('button', { type: 'button', onClick: () => onPick(item) },
      h('span', { class: 'ranked-name' }, label(item)),
      h('span', { class: 'ranked-track' }, h('i', { class: amount < 0 ? 'loss' : 'win', style: { '--size': size } })),
      h('span', { class: 'ranked-value' }, cell(item))));
  }));
}

// One bar for one whole. Parts too thin for their number keep it in the list below.
export function splitBar(parts, { label }) {
  const total = parts.reduce((sum, part) => sum + part.size, 0) || 1;
  return h('div', { class: 'split', role: 'img', 'aria-label': label }, parts.filter((part) => part.size > 0).map((part) => h('i', {
    class: `${part.key}${part.aside ? ' aside' : ''}`, style: { 'flex-grow': String(part.size / total), background: `var(${part.color})` }, title: `${part.name}: ${part.text}`,
  }, part.size / total > 0.055 ? h('b', { dir: 'ltr' }, part.text) : null)));
}
