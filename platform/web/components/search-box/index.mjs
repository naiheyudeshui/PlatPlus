import { createChoicePopup, installStyles } from '../choicePopup.mjs';

/** Attach scoped suggestions to an existing search input. A caller with its own
 * result surface (a table, launcher, or document) can supply getResults instead. */
export function bindSearchBox({
  input, getOptions, getResults, onSelect, onInput, onSubmit, onEscape,
  debounceMs = 0, limit = 50, fill = false, empty = '没有匹配的内容',
}) {
  const doc = input.ownerDocument, view = doc.defaultView;
  installStyles(doc, 'search-box');
  input.type = 'search';
  input.classList.add('wb-search-input');
  const popup = getOptions ? createChoicePopup(input, close) : null;
  const list = popup?.menu;
  if (list) {
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.autocomplete = 'off';
    list.setAttribute('aria-label', input.getAttribute('aria-label') || input.placeholder || '搜索结果');
    // Keep keyboard focus on the input when clicking the choices.
    list.addEventListener('mousedown', event => event.preventDefault());
  }
  const lifetime = new view.AbortController();
  const listen = (event, fn) => input.addEventListener(event, fn, {signal:lifetime.signal});
  let composing = false, justComposed, pending, timer, current = -1, choices = [];
  function cancel() {
    pending?.abort();
    pending = undefined;
    view.clearTimeout(timer);
    input.removeAttribute('aria-busy');
    input.removeAttribute('aria-activedescendant');
    current = -1;
    choices = [];
  }
  function close() {
    cancel();
    popup?.hide();
  }
  function message(text) {
    const hint = doc.createElement('div');
    hint.className = 'wb-choice-message';
    hint.setAttribute('role', 'status');
    hint.textContent = text;
    list.replaceChildren(hint);
    popup.show();
  }
  function select(option) {
    if (option.disabled || lifetime.signal.aborted || list.hidden) return;
    if (fill) input.value = option.label;
    close();
    onSelect?.(option);
  }
  function render(results) {
    if (!results.length) { message(empty); return; }
    if (results.length > limit) message('仅显示前 ' + limit + ' 项，请补充关键词');
    else list.replaceChildren();
    for (const item of results.slice(0, limit)) {
      const row = doc.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.id = list.id + '-' + list.childElementCount;
      row.className = 'wb-choice-row';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.disabled = !!item.disabled;
      const label = doc.createElement('span');
      label.textContent = item.label;
      row.append(label);
      if (item.description) {
        const detail = doc.createElement('small');
        detail.textContent = item.description;
        row.append(detail);
      }
      row.title = [item.label, item.description].filter(Boolean).join(' · ');
      row.addEventListener('click', () => select(item));
      list.append(row);
      if (!row.disabled) choices.push(row);
    }
    list.scrollTop = 0;
    popup.show();
  }
  function open(immediate = true) {
    if (!popup || composing || lifetime.signal.aborted || input.disabled || !input.isConnected) return;
    cancel();
    const query = input.value.trim();
    const controller = pending = new view.AbortController();
    const {signal} = controller;
    const run = async () => {
      if (signal.aborted) return;
      try {
        const result = getOptions(query, {signal});
        if (typeof result?.then === 'function') {
          input.setAttribute('aria-busy', 'true');
          message('正在查找…');
        }
        const items = typeof result?.then === 'function' ? await result : result;
        if (!signal.aborted) render(items);
      } catch (error) {
        if (!signal.aborted) message((error.message || '搜索失败') + '，点击输入框重试');
      } finally {
        if (!signal.aborted) { pending = undefined; input.removeAttribute('aria-busy'); }
      }
    };
    if (immediate || !debounceMs || !query) void run();
    else { message('正在查找…'); timer = view.setTimeout(run, debounceMs); }
  }
  function changed() {
    onInput?.(input.value);
    open(false);
  }
  listen('compositionstart', () => { composing = true; close(); });
  listen('compositionend', () => {
    composing = false;
    justComposed = input.value;
    changed();
    // Some IMEs follow compositionend with a redundant final input event.
    view.queueMicrotask(() => { justComposed = undefined; });
  });
  listen('input', event => {
    if (!composing && !event.isComposing && input.value !== justComposed) changed();
  });
  listen('focus', () => open());
  listen('click', () => {
    if (list && (list.hidden || (!pending && !choices.length))) open();
  });
  listen('blur', close);
  listen('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key === 'Tab') close();
    if (event.key === 'Escape' && (onEscape || (list && !list.hidden))) {
      event.preventDefault(); event.stopPropagation();
      close(); onEscape?.();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      if (getResults) {
        const items = [...getResults()];
        if (items.length) { event.preventDefault(); items.at(direction > 0 ? 0 : -1).focus(); }
        return;
      }
      if (!list) return;
      event.preventDefault();
      if (list.hidden) open();
      if (!choices.length) return;
      choices[current]?.setAttribute('aria-selected','false');
      current = current < 0 ? (direction > 0 ? 0 : choices.length - 1)
        : (current + direction + choices.length) % choices.length;
      const row = choices[current];
      row.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView?.({block:'nearest'});
    }
    if (event.key !== 'Enter') return;
    const active = choices[current] || (getResults && !onSubmit ? [...getResults()][0] : null);
    if (active) {
      event.preventDefault(); event.stopPropagation(); active.click();
    } else {
      close();
      if (onSubmit) { event.preventDefault(); onSubmit(input.value, event); }
    }
  });
  return {
    element: input, input, close, open,
    get composing() { return composing; },
    setValue(value) { close(); input.value = value ?? ''; },
    dispose() {
      lifetime.abort(); close(); popup?.dispose();
      if (list) { input.removeAttribute('role'); input.removeAttribute('aria-autocomplete'); input.removeAttribute('aria-expanded'); }
    }
  };
}

export function createSearchBox({document:doc = globalThis.document, placeholder = '搜索', ariaLabel = placeholder,
  className = '', inputClassName = '', ...options} = {}) {
  const element = doc.createElement('div'), input = doc.createElement('input');
  element.className = ('wb-search-box ' + className).trim();
  input.placeholder = placeholder;
  input.setAttribute('aria-label', ariaLabel);
  input.className = inputClassName;
  element.append(input);
  const handle = bindSearchBox({...options, input});
  handle.element = element;
  return handle;
}
