// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'goals',
  title: 'الأهداف',
  icon: 'target',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الأهداف' }), emptyState({ icon: 'target', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
