// Who came to the store, from where, and how many of them bought.
import { h, get, money, count, percent, percentText } from '../lib.js';
import { button, versus, tag, table, empty, against } from '../ui.js';
import { lineDays } from '../charts.js';

const DEVICES = { mobile: 'موبايل', desktop: 'كمبيوتر', tablet: 'تابلت', 'smart tv': 'شاشة تلفزيون' };
const COUNTRIES = {
  'Saudi Arabia': 'السعودية', Egypt: 'مصر', 'United Arab Emirates': 'الإمارات', Kuwait: 'الكويت', Qatar: 'قطر', Bahrain: 'البحرين', Oman: 'عُمان',
  Jordan: 'الأردن', Iraq: 'العراق', Yemen: 'اليمن', Lebanon: 'لبنان', Syria: 'سوريا', Palestine: 'فلسطين', Libya: 'ليبيا', Tunisia: 'تونس', Algeria: 'الجزائر',
  Morocco: 'المغرب', Sudan: 'السودان', Türkiye: 'تركيا', Turkey: 'تركيا', 'United States': 'أمريكا', 'United Kingdom': 'بريطانيا', Germany: 'ألمانيا', France: 'فرنسا', '(not set)': 'غير معروف',
};

export async function draw({ period, go }) {
  const data = await get('visitors', period);
  if (!data.ready && !data.funnel.sessions) {
    return empty('أرقام الزوّار محتاجة Google Analytics', 'بعد الربط هتشوف كل زيارة جت منين، ووصلت لحد فين، واشترت ولا لأ.', button('اربط أنلتكس', { kind: 'primary', onClick: () => go('settings', { section: 'analytics' }) }));
  }
  if (!data.funnel.sessions) return empty('مفيش زيارات في الفترة دي', 'جرّب فترة أطول، أو حدّث الأرقام من تحت.');
  const store = data.basis === 'store';
  return [
    funnel(data.funnel, data.before),
    h('p', { class: 'against' }, against(data.before)),
    channels(data, store),
    data.days.length > 1 ? lineDays('الزيارات كل يوم', data.days, [{ name: 'الزيارات', color: '--sales', value: (day) => day.sessions }], { height: 190, whole: true }) : null,
    h('div', { class: 'cols wide-first' },
      h('section', { class: 'block' }, h('h2', null, 'أكتر الصفحات اللي بيدخلوا منها'), table([
        { key: 'label', label: 'الصفحة', cell: (row) => h('span', { class: 'cut path', title: row.label, dir: 'ltr' }, decode(row.label)) },
        { key: 'sessions', label: 'زيارات', align: 'num', value: (row) => row.sessions, cell: (row) => count(row.sessions) },
        { key: 'purchases', label: 'مشتريات', align: 'num', value: (row) => row.purchases, cell: (row) => count(row.purchases) },
        { key: 'rate', label: 'نسبة الشراء', align: 'num', value: (row) => row.purchases / row.sessions, cell: (row) => percent(row.purchases / row.sessions, 1) },
      ], data.pages, { sort: ['sessions', -1] })),
      h('div', { class: 'stack' }, shares('الأجهزة', data.devices, DEVICES), shares('الدول', data.countries, COUNTRIES))),
  ];
}

const decode = (path) => { try { return decodeURIComponent(path); } catch { return path; } };

function funnel(now, before) {
  const steps = [['زاروا المتجر', 'sessions'], ['ضافوا للسلة', 'carts'], ['بدأوا الدفع', 'checkouts'], ['اشتروا', 'purchases']]
    .map(([label, key]) => [label, now[key], versus(before, before.now[key], before.funnel[key], 'up', count)]);
  const top = Math.max(1, now.sessions);
  let worst = -1, lowest = Infinity;
  steps.forEach(([, value], index) => {
    if (!index || !steps[index - 1][1]) return;
    const kept = value / steps[index - 1][1];
    if (index > 1 && kept < lowest) { lowest = kept; worst = index; }
  });
  return h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'من الزيارة للشراء'), h('p', { class: 'note' }, 'من كل 100 زيارة بيشتري ', h('strong', null, percentText(now.purchases / top, 1).replace('%', ''))))),
    h('ol', { class: 'funnel' }, steps.map(([label, value, change], index) => h('li', null,
      h('div', { class: 'funnel-label' }, h('strong', null, label), index ? h('small', { class: index === worst ? 'negative' : '' }, value > steps[index - 1][1] ? 'أكتر من اللي قبلهم' : `${percentText(steps[index - 1][1] ? value / steps[index - 1][1] : null)} من اللي قبلهم`) : h('small', null, 'كل الزيارات')),
      h('div', { class: 'funnel-track' }, h('i', { style: { '--size': `${Math.max(value / top * 100, 0.4)}%` } })),
      h('div', { class: 'funnel-value' }, h('strong', null, count(value)), change)))));
}

function channels(data, store) {
  const real = data.channels.filter((item) => item.sessions || item.orders);
  return h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'الزوّار جايين منين'),
    h('p', { class: 'note' }, store ? `الطلبات والمبيعات من المتجر نفسه، متوصّلة بمصدرها من أنلتكس (${percentText(data.coverage.share)} من الطلبات).` : 'المشتريات والمبيعات هنا من أرقام أنلتكس.'))),
  table([
    { key: 'name', label: 'المصدر', value: (row) => row.name, cell: (row) => h('span', { class: 'row-line' }, row.name, row.paid ? tag('إعلان', 'calm') : null) },
    { key: 'sessions', label: 'زيارات', align: 'num', value: (row) => row.sessions, cell: (row) => count(row.sessions) },
    { key: 'orders', label: 'طلبات', align: 'num', value: (row) => (store ? row.orders : row.seen_purchases), cell: (row) => count(store ? row.orders : row.seen_purchases) },
    { key: 'rate', label: 'نسبة الشراء', align: 'num', value: (row) => row.rate, cell: (row) => percent(row.rate, 1) },
    { key: 'sales', label: 'المبيعات', align: 'num', value: (row) => (store ? row.sales : row.seen_revenue), cell: (row) => money(store ? row.sales : row.seen_revenue, { bare: true, places: 0 }) },
    store ? { key: 'left', label: 'بعد التكلفة والعمولة', hint: 'قبل خصم صرف الإعلانات', align: 'num', value: (row) => row.left, cell: (row) => money(row.left, { bare: true, places: 0 }) } : null,
  ].filter(Boolean), real, { sort: ['sessions', -1], limit: 12 }));
}

function shares(title, rows, names) {
  const total = rows.reduce((sum, row) => sum + row.sessions, 0) || 1;
  return h('section', { class: 'block' }, h('h2', null, title), rows.length ? h('ul', { class: 'shares' }, rows.map((row) => h('li', null,
    h('span', null, names[row.label] || row.label), h('span', { class: 'share-track' }, h('i', { style: { '--size': `${Math.max(row.sessions / total * 100, 1)}%` } })), h('strong', null, percentText(row.sessions / total))))) : h('p', { class: 'note' }, 'مفيش بيانات.'));
}
