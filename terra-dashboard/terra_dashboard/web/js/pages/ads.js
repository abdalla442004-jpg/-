// Every campaign: what the store received next to what the platform says.
import { h, get, money, moneyText, count, counted, percent, percentText, times, dayText, agoText, unit } from '../lib.js';
import { button, versus, tile, result, tag, table, notice, empty, segmented, select, input, signed, platform, PLATFORM, dialog, against } from '../ui.js';
import { lineDays } from '../charts.js';
import { switchButton, budgetButton, stateLabel, changeText } from '../control.js';
import { noteLine } from './home.js';

const pick = { platform: 'all', state: 'live', result: 'all', text: '' };
const RESULTS = [['all', 'كل النتائج'], ['win', 'كسبانة'], ['loss', 'خسرانة'], ['waste', 'من غير مبيعات'], ['even', 'متعادلة'], ['early', 'لسه بدري'], ['unknown', 'مش معروف']];

export async function draw({ query, period, reload, go }) {
  const data = await get('ads', period);
  if (query.filter) Object.assign(pick, { result: query.filter, state: 'all', platform: 'all', text: '' });
  const { campaigns, platforms, totals } = data;
  if (!campaigns.length) {
    return empty('لسه مفيش إعلانات', 'اربط تيك توك وجوجل ادز، أو استورد ملف الأرقام لحد ما الربط يخلص.', h('div', { class: 'actions' },
      button('اربط الإعلانات', { kind: 'primary', onClick: () => go('settings', { section: 'tiktok' }) }),
      button('استورد ملف', { onClick: () => go('settings', { section: 'import' }) })));
  }
  const lost = data.gaps.rates.length ? ['الصرف مش بالريال، ومن غير سعر الصرف مش بيتحسب. السعر بيتقرا من النت لوحده، أو اكتبه بإيدك.', button('اكتب السعر', { small: true, onClick: () => go('settings', { section: 'fx' }) })] : null;
  if (lost && !totals.ads) return empty('سعر الصرف مش موجود', ...lost);
  if (query.open) {
    const [where, account, id] = query.open.split('~');
    history.replaceState(null, '', '#/ads');
    openCampaign({ platform: where, account_id: account, id }, data, period, reload);
  }
  const used = platforms.filter((item) => item.spend > 0 || item.store?.orders);
  const share = totals.sales ? totals.ads / totals.sales : null;
  return [
    lost ? notice('bad', ...lost) : null,
    h('div', { class: 'tiles' },
      tile('صرف الإعلانات', money(totals.ads), { below: versus(data.before, all(data.before.now), all(data.before.spend), 'none', money) }),
      tile('إعلانات كل طلب', money(totals.ad_per_order), { note: data.margin_rate !== null && totals.orders ? ['الطلب بيسيب ', money(totals.left_before_ads / totals.orders), ' قبلها'] : 'على كل طلبات المتجر' }),
      tile('الإعلانات من المبيعات', percent(share, 1), { note: data.margin_rate !== null ? `متعدّيش ${percentText(data.margin_rate)} وإلا تخسر` : null }),
      tile(`كل ${unit()} إعلانات قصاده مبيعات`, h('span', { class: 'money' }, times(data.gaps.store ? null : totals.return), totals.return ? h('small', null, ` ${unit()}`) : null), { note: 'مبيعات المتجر كلها ÷ الصرف' })),
    h('p', { class: 'against' }, against(data.before)),
    data.notes.length ? h('section', { class: 'block' }, h('ul', { class: 'notes flat' }, data.notes.map((note) => noteLine({ ...note, page: note.filter ? note.page : 'home' }, (_, asked) => { Object.assign(pick, { result: asked.filter, state: 'all', platform: 'all', text: '' }); reload(); })))) : null,
    h('div', { class: 'cols' }, used.map((item) => platformBlock(item, data))),
    coverageLine(data, go),
    campaignsBlock(data, period, reload),
    h('div', { class: 'cols' }, used.filter((item) => item.spend > 0).map((item) => spendDays(item, data))),
    data.changes.length ? changesBlock(data.changes) : null,
  ];
}

// Days whose spend is not in the dashboard are left out: they are unknown, not zero.
function spendDays(item, { days, gaps }) {
  const mine = (list, day) => list.filter((gap) => gap.platform === item.platform).map((gap) => gap[day]).sort();
  const since = mine(gaps.ads_before, 'from').pop(), [until] = mine(gaps.ads_behind, 'until');
  const known = days.filter((day) => (!since || day.day >= since) && (!until || day.day <= until));
  const note = [since ? `من ${dayText(since)}` : '', until ? `لحد ${dayText(until)}` : ''].filter(Boolean).join(' ');
  return lineDays(`صرف ${item.name} كل يوم`, known, [{ name: 'الصرف', color: '--ads', value: (day) => day[item.platform] }],
    { height: 190, note: note ? `${note} بس، باقي الأيام أرقامها مش عندنا` : null });
}

const all = (held) => (Object.values(held).includes(null) ? null : Object.values(held).reduce((total, value) => total + value, 0));
const sum = (items, key) => items.reduce((total, item) => total + (item[key] || 0), 0);

// The same four questions answered twice: by the store and by the platform.
function sideBySide(item, data) {
  const store = item.store;
  const says = `${PLATFORM[item.platform]} بيقول`;
  const row = (label, first, second) => h('tr', null, h('th', { scope: 'row' }, label), store ? h('td', { class: 'num' }, first(store)) : null, h('td', { class: 'num' }, second));
  return h('table', { class: 'pair' },
    h('thead', null, h('tr', null, h('td'), store ? h('th', { scope: 'col', class: 'num' }, data.basis === 'analytics' ? 'أنلتكس' : 'المتجر') : null, h('th', { scope: 'col', class: 'num' }, says))),
    h('tbody', null,
      row('الطلبات', (view) => count(view.orders), count(item.purchases)),
      row('المبيعات', (view) => money(view.sales, { places: 0 }), money(item.value, { places: 0 })),
      row(`كل ${unit()} إعلانات رجّع`, (view) => times(view.return), times(item.return)),
      row('إعلانات الطلب الواحد', (view) => money(view.order_cost), money(item.purchase_cost))));
}

function platformBlock(item, data) {
  const store = item.store;
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, item.name), h('p', { class: 'note' }, 'صرف ', money(item.spend, { places: 0 }), ' ', versus(data.before, data.before.now[item.platform], data.before.spend[item.platform], 'none', money))),
      store?.known ? h('div', { class: 'end' }, h('small', null, 'بعد التكلفة والصرف'), h('strong', { class: 'big' }, signed(store.profit, { places: 0 }))) : null),
    sideBySide(item, data));
}

function coverageLine(data, go) {
  const { basis, coverage } = data;
  if (!basis) {
    return notice('', 'عمود المتجر محتاج Google Analytics، هو اللي بيعرف كل طلب جه من أنهي حملة. لحد ما يتربط، الأرقام هنا من المنصات نفسها.',
      button('اربط أنلتكس', { small: true, onClick: () => go('settings', { section: 'analytics' }) }));
  }
  const share = percentText(coverage.share);
  return h('p', { class: 'against' }, basis === 'analytics'
    ? 'أنلتكس بتسجّل المشتريات من غير رقم الطلب، فالعمود الأول من أرقام أنلتكس مش من الطلبات نفسها.'
    : coverage.share > 0.97 ? 'أنلتكس عرفت مصدر كل طلبات الفترة تقريبًا.'
      : `أنلتكس عرفت مصدر ${share} من طلبات الفترة، فأرقام المتجر الحقيقية أعلى شوية من المكتوب.`);
}

function campaignsBlock(data, period, reload) {
  const real = data.campaigns;
  const holder = h('div');
  const both = new Set(real.map((item) => item.platform)).size > 1;
  const show = () => {
    const words = pick.text.trim().toLowerCase();
    const rows = real.filter((item) => (pick.platform === 'all' || item.platform === pick.platform)
      && (pick.state === 'all' || (pick.state === 'on' ? item.state === 'on' : item.state === 'on' || item.spend > 0 || item.store?.orders))
      && (pick.result === 'all' || item.result.state === pick.result) && (!words || item.name.toLowerCase().includes(words)));
    holder.replaceChildren(campaignsTable(rows, data, period, reload));
  };
  const controls = h('div', { class: 'toolbar' },
    both ? segmented([['all', 'الكل'], ['tiktok', 'تيك توك'], ['google', 'جوجل']], pick.platform, (key) => { pick.platform = key; redraw(); }, 'المنصة') : null,
    segmented([['live', 'صرفت أو شغّالة'], ['on', 'شغّالة بس'], ['all', 'كل الحملات']], pick.state, (key) => { pick.state = key; redraw(); }, 'حالة الحملة'),
    select(RESULTS, pick.result, { 'aria-label': 'النتيجة', onChange: (event) => { pick.result = event.target.value; show(); } }),
    input({ type: 'search', placeholder: 'دوّر باسم الحملة', value: pick.text, 'aria-label': 'دوّر باسم الحملة', onInput: (event) => { pick.text = event.target.value; show(); } }));
  const node = h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'الحملات'), h('p', { class: 'note' }, 'اضغط على الحملة تشوف تفاصيلها'))), controls, holder);
  const redraw = () => { show(); node.replaceWith(campaignsBlock(data, period, reload)); };
  show();
  return node;
}

function campaignsTable(rows, data, period, reload) {
  const store = Boolean(data.basis);
  // Whose campaign it is, where a platform has more than one account.
  const accounts = (where) => new Set(data.campaigns.filter((item) => item.platform === where && item.account_name).map((item) => item.account_id)).size;
  const several = Object.fromEntries(Object.keys(PLATFORM).map((where) => [where, accounts(where) > 1]));
  const whose = data.basis === 'analytics' ? 'أنلتكس' : 'المتجر';
  const columns = [
    { key: 'name', label: 'الحملة', value: (row) => row.name, cell: (row) => h('div', { class: 'who' }, h('span', { class: 'cut', dir: 'auto', title: row.name }, row.name),
      h('div', null, platform(row.platform), several[row.platform] && row.account_name ? h('small', null, h('bdi', null, row.account_name)) : null, row.kind === 'unnamed' ? null : stateLabel(row.state))) },
    { key: 'spend', label: 'الصرف', align: 'num', value: (row) => row.spend, cell: (row) => money(row.spend, { bare: true, places: 0 }) },
    store ? { key: 'orders', group: whose, edge: true, label: 'طلبات', align: 'num', value: (row) => row.store?.orders, cell: (row) => count(row.store?.orders) } : null,
    store ? { key: 'sales', group: whose, label: 'مبيعات', align: 'num', value: (row) => row.store?.sales, cell: (row) => money(row.store?.sales, { bare: true, places: 0 }) } : null,
    store ? { key: 'return', group: whose, label: 'العائد', hint: `كل ${unit()} إعلانات رجّع مبيعات بكام`, align: 'num', value: (row) => row.store?.return, cell: (row) => times(row.store?.return) } : null,
    { key: 'purchases', group: 'المنصة بتقول', edge: true, label: 'طلبات', align: 'num', value: (row) => row.purchases, cell: (row) => count(row.purchases) },
    { key: 'value', group: 'المنصة بتقول', label: 'مبيعات', align: 'num', value: (row) => row.value, cell: (row) => money(row.value, { bare: true, places: 0 }) },
    { key: 'claimed', group: 'المنصة بتقول', label: 'العائد', hint: `كل ${unit()} إعلانات رجّع مبيعات بكام`, align: 'num', value: (row) => row.return, cell: (row) => times(row.return) },
    { key: 'result', label: 'النتيجة', edge: true, value: (row) => row.result.amount, cell: (row) => h('div', { class: 'verdict' }, result(row.result), row.result.amount === null ? null : signed(row.result.amount, { places: 0 })) },
    { key: 'budget', label: 'الميزانية', value: (row) => row.budget, cell: (row) => controls(row, data, period, reload) },
  ].filter(Boolean);
  const total = { spend: sum(rows, 'spend'), purchases: sum(rows, 'purchases'), value: sum(rows, 'value'), orders: rows.reduce((all, row) => all + (row.store?.orders || 0), 0), sales: rows.reduce((all, row) => all + (row.store?.sales || 0), 0) };
  const cell = (value, edge) => h('td', { class: `num ${edge ? 'edge' : ''}` }, value);
  return table(columns, rows, {
    caption: 'الحملات', sort: ['spend', -1], limit: 25, emptyText: 'مفيش حملات بالاختيار ده.',
    onRow: (row) => row.kind !== 'unnamed' && openCampaign(row, data, period, reload),
    foot: rows.length > 1 ? h('tr', null, h('th', { scope: 'row' }, counted(rows.length, 'حملة', 'حملتين', 'حملات', 'حملة')), cell(money(total.spend, { bare: true, places: 0 })),
      store ? [cell(count(total.orders), true), cell(money(total.sales, { bare: true, places: 0 })), cell(times(total.spend ? total.sales / total.spend : null))] : null,
      cell(count(total.purchases), true), cell(money(total.value, { bare: true, places: 0 })), cell(times(total.spend ? total.value / total.spend : null)), h('td', { class: 'edge', colspan: 2 })) : null,
  });
}

const canChange = (row, data) => data.can_change[row.platform]?.includes(row.account_id) && row.id && !row.id.startsWith('name:') && ['on', 'off'].includes(row.state);

function controls(row, data, period, reload) {
  if (!canChange(row, data)) return h('span', { class: 'none', title: row.kind === 'unnamed' ? null : 'التحكم محتاج ربط مباشر مع المنصة' }, '—');
  return h('div', { class: 'controls' }, row.budget ? budgetButton(row, null, reload)
    : h('button', { type: 'button', class: 'link', onClick: () => openCampaign(row, data, period, reload) }, 'على المجموعات'), switchButton(row, null, reload));
}

// ------------------------------------------------------------ one campaign

async function openCampaign(row, data, period, reload) {
  const box = dialog(row.name || 'الحملة', h('p', { class: 'soft' }, 'بنفتح التفاصيل…'), { wide: true });
  let found;
  try {
    found = await get('campaign', { platform: row.platform, account: row.account_id, id: row.id, from: period.from, to: period.to });
  } catch (error) {
    box.body.replaceChildren(notice('bad', error.message));
    return;
  }
  const { campaign, days, groups, changes } = found;
  const again = () => { box.close(); reload(); openCampaign(row, data, period, reload); };
  const able = canChange(campaign, data);
  box.node.querySelector('h2').textContent = campaign.name;
  box.body.replaceChildren(...[
    h('div', { class: 'row-line' }, platform(campaign.platform), stateLabel(campaign.state), campaign.account_name ? h('small', null, campaign.account_name) : null,
      able ? h('div', { class: 'controls end' }, campaign.budget ? budgetButton(campaign, null, again) : null, switchButton(campaign, null, again)) : null),
    h('div', { class: 'cols' },
      h('div', null, h('p', { class: 'row-line' }, result(campaign.result), campaign.result.amount === null ? null : h('strong', { class: 'big' }, signed(campaign.result.amount, { places: 0 }))),
        h('p', { class: 'why' }, reason(campaign, data))),
      sideBySide(campaign, data)),
    h('div', { class: 'tiles plain' },
      tile('الصرف', money(campaign.spend)), tile('الظهور', count(campaign.impressions)), tile('النقرات', count(campaign.clicks)),
      tile('بيضغطوا', percent(campaign.click_rate, 1)), tile('سعر النقرة', money(campaign.click_cost))),
    days.length > 1 ? h('div', { class: 'cols' },
      lineDays('الصرف كل يوم', days, [{ name: 'الصرف', color: '--ads', value: (day) => day.spend }], { height: 180 }),
      days.some((day) => day.purchases) ? lineDays(`الطلبات اللي ${PLATFORM[campaign.platform]} سجّلها`, days, [{ name: 'الطلبات', color: '--sales', value: (day) => day.purchases }], { height: 180, whole: true })
        : empty(`${PLATFORM[campaign.platform]} مسجّلش ولا طلب في الفترة دي`)) : null,
    groups.length ? h('div', null, h('h2', null, 'المجموعات الإعلانية'), table([
      { key: 'name', label: 'المجموعة', cell: (group) => h('bdi', null, group.name) }, { key: 'state', label: 'الحالة', cell: (group) => stateLabel(group.state) },
      { key: 'budget', label: 'الميزانية', cell: (group) => (able && group.budget ? budgetButton(campaign, group, again) : h('span', { class: 'none' }, group.budget ? moneyText(group.budget, { currency: campaign.currency }) : 'من الحملة')) },
      { key: 'do', label: '', cell: (group) => (able ? switchButton(campaign, group, again) : null) },
    ], groups, { limit: 8 })) : null,
    changes.length ? h('div', null, h('h2', null, 'التغييرات من اللوحة'), changesTable(changes)) : null,
  ].filter(Boolean));
}

function reason(item, data) {
  const { result: verdict, store } = item;
  const name = PLATFORM[item.platform];
  const spent = moneyText(item.spend, { places: 0 });
  if (verdict.state === 'idle') return 'الحملة مصرفتش في الفترة دي.';
  if (verdict.state === 'waste') return `صرفت ${spent}${store ? ` ومفيش طلب واحد اتسجّل منها، لا عند ${name} ولا في المتجر.` : ` و${name} مسجّلش منها ولا عملية شراء.`}`;
  if (verdict.state === 'early') return `صرفت ${spent} بس، وده أقل من ربح 3 طلبات. استنى شوية قبل ما تحكم.`;
  if (verdict.state === 'unknown') return 'محتاجين تكلفة المنتجات وعمولة الدفع عشان نعرف كسبت ولا خسرت.';
  if (verdict.basis === 'platform') {
    return `محسوبة من رقم ${name}: مبيعات ${moneyText(item.value, { places: 0 })}، يفضل منها ${percentText(data.margin_rate)} بعد التكلفة والعمولة، ناقص الصرف ${spent}. رقم المتجر للحملة دي مش معروف.`;
  }
  const base = `طلباتها سابت ${moneyText(store.left, { places: 0 })} بعد التكلفة والعمولة، ناقص الصرف ${spent}.`;
  return verdict.state === 'even' ? `${base} لو حسبنا الطلبات اللي أنلتكس مشافتهاش، تبقى قريبة من التعادل.` : base;
}

// ------------------------------------------------------------ changes made here

function changesTable(changes) {
  return table([
    { key: 'at', label: 'إمتى', cell: (row) => h('span', { title: row.at }, agoText(row.at)) },
    { key: 'name', label: 'على إيه', cell: (row) => h('span', { class: 'cut', title: row.name }, row.level === 'group' ? 'مجموعة: ' : null, h('bdi', null, row.name)) },
    { key: 'what', label: 'التغيير', cell: (row) => h('span', { class: 'arrowed' }, changeText(row)) },
    { key: 'ok', label: 'اتنفّذ؟', cell: (row) => (row.ok ? tag('اتنفّذ', 'good', 'check') : h('span', null, tag('اترفض', 'bad', 'x'), ' ', h('small', null, row.message))) },
  ], changes, { limit: 6 });
}

const changesBlock = (changes) => h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'آخر التغييرات من اللوحة'), h('p', { class: 'note' }, 'كل حاجة أكّدتها هنا متسجّلة'))), changesTable(changes));
