// What Google shows of the store's products, and why it refuses some.
import { h, icon, get, money, count, counted } from '../lib.js';
import { button, tile, tag, table, notice, empty, segmented, input } from '../ui.js';
import { lineDays } from '../charts.js';

const STATUS = {
  ELIGIBLE: ['ظاهر', 'good', 'circle-check'], ELIGIBLE_LIMITED: ['ظاهر بحدود', 'warn', 'triangle-alert'],
  NOT_ELIGIBLE_OR_DISAPPROVED: ['مرفوض', 'bad', 'ban'], PENDING: ['بيتراجع', 'calm', 'clock'],
};
const pick = { show: 'all', text: '' };

export async function draw({ query, period, go, reload }) {
  const data = await get('merchant', period);
  if (!data.ready && !data.products.length) {
    return empty('ميرشنت لسه مش مربوط', 'بعد الربط هتشوف أنهي منتجات ظاهرة في تسوّق جوجل وأنهي مرفوض وليه.', button('اربط ميرشنت', { kind: 'primary', onClick: () => go('settings', { section: 'merchant' }) }));
  }
  if (query.filter === 'refused') Object.assign(pick, { show: 'NOT_ELIGIBLE_OR_DISAPPROVED', text: '' });
  const { products, counts, reasons } = data;
  const holder = h('div');
  const show = () => {
    const words = pick.text.trim().toLowerCase();
    holder.replaceChildren(list(products.filter((item) => (pick.show === 'all' || item.status === pick.show) && (!words || item.title.toLowerCase().includes(words)))));
  };
  show();
  return [
    ...data.issues.map((item) => notice(item.severity === 'CRITICAL' ? 'bad' : 'warn', [h('strong', null, item.title), item.detail ? h('p', null, item.detail) : null],
      item.link ? h('a', { class: 'btn small', href: item.link, target: '_blank', rel: 'noopener noreferrer' }, 'التفاصيل من جوجل', icon('external-link', 14)) : null)),
    h('div', { class: 'tiles' }, tile('منتجات في ميرشنت', count(products.length)), Object.entries(STATUS).map(([key, [label]]) => tile(label, count(counts[key] || 0)))),
    reasons.length ? h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'الأسباب'), h('p', { class: 'note' }, 'صلّح اللي بيمنع الظهور الأول'))), h('ul', { class: 'lines' }, reasons.slice(0, 10).map((item) => h('li', null,
      item.severity === 'DISAPPROVED' ? tag('بيمنع الظهور', 'bad', 'ban') : tag(item.severity === 'DEMOTED' ? 'بيقلّل الظهور' : 'ملاحظة', item.severity === 'DEMOTED' ? 'warn' : 'calm', 'triangle-alert'),
      h('span', { title: item.code }, item.text), h('strong', null, counted(item.products, 'منتج واحد', 'منتجين', 'منتجات', 'منتج')))))) : null,
    h('section', { class: 'block' }, h('div', { class: 'toolbar' },
      segmented([['all', 'الكل'], ...Object.entries(STATUS).filter(([key]) => counts[key]).map(([key, [label]]) => [key, `${label} (${counts[key]})`])], pick.show, (key) => { pick.show = key; reload(); }, 'حالة المنتج'),
      input({ type: 'search', placeholder: 'دوّر باسم المنتج', value: pick.text, 'aria-label': 'دوّر باسم المنتج', onInput: (event) => { pick.text = event.target.value; show(); } })), holder),
    data.days.length > 1 ? lineDays('نقرات تسوّق جوجل كل يوم', data.days, [{ name: 'النقرات', color: '--sales', value: (day) => day.clicks }], { height: 180, whole: true }) : null,
  ];
}

function list(rows) {
  return table([
    { key: 'title', label: 'المنتج', value: (row) => row.title, cell: (row) => h('div', { class: 'who wide' }, h('span', { class: 'cut', title: row.title }, row.title)) },
    { key: 'status', label: 'الحالة', value: (row) => row.status, cell: (row) => { const [label, kind, name] = STATUS[row.status] || ['مش معروف', 'calm', 'circle-help']; return tag(label, kind, name); } },
    { key: 'why', label: 'السبب', cell: (row) => { const texts = [...new Set(row.issues.map((issue) => issue.text))]; return texts.length ? h('span', { title: row.issues.map((issue) => issue.code).join('، ') }, texts.slice(0, 2).join('، '), texts.length > 2 ? ` +${texts.length - 2}` : '') : h('span', { class: 'none' }, '—'); } },
    { key: 'price', label: 'السعر عند جوجل', align: 'num', value: (row) => row.price, cell: (row) => (row.price === null ? h('span', { class: 'none' }, '—') : money(row.price, { currency: row.currency || 'SAR', places: 2 })) },
    { key: 'impressions', label: 'ظهور', align: 'num', value: (row) => row.impressions, cell: (row) => count(row.impressions) },
    { key: 'clicks', label: 'نقرات', align: 'num', value: (row) => row.clicks, cell: (row) => count(row.clicks) },
  ], rows, { sort: ['clicks', -1], limit: 25, emptyText: 'مفيش منتجات بالاختيار ده.' });
}
