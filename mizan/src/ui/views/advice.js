// نصايح الاستثمار (SPEC §15.4): readiness and advice (tips), rebalancing (balance), stock screen, the written
// policy and the learn tab. Data comes from getAdvice; every external link is a source link from SOURCES.
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { pageHeader, card, tabs, details } from '../components/widgets.js';
import { sourceLinks, provenanceChip } from '../components/sourceLinks.js';
import { actionButton, readinessSubtitle } from '../advice/common.js';
import { renderBalanceTab } from '../advice/balance.js';
import { renderScreenTab } from '../advice/screen.js';
import { renderPolicyTab } from '../advice/policy.js';
import { getAdvice } from '../../domain/advice.js';
import { SOURCES, SOURCE_KINDS, sourcesFor } from '../../core/sources.js';
import {
  SOURCES_PENDING_NOTE, ADVICE_DISCLAIMER, INVEST_GUIDE, renderGuideText,
} from '../../core/investGuide.js';
import { digitize } from '../format.js';

const TABS = [
  { id: 'tips', label: 'نصايح' },
  { id: 'balance', label: 'وازن' },
  { id: 'screen', label: 'افحص' },
  { id: 'policy', label: 'خطتك' },
  { id: 'learn', label: 'اتعلم' },
];
const TAB_IDS = TABS.map((t) => t.id);
const STATUS_ICON = { ok: 'check', check: 'info', partial: 'alert', todo: 'alert', unknown: 'info' };
const STATUS_TONE = { ok: 'success', check: 'info', partial: 'warning', todo: 'danger', unknown: 'info' };

// The one sentence the sources notice keeps on screen; the toggle under it holds SOURCES_PENDING_NOTE and the list.
const SOURCES_LEAD = 'جنب كل نصيحة مكتوب هي جاية منين، وده كله مش فتوى ولا استشارة مالية مرخّصة.';

/** Sources grouped by their kind label, one block per kind. */
function groupedSources() {
  const blocks = [];
  for (const [kind, meta] of Object.entries(SOURCE_KINDS)) {
    const list = SOURCES.filter((s) => s.kind === kind);
    if (!list.length) continue;
    blocks.push(h('div.advice-source-group', h('h3.advice-source-kind', meta.label), sourceLinks(list)));
  }
  return blocks;
}

/**
 * The sources notice above the tabs: one sentence and a toggle ("اعرف مصدر كل نصيحة") that opens the full note and
 * every source, so the tabs and their content start near the top of the screen on every tab.
 */
function sourcesNotice() {
  const count = SOURCES.length;
  return h('div.advice-sources',
    h('p.advice-sources-lead', icon('book', { size: 18, cls: 'advice-sources-icon' }), h('span', SOURCES_LEAD)),
    details({
      summary: 'اعرف مصدر كل نصيحة', key: 'advice-sources', cls: 'advice-sources-details',
      children: h('div.stack',
        h('p.small', SOURCES_PENDING_NOTE),
        count ? h('h2.advice-source-count', `المصادر (${digitize(String(count))})`) : null,
        count ? groupedSources() : null),
    }));
}

// ---------------------------------------------------------------------------
// Tips tab
// ---------------------------------------------------------------------------

function readinessCard(ctx, a) {
  const r = a.readiness;
  return card({
    title: 'قبل ما تستثمر', subtitle: readinessSubtitle(r, ctx.state.settings), icon: 'shield', cls: 'advice-readiness',
    children: h('div.advice-rows', r.items.map((it) => h('div.advice-row.advice-ready-row', { dataset: { item: it.id, status: it.status } },
      h('span.advice-ready-icon', { class: `is-${STATUS_TONE[it.status] || 'info'}` }, icon(STATUS_ICON[it.status] || 'info', { size: 18 })),
      h('div.advice-row-main',
        h('div.advice-row-title', it.title),
        h('p.advice-row-body', it.body),
        h('div.advice-row-meta', provenanceChip(it.provenance, ctx), sourceLinks(sourcesFor(it.sourceIds), { compact: true }))),
      it.action ? h('div.advice-row-action', actionButton(ctx, it.action)) : null))),
  });
}

function adviceRow(ctx, it) {
  return h('div.advice-row.advice-item', { class: `tone-${it.tone}`, dataset: { advice: it.id, tone: it.tone } },
    h('span.advice-stripe'),
    h('div.advice-row-main',
      h('div.advice-row-title', it.title),
      h('p.advice-row-body', it.body),
      h('div.advice-row-meta', provenanceChip(it.provenance, ctx), sourceLinks(sourcesFor(it.sourceIds), { compact: true }))),
    it.action ? h('div.advice-row-action', actionButton(ctx, it.action)) : null);
}

function renderTipsTab(ctx) {
  const a = getAdvice(ctx.state, ctx.today);
  return h('div.stack', readinessCard(ctx, a),
    card({ title: 'نصايح ليك دلوقتي', icon: 'sparkles', children: h('div.advice-rows', a.items.map((it) => adviceRow(ctx, it))) }));
}

// ---------------------------------------------------------------------------
// Learn tab
// ---------------------------------------------------------------------------

function tipBlock(ctx, t) {
  return h('div.advice-tip', { dataset: { tip: t.id } },
    h('h3.advice-tip-title', t.title),
    h('p.advice-row-body', renderGuideText(t.body, ctx.state.settings)),
    h('div.advice-row-meta', provenanceChip(t.provenance, ctx), sourceLinks(sourcesFor(t.sourceIds), { compact: true })),
    t.action ? h('div.advice-row-action', actionButton(ctx, t.action)) : null);
}

function renderLearnTab(ctx) {
  return h('div.stack',
    INVEST_GUIDE.map((sec) => details({
      summary: sec.title, cls: 'advice-guide-section',
      children: h('div.stack', sec.intro ? h('p.small.muted', renderGuideText(sec.intro, ctx.state.settings)) : null, sec.tips.map((t) => tipBlock(ctx, t))),
    })),
    card({
      title: 'كمّل قراءة', icon: 'book', children: h('div.stack-sm',
        h('div.row', actionButton(ctx, { label: 'الدليل الشرعي (الحلال والممنوع وبدائله)', route: 'learn' }, { variant: 'secondary' })),
        h('p.small.muted', ADVICE_DISCLAIMER)),
    }));
}

// ---------------------------------------------------------------------------

function applyParams(ctx, vs) {
  const token = `${ctx.params.tab || ''}|${ctx.params.holdingId || ''}|${location.hash}`;
  if (vs.paramsToken === token) return;
  vs.paramsToken = token;
  if (ctx.params.tab) vs.tab = ctx.params.tab;
  if (ctx.params.holdingId) vs.screenHoldingId = String(ctx.params.holdingId);
}

export const view = {
  id: 'advice',
  title: 'نصايح الاستثمار',
  icon: 'scale',
  render(ctx) {
    const vs = ctx.viewState;
    applyParams(ctx, vs);
    if (!TAB_IDS.includes(vs.tab)) vs.tab = 'tips';
    const body = {
      tips: renderTipsTab, balance: renderBalanceTab, screen: renderScreenTab, policy: renderPolicyTab, learn: renderLearnTab,
    }[vs.tab](ctx);
    // The tab's content is the tab panel: tabs() gives it role="tabpanel", labels it with the active tab and points
    // that tab's aria-controls at it.
    const panel = h('div.advice-body', { dataset: { tab: vs.tab } }, body);
    return h('div.page.advice-page',
      pageHeader({
        title: 'نصايح الاستثمار',
        subtitle: 'إزاي تبني محفظتك وتديرها بالحلال خطوة بخطوة. العوائد كلها متوقعة مش مضمونة.',
      }),
      sourcesNotice(),
      tabs({
        items: TABS, active: vs.tab, cls: 'advice-tabs', label: 'أقسام النصايح', panel,
        onChange: (id) => { vs.tab = id; ctx.rerender(); },
      }),
      panel);
  },
};
