// Reading a file: choose it, check which column is which, then save.
import { h, icon, post, upload, dayText, counted } from './lib.js';
import { button, busy, dialog, field, notice, select, toast } from './ui.js';

const FIELDS = {
  ads: [['day', 'اليوم', true], ['campaign', 'اسم الحملة', true], ['spend', 'الصرف', true], ['impressions', 'مرات الظهور'], ['clicks', 'النقرات'],
    ['purchases', 'المشتريات'], ['value', 'قيمة المشتريات'], ['campaign_id', 'رقم الحملة'], ['account', 'اسم الحساب'], ['account_id', 'رقم الحساب'], ['currency', 'العملة'], ['platform', 'المنصة']],
  costs: [['name', 'اسم المنتج'], ['product_id', 'رقم المنتج'], ['amount', 'سعر الحساب', true], ['customers', 'لكام عميل'], ['currency', 'العملة']],
};
const TITLES = { ads: 'استيراد أرقام الإعلانات', costs: 'استيراد تكلفة المنتجات' };

export function importDialog(kind, onDone) {
  const box = dialog(TITLES[kind], [], { wide: true });
  chooseFile(kind, box, onDone);
}

function chooseFile(kind, box, onDone) {
  const trouble = h('div');
  const file = h('input', { type: 'file', accept: '.csv,.xlsx,.tsv,.txt', class: 'hidden-input', onChange: () => read(file.files[0]) });
  const drop = h('label', { class: 'drop' }, icon('file-up', 26), h('strong', null, 'اختار الملف أو اسحبه هنا'), h('small', null, 'CSV أو Excel (xlsx)'), file);
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); read(event.dataTransfer.files[0]); });
  async function read(chosen) {
    if (!chosen) return;
    trouble.replaceChildren(h('p', { class: 'soft' }, 'بنقرا الملف…'));
    try {
      check(await upload(`import/preview?kind=${kind}`, chosen), chosen.name, kind, box, onDone);
    } catch (error) {
      trouble.replaceChildren(notice('bad', error.message));
      file.value = '';
    }
  }
  box.body.replaceChildren(
    kind === 'ads' ? h('p', null, 'من مدير إعلانات تيك توك أو جوجل ادز، نزّل تقرير الحملات مقسّم «حسب اليوم» وفيه اسم الحملة والصرف والمشتريات وقيمتها.')
      : h('p', null, 'ملف فيه عمود لاسم المنتج أو رقمه، وعمود لسعر الحساب. ولو موجود: لكام عميل، والعملة.'), drop, trouble);
}

// Shows the first rows and what each column was taken for, before saving.
function check(found, name, kind, box, onDone) {
  const choices = [['', '—'], ...found.columns.map((label, index) => [index, label || `عمود ${index + 1}`])];
  const picks = Object.fromEntries(FIELDS[kind].map(([key]) => [key, select(choices, found.mapping[key] ?? '')]));
  const platform = kind === 'ads' ? select([['', 'اختار…'], ['tiktok', 'تيك توك'], ['google', 'جوجل ادز'], ...(found.mapping.platform !== undefined ? [['file', 'من عمود في الملف']] : [])], found.platform) : null;
  const currency = select([['', 'اختار…'], ['EGP', 'جنيه'], ['SAR', 'ريال'], ['USD', 'دولار'], ...(found.mapping.currency !== undefined ? [['file', 'من عمود في الملف']] : [])],
    kind === 'ads' ? found.currency : found.mapping.currency !== undefined ? 'file' : '');
  const trouble = h('div');
  const main = FIELDS[kind].filter(([, , needed]) => needed || kind === 'costs'), rest = FIELDS[kind].filter((item) => !main.includes(item));
  const row = ([key, label, needed]) => field(needed ? `${label} *` : label, picks[key]);
  const save = button('احفظ الأرقام', { kind: 'primary', onClick: (event) => busy(event.currentTarget, async () => {
    const mapping = Object.fromEntries(Object.entries(picks).filter(([, node]) => node.value !== '').map(([key, node]) => [key, Number(node.value)]));
    try {
      const done = await post('import/commit', { token: found.token, mapping, platform: platform?.value === 'file' ? '' : platform?.value, currency: currency.value === 'file' ? '' : currency.value });
      finished(done, kind, box, onDone);
    } catch (error) {
      trouble.replaceChildren(notice('bad', error.message));
    }
  }) });
  box.body.replaceChildren(
    h('p', null, h('bdi', null, h('strong', null, name)), h('small', null, ` ${counted(found.rows, 'صف واحد', 'صفين', 'صفوف', 'صف')}`)),
    h('div', { class: 'scroller' }, h('table', { class: 'sample' }, h('thead', null, h('tr', null, found.columns.map((label) => h('th', null, label)))),
      h('tbody', null, found.sample.map((cells) => h('tr', null, cells.map((cell) => h('td', null, h('span', { class: 'cut', dir: 'auto' }, cell)))))))),
    h('div', { class: 'fields' }, platform ? field('المنصة *', platform) : null, field('عملة المبالغ *', currency), main.map(row)),
    rest.length ? h('details', null, h('summary', null, 'باقي الأعمدة'), h('div', { class: 'fields' }, rest.map(row))) : null,
    trouble,
    h('div', { class: 'dialog-actions' }, save, button('ملف تاني', { onClick: () => chooseFile(kind, box, onDone) })));
}

function finished(done, kind, box, onDone) {
  box.close();
  if (kind === 'costs') {
    toast(`اتحفظت تكلفة ${counted(done.saved, 'منتج واحد', 'منتجين', 'منتجات', 'منتج')}.${done.skipped ? ` ${counted(done.skipped, 'صف', 'صفين', 'صفوف', 'صف')} من غير تكلفة أو اسم مطابق.` : ''}`);
  } else {
    toast(`اتحفظت أرقام ${counted(done.campaigns, 'حملة واحدة', 'حملتين', 'حملات', 'حملة')} من ${dayText(done.from)} لـ ${dayText(done.to)}.${done.kept ? ' الأيام المقروءة من الربط المباشر متلمستش.' : ''}`);
  }
  onDone?.();
}
