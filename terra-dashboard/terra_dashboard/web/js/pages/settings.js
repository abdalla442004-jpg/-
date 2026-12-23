// Connecting the services, and the few numbers only the owner knows.
import { h, icon, get, post, app, kept, keep, dayText, agoText, digits, percentText, save, UNITS } from '../lib.js';
import { button, busy, tag, notice, field, input, amountInput, select, toast, confirmBox, dialog, table, PLATFORM } from '../ui.js';
import { importDialog } from '../import.js';

const APIS = 'googleads.googleapis.com,analyticsdata.googleapis.com,analyticsadmin.googleapis.com,merchantapi.googleapis.com';
const link = (href, label, kind = '') => h('a', { class: `btn ${kind}`, href, target: '_blank', rel: 'noopener noreferrer' }, h('span', null, label), icon('external-link', 15));
const code = (text) => h('bdi', { dir: 'ltr', class: 'code' }, text);
const opened = new Set();
let settling = null;  // the service whose accounts are being looked up after a sign-in
let redraw = () => {};

export async function draw({ query, reload, go }) {
  if (query.signed) {
    history.replaceState(null, '', '#/settings');
    if (query.signed === 'ok') settling = query.section;
  }
  const data = await get('settings');
  const again = () => reload({ quiet: true });
  redraw = again;
  const section = (key, title, state, ...content) => {
    const node = h('details', { class: 'block fold', id: `section-${key}`, open: query.section === key || (!query.section && opened.has(key)) }, h('summary', null, h('h2', null, title), state, icon('chevron-down', 18)), h('div', { class: 'fold-body' }, content));
    node.addEventListener('toggle', () => { if (node.open) opened.add(key); else opened.delete(key); });
    return node;
  };
  const nodes = [
    section('store', 'المتجر', status(data, ['store'], data.store.connected), storeSection(data, again)),
    section('tiktok', 'تيك توك ادز', status(data, ['tiktok'], data.tiktok.connected), tiktokSection(data, again)),
    section('google', 'جوجل: الإعلانات وأنلتكس وميرشنت', status(data, ['google', 'analytics', 'merchant'], data.google.connected), googleSection(data, again)),
    section('fees', 'عمولة الدفع', feesState(data), feesSection(data, again)),
    section('import', 'استيراد أرقام من ملف', null, importSection(data, again)),
    section('fx', 'سعر الصرف', fxState(data), fxSection(data, again)),
    section('other', 'التحديث والتقارير والمساعدة', null, otherSection(data, again, go)),
  ];
  if (query.section) {
    opened.add(query.section);
    history.replaceState(null, '', '#/settings');
    setTimeout(() => document.getElementById(`section-${query.section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
  if (query.signed === 'ok') settle(query.section, again);
  return nodes;
}

function status(data, keys, connected) {
  const found = keys.map((key) => data.sources[key]);
  if (keys.includes(settling) || found.some((source) => source.running)) return tag('بيحدّث', 'calm', 'refresh-cw');
  if (connected && found.some((source) => source.problem)) return tag('محتاج مراجعة', 'bad', 'triangle-alert');
  if (connected && found.some((source) => source.ready)) return tag('شغّال', 'good', 'check');
  return connected ? tag('كمّل الاختيار', 'warn', 'triangle-alert') : tag('مش مربوط', 'faint');
}

// How a service is doing: its last refresh, or what stopped it and the way out.
function health(data, key, again) {
  const source = data.sources[key];
  if (source.running) return h('p', { class: 'soft' }, source.running.text);
  if (source.problem) return notice('bad', source.problem.message, wayOut(data, key, source, again));
  return source.ready && source.last_good ? h('p', { class: 'soft' }, `آخر تحديث ${agoText(source.last_good)}. ${source.message || ''}`) : null;
}

function wayOut(data, key, source, again) {
  const service = { tiktok: 'tiktok', google: 'google', analytics: 'google', merchant: 'google' }[key];
  const reason = source.problem.code;
  if (service && ['reconnect', 'scope', 'permission', 'empty'].includes(reason)) return login(data, service, 'سجّل دخول', { small: true });
  if (reason === 'disabled' || reason === 'access') return button('افتح الخطوة', { small: true, onClick: () => googleGuide(data, reason === 'access' ? 3 : 1) });
  if (reason === 'unregistered') return button('سجّل المشروع', { small: true, onClick: () => registerProject(again) });
  return source.ready ? button('جرّب تاني', { small: true, onClick: (event) => busy(event.currentTarget, () => post('sync', { sources: [key] })) }) : null;
}

const cut = (service, label, again) => button('افصل', { kind: 'ghost', onClick: async () => {
  if (await confirmBox(`تفصل ${label}؟`, 'المفتاح هيتمسح من الجهاز، والأرقام اللي اتقرت هتفضل موجودة.', 'افصل', { danger: true })) {
    await post('disconnect', { service });
    toast(`${label} اتفصل.`);
    again();
  }
} });

const steps = (...items) => h('ol', { class: 'steps' }, items.filter(Boolean).map((item) => h('li', null, h('div', null, item))));

// ------------------------------------------------------------ signing in

const LOGIN = { tiktok: 'سجّل دخول بتيك توك', google: 'سجّل دخول بجوجل' };

// Opens the platform's own sign-in page, which sends the browser back here.
function login(data, service, label = LOGIN[service], options = {}) {
  return button(label, { kind: 'primary', ...options, onClick: (event) => busy(event.currentTarget, async () => {
    if (service === 'google' && !data.google.client) googleGuide(data);
    else location.href = (await post(`${service}/begin`)).url;
  }) });
}

// Back from a sign-in: accounts that leave no choice are chosen by the server,
// and the rest are asked for one after the other.
async function settle(service, again) {
  let ask = [], failed = [];
  try {
    ({ ask, failed } = await post('settle', { service }));
    if (!ask.length && !failed.length) toast(`${PLATFORM[service]} اتربط. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.`);
  } catch (error) { toast(error.message, 'bad'); }
  settling = null;
  await again();
  try {
    for (const source of ask) await (source in PLATFORM ? pickAccounts(source, again) : pickOne(source, null, again));
  } catch (error) { toast(error.message, 'bad'); }
}

function service(data, key, name, text, chosen, granted, choose, again) {
  return h('div', { class: 'service' },
    h('div', { class: 'service-head' }, h('div', null, h('strong', null, name), h('small', null, chosen || text)),
      granted ? button(chosen ? 'غيّر' : 'اختار الحساب', { small: true, kind: chosen ? 'plain' : 'primary', onClick: (event) => busy(event.currentTarget, choose) }) : null),
    granted ? data.google.ended && key !== 'tiktok' ? null : health(data, key, again)
      : notice('warn', 'الموافقة عليه ناقصة. سجّل دخول تاني وعلّم على كل الصلاحيات.', login(data, 'google', 'سجّل دخول', { small: true })));
}

const accountNames = (data, where) => data.accounts.filter((item) => item.platform === where && item.enabled && item.id).map((item) => item.name).join('، ');
const looking = () => h('p', { class: 'soft' }, 'دخلت. بنشوف حساباتك…');

function tiktokSection(data, again) {
  const { tiktok } = data;
  if (settling === 'tiktok') return looking();
  return [
    tiktok.failure ? notice('bad', tiktok.failure) : null,
    tiktok.connected ? [
      service(data, 'tiktok', 'حسابات الإعلانات', 'لسه مخترتش حساب', accountNames(data, 'tiktok'), true, () => pickAccounts('tiktok', again), again),
      h('div', { class: 'chips' }, login(data, 'tiktok', 'سجّل دخول تاني', { kind: 'plain' }), cut('tiktok', 'تيك توك', again)),
    ] : [
      h('p', null, 'ادخل بالحساب اللي بتفتح بيه TikTok Ads Manager ووافق، وهترجع هنا لوحدك.'),
      h('div', null, login(data, 'tiktok')),
      h('p', { class: 'note' }, 'الباسورد بيتكتب في صفحة تيك توك نفسها، واللوحة مش بتشوفه.'),
    ],
  ];
}

// ------------------------------------------------------------ Google

const unverified = () => ['هتظهر صفحة تحذير إن جوجل لسه مراجعش التطبيق. ده طبيعي لأنه مشروعك إنت: اضغط ', code('Advanced'), ' (الخيارات المتقدمة)، وبعدها اللينك اللي بيظهر تحتها، وعلّم على كل الصلاحيات.'];

function googleSection(data, again) {
  const { google } = data;
  if (settling === 'google') return looking();
  const guide = button('خطوات التجهيز', { onClick: () => googleGuide(data) });
  return [
    google.failure ? notice('bad', google.failure) : null,
    google.connected && google.ended ? notice('bad', 'دخول جوجل انتهى، والأرقام واقفة لحد ما تدخل تاني.', login(data, 'google', 'سجّل دخول', { small: true })) : null,
    google.connected ? [
      h('div', null,
        service(data, 'google', 'جوجل ادز', 'الحملات والصرف والتحكم', accountNames(data, 'google'), google.granted.includes('ads'), () => pickAccounts('google', again), again),
        service(data, 'analytics', 'أنلتكس', 'كل طلب جه من أنهي حملة', google.property?.name, google.granted.includes('analytics'), () => pickOne('analytics', google.property, again), again),
        service(data, 'merchant', 'ميرشنت', 'المنتجات الظاهرة والمرفوضة', google.merchant?.name, google.granted.includes('merchant'), () => pickOne('merchant', google.merchant, again), again)),
      h('div', { class: 'chips' }, login(data, 'google', 'سجّل دخول تاني', { kind: 'plain' }), guide, cut('google', 'جوجل', again)),
    ] : [
      h('p', null, 'ادخل بالإيميل اللي بتفتح بيه إعلانات جوجل وأنلتكس وميرشنت ووافق، وهترجع هنا لوحدك.'),
      h('div', { class: 'chips' }, login(data, 'google'), google.client ? guide : null),
      h('p', { class: 'note' }, google.client ? unverified() : 'أول مرة بس، جوجل بيطلب مشروع مجاني باسمك قبل ما يفتح الأرقام. هنعمله سوا في 5 خطوات، وبعدها الدخول ضغطة واحدة.'),
    ],
  ];
}

const GUIDE = [
  ['اعمل مشروع', ['ادخل بنفس الإيميل اللي بتفتح بيه إعلانات جوجل. اكتب الاسم Terra Dashboard واضغط ', code('Create'), '.'],
    [['https://console.cloud.google.com/projectcreate', 'افتح صفحة المشروع']]],
  ['فعّل الخدمات', ['اختار المشروع اللي عملته، واضغط ', code('Next'), ' وبعدها ', code('Enable'), '.'],
    [[`https://console.cloud.google.com/flows/enableapi?apiid=${APIS}`, 'افتح صفحة التفعيل']]],
  ['شاشة الموافقة', ['في الصفحة الأولى اضغط ', code('Get started'), '، اكتب اسم وإيميلك، واختار ', code('External'), '. وفي التانية اضغط ', code('Publish app'), ' لحد ما تبقى ', code('In production'), '، عشان الدخول ميتقفلش كل 7 أيام.'],
    [['https://console.cloud.google.com/auth/overview', 'الصفحة الأولى'], ['https://console.cloud.google.com/auth/audience', 'الصفحة التانية']]],
  ['تصريح الإعلانات', ['اضغط ', code('Manage'), ' لو ظهرت. في Overview افتح ', code('Upgrade access level'), '، واضغط ', code('Apply for access'), '. الموافقة غالبًا بتيجي على طول.'],
    [['https://console.cloud.google.com/apis/library/googleads.googleapis.com', 'افتح Google Ads API']]],
  ['ملف الدخول', ['اضغط ', code('Create client'), '، واختار ', code('Desktop app'), '، واضغط ', code('Create'), '. قبل ما تقفل النافذة اضغط ', code('Download JSON'), '، واللوحة هتلاقي الملف لوحدها.'],
    [['https://console.cloud.google.com/auth/clients', 'افتح صفحة الملف']]],
];

// Google opens an account's numbers only to a registered project, so the owner
// makes a free one, once. One step is on screen at a time and its place is kept.
function googleGuide(data, at) {
  const held = kept('google-guide', { step: 0, since: Date.now() });
  const place = { step: Math.min(at ?? held.step, GUIDE.length - 1), since: data.google.client ? Date.now() : held.since };
  const body = h('div', { class: 'guide' });
  const waiting = h('div', { role: 'status' });
  let timer, turn = 0, done = false;
  const move = (step) => { place.step = step; keep('google-guide', place); show(); };
  const ready = (project) => {
    done = true;
    data.google.client = { project };
    body.replaceChildren(notice('good', ['الملف وصل، والمشروع جاهز: ', code(project || 'Google')]), h('h3', null, 'فاضل الدخول'), h('p', null, unverified()), h('div', null, login(data, 'google')));
  };
  const tell = (words, bad) => { if (waiting.textContent !== words) waiting.replaceChildren(bad ? notice('bad', words) : h('p', { class: 'soft' }, words)); };
  const look = async () => {
    const mine = ++turn;
    clearTimeout(timer);
    if (done || place.step < GUIDE.length - 1 || !body.isConnected) return;
    try {
      const { found, project } = await post('google/look', { since: place.since });
      if (found && !done) ready(project);
      else tell('مستنيين الملف في مجلد التنزيلات…');
    } catch (error) { tell(error.message, true); }
    if (mine === turn) timer = setTimeout(look, 2000);
  };
  const file = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden-input', onChange: async () => {
    if (!file.files[0]) return;
    try { ready((await post('google/client', { text: await file.files[0].text() })).project); } catch (error) { toast(error.message, 'bad'); file.value = ''; }
  } });
  const show = () => {
    const [title, text, links] = GUIDE[place.step];
    const last = place.step === GUIDE.length - 1;
    body.replaceChildren(
      h('div', { class: 'guide-bar' }, GUIDE.map(([name], index) => h('button', { type: 'button', class: index < place.step ? 'done' : '', title: name, 'aria-label': `خطوة ${index + 1}: ${name}`, 'aria-current': index === place.step ? 'step' : undefined, onClick: () => move(index) }))),
      h('div', null, h('small', null, `خطوة ${place.step + 1} من ${GUIDE.length}`), h('h3', null, title)),
      h('p', null, text),
      h('div', { class: 'chips' }, links.map(([href, label]) => link(href, label, 'primary'))),
      ...(last ? [waiting, h('p', { class: 'note' }, 'لو نزل في مكان تاني: ', h('label', { class: 'link' }, 'اختار الملف بإيدك', file))] : []),
      h('div', { class: 'dialog-actions' }, last ? null : button('خلّصتها، اللي بعدها', { onClick: () => move(place.step + 1) }), place.step ? button('ارجع', { kind: 'ghost', onClick: () => move(place.step - 1) }) : null));
    look();
  };
  const back = () => { if (!document.hidden) look(); };
  document.addEventListener('visibilitychange', back);
  dialog('تجهيز جوجل، مرة واحدة بس', body, { onClose: () => { clearTimeout(timer); document.removeEventListener('visibilitychange', back); if (done) redraw(); } });
  show();
}

// ------------------------------------------------------------ choosing accounts

const TITLES = { analytics: 'اختار موقع المتجر في أنلتكس', merchant: 'اختار حساب ميرشنت' };

async function pickOne(name, chosen, again) {
  const { options } = await get('google/options', { service: name });
  if (!options.length) { toast('مفيش حسابات للإيميل ده. ادخل بالإيميل اللي بتفتح بيه الخدمة.', 'bad'); return; }
  await new Promise((closed) => {
    const box = dialog(TITLES[name], h('ul', { class: 'options' }, options.map((item) => h('li', null, h('button', { type: 'button', 'aria-pressed': String(item.id === chosen?.id), onClick: (event) => busy(event.currentTarget, async () => {
      await post('google/choose', { service: name, choice: { id: item.id, name: item.name } });
      box.close();
      toast('اتحفظ. بنحمّل الأرقام.');
      again();
    }) }, h('strong', null, item.name || item.id), h('small', null, [item.account, item.id].filter(Boolean).join(' · ')))))), { onClose: closed });
  });
}

async function pickAccounts(where, again) {
  const { options } = await get('accounts', { platform: where });
  if (!options.length) { toast('الحساب اللي دخلت بيه مفيهوش حسابات إعلانات.', 'bad'); return; }
  const boxes = options.map((item) => h('input', { type: 'checkbox', checked: item.on || options.length === 1, value: item.id }));
  await new Promise((closed) => {
    const box = dialog(`حسابات ${PLATFORM[where]}`, h('form', { class: 'form', onSubmit: (event) => {
      event.preventDefault();
      busy(event.submitter, async () => {
        await post('accounts', { platform: where, accounts: options.map((item, index) => ({ ...item, on: boxes[index].checked })) });
        box.close();
        toast('اتحفظ. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.');
        again();
      });
    } }, h('p', { class: 'soft' }, 'علّم على حسابات تيرا بس. صرف أي حساب معلّم عليه بيتخصم من ربح المتجر.'),
    h('ul', { class: 'options' }, options.map((item, index) => h('li', null, h('label', null, boxes[index], h('span', null, h('strong', null, item.name), h('small', null, `${UNITS[item.currency] || item.currency} · `, code(item.id))))))),
    h('div', { class: 'dialog-actions' }, button('احفظ', { kind: 'primary', type: 'submit' }))), { onClose: closed });
  });
}

function registerProject(again) {
  const email = input({ type: 'email', dir: 'ltr', placeholder: 'name@gmail.com' });
  const box = dialog('سجّل المشروع في ميرشنت', h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await post('merchant/register', { email: email.value });
      box.close();
      toast('المشروع اتسجّل. ممكن ياخد 5 دقايق لحد ما الأرقام تظهر.');
      again();
    });
  } }, h('p', null, 'جوجل بيطلب تسجيل مشروعك مرة واحدة. اكتب الإيميل اللي بتفتح بيه ميرشنت، وجوجل هيبعت عليه أي تنبيه يخص الربط.'),
  field('إيميل ميرشنت', email), h('div', { class: 'dialog-actions' }, button('سجّل المشروع', { kind: 'primary', type: 'submit' }))));
  email.focus();
}

// ------------------------------------------------------------ store

function storeSection(data, again) {
  const { store } = data;
  const key = input({ type: 'password', dir: 'ltr', placeholder: 'terra_live_…', 'aria-label': 'مفتاح المتجر' });
  const form = h('form', { class: 'inline-form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await post('store/connect', { key: key.value });
      key.value = '';
      toast('المتجر اتربط. بنحمّل المنتجات والطلبات، وده بياخد كام دقيقة أول مرة.');
      again();
    });
  } }, key, button(store.connected ? 'غيّر المفتاح' : 'اربط المتجر', { kind: 'primary', type: 'submit' }));
  const check = store.check;
  return [
    health(data, 'store', again),
    store.loading_from ? notice('', `بنحمّل الطلبات القديمة. وصلنا لـ ${dayText(store.loading_from)}، والباقي بيكمّل مع كل تحديث.`) : null,
    check ? h('p', { class: 'soft' }, `مراجعة آخر 30 يوم: المتجر ${digits(check.theirs, 0)} ريال، واللوحة ${digits(check.ours, 0)} ريال.`) : null,
    store.connected ? null : steps(
      'افتح لوحة تحكم متجر تيرا، وروح لصفحة مفاتيح API.',
      h('span', null, 'اعمل مفتاح جديد بصلاحية ', h('strong', null, 'قراءة بس'), ' للطلبات والمنتجات والتقارير. متدّيش المفتاح أي صلاحية تعديل.'),
      'انسخ المفتاح والزقه هنا. بيتحفظ مشفّر على جهازك.'),
    form,
    h('p', { class: 'note' }, 'اللوحة بتحفظ رقم الطلب والمبلغ والمنتجات بس. أسماء العملاء وأرقامهم وإيميلاتهم مش بتتحفظ.'),
    store.connected ? cut('store', 'المتجر', again) : null,
  ];
}

// ------------------------------------------------------------ files

function importSection(data, again) {
  const known = data.accounts.filter((item) => item.days);
  return [
    h('p', null, 'نزّل تقرير الحملات من تيك توك أو جوجل وارفعه هنا. ولما تسجّل دخول، أرقام المنصة بتحل محل الملف لوحدها.'),
    h('div', { class: 'chips' }, button('استورد أرقام إعلانات', { kind: 'primary', name: 'file-up', onClick: () => importDialog('ads', again) }), button('استورد تكلفة المنتجات', { name: 'file-up', onClick: () => importDialog('costs', again) })),
    known.length ? h('ul', { class: 'lines' }, known.map((item) => h('li', null, h('span', null, h('strong', null, item.name), h('small', null, PLATFORM[item.platform])), h('span', { class: 'soft' }, `لحد ${dayText(item.last_day)}`)))) : null,
  ];
}

// ------------------------------------------------------------ fees and rates

const missingFees = (data) => data.methods.some((item) => item.source === 'unknown');
// The owner wrote a fee in the place of a published one.
const ownFees = (data) => Boolean(data.fees.default) || data.methods.some((item) => item.source === 'own' && item.kind !== 'contract');

function feesState(data) {
  if (missingFees(data)) return tag('محتاجة رقم', 'warn', 'triangle-alert');
  return ownFees(data) ? tag('مكتوبة بإيدك', 'calm') : tag('رسوم لارم المعلنة', 'good', 'check');
}

function feesSection(data, again) {
  const { fees, methods } = data;
  const riyals = (value, places) => `${digits(value, places)} ريال`;
  const on20 = (rule) => riyals((20 * rule.percent / 100 + rule.fixed) * (1 + rule.vat / 100), 2);
  const known = ({ percent, fixed }) => [percent ? h('bdi', { dir: 'ltr' }, `${percent}%`) : null, percent ? ' + ' : null, riyals(fixed, 0)];
  const prices = table([
    { key: 'name', label: 'طريقة الدفع', cell: ([name]) => name },
    { key: 'fee', label: 'الرسوم', cell: ([, rule]) => rule ? known(rule) : 'رسوم البطاقة اللي وراها' },
    { key: 'example', label: 'طلب بـ 20 ريال، بالضريبة', align: 'num', cell: ([, rule]) => rule ? on20(rule) : '—' },
  ], [['مدى', fees.published.mada], ['فيزا وماستركارد', fees.published.cards], ['Apple Pay', null], ['استرجاع طلب', fees.published.refund]]);

  const share = amountInput({ value: fees.mada_share === null ? '' : String(fees.mada_share), placeholder: '0' });
  const rule = (values) => ({
    percent: amountInput({ value: values ? String(values.percent) : '', placeholder: '0' }), fixed: amountInput({ value: values ? String(values.fixed) : '', placeholder: '0' }),
    vat: amountInput({ value: values ? String(values.vat) : '15' }),
  });
  const line = (nodes) => h('div', { class: 'form-row three' }, field('نسبة %', nodes.percent), field('مبلغ ثابت بالريال', nodes.fixed), field('ضريبة على العمولة %', nodes.vat));
  const typed = (nodes) => nodes.percent.value !== '' || nodes.fixed.value !== '';
  const read = (nodes) => ({ percent: nodes.percent.value || '0', fixed: nodes.fixed.value, vat: nodes.vat.value });
  const main = rule(fees.default);
  const total = methods.reduce((sum, item) => sum + item.orders, 0) || 1;
  const each = methods.map((item) => ({ ...item, nodes: rule(fees.methods[item.method]) }));
  const card = (item, note) => h('div', { class: 'service' }, h('div', { class: 'service-head' }, h('div', null, h('strong', null, item.name), h('small', null, `${percentText(item.orders / total)} من الطلبات`)), note), line(item.nodes));
  // Fees nobody publishes stay in sight, before and after they are written.
  const asked = each.filter((item) => item.kind === 'contract' && (item.source === 'unknown' || fees.methods[item.method]));
  const rest = each.filter((item) => !asked.includes(item));
  const missing = missingFees(data), written = ownFees(data);

  const contracts = Object.fromEntries(methods.filter((item) => item.kind === 'contract' && fees.methods[item.method]).map((item) => [item.method, fees.methods[item.method]]));
  const store = (wanted) => busy(wanted.button, async () => {
    await post('settings', { fees: wanted.fees });
    toast('اتحفظ، والربح اتحسب من جديد.');
    again();
  });
  const actions = h('div', { class: 'dialog-actions' }, button('احفظ', { kind: 'primary', type: 'submit' }));
  const own = h('details', { class: 'sub', open: written }, h('summary', null, 'عندي عقد برسوم مختلفة'),
    h('p', { class: 'note' }, 'اللي تكتبه هنا بيحل محل الرسوم المعلنة.'), line(main),
    rest.length ? [h('p', { class: 'note' }, 'ولو طريقة دفع ليها رسوم لوحدها:'), rest.map((item) => card(item, item.source === 'free' ? tag('من غير عمولة', 'calm') : null))] : null);
  const place = () => { actions.hidden = !(own.open || asked.length || fees.asks_share); };
  own.addEventListener('toggle', place);
  place();
  return h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    store({ button: event.submitter, fees: { default: typed(main) ? read(main) : null, mada_share: share.value, methods: Object.fromEntries(each.filter((item) => typed(item.nodes)).map((item) => [item.method, read(item.nodes)])) } });
  } },
  written ? notice('', 'بنحسب بالرسوم اللي كتبتها إنت، ودي المعلنة على موقع لارم للمقارنة.', button('ارجع لرسوم لارم', { small: true, onClick: (event) => store({ button: event.currentTarget, fees: { mada_share: fees.mada_share, methods: contracts } }) }))
    : h('p', null, `دي الرسوم المعلنة على موقع لارم، وبتتخصم من كل طلب لوحدها.${missing ? '' : ' مش محتاج تكتب حاجة.'}`),
  h('div', null, prices, h('p', { class: 'note' }, `الضريبة ${fees.published.cards.vat}% على الرسوم بس. المصدر: `, h('a', { href: 'https://larm.sa/', target: '_blank', rel: 'noopener noreferrer' }, h('bdi', { dir: 'ltr' }, 'larm.sa')), `، يوم ${dayText(fees.read_on, { year: true })}.`)),
  asked.length ? [h('h3', null, 'رسوم مش معلنة'), h('p', null, missing ? 'الطرق دي ليها عقد لوحدها. اكتب رسومها منه، ولحد ما تكتبها ربحها الظاهر أكبر من الحقيقي.' : 'الطرق دي ليها عقد لوحدها، وبنحسبها بالرسوم اللي كتبتها.'), asked.map((item) => card(item, null))] : null,
  fees.asks_share ? field('كام % من طلبات البطاقات بتتدفع بمدى؟', h('span', { class: 'few' }, share), { hint: `المتجر مش بيقول نوع البطاقة. لو مش عارف سيبها فاضية، وهنحسب بسعر فيزا لأنه الأعلى: ${riyals(fees.month.cards, 0)} في آخر 30 يوم، ولو كلها مدى تبقى ${riyals(fees.month.mada, 0)}.` }) : null,
  own, actions);
}

function fxState(data) {
  const rate = data.fx.now.EGP;
  return rate ? h('span', { class: 'soft' }, `الريال بـ ${digits(rate.per_sar, 2)} جنيه`) : tag('مش موجود', 'warn', 'triangle-alert');
}

function fxSection(data, again) {
  const nodes = Object.fromEntries(['EGP', 'USD'].map((currency) => [currency, amountInput({ value: data.fx.manual[currency] ? String(data.fx.manual[currency]) : '', placeholder: data.fx.now[currency] ? digits(data.fx.now[currency].per_sar, 2) : '' })]));
  return h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await post('settings', { fx_manual: Object.fromEntries(Object.entries(nodes).map(([key, node]) => [key, node.value])) });
      toast('سعر الصرف اتحفظ.');
      app.state = await get('state');
      again();
    });
  } },
  h('p', null, 'السعر بيتحدّث لوحده كل يوم، وكل يوم بيتحسب بسعره. اكتب رقم هنا بس لو عايز سعر ثابت على كل الأيام، زي سعر التحويل اللي بتشتغل بيه.'),
  health(data, 'fx', again),
  h('div', { class: 'form-row' }, field('الريال بكام جنيه', nodes.EGP, { hint: data.fx.manual.EGP ? 'سعر مكتوب بإيدك' : data.fx.now.EGP?.day ? `سعر ${dayText(data.fx.now.EGP.day)}` : '' }), field('الريال بكام دولار', nodes.USD, { hint: 'الريال مربوط بالدولار: 3.75' })),
  h('p', { class: 'note' }, 'المصدر: قايمة exchange-api المفتوحة، والاحتياطي ', h('a', { href: 'https://www.exchangerate-api.com', target: '_blank', rel: 'noopener noreferrer' }, h('bdi', { dir: 'ltr' }, 'Rates By Exchange Rate API')), '.'),
  h('div', { class: 'dialog-actions' }, button('احفظ السعر', { kind: 'primary', type: 'submit' })));
}

// ------------------------------------------------------------ the rest

function otherSection(data, again, go) {
  const every = select([[15, 'كل ربع ساعة'], [30, 'كل نص ساعة'], [60, 'كل ساعة'], [180, 'كل 3 ساعات']], data.sync_minutes, { onChange: async () => { await post('settings', { sync_minutes: every.value }); toast('اتحفظ.'); } });
  const auto = h('input', { type: 'checkbox', checked: data.report_auto, onChange: async () => { await post('settings', { report_auto: auto.checked }); toast('اتحفظ.'); } });
  const startup = h('input', { type: 'checkbox', checked: data.startup, onChange: async () => {
    try { await post('settings', { startup: startup.checked }); toast('اتحفظ.'); } catch (problem) { startup.checked = !startup.checked; toast(problem.message, 'bad'); }
  } });
  return [
    h('div', { class: 'form-row' }, field('حدّث الأرقام', every)),
    data.startup === null ? null : h('label', { class: 'check' }, startup, h('span', null, 'شغّل اللوحة مع ويندوز، عشان تلاقي أرقامك متحدّثة')),
    h('label', { class: 'check' }, auto, h('span', null, 'اعمل تقرير PDF للشهر اللي خلص لوحدك')),
    app.state.setup_hidden ? h('p', null, button('رجّع خطوات البداية في الرئيسية', { small: true, onClick: async () => { await post('settings', { setup_hidden: false }); app.state.setup_hidden = false; go('home'); } })) : null,
    h('p', { class: 'note' }, data.protected ? 'المفاتيح محفوظة على الجهاز ده بتشفير ويندوز، ومش بتفتح على جهاز تاني.' : 'المفاتيح محفوظة على الجهاز ده.'),
    h('div', { class: 'service' }, h('div', { class: 'service-head' }, h('div', null, h('strong', null, 'فيه حاجة مش شغّالة؟'), h('small', null, 'ملف تقرير المشكلة مفيهوش مفاتيح ولا مبالغ ولا بيانات عملاء.')),
      button('تقرير المشكلة', { name: 'download', small: true, onClick: (event) => busy(event.currentTarget, async () => { const { text } = await get('diagnostics'); save(new Blob([text], { type: 'text/plain' }), 'terra-dashboard-problem.txt'); }) }))),
    h('p', { class: 'note' }, `النسخة ${app.state.version}`),
  ];
}
