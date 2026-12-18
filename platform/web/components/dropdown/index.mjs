import { createChoicePopup, installStyles } from '../choicePopup.mjs';

/** A single selection. Values are stable string keys, labels are presentation only. */
export function createChoiceDropdown({document:doc = globalThis.document, label = '选择', options = [],
  value = '', onChange, className = '', optionClass = '', triggerClass = '', menuClass = ''} = {}) {
  installStyles(doc, 'search-box');
  installStyles(doc, 'dropdown');
  const element = doc.createElement('div');
  element.className = ('wb-choice-dropdown ' + className).trim();
  const trigger = doc.createElement('button'), caption = doc.createElement('span');
  trigger.className = ('wb-choice-trigger ' + triggerClass).trim();
  trigger.type = 'button';
  trigger.setAttribute('aria-label', label);
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.append(caption);
  element.append(trigger);
  const popup = createChoicePopup(trigger, close), {menu} = popup;
  element.append(menu);
  if (menuClass) menu.classList.add(menuClass);
  menu.setAttribute('aria-label', label);
  let selected = String(value), disabled = false;
  const events = new doc.defaultView.AbortController();
  const {signal} = events;
  function close() {
    popup.hide();
    element.append(menu);
  }
  function open() {
    if (trigger.disabled || signal.aborted) return;
    popup.show();
    (menu.querySelector('[aria-selected=true]:enabled') || menu.querySelector(':enabled'))?.focus();
  }
  function setDisabled(next) {
    disabled = !!next;
    trigger.disabled = disabled || !options.some(item => !item.disabled);
    element.classList.toggle('is-disabled', trigger.disabled);
    if (trigger.disabled && !menu.hidden) close();
  }
  function setValue(next) {
    const item = options.find(item => String(item.value) === String(next ?? '')) || options[0];
    selected = String(item?.value ?? '');
    caption.textContent = item?.label ?? '';
    trigger.title = caption.textContent;
    for (const row of menu.children) row.setAttribute('aria-selected', String(row.value === selected));
  }
  function setOptions(next) {
    if (next.length && options.length === next.length && menu.children.length === next.length && next.every((item, i) => {
      const previous = options[i];
      return item.value === previous.value && item.label === previous.label && item.disabled === previous.disabled;
    })) return;
    options = next;
    menu.replaceChildren(...options.map(item => {
      const row = doc.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.value = String(item.value);
      row.textContent = item.label;
      row.className = ('wb-choice-row ' + optionClass).trim();
      row.disabled = !!item.disabled;
      row.setAttribute('role', 'option');
      return row;
    }));
    setValue(selected);
    setDisabled(disabled);
    if (!menu.hidden) open();
  }
  trigger.addEventListener('click', () => menu.hidden ? open() : close(), {signal});
  trigger.addEventListener('keydown', event => {
    if (['ArrowDown','ArrowUp'].includes(event.key)) { event.preventDefault(); open(); }
  }, {signal});
  menu.addEventListener('click', event => {
    const item = event.target.closest('button:enabled');
    if (!item || disabled) return;
    setValue(item.value);
    close();
    trigger.focus({preventScroll:true});
    onChange?.(selected);
    element.dispatchEvent(new doc.defaultView.Event('change', {bubbles:true}));
  }, {signal});
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab' || event.key === 'Escape') {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      close();
      trigger.focus({preventScroll:true});
      return;
    }
    const items = [...menu.querySelectorAll('button:enabled')], i = items.indexOf(doc.activeElement);
    const next = {Home:0, End:items.length-1, ArrowDown:i+1, ArrowUp:i-1}[event.key];
    if (next !== undefined) { event.preventDefault(); items[(next + items.length) % items.length]?.focus(); }
  }, {signal});
  Object.defineProperty(element, 'value', {get: () => selected, set: setValue});
  const initial = options;
  options = [];
  setOptions(initial);
  setDisabled(false);
  return {element, getValue: () => selected, setValue, setOptions, setDisabled, open, close,
    dispose() { events.abort(); popup.dispose(); }};
}

/** Table bindings preserve native selectors for keyboard/OS accessibility. */
export function renderTableChoices(select, objects, current, {grouped = true} = {}) {
  const doc = select.ownerDocument;
  function option(value, text) {
    const row = doc.createElement('option');
    row.textContent = text;
    row.value = value;
    return row;
  }
  select.replaceChildren(option('', '选择表或视图…'));
  for (const [kind, label] of [['table','表'], ['view','视图']]) {
    const group = grouped ? doc.createElement('optgroup') : select;
    if (grouped) { group.label = label; select.append(group); }
    for (const item of objects.filter(item => item.kind === kind)) {
      group.append(option(item.name, grouped ? item.name : label + ' · ' + item.name));
    }
  }
  select.value = current ?? '';
  if (select.selectedIndex < 0) select.value = '';
}
