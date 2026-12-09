// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'learn',
  title: 'الدليل الشرعي',
  icon: 'book',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الدليل الشرعي' }), emptyState({ icon: 'book', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
