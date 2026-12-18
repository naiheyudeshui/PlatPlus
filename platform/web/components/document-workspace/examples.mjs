import {createDocumentTab} from '../documentWorkspace.mjs';

export function mount(root,{doc,props,emit,signal}) {
  const strip = doc.createElement('div');
  strip.setAttribute('role','tablist');
  strip.setAttribute('aria-label','示例文档');
  Object.assign(strip.style,{display:'flex',gap:'6px',flexWrap:'wrap'});
  const body = doc.createElement('p');
  body.setAttribute('role','tabpanel');
  root.append(strip, body);
  const tabs = new Map();
  let selected, dragged;

  function display(id) {
    selected = id;
    for (const [key, tab] of tabs) tab.setActive(key === id);
    body.textContent = !id ? '已全部关闭。点「重置示例」重新打开。'
      : id === 'plan' ? '目标是让用户在多个文档之间切换。' : '检查关闭标签后是否还能阅读另一篇文档。';
  }
  function add(id, title) {
    const tab = createDocumentTab(doc, {title,
      onActivate() { display(id); emit('activate',id); },
      onClose() {
        tab.dispose();
        tabs.delete(id);
        if (selected === id) display(tabs.keys().next().value);
        tabs.get(selected)?.element.focus();
        emit('close',id);
      }
    });
    tabs.set(id, tab);
    const el = tab.element;
    strip.append(el);
    el.addEventListener('dragstart',()=>{ dragged = el; },{signal});
    el.addEventListener('dragend',()=>{ dragged = null; },{signal});
    el.addEventListener('dragover',event=>{
      if (dragged && dragged !== el) event.preventDefault();
    },{signal});
    el.addEventListener('drop',event=>{
      if (!dragged || dragged === el) return;
      event.preventDefault();
      event.stopPropagation();
      if (dragged === strip.firstElementChild) el.after(dragged);
      else el.before(dragged);
      emit('move',[...strip.children].map(node=>node.title));
      dragged = null;
    },{signal});
  }
  add('plan',props.title);
  add('check','验收步骤');
  display('plan');
  return {dispose() { for (const tab of tabs.values()) tab.dispose(); tabs.clear(); }};
}
