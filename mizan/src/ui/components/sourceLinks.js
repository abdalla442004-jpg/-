// Provenance chip and source links of the advice screen (SPEC 15.4). The source links are the only <a href> in the
// app: absolute https:// URLs from the SOURCES registry, opened outside the page.
import { h, domId } from '../dom.js';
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

/**
 * A registry name reads "{who}: {what}" ("FINRA الأمريكية: مخاطر التركّز"). The link shows only the "what" and the meta
 * line shows the "who" in place of the bare publisher, so each source names its publisher once, in Arabic and with the
 * qualifier the registry gives it ("MSCI (مزوّد مؤشرات)", "أبحاث Vanguard"). A name without that form keeps its full
 * text, and the publisher goes on the meta line unless the name already contains it.
 */
export function sourceParts(s) {
  const name = String(s?.name ?? '').trim();
  const publisher = String(s?.publisher ?? '').trim();
  const i = name.indexOf(': ');
  if (i > 0 && name.slice(i + 2).trim()) return { who: name.slice(0, i).trim(), title: name.slice(i + 2).trim() };
  return { who: publisher && !name.includes(publisher) ? publisher : '', title: name || publisher };
}

function sourceItem(s) {
  const { who, title } = sourceParts(s);
  const parts = [who, s.year ? digitize(String(s.year)) : null, s.number ? `رقم ${digitize(String(s.number))}` : null]
    .filter(Boolean);
  // The publisher left the link text: tie the meta line to the link so it is still announced with it.
  const metaId = parts.length ? domId('source-meta') : null;
  // Each part is isolated, so a Latin name next to the year ("أبحاث Vanguard · 2023") keeps its reading order. The
  // isolate stays right-to-left: left to "auto", a part that starts with a Latin word ("FINRA الأمريكية") would be laid
  // out left-to-right and read backwards.
  const part = (p) => h('bdi', { dir: 'rtl' }, p);
  const meta = parts.flatMap((p, i) => (i ? [' · ', part(p)] : [part(p)]));
  return h('li.source-item', null,
    h('a.source-link', { href: s.url, target: '_blank', rel: 'noopener noreferrer', attrs: { 'aria-describedby': metaId } }, title),
    parts.length ? h('span.source-meta', { id: metaId }, meta) : null);
}

const linkable = (sources) => (Array.isArray(sources) ? sources : []).filter((s) => s && isHttps(s.url));

/**
 * sourceLinks(sources, { label, compact }) -> a list of external links (title, then publisher · year · number), or null
 * when there is nothing to show. Entries without an https URL are skipped. compact adds a "المصادر:" lead.
 */
export function sourceLinks(sources, { compact = false, label = 'المصادر:' } = {}) {
  const list = linkable(sources);
  if (!list.length) return null;
  return h('div.source-links', { class: compact ? 'is-compact' : '' },
    compact ? h('span.source-links-label', null, label) : null,
    h('ul.source-list', null, list.map(sourceItem)));
}

/** One source as plain text, with the parts the screen shows: "{title} — {publisher}، {year}، رقم {number} — {url}". */
export function sourceText(s) {
  const { who, title } = sourceParts(s);
  const meta = [who, s.year ? digitize(String(s.year)) : null, s.number ? `رقم ${digitize(String(s.number))}` : null].filter(Boolean);
  return [title, meta.join('، '), s.url].filter(Boolean).join(' — ');
}

/**
 * sourcesText(sources, { label }) -> the plain-text form of sourceLinks for copied and saved text ("المصادر: …", the
 * sources separated by " · "), or '' when there is nothing to show. The same entries as sourceLinks are skipped.
 */
export function sourcesText(sources, { label = 'المصادر:' } = {}) {
  const list = linkable(sources);
  return list.length ? `${label} ${list.map(sourceText).join(' · ')}` : '';
}
