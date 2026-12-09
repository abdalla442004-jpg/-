// Small helpers shared by the advice screen's tabs.
import { h } from '../dom.js';
import { button } from '../components/widgets.js';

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
