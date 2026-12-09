// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'reports',
  title: 'التقارير',
  icon: 'chart',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'التقارير' }), emptyState({ icon: 'chart', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
