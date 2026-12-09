// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'budget',
  title: 'الميزانية',
  icon: 'pie',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الميزانية' }), emptyState({ icon: 'pie', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
