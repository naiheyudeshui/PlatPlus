/** Three stable regions. The caller owns the actions, labels and lifecycle. */
export function createToolbar(doc, {label = '工具栏', left = [], center = [], right = []} = {}) {
  const bar = doc.createElement('div');
  bar.className = 'wb-tree-toolbar pp-toolbar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', label);
  for (const [name, controls, className] of [
    ['left', left, 'wb-tree-navigation'], ['center', center, 'wb-tree-toolbar-scroll'], ['right', right, 'pp-modes']
  ]) {
    const region = doc.createElement('div');
    region.dataset.region = name;
    region.className = className;
    region.append(...controls);
    bar.append(region);
  }
  return bar;
}
