// The profit and loss of each month side by side, and the monthly PDF.
import { h, icon, get, post, getFile, money, count, percentText, monthText, agoText, save } from '../lib.js';
import { button, busy, empty, toast, tag, PLATFORM } from '../ui.js';

export async function draw({ go, reload }) {
  const [{ months }, files] = await Promise.all([get('statement'), get('reports')]);
  if (!months.some((month) => month.totals.orders || month.totals.ads)) return empty('لسه مفيش شهور نعرضها', 'أول ما الطلبات تتحمّل من المتجر، كشف الأرباح هيظهر هنا.', button('اربط المتجر', { kind: 'primary', onClick: () => go('settings', { section: 'store' }) }));
  return [statement(months), pdf(files, reload)];
}

function statement(months) {
  const platforms = Object.keys(PLATFORM).filter((key) => months.some((month) => month.platforms[key]));
  const expenses = new Map();
  for (const month of months) for (const item of month.expenses) expenses.set(item.id, item.name);
  const row = (label, read, kind = '') => h('tr', { class: kind }, h('th', { scope: 'row' }, label), months.map((month) => h('td', { class: 'num' }, read(month))));
  const amount = (read, sign = 1) => (month) => { const value = read(month); return value ? money(value * sign, { bare: true, places: 0 }) : h('span', { class: 'none' }, '—'); };
  const strong = (read) => (month) => h('span', { class: read(month) < 0 ? 'negative' : '' }, money(read(month), { bare: true, places: 0 }));
  const cost = (month, id) => month.expenses.find((item) => item.id === id)?.sar;
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'كشف الأرباح والخسائر'), h('p', { class: 'note' }, 'كل المبالغ بعملة العرض'))),
    h('div', { class: 'scroller' }, h('table', { class: 'statement' }, h('caption', null, 'كشف الأرباح والخسائر شهر بشهر'),
      h('thead', null, h('tr', null, h('td'), months.map((month) => h('th', { scope: 'col', class: 'num' }, monthText(month.month), month.partial ? h('small', null, 'لحد النهارده') : null)))),
      h('tbody', null,
        row('الطلبات المدفوعة', (month) => count(month.totals.orders)),
        row('المبيعات', strong((month) => month.totals.sales), 'main'),
        row('تكلفة المنتجات', amount((month) => month.totals.cost, -1)),
        row('عمولة الدفع', amount((month) => month.totals.fees, -1)),
        row('الباقي قبل الإعلانات', strong((month) => month.totals.left_before_ads), 'main'),
        platforms.map((key) => row(`إعلانات ${PLATFORM[key]}`, amount((month) => month.platforms[key], -1))),
        row('الباقي بعد الإعلانات', strong((month) => month.totals.left_before_ads - month.totals.ads), 'main'),
        [...expenses].map(([id, name]) => row(name, amount((month) => cost(month, id), -1))),
        row('الصافي', strong((month) => month.totals.profit), 'total'),
        row('الصافي من المبيعات', (month) => percentText(month.totals.margin, 1)),
        row('الحالة', (month) => { const [text, kind, name] = { win: ['كسبان', 'good', 'trending-up'], loss: ['خسران', 'bad', 'trending-down'], even: ['متعادل', 'calm', 'circle-minus'] }[month.verdict] || ['ناقص بيانات', 'warn', 'hourglass']; return tag(text, kind, name); })))));
}

function pdf(files, reload) {
  const open = (item) => async (event) => busy(event.currentTarget, async () => save(await getFile(`reports/file/${encodeURIComponent(item.file)}`), item.file));
  const make = (item) => (event) => busy(event.currentTarget, async () => {
    toast('بنجهّز التقرير، ثواني…');
    const done = await post('reports/make', { month: item.month });
    save(await getFile(`reports/file/${encodeURIComponent(done.file)}`), done.file);
    toast('التقرير اتعمل ونزل عندك.');
    reload({ quiet: true });
  });
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'تقرير PDF لكل شهر'), h('p', { class: 'note' }, files.auto ? 'تقرير كل شهر بيتعمل لوحده يوم 3 في الشهر اللي بعده.' : 'التقرير التلقائي مقفول. تقدر تشغّله من «الربط والإعدادات».')),
      button('افتح الفولدر', { name: 'folder-open', small: true, onClick: (event) => busy(event.currentTarget, async () => { const { opened } = await post('reports/folder'); if (!opened) toast(`الفولدر: ${files.folder}`); }) })),
    h('ul', { class: 'lines files' }, files.months.map((item) => h('li', null, icon('file-text', 20),
      h('span', null, h('strong', null, monthText(item.month)), h('small', null, item.file ? `اتعمل ${agoText(item.made_at)}` : item.partial ? 'الشهر لسه مخلصش' : 'لسه متعملش')),
      item.file ? button('نزّله', { name: 'download', small: true, onClick: open(item) }) : null,
      button(item.file ? 'اعمله تاني' : 'اعمل التقرير', { name: 'file-text', small: true, kind: item.file ? 'ghost' : 'plain', onClick: make(item) })))));
}
