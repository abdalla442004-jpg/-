// Placeholder view: replaced by the agent that owns this screen.
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'zakat',
  title: 'الزكاة والتطهير',
  icon: 'coins',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'الزكاة والتطهير' }), emptyState({ icon: 'coins', title: 'الشاشة دي لسه بتتجهز', message: 'قريبًا.' }));
  },
};
