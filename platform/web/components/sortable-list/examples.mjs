import {createSortableList} from '../sortableList.mjs';
import {appendDragGrip} from '../dragGrip.mjs';

export function mount(root, {doc, emit, signal}) {
  const list = doc.createElement('div');
  list.style.cssText = 'display:grid;gap:6px';
  const note = doc.createElement('p');
  note.setAttribute('role', 'status');
  note.textContent = '拖动六点手柄，或聚焦后按 Alt + ↑ / ↓ 排序。';
  const rows = new Map();
  let active;
  for (const [id, title] of [['draft', '草稿'], ['review', '讨论记录'], ['plan', '实施计划']]) {
    const row = doc.createElement('button');
    row.type = 'button';
    row.dataset.sortId = id;
    row.draggable = true;
    row.style.cssText = 'display:flex;gap:12px;justify-content:flex-start;min-height:36px';
    appendDragGrip(row);
    row.append(title);
    row.addEventListener('dragstart', event => {
      active = id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', title);
      event.stopPropagation();
    }, {signal});
    row.addEventListener('dragend', () => { active = null; }, {signal});
    rows.set(id, row);
    list.append(row);
  }
  root.append(list, note);
  return createSortableList({
    container: list, axis: 'vertical', getDragId: () => active,
    onCommit(result) {
      active = null;
      const {id, order} = result;
      list.replaceChildren(...order.map(key => rows.get(key)));
      rows.get(id).focus({preventScroll: true});
      note.textContent = rows.get(id).textContent + ' 已移到第 ' + (order.indexOf(id) + 1) + ' 项';
      emit('commit', result);
    }
  });
}
