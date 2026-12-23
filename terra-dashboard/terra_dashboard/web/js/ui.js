// The pieces the pages are built from.
import { h, icon, money, percentText, app, period, PRESETS, keep, dayText, rangeText, UNITS } from './lib.js';

export function button(label, { kind = 'plain', name, onClick, title, type = 'button', disabled, small } = {}) {
  return h('button', { type, class: `btn ${kind}${small ? ' small' : ''}`, onClick, title, disabled, 'aria-label': label ? undefined : title },
    name ? icon(name, small ? 15 : 17) : null, label ? h('span', null, label) : null);
}

// Runs something slow from a button: blocks a second press and shows trouble.
export async function busy(node, work) {
  if (node.disabled) return undefined;
  node.disabled = true;
  node.classList.add('busy');
  try {
    return await work();
  } catch (error) {
    toast(error.message, 'bad');
    return undefined;
  } finally {
    node.disabled = false;
    node.classList.remove('busy');
  }
}

export function toast(text, kind = 'ok') {
  const node = h('div', { class: `toast ${kind}` }, icon(kind === 'bad' ? 'triangle-alert' : 'circle-check', 18), h('span', null, text));
  document.getElementById('toasts').append(node);
  setTimeout(() => node.classList.add('leaving'), kind === 'bad' ? 7000 : 3500);
  setTimeout(() => node.remove(), kind === 'bad' ? 7400 : 3900);
}

const STATES = {
  win: ['trending-up', 'كسبانة', 'good', 'كسبان'], loss: ['trending-down', 'خسرانة', 'bad', 'خسران'], even: ['circle-minus', 'متعادلة', 'calm', 'متعادل'],
  waste: ['octagon-alert', 'من غير مبيعات', 'bad'], early: ['hourglass', 'لسه بدري', 'calm'], idle: ['circle-minus', 'مصرفتش', 'faint', 'مصرفش'],
  unknown: ['circle-help', 'مش معروف', 'calm'],
};
// Said of a campaign, or of a single ad.
export function result(item, ad = false) {
  const [name, label, kind, ofAd = label] = STATES[item.state] || STATES.unknown;
  return h('span', { class: `pill ${kind}` }, icon(name, 15), ad ? ofAd : label);
}

export function tag(label, kind = 'calm', name) {
  return h('span', { class: `pill ${kind}` }, name ? icon(name, 15) : null, label);
}

export const PLATFORM = { tiktok: 'تيك توك', google: 'جوجل' };
export const platform = (key) => h('span', { class: `platform ${key}` }, PLATFORM[key] || key);

// The change from the earlier period. `good` says which direction is welcome.
export function delta(now, old, good = 'up') {
  if (now === null || now === undefined || old === null || old === undefined || !old) return null;
  const change = now / old - 1;
  if (!Number.isFinite(change)) return null;
  if (Math.abs(change) < 0.005) return h('span', { class: 'delta' }, 'زي ما هو');
  const up = change > 0;
  const kind = good === 'none' ? '' : up === (good === 'up') ? 'good' : 'bad';
  const size = Math.abs(change) > 9.99 ? 'أكتر من 10 أضعاف' : percentText(Math.abs(change));
  return h('span', { class: `delta ${kind}` }, icon(up ? 'trending-up' : 'trending-down', 14), h('span', null, `${up ? 'زاد' : 'قل'} ${size}`));
}

// `before` holds both sides of the comparison. While the only day is still
// running, the earlier number is shown without judging it.
// An earlier number of null is one the dashboard does not have.
export const versus = (before, now, old, good, show) => (old === null || !before.running ? delta(now, old, good) : h('span', { class: 'delta' }, 'إمبارح كله ', show(old ?? 0)));

export function tile(label, value, { below, note } = {}) {
  return h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value),
    below ? h('div', { class: 'tile-below' }, below) : null, note ? h('div', { class: 'tile-note' }, note) : null);
}

export function section(title, { note, actions, id } = {}, ...content) {
  return h('section', { class: 'block', id },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, title), note ? h('p', { class: 'note' }, note) : null),
      actions ? h('div', { class: 'actions' }, actions) : null),
    ...content);
}

export function empty(title, text, action) {
  return h('div', { class: 'empty' }, h('strong', null, title), text ? h('p', null, text) : null, action);
}

export function notice(kind, text, action) {
  const name = { bad: 'octagon-alert', warn: 'triangle-alert', good: 'circle-check' }[kind] || 'info';
  return h('div', { class: `notice ${kind}` }, icon(name, 18), h('div', null, text), action);
}

export function segmented(options, chosen, onChange, label) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([key, text]) => h('button', {
    type: 'button', 'aria-pressed': String(key === chosen), onClick: () => key !== chosen && onChange(key),
  }, text)));
}

export function field(label, input, { hint, wide } = {}) {
  return h('label', { class: `field${wide ? ' wide' : ''}` }, h('span', { class: 'field-label' }, label), input, hint ? h('small', null, hint) : null);
}
export const input = (props) => h('input', { type: 'text', autocomplete: 'off', ...props });
// Amounts are typed left to right and accept Arabic digits.
export const amountInput = (props) => input({ inputmode: 'decimal', dir: 'ltr', class: 'amount', ...props });
export function select(options, chosen, props) {
  return h('select', props, options.map(([key, text]) => h('option', { value: key, selected: String(key) === String(chosen) }, text)));
}
export const currencySelect = (chosen, props) => select(Object.entries(UNITS), chosen, { 'aria-label': 'العملة', ...props });

// ------------------------------------------------------------ dialogs

export function dialog(title, content, { wide, onClose } = {}) {
  const node = h('dialog', { class: wide ? 'wide' : null, 'aria-label': title });
  const close = () => node.close();
  node.append(h('div', { class: 'dialog-head' }, h('h2', { dir: 'auto' }, title), button('', { name: 'x', kind: 'ghost', title: 'إقفال', onClick: close })),
    h('div', { class: 'dialog-body' }, content));
  node.addEventListener('close', () => { node.remove(); onClose?.(); });
  node.addEventListener('mousedown', (event) => { if (event.target === node) close(); });
  document.body.append(node);
  node.showModal();
  return { node, close, body: node.querySelector('.dialog-body') };
}

export function confirmBox(title, text, label, { danger } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const box = dialog(title, [
      h('p', null, text),
      h('div', { class: 'dialog-actions' },
        button(label, { kind: danger ? 'danger' : 'primary', onClick: () => { answer = true; box.close(); } }),
        button('سيبها زي ما هي', { onClick: () => box.close() })),
    ], { onClose: () => resolve(answer) });
  });
}

// ------------------------------------------------------------ tables

// columns: { key, label, group, value(row), cell(row), align, sort, width, hint }
export function table(columns, rows, { sort, onRow, rowClass, caption, foot, limit, emptyText = 'مفيش بيانات في الفترة دي.' } = {}) {
  let [by, direction] = sort || [null, -1];
  let open = false;
  const groups = columns.some((column) => column.group);
  const body = h('tbody');
  const more = h('div', { class: 'more' });
  const heads = columns.map((column) => {
    const inside = column.value
      ? h('button', { type: 'button', class: 'sorter', title: column.hint, onClick: () => { direction = by === column.key ? -direction : -1; by = column.key; draw(); } }, column.label)
      : h('span', { title: column.hint }, column.label);
    return h('th', { scope: 'col', class: `${column.align || ''} ${column.edge ? 'edge' : ''}`, dataset: { key: column.key || '' } }, inside);
  });
  function draw() {
    const chosen = columns.find((column) => column.key === by);
    const ordered = chosen ? [...rows].sort((first, second) => {
      const [a, b] = [chosen.value(first), chosen.value(second)];
      if (a === b) return 0;
      if (a === null || a === undefined) return 1;
      if (b === null || b === undefined) return -1;
      return (typeof a === 'string' ? a.localeCompare(b, 'ar') : a - b) * direction;
    }) : rows;
    heads.forEach((node) => {
      const mine = node.dataset.key === by;
      node.setAttribute('aria-sort', mine ? (direction < 0 ? 'descending' : 'ascending') : 'none');
    });
    const visible = limit && !open ? ordered.slice(0, limit) : ordered;
    body.replaceChildren(...visible.map((row) => {
      const line = h('tr', { class: [onRow ? 'clickable' : '', rowClass?.(row) || ''].join(' ') },
        columns.map((column) => h('td', { class: `${column.align || ''} ${column.edge ? 'edge' : ''}` }, column.cell(row))));
      if (onRow) line.addEventListener('click', (event) => { if (!event.target.closest('button, a, input, select, label')) onRow(row); });
      return line;
    }));
    if (!rows.length) body.append(h('tr', null, h('td', { colspan: columns.length, class: 'nothing' }, emptyText)));
    more.replaceChildren(...(limit && rows.length > limit
      ? [button(open ? 'اعرض أقل' : `اعرض الكل (${rows.length})`, { kind: 'ghost', small: true, onClick: () => { open = !open; draw(); } })] : []));
  }
  const top = [];
  if (groups) {
    const row = h('tr', { class: 'groups' });
    for (let index = 0; index < columns.length;) {
      const name = columns[index].group || '';
      let span = 1;
      while (index + span < columns.length && (columns[index + span].group || '') === name) span += 1;
      row.append(h('th', { colspan: span, scope: 'colgroup', class: `${name ? 'named' : ''} ${columns[index].edge ? 'edge' : ''}` }, name));
      index += span;
    }
    top.push(row);
  }
  draw();
  return h('div', { class: 'table-box' }, h('div', { class: 'scroller', tabindex: '0', role: 'region', 'aria-label': caption },
    h('table', null, caption ? h('caption', null, caption) : null, h('thead', null, ...top, h('tr', null, heads)), body,
      foot ? h('tfoot', null, foot) : null)), more);
}

// ------------------------------------------------------------ period and pages

export function periodPicker(onChange) {
  const chosen = app.period.preset;
  const now = period();
  const from = h('input', { type: 'date', value: now.from, max: app.state.today, 'aria-label': 'من يوم' });
  const to = h('input', { type: 'date', value: now.to, max: app.state.today, 'aria-label': 'لحد يوم' });
  const pick = (value) => { app.period = value; keep('period', value); onChange(); };
  const dates = h('form', { class: 'dates', hidden: chosen !== 'custom', onSubmit: (event) => {
    event.preventDefault();
    if (from.value && to.value) pick({ preset: 'custom', from: from.value < to.value ? from.value : to.value, to: from.value < to.value ? to.value : from.value });
  } }, h('span', null, 'من'), from, h('span', null, 'لحد'), to, button('اعرض', { type: 'submit', small: true }));
  const list = select([...PRESETS, ['custom', 'فترة تانية…']], chosen, { 'aria-label': 'الفترة', class: 'period', onChange: (event) => {
    if (event.target.value === 'custom') { dates.hidden = false; from.focus(); } else pick({ preset: event.target.value });
  } });
  return h('div', { class: 'period-box' }, dates, h('span', { class: 'select-box' }, icon('calendar', 16), list));
}

export const against = (before) => (before.running ? 'اليوم لسه مخلصش، فرقم إمبارح مكتوب جنبه من غير حكم.'
  : `مقارنة ${before.from === before.to ? `بيوم ${dayText(before.from)}` : `بالفترة ${rangeText(before.from, before.to)}`}${before.until ? '، من غير النهارده لأن اليوم لسه مخلصش' : ''}`);
// `calm` colours only a loss: a long column of green says nothing.
export const signed = (value, { calm, ...options } = {}) => h('span', { class: value < 0 ? 'negative' : value > 0 && !calm ? 'positive' : '' }, money(value, { always: !calm, ...options }));
