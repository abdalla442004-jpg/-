// Small helpers shared by every page: building elements, calling the local
// server, and writing numbers and dates the way the owner reads them.
import { ICONS } from './icons.js';

const SVG = 'http://www.w3.org/2000/svg';
const KEY = document.querySelector('meta[name="terra-key"]').content;
export const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WEEKDAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

// Text always goes in as text, never as markup: campaign and product names come
// from outside.
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  fill(node, props, children);
  return node;
}

export function s(tag, props, ...children) {
  const node = document.createElementNS(SVG, tag);
  fill(node, props, children);
  return node;
}

function fill(node, props, children) {
  for (const [name, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === 'style') for (const [key, item] of Object.entries(value)) node.style.setProperty(key, item);
    else if (name === 'value' && 'value' in node) node.value = value;
    else if (name === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((item) => item !== null && item !== undefined && item !== false));
}

export function icon(name, size = 18) {
  return s('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon',
  }, (ICONS[name] || []).map(([tag, attributes]) => s(tag, attributes)));
}

// ------------------------------------------------------------ server

export class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function call(method, path, options = {}) {
  let answer;
  try {
    answer = await fetch(`/api/${path}`, { method, cache: 'no-store', ...options, headers: { 'X-Terra-Key': KEY, ...options.headers } });
  } catch {
    throw new ApiError('اللوحة مقفولة على الجهاز. افتحها من أيقونة سطح المكتب وحدّث الصفحة.', 'closed');
  }
  let content = {};
  try { content = await answer.json(); } catch { /* handled below */ }
  if (answer.ok) return content;
  // After a restart the page still holds the old key: a reload brings the new one.
  if (answer.status === 403 && content.error?.code === 'refused') location.reload();
  throw new ApiError(content.error?.message || 'حصلت مشكلة. حدّث الصفحة وجرّب تاني.', content.error?.code);
}

export const get = (path, query) => call('GET', path + (query ? `?${new URLSearchParams(query)}` : ''));
// Whatever was saved may change the setup steps, so the state is read again
// before the next page is drawn.
export async function post(path, body = {}) {
  const answer = await call('POST', path, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  app.stale = true;
  return answer;
}
export const upload = (path, file) => call('POST', path, { body: file });

export async function getFile(path) {
  const answer = await fetch(`/api/${path}`, { headers: { 'X-Terra-Key': KEY } });
  if (!answer.ok) throw new ApiError('الملف مش موجود. اعمله تاني.', 'gone');
  return answer.blob();
}

// ------------------------------------------------------------ what the owner picked

export const kept = (name, usual) => { try { return JSON.parse(localStorage.getItem(`terra:${name}`)) ?? usual; } catch { return usual; } };
export const keep = (name, value) => { try { localStorage.setItem(`terra:${name}`, JSON.stringify(value)); } catch { /* private window */ } };

export const app = {
  state: null,
  stale: false,
  here: new Set(),  // waiting changes the page itself already shows
  period: { preset: '30', ...kept('period', {}) },
  currency: kept('currency', 'SAR'),
  theme: kept('theme', ''),
};

// ------------------------------------------------------------ numbers

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fine = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const one = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const UNITS = { SAR: 'ريال', EGP: 'جنيه', USD: 'دولار' };

export function digits(value, places) {
  const size = Math.abs(value);
  if (places === 0) return whole.format(size);
  if (places === 1) return one.format(size);
  if (places === 2) return fine.format(size);
  return size >= 1000 || (Number.isInteger(value) && size >= 100) ? whole.format(size) : fine.format(size).replace(/\.00$/, '');
}

export function rate() {
  return app.currency === 'SAR' ? 1 : app.state?.rates?.[app.currency]?.per_sar || null;
}

// Riyals turned into the currency on display.
export function shown(value) { return value * (rate() || 1); }
export function unit() { return UNITS[rate() ? app.currency : 'SAR']; }

function sign(value, always) { return value < 0 ? '−' : always && value > 0 ? '+' : ''; }

export function moneyText(value, { places, always = false, currency } = {}) {
  if (value === null || value === undefined) return '—';
  const amount = currency ? value : shown(value);
  const text = digits(amount, places);
  const zero = !/[1-9]/.test(text);
  return `\u2066${zero ? '' : sign(amount, always)}${text}\u2069 ${currency ? UNITS[currency] || currency : unit()}`;
}

// Sentences from the server carry marked riyal amounts, written here in the
// currency on display.
export const told = (text) => text.replace(/\ue000([\d.]+)\ue001/g, (_, amount) => moneyText(Number(amount), { places: shown(Number(amount)) >= 100 ? 0 : undefined }));

// A number kept together and in its own direction, with its unit lighter.
export function money(value, options = {}) {
  if (value === null || value === undefined) return h('span', { class: 'none' }, '—');
  const amount = options.currency ? value : shown(value);
  const text = digits(amount, options.places);
  const zero = !/[1-9]/.test(text);
  return h('span', { class: 'money' },
    h('bdi', { dir: 'ltr' }, (zero ? '' : sign(amount, options.always)) + text),
    options.bare ? null : h('small', null, ` ${options.currency ? UNITS[options.currency] || options.currency : unit()}`));
}

export function count(value, places = 0) {
  if (value === null || value === undefined) return h('span', { class: 'none' }, '—');
  return h('bdi', { dir: 'ltr', class: 'count' }, sign(value) + digits(value, places));
}

export function percentText(value, places = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const size = Math.abs(value * 100);
  const text = size > 0 && size < 1 && places === 0 ? one.format(size) : (places ? one : whole).format(size);
  return `\u2066${sign(value)}${text}%\u2069`;
}
export const percent = (value, places) => h('bdi', { dir: 'ltr', class: 'count' }, percentText(value, places).replace(/[\u2066\u2069]/g, ''));

export function times(value) {
  if (value === null || value === undefined) return h('span', { class: 'none' }, '—');
  return h('bdi', { dir: 'ltr', class: 'count' }, value >= 10 ? digits(value, 1) : fine.format(value));
}

// منتج، منتجين، 3 منتجات، 11 منتج
export function counted(number, single, two, few, many) {
  if (number === 1) return single;
  if (number === 2) return two;
  const rest = number % 100;
  return `${whole.format(number)} ${rest >= 3 && rest <= 10 ? few : many}`;
}

// ------------------------------------------------------------ dates

export const toDate = (day) => new Date(`${day}T00:00:00Z`);
export const toDay = (date) => date.toISOString().slice(0, 10);
export const addDays = (day, number) => { const date = toDate(day); date.setUTCDate(date.getUTCDate() + number); return toDay(date); };
const thisYear = () => (app.state?.today || toDay(new Date())).slice(0, 4);

export function dayText(day, { weekday = false, year } = {}) {
  const date = toDate(day);
  const withYear = year ?? day.slice(0, 4) !== thisYear();
  return `${weekday ? `${WEEKDAYS[date.getUTCDay()]} ` : ''}${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${withYear ? ` ${day.slice(0, 4)}` : ''}`;
}
export const monthText = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

export function rangeText(from, to) {
  if (from === to) return dayText(from);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `من ${sameMonth ? Number(from.slice(8)) : dayText(from, { year: false })} لـ ${dayText(to)}`;
}

export function agoText(moment) {
  if (!moment) return 'لسه';
  const minutes = Math.round((Date.now() - new Date(moment)) / 60000);
  if (minutes < 1) return 'دلوقتي';
  if (minutes < 60) return `من ${counted(minutes, 'دقيقة', 'دقيقتين', 'دقايق', 'دقيقة')}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `من ${counted(hours, 'ساعة', 'ساعتين', 'ساعات', 'ساعة')}`;
  return `من ${counted(Math.round(hours / 24), 'يوم', 'يومين', 'أيام', 'يوم')}`;
}

export const PRESETS = [
  ['today', 'النهارده'], ['yesterday', 'إمبارح'], ['7', 'آخر 7 أيام'], ['30', 'آخر 30 يوم'],
  ['month', 'الشهر ده'], ['last', 'الشهر اللي فات'], ['90', 'آخر 90 يوم'],
];

// The period on display, worked out from today so a preset never goes stale.
export function period() {
  const today = app.state.today;
  const { preset, from, to } = app.period;
  const month = `${today.slice(0, 7)}-01`;
  if (preset === 'custom' && from && to) return { from, to, compare: 'days', name: rangeText(from, to) };
  const name = Object.fromEntries(PRESETS)[preset] || 'آخر 30 يوم';
  if (preset === 'today') return { from: today, to: today, compare: 'days', name };
  if (preset === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1), compare: 'days', name };
  if (preset === 'month') return { from: month, to: today, compare: 'month', name };
  if (preset === 'last') { const end = addDays(month, -1); return { from: `${end.slice(0, 7)}-01`, to: end, compare: 'month', name }; }
  const length = Number(preset) || 30;
  return { from: addDays(today, 1 - length), to: today, compare: 'days', name };
}

export function save(blob, name) {
  const link = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
