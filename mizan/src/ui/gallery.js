// Dev-only component gallery (not part of the app bundle). Open gallery.html via scripts/serve.mjs.
// ?shell=mobile|desktop renders only the fake app shell (used inside the preview iframes).
import { h } from './dom.js';
import { icon } from './icons.js';
import * as fmt from './format.js';
import { openModal, confirmDialog } from './components/modal.js';
import { toast } from './components/toast.js';
import {
  field, input, amountInput, quantityInput, select, dateInput, textarea, toggle, segmented, chips, readForm, setErrors, formActions,
} from './components/form.js';
import {
  card, statCard, badge, emptyState, button, iconButton, sectionTitle, listItem, amountText, kv, tabs, alertBox, progressBar, ring, pageHeader, details,
} from './components/widgets.js';
import { donutChart, barChart, lineChart, legend, sparkline } from './components/charts.js';
import { ICON_NAMES } from './icons.js';
import { ASSET_CLASSES } from '../core/constants.js';

const params = new URLSearchParams(location.search);
const shellMode = params.get('shell');
const egp = (n) => Math.round(n * 100);

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelectorAll('iframe.shell-frame').forEach((f) => {
    try { f.contentDocument.documentElement.dataset.theme = t; } catch { /* cross-origin */ }
  });
}
applyTheme(params.get('theme') || 'light');
if (params.get('digits') === 'arab') fmt.setFormatOptions({ digits: 'arab' });

/* ------------------------------------------------------------------ sample data */
const MONTHS = ['يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']; // oldest first
const income = [28000, 28000, 31500, 28000, 34000, 28000].map(egp);
const food = [6200, 6900, 7400, 6100, 8800, 7200].map(egp);
const bills = [3100, 3300, 3000, 3600, 3400, 3900].map(egp);
const rent = [9000, 9000, 9000, 9000, 9000, 9000].map(egp);
const other = [4100, 3500, 5200, 4800, 6300, 5100].map(egp);
const NET_LABELS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const NET = [412000, 431500, 440200, 462000, 458300, 489000, 512400, 530100, 561000, 583500, 612800, 648200].map(egp);
const alloc = [
  ['islamic_savings', 185000], ['money_market', 142000], ['gold', 96000], ['equity_fund', 74000], ['real_estate', 120000],
].map(([k, v]) => ({ label: ASSET_CLASSES[k].short, value: egp(v), color: ASSET_CLASSES[k].color }));
const allocTotal = alloc.reduce((a, b) => a + b.value, 0);

const TX = [
  { icon: '🛒', bg: '#fde8d7', title: 'سوبر ماركت كارفور', sub: 'طعام وشراب · اليوم · البنك الأهلي', amt: -egp(1385.5) },
  { icon: '💼', bg: '#dcf5e7', title: 'راتب ديسمبر', sub: 'دخل · 1 ديسمبر · حساب الراتب', amt: egp(28000) },
  { icon: '⚡', bg: '#fdf1c9', title: 'فاتورة الكهرباء', sub: 'فواتير · أمس · نقدي', amt: -egp(640) },
  { icon: '🤲', bg: '#e6e0fa', title: 'صدقة جارية', sub: 'صدقات · قبل 3 أيام · فودافون كاش', amt: -egp(500) },
];

/* ------------------------------------------------------------------ shell preview */
const NAV = [['home', 'الرئيسية'], ['list', 'المعاملات'], ['pie', 'وزّع فلوسك'], ['more', 'المزيد']];
const SIDE = [['home', 'الرئيسية'], ['list', 'المعاملات'], ['pie', 'وزّع فلوسك'], ['chart', 'الاستثمارات'], ['bank', 'الحسابات'], ['wallet', 'الميزانية'], ['moon', 'الزكاة'], ['target', 'الأهداف'], ['handshake', 'الديون'], ['scale', 'التقارير'], ['book', 'تعلّم'], ['settings', 'الإعدادات']];

function shellPage() {
  return h('div.page',
    pageHeader({ title: 'الرئيسية', subtitle: 'الأربعاء 9 ديسمبر 2026 · 29 جمادى الآخرة 1448 هـ' }),
    card({
      tone: 'primary', title: 'صافي ثروتك', icon: 'scale',
      children: [h('div.amount-big', amountText(egp(648200), { tone: 'neutral', big: true })), h('div.small.muted', 'زادت 5.8% عن الشهر الماضي')],
    }),
    h('div.grid-stats',
      statCard({ label: 'سيولة التشغيل', value: amountText(egp(42500), { tone: 'neutral' }), sub: 'تكفي 18 يومًا', icon: 'wallet', tone: 'primary' }),
      statCard({ label: 'صندوق الطوارئ', value: amountText(egp(142000), { tone: 'neutral' }), sub: '4.2 من 6 شهور', icon: 'shield', tone: 'success' }),
      statCard({ label: 'فلوس مركونة', value: amountText(egp(86000), { tone: 'neutral' }), sub: 'تخسر 1,450 ج.م شهريًا', icon: 'sparkles', tone: 'gold' }),
      statCard({ label: 'زكاة مستحقة', value: amountText(egp(9840), { tone: 'neutral' }), sub: 'بعد 41 يومًا', icon: 'moon', tone: 'info' })),
    h('section.section', sectionTitle('آخر المعاملات', { label: 'عرض الكل' }),
      card({ cls: 'list-card', children: h('div.list', TX.slice(0, 3).map((t) => listItem({ icon: t.icon, iconBg: t.bg, title: t.title, subtitle: t.sub, trailing: amountText(t.amt, { signed: true }) }))) })));
}

function shellPreview(kind) {
  const nav = h('nav.bottom-nav', { ariaLabel: 'التنقل الرئيسي' },
    NAV.slice(0, 2).map(([ic, label], i) => h('a.bottom-nav-item', { href: '#', class: i === 0 ? 'is-active' : '', attrs: { 'aria-current': i === 0 ? 'page' : null } }, icon(ic, { size: 22 }), label)),
    h('span.bottom-nav-spacer'),
    NAV.slice(2).map(([ic, label]) => h('a.bottom-nav-item', { href: '#' }, icon(ic, { size: 22 }), label)));
  const fab = h('button.fab', { type: 'button', ariaLabel: 'إضافة معاملة', onClick: () => toast('فتح نموذج الإضافة السريعة', { type: 'info' }) }, icon('plus', { size: 28 }));
  const sidebar = h('aside.app-sidebar',
    h('div.sidebar-brand', h('span.brand-mark', icon('scale', { size: 20 })), h('div', h('div.sidebar-brand-name', 'ميزان'), h('div.sidebar-brand-tag', 'كل جنيه له مكان'))),
    h('nav.sidebar-nav', SIDE.map(([ic, label], i) => h('a.sidebar-link', { href: '#', class: i === 0 ? 'is-active' : '' }, icon(ic, { size: 20 }), label))),
    h('div.sidebar-foot', h('a.sidebar-link', { href: '#' }, icon('eye', { size: 20 }), 'إخفاء المبالغ')));
  const topbar = h('header.app-topbar',
    h('a.topbar-brand', { href: '#' }, h('span.brand-mark', icon('scale', { size: 20 })), 'ميزان'),
    h('div.topbar-spacer'),
    h('div.topbar-actions', iconButton('eye', { label: 'إخفاء المبالغ' }), iconButton('moon', { label: 'الوضع الداكن' }), iconButton('more', { label: 'المزيد', cls: 'more-btn' })));
  return h('div.app', sidebar, h('div.app-main', topbar, h('main.app-content', shellPage())), nav, fab);
}

/* ------------------------------------------------------------------ gallery sections */
function openSampleForm() {
  const amount = amountInput({ name: 'amount', autofocus: true });
  const form = h('form.form', { noValidate: true, onSubmit: (e) => {
    e.preventDefault();
    const v = readForm(form);
    const errors = {};
    if (v.amount === null) errors.amount = 'اكتب المبلغ';
    if (!v.account) errors.account = 'اختر الحساب';
    setErrors(form, errors);
    if (!Object.keys(errors).length) { toast(`تم الحفظ: ${fmt.money(v.amount)}`, { type: 'success', action: { label: 'تراجع', onClick: () => toast('تم التراجع') } }); handle.close(); }
  } },
  segmented({ name: 'type', value: 'expense', options: [{ value: 'expense', label: 'مصروف', icon: 'arrowUp' }, { value: 'income', label: 'دخل', icon: 'arrowDown' }, { value: 'transfer', label: 'تحويل', icon: 'transfer' }] }),
  field({ label: 'المبلغ', control: amount, name: 'amount' }),
  field({ label: 'الحساب', name: 'account', control: select({ name: 'account', placeholder: 'اختر الحساب', options: [{ value: 'a', label: 'البنك الأهلي - جاري' }, { value: 'b', label: 'فودافون كاش' }, { value: 'c', label: 'نقدي' }] }) }),
  field({ label: 'التاريخ', name: 'date', control: dateInput({ name: 'date', value: '2026-12-09' }) }),
  formActions({ submitLabel: 'حفظ', onCancel: () => handle.close() }));
  const handle = openModal({ title: 'إضافة مصروف', body: form, size: 'md' });
}

function buttonsSection() {
  const variants = ['primary', 'secondary', 'soft', 'ghost', 'gold', 'danger'];
  return h('section.section', sectionTitle('الأزرار'),
    card({ children: h('div.stack',
      h('div.row', variants.map((v) => button(v === 'primary' ? 'حفظ' : v === 'danger' ? 'حذف' : v === 'gold' ? 'ترقية' : v === 'secondary' ? 'إلغاء' : v === 'soft' ? 'تفاصيل' : 'مزيد', { variant: v, icon: v === 'primary' ? 'check' : v === 'danger' ? 'trash' : undefined }))),
      h('div.row', button('صغير', { size: 'sm' }), button('متوسط'), button('كبير', { size: 'lg', icon: 'plus' }), button('معطّل', { disabled: true }),
        iconButton('edit', { label: 'تعديل', variant: 'soft' }), iconButton('trash', { label: 'حذف', variant: 'danger' }), iconButton('search', { label: 'بحث' })),
      button('زر بعرض كامل', { block: true, variant: 'primary', size: 'lg', icon: 'plus' }))
    }));
}

function amountsAndBadges() {
  return h('section.section', sectionTitle('المبالغ والشارات'),
    card({ children: h('div.stack',
      h('div.row', amountText(egp(12500), { tone: 'in', signed: true }), amountText(-egp(3480.75), { tone: 'out', signed: true }), amountText(egp(250000), { tone: 'neutral' }), amountText(egp(1250000), { tone: 'neutral', compact: true })),
      amountText(egp(648200), { tone: 'neutral', big: true }),
      h('div.row', badge('محايد'), badge('متوافق', 'success'), badge('يحتاج مراجعة', 'warning'), badge('غير متوافق', 'danger'), badge('معلومة', 'info'), badge('ذهب', 'gold'), badge('أساسي', 'primary')),
      h('div.stack-sm', kv('الراتب', amountText(egp(28000), { tone: 'in' })), kv('المصروفات', amountText(-egp(21400), { tone: 'out' })), kv('المتبقي', amountText(egp(6600), { tone: 'neutral' }))))
    }));
}

function statsSection() {
  return h('section.section', sectionTitle('بطاقات الإحصاء'),
    h('div.grid-stats',
      statCard({ label: 'صافي الثروة', value: amountText(egp(648200), { tone: 'neutral' }), sub: '+5.8% هذا الشهر', icon: 'trendingUp', tone: 'primary' }),
      statCard({ label: 'دخل الشهر', value: amountText(egp(28000), { tone: 'in', signed: true }), sub: 'من مصدرين', icon: 'arrowDown', tone: 'success' }),
      statCard({ label: 'مصروف الشهر', value: amountText(egp(21400), { tone: 'neutral' }), sub: 'أعلى بـ 12% من المعتاد', icon: 'arrowUp', tone: 'warning' }),
      statCard({ label: 'ديون عليّ', value: amountText(egp(15000), { tone: 'out' }), sub: 'قسط الجمعية 2,500 ج.م', icon: 'handshake', tone: 'danger' })));
}

function cardsAndLists() {
  return h('section.section', sectionTitle('البطاقات وعناصر القوائم'),
    h('div.grid-2',
      card({ title: 'آخر المعاملات', subtitle: 'ديسمبر 2026', icon: 'list', cls: 'list-card', actions: button('الكل', { variant: 'ghost', size: 'sm' }),
        children: h('div.list', TX.map((t, i) => listItem({ icon: t.icon, iconBg: t.bg, title: t.title, subtitle: t.sub, trailing: amountText(t.amt, { signed: true }), trailingSub: i === 0 ? 'قبل ساعة' : undefined, onClick: () => toast(t.title), badges: i === 1 ? [badge('متكرر', 'info')] : undefined }))) }),
      h('div.stack',
        card({ title: 'نصيحة اليوم', tone: 'gold', icon: 'sparkles', children: h('p', 'عندك 86,000 ج.م مركونة في الحساب الجاري. تحويلها لصندوق نقدي إسلامي يكسّبك حوالي 1,200 ج.م شهريًا بإذن الله.') }),
        card({ title: 'بطاقة عادية', subtitle: 'عنوان فرعي', children: h('p.muted', 'نص توضيحي داخل بطاقة بدون أيقونة ولا إجراءات.') }),
        card({ title: 'تحذير', tone: 'danger', icon: 'alert', children: h('p', 'رصيد حساب الراتب أقل من مصروف الأسبوع القادم.') }))));
}

function tabsAlerts() {
  const panel = h('p.muted.small', 'المحتوى: كل المعاملات');
  const t = tabs({ items: [{ id: 'all', label: 'الكل', count: 48 }, { id: 'in', label: 'دخل', count: 6 }, { id: 'out', label: 'مصروف', count: 39 }, { id: 'tr', label: 'تحويل', count: 3 }], active: 'all', onChange: (id) => { panel.textContent = `المحتوى: ${id}`; } });
  return h('section.section', sectionTitle('التبويبات والتنبيهات'),
    card({ children: h('div.stack', t, panel,
      alertBox({ tone: 'info', title: 'معلومة', message: 'الأسعار المعروضة استرشادية وتُحدَّث يدويًا.' }),
      alertBox({ tone: 'success', title: 'تم', message: 'اكتمل حول الزكاة، يمكنك إخراجها الآن.', action: { label: 'أخرج الزكاة', onClick: () => toast('فتح النموذج') } }),
      alertBox({ tone: 'warning', title: 'انتبه', message: 'سيولتك أقل من هدف صندوق الطوارئ.' }),
      alertBox({ tone: 'danger', title: 'خطأ', message: 'تعذر حفظ الملف. نزّل نسخة احتياطية قبل المتابعة.' })) }));
}

function progressSection() {
  return h('section.section', sectionTitle('التقدم والحلقات والفراغ'),
    h('div.grid-2',
      card({ title: 'أهداف', children: h('div.stack',
        h('div.stack-sm', h('div.row.row-between', h('strong', 'حج 2028'), h('span.small.muted', '62%')), progressBar({ value: 62, max: 100 })),
        h('div.stack-sm', h('div.row.row-between', h('strong', 'جهاز لابتوب'), h('span.small.muted', '88%')), progressBar({ value: 88, max: 100, tone: 'success' })),
        h('div.stack-sm', h('div.row.row-between', h('strong', 'ميزانية الطعام'), h('span.small.muted', '96%')), progressBar({ value: 96, max: 100, tone: 'warning' })),
        h('div.stack-sm', h('div.row.row-between', h('strong', 'ميزانية الترفيه'), h('span.small.muted', '122%')), progressBar({ value: 122, max: 100, tone: 'danger' })),
        h('div.row', ring({ value: 62, max: 100 }), ring({ value: 88, max: 100, tone: 'success', size: 64 }), ring({ value: 35, max: 100, tone: 'gold', size: 88, label: '4.2 شهر' }), ring({ value: 15, max: 100, tone: 'danger', size: 56 }), sparkline({ values: NET.slice(-8) }))) }),
      card({ children: emptyState({ icon: 'wallet', title: 'لا توجد معاملات بعد', message: 'سجّل أول مصروف أو دخل في ثواني، وميزان يرتّب الباقي.', action: { label: 'أضف معاملة', icon: 'plus', onClick: () => openSampleForm() } }) })));
}

function formSection() {
  const form = h('form.form', { noValidate: true, onSubmit: (e) => { e.preventDefault(); const v = readForm(form); toast(JSON.stringify(v).slice(0, 120), { duration: 6000 }); } },
    field({ label: 'المبلغ', control: amountInput({ name: 'amount', value: 1250000 }), name: 'amount', hint: 'اكتب بالأرقام العربية أو الإنجليزية، ويقبل 5k' }),
    h('div.form-row',
      field({ label: 'كمية الذهب', name: 'grams', control: quantityInput({ name: 'grams', unit: 'جرام', value: 12.5 }) }),
      field({ label: 'التاريخ', name: 'date', control: dateInput({ name: 'date', value: '2026-12-09' }) })),
    field({ label: 'النوع', name: 'type', control: segmented({ name: 'type', value: 'expense', options: [{ value: 'expense', label: 'مصروف' }, { value: 'income', label: 'دخل' }, { value: 'transfer', label: 'تحويل' }] }) }),
    field({ label: 'التصنيف', name: 'cat', control: chips({ name: 'cat', value: 'food', options: [{ value: 'food', label: 'طعام', icon: '🍽️' }, { value: 'trans', label: 'مواصلات', icon: '🚌' }, { value: 'bills', label: 'فواتير', icon: '💡' }, { value: 'charity', label: 'صدقات', icon: '🤲' }, { value: 'edu', label: 'تعليم', icon: '📚', color: '#8b5cf6' }] }) }),
    field({ label: 'الحساب', name: 'account', control: select({ name: 'account', value: 'a', options: [{ value: 'a', label: 'البنك الأهلي - جاري', group: 'بنوك' }, { value: 'b', label: 'بنك فيصل - توفير', group: 'بنوك' }, { value: 'c', label: 'فودافون كاش', group: 'محافظ' }] }) }),
    field({ label: 'ملاحظة', name: 'note', control: textarea({ name: 'note', placeholder: 'اكتب ملاحظة...' }) }),
    toggle({ name: 'recurring', label: 'معاملة متكررة كل شهر', checked: true }),
    field({ label: 'اسم الجهة', name: 'party', required: true, error: 'هذا الحقل مطلوب', control: input({ name: 'party', placeholder: 'مثال: شركة الكهرباء' }) }),
    field({ label: 'مبلغ بخطأ', name: 'bad', error: 'اكتب مبلغًا أكبر من صفر', control: amountInput({ name: 'bad', value: undefined }) }),
    formActions({ submitLabel: 'حفظ', onCancel: () => toast('تم الإلغاء') }));
  return h('section.section', sectionTitle('نموذج كامل'), card({ children: form }));
}

function chartsSection() {
  return h('section.section', sectionTitle('المخططات'),
    h('div.grid-2',
      card({ title: 'توزيع الأصول', subtitle: 'حسب النوع', icon: 'pie', children: donutChart({ data: alloc, centerLabel: 'إجمالي الأصول', centerValue: fmt.money(allocTotal, { compact: true, currency: false }), title: 'توزيع الأصول' }) }),
      card({ title: 'الدخل والمصروف', subtitle: 'آخر 6 شهور (الأقدم على اليمين)', icon: 'chart', children: barChart({ labels: MONTHS, series: [{ key: 'in', label: 'الدخل', color: '#0f766e', values: income }, { key: 'out', label: 'المصروف', color: '#d4a017', values: food.map((v, i) => v + bills[i] + rent[i] + other[i]) }] }) }),
      card({ title: 'المصروف حسب النوع', subtitle: 'أعمدة متراصّة', icon: 'layers', children: barChart({ labels: MONTHS, stacked: true, series: [{ key: 'rent', label: 'إيجار', color: '#0f766e', values: rent }, { key: 'food', label: 'طعام', color: '#d4a017', values: food }, { key: 'bills', label: 'فواتير', color: '#0ea5e9', values: bills }, { key: 'other', label: 'أخرى', color: '#8b5cf6', values: other }] }) }),
      card({ title: 'صافي الثروة', subtitle: '12 شهرًا', icon: 'trendingUp', children: lineChart({ labels: NET_LABELS, values: NET, area: true }) }),
      card({ title: 'حالة فارغة', children: h('div.stack', donutChart({ data: [{ label: 'أ', value: 0 }] }), barChart({ labels: MONTHS, series: [{ key: 'a', label: 'أ', values: [0, 0, 0, 0, 0, 0] }] }), lineChart({ labels: MONTHS, values: [0, 0, 0, 0, 0, 0] })) }),
      card({ title: 'وسيلة إيضاح', children: legend([{ label: 'ادخار', color: '#10b981', value: '40%' }, { label: 'ذهب', color: '#d4a017', value: '25%' }]) })));
}

function overlaysSection() {
  return h('section.section', sectionTitle('النوافذ والتنبيهات المؤقتة'),
    card({ children: h('div.row',
      button('نموذج في نافذة', { icon: 'plus', onClick: openSampleForm }),
      button('نافذة معلومات', { variant: 'secondary', onClick: () => openModal({ title: 'ما هي الزكاة؟', size: 'md', body: h('div.stack', h('p', 'الزكاة ركن من أركان الإسلام، وهي 2.5% من المال الذي بلغ النصاب وحال عليه الحول.'), button('فتح نافذة ثانية', { variant: 'soft', onClick: () => openModal({ title: 'نافذة فوق نافذة', size: 'sm', body: h('p', 'تُغلق بزر Esc أو بالضغط على الخلفية.') }) })) }) }),
      button('تأكيد', { variant: 'secondary', onClick: async () => { const ok = await confirmDialog({ title: 'تأكيد العملية', message: 'هل تريد المتابعة؟' }); toast(ok ? 'تمت الموافقة' : 'تم الإلغاء', { type: ok ? 'success' : 'info' }); } }),
      button('تأكيد حذف', { variant: 'danger', icon: 'trash', onClick: async () => { const ok = await confirmDialog({ title: 'حذف الحساب', message: 'سيتم حذف الحساب وكل معاملاته نهائيًا. لا يمكن التراجع.', confirmLabel: 'احذف', danger: true }); toast(ok ? 'تم الحذف' : 'لم يُحذف شيء', { type: ok ? 'danger' : 'info' }); } }),
      button('إشعار نجاح', { variant: 'soft', onClick: () => toast('تم حفظ المعاملة', { type: 'success', action: { label: 'تراجع', onClick: () => toast('تم التراجع عن الحفظ') } }) }),
      button('تحذير', { variant: 'soft', onClick: () => toast('سيولتك أقل من الهدف', { type: 'warning' }) }),
      button('خطأ', { variant: 'soft', onClick: () => toast('تعذر الحفظ', { type: 'danger' }) }),
      button('معلومة', { variant: 'soft', onClick: () => toast('تم تحديث الأسعار') })) }));
}

function iconsSection() {
  return h('section.section', sectionTitle('الأيقونات'),
    card({ children: h('div.icon-grid', ICON_NAMES.map((n) => h('div.icon-cell', icon(n, { size: 24 }), h('span.small.muted', n)))) }));
}

function shellSection() {
  const frame = (kind, w, hgt) => h('div.stack-sm', h('div.small.muted', kind === 'mobile' ? 'الجوال (أقل من 960px): شريط علوي + تنقل سفلي + زر الإضافة في المنتصف' : 'سطح المكتب (960px فأكثر): شريط جانبي على اليمين + زر الإضافة أسفل اليسار'),
    h('iframe.shell-frame', { src: `gallery.html?shell=${kind}&theme=${document.documentElement.dataset.theme}`, title: kind, style: { width: '100%', maxWidth: w, height: hgt }, attrs: { loading: 'eager' } }));
  return h('section.section', sectionTitle('هيكل التطبيق'), frame('mobile', '390px', '700px'), frame('desktop', '100%', '560px'));
}

function toolbar() {
  const themeSeg = segmented({ name: 'theme', value: document.documentElement.dataset.theme, options: [{ value: 'light', label: 'فاتح', icon: 'sun' }, { value: 'dark', label: 'داكن', icon: 'moon' }, { value: 'auto', label: 'تلقائي' }], onChange: applyTheme });
  const digitsSeg = segmented({ name: 'digits', value: fmt.getFormatOptions().digits, options: [{ value: 'latn', label: '123' }, { value: 'arab', label: '١٢٣' }], onChange: (v) => { fmt.setFormatOptions({ digits: v }); render(); } });
  return h('div.gallery-toolbar', h('div.row', h('span.strong', 'معرض مكونات ميزان'), badge('للتطوير فقط', 'gold')),
    h('div.row', themeSeg, digitsSeg, toggle({ label: 'إخفاء المبالغ', onChange: (c) => document.body.classList.toggle('hide-amounts', c) })));
}

function render() {
  const root = document.getElementById('app');
  root.textContent = '';
  if (shellMode) { root.appendChild(shellPreview(shellMode)); document.body.classList.add('shell-only'); return; }
  root.appendChild(h('div.page', toolbar(), buttonsSection(), amountsAndBadges(), statsSection(), cardsAndLists(), tabsAlerts(), progressSection(), formSection(), chartsSection(), overlaysSection(), shellSection(), iconsSection()));
}
render();
window.__gallery = { applyTheme, render };
