// The changes an assistant prepared. Nothing in them has happened yet: each one
// runs when the owner presses confirm on its card, and never before.
import { h, icon, post, agoText, counted } from './lib.js';
import { button, busy, notice, tag, toast } from './ui.js';

const STATES = {
  done: ['اتنفّذ', 'good', 'check'], failed: ['متنفّذش', 'bad', 'triangle-alert'], cancelled: ['ملغي', 'calm'],
  expired: ['عدّى وقته', 'calm'], replaced: ['متبدّل', 'calm'], running: ['بيتنفّذ…', 'calm', 'hourglass'],
};
const FEW = 3;
let open = false;  // whether a long list was opened

async function answer(item, what, onDone) {
  const now = await post(`changes/${what}`, { id: item.id });
  if (what === 'confirm') toast(now.message || 'اتنفّذ.', now.state === 'done' ? 'ok' : 'bad');
  await onDone();
  return now;
}

// One change: what it is, the value now and the value after, and who asked.
export function card(item, onDone) {
  const waiting = item.state === 'waiting';
  return h('article', { class: 'ask' },
    h('div', { class: 'ask-head' },
      h('div', null, h('strong', null, item.title, item.subject ? [': ', h('bdi', null, item.subject)] : null), item.place ? h('small', null, h('bdi', null, item.place)) : null),
      h('small', { class: 'ask-who' }, icon(item.who, 14), `جهّزه ${item.name} ${agoText(item.at)}`)),
    h('ul', { class: 'ask-lines' }, item.lines.map((line) => h('li', null, h('span', { class: 'ask-name' }, h('bdi', null, line.label)),
      h('span', { class: 'ask-value' }, line.old ? [h('span', null, h('bdi', null, line.old)), icon('arrow-left', 15)] : null, h('strong', null, h('bdi', null, line.new)))))),
    item.reason ? h('p', { class: 'note' }, `كلام ${item.name}: «`, h('bdi', null, item.reason), '»') : null,
    waiting ? [item.message ? notice('warn', item.message) : null, item.warnings.map((text) => notice('warn', text)), item.notes.map((text) => h('p', { class: 'note' }, text)),
      h('div', { class: 'ask-actions' },
        button('تأكيد', { kind: item.danger ? 'danger' : 'primary', name: 'check', small: true, onClick: (event) => busy(event.currentTarget, () => answer(item, 'confirm', onDone)) }),
        button('إلغاء', { small: true, onClick: (event) => busy(event.currentTarget, () => answer(item, 'cancel', onDone)) }))]
      : h('div', { class: 'ask-end' }, tag(...STATES[item.state]), item.message ? h('span', null, item.message) : null));
}

// Everything that waits, above any page.
export function waitingBlock(items, onDone, onOpen) {
  if (!items.length) { open = false; return null; }
  const all = open || items.length <= FEW;
  const ready = items.filter((item) => item.state === 'waiting');
  return h('section', { class: 'block asks', 'aria-label': 'تغييرات مستنية تأكيدك' },
    h('div', { class: 'block-head' }, h('div', null, h('h2', null, counted(items.length, 'تغيير واحد مستني تأكيدك', 'تغييرين مستنيين تأكيدك', 'تغييرات مستنية تأكيدك', 'تغيير مستني تأكيدك')),
      h('p', { class: 'note' }, items.length > 1 ? 'لسه مفيش حاجة منهم اتنفّذت.' : 'لسه متنفّذش.'))),
    (all ? items : items.slice(0, FEW)).map((item) => card(item, onDone)),
    h('div', { class: 'ask-actions' },
      all ? null : button(`اعرض الكل (${items.length})`, { small: true, onClick: () => { open = true; onOpen(); } }),
      all && ready.length > 1 ? button(`أكّد الكل (${ready.length})`, { small: true, name: 'check', onClick: (event) => busy(event.currentTarget, () => every(ready, onDone)) }) : null));
}

// One after the other. The first that does not go through stops the rest.
async function every(items, onDone) {
  try {
    for (const item of items) {
      const now = await post('changes/confirm', { id: item.id });
      if (now.state !== 'done') { toast(now.message || 'فيه تغيير متنفّذش، فالباقي وقف.', 'bad'); return; }
    }
    toast('اتنفّذوا كلهم.');
  } finally {
    await onDone();
  }
}
