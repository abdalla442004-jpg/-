// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'accounts',
  title: 'الحسابات',
  icon: 'wallet',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الحسابات' }), emptyState({ icon: 'wallet', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
