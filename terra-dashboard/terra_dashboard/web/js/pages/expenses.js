// Fixed monthly expenses: rent, salaries, subscriptions.
import { h, get, post, app, money, moneyText, monthText, percentText, MONTHS } from '../lib.js';
import { button, busy, tile, tag, table, empty, dialog, field, input, amountInput, currencySelect, select, toast, confirmBox } from '../ui.js';
import { monthBars } from '../charts.js';

export async function draw({ reload }) {
  const data = await get('expenses');
  const { items, months, month, recent } = data;
  const add = button('ضيف مصروف', { kind: 'primary', name: 'plus', onClick: () => edit(null, data, reload) });
  if (!items.length) {
    return empty(data.none ? 'كاتب إن مفيش مصروفات ثابتة' : 'لسه مفيش مصروفات مكتوبة',
      'مرتبات، اشتراك المتجر، أدوات، إيجار، نت. اكتب المبلغ مرة واحدة وهيتخصم من ربح كل يوم لوحده.',
      h('div', { class: 'actions' }, add, data.none ? null : button('معنديش مصروفات ثابتة', { onClick: (event) => busy(event.currentTarget, async () => {
        await post('settings', { no_expenses: true });
        reload();
      }) })));
  }
  const now = months.find((item) => item.month === month);
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return [
    h('div', { class: 'tiles' },
      tile(`مصروفات ${monthText(month)}`, money(now.total)),
      tile('يعني كل يوم', money(now.total / days), { note: 'بتتخصم من ربح اليوم' }),
      tile('نصيب الطلب الواحد', money(recent.orders ? recent.fixed / recent.orders : null), { note: 'متوسط آخر 30 يوم' }),
      tile('من المبيعات', percentText(recent.sales ? recent.fixed / recent.sales : null, 1), { note: 'متوسط آخر 30 يوم' })),
    h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('div', null, h('h2', null, 'المصروفات'), h('p', { class: 'note' }, 'المبلغ بيتقسم على أيام الشهر بالتساوي')), add), itemsTable(data, reload)),
    monthBars('المصروفات شهر بشهر', months, {
      note: 'الشهور الجاية محسوبة على المكتوب دلوقتي', value: (item) => item.total, current: (item) => item.month === month,
      name: (item) => MONTHS[Number(item.month.slice(5, 7)) - 1], lines: (item) => [...Object.entries(item.kinds).map(([kind, value]) => [kind, moneyText(value, { places: 0 })]), ['المجموع', moneyText(item.total, { places: 0 })]],
      head: ['الشهر', 'المجموع'], rows: () => months.map((item) => [monthText(item.month), moneyText(item.total, { places: 0 })]),
    }),
  ];
}

const span = (item) => (item.end_month === item.start_month ? `${monthText(item.start_month)} بس` : item.end_month ? `من ${monthText(item.start_month)} لـ ${monthText(item.end_month)}` : `من ${monthText(item.start_month)} ومستمر`);

function itemsTable(data, reload) {
  return table([
    { key: 'name', label: 'المصروف', value: (row) => row.name, cell: (row) => h('div', null, row.name, row.note ? h('small', null, h('br'), row.note) : null) },
    { key: 'category', label: 'النوع', value: (row) => row.category, cell: (row) => row.category },
    { key: 'amount', label: 'المبلغ', cell: (row) => money(row.amount, { currency: row.currency }), align: 'num' },
    { key: 'sar', label: 'بعملة العرض', value: (row) => row.sar, cell: (row) => money(row.sar), align: 'num' },
    { key: 'span', label: 'الفترة', value: (row) => row.start_month, cell: (row) => [span(row), ' ', row.active ? null : tag(row.start_month > data.month ? 'لسه مبدأش' : 'خلص', 'faint')] },
    { key: 'do', label: '', cell: (row) => h('div', { class: 'controls' }, button('عدّل', { name: 'pencil', small: true, onClick: () => edit(row, data, reload) }), button('', { name: 'trash-2', kind: 'ghost', small: true, title: 'امسح', onClick: () => remove(row, reload) })) },
  ], data.items, { sort: ['sar', -1], caption: 'المصروفات' });
}

async function remove(row, reload) {
  const agreed = await confirmBox(`تمسح «${row.name}»؟`, 'هيتشال من الشهور اللي فاتت كمان، وأرباحها هتتغيّر. لو بطّلت تدفعه بس، افتح «عدّل» واختار آخر شهر دفعته.', 'امسحه', { danger: true });
  if (!agreed) return;
  try {
    await post('expenses/drop', { id: row.id });
    toast('المصروف اتمسح.');
    reload({ quiet: true });
  } catch (error) { toast(error.message, 'bad'); }
}

function monthSelect(chosen, props, none) {
  const [year, number] = app.state.today.split('-').map(Number);
  const list = new Set(chosen ? [chosen] : []);
  for (let index = -24; index <= 12; index += 1) {
    const at = year * 12 + number - 1 + index;
    list.add(`${Math.floor(at / 12)}-${String(at % 12 + 1).padStart(2, '0')}`);
  }
  return select([...(none ? [['', none]] : []), ...[...list].sort().reverse().map((month) => [month, monthText(month)])], chosen || '', props);
}

function edit(row, data, reload) {
  const once = Boolean(row) && row.start_month === row.end_month;
  const name = input({ value: row?.name || '', placeholder: 'مثلًا: مرتب خدمة العملاء', maxlength: 80 });
  const amount = amountInput({ value: row ? String(row.amount) : '', placeholder: '0' });
  const currency = currencySelect(row?.currency || 'EGP');
  const kind = select(data.kinds.map((item) => [item, item]), row?.category || data.kinds[0]);
  const how = select([['monthly', 'كل شهر'], ['once', 'مرة واحدة']], once ? 'once' : 'monthly');
  const start = monthSelect(row?.start_month || data.month), end = monthSelect(once ? '' : row?.end_month, {}, 'مستمر');
  const note = input({ value: row?.note || '', maxlength: 200 });
  const endField = field('آخر شهر', end, { hint: 'سيبه «مستمر» لو لسه بتدفعه' });
  const startLabel = h('span', { class: 'field-label' });
  const startField = h('label', { class: 'field' }, startLabel, start);
  const arrange = () => { endField.hidden = how.value === 'once'; startLabel.textContent = how.value === 'once' ? 'الشهر' : 'أول شهر'; };
  how.addEventListener('change', arrange);
  arrange();
  const box = dialog(row ? 'عدّل المصروف' : 'مصروف جديد', h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await post('expenses', { id: row?.id, name: name.value, category: kind.value, amount: amount.value, currency: currency.value, start_month: start.value, end_month: how.value === 'once' ? start.value : end.value, note: note.value });
      box.close();
      toast('المصروف اتحفظ.');
      reload({ quiet: true });
    });
  } },
  field('المصروف', name),
  h('div', { class: 'form-row' }, field('المبلغ', h('div', { class: 'joined tight' }, amount, currency)), field('بيتدفع', how)),
  h('div', { class: 'form-row' }, startField, endField),
  h('div', { class: 'form-row' }, field('النوع', kind), field('ملاحظة (لو حابب)', note)),
  h('div', { class: 'dialog-actions' }, button('احفظ', { kind: 'primary', type: 'submit' }), button('إلغاء', { onClick: () => box.close() }))));
  name.focus();
}
