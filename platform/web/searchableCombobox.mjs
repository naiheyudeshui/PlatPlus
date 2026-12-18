import { createSearchBox } from './components/search-box/index.mjs';

/** Legacy root picker API. New consumers should use createSearchBox directly. */
export function createSearchableCombobox({
  options = [], placeholder = '搜索或选择', ariaLabel = placeholder, className = '',
  optionLabel = option => String(option.label ?? option.value ?? ''),
  optionValue = option => String(option.value ?? ''), onInput, onSelect,
}) {
  const box = createSearchBox({
    placeholder, ariaLabel, onInput, className: ('wb-searchable-combobox ' + className).trim(),
    getOptions(query) {
      const needle = query.toLocaleLowerCase();
      return options.map(item => ({id:optionValue(item), label:optionLabel(item), item}))
        .filter(row => [row.label, row.id].some(value => String(value).toLocaleLowerCase().includes(needle)));
    },
    onSelect({id, item}) { box.setValue(id); onSelect?.(item); },
  });
  return Object.assign(box.element, {
    setOptions(next) {
      options = [...next];
      if (box.input.getAttribute('aria-expanded') === 'true') box.open();
    },
    getValue: () => box.input.value.trim(), setValue: box.setValue,
    close: box.close, dispose: box.dispose,
  });
}
