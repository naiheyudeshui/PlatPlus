import {checkDesign, designSchema, slotAccepts} from '/platform/web/designRuntime.mjs';
import {createRequestId} from '/platform/web/requestId.mjs';

export function createBlock(entry) {
  return {
    key: 'c' + createRequestId(), id: entry.id, version: entry.version,
    props: Object.fromEntries(Object.entries(entry.properties ?? {}).filter(([, f]) => f.default !== undefined)
      .map(([key, f]) => [key, f.default])),
    layout: entry.id === 'wb.tree-workspace' ? {height: 370} : {},
    slots: Object.fromEntries(Object.keys(entry.slots ?? {}).map(name => [name, []])),
  };
}

export function projectTemplate(catalog) {
  const create = (id, props) => {
    const block = createBlock(catalog.find(entry => entry.id === id && entry.designable));
    for (const [key, value] of Object.entries(props ?? {})) if (Object.hasOwn(block.props, key)) block.props[key] = value;
    return block;
  };
  const bar = create('wb.toolbar');
  bar.slots.left.push(create('wb.button', {icon: 'back', label: '返回'}));
  bar.slots.center.push(create('wb.search-box', {placeholder: '搜索项目'}));
  bar.slots.right.push(create('wb.mode-capsule'));
  const tree = create('wb.tree-workspace');
  bar.slots.center[0].treeTarget = bar.slots.right[0].treeTarget = tree.key;
  return checkDesign({schema: designSchema, id: 'demo.project', name: '项目管理',
    blocks: [bar, tree]}, catalog);
}

export function allBlocks(list) {
  return list.flatMap(block => [block, ...Object.values(block.slots).flatMap(allBlocks)]);
}

export function findBlock(list, key) {
  for (const [index, block] of list.entries()) {
    if (block.key === key) return {list, index, block};
    for (const children of Object.values(block.slots)) {
      const nested = findBlock(children, key);
      if (nested) return nested;
    }
  }
}

export function place(blocks, catalog, {id, key, props}, {parent, slot, before} = {}) {
  const original = key && findBlock(blocks, key);
  const block = original ? original.block : createBlock(catalog.find(entry => entry.id === id && entry.designable));
  if (!original && props) block.props = {...props};
  const owner = parent && findBlock(blocks, parent)?.block;
  if (parent && (!owner || findBlock([block], parent) ||
     !slotAccepts(catalog.find(entry => entry.id === owner.id), slot, block.id))) {
    throw new Error('该组件不能放在这里');
  }
  const list = owner ? (owner.slots[slot] ??= []) : blocks;
  if (key && before === key) return key;
  if (original) original.list.splice(original.index, 1);
  const index = before && list.findIndex(item => item.key === before);
  if (before && index >= 0) list.splice(index, 0, block);
  else list.push(block);
  return block.key;
}

export function duplicate({block, index, list}) {
  const copy = structuredClone(block);
  function rekey(item) {
    item.key = 'c' + createRequestId();
    for (const children of Object.values(item.slots)) children.forEach(rekey);
  }
  rekey(copy);
  list.splice(index + 1, 0, copy);
  return copy.key;
}

export function designHistory(design, catalog) {
  let value = checkDesign(design, catalog);
  const undo = [], redo = [];
  return {
    get design() { return value; },
    get canUndo() { return Boolean(undo.length); },
    get canRedo() { return Boolean(redo.length); },
    edit(change) {
      const next = structuredClone(value);
      const result = change(next);
      checkDesign(next, catalog);
      undo.push(value);
      if (undo.length > 60) undo.shift();
      value = next;
      redo.length = 0;
      return result;
    },
    undo() { if (undo.length) { redo.push(value); value = undo.pop(); } },
    redo() { if (redo.length) { undo.push(value); value = redo.pop(); } }
  };
}
