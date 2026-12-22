// What each product costs, and what one sale of it leaves.
import { h, icon, get, post, app, keep, money, moneyText, count, counted, percent, dayText } from '../lib.js';
import { button, busy, tile, tag, table, empty, segmented, input, signed, dialog, field, amountInput, currencySelect, toast, confirmBox } from '../ui.js';
import { importDialog } from '../import.js';

const pick = { show: 'all', text: '' };
let lastCurrency = 'EGP';
try { lastCurrency = JSON.parse(localStorage.getItem('terra:cost-currency')) || 'EGP'; } catch { /* first visit */ }

const number = (text) => {
  const plain = String(text).replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).replace('٫', '.').replace(/[,،٬\s]/g, '');
  return plain === '' ? null : Number.isFinite(Number(plain)) ? Number(plain) : NaN;
};
const perSar = (currency) => (currency === 'SAR' ? 1 : app.state.rates[currency]?.per_sar || null);

// Riyals that one customer costs, or null while something is missing.
function unitCost(amount, currency, customers) {
  const [paid, shared, rate] = [number(amount), number(customers), perSar(currency)];
  return paid === null || Number.isNaN(paid) || paid < 0 || !shared || shared < 1 || !rate ? null : paid / shared / rate;
}

export async function draw({ query, period, reload, go }) {
  const data = await get('products', period);
  if (query.filter) Object.assign(pick, { show: query.filter, text: '' });
  if (!data.products.length) {
    return empty('لسه مفيش منتجات', 'المنتجات بتتقرا لوحدها أول ما تربط المتجر.', button('اربط المتجر', { kind: 'primary', onClick: () => go('settings', { section: 'store' }) }));
  }
  const items = data.products;
  const listed = items.filter((item) => item.status === 'active' || item.units);
  const missing = items.filter((item) => !item.cost_entry && (item.status === 'active' || item.units));
  const below = items.filter((item) => item.status === 'active' && item.sale_profit !== null && item.sale_profit < 0);
  const { totals } = data;
  const holder = h('div', { class: 'stack' });
  const show = () => {
    const words = pick.text.trim().toLowerCase();
    const named = (list) => list.filter((item) => !words || item.name.toLowerCase().includes(words));
    if (pick.show === 'missing') holder.replaceChildren(quickEntry(named(missing), reload));
    else holder.replaceChildren(productsTable(named(pick.show === 'below' ? below : words ? items : listed), totals, reload));
  };
  show();
  return [
    h('div', { class: 'tiles' },
      tile('مبيعات المنتجات', money(totals.sales), { note: `${counted(Math.round(totals.units), 'قطعة', 'قطعتين', 'قطع', 'قطعة')} اتباعت` }),
      tile('بعد التكلفة والعمولة', missing.length && totals.known_cost_share < 1 ? h('span', { class: 'none' }, '—') : money(totals.left_before_ads), { note: missing.length && totals.known_cost_share < 1 ? 'كمّل التكلفة عشان يظهر' : 'قبل الإعلانات والمصروفات' }),
      tile('إعلانات كل طلب', money(totals.ad_per_order), { note: 'قارنه بالباقي من البيعة' }),
      tile('منتجات من غير تكلفة', count(missing.length), { note: missing.length ? h('button', { type: 'button', class: 'link', onClick: () => { pick.show = 'missing'; reload(); } }, 'اكتبها دلوقتي') : 'كله مكتوب' })),
    h('section', { class: 'block' },
      h('div', { class: 'block-head' }, h('div', { class: 'toolbar' },
        segmented([['all', `الكل (${listed.length})`], ['missing', `من غير تكلفة (${missing.length})`], ['below', `بيخسّر في البيعة (${below.length})`]], pick.show, (key) => { pick.show = key; reload(); }, 'المنتجات'),
        input({ type: 'search', placeholder: 'دوّر باسم المنتج', value: pick.text, 'aria-label': 'دوّر باسم المنتج', onInput: (event) => { pick.text = event.target.value; show(); } })),
      button('استورد التكلفة من ملف', { name: 'file-up', small: true, onClick: () => importDialog('costs', reload) })),
      holder),
  ];
}

function productsTable(rows, totals, reload) {
  return h('div', null, table([
    { key: 'name', label: 'المنتج', value: (row) => row.name, cell: (row) => h('div', { class: 'who wide' }, h('span', { class: 'cut', dir: 'auto', title: row.name }, row.name),
      row.in_store && row.status === 'active' ? null : h('div', null, tag(row.in_store ? 'مخفي في المتجر' : 'اتشال من المتجر', 'faint'))) },
    { key: 'price', label: 'السعر', align: 'num', value: (row) => row.price, cell: (row) => money(row.price, { bare: true, places: 2 }) },
    { key: 'cost', label: 'تكلفة العميل', align: 'num', value: (row) => row.unit_cost, cell: (row) => h('button', { type: 'button', class: `edit${row.cost_entry ? '' : ' ask'}`, title: row.cost_entry ? entryText(row.cost_entry) : null, onClick: () => editCost(row, reload) },
      row.cost_entry ? money(row.unit_cost, { bare: true, places: 2 }) : h('span', null, 'اكتبها'), icon('pencil', 14)) },
    { key: 'fee', label: 'العمولة', align: 'num', value: (row) => row.sale_fee, cell: (row) => money(row.sale_fee, { bare: true, places: 2 }) },
    { key: 'left', label: 'الباقي من البيعة', hint: 'أقصى مبلغ ينفع يروح إعلانات للبيعة الواحدة', align: 'num strong', value: (row) => row.sale_profit, cell: (row) => (row.sale_profit === null ? h('span', { class: 'none' }, '—') : signed(row.sale_profit, { calm: true, bare: true, places: 2 })) },
    { key: 'units', label: 'اتباع', edge: true, align: 'num', value: (row) => row.units, cell: (row) => count(row.units) },
    { key: 'sales', label: 'المبيعات', align: 'num', value: (row) => row.sales, cell: (row) => money(row.sales, { bare: true, places: 0 }) },
    { key: 'profit', label: 'الربح', align: 'num', value: (row) => row.profit, cell: (row) => (row.profit === null ? h('span', { class: 'none' }, '—') : signed(row.profit, { calm: true, bare: true, places: 0 })) },
    { key: 'margin', label: 'نسبة الربح', hint: 'الربح من كل 100 ريال مبيعات', align: 'num', value: (row) => row.margin, cell: (row) => percent(row.margin) },
  ], rows, { caption: 'المنتجات', sort: ['sales', -1], limit: 50, emptyText: 'مفيش منتجات بالاختيار ده.' }),
  h('p', { class: 'note' }, '«الباقي من البيعة» هو السعر ناقص تكلفة العميل والعمولة، يعني أقصى مبلغ ينفع يروح إعلانات للبيعة الواحدة.',
    totals.ad_per_order ? ` الطلب دلوقتي بياخد في المتوسط ${moneyText(totals.ad_per_order)} إعلانات.` : ''));
}

const entryText = (entry) => `${moneyText(entry.amount, { currency: entry.currency })}${entry.customers > 1 ? ` ÷ ${counted(entry.customers, 'عميل', 'عميلين', 'عملاء', 'عميل')}` : ''}`;

// One line per product, saved as soon as the owner leaves it.
function quickEntry(rows, reload) {
  if (!rows.length) return empty('كل المنتجات ليها تكلفة', 'لو سعر حساب اتغيّر، افتح المنتج من «الكل» واكتب السعر الجديد من تاريخه.');
  const left = h('strong', null, String(rows.length));
  let waiting = rows.length;
  const lines = rows.map((row) => {
    const amount = amountInput({ placeholder: '0', 'aria-label': `تكلفة ${row.name}` });
    const customers = amountInput({ value: '1', 'aria-label': `عدد عملاء ${row.name}` });
    const currency = currencySelect(lastCurrency);
    const unit = h('td', { class: 'num' }), after = h('td', { class: 'num strong' }), mark = h('td', { class: 'mark-cell' });
    let saved = '';
    const recount = () => {
      const cost = unitCost(amount.value, currency.value, customers.value);
      unit.replaceChildren(cost === null ? h('span', { class: 'none' }, '—') : money(cost, { bare: true, places: 2 }));
      after.replaceChildren(cost === null || row.price === null ? h('span', { class: 'none' }, '—') : signed(row.price - cost - (row.sale_fee || 0), { calm: true, bare: true, places: 2 }));
    };
    const store = async () => {
      const body = { product_id: row.id, amount: amount.value, currency: currency.value, customers: customers.value };
      const now = JSON.stringify(body);
      if (unitCost(amount.value, currency.value, customers.value) === null || now === saved) return;
      mark.replaceChildren(h('small', null, 'بيتحفظ…'));
      try {
        await post('costs', body);
        if (!saved) { waiting -= 1; left.textContent = String(waiting); }
        saved = now;
        keep('cost-currency', lastCurrency = currency.value);
        mark.replaceChildren(tag('اتحفظ', 'good', 'check'));
      } catch (error) {
        mark.replaceChildren(h('small', { class: 'negative' }, error.message));
      }
    };
    for (const node of [amount, customers]) node.addEventListener('input', recount);
    currency.addEventListener('change', recount);
    const line = h('tr', null, h('td', null, h('div', { class: 'who wide' }, h('span', { class: 'cut', dir: 'auto', title: row.name }, row.name), h('small', null, 'السعر ', money(row.price, { places: 2 })))),
      h('td', null, h('div', { class: 'joined tight' }, amount, currency)), h('td', null, h('div', { class: 'few' }, customers)), unit, after, mark);
    line.addEventListener('focusout', (event) => { if (!line.contains(event.relatedTarget)) store(); });
    line.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const next = line.nextElementSibling?.querySelector('input');
      if (next) next.focus(); else store();
    });
    recount();
    return line;
  });
  return h('div', null,
    h('p', { class: 'note' }, 'اكتب سعر الحساب زي ما بتشتريه، وبيتباع لكام عميل. مثلًا حساب بـ 260 جنيه على 5 عملاء. اللي بيكلّفك صفر اكتبه 0. كل سطر بيتحفظ لوحده لما تنزل للي بعده.'),
    h('div', { class: 'scroller' }, h('table', { class: 'entry' }, h('thead', null, h('tr', null, h('th', null, 'المنتج'), h('th', null, 'سعر الحساب'), h('th', null, 'لكام عميل'),
      h('th', { class: 'num' }, 'تكلفة العميل'), h('th', { class: 'num' }, 'الباقي من البيعة'), h('th'))), h('tbody', null, lines))),
    h('div', { class: 'dialog-actions' }, button('خلّصت', { kind: 'primary', onClick: () => { pick.show = 'all'; reload(); } }), h('p', { class: 'note' }, 'فاضل ', left, ' من غير تكلفة')));
}

function editCost(row, reload) {
  const now = row.cost_entry;
  const amount = amountInput({ value: now ? String(now.amount) : '', placeholder: '0', 'aria-label': 'سعر الحساب' });
  const customers = amountInput({ value: String(now?.customers || 1) });
  const currency = currencySelect(now?.currency || lastCurrency);
  const answer = h('div', { class: 'answer' });
  const date = h('input', { type: 'date', value: app.state.today, 'aria-label': 'من يوم' });
  const since = now ? h('fieldset', { class: 'choices' }, h('legend', null, 'الرقم ده ينطبق على إيه؟'),
    h('label', null, h('input', { type: 'radio', name: 'since', value: 'from', required: true }), h('span', null, 'السعر اتغيّر من يوم ', date, h('small', null, 'الطلبات اللي قبله تفضل بالتكلفة القديمة'))),
    h('label', null, h('input', { type: 'radio', name: 'since', value: 'all' }), h('span', null, 'كان مكتوب غلط، صلّحه على كل الطلبات', h('small', null, 'التكلفة القديمة هتتشال خالص')))) : null;
  const recount = () => {
    const cost = unitCost(amount.value, currency.value, customers.value);
    const left = cost === null || row.price === null ? null : row.price - cost - (row.sale_fee || 0);
    answer.replaceChildren(...(cost === null ? [h('span', { class: 'soft' }, 'اكتب السعر عشان نحسبها.')] : [
      h('div', null, 'كل عميل بيكلّفك ', h('strong', null, money(cost, { places: 2 }))),
      left === null ? null : h('div', null, `البيعة بـ ${moneyText(row.price, { places: 2 })} بتسيب `, h('strong', null, signed(left, { places: 2 })), row.sale_fee ? ' بعد العمولة' : '')].filter(Boolean)));
  };
  const form = h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    const choice = new FormData(form).get('since');
    busy(event.submitter, async () => {
      await post('costs', { product_id: row.id, amount: amount.value, currency: currency.value, customers: customers.value, ...(choice === 'from' ? { valid_from: date.value } : {}), ...(choice === 'all' ? { replace_all: true } : {}) });
      keep('cost-currency', lastCurrency = currency.value);
      box.close();
      toast('التكلفة اتحفظت.');
      reload({ quiet: true });
    });
  } },
  h('div', { class: 'form-row' }, field('سعر الحساب عليك', h('div', { class: 'joined tight' }, amount, currency)), field('بيتباع لكام عميل', customers, { hint: 'لو كل عميل بياخد حساب لوحده اكتب 1' })),
  answer, since,
  row.history.length > 1 ? h('div', null, h('h3', null, 'الأسعار المكتوبة'), h('ul', { class: 'lines' }, row.history.map((item) => h('li', null,
    h('span', null, item.valid_from <= '2000-01-01' ? 'من الأول' : `من ${dayText(item.valid_from)}`), h('strong', null, entryText(item)),
    button('', { name: 'trash-2', kind: 'ghost', small: true, title: 'شيل السعر ده', onClick: (event) => busy(event.currentTarget, async () => {
      await post('costs/drop', { id: item.id });
      box.close();
      reload({ quiet: true });
    }) }))))) : null,
  h('div', { class: 'dialog-actions' }, button('احفظ التكلفة', { kind: 'primary', type: 'submit' }), button('إلغاء', { onClick: () => box.close() }),
    now && row.history.length === 1 ? button('شيل التكلفة', { kind: 'ghost', onClick: async (event) => {
      if (await confirmBox('تشيل تكلفة المنتج؟', 'المنتج هيرجع من غير تكلفة، وربحه هيبقى مش معروف.', 'شيلها', { danger: true })) {
        await busy(event.target.closest('button') || form.querySelector('button'), () => post('costs/drop', { id: row.history[0].id }));
        box.close();
        reload({ quiet: true });
      }
    } }) : null));
  for (const node of [amount, customers]) node.addEventListener('input', recount);
  currency.addEventListener('change', recount);
  const box = dialog(row.name, form);
  recount();
  amount.focus();
  amount.select();
}
