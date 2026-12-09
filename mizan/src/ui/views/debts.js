// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'debts',
  title: 'الديون والسلف',
  icon: 'handshake',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الديون والسلف' }), emptyState({ icon: 'handshake', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
