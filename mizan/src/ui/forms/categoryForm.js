// Category form (add / edit): name, kind, emoji icon, color and the "essential" flag for expenses.
import { h } from '../dom.js';
import { field, input, segmented, toggle, formActions, setErrors } from '../components/form.js';
import { openModal } from '../components/modal.js';

const KIND_OPTIONS = [
  { value: 'expense', label: 'مصروف' },
  { value: 'income', label: 'دخل' },
];

const EMOJIS = [
  '🛒', '🍔', '☕', '🏠', '💡', '🚗', '⛽', '💊', '📚', '📞', '👨‍👩‍👧', '👕',
  '🎉', '🛍️', '🎀', '🔧', '📺', '🧳', '💈', '🧾', '📦', '💼', '💻', '🏪',
  '🎁', '➕', '🐾', '🕌', '🌱', '⚽', '🎮', '✈️',
];

const COLORS = [
  '#0f766e', '#16a34a', '#15803d', '#0e7490', '#0284c7', '#2563eb', '#4f46e5', '#7c3aed',
  '#9333ea', '#c026d3', '#db2777', '#e11d48', '#dc2626', '#ea580c', '#ca8a04', '#64748b',
];

function isUsed(state, id) {
  return state.transactions.some((t) => t.categoryId === id) || state.recurring.some((r) => r.template.categoryId === id);
}

/**
 * openCategoryForm(ctx, { category, kind, onSaved })
 * category: edit this one; kind: default kind for a new category; onSaved(category) runs after a successful save.
 */
export function openCategoryForm(ctx, { category, kind, onSaved } = {}) {
  const editing = !!category;
  const kindLocked = editing && isUsed(ctx.state, category.id);
  let icon = category ? category.icon : (kind === 'income' ? '➕' : '🛒');
  let color = category ? category.color : COLORS[0];

  const nameInput = input({ name: 'name', value: category ? category.name : '', placeholder: 'مثلًا: صدقات الأسرة، نادي رياضي', autofocus: true, maxLength: 60 });
  const kindControl = segmented({ name: 'kind', value: category ? category.kind : (kind === 'income' ? 'income' : 'expense'), options: KIND_OPTIONS, onChange: () => syncKind() });
  const essential = toggle({ name: 'essential', checked: !!(category && category.essential), label: 'مصروف أساسي (لا غنى عنه)' });
  const essentialField = field({
    name: 'essential', control: essential,
    hint: 'المصروفات الأساسية بتدخل في حساب مصاريف الطوارئ والسيولة المطلوبة.',
  });

  // Emoji picker: a radio group of 44px buttons plus a free text box for any other emoji.
  const emojiButtons = new Map();
  const customEmoji = input({ name: 'customIcon', placeholder: 'أو اكتب إيموجي', maxLength: 8, class: 'catform-custom-emoji', ariaLabel: 'إيموجي مخصص' });
  const paintIcon = () => {
    for (const [e, b] of emojiButtons) { b.classList.toggle('is-active', e === icon); b.setAttribute('aria-checked', String(e === icon)); }
    preview.firstChild.textContent = icon;
  };
  const emojiGrid = h('div.catform-emojis', { role: 'radiogroup', attrs: { 'aria-label': 'الأيقونة' } }, EMOJIS.map((e) => {
    const b = h('button.catform-emoji', { type: 'button', role: 'radio', ariaLabel: e, onClick: () => { icon = e; customEmoji.value = ''; paintIcon(); } }, e);
    emojiButtons.set(e, b);
    return b;
  }));
  customEmoji.addEventListener('input', () => {
    const v = customEmoji.value.trim();
    if (v) { icon = v; paintIcon(); }
  });

  const swatchButtons = new Map();
  const paintColor = () => {
    for (const [c, b] of swatchButtons) { b.classList.toggle('is-active', c === color); b.setAttribute('aria-checked', String(c === color)); }
    preview.style.setProperty('--catform-color', color);
  };
  const swatches = h('div.catform-swatches', { role: 'radiogroup', attrs: { 'aria-label': 'اللون' } }, COLORS.map((c) => {
    const b = h('button.catform-swatch', { type: 'button', role: 'radio', ariaLabel: `لون ${c}`, onClick: () => { color = c; paintColor(); } },
      h('span.catform-swatch-dot', { style: { background: c } }));
    swatchButtons.set(c, b);
    return b;
  }));

  const preview = h('span.catform-preview', h('span.catform-preview-icon', icon));
  const previewName = h('span.catform-preview-name', '');
  const previewRow = h('div.catform-preview-row', preview, previewName);
  const refreshName = () => { previewName.textContent = nameInput.value.trim() || 'اسم التصنيف'; };
  nameInput.addEventListener('input', refreshName);

  function syncKind() { essentialField.hidden = kindControl.value !== 'expense'; }

  const form = h('form.form.catform', {
    noValidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      if (!name) { setErrors(form, { name: 'اكتب اسم التصنيف' }); return; }
      const k = kindControl.value;
      const data = { name, kind: k, icon, color, essential: k === 'expense' ? essential.checked : false };
      const res = editing
        ? ctx.dispatch({ type: 'category/update', id: category.id, patch: data })
        : ctx.dispatch({ type: 'category/add', category: data });
      if (!res.ok) {
        if (!setErrors(form, { [res.field || 'name']: res.error })) ctx.toast(res.error, { type: 'danger' });
        return;
      }
      modal.close(true);
      ctx.toast(editing ? 'اتحفظ التعديل' : 'اتضاف التصنيف', { type: 'success' });
      if (onSaved) {
        const saved = editing ? res.state.categories.find((c) => c.id === category.id) : res.state.categories[res.state.categories.length - 1];
        onSaved(saved);
      }
    },
  },
  previewRow,
  field({ label: 'الاسم', name: 'name', control: nameInput, required: true }),
  field({
    label: 'النوع', name: 'kind', control: kindControl,
    hint: kindLocked ? 'مينفعش تغيّر نوع تصنيف مستخدم في معاملات. أنشئ تصنيف جديد لو محتاج نوع تاني.' : undefined,
  }),
  field({ label: 'الأيقونة', name: 'icon', control: h('div.catform-icon-picker', emojiGrid, customEmoji) }),
  field({ label: 'اللون', name: 'color', control: swatches }),
  essentialField,
  formActions({ submitLabel: editing ? 'حفظ التعديل' : 'إضافة التصنيف', onCancel: () => modal.close() }));

  if (kindLocked) {
    kindControl.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    kindControl.classList.add('is-locked');
  }
  const modal = openModal({ title: editing ? 'تعديل التصنيف' : 'تصنيف جديد', body: form, size: 'md' });
  paintIcon();
  paintColor();
  refreshName();
  syncKind();
  return modal;
}
