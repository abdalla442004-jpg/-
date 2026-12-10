// Small helpers shared by the advice screen's tabs.
import { h } from '../dom.js';
import { button } from '../components/widgets.js';
import { investText } from '../../domain/investHelpers.js';

/**
 * The readiness subtitle (SPEC 15.4): "جاهز تستثمر للمدى الطويل", or the blocking steps left, counted the Arabic way
 * ("فاضل خطوة واحدة", "فاضل خطوتين", "فاضل 3 خطوات", never "فاضل 2 خطوتين"), in the user's digits.
 * readiness: investReadiness(...) / getAdvice(...).readiness.
 */
export function readinessSubtitle(readiness, settings) {
  if (!readiness || readiness.ready) return 'جاهز تستثمر للمدى الطويل';
  const t = investText(settings);
  return `فاضل ${t.count(readiness.blockingCount, ['خطوة واحدة', 'خطوتين', 'خطوات', 'خطوة'])} قبل ما تستثمر`;
}

/** A button for an advice/readiness/tip action { label, route, params }; null when there is no action. */
export function actionButton(ctx, action, { variant = 'soft', size = 'sm' } = {}) {
  if (!action || !action.route) return null;
  return button(action.label || 'افتح', { variant, size, onClick: () => ctx.navigate(action.route, action.params) });
}

/**
 * A region whose content is rebuilt by build() without re-rendering the whole view, so a text field above it keeps
 * its focus while the user types. Returns { el, update() }.
 */
export function liveRegion(build, cls = '') {
  const el = h('div.advice-live', { class: cls });
  const update = () => { el.replaceChildren(...[build()].flat().filter(Boolean)); };
  update();
  return { el, update };
}

/** A native checkbox with a label (the form kit's toggle hides its input, which tests and screen readers need). */
export function checkbox({ name, checked = false, label, onChange }) {
  const input = h('input', { type: 'checkbox', name, checked: !!checked });
  if (onChange) input.addEventListener('change', () => onChange(input.checked));
  const wrap = h('label.advice-check', input, h('span', label));
  Object.defineProperty(wrap, 'checked', { get: () => input.checked });
  return wrap;
}
