// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'plan',
  title: 'وزّع فلوسك',
  icon: 'sparkles',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'وزّع فلوسك' }), emptyState({ icon: 'sparkles', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
