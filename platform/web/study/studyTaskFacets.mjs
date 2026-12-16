import { createUiIcon } from '/platform/web/icons.mjs?v=20261201-release63';

const defaultColor = '#4f7cac';

/** A task's category surface is shared by cards and every calendar presentation. */
export function applyCategorySurface(node, category) {
  node.classList.toggle('has-category', Boolean(category));
  if (category) node.style.setProperty('--study-task-category-color', /^#[0-9a-f]{6}$/i.test(category.color) ? category.color : defaultColor);
  else node.style.removeProperty('--study-task-category-color');
}

export function createFacetMark(doc, icon, color) {
  if (icon === 'category-dot' || /^[ⅠⅡⅢⅣ]$/.test(icon)) {
    const mark = doc.createElement('span');
    mark.className = icon === 'category-dot' ? 'study-category-dot' : 'study-quadrant-mark';
    mark.setAttribute('aria-hidden', 'true');
    if (icon !== 'category-dot') mark.textContent = icon;
    if (color === null) mark.classList.add('is-unclassified');
    else mark.style.setProperty('--study-facet-color', /^#[0-9a-f]{6}$/i.test(color) ? color : defaultColor);
    return mark;
  }
  const symbol = createUiIcon(doc, icon);
  if (/^#[0-9a-f]{6}$/i.test(color)) symbol.style.color = color;
  return symbol;
}

export function createFacetRow(doc, { label, icon, color, detail, select, grip, manage }) {
  const row = doc.createElement('div');
  row.className = 'study-task-facet';
  const choice = doc.createElement(select ? 'button' : 'div');
  choice.className = 'study-facet-label';
  if (select) {
    choice.type = 'button';
    choice.setAttribute('aria-label', label);
    choice.addEventListener('click', select);
  }
  const name = doc.createElement('span');
  name.className = 'study-facet-name';
  name.textContent = label;
  choice.append(createFacetMark(doc, icon, color), name);
  if (detail != null) {
    const badge = doc.createElement('small');
    badge.textContent = detail;
    choice.append(badge);
  }
  if (grip) row.append(grip);
  row.append(choice);
  if (manage) {
    const more = doc.createElement('button');
    more.type = 'button';
    more.className = 'study-facet-more';
    more.textContent = '⋯';
    more.title = manage.label;
    more.setAttribute('aria-label', manage.label);
    more.setAttribute('aria-haspopup', 'dialog');
    more.addEventListener('click', () => manage.open(more));
    row.append(more);
  }
  return { row, choice };
}

export function openDictionaryEditor(doc, { kind, entry, onSave, onStatus, onClose }) {
  const label = kind === 'category' ? '类别' : '标签';
  const make = (tag, text) => {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  };
  const dialog = make('dialog');
  dialog.className = 'study-task-editor study-dictionary-editor';
  dialog.setAttribute('aria-label', (entry ? '编辑' : '新增') + label);
  const form = make('form');
  const name = make('input');
  name.required = true;
  name.maxLength = 100;
  name.value = entry?.name || '';
  const nameField = make('label', label + '名称');
  nameField.append(name);
  const color = make('input');
  color.type = 'color';
  color.value = /^#[0-9a-f]{6}$/i.test(entry?.color) ? entry.color : defaultColor;
  const colorField = make('label', label + '颜色');
  colorField.append(color);
  const status = make('p');
  status.setAttribute('role', 'status');
  const actions = make('footer');
  const save = make('button', '保存');
  save.type = 'submit';
  const cancel = make('button', '取消');
  cancel.type = 'button';
  const close = () => {
    dialog.remove();
    onClose?.();
  };
  let busy = false;
  const submit = async (operation) => {
    if (busy) return;
    busy = true;
    for (const control of actions.children) control.disabled = true;
    status.textContent = '';
    try { await operation();close(); }
    catch (error) { status.textContent = error.message; }
    finally {
      busy = false;
      for (const control of actions.children) control.disabled = false;
    }
  };
  if (entry && onStatus) {
    const change = make('button', entry.status === 'archived' ? '恢复' : '归档');
    change.type = 'button';
    change.addEventListener('click', () => void submit(onStatus));
    actions.append(change);
  }
  cancel.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!busy) close();
  });
  actions.append(cancel, save);
  form.append(make('h3', dialog.getAttribute('aria-label')), nameField, colorField, status, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const value = name.value.trim();
    if (!value) { status.textContent = '请填写' + label + '名称';return; }
    const selectedColor = entry?.color && color.defaultValue === color.value && !/^#[0-9a-f]{6}$/i.test(entry.color)
      ? entry.color : color.value;
    void submit(() => onSave({ id: entry?.id, name: value, color: selectedColor }));
  });
  color.defaultValue = color.value;
  dialog.append(form);
  doc.body.append(dialog);
  dialog.showModal?.();
  name.focus();
  return { close };
}
