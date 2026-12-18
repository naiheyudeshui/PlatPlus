import {enhanceExpandableTextarea} from '../editorExpansion.mjs';

export function mount(root, {doc, props, emit, signal}) {
  const input = doc.createElement('textarea');
  input.rows = 5;
  input.value = props.text;
  input.setAttribute('aria-label', props.title);
  input.addEventListener('input', () => emit('input', {length: input.value.length}), {signal});
  root.append(input);
  const editor = enhanceExpandableTextarea(input, {title: props.title});
  const observer = new doc.defaultView.MutationObserver(() => emit('expanded', editor.expanded));
  observer.observe(input.parentElement.querySelector('.wb-editor-expand'), {attributeFilter: ['aria-expanded']});
  return {dispose() { observer.disconnect(); editor.dispose(); }};
}
