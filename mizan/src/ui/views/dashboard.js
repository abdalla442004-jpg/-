// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'dashboard',
  title: 'الرئيسية',
  icon: 'home',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الرئيسية' }), emptyState({ icon: 'home', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
