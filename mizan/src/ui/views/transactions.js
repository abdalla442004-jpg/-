// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'transactions',
  title: 'المعاملات',
  icon: 'list',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'المعاملات' }), emptyState({ icon: 'list', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
