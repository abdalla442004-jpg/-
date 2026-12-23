// Signing in with ChatGPT, for the assistant's page and for the settings.
import { h, icon, post } from './lib.js';
import { button, busy, tag, confirmBox, toast } from './ui.js';

const USAGE = 'https://chatgpt.com/settings/usage';

// OpenAI asks for this look: its logo on black or on white, and the mark in the attribute.
export function enter(label = 'كمّل بـ ChatGPT', { account, consent, small } = {}) {
  return h('button', { type: 'button', class: `btn siwc${small ? ' small' : ''}`, 'data-oai-siwc-button': true, onClick: (event) => busy(event.currentTarget, async () => {
    location.href = (await post('begin', { service: 'chatgpt', account, consent })).url;
  }) }, icon('chatgpt', small ? 15 : 18), h('span', null, label));
}

export const usage = (kind = '') => h('a', { class: kind ? `btn ${kind} small` : null, href: USAGE, target: '_blank', rel: 'noopener noreferrer' }, 'إدارة الاستخدام');

const allow = (account) => enter('اسمح باستخدام اشتراكي', { account, consent: true, small: true });

// What gets the owner past a problem, beside its words.
export function wayOut(code, about) {
  if (code === 'limit') return usage('primary');
  if (code === 'reconnect') return enter('ادخل تاني', { account: about.active, small: true });
  if (code === 'no_plan') return allow(about.active);
  if (code === 'not_eligible' || code === 'refused') return enter('ادخل بحساب تاني', { small: true });
  return null;
}

export function accounts(about, again) {
  const act = (label, path, body) => button(label, { small: true, onClick: (event) => busy(event.currentTarget, async () => { await post(path, body); await again(); }) });
  const leave = (item) => button('خروج', { small: true, kind: 'ghost', onClick: async (event) => {
    const pressed = event.currentTarget;
    if (!await confirmBox('تخرج من الحساب ده؟', 'اللوحة مش هتستخدم اشتراكه، والمحادثة والأرقام بتفضل موجودة.', 'اخرج', { danger: true })) return;
    await busy(pressed, async () => {
      const { confirmed } = await post('disconnect', { service: 'chatgpt', account: item.id });
      if (confirmed) toast('خرجت من الحساب.');
      else toast('خرجت من هنا، بس ChatGPT مردّش بالتأكيد. افصل Terra Dashboard من إعدادات ChatGPT كمان.', 'bad');
      await again();
    });
  } });
  return about.accounts.map((item) => h('div', { class: 'service' },
    h('div', { class: 'service-head' }, h('div', null, h('strong', null, h('bdi', null, item.name || item.email || 'حساب ChatGPT')), item.name && item.email ? h('small', null, h('bdi', { dir: 'ltr' }, item.email)) : null),
      item.signed_in ? (item.active ? tag('المستخدم دلوقتي', 'good', 'check') : null) : tag('خارج', 'faint')),
    item.signed_in && item.active && !about.plan ? h('p', { class: 'note' }, 'مفيش إذن باستخدام الاشتراك، فالمساعد واقف.') : null,
    h('div', { class: 'chips' }, item.signed_in
      ? [item.active ? (about.plan ? null : allow(item.id)) : act('استخدمه', 'chatgpt/use', { account: item.id }), leave(item)]
      : [enter('ادخل تاني', { account: item.id, small: true }), act('شيله من القايمة', 'chatgpt/forget', { account: item.id })])));
}
