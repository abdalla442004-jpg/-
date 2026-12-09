// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'onboarding',
  title: 'أهلًا بيك في ميزان',
  icon: 'sparkles',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'أهلًا بيك في ميزان' }), emptyState({ icon: 'sparkles', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
