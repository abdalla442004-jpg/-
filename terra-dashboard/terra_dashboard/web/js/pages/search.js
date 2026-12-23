// What people typed in Google before they reached the store, and where it showed.
import { h, get, count, percent, percentText, dayText } from '../lib.js';
import { button, tile, table, empty, against, versus } from '../ui.js';
import { lineDays } from '../charts.js';

export async function draw({ period, go }) {
  const data = await get('search', period);
  if (!data.ready && !data.until) {
    return empty('بحث جوجل لسه مش مربوط', 'بعد الربط هتشوف الناس بتكتب إيه في جوجل وبتلاقي المتجر، وكام واحد بيدخل منها ببلاش.', button('اربط سيرش كونسول', { kind: 'primary', onClick: () => go('settings', { section: 'search' }) }));
  }
  const { now, before } = data;
  if (!now.impressions) {
    return empty('مفيش أرقام بحث في الفترة دي', data.until ? `جوجل بينزّل أرقام البحث متأخرة يومين أو تلاتة، وآخر يوم وصل ${dayText(data.until)}. جرّب فترة أطول.` : 'المتجر لسه مظهرش في بحث جوجل، أو الأرقام لسه بتتحمّل.');
  }
  const old = before.totals;
  const change = (key, good = 'up') => versus(before, now[key], old && old[key], good);
  return [
    h('div', { class: 'tiles' },
      tile('دخلوا من البحث', count(now.clicks), { below: change('clicks') }),
      tile('مرات الظهور', count(now.impressions), { below: change('impressions') }),
      tile('نسبة اللي داسوا', percent(now.rate, 1), { below: change('rate') }),
      tile('متوسط الترتيب', count(now.position, 1), { below: old?.position ? h('span', { class: 'delta' }, 'كان ', count(old.position, 1)) : null })),
    h('p', { class: 'against' }, old ? `${against(before)}. ` : '', `أرقام البحث لحد ${dayText(data.last)}، لأن جوجل بينزّلها متأخرة يومين أو تلاتة.`),
    data.days.length > 1 ? h('div', { class: 'cols' },
      lineDays('دخلوا من البحث كل يوم', data.days, [{ name: 'دخلوا', color: '--sales', value: (day) => day.clicks }], { height: 180, whole: true }),
      lineDays('مرات الظهور كل يوم', data.days, [{ name: 'الظهور', color: '--sales', value: (day) => day.impressions }], { height: 180, whole: true })) : null,
    data.near.length ? h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'كلمات قريبة من أول النتايج'), h('p', { class: 'note' }, 'المتجر بيظهر فيها من الترتيب 4 لـ 20. لو حسّنت صفحتها ممكن تجيب زيارات من غير إعلان.'))), rows(data.near, word, 'impressions')) : null,
    h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'الناس بتكتب إيه'), h('p', { class: 'note' }, data.named === null ? 'جوجل بيخفي الكلمات النادرة.' : `الكلمات دي جابت ${percentText(data.named)} من اللي دخلوا من البحث، والباقي كلمات نادرة جوجل بيخفيها.`))), rows(data.queries, word, 'clicks')),
    h('section', { class: 'block' }, h('h2', null, 'الصفحات اللي بتظهر'), rows(data.pages, page, 'clicks')),
  ];
}

const word = { label: 'الكلمة', cell: (row) => h('span', { class: 'cut', dir: 'auto', title: row.label }, row.label) };
const page = { label: 'الصفحة', cell: (row) => h('a', { class: 'cut path', href: row.label, title: decode(row.label), dir: 'ltr', target: '_blank', rel: 'noopener noreferrer' }, decode(row.label).replace(/^https?:\/\/[^/]+\/?$/, 'الصفحة الرئيسية').replace(/^https?:\/\/[^/]+/, '')) };
const decode = (address) => { try { return decodeURI(address); } catch { return address; } };

const rows = (items, first, by) => table([
  { key: 'label', value: (row) => row.label, ...first },
  { key: 'clicks', label: 'دخلوا', align: 'num', value: (row) => row.clicks, cell: (row) => count(row.clicks) },
  { key: 'impressions', label: 'ظهور', align: 'num', value: (row) => row.impressions, cell: (row) => count(row.impressions) },
  { key: 'rate', label: 'نسبة اللي داسوا', align: 'num', value: (row) => row.rate, cell: (row) => percent(row.rate, 1) },
  { key: 'position', label: 'الترتيب', hint: '1 يعني أول نتيجة', align: 'num', value: (row) => row.position, cell: (row) => count(row.position, 1) },
], items, { sort: [by, -1], limit: 12 });
