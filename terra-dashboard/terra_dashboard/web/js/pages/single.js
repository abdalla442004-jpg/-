// Every TikTok ad on its own: whose account it is in, what it cost, what it sold,
// and whether that paid for it.
import { h, get, money, count, counted, percent, times, unit } from '../lib.js';
import { button, tile, result, table, notice, empty, segmented, select, input, signed } from '../ui.js';

const pick = { show: 'live', account: 'all', result: 'all', text: '' };
const RESULTS = [['all', 'كل النتائج'], ['win', 'كسبان'], ['loss', 'خسران'], ['waste', 'من غير مبيعات'], ['even', 'متعادل'], ['early', 'لسه بدري'], ['unknown', 'مش معروف']];
// Whether it is being shown now, and what stops it when it is not.
const STATES = {
  on: 'شغّال', off: 'واقف', campaign: 'حملته واقفة', group: 'مجموعته واقفة', removed: 'ممسوح', denied: 'تيك توك رفضه', review: 'بيتراجع',
  balance: 'رصيد الحساب خلص', budget: 'الميزانية خلصت', waiting: 'لسه مبدأش', done: 'وقته خلص', held: 'مش بيتعرض', unknown: 'مش معروف',
};
const some = (number) => counted(number, 'إعلان واحد', 'إعلانين', 'إعلانات', 'إعلان');
const sum = (ads, key) => ads.reduce((total, ad) => total + ad[key], 0);

export async function draw({ period, go }) {
  const data = await get('single', period);
  const { ads } = data;
  if (!ads.length) {
    if (!data.linked) return empty('تيك توك لسه مش مربوط', 'بعد الربط هتشوف هنا كل إعلان لوحده، كسبان ولا خسران.', button('اربط تيك توك', { kind: 'primary', onClick: () => go('settings', { section: 'tiktok' }) }));
    return data.problem ? empty('إعلاناتك متقرتش', data.problem) : empty('بنقرا إعلاناتك من تيك توك', 'أول مرة بتاخد كام دقيقة، والصفحة هتتملي لوحدها.');
  }
  const rate = data.no_rate.length ? ['الصرف مش بالريال، ومن غير سعر الصرف مش بيتحسب. السعر بيتقرا من النت لوحده، أو اكتبه بإيدك.', button('اكتب السعر', { small: true, onClick: () => go('settings', { section: 'fx' }) })] : null;
  const spent = ads.filter((ad) => ad.spend > 0);
  if (rate && !spent.length) return empty('سعر الصرف مش موجود', ...rate);
  const without = spent.filter((ad) => !ad.purchases);
  const [best] = ads.filter((ad) => ad.result.state === 'win').sort((first, second) => second.result.amount - first.result.amount);
  return [
    data.problem ? notice('warn', [h('strong', null, 'أرقام الإعلانات هنا مش آخر حاجة'), h('p', null, data.problem)]) : null,
    rate ? notice('bad', ...rate) : null,
    data.margin_rate === null && spent.length ? notice('', 'عشان نعرف كل إعلان كسب ولا خسر محتاجين تكلفة المنتجات وعمولة الدفع.', button('اكتب التكلفة', { small: true, onClick: () => go('products') })) : null,
    h('div', { class: 'tiles' },
      tile('صرف الإعلانات', money(sum(ads, 'spend')), { note: spent.length ? `على ${some(spent.length)}` : 'مفيش إعلان صرف في الفترة دي' }),
      tile('صرف من غير ولا بيعة', money(sum(without, 'spend')), { note: without.length ? some(without.length) : 'كل اللي صرف جاب بيع' }),
      tile('أحسن إعلان', best ? signed(best.result.amount, { places: 0 }) : h('span', { class: 'none' }, '—'), { note: best ? h('span', { class: 'cut', dir: 'auto', title: best.name }, best.name) : 'مفيش إعلان كسبان في الفترة دي' }),
      tile('شغّالين دلوقتي', count(ads.filter((ad) => ad.state === 'on').length), { note: `من ${some(ads.length)}` })),
    adsBlock(ads, go),
  ];
}

function adsBlock(ads, go) {
  const holder = h('div');
  const accounts = [...new Map(ads.map((ad) => [ad.account_id, ad.account_name]))];
  if (!accounts.some(([id]) => id === pick.account)) pick.account = 'all';
  const show = () => {
    const words = pick.text.trim().toLowerCase();
    holder.replaceChildren(adsTable(ads.filter((ad) => (pick.show === 'all' || ad.state === 'on' || (pick.show === 'live' && ad.result.state !== 'idle'))
      && (pick.account === 'all' || ad.account_id === pick.account) && (pick.result === 'all' || ad.result.state === pick.result)
      && (!words || `${ad.name} ${ad.campaign_name}`.toLowerCase().includes(words))), go));
  };
  const node = h('section', { class: 'block' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'الإعلانات'), h('p', { class: 'note' }, 'الأرقام هنا كلام تيك توك، لأن المتجر بيعرف الطلب جه من أنهي حملة، ومش بيعرف من أنهي إعلان. اضغط على أي إعلان تفتح حملته.'))),
    h('div', { class: 'toolbar' },
      segmented([['live', 'صرف أو شغّال'], ['on', 'شغّال بس'], ['all', 'كل الإعلانات']], pick.show, (key) => { pick.show = key; node.replaceWith(adsBlock(ads, go)); }, 'حالة الإعلان'),
      accounts.length > 1 ? select([['all', 'كل الحسابات'], ...accounts], pick.account, { 'aria-label': 'الحساب الإعلاني', onChange: (event) => { pick.account = event.target.value; show(); } }) : null,
      select(RESULTS, pick.result, { 'aria-label': 'النتيجة', onChange: (event) => { pick.result = event.target.value; show(); } }),
      input({ type: 'search', placeholder: 'دوّر باسم الإعلان', value: pick.text, 'aria-label': 'دوّر باسم الإعلان أو الحملة', onInput: (event) => { pick.text = event.target.value; show(); } })),
    holder);
  show();
  return node;
}

const none = () => h('span', { class: 'none' }, '—');

function adsTable(ads, go) {
  const spend = sum(ads, 'spend'), purchases = sum(ads, 'purchases'), value = sum(ads, 'value');
  const cell = (content) => h('td', { class: 'num' }, content);
  return table([
    { key: 'name', label: 'الإعلان', value: (ad) => ad.name, cell: (ad) => h('div', { class: 'who' }, h('span', { class: 'cut', dir: 'auto', title: ad.name }, ad.name || 'إعلان ممسوح'),
      h('div', null, h('span', { class: `state ${ad.state}` }, h('i'), STATES[ad.state] || STATES.unknown), ad.campaign_name ? h('small', { class: 'cut', title: `الحملة: ${ad.campaign_name}` }, h('bdi', null, ad.campaign_name)) : null)) },
    { key: 'account', label: 'الحساب الإعلاني', value: (ad) => ad.account_name, cell: (ad) => (ad.account_name ? h('bdi', { class: 'whose' }, ad.account_name) : none()) },
    { key: 'spend', label: 'الصرف', align: 'num', value: (ad) => ad.spend, cell: (ad) => money(ad.spend, { bare: true, places: 0 }) },
    { key: 'purchases', label: 'طلبات', align: 'num', value: (ad) => ad.purchases, cell: (ad) => count(ad.purchases) },
    { key: 'value', label: 'مبيعات', align: 'num', value: (ad) => ad.value, cell: (ad) => money(ad.value, { bare: true, places: 0 }) },
    { key: 'cost', label: 'إعلانات الطلب', hint: 'الإعلان بيصرف كام على كل طلب', align: 'num', value: (ad) => ad.purchase_cost, cell: (ad) => money(ad.purchase_cost, { bare: true }) },
    { key: 'return', label: 'العائد', hint: `كل ${unit()} إعلانات رجّع مبيعات بكام`, align: 'num', value: (ad) => ad.return, cell: (ad) => times(ad.return) },
    { key: 'watched', label: 'المشاهدة', hint: 'الناس بتشوف الإعلان كام ثانية في المتوسط، وكام في المية منهم كمّلوا 6 ثواني', align: 'num', value: (ad) => ad.watched, cell: (ad) => (ad.watched === null ? none() : h('div', null, count(ad.watched, 1), ' ث', h('small', { class: 'under' }, percent(ad.stay_rate), ' كمّلوا 6 ث'))) },
    { key: 'result', label: 'النتيجة', hint: 'مبيعات الإعلان بعد تكلفة المنتجات والعمولة، ناقص صرفه', edge: true, value: (ad) => ad.result.amount, cell: (ad) => h('div', { class: 'verdict' }, result(ad.result, true), ad.result.amount === null ? null : signed(ad.result.amount, { places: 0 })) },
  ], ads, {
    caption: 'الإعلانات', sort: ['spend', -1], limit: 25, emptyText: 'مفيش إعلانات بالاختيار ده.',
    onRow: (ad) => ad.campaign_id && go('ads', { open: `${ad.platform}~${ad.account_id}~${ad.campaign_id}` }),
    foot: ads.length > 1 ? h('tr', null, h('th', { scope: 'row', colspan: 2 }, some(ads.length)), cell(money(spend, { bare: true, places: 0 })), cell(count(purchases)),
      cell(money(value, { bare: true, places: 0 })), cell(money(purchases ? spend / purchases : null, { bare: true })), cell(times(spend ? value / spend : null)), h('td'), h('td', { class: 'edge' })) : null,
  });
}
