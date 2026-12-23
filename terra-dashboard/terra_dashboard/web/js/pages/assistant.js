// The conversation with ChatGPT, which uses the dashboard to answer. The server
// does the asking, so an answer goes on while another page is open.
import { h, icon, get, post, app, counted } from '../lib.js';
import { button, busy, select, notice, toast, dialog, confirmBox } from '../ui.js';
import { card } from '../changes.js';
import { markdown } from '../markdown.js';
import { enter, usage, wayOut, accounts } from '../chatgpt.js';

const IDEAS = [
  'كسبنا ولا خسرنا آخر 30 يوم، وإيه السبب؟', 'أنهي حملات بتخسر، وتنصحني بإيه؟', 'قارن الأسبوع ده باللي قبله.',
  'أنهي منتجات لسه ناقصها التكلفة؟', 'جهّز لي إيقاف أي حملة بتصرف من غير مبيعات.',
];
let draft = '';  // a question half written, kept while other pages are open
let timer;

export async function draw({ query, reload, go, refresh }) {
  let data = await get('assistant');
  if (query.signed) history.replaceState(null, '', '#/assistant');
  if (query.signed === 'failed' && data.chatgpt.connected) toast(data.chatgpt.failure || 'الدخول مكملش. جرّب تاني.', 'bad');
  const again = () => reload({ quiet: true });
  if (data.chatgpt.plan && !data.welcomed) welcome();
  if (!data.chatgpt.connected && !data.turns.length) return signIn(data.chatgpt, again, go);

  const views = new Map();
  let running = null;
  const send = async (question) => { await post('assistant/ask', { question }); await look(true); };
  const stop = async () => { await post('assistant/stop'); await look(); };
  const fresh = async () => {
    if (!await confirmBox('تبدأ محادثة جديدة؟', 'المحادثة دي هتتمسح من اللوحة. التغييرات اللي مستنية تأكيدك بتفضل موجودة.', 'ابدأ محادثة جديدة')) return;
    await post('assistant/new');
    await again();
  };

  const composer = data.chatgpt.plan ? compose(data.chatgpt, { send, stop, go }) : null;
  const hello = h('div', { class: 'hello' }, h('h2', null, 'اسأل عن أرقامك، أو اطلب تغيير'),
    h('p', { class: 'soft' }, 'بيقرا كل اللي في اللوحة ويجهّز لك التغيير، وإنت اللي بتضغط «تأكيد».'),
    composer ? h('div', { class: 'chips' }, IDEAS.map((idea) => h('button', { type: 'button', class: 'chip', onClick: (event) => busy(event.currentTarget, () => send(idea)) }, idea))) : null);
  const log = h('div', { class: 'turns', role: 'log', 'aria-label': 'المحادثة' });
  const restart = h('div', { class: 'chat-new' }, button('محادثة جديدة', { name: 'square-pen', small: true, kind: 'ghost', onClick: fresh }));
  const page = h('div', { class: 'chat' }, hello, log, h('div', { class: 'chat-foot' }, restart,
    composer ? composer.node : data.chatgpt.connected ? notice('warn', 'مفيش إذن باستخدام اشتراكك، فالمساعد واقف.', wayOut('no_plan', data.chatgpt))
      : notice('', data.chatgpt.failure || 'المساعد محتاج تدخل بحساب ChatGPT.', enter(undefined, { account: data.chatgpt.active, small: true }))));

  function paint() {
    const near = window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 160;
    const here = new Set(data.turns.flatMap((turn) => turn.changes.map((item) => item.id)));
    const moved = [...here].some((id) => !app.here.has(id));
    app.here = here;
    hello.hidden = data.turns.length > 0;
    restart.hidden = !hello.hidden;
    data.turns.forEach((turn, index) => {
      if (!views.has(turn.id)) { views.set(turn.id, turnView(turn)); log.append(views.get(turn.id).node); }
      views.get(turn.id).update(turn, { onDone: () => Promise.all([look(), refresh()]), last: index === data.turns.length - 1, about: data.chatgpt, send, fresh });
    });
    if (moved || running === true && !data.running) refresh();
    if (running !== data.running) { running = data.running; composer?.wait(running); }
    if (near && page.isConnected) window.scrollTo(0, document.documentElement.scrollHeight);
  }

  async function look(jump) {
    clearTimeout(timer);
    try { data = await get('assistant'); } catch (error) { if (error.code !== 'closed') throw error; }
    paint();
    if (jump) window.scrollTo(0, document.documentElement.scrollHeight);
    follow();
  }
  const follow = () => { clearTimeout(timer); if (data.running) timer = setTimeout(() => { if (page.isConnected) look(); }, 600); };

  const first = document.getElementById('view').dataset.page !== 'assistant';
  paint();
  setTimeout(() => { if (first && page.isConnected && data.turns.length) window.scrollTo(0, document.documentElement.scrollHeight); follow(); }, 0);
  return page;
}

// ------------------------------------------------------------ one question and its answer

function turnView(turn) {
  const [steps, said, cards, end] = [h('div'), h('div', { class: 'said' }), h('div', { class: 'said-cards' }), h('div')];
  const node = h('article', { class: 'turn' }, h('p', { class: 'asked', dir: 'auto' }, turn.question), steps, said, cards, end);
  const marks = new Map();
  // Only what changed is drawn again, so a card is not replaced under the owner's finger.
  const put = (place, value, make) => {
    const mark = JSON.stringify(value);
    if (marks.get(place) === mark) return;
    marks.set(place, mark);
    place.replaceChildren(...[make()].flat(2).filter(Boolean));
  };
  return { node, update(now, { onDone, last, about, send, fresh }) {
    const busyNow = now.state === 'running';
    put(steps, [now.steps, busyNow, Boolean(now.answer)], () => stepsLine(now, busyNow));
    put(said, now.answer, () => markdown(now.answer));
    put(cards, now.changes, () => now.changes.map((item) => card(item, onDone)));
    put(end, [now.state, now.error, last], () => {
      if (now.state === 'stopped') return h('p', { class: 'note' }, 'وقّفت الرد.');
      if (now.state === 'done') return h('p', { class: 'note' }, now.model);
      if (!now.error) return null;
      const { code, message } = now.error;
      const retry = () => button('اسأل تاني', { small: true, onClick: (event) => busy(event.currentTarget, () => send(now.question)) });
      if (!last || !about.plan) return notice('bad', message);  // the way back in is under the conversation
      return notice('bad', message, code === 'long' ? button('محادثة جديدة', { small: true, onClick: fresh }) : ['limit', 'not_eligible', 'refused'].includes(code) ? wayOut(code, about) : retry());
    });
  } };
}

function stepsLine({ steps, answer }, busyNow) {
  const at = steps.find((step) => step.state === 'running');
  if (busyNow) return at || !answer ? h('p', { class: 'working' }, icon('refresh-cw', 15), at ? `بيستخدم «${at.title}»…` : 'بيفكر…') : null;
  if (!steps.length) return null;
  const names = [...new Set(steps.map((step) => step.title))];
  return h('details', { class: 'used' }, h('summary', null, `استخدم اللوحة ${counted(steps.length, 'مرة واحدة', 'مرتين', 'مرات', 'مرة')}`), h('p', { class: 'note' }, names.join('، ')));
}

// ------------------------------------------------------------ writing a question

function compose(about, { send, stop, go }) {
  let waiting = false;
  const text = h('textarea', { rows: 1, maxlength: 4000, dir: 'auto', placeholder: 'اكتب سؤالك أو اللي عاوز تغيّره', 'aria-label': 'سؤالك', value: draft });
  const grow = () => { draft = text.value; text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight + 2, 220)}px`; };
  const press = button('', { name: 'send-horizontal', kind: 'primary', type: 'submit', title: 'ابعت' });
  const halt = button('', { name: 'square', title: 'وقّف الرد', onClick: (event) => busy(event.currentTarget, stop) });
  const model = h('span', { class: 'model' }, h('small', null, 'بنجيب الموديلات…'));
  const trouble = h('div');
  const node = h('form', { class: 'composer', onSubmit: (event) => {
    event.preventDefault();
    const question = text.value.trim();
    if (!question || waiting) return;
    busy(press, async () => {
      await send(question);
      text.value = '';
      grow();
    });
  } }, trouble, h('div', { class: 'composer-text' }, text, press, halt),
  h('div', { class: 'composer-foot' }, model, h('small', { class: 'plan' }, icon('chatgpt', 14), 'بيستخدم اشتراك ChatGPT · ', usage()),
    h('small', { class: 'end' }, h('button', { type: 'button', class: 'link', title: 'غيّر الحساب', onClick: () => go('settings', { section: 'ai' }) }, h('bdi', { dir: 'ltr' }, about.accounts.find((item) => item.active)?.email || 'الحساب')))));
  text.addEventListener('input', grow);
  text.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); node.requestSubmit(); } });
  setTimeout(() => { grow(); text.focus({ preventScroll: true }); }, 0);
  get('assistant/models').then(({ models, chosen }) => {
    const list = select(models.map((item) => [item.id, item.name]), chosen, { 'aria-label': 'الموديل', onChange: () => post('assistant/model', { model: list.value }).catch((error) => toast(error.message, 'bad')) });
    model.replaceChildren(list);
  }).catch((error) => {
    model.replaceChildren();
    trouble.replaceChildren(notice('bad', error.message, wayOut(error.code, about)));
  });
  return { node, wait(on) { waiting = on; press.hidden = on; halt.hidden = !on; } };
}

// ------------------------------------------------------------ the first time

function signIn(about, again, go) {
  return h('section', { class: 'block first' },
    h('span', { class: 'first-mark' }, icon('sparkles', 26)),
    h('h2', null, 'اسأل عن أرقامك، واطلب التغيير بكلامك'),
    h('p', null, 'المساعد بيقرا كل اللي في اللوحة، وبيجهّز لك التغيير: يوقّف حملة، يغيّر ميزانية، يكتب تكلفة منتج أو مصروف. ومفيش حاجة بتتنفّذ غير لما تضغط «تأكيد».'),
    about.failure ? notice('bad', about.failure) : null,
    about.accounts.length ? h('div', { class: 'first-accounts' }, accounts(about, again)) : null,
    enter(about.accounts.length ? 'ادخل بحساب تاني' : undefined),
    h('ul', { class: 'first-notes' },
      h('li', null, 'محتاج اشتراك ChatGPT Plus أو Pro. الأسئلة بتتحسب من اشتراكك، من غير مفاتيح.'),
      h('li', null, 'الباسورد بيتكتب في صفحة ChatGPT نفسها، واللوحة مش بتشوفه ولا بتشوف محادثاتك هناك.'),
      h('li', null, 'الأرقام اللي السؤال محتاجها بتروح لـ ChatGPT على حسابك إنت.')),
    h('p', { class: 'note' }, 'بتستخدم Claude؟ برنامجه على جهازك يقدر يستخدم اللوحة كمان. ', h('button', { type: 'button', class: 'link', onClick: () => go('settings', { section: 'ai' }) }, 'اربط Claude')));
}

function welcome() {
  post('assistant/welcomed').catch(() => {});
  const box = dialog('أنت بتستخدم اشتراك ChatGPT', [
    h('span', { class: 'first-mark' }, icon('chatgpt', 28)),
    h('p', null, 'أسئلتك هنا بتتحسب من اشتراكك في ChatGPT. تقدر تشوف الاستخدام، أو تحط حد للوحة، من إعدادات ChatGPT.'),
    h('div', { class: 'dialog-actions' }, button('تمام', { kind: 'primary', onClick: () => box.close() }), usage('ghost')),
  ]);
}
