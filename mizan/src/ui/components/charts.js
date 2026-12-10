// Pure-SVG charts. Scale to container width (viewBox + width 100%). Time axes run right-to-left
// (labels[0] = oldest is drawn on the right) to match RTL reading.
import { h, svg, domId } from '../dom.js';
import { icon } from '../icons.js';
import { money, pct } from '../format.js';

export const CHART_COLORS = ['#0f766e', '#d4a017', '#0ea5e9', '#8b5cf6', '#f97316', '#10b981', '#ec4899', '#64748b'];
const defaultFormat = (v) => money(v, { compact: true, currency: false });
const fullFormat = (v) => money(v, { decimals: 'auto' });

function emptyChart(message = 'لا توجد بيانات كافية بعد') {
  return h('div.chart.chart-empty', null, icon('chart', { size: 28 }), h('p', null, message));
}

function niceTicks(min, max, count = 4) {
  if (max === min) max = min + 1;
  const range = max - min;
  const rough = range / count;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function chartTitle(titleText, descText) {
  const tid = domId('ct'); const did = domId('cd');
  return { tid, did, nodes: [svg('title', { id: tid }, titleText), svg('desc', { id: did }, descText)] };
}

/** legend([{ label, color, value? }]) */
export function legend(items = []) {
  return h('ul.legend', null, items.map((it) => h('li.legend-item', null,
    h('span.legend-swatch', { style: { background: typeof it.color === 'string' ? it.color : undefined } }),
    h('span.legend-label', null, it.label),
    it.value !== undefined && it.value !== null ? h('span.legend-value', null, it.value) : null)));
}

/** donutChart({ data: [{ label, value, color }], size, thickness, centerLabel, centerValue, formatValue, showLegend, title }) */
export function donutChart({ data = [], size = 200, thickness = 26, centerLabel, centerValue, formatValue = fullFormat, showLegend = true, title = 'مخطط دائري', legendValues = 'pct' } = {}) {
  const items = data.map((d, i) => ({ ...d, color: d.color || CHART_COLORS[i % CHART_COLORS.length], value: Math.max(0, Number(d.value) || 0) }));
  const total = items.reduce((a, b) => a + b.value, 0);
  const r = (size - thickness) / 2;
  const cx = size / 2;
  const circ = 2 * Math.PI * r;
  const desc = total > 0 ? items.filter((d) => d.value > 0).map((d) => `${d.label}: ${formatValue(d.value)} (${pct((d.value / total) * 100, 0)})`).join('، ') : 'لا توجد بيانات';
  const t = chartTitle(title, desc);
  const parts = [...t.nodes];
  parts.push(svg('circle', { class: 'donut-track', cx, cy: cx, r, fill: 'none', 'stroke-width': thickness }));
  if (total > 0) {
    const shown = items.filter((d) => d.value > 0);
    const gap = shown.length > 1 ? Math.min(3, circ * 0.01) : 0;
    let acc = 0;
    shown.forEach((d) => {
      const len = (d.value / total) * circ;
      const seg = svg('circle', {
        cx, cy: cx, r, fill: 'none', 'stroke-width': thickness, class: 'donut-seg',
        'stroke-dasharray': `${Math.max(0.5, len - gap).toFixed(2)} ${(circ - Math.max(0.5, len - gap)).toFixed(2)}`,
        'stroke-dashoffset': (-acc).toFixed(2), transform: `rotate(-90 ${cx} ${cx})`, style: { stroke: d.color },
      }, svg('title', {}, `${d.label}: ${formatValue(d.value)}`));
      parts.push(seg);
      acc += len;
    });
  }
  const cv = total > 0 ? centerValue : null;
  const cl = total > 0 ? centerLabel : 'لا توجد بيانات';
  if (cv) parts.push(svg('text', { class: 'donut-center-value', x: cx, y: cx + (cl ? 2 : 7), 'text-anchor': 'middle' }, cv));
  if (cl) parts.push(svg('text', { class: 'donut-center-label', x: cx, y: cx + (cv ? 22 : 5), 'text-anchor': 'middle' }, cl));
  const chart = svg('svg', { class: 'chart-svg', viewBox: `0 0 ${size} ${size}`, width: '100%', role: 'img', 'aria-labelledby': `${t.tid} ${t.did}`, style: { 'max-width': `${size}px` } }, parts);
  const legendItems = items.filter((d) => d.value > 0 || total === 0).map((d) => ({
    label: d.label, color: d.color,
    value: total > 0 ? (legendValues === 'value' ? formatValue(d.value) : pct((d.value / total) * 100, 0)) : null,
  }));
  return h('div.chart.chart-donut', null, h('div.donut-wrap', null, chart), showLegend ? legend(legendItems) : null);
}

function xPositions(n, left, right) {
  // index 0 (oldest) at the right edge
  const step = (right - left) / n;
  return { step, x: (i) => right - (i + 0.5) * step };
}

// A month label ends with its year ("سبتمبر 2026", or with Arabic digits "سبتمبر ٢٠٢٦").
const YEAR_TAIL = /^(.*\S)\s+([0-9\u0660-\u0669\u06F0-\u06F9]{4})$/;
/** Estimated width of one label character at the 10px axis font, in viewBox units (Arabic letters and digits). */
const LABEL_CHAR_W = 6.2;
const LABEL_GAP = 8;
const LINE_H = 12;

/**
 * axisLabelPlan(labels, step) -> { items: [{ i, text, sub }], twoLines }: which x labels to draw so that they never run
 * into each other. Month labels drop their year, which goes on a second line (sub) under the first label drawn and
 * wherever the year changes. Then every n-th label is drawn, n from the widest label and the room per label (step),
 * counted from the newest label (the last one), so the latest month always has its label.
 */
export function axisLabelPlan(labels = [], step = 36) {
  const texts = labels.map((l) => (l === null || l === undefined ? '' : String(l)));
  const parts = texts.map((t) => YEAR_TAIL.exec(t));
  const monthly = texts.some((t) => t !== '') && texts.every((t, i) => t === '' || parts[i]);
  const main = texts.map((t, i) => (monthly && parts[i] ? parts[i][1] : t));
  const widest = Math.max(1, ...main.map((t) => t.length)) * LABEL_CHAR_W + LABEL_GAP;
  const every = Math.max(1, Math.ceil(widest / Math.max(1, step)));
  const last = texts.length - 1;
  const items = [];
  let prevYear = null;
  for (let i = 0; i <= last; i += 1) {
    if ((last - i) % every !== 0 || main[i] === '') continue;
    const year = monthly && parts[i] ? parts[i][2] : null;
    items.push({ i, text: main[i], sub: year && year !== prevYear ? year : null });
    if (year) prevYear = year;
  }
  return { items, twoLines: monthly };
}

/** The x labels of plan (axisLabelPlan) with their baseline at y; each one is kept inside the chart's width. */
function axisLabels(plan, x, y, width) {
  const nodes = [];
  for (const it of plan.items) {
    const half = (Math.max(it.text.length, it.sub ? it.sub.length : 0) * LABEL_CHAR_W) / 2;
    const cx = Math.min(width - half, Math.max(half, x(it.i)));
    nodes.push(svg('text', { class: 'chart-xlabel', x: cx, y, 'text-anchor': 'middle' }, it.text));
    if (it.sub) nodes.push(svg('text', { class: 'chart-xlabel chart-xlabel-year', x: cx, y: y + LINE_H, 'text-anchor': 'middle' }, it.sub));
  }
  return nodes;
}

/** barChart({ labels, series: [{ key, label, color, values }], height, stacked, formatValue, width, showLegend, title }) */
export function barChart({ labels = [], series = [], height = 220, stacked = false, formatValue = defaultFormat, width = 360, showLegend, title = 'مخطط أعمدة' } = {}) {
  const ser = series.map((s, i) => ({ ...s, color: s.color || CHART_COLORS[i % CHART_COLORS.length], values: labels.map((_, j) => Number(s.values && s.values[j]) || 0) }));
  const all = ser.flatMap((s) => s.values);
  if (!labels.length || !all.some((v) => v !== 0)) return emptyChart();
  const posTotals = labels.map((_, j) => (stacked ? ser.reduce((a, s) => a + Math.max(0, s.values[j]), 0) : Math.max(0, ...ser.map((s) => s.values[j]))));
  const negTotals = labels.map((_, j) => (stacked ? ser.reduce((a, s) => a + Math.min(0, s.values[j]), 0) : Math.min(0, ...ser.map((s) => s.values[j]))));
  const ticks = niceTicks(Math.min(0, ...negTotals), Math.max(0, ...posTotals));
  const lo = ticks[0]; const hi = ticks[ticks.length - 1];
  const padR = 44; const padL = 6;
  const left = padL; const right = width - padR;
  const { step, x } = xPositions(labels.length, left, right);
  const plan = axisLabelPlan(labels, step);
  const padT = 12; const padB = plan.twoLines ? 26 + LINE_H : 26;
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const groupW = Math.min(step * 0.7, 34);
  const barW = stacked ? groupW : Math.max(4, (groupW / ser.length) - 2);
  const t = chartTitle(title, labels.map((lb, j) => `${lb}: ${ser.map((s) => `${s.label} ${fullFormat(s.values[j])}`).join('، ')}`).join(' | '));
  const parts = [...t.nodes];
  ticks.forEach((tv) => {
    parts.push(svg('line', { class: tv === 0 ? 'chart-grid chart-zero' : 'chart-grid', x1: left, x2: right + 4, y1: y(tv), y2: y(tv) }));
    parts.push(svg('text', { class: 'chart-ylabel', x: right + 8, y: y(tv) + 3.5, 'text-anchor': 'end' }, formatValue(tv)));
  });
  labels.forEach((lb, j) => {
    const cx = x(j);
    let posAcc = 0; let negAcc = 0;
    ser.forEach((s, k) => {
      const v = s.values[j];
      if (!v) return;
      let y0; let y1; let bx;
      if (stacked) {
        if (v >= 0) { y0 = y(posAcc); y1 = y(posAcc + v); posAcc += v; } else { y0 = y(negAcc); y1 = y(negAcc + v); negAcc += v; }
        bx = cx - barW / 2;
      } else {
        y0 = y(0); y1 = y(v);
        bx = cx - groupW / 2 + (ser.length - 1 - k) * (barW + 2); // first series on the right in RTL
      }
      const top = Math.min(y0, y1); const hgt = Math.max(1, Math.abs(y0 - y1));
      parts.push(svg('rect', { class: 'chart-bar', x: bx, y: top, width: barW, height: hgt, rx: Math.min(4, barW / 2), style: { fill: s.color } },
        svg('title', {}, `${lb} - ${s.label}: ${fullFormat(v)}`)));
    });
  });
  parts.push(...axisLabels(plan, x, height - 8 - (plan.twoLines ? LINE_H : 0), width));
  const chart = svg('svg', { class: 'chart-svg', viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', 'aria-labelledby': `${t.tid} ${t.did}` }, parts);
  const showLg = showLegend === undefined ? ser.length > 1 : showLegend;
  return h('div.chart.chart-bar-wrap', null, chart, showLg ? legend(ser.map((s) => ({ label: s.label, color: s.color }))) : null);
}

function monotonePath(pts) {
  const n = pts.length;
  if (n < 2) return `M${pts[0].x},${pts[0].y}`;
  const dx = []; const m = []; const tg = [];
  for (let i = 0; i < n - 1; i++) { dx.push(pts[i + 1].x - pts[i].x); m.push((pts[i + 1].y - pts[i].y) / (dx[i] || 1e-9)); }
  tg.push(m[0]);
  for (let i = 1; i < n - 1; i++) tg.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  tg.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { tg[i] = 0; tg[i + 1] = 0; continue; }
    const a = tg[i] / m[i]; const b = tg[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); tg[i] = k * a * m[i]; tg[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const h3 = dx[i] / 3;
    d += ` C${(pts[i].x + h3).toFixed(2)},${(pts[i].y + tg[i] * h3).toFixed(2)} ${(pts[i + 1].x - h3).toFixed(2)},${(pts[i + 1].y - tg[i + 1] * h3).toFixed(2)} ${pts[i + 1].x.toFixed(2)},${pts[i + 1].y.toFixed(2)}`;
  }
  return d;
}

/** lineChart({ labels, values, height, color, formatValue, area, width, title }) */
export function lineChart({ labels = [], values = [], height = 200, color = '#0f766e', formatValue = defaultFormat, area = true, width = 360, title = 'مخطط خطي' } = {}) {
  const vals = labels.map((_, i) => Number(values[i]) || 0);
  if (!labels.length || !vals.some((v) => v !== 0)) return emptyChart();
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
  const lo = ticks[0]; const hi = ticks[ticks.length - 1];
  const padR = 44; const padL = 10;
  const left = padL; const right = width - padR;
  const { step, x } = xPositions(labels.length, left, right);
  const plan = axisLabelPlan(labels, step);
  const padT = 14; const padB = plan.twoLines ? 26 + LINE_H : 26;
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const pts = vals.map((v, i) => ({ x: x(i), y: y(v) }));
  // Path is drawn oldest -> newest, i.e. from the right edge towards the left.
  const d = monotonePath(pts);
  const gid = domId('lg');
  const t = chartTitle(title, labels.map((lb, i) => `${lb}: ${fullFormat(vals[i])}`).join('، '));
  const parts = [...t.nodes];
  parts.push(svg('defs', {}, svg('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 },
    svg('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.28 }), svg('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }))));
  ticks.forEach((tv) => {
    parts.push(svg('line', { class: tv === 0 ? 'chart-grid chart-zero' : 'chart-grid', x1: left, x2: right + 4, y1: y(tv), y2: y(tv) }));
    parts.push(svg('text', { class: 'chart-ylabel', x: right + 8, y: y(tv) + 3.5, 'text-anchor': 'end' }, formatValue(tv)));
  });
  if (area && pts.length > 1) {
    parts.push(svg('path', { class: 'chart-area', d: `${d} L${pts[pts.length - 1].x.toFixed(2)},${y(Math.max(lo, 0)).toFixed(2)} L${pts[0].x.toFixed(2)},${y(Math.max(lo, 0)).toFixed(2)} Z`, fill: `url(#${gid})` }));
  }
  parts.push(svg('path', { class: 'chart-line', d, fill: 'none', style: { stroke: color } }));
  pts.forEach((p, i) => {
    const last = i === pts.length - 1;
    if (last || pts.length <= 8) {
      parts.push(svg('circle', { class: last ? 'chart-dot chart-dot-last' : 'chart-dot', cx: p.x, cy: p.y, r: last ? 4.5 : 3, style: { stroke: color, fill: last ? color : '' } },
        svg('title', {}, `${labels[i]}: ${fullFormat(vals[i])}`)));
    }
  });
  parts.push(...axisLabels(plan, x, height - 8 - (plan.twoLines ? LINE_H : 0), width));
  const chart = svg('svg', { class: 'chart-svg', viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', 'aria-labelledby': `${t.tid} ${t.did}` }, parts);
  return h('div.chart.chart-line-wrap', null, chart);
}

/** sparkline({ values, width, height, color, area, label }) or sparkline([values], opts) */
export function sparkline(arg, opts = {}) {
  const o = Array.isArray(arg) ? { values: arg, ...opts } : (arg || {});
  const { values = [], width = 96, height = 32, color = '#0f766e', area = true, label = 'اتجاه' } = o;
  const vs = values.map((v) => Number(v) || 0);
  if (vs.length < 2 || vs.every((v) => v === vs[0])) {
    return svg('svg', { class: 'sparkline', viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': label },
      svg('line', { x1: 2, x2: width - 2, y1: height / 2, y2: height / 2, class: 'chart-grid' }));
  }
  const min = Math.min(...vs); const max = Math.max(...vs);
  const pad = 3;
  // oldest on the right
  const pts = vs.map((v, i) => ({ x: width - pad - (i / (vs.length - 1)) * (width - 2 * pad), y: pad + (1 - (v - min) / (max - min)) * (height - 2 * pad) }));
  const d = monotonePath(pts);
  const gid = domId('sp');
  const nodes = [svg('defs', {}, svg('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, svg('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.25 }), svg('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 })))];
  if (area) nodes.push(svg('path', { d: `${d} L${pts[pts.length - 1].x},${height} L${pts[0].x},${height} Z`, fill: `url(#${gid})` }));
  nodes.push(svg('path', { d, fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: color } }));
  return svg('svg', { class: 'sparkline', viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': label }, nodes);
}
