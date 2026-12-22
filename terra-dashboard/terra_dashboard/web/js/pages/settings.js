// Connecting the services, and the few numbers only the owner knows.
import { h, icon, get, post, app, counted, dayText, agoText, digits, percentText, save, UNITS } from '../lib.js';
import { button, busy, tag, notice, field, input, amountInput, select, toast, confirmBox, dialog, PLATFORM } from '../ui.js';
import { importDialog } from '../import.js';

const REGISTER = 'https://terra-stores.com/';
const APIS = 'googleads.googleapis.com,analyticsdata.googleapis.com,analyticsadmin.googleapis.com,merchantapi.googleapis.com';
const link = (href, label) => h('a', { class: 'btn small', href, target: '_blank', rel: 'noopener noreferrer' }, label, icon('external-link', 14));
const code = (text) => h('bdi', { dir: 'ltr', class: 'code' }, text);

export async function draw({ query, reload, go }) {
  const data = await get('settings');
  const again = () => reload({ quiet: true });
  const section = (key, title, state, ...content) => {
    const node = h('details', { class: 'block fold', id: `section-${key}`, open: query.section === key || (!query.section && opened.has(key)) }, h('summary', null, h('h2', null, title), state, icon('chevron-down', 18)), h('div', { class: 'fold-body' }, content));
    node.addEventListener('toggle', () => { if (node.open) opened.add(key); else opened.delete(key); });
    return node;
  };
  const nodes = [
    section('store', 'المتجر', status(data, ['store'], data.store.connected), storeSection(data, again)),
    section('google', 'جوجل: الإعلانات وأنلتكس وميرشنت', status(data, ['google', 'analytics', 'merchant'], data.google.connected), googleSection(data, again)),
    section('tiktok', 'تيك توك ادز', status(data, ['tiktok'], data.tiktok.connected), tiktokSection(data, again)),
    section('import', 'استيراد أرقام من ملف', null, importSection(data, again)),
    section('fees', 'عمولة بوابة الدفع', data.fees.default || Object.keys(data.fees.methods).length ? tag('مكتوبة', 'good', 'check') : tag('مش مكتوبة', 'warn', 'triangle-alert'), feesSection(data, again)),
    section('fx', 'سعر الصرف', fxState(data), fxSection(data, again)),
    section('other', 'التحديث والتقارير والمساعدة', null, otherSection(data, again, go)),
  ];
  if (query.section) {
    opened.add(query.section);
    history.replaceState(null, '', '#/settings');
    setTimeout(() => document.getElementById(`section-${query.section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
  return nodes;
}

const opened = new Set();

function status(data, keys, connected) {
  const found = keys.map((key) => data.sources[key]);
  if (found.some((source) => source.running)) return tag('بيحدّث', 'calm', 'refresh-cw');
  if (connected && found.some((source) => source.ready && source.problem)) return tag('محتاج مراجعة', 'bad', 'triangle-alert');
  if (connected && found.some((source) => source.ready)) return tag('شغّال', 'good', 'check');
  return connected ? tag('كمّل الاختيار', 'warn', 'triangle-alert') : tag('مش مربوط', 'faint');
}

function health(data, key) {
  const source = data.sources[key];
  if (!source.ready) return null;
  if (source.running) return h('p', { class: 'soft' }, source.running.text);
  if (source.problem) return notice('bad', source.problem.message, button('جرّب تاني', { small: true, onClick: (event) => busy(event.currentTarget, () => post('sync', { sources: [key] })) }));
  return source.last_good ? h('p', { class: 'soft' }, `آخر تحديث ${agoText(source.last_good)}. ${source.message || ''}`) : null;
}

const cut = (service, label, again) => button('افصل', { kind: 'ghost', small: true, onClick: async () => {
  if (await confirmBox(`تفصل ${label}؟`, 'المفتاح هيتمسح من الجهاز، والأرقام اللي اتقرت هتفضل موجودة.', 'افصل', { danger: true })) {
    await post('disconnect', { service });
    toast(`${label} اتفصل.`);
    again();
  }
} });

const steps = (...items) => h('ol', { class: 'steps' }, items.filter(Boolean).map((item) => h('li', null, h('div', null, item))));

// ------------------------------------------------------------ store

function storeSection(data, again) {
  const { store } = data;
  const key = input({ type: 'password', dir: 'ltr', placeholder: 'terra_live_…', 'aria-label': 'مفتاح المتجر' });
  const form = h('form', { class: 'inline-form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      const found = await post('store/connect', { key: key.value });
      key.value = '';
      toast(found.products ? `المتجر اتربط: ${counted(found.products, 'منتج واحد', 'منتجين', 'منتجات', 'منتج')}. بنحمّل الطلبات.` : 'المتجر اتربط. بنحمّل الطلبات.');
      again();
    });
  } }, key, button(store.connected ? 'غيّر المفتاح' : 'اربط المتجر', { kind: 'primary', type: 'submit' }));
  const check = store.check;
  return [
    health(data, 'store'),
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

// ------------------------------------------------------------ Google

function googleSection(data, again) {
  const { google } = data;
  const trouble = google.back || (google.problem ? 'ربط جوجل انتهى. اضغط «اربط جوجل» تاني.' : null);
  const file = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden-input', onChange: async () => {
    if (!file.files[0]) return;
    try {
      await post('google/client', { text: await file.files[0].text() });
      toast('ملف جوجل اتحفظ. اضغط «اربط جوجل».');
      again();
    } catch (error) { toast(error.message, 'bad'); file.value = ''; }
  } });
  const join = button(google.connected ? 'اربط جوجل تاني' : 'اربط جوجل', { kind: google.connected ? 'plain' : 'primary', disabled: !google.client, onClick: (event) => busy(event.currentTarget, async () => {
    location.href = (await post('google/begin')).url;
  }) });
  const guide = [
    h('p', null, 'جوجل بيطلب مشروع باسمك عشان يفتح الأرقام. الخطوات دي مرة واحدة، والمشروع مجاني.'),
    steps(
      h('div', null, h('strong', null, 'اعمل مشروع'), h('p', null, 'سمّيه Terra Dashboard واضغط Create.'), link('https://console.cloud.google.com/projectcreate', 'افتح صفحة المشروع')),
      h('div', null, h('strong', null, 'فعّل الخدمات'), h('p', null, 'اختار المشروع، واضغط Next وبعدها Enable. هيتفعّل الأربعة مرة واحدة: Google Ads وAnalytics Data وAnalytics Admin وMerchant.'), link(`https://console.cloud.google.com/flows/enableapi?apiid=${APIS}`, 'فعّل الخدمات')),
      h('div', null, h('strong', null, 'شاشة الموافقة'), h('p', null, 'اضغط Get started، اكتب اسم وإيميلك، واختار ', code('External'), '. بعد ما تخلص افتح Audience واضغط ', code('Publish app'), ' لحد ما تبقى ', code('In production'), '. لو سبتها Testing، الربط هيفصل كل 7 أيام.'),
        h('div', { class: 'chips' }, link('https://console.cloud.google.com/auth/overview', 'افتح الشاشة'), link('https://console.cloud.google.com/auth/audience', 'افتح Audience'))),
      h('div', null, h('strong', null, 'ملف الربط'), h('p', null, 'اضغط Create client، واختار النوع ', code('Desktop app'), '، وبعدها ', code('Download JSON'), ' على طول. جوجل مش بيوريك السر تاني بعد ما تقفل النافذة.'), link('https://console.cloud.google.com/auth/clients', 'افتح Clients')),
      h('div', null, h('strong', null, 'اطلب Explorer access لجوجل ادز'), h('p', null, 'افتح صفحة Google Ads API واضغط Manage لو ظهرت. في Overview افتح Upgrade access level، واضغط Apply for access. الموافقة غالبًا تلقائية.'), link('https://console.cloud.google.com/apis/library/googleads.googleapis.com', 'افتح Google Ads API')),
      h('div', null, h('strong', null, 'ارفع الملف واربط'), h('p', null, 'جوجل هيقولك إن التطبيق مش متراجع (unverified). ده طبيعي لأنه تطبيقك إنت: اضغط Advanced وبعدها Go to، وعلّم على كل الصلاحيات.'))),
  ];
  return [
    trouble ? notice('bad', trouble) : null,
    google.connected ? null : guide,
    h('div', { class: 'chips' }, h('label', { class: `btn ${google.client ? '' : 'primary'}` }, icon('file-up', 17), h('span', null, google.client ? 'غيّر الملف' : 'ارفع ملف JSON'), file), join, google.connected ? cut('google', 'جوجل', again) : null),
    google.client ? h('p', { class: 'note' }, 'المشروع: ', code(google.client.project || '—')) : null,
    google.connected ? [
      service(data, 'google', 'جوجل ادز', 'الحملات والصرف والتحكم', data.accounts.filter((item) => item.platform === 'google' && item.enabled && item.id).map((item) => item.name).join('، '), google.granted.includes('ads'), () => pickAccounts('google', again)),
      service(data, 'analytics', 'أنلتكس', 'كل طلب جه من أنهي حملة', google.property?.name, google.granted.includes('analytics'), () => pickOne('analytics', 'اختار موقع المتجر', google.property, again)),
      service(data, 'merchant', 'ميرشنت', 'المنتجات الظاهرة والمرفوضة', google.merchant?.name, google.granted.includes('merchant'), () => pickOne('merchant', 'اختار حساب ميرشنت', google.merchant, again), data.sources.merchant.problem?.code === 'unregistered' ? () => registerProject(again) : null),
      h('details', { class: 'sub' }, h('summary', null, 'خطوات جوجل كاملة'), guide),
    ] : null,
  ];
}

function service(data, key, name, text, chosen, granted, choose, register) {
  return h('div', { class: 'service' },
    h('div', { class: 'service-head' }, h('div', null, h('strong', null, name), h('small', null, chosen || text)),
      granted ? button(chosen ? 'غيّر' : 'اختار الحساب', { small: true, kind: chosen ? 'plain' : 'primary', onClick: (event) => busy(event.currentTarget, choose) }) : tag('من غير موافقة', 'warn', 'triangle-alert')),
    granted ? null : h('small', null, 'اربط جوجل تاني وعلّم على كل الصلاحيات.'),
    health(data, key), register ? button('سجّل المشروع', { kind: 'primary', small: true, onClick: register }) : null);
}

async function pickOne(name, title, chosen, again) {
  const { options } = await get('google/options', { service: name });
  if (!options.length) { toast('مفيش حسابات للإيميل ده. اربط بالإيميل اللي بتفتح بيه الخدمة.', 'bad'); return; }
  const box = dialog(title, h('ul', { class: 'options' }, options.map((item) => h('li', null, h('button', { type: 'button', 'aria-pressed': String(item.id === chosen?.id), onClick: (event) => busy(event.currentTarget, async () => {
    await post('google/choose', { service: name, choice: { id: item.id, name: item.name } });
    box.close();
    toast('اتحفظ. بنحمّل الأرقام.');
    again();
  }) }, h('strong', null, item.name || item.id), h('small', null, [item.account, item.id].filter(Boolean).join(' · ')))))));
}

function accountsDialog(options, title, done) {
  const boxes = options.map((item) => h('input', { type: 'checkbox', checked: item.on, value: item.id }));
  const box = dialog(title, h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      await done(options.map((item, index) => ({ ...item, on: boxes[index].checked })));
      box.close();
    });
  } }, h('p', { class: 'soft' }, 'علّم على حسابات تيرا بس. صرف أي حساب معلّم عليه بيتخصم من ربح المتجر.'),
  h('ul', { class: 'options' }, options.map((item, index) => h('li', null, h('label', null, boxes[index], h('span', null, h('strong', null, item.name), h('small', null, `${UNITS[item.currency] || item.currency} · `, code(item.id))))))),
  h('div', { class: 'dialog-actions' }, button('احفظ', { kind: 'primary', type: 'submit' }))));
}

async function pickAccounts(where, again) {
  const { options } = await (where === 'google' ? get('google/options', { service: 'ads' }) : get('tiktok/accounts'));
  if (!options.length) { toast('مفيش حسابات إعلانات للربط ده.', 'bad'); return; }
  if (options.length === 1 && !options[0].on) options[0].on = true;
  accountsDialog(options, `حسابات ${PLATFORM[where]}`, async (accounts) => {
    if (where === 'google') await post('google/choose', { service: 'ads', choice: accounts });
    else await post('accounts', { platform: where, accounts });
    toast('اتحفظ. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.');
    again();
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

// ------------------------------------------------------------ TikTok

function tiktokSection(data, again) {
  const { tiktok } = data;
  const id = input({ dir: 'ltr', inputmode: 'numeric', value: tiktok.app?.id || '', placeholder: '7…' });
  const secret = input({ type: 'password', dir: 'ltr', placeholder: tiktok.app ? 'محفوظ. اكتبه تاني لو اتغيّر' : '' });
  const redirect = input({ dir: 'ltr', value: tiktok.app?.redirect || REGISTER });
  const address = input({ dir: 'ltr', placeholder: `${REGISTER}?auth_code=…` });
  const leave = async (event) => busy(event.currentTarget || event.submitter, async () => {
    const { url } = secret.value || !tiktok.app ? await post('tiktok/app', { id: id.value, secret: secret.value, redirect: redirect.value }) : await post('tiktok/permission');
    window.open(url, '_blank', 'noopener');
    toast('صفحة تيك توك اتفتحت. وافق، وارجع هنا بالرابط.');
    secret.value = '';
  });
  const finish = (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      const { options } = await post('tiktok/finish', { address: address.value });
      address.value = '';
      accountsDialog(options, 'حسابات تيك توك', async (accounts) => {
        await post('accounts', { platform: 'tiktok', accounts });
        toast('تيك توك اتربط. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.');
        again();
      });
    });
  };
  const chosen = data.accounts.filter((item) => item.platform === 'tiktok' && item.enabled && item.id);
  const guide = steps(
    h('div', null, h('strong', null, 'سجّل كمطوّر'), h('p', null, 'ادخل بحساب تيك توك للأعمال بتاع تيرا، وسجّل كمطوّر. ممكن يطلب إيميل على دومين المتجر.'), link('https://business-api.tiktok.com/portal', 'افتح بوابة تيك توك')),
    h('div', null, h('strong', null, 'اعمل تطبيق'), h('p', null, 'من My Apps اضغط Create App. الاسم Terra Dashboard، وفي Advertiser redirect URL اكتب ', code(REGISTER), '. الصلاحيات: Ad Account Management وAds Management وReporting.')),
    h('div', null, h('strong', null, 'استنى الموافقة'), h('p', null, 'بتاخد من يومين لأسبوع شغل. في الوقت ده استورد ملف الأرقام من تحت، واللوحة هتشتغل بيه.')),
    h('div', null, h('strong', null, 'انسخ App ID و Secret'), h('div', { class: 'form' }, h('div', { class: 'form-row' }, field('App ID', id), field('Secret', secret)), field('رابط الرجوع', redirect, { hint: 'لازم يكون نفس المكتوب في التطبيق بالحرف' }), h('div', null, button('احفظ وافتح صفحة الموافقة', { kind: 'primary', onClick: leave })))),
    h('div', null, h('strong', null, 'الزق الرابط'), h('p', null, 'بعد ما توافق، المتصفح هيفتح المتجر ورابط طويل فيه ', code('auth_code'), '. انسخ الرابط كله من فوق والزقه هنا. صالح لساعة ومرة واحدة.'),
      h('form', { class: 'inline-form', onSubmit: finish }, address, button('كمّل الربط', { kind: 'primary', type: 'submit' }))));
  return [
    health(data, 'tiktok'),
    tiktok.connected ? h('div', { class: 'service' }, h('div', { class: 'service-head' }, h('div', null, h('strong', null, 'حسابات الإعلانات'), h('small', null, chosen.map((item) => item.name).join('، ') || 'لسه مخترتش حساب')),
      button('اختار الحسابات', { small: true, onClick: (event) => busy(event.currentTarget, () => pickAccounts('tiktok', again)) }))) : null,
    tiktok.connected ? h('details', { class: 'sub' }, h('summary', null, 'اربط من جديد'), guide) : guide,
    tiktok.connected ? cut('tiktok', 'تيك توك', again) : null,
  ];
}

// ------------------------------------------------------------ files

function importSection(data, again) {
  const known = data.accounts.filter((item) => item.days);
  return [
    h('p', null, 'لحد ما الربط المباشر يخلص، نزّل تقرير الحملات من تيك توك أو جوجل وارفعه هنا. لما الربط يشتغل، أرقامه بتحل محل الملف لوحدها.'),
    h('div', { class: 'chips' }, button('استورد أرقام إعلانات', { kind: 'primary', name: 'file-up', onClick: () => importDialog('ads', again) }), button('استورد تكلفة المنتجات', { name: 'file-up', onClick: () => importDialog('costs', again) })),
    known.length ? h('ul', { class: 'lines' }, known.map((item) => h('li', null, h('span', null, h('strong', null, item.name), h('small', null, PLATFORM[item.platform])), h('span', { class: 'soft' }, `لحد ${dayText(item.last_day)}`)))) : null,
  ];
}

// ------------------------------------------------------------ fees and rates

function feesSection(data, again) {
  const saved = data.fees;
  const rule = (values) => ({
    percent: amountInput({ value: values?.percent ? String(values.percent) : '', placeholder: '0' }), fixed: amountInput({ value: values?.fixed ? String(values.fixed) : '', placeholder: '0' }),
    vat: amountInput({ value: values ? String(values.vat ?? 15) : '15' }),
  });
  const read = (nodes) => Object.fromEntries(Object.entries(nodes).map(([key, node]) => [key, node.value]));
  const main = rule(saved.default);
  const line = (nodes) => h('div', { class: 'form-row three' }, field('نسبة %', nodes.percent), field('مبلغ ثابت بالريال', nodes.fixed), field('ضريبة على العمولة %', nodes.vat));
  const special = data.methods.filter((item) => item.method).map((item) => ({ ...item, nodes: rule(saved.methods[item.method]) }));
  const total = data.methods.reduce((sum, item) => sum + item.orders, 0) || 1;
  return h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      const methods = Object.fromEntries(special.filter((item) => item.nodes.percent.value !== '' || item.nodes.fixed.value !== '').map((item) => [item.method, read(item.nodes)]));
      await post('settings', { fees: { default: main.percent.value === '' && main.fixed.value === '' ? null : { ...read(main), percent: main.percent.value || '0' }, methods } });
      toast('العمولة اتحفظت، والربح اتحسب من جديد.');
      again();
    });
  } },
  h('p', null, 'النسبة اللي بوابة الدفع بتاخدها من كل طلب. هتلاقيها في عقد البوابة أو في كشف التحويلات. مثلًا 2.2% وريال ثابت، وعليهم ضريبة 15%.'),
  line(main),
  special.length ? h('details', { class: 'sub' }, h('summary', null, 'عمولة مختلفة لكل طريقة دفع'), h('p', { class: 'note' }, 'سيب الخانة فاضية لو زي العمولة اللي فوق.'), special.map((item) => h('div', { class: 'service' },
    h('div', { class: 'service-head' }, h('div', null, h('strong', null, item.name), h('small', null, `${percentText(item.orders / total)} من الطلبات`)), item.free && !saved.methods[item.method] ? tag('من غير عمولة', 'calm') : null), line(item.nodes)))) : null,
  h('div', { class: 'dialog-actions' }, button('احفظ العمولة', { kind: 'primary', type: 'submit' })));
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
  health(data, 'fx'),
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
