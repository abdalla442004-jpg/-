// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'settings',
  title: 'الإعدادات',
  icon: 'settings',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الإعدادات' }), emptyState({ icon: 'settings', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
