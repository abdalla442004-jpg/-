// Provenance chip and source links of the advice screen (SPEC 15.4). The source links are the only <a href> in the
// app: absolute https:// URLs from the SOURCES registry, opened outside the page.
import { h } from '../dom.js';
import { badge } from './widgets.js';
import { digitize } from '../format.js';
import { PROVENANCE_LABELS } from '../../core/investGuide.js';

const PROVENANCE_TONES = {
  source: 'success', data: 'info', mizan_default: 'neutral', mizan_rule: 'primary', mizan_guidance: 'neutral',
};

/**
 * A badge saying where a piece of advice comes from. For 'mizan_rule' it is a button that opens the learn screen
 * (pass { navigate } = ctx.navigate); without navigate it stays a plain badge.
 */
export function provenanceChip(provenance, { navigate } = {}) {
  const label = PROVENANCE_LABELS[provenance];
  if (!label) return null;
  const tone = PROVENANCE_TONES[provenance] || 'neutral';
  if (provenance === 'mizan_rule' && typeof navigate === 'function') {
    const chip = h('button.badge.advice-chip', {
      type: 'button', class: `badge-${tone}`, title: 'اقرا الدليل الشرعي', onClick: () => navigate('learn'),
    }, label);
    return chip;
  }
  return h('span.advice-chip-wrap', null, badge(label, tone));
}

const isHttps = (u) => typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u);

function sourceItem(s) {
  const meta = [s.publisher, s.year ? digitize(String(s.year)) : null, s.number ? `رقم ${digitize(String(s.number))}` : null]
    .filter(Boolean).join(' · ');
  return h('li.source-item', null,
    h('a.source-link', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.name),
    meta ? h('span.source-meta', null, meta) : null);
}

/**
 * sourceLinks(sources, { label, compact }) -> a list of external links (name, publisher, year, number), or null when
 * there is nothing to show. Entries without an https URL are skipped. compact adds a "المصادر:" lead.
 */
export function sourceLinks(sources, { compact = false, label = 'المصادر:' } = {}) {
  const list = (Array.isArray(sources) ? sources : []).filter((s) => s && isHttps(s.url));
  if (!list.length) return null;
  return h('div.source-links', { class: compact ? 'is-compact' : '' },
    compact ? h('span.source-links-label', null, label) : null,
    h('ul.source-list', null, list.map(sourceItem)));
}
