// Changing a campaign: ask, show what will change, and act only after the owner
// presses confirm. The server reads the live value before and after.
import { h, icon, post, moneyText, digits, UNITS } from './lib.js';
import { button, busy, dialog, notice, toast, field, amountInput } from './ui.js';

export const STATES = { on: 'شغّالة', off: 'واقفة', removed: 'ممسوحة', unknown: 'من ملف' };
const KINDS = { daily: 'في اليوم', total: 'إجمالي' };

export function budgetText(amount, currency, kind) {
  if (!amount) return '—';
  return `${moneyText(amount, { currency })}${KINDS[kind] ? ` ${KINDS[kind]}` : ''}`;
}

export function stateLabel(state) {
  return h('span', { class: `state ${state}` }, h('i'), STATES[state] || STATES.unknown);
}

const target = (campaign, group) => ({
  platform: campaign.platform, account_id: campaign.account_id, campaign_id: campaign.id,
  level: group ? 'group' : 'campaign', target_id: group ? group.id : campaign.id,
});

export function switchButton(campaign, group, onDone) {
  const on = (group || campaign).state === 'on';
  return button(on ? 'وقّف' : 'شغّل', { name: on ? 'pause' : 'play', small: true, onClick: (event) => busy(event.currentTarget, () => ask(
    { ...target(campaign, group), action: 'state', value: on ? 'off' : 'on' }, onDone)) });
}

export function budgetButton(campaign, group, onDone) {
  const item = group || campaign;
  return h('button', { type: 'button', class: 'edit', title: 'غيّر الميزانية', onClick: () => newBudget(campaign, group, onDone) },
    h('span', null, budgetText(item.budget, campaign.currency, item.budget_kind)), icon('pencil', 14));
}

function newBudget(campaign, group, onDone) {
  const item = group || campaign;
  const amount = amountInput({ value: String(item.budget), 'aria-label': 'الميزانية الجديدة' });
  const steps = h('div', { class: 'chips' }, [-0.5, -0.2, 0.2, 0.5].map((step) => h('button', { type: 'button', class: 'chip', onClick: () => {
    amount.value = String(Math.round(item.budget * (1 + step) * 100) / 100);
  } }, h('bdi', { dir: 'ltr' }, `${step > 0 ? '+' : '−'}${Math.abs(step * 100)}%`))));
  const box = dialog('غيّر الميزانية', h('form', { class: 'form', onSubmit: (event) => {
    event.preventDefault();
    busy(event.submitter, async () => {
      if (await ask({ ...target(campaign, group), action: 'budget', value: amount.value }, onDone)) box.close();
    });
  } },
  h('p', { class: 'soft' }, h('bdi', null, item.name)),
  h('p', null, 'الميزانية دلوقتي: ', h('strong', null, budgetText(item.budget, campaign.currency, item.budget_kind))),
  field('الميزانية الجديدة', h('div', { class: 'joined' }, amount, h('span', null, `${UNITS[campaign.currency] || campaign.currency} ${KINDS[item.budget_kind] || ''}`))),
  steps,
  h('div', { class: 'dialog-actions' }, button('راجع التغيير', { kind: 'primary', type: 'submit' }), button('رجوع', { onClick: () => box.close() }))));
  amount.focus();
  amount.select();
}

// Shows the change exactly as it would happen. True once it was confirmed.
async function ask(request, onDone) {
  const plan = await post('control/preview', request);
  const money = (value) => budgetText(value, plan.currency, plan.budget_kind);
  const state = plan.action === 'state';
  const label = state ? (plan.new === 'on' ? 'أيوه، شغّلها' : 'أيوه، وقّفها') : 'أيوه، غيّر الميزانية';
  return new Promise((resolve) => {
    let done = false;
    const trouble = h('div');
    const agree = button(label, { kind: plan.new === 'off' ? 'danger' : 'primary', onClick: (event) => busy(event.currentTarget, async () => {
      try {
        const answer = await post('control/apply', { token: plan.token });
        done = true;
        box.close();
        toast(answer.message || (state ? (plan.new === 'on' ? 'الحملة اشتغلت.' : 'الحملة وقفت.') : 'الميزانية اتغيّرت.'));
        onDone?.();
      } catch (error) {
        trouble.replaceChildren(notice('bad', error.message));
        agree.remove();
      }
    }) });
    const box = dialog('تأكيد التغيير', [
      h('p', null, h('strong', null, h('bdi', null, plan.name)), h('br'), h('small', null, `${plan.level === 'group' ? 'مجموعة إعلانية في' : 'حملة في'} ${plan.account}`)),
      h('div', { class: 'change' }, h('span', null, state ? STATES[plan.old] : money(plan.old)), icon('arrow-left', 20),
        h('strong', null, state ? STATES[plan.new] : money(plan.new))),
      plan.warnings.map((text) => notice('warn', text)),
      plan.notes.map((text) => notice('', text)),
      trouble,
      h('div', { class: 'dialog-actions' }, agree, button('سيبها زي ما هي', { onClick: () => box.close() })),
    ], { onClose: () => resolve(done) });
  });
}

export function changeText(item) {
  if (item.action === 'state') return [STATES[item.old_value] || item.old_value, icon('arrow-left', 14), h('strong', null, STATES[item.new_value] || item.new_value)];
  const amount = (value) => `\u2066${digits(Number(value))}\u2069`;
  return ['الميزانية ', amount(item.old_value), icon('arrow-left', 14), h('strong', null, amount(item.new_value)), ` ${UNITS[item.currency] || item.currency}`];
}
