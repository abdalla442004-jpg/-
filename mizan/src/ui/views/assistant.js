// Placeholder: replaced by the claude-features agent (keep the export name and the view id).
import { h } from '../dom.js';
import { pageHeader, emptyState } from '../components/widgets.js';

export const view = {
  id: 'assistant',
  title: 'اسأل ميزان',
  icon: 'sparkles',
  render(ctx) {
    return h('div.page', pageHeader({ title: 'اسأل ميزان' }),
      emptyState({ icon: 'sparkles', title: 'قريبًا', message: 'هتقدر تسأل ميزان عن فلوسك بكلامك العادي. لسه بنجهّزها.' }));
  },
};
