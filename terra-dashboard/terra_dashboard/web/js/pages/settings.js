// Connecting the services, and the few numbers only the owner knows.
import { h, icon, get, post, app, kept, keep, dayText, agoText, digits, percentText, save, UNITS } from '../lib.js';
import { button, busy, tag, notice, field, input, amountInput, select, toast, confirmBox, dialog, table, PLATFORM } from '../ui.js';
import { importDialog } from '../import.js';
import { enter, accounts } from '../chatgpt.js';

const APIS = ['googleads', 'analyticsdata', 'analyticsadmin', 'searchconsole'].map((name) => `${name}.googleapis.com`).join(',');
// Google's services: what each one is for, and what is chosen in it. Each has a
// sign-in of its own, because each may belong to another email.
const GOOGLE = {
  google: ['الحملات والصرف والتحكم', 'حساب الإعلانات'], analytics: ['كل طلب جه من أنهي حملة', 'الموقع'],
  search: ['الناس بتكتب إيه في جوجل وبتلاقي المتجر', 'الموقع'],
};
const kind = (key) => key.replace(/\d$/, '');  // the ads can have several sign-ins: google, google2…
const link = (href, label, kind = '') => h('a', { class: `btn ${kind}`, href, target: '_blank', rel: 'noopener noreferrer' }, h('span', null, label), icon('external-link', 15));
const code = (text) => h('bdi', { dir: 'ltr', class: 'code' }, text);
const opened = new Set();
let settling = null;  // the service whose accounts are being looked up after a sign-in
let redraw = () => {};

export async function draw({ query, reload, go }) {
  if (query.signed) {
    history.replaceState(null, '', '#/settings');
    if (query.signed !== 'failed') settling = query.section;
  }
  const data = await get('settings');
  const again = () => reload({ quiet: true });
  redraw = again;
  const wanted = query.section && kind(query.section) in GOOGLE ? 'google' : query.section;
  const section = (key, title, state, ...content) => {
    const node = h('details', { class: 'block fold', id: `section-${key}`, open: wanted === key || (!wanted && opened.has(key)) }, h('summary', null, h('h2', null, title), state, icon('chevron-down', 18)), h('div', { class: 'fold-body' }, content));
    node.addEventListener('toggle', () => { if (node.open) opened.add(key); else opened.delete(key); });
    return node;
  };
  const nodes = [
    section('store', 'المتجر', status(data, ['store']), storeSection(data, again)),
    section('tiktok', 'تيك توك ادز', status(data, ['tiktok']), tiktokSection(data, again)),
    section('google', 'جوجل: كل خدمة بإيميلها', status(data, Object.keys(data.google.services)), googleSection(data, again)),
    section('ai', 'الذكاء الصناعي', aiState(data), aiSection(data, again, go)),
    section('fees', 'عمولة الدفع', feesState(data), feesSection(data, again)),
    section('import', 'استيراد أرقام من ملف', null, importSection(data, again)),
    section('fx', 'سعر الصرف', fxState(data), fxSection(data, again)),
    section('other', 'التحديث والتقارير والمساعدة', null, otherSection(data, again, go)),
  ];
  if (query.section) {
    opened.add(wanted);
    history.replaceState(null, '', '#/settings');
    const place = wanted === query.section ? `section-${wanted}` : `service-${query.section}`;
    setTimeout(() => document.getElementById(place)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
  if (query.signed && query.signed !== 'failed') settle(query.section, again, query.signed === 'same');
  return nodes;
}

// Whatever is linked among these services, in one word.
function status(data, keys) {
  const found = keys.filter((key) => (data.google.services[key] || data[key]).connected).map((key) => data.sources[key]);
  if (keys.includes(settling) || found.some((source) => source.running)) return tag('بيحدّث', 'calm', 'refresh-cw');
  if (!found.length) return tag('مش مربوط', 'faint');
  if (found.some((source) => source.problem)) return tag('محتاج مراجعة', 'bad', 'triangle-alert');
  return found.every((source) => source.ready) ? tag('شغّال', 'good', 'check') : tag('كمّل الاختيار', 'warn', 'triangle-alert');
}

// How a service is doing: its last refresh, or what stopped it and the way out.
function health(data, key, again) {
  const source = data.sources[key];
  if (source.running) return h('p', { class: 'soft' }, source.running.text);
  if (source.problem) return notice('bad', source.problem.message, wayOut(data, key, source, again));
  return source.ready && source.last_good ? h('p', { class: 'soft' }, `آخر تحديث ${agoText(source.last_good)}. ${source.message || ''}`) : null;
}

const OTHER = ['email', 'empty'];  // problems that another email of Google's solves

function wayOut(data, key, source, again) {
  const reason = source.problem.code, step = { disabled: 1, access: 3, client: 4 }[reason];
  if (key === 'tiktok' && ['reconnect', 'permission', 'empty'].includes(reason)) return login(data, key, 'سجّل دخول', { small: true });
  if (kind(key) in GOOGLE && ['reconnect', 'scope'].includes(reason)) return login(data, key, 'سجّل دخول', { small: true });
  if (kind(key) in GOOGLE && OTHER.includes(reason)) return login(data, key, 'ادخل بإيميل تاني', { small: true }, true);
  const retry = button('جرّب تاني', { small: true, onClick: (event) => busy(event.currentTarget, () => (source.ready ? post('sync', { sources: [key] }).then(again) : settle(key, again))) });
  if (kind(key) in GOOGLE && step) return [button('افتح الخطوة', { small: true, onClick: () => googleGuide(data, step) }), reason === 'client' ? null : retry];
  return retry;
}

const cut = (service, label, again, { small, text = '' } = {}) => button('افصل', { kind: 'ghost', small, onClick: async () => {
  if (await confirmBox(`تفصل ${label}؟`, `المفتاح هيتمسح من الجهاز، والأرقام اللي اتقرت هتفضل موجودة. ${text}`, 'افصل', { danger: true })) {
    await post('disconnect', { service });
    toast(`${label} اتفصل.`);
    again();
  }
} });

const steps = (...items) => h('ol', { class: 'steps' }, items.filter(Boolean).map((item) => h('li', null, h('div', null, item))));

// ------------------------------------------------------------ signing in

// Opens the service's own sign-in page, which sends the browser back here.
// `other` is for an email that is not the one in use.
function login(data, service, label, options = {}, other = false) {
  return button(label, { kind: 'primary', ...options, onClick: (event) => busy(event.currentTarget, async () => {
    if (kind(service) in GOOGLE && !data.google.client) googleGuide(data);
    else location.href = (await post('begin', { service, other })).url;
  }) });
}

const choose = (service, again) => (kind(service) in PLATFORM ? pickAccounts : pickOne)(service, again);

// Back from a sign-in: what leaves no choice is chosen by the server. `same` is
// one more email for the ads that turned out to be linked already: whoever has
// two accounts under one email ticks the second one there.
async function settle(service, again, same = false) {
  let result = '';
  try {
    ({ result } = await post('settle', { service }));
    if (same && result !== 'failed') { result = 'ask'; toast('الإيميل ده مربوط أصلًا. لو حسابك التاني تحته، علّم عليه هنا.'); }
    if (result === 'done') toast('اتربط. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.');
  } catch (error) { toast(error.message, 'bad'); }
  settling = null;
  await again();
  try { if (result === 'ask') await choose(service, again); } catch (error) { toast(error.message, 'bad'); }
}

const accountNames = (data, where) => data.accounts.filter((item) => item.sign_in === where && item.enabled && item.access === 'open').map((item) => item.name).join('، ');
const looking = () => h('p', { class: 'soft' }, 'دخلت. بنشوف حساباتك…');
// What is chosen in a service, with the way to change it.
const chosenLine = (what, chosen, key, again) => h('div', { class: 'service-head' }, h('div', null, `${what}: `, h('strong', null, chosen || 'لسه مخترتش')),
  button(chosen ? 'غيّر' : 'اختار', { small: true, kind: chosen ? 'plain' : 'primary', onClick: (event) => busy(event.currentTarget, () => choose(key, again)) }));

function tiktokSection(data, again) {
  const { tiktok } = data;
  if (settling === 'tiktok') return looking();
  return [
    tiktok.failure ? notice('bad', tiktok.failure) : null,
    tiktok.connected ? [
      h('div', { class: 'service' }, chosenLine('حساب الإعلانات', accountNames(data, 'tiktok'), 'tiktok', again), health(data, 'tiktok', again)),
      h('div', { class: 'chips' }, login(data, 'tiktok', 'سجّل دخول تاني', { kind: 'plain' }), cut('tiktok', 'تيك توك', again)),
    ] : [
      h('p', null, 'ادخل بالحساب اللي بتفتح بيه TikTok Ads Manager ووافق، وهترجع هنا لوحدك.'),
      h('div', null, login(data, 'tiktok', 'سجّل دخول بتيك توك')),
      h('p', { class: 'note' }, 'الباسورد بيتكتب في صفحة تيك توك نفسها، واللوحة مش بتشوفه.'),
    ],
  ];
}

// ------------------------------------------------------------ Google

// A page of Google Cloud, opened on the owner's project once it is known.
const cloud = (data, path) => {
  const project = data.google.client?.project;
  return `https://console.cloud.google.com/${path}${project ? `${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(project)}` : ''}`;
};

// Google opens its pages on the first email of the browser, which may not be the one that made the project.
const owner = () => h('p', { class: 'note' }, 'لو الصفحة قالت إن مالكش صلاحية، غيّر الإيميل من صورتك اللي فوق في الركن، واختار اللي عملت بيه المشروع.');

function googleSection(data, again) {
  const { client, services, another } = data.google;
  const ads = Object.keys(services).filter((key) => kind(key) === 'google'), rest = Object.keys(services).filter((key) => !ads.includes(key));
  const cards = (keys) => keys.map((key) => googleService(data, key, services[key], again));
  const linked = Object.values(services).filter((held) => held.connected), short = linked.some((held) => held.until);
  return [
    h('p', null, 'كل خدمة ليها دخول لوحدها. ادخل لكل واحدة بالإيميل اللي بتفتحها بيه، حتى لو كل واحدة بإيميل.'),
    client ? null : notice('', 'أول مرة بس، جوجل بيطلب مشروع مجاني باسمك قبل ما يفتح الأرقام. مشروع واحد يكفي الخدمات كلها.', button('ابدأ التجهيز', { kind: 'primary', small: true, onClick: () => googleGuide(data) })),
    h('div', null, cards(ads), another ? moreAds(data, another, short) : null, cards(rest)),
    client ? [
      h('p', { class: 'note' }, 'لو ظهر تحذير إن جوجل مراجعش التطبيق، ده طبيعي لأنه مشروعك إنت: اضغط ', code('Continue'), '، أو ', code('Advanced'), ' وبعدها اللينك اللي تحتها. ولو كتب ', code('Access blocked'), '، يبقى الإيميل ده محتاج يتضاف في ',
        h('a', { href: cloud(data, 'auth/audience'), target: '_blank', rel: 'noopener noreferrer' }, h('bdi', { dir: 'ltr' }, 'Test users')), '.'),
      short ? h('p', { class: 'note' }, 'جوجل بيقفل كل دخول بعد 7 أيام، طول ما المشروع مكتوب عليه ', code('Testing'), '. بعد النشر الدخول بيفضل مفتوح.') : null,
      h('div', { class: 'chips' }, short || !linked.length ? button('خلّي الدخول دايم', { onClick: () => publishGuide(data) }) : null, button('خطوات التجهيز', { onClick: () => googleGuide(data) })),
    ] : null,
  ];
}

// One more email that opens the ads. The others stay linked, and all are counted.
function moreAds(data, { service, failure }, testing) {
  const first = service === 'google';
  return h('div', { class: 'more-ads', id: first ? null : `service-${service}` },
    failure ? notice('bad', failure) : null,
    login(data, service, 'ضيف حساب جوجل ادز تاني', { kind: 'plain', name: 'plus' }, true),
    h('p', { class: 'note' }, first ? 'لو عندك حسابين على إيميلين، اربط الأول وبعده التاني. الاتنين بيفضلوا مربوطين، وصرفهم بيتحسب مع بعض.'
      : 'للحساب اللي على إيميل تاني. اللي مربوط بيفضل زي ما هو، وصرف الكل بيتحسب مع بعض.',
      testing ? [' قبلها ضيف الإيميل الجديد في ', h('a', { href: cloud(data, 'auth/audience'), target: '_blank', rel: 'noopener noreferrer' }, h('bdi', { dir: 'ltr' }, 'Test users')), '، وإلا جوجل هيكتب ', code('Access blocked'), '.'] : null));
}

function googleService(data, key, held, again) {
  const [text, what] = GOOGLE[kind(key)], { name, problem } = data.sources[key];
  const chosen = kind(key) === 'google' ? accountNames(data, key) : held.chosen?.name;
  const until = problem?.code === 'reconnect' ? null : held.until;
  const beside = kind(key) === 'google' && Object.entries(data.google.services).some(([other, item]) => other !== key && kind(other) === 'google' && item.connected);
  const who = [held.email ? h('bdi', { dir: 'ltr' }, held.email) : '', until ? `${held.email ? ' · ' : ''}الدخول لحد ${dayText(until, { weekday: true })}` : ''];
  return h('div', { class: 'service', id: `service-${key}` },
    h('div', { class: 'service-head' }, h('div', null, h('strong', null, name), h('small', null, held.connected && (held.email || until) ? who : text)), status(data, [key])),
    held.failure ? notice('bad', held.failure) : null,
    settling === key ? looking() : held.connected ? [
      chosenLine(what, chosen, key, again),
      health(data, key, again),
      h('div', { class: 'chips' }, OTHER.includes(problem?.code) ? null : login(data, key, 'غيّر الإيميل', { kind: 'plain', small: true }, true),
        cut(key, name, again, { small: true, text: beside ? 'وصرف الحساب ده بعد كده مش هيتخصم من الربح.' : '' })),
    ] : login(data, key, 'سجّل دخول', { small: true }));
}

const GUIDE = [
  ['اعمل مشروع', ['اكتب الاسم Terra Dashboard واضغط ', code('Create'), '. ينفع يتعمل بأي إيميل عندك، ومشروع واحد يكفي الخدمات كلها. لو عملته قبل كده، عدّي الخطوة دي.'],
    [['projectcreate', 'افتح صفحة المشروع']]],
  ['فعّل الخدمات', ['اختار المشروع اللي عملته، واضغط ', code('Next'), ' وبعدها ', code('Enable'), '. لو فيه خدمة متفعّلة قبل كده مش هيحصل لها حاجة.'],
    [[`flows/enableapi?apiid=${APIS}`, 'افتح صفحة التفعيل']]],
  ['الإيميلات المسموح لها', ['في الصفحة الأولى، لو لقيت ', code('Get started'), ' اضغطها، واكتب اسم وإيميلك، واختار ', code('External'), '. وفي التانية، تحت ', code('Test users'), '، اضغط ', code('Add users'), ' واكتب كل إيميل هتسجّل بيه دخول: إيميلات الإعلانات، وإيميل أنلتكس، وإيميل سيرش كونسول.'],
    [['auth/overview', 'الصفحة الأولى'], ['auth/audience', 'الصفحة التانية']]],
  ['تصريح الإعلانات', ['لو المستوى المكتوب ', code('Explorer'), ' يبقى تمام، عدّي الخطوة دي. حده 2,880 عملية في اليوم، واللوحة بتستخدم حوالي 200 لكل حساب إعلانات. ولو لسه مفيش مستوى: اضغط ', code('Manage'), '، وفي Overview افتح ', code('Upgrade access level'), ' واضغط ', code('Apply for access'), '.'],
    [['apis/library/googleads.googleapis.com', 'افتح Google Ads API']]],
  ['ملف الدخول', ['اضغط ', code('Create client'), '، واختار ', code('Desktop app'), '، واضغط ', code('Create'), '. قبل ما تقفل النافذة اضغط ', code('Download JSON'), '، واللوحة هتلاقي الملف لوحدها.'],
    [['auth/clients', 'افتح صفحة الملف']]],
];

// While the project is in testing, Google closes every sign-in after a week.
// Publishing ends that, and stays locked until the branding page is complete.
function publishGuide(data) {
  const { site } = data.google;
  dialog('خلّي الدخول دايم', [
    h('p', null, 'طول ما المشروع مكتوب عليه ', code('Testing'), '، جوجل بيقفل كل دخول بعد 7 أيام. بعد النشر بيفضل مفتوح. زرار النشر بيفضل مقفول لحد ما صفحة Branding تكمل:'),
    steps(
      h('p', null, 'في Branding، تحت ', code('Authorized domains'), '، ضيف ', code(site), '. دي الأول، قبل اللينكات.'),
      h('p', null, 'تحت ', code('App domain'), ' اكتب في ', code('Application home page'), ' العنوان ', code(`https://${site}`), '، وانسخ من آخر صفحة المتجر لينك سياسة الخصوصية في ', code('Privacy policy link'), '، ولينك الشروط في ', code('Terms of service link'), '.'),
      h('p', null, 'اتأكد إن اسم التطبيق والإيميلين مكتوبين، وسيب ', code('App logo'), ' فاضي، واضغط ', code('Save'), '.'),
      h('p', null, 'في Audience اضغط ', code('Publish app'), ' وبعدها ', code('Confirm'), '. لو كتب لك إن التطبيق محتاج مراجعة، سيبها: الاستخدام الشخصي مش محتاجها.'),
      h('p', null, 'ارجع هنا وسجّل دخول تاني لكل خدمة، لأن الدخول القديم بيفضل مؤقت.')),
    h('div', { class: 'chips' }, link(cloud(data, 'auth/branding'), 'افتح Branding', 'primary'), link(cloud(data, 'auth/audience'), 'افتح Audience')),
    owner(),
    h('p', { class: 'note' }, 'لو زرار النشر فضل مقفول بعد الحفظ، كمّل عادي: كل 7 أيام سجّل دخول تاني، وأرقامك القديمة بتفضل موجودة.'),
  ]);
}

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
    body.replaceChildren(notice('good', ['الملف وصل، والمشروع جاهز: ', code(project || 'Google')]), h('p', null, 'فاضل الدخول: كل خدمة ليها زرار لوحدها، فادخل لكل واحدة بالإيميل بتاعها.'), h('div', null, button('كمّل للدخول', { kind: 'primary', onClick: () => box.close() })));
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
      h('div', { class: 'chips' }, links.map(([path, label]) => link(cloud(data, path), label, 'primary'))),
      ...(place.step ? [owner()] : []),
      ...(last ? [waiting, h('p', { class: 'note' }, 'لو نزل في مكان تاني: ', h('label', { class: 'link' }, 'اختار الملف بإيدك', file))] : []),
      h('div', { class: 'dialog-actions' }, last ? null : button('خلّصتها، اللي بعدها', { onClick: () => move(place.step + 1) }), place.step ? button('ارجع', { kind: 'ghost', onClick: () => move(place.step - 1) }) : null));
    look();
  };
  const back = () => { if (!document.hidden) look(); };
  document.addEventListener('visibilitychange', back);
  const box = dialog('تجهيز جوجل، مرة واحدة بس', body, { onClose: () => { clearTimeout(timer); document.removeEventListener('visibilitychange', back); if (done) redraw(); } });
  show();
}

// ------------------------------------------------------------ choosing accounts

const TITLES = { analytics: 'اختار موقع المتجر في أنلتكس', search: 'اختار موقع المتجر في سيرش كونسول' };

async function pickOne(name, again) {
  const { options, chosen } = await get('google/options', { service: name });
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
  const { options, elsewhere } = await get('accounts', { service: where });
  if (options.every((item) => item.closed)) { toast('الحساب اللي دخلت بيه مفيهوش حسابات إعلانات.', 'bad'); return; }
  const boxes = options.map((item) => h('input', { type: 'checkbox', checked: item.on || options.length === 1, value: item.id }));
  const list = (closed) => h('ul', { class: 'options' }, options.map((item, index) => (item.closed !== closed ? null : h('li', null, h('label', null, boxes[index], h('span', null, h('strong', null, item.name), h('small', null, `${UNITS[item.currency] || item.currency} · `, code(item.id))))))));
  await new Promise((closed) => {
    const box = dialog(`حسابات ${PLATFORM[kind(where)]}`, h('form', { class: 'form', onSubmit: (event) => {
      event.preventDefault();
      busy(event.submitter, async () => {
        await post('accounts', { service: where, accounts: options.map((item, index) => ({ ...item, on: boxes[index].checked })) });
        box.close();
        toast('اتحفظ. بنحمّل الأرقام، ممكن تاخد دقايق أول مرة.');
        again();
      });
    } }, h('p', { class: 'soft' }, 'علّم على حسابات تيرا بس. صرف أي حساب معلّم عليه بيتخصم من ربح المتجر.'),
    list(false),
    elsewhere.length ? h('p', { class: 'note' }, 'مربوط بالفعل من إيميل تاني: ', h('bdi', null, elsewhere.join('، '))) : null,
    options.some((item) => item.closed) ? [h('h3', null, 'مش مفتوحة بالدخول ده'), h('p', { class: 'soft' }, 'أرقامها القديمة محفوظة هنا ومش هتتحدّث. لو حساب منهم مش بتاع المتجر، شيل العلامة وصرفه مش هيتحسب.'), list(true)] : null,
    h('div', { class: 'dialog-actions' }, button('احفظ', { kind: 'primary', type: 'submit' }))), { onClose: closed });
  });
}

// ------------------------------------------------------------ assistants

function aiState({ chatgpt, claude }) {
  const linked = [chatgpt.plan ? 'ChatGPT' : '', claude.linked ? 'Claude' : ''].filter(Boolean);
  return linked.length ? tag(`مربوط: ${linked.join(' و')}`, 'good', 'check') : tag('مش مربوط', 'faint');
}

function aiSection({ chatgpt, claude }, again, go) {
  const signed = chatgpt.accounts.length > 0;
  return [
    h('p', null, 'بيقرا أرقام اللوحة ويجهّز التغييرات، وكل تغيير بيستنى «تأكيد» منك هنا. ينفع تربط الاتنين مع بعض.'),
    h('div', { class: 'service' },
      h('div', { class: 'service-head' }, h('div', null, h('strong', { class: 'with-icon' }, icon('chatgpt', 17), 'ChatGPT'), h('small', null, 'جوه اللوحة، في صفحة «المساعد»، وتختار الموديل اللي عاوزه. محتاج اشتراك Plus أو Pro.')),
        chatgpt.plan ? button('افتح المساعد', { small: true, onClick: () => go('assistant') }) : null),
      chatgpt.failure ? notice('bad', chatgpt.failure) : null,
      signed ? h('div', null, accounts(chatgpt, again)) : null,
      h('div', null, signed ? enter('ادخل بحساب تاني', { small: true }) : enter())),
    h('div', { class: 'service' },
      h('div', { class: 'service-head' }, h('div', null, h('strong', { class: 'with-icon' }, icon('claude', 17), 'Claude'), h('small', null, 'من برنامج Claude اللي على جهازك، وبحسابك فيه. بيفتح اللوحة ويستخدمها بنفسه.')),
        claude.linked ? h('small', null, claude.used ? `آخر مرة استخدمها ${agoText(claude.used)}` : 'لسه مستخدمهاش') : null),
      h('div', { class: 'chips' },
        button(claude.linked ? 'ثبّته تاني' : 'اربط Claude', { small: true, kind: claude.linked ? 'plain' : 'primary', onClick: (event) => busy(event.currentTarget, async () => { claudeSteps(await post('claude/link')); await again(); }) }),
        claude.linked ? button('افصل', { small: true, kind: 'ghost', onClick: async () => {
          if (!await confirmBox('تفصل Claude؟', 'مش هيقدر يقرا اللوحة ولا يجهّز فيها حاجة، لحد ما تربطه تاني.', 'افصل', { danger: true })) return;
          await post('disconnect', { service: 'claude' });
          toast('Claude اتفصل.');
          again();
        } }) : null)),
    h('p', { class: 'note' }, 'Claude مش بيسمح لبرنامج تاني يدخل بحسابك، فعشان كده بيستخدم اللوحة من برنامجه، من غير مفاتيح ومن غير فلوس زيادة.'),
  ];
}

// The Claude app asks the owner before it takes the extension. When Windows does
// not know what opens the file, it is dragged in by hand.
function claudeSteps({ file, folder, opened }) {
  const byHand = steps(
    ['افتح برنامج Claude على جهازك. لو مش عندك، ', h('a', { href: 'https://claude.com/download', target: '_blank', rel: 'noopener noreferrer' }, 'نزّله من هنا'), ' وادخل بحسابك.'],
    ['من اسمك تحت افتح ', code('Settings'), ' وبعدها ', code('Extensions')],
    ['اسحب ملف ', code(file), opened === 'folder' ? ' من الفولدر اللي فتحناه، ' : [' من ', code(folder)], 'وسيبه فوق الصفحة دي، واضغط ', code('Install')]);
  dialog('ربط Claude', [
    opened === 'app' ? [h('p', null, 'برنامج Claude فتح نافذة فيها «لوحة تيرا ستور». اضغط ', code('Install'), ' ووافق.'),
      h('details', { class: 'sub' }, h('summary', null, 'مفتحتش؟'), byHand)] : byHand,
    h('p', null, 'بعدها اسأله في محادثة جديدة: «كسبنا ولا خسرنا الشهر ده؟». أول مرة هيستأذنك قبل ما يفتح اللوحة.'),
  ]);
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
