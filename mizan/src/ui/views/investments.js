// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'investments',
  title: 'الاستثمارات',
  icon: 'trendingUp',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الاستثمارات' }), emptyState({ icon: 'trendingUp', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
