// The first page answers one question: winning or losing, and why.
import { h, icon, get, post, app, money, moneyText, count, counted, digits, shown, unit, percentText, dayText, monthText, told } from '../lib.js';
import { button, busy, versus, tile, table, empty, against, signed, platform, tag, toast } from '../ui.js';
import { profitDays, lineDays, ranked, splitBar } from '../charts.js';

const LEVELS = { critical: 'octagon-alert', serious: 'triangle-alert', warning: 'info', good: 'circle-check' };

export async function draw({ period, go, reload }) {
  const data = await get('overview', period);
  const { now, before, even_sales: even, notes } = data;
  const setup = app.state.setup_hidden ? [] : app.state.setup;
  if (now.verdict === 'none' && now.gaps.store) {
    return [setup.length ? checklist(setup, go, reload) : empty('لسه مفيش أرقام', 'اربط المتجر من «الربط والإعدادات»، والأرقام هتظهر هنا.',
      button('اربط المتجر', { kind: 'primary', onClick: () => go('settings') }))];
  }
  const { totals } = now;
  const lines = (day) => [
    ['المبيعات', moneyText(day.sales)], ['التكلفة والعمولة', moneyText(-(day.cost + day.fees))], ['الإعلانات', moneyText(-day.ads)],
    ['المصروفات', moneyText(-day.fixed)], [day.profit < 0 ? 'خسارة' : 'ربح', moneyText(day.profit)],
  ];
  const single = now.days.length === 1;
  const held = (key, good, show = money) => ({ below: versus(before, before.now[key], before.totals[key], good, show) });
  return [
    setup.some((step) => !step.done) ? checklist(setup, go, reload) : null,
    hero(now, before, even, period, go),
    h('div', { class: 'tiles' },
      tile('المبيعات', money(totals.sales), held('sales')),
      tile('الطلبات المدفوعة', count(totals.orders), held('orders', 'up', count)),
      tile('متوسط الطلب', money(totals.average), held('average')),
      tile('الإعلانات', money(totals.ads), held('ads', 'none')),
      tile('إعلانات كل طلب', money(totals.ad_per_order), held('ad_per_order', 'down'))),
    h('p', { class: 'against' }, against(before)),
    h('div', { class: 'cols wide-first' },
      h('div', { class: 'stack' }, single ? h('section', { class: 'block' }, h('h2', null, 'الحساب بالتفصيل'), dayBill(totals)) : [
        profitDays('الربح كل يوم', now.days, { lines }),
        lineDays('المبيعات والإعلانات', now.days, [
          { name: 'المبيعات', color: '--sales', value: (day) => day.sales }, { name: 'الإعلانات', color: '--ads', value: (day) => day.ads }])]),
      h('section', { class: 'block' }, h('h2', null, 'ابدأ بدول'), notes.length ? h('ul', { class: 'notes' }, notes.slice(0, 7).map((note) => noteLine(note, go)))
        : empty('مفيش حاجة مستنياك', 'كل الأرقام كاملة، ومفيش حملة أو منتج محتاج مراجعة.'))),
    h('div', { class: 'cols' }, campaignsBlock(data.campaigns, go), productsBlock(data.products, go)),
    monthsBlock(data.months, go),
  ];
}

const WORDS = {
  win: ['كسبان', 'good', 'trending-up'], loss: ['خسران', 'bad', 'trending-down'], even: ['لا مكسب ولا خسارة', 'calm', 'circle-minus'],
  so_far: ['الربح لحد دلوقتي', 'calm', 'hourglass'], loading: ['لسه بنحمّل الطلبات', 'calm', 'hourglass'], none: ['مفيش مبيعات', 'calm', 'circle-minus'],
};

function hero(now, before, even, period, go) {
  const { totals, verdict, gaps } = now;
  const [word, kind, sign] = WORDS[verdict];
  const amount = verdict === 'so_far' || verdict === 'loading' ? money(totals.profit) : money(Math.abs(totals.profit));
  const change = before.now.profit - before.totals.profit;
  const comparable = !before.running && now.complete && before.complete;
  const per = totals.sales ? shown(totals.profit) / shown(totals.sales) * 100 : null;
  const missing = missingParts(gaps, go);
  return h('section', { class: `hero ${kind}` },
    h('div', { class: 'hero-top' },
      h('div', null,
        h('p', { class: 'hero-word' }, icon(sign, 22), h('span', null, before.running && ['win', 'loss'].includes(verdict) ? `${word} لحد دلوقتي` : word), h('small', null, period.name)),
        verdict === 'even' || verdict === 'none' ? null : h('p', { class: 'hero-number' }, amount),
        h('p', { class: 'hero-line' }, sentence(verdict, per, totals)),
        before.running && ['win', 'loss', 'even'].includes(verdict) ? h('p', { class: 'hero-line soft' }, 'اليوم لسه مخلصش، ونصيبه من المصروفات الشهرية محسوب كله من أوله.') : null,
        comparable && Math.abs(change) >= 1 ? h('p', { class: 'hero-line soft' }, change > 0 ? 'أحسن من الفترة اللي قبلها بـ ' : 'أقل من الفترة اللي قبلها بـ ', money(Math.abs(change), { places: 0 }), '.') : null),
      even && even.actual ? floor(even, before.running) : null),
    missing.length ? h('div', { class: 'missing' }, h('span', null, 'الرقم ده لسه ناقصه:'), missing) : null,
    totals.sales > 0 ? hundred(totals, verdict) : null);
}

function sentence(verdict, per, totals) {
  const left = per === null ? '' : digits(Math.abs(per), 1);
  if (verdict === 'win') return [`من كل 100 ${unit()} مبيعات بيفضلك `, h('b', { dir: 'ltr' }, left), ` ${unit()}، بعد التكلفة والإعلانات والمصروفات.`];
  if (verdict === 'loss') return totals.sales ? ['بتدفع ', h('b', { dir: 'ltr' }, digits(100 + Math.abs(per), 1)), ` ${unit()} عشان تبيع بـ 100 ${unit()}.`] : 'مفيش مبيعات في الفترة دي، والمصروفات ماشية.';
  if (verdict === 'even') return 'المبيعات غطت التكلفة والإعلانات والمصروفات بالظبط تقريبًا.';
  if (verdict === 'so_far') return 'ده الباقي بعد خصم اللي اتكتب بس. كل ما تكمّل الناقص الرقم هيقل ويبقى أدق.';
  if (verdict === 'loading') return 'الأرقام هتكبر لحد ما كل الطلبات القديمة تتحمّل.';
  return 'مفيش طلبات مدفوعة ولا صرف في الفترة دي.';
}

function missingParts(gaps, go) {
  const link = (text, page, query) => h('button', { type: 'button', class: 'chip', onClick: () => go(page, query) }, text, icon('chevron-left', 14));
  return [
    gaps.costs.length ? link(`تكلفة ${counted(gaps.costs.length, 'منتج واحد', 'منتجين', 'منتجات', 'منتج')}`, 'products', { filter: 'missing' }) : null,
    gaps.fees.length ? link(`عمولة ${gaps.fees.slice(0, 3).map((item) => item.name).join(' و')}`, 'settings', { section: 'fees' }) : null,
    gaps.ads_missing ? link('صرف الإعلانات', 'settings', { section: 'tiktok' }) : null,
    ...gaps.ads_before.map((item) => link(`إعلانات ${item.name} قبل ${dayText(item.from)}`, 'settings', { section: item.platform })),
    ...gaps.ads_behind.map((item) => link(`إعلانات ${item.name} بعد ${dayText(item.until)}`, 'settings', { section: item.platform })),
    gaps.rates.length ? link('سعر الصرف', 'settings', { section: 'fx' }) : null,
    gaps.expenses ? link('المصروفات الشهرية', 'expenses') : null,
  ].filter(Boolean);
}

// How far daily sales are from the point where nothing is won or lost.
function floor(even, running) {
  const { needed, actual } = even;
  const top = Math.max(needed, actual) * 1.08, over = actual >= needed;
  const gap = money(Math.abs(actual - needed), { places: 0 });
  return h('div', { class: 'floor' },
    h('h2', null, 'محتاج تبيع بكام في اليوم عشان متخسرش؟'),
    h('p', { class: 'floor-number' }, money(needed, { places: 0 })),
    h('div', { class: 'meter', role: 'img', 'aria-label': `المطلوب ${moneyText(needed, { places: 0 })}، وبتبيع ${moneyText(actual, { places: 0 })}` },
      h('i', { class: over ? 'good' : 'bad', style: { '--size': `${actual / top * 100}%` } }), h('b', { style: { '--at': `${needed / top * 100}%` } })),
    h('p', { class: 'floor-line' }, running ? 'بعت لحد دلوقتي ' : 'بتبيع في اليوم ', money(actual, { places: 0 }), over ? '، فوق المطلوب بـ ' : running ? '، فاضل ' : '، أقل من المطلوب بـ ', gap, '.'));
}

// The one picture to remember: where every 100 riyals of sales went.
function hundred(totals, verdict) {
  const out = [
    { key: 'fees', name: 'عمولة الدفع', color: '--fees', value: totals.fees }, { key: 'cost', name: 'تكلفة المنتجات', color: '--cost', value: totals.cost },
    { key: 'ads', name: 'الإعلانات', color: '--ads', value: totals.ads }, { key: 'fixed', name: 'المصروفات الشهرية', color: '--fixed', value: totals.fixed },
  ];
  const part = (item) => ({ ...item, size: Math.max(item.value, 0), text: digits(item.value / totals.sales * 100, 1) });
  const parts = out.map(part);
  const profit = totals.profit;
  if (profit > 0) parts.push({ key: 'left', name: verdict === 'so_far' || verdict === 'loading' ? 'الباقي لحد دلوقتي' : 'بيفضلك', color: '--win', size: profit, text: digits(profit / totals.sales * 100, 1), value: profit });
  const spent = out.reduce((sum, item) => sum + item.value, 0);
  // On a loss a line marks where the 100 ran out: numbers it would cross step aside.
  let start = 0;
  for (const item of profit < 0 ? parts : []) {
    item.aside = Math.abs((start + item.size / 2 - totals.sales) / spent) < 0.04;
    start += item.size;
  }
  const label = `كل 100 ${unit()} مبيعات: ${parts.map((item) => `${item.name} ${item.text}`).join('، ')}`;
  return h('div', { class: 'hundred' },
    h('h2', null, `كل 100 ${unit()} مبيعات راحت فين؟`),
    h('div', { class: 'split-box', style: { '--mark': profit < 0 ? `${totals.sales / spent * 100}%` : '100%' } }, splitBar(parts, { label }),
      profit < 0 ? h('div', { class: 'split-mark' }, h('span', null, 'هنا خلصت الـ 100')) : null),
    h('ul', { class: 'split-key' }, parts.map((item) => h('li', { class: item.value ? '' : 'zero' }, h('i', { style: { background: `var(${item.color})` } }),
      h('span', null, item.name), h('b', { dir: 'ltr' }, item.text), h('small', null, money(item.value)))),
    profit < 0 ? h('li', { class: 'over' }, icon('trending-down', 16), h('span', null, 'زيادة من جيبك'), h('b', { dir: 'ltr' }, digits(-profit / totals.sales * 100, 1)), h('small', null, money(-profit))) : null));
}

function dayBill(totals) {
  const line = (label, value, kind) => h('tr', { class: kind }, h('th', { scope: 'row' }, label), h('td', { class: 'num' }, money(value)));
  return h('table', { class: 'bill' }, h('tbody', null, line('المبيعات', totals.sales), line('تكلفة المنتجات', -totals.cost), line('عمولة الدفع', -totals.fees),
    line('الإعلانات', -totals.ads), line('نصيب اليوم من المصروفات', -totals.fixed), line(totals.profit < 0 ? 'الخسارة' : 'الربح', totals.profit, 'sum')));
}

function noteLine(note, go) {
  const open = () => go(note.page, { ...(note.filter ? { filter: note.filter } : {}), ...(note.section ? { section: note.section } : {}) });
  return h('li', { class: note.level }, icon(LEVELS[note.level], 19), h('div', null, h('strong', null, told(note.title)), h('p', null, told(note.text)),
    note.tag ? copyTag(note.tag) : null, note.page === 'home' ? null : h('button', { type: 'button', class: 'link', onClick: open }, note.label)));
}

export function copyTag(text) {
  return h('div', { class: 'copy-line' }, h('code', { dir: 'ltr' }, text), button('انسخ', { name: 'copy', small: true, onClick: async () => { await navigator.clipboard.writeText(text); toast('اتنسخ.'); } }));
}

function checklist(steps, go, reload) {
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  const open = (step) => go(step.page, step.key === 'costs' ? { filter: 'missing' } : step.page === 'settings' ? { section: { ads: 'tiktok', analytics: 'google' }[step.key] || step.key } : {});
  return h('section', { class: 'block setup' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, done ? 'خطوات تخلّي الرقم مظبوط' : 'ابدأ من هنا'), h('p', { class: 'note' }, done ? `خلّصت ${done} من ${steps.length}` : 'ابدأ بالمتجر، والباقي كمّله براحتك. كل خطوة بتخلّي رقم الربح أدق.')),
      button('اخفيها', { kind: 'ghost', small: true, onClick: (event) => busy(event.currentTarget, async () => { await post('settings', { setup_hidden: true }); app.state.setup_hidden = true; await reload(); }) })),
    h('ol', null, steps.map((step) => h('li', { class: step.done ? 'done' : '' }, h('i', null, step.done ? icon('check', 15) : null),
      h('button', { type: 'button', onClick: () => open(step) }, h('strong', null, step.title), h('span', null, step.text))))),
    next ? button(next.title, { kind: 'primary', onClick: () => open(next) }) : null);
}

function campaignsBlock(campaigns, go) {
  const open = (item) => go('ads', { open: [item.platform, item.account_id, item.id].join('~') });
  const shownOnes = campaigns.length > 8 ? [...campaigns.slice(0, 4), ...campaigns.slice(-4)] : campaigns;
  return h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'مين بيكسّب ومين بيخسّر'), h('p', { class: 'note' }, 'ربح الحملة بعد تكلفة المنتجات والعمولة وصرفها')),
    button('كل الحملات', { kind: 'ghost', small: true, onClick: () => go('ads') })),
  shownOnes.length ? ranked(shownOnes, { value: (item) => item.result.amount, onPick: open, label: (item) => [platform(item.platform), h('span', { class: 'cut', dir: 'auto', title: item.name }, item.name)], cell: (item) => signed(item.result.amount, { places: 0 }) })
    : empty('مفيش حملات نقدر نحكم عليها', 'محتاجين صرف إعلانات وتكلفة المنتجات في نفس الفترة.'));
}

function productsBlock(products, go) {
  return h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'أكتر المنتجات مبيعًا'), h('p', { class: 'note' }, 'الربح هنا قبل الإعلانات والمصروفات')),
    button('كل المنتجات', { kind: 'ghost', small: true, onClick: () => go('products') })),
  table([
    { key: 'name', label: 'المنتج', cell: (row) => h('span', { class: 'cut', dir: 'auto', title: row.name }, row.name) },
    { key: 'units', label: 'اتباع', align: 'num', cell: (row) => count(row.units) },
    { key: 'sales', label: 'المبيعات', align: 'num', cell: (row) => money(row.sales, { bare: true, places: 0 }) },
    { key: 'profit', label: 'الربح', align: 'num', cell: (row) => row.known ? signed(row.profit, { calm: true, bare: true, places: 0 }) : h('button', { type: 'button', class: 'link', onClick: () => go('products', { filter: 'missing' }) }, 'اكتب التكلفة') },
  ], products, { onRow: () => go('products'), emptyText: 'مفيش مبيعات في الفترة دي.' }));
}

function monthsBlock(months, go) {
  if (months.length < 2) return null;
  const now = app.state.today.slice(0, 7);
  return h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', null, 'شهر بشهر'), button('التقارير', { kind: 'ghost', small: true, onClick: () => go('reports') })),
    table([
      { key: 'month', label: 'الشهر', cell: (row) => [monthText(row.month), row.month === now ? h('small', { class: 'soft' }, ' لحد النهارده') : null, row.complete ? null : [' ', tag('ناقص بيانات', 'warn')]] },
      { key: 'orders', label: 'الطلبات', align: 'num', cell: (row) => count(row.orders) },
      { key: 'sales', label: 'المبيعات', align: 'num', cell: (row) => money(row.sales, { bare: true, places: 0 }) },
      { key: 'cost', label: 'التكلفة والعمولة', align: 'num', cell: (row) => money(row.cost + row.fees, { bare: true, places: 0 }) },
      { key: 'ads', label: 'الإعلانات', align: 'num', cell: (row) => money(row.ads, { bare: true, places: 0 }) },
      { key: 'fixed', label: 'المصروفات', align: 'num', cell: (row) => money(row.fixed, { bare: true, places: 0 }) },
      { key: 'profit', label: 'الصافي', align: 'num strong', cell: (row) => signed(row.profit, { bare: true, always: false, places: 0 }) },
      { key: 'margin', label: 'من المبيعات', align: 'num', cell: (row) => percentText(row.margin) },
    ], [...months].reverse()));
}

export { noteLine };
