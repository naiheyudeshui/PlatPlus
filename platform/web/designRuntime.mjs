/** Shared by the component lab and exported front-end plugins. Layout data never contains code. */
export const designSchema = 'platplus.design/v1';

export function slotAccepts(component, slot, childId) {
  return Boolean(component?.slots?.[slot]?.accepts.includes(childId));
}

export function checkDesign(design, catalog) {
  if (design?.schema !== designSchema || !Array.isArray(design.blocks)) throw new Error('请选择 PlatPlus 的界面设计文件');
  if (Object.keys(design).some(k => !['schema','id','name','blocks'].includes(k))) throw new Error('设计包含未知字段');
  if (!/^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/.test(design.id) || design.id.length > 100 ||
      typeof design.id !== 'string') throw new Error('插件编号请使用小写英文、数字、短横线和点，如 demo.project');
  if (typeof design.name !== 'string' || !design.name.trim() || design.name.length > 80) throw new Error('请填写 1 至 80 字的名称');
  const keys = new Set();
  const trees = new Set(), links = [];
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  function visit(block, depth) {
    if (!object(block) || keys.has(block.key) || typeof block.key !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(block.key)) {
      throw new Error('有组件缺少唯一实例编号');
    }
    if (Object.keys(block).some(k => !['key','id','version','props','slots','layout','treeTarget'].includes(k)) ||
        ('treeTarget' in block && (typeof block.treeTarget !== 'string' || !['wb.mode-capsule','wb.search-box'].includes(block.id)))) {
      throw new Error('组件包含未知字段或无效的联动目标');
    }
    keys.add(block.key);
    if (keys.size > 100 || depth > 6) throw new Error('每个界面最多 100 个组件，最多嵌套 6 层');
    const entry = catalog.find(e => e.id === block.id && e.designable);
    if (!entry || entry.version !== block.version) throw new Error('组件不可用或版本不一致：' + block.id);
    if (block.id === 'wb.tree-workspace') trees.add(block.key);
    if (block.treeTarget) {
      links.push(block.treeTarget);
    }
    if (!object(block.props) || !object(block.slots) || !object(block.layout)) throw new Error('组件缺少参数或布局');
    for (const [name, value] of Object.entries(block.props)) {
      const field = entry.properties?.[name];
      if (!field || !Object.hasOwn(entry.properties, name) || typeof value !== field.type ||
          (field.enum && !field.enum.includes(value)) || (typeof value === 'string' && value.length > 500) ||
          (typeof value === 'number' && (!Number.isFinite(value) || value < field.minimum || value > field.maximum))) {
        throw new Error('请检查 ' + block.id + ' 的 ' + name + ' 参数');
      }
    }
    for (const [name, value] of Object.entries(block.layout)) {
      const width = name === 'width';
      if ((!width && name !== 'height') || !Number.isInteger(value) ||
          (width ? value < 10 || value > 100 : value !== 0 && (value < 32 || value > 1800))) {
        throw new Error('组件宽度应为 10–100%，高度应为 32–1800 像素或 0（自动）');
      }
    }
    for (const [slot, items] of Object.entries(block.slots)) {
      if (!Object.hasOwn(entry.slots ?? {}, slot) || !Array.isArray(items)) throw new Error('无法识别的插槽：' + slot);
      for (const child of items) {
        if (!slotAccepts(entry, slot, child?.id)) throw new Error('此位置不接受该组件');
        visit(child, depth + 1);
      }
    }
  }
  design.blocks.forEach(block => visit(block, 1));
  if (links.some(key => !trees.has(key))) throw new Error('联动目标不在画布中');
  return design;
}

export function applyLayout(element, layout) {
  const {width = 100, height = 0} = layout;
  Object.assign(element.style, {
    boxSizing: 'border-box', minWidth: '0', maxWidth: '100%', width: width + '%',
    height: height ? height + 'px' : 'auto'
  });
}

/** The plugin supplies events and any data loaders via connect. No plugin permissions are inferred. */
export function mountDesign(container, design, {catalog, mountComponent, connect = () => ({})}) {
  checkDesign(design, catalog);
  const doc = container.ownerDocument;
  const root = doc.createElement('section');
  root.setAttribute('aria-label', design.name);
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', gap: '12px', padding: '12px'});
  const mounted = [];
  const trees = new Map();
  const controls = new Map(), sharedBars = new Map();
  function collect(block) {
    if (block.id === 'wb.toolbar') {
      const search = block.slots.center?.find(child => child.id === 'wb.search-box' && child.treeTarget);
      if (search && block.slots.right?.some(child => child.treeTarget === search.treeTarget)
          && !controls.get(search.treeTarget)?.actionsHost) {
        // Keep the native fold/restore buttons, but group them with this tree's controls.
        const actionsHost = doc.createElement('div');
        actionsHost.className = 'pp-tree-actions';
        controls.set(search.treeTarget, {...controls.get(search.treeTarget), actionsHost});
        sharedBars.set(block.key, actionsHost);
      }
    }
    if (block.treeTarget) {
      const options = controls.get(block.treeTarget) || {};
      if (block.id === 'wb.mode-capsule') {
        options.externalMode = true;
        options.initialMode = block.props.active || 'graph';
      } else if (block.id === 'wb.search-box') options.externalSearch = true;
      controls.set(block.treeTarget, options);
    }
    for (const children of Object.values(block.slots)) children.forEach(collect);
  }
  design.blocks.forEach(block => collect(block));
  function dispose() {
    for (const handle of mounted.splice(0).reverse()) handle?.dispose?.();
    trees.clear();
    root.remove();
  }
  function add(block, parent) {
    const host = doc.createElement('div');
    host.dataset.componentInstance = block.key;
    if (parent) parent.append(host);
    if (parent || block.layout.width || block.layout.height) applyLayout(host, block.layout);
    const slots = Object.fromEntries(Object.entries(block.slots).map(([name, items]) =>
      [name, items.map(item => add(item))]));
    if (sharedBars.has(block.key)) slots.center.unshift(sharedBars.get(block.key));
    const options = connect(block);
    const handle = mountComponent(block.id, host, {...controls.get(block.key), ...options, props: block.props, slots,
      emit(name, value) {
        const tree = trees.get(block.treeTarget);
        if (tree && block.id === 'wb.search-box' && name === 'select') tree.reveal(value.id);
        if (tree && block.id === 'wb.mode-capsule' && name === 'change') tree.setMode(value);
        options.emit?.(name, value);
      }});
    if (block.id === 'wb.tree-workspace') trees.set(block.key, handle);
    mounted.push(handle);
    return host;
  }
  container.replaceChildren(root);
  try {
    for (const block of design.blocks) add(block, root);
  } catch (error) {
    dispose();
    throw error;
  }
  return {dispose};
}
