import {applyLayout, designSchema, mountDesign, slotAccepts} from '/platform/web/designRuntime.mjs';
import {componentCatalog, mountComponent} from '/platform/web/components/catalog.mjs';
import {inventoryById} from './componentInventory.mjs';
import {allBlocks, designHistory, duplicate, findBlock, place, projectTemplate} from './design.mjs';
import {pluginFiles, zipPlugin} from './export.mjs';
import {title} from './ui.mjs';
import {createRequestId} from '/platform/web/requestId.mjs';

const api = '/api/component-lab/designs';
const mime = 'application/x-platplus-design';
const at = (name, value) => ({name, value});
// A pane can switch views while a request is in flight. Keep the request
// with its draft, without serializing a promise into the user's layout.
const pending = new WeakMap();

export function designer(root, ui, context, state, announce, first) {
  const {doc, el, button, select, options, catalog, property, download, viewport} = ui;
  const view = doc.defaultView;
  const empty = () => ({schema:designSchema, id:'demo.project', name:'项目管理', blocks:[]});
  const session = state.designer ??= {draft: empty(), key: '', revision: 0, dirty: false};
  let history = designHistory(session.draft, componentCatalog);
  let current = '', preview = false, drag = null, destination = {}, disposed = false;
  let stored = [], listRequest = 0;
  const mounted = [];
  const main = el('section', 'lab-main');
  const panel = el('aside', 'lab-settings');
  const target = el('div', 'lab-sample lab-design');
  const backdrop = el('div', 'lab-viewport');
  backdrop.append(target);
  const undo = button('撤销', () => replay('undo'), 'undo', true);
  const redo = button('重做', () => replay('redo'), 'redo', true);
  const save = button('保存设计', persist, 'save');
  const generate = button('生成插件', () => act(() => {
    download(zipPlugin(pluginFiles(history.design, componentCatalog)), history.design.id + '.zip');
    announce('已生成界面插件，可在解压后的 README 中查看安装方法');
  }), 'package');
  generate.classList.add('primary');
  const toggle = button('预览界面', () => { preview = !preview; draw(); }, 'preview');
  const selector = select('已保存的设计', [], '', value => {
    const design = stored.find(item => item.id === value);
    if (design) act(() => load(design.design, design));
    selector.value = session.key;
  });
  const reset = button('新建设计', () => load(empty(), null, true), 'plus', true);
  const remove = button('删除保存的设计', () => persist(true), 'delete', true);
  const file = el('input');
  file.hidden = true;
  file.type = 'file';
  file.accept = '.json';
  file.setAttribute('aria-label', '选择设计文件');
  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      if (selected.size > 1024 * 1024) throw new Error('设计文件超过 1 MB');
      const design = JSON.parse(await selected.text());
      if (!disposed) load(design);
    } catch (error) { announce(error.message, true); }
  });
  const files = el('div', 'lab-actions');
  files.append(reset, selector, remove, file,
    button('导入设计', () => file.click(), 'import', true),
    button('导出设计', () => download(new Blob([JSON.stringify(history.design, null, 2)], {type:'application/json'}),
      history.design.id + '.design.json'), 'export', true), save, generate);
  const bar = el('div', 'lab-bar');
  const actions = el('div', 'lab-actions');
  actions.append(undo, redo, toggle);
  bar.append(actions, viewport(backdrop, target));
  main.append(files, bar, backdrop);
  const menu = catalog({onSelect: entry => insert({id: entry.id}, destination),
    onDrag: beginDrag, onEnd: endDrag, design: true});
  root.append(menu.element, main, panel);

  function act(action) {
    try { action(); }
    catch (error) { announce(error.message, true); }
  }
  function load(design, record, blank = false) {
    if (pending.has(session)) return announce('请等待设计保存完成', true);
    const next = designHistory(design, componentCatalog);
    if (session.dirty && !view.confirm('放弃未保存的界面修改？')) return;
    history = next;
    Object.assign(session, {draft: design, key: record?.id ?? '', revision: record?.revision ?? 0, dirty: !record && !blank});
    current = ''; preview = false; destination = {};
    draw();
  }
  function populate(designs) {
    stored = designs;
    const placeholder = el('option', '', '打开已保存的设计');
    placeholder.value = ''; placeholder.disabled = true;
    selector.replaceChildren(placeholder);
    for (const item of stored) {
      const opt = el('option', '', item.name + ' · ' + item.design.id);
      opt.value = item.id;
      selector.append(opt);
    }
    selector.value = session.key;
  }
  async function persist(deleting = false) {
    if (pending.has(session)) return;
    const purge = deleting === true;
    if (purge && !view.confirm('删除此设计的保存记录？画布内容仍然保留。')) return;
    const design = history.design;
    const id = session.key || createRequestId();
    ++listRequest;
    let complete;
    pending.set(session, new Promise(resolve => { complete = resolve; }));
    sync();
    try {
      const reply = await context.request(api, {id, name: design.name, revision: session.revision, design, remove: purge});
      const saved = reply.designs.find(item => item.id === id);
      Object.assign(session, {key: saved?.id ?? '', revision: saved?.revision ?? 0, dirty: purge || design !== session.draft});
      if (disposed) return;
      populate(reply.designs);
      announce(purge ? '已删除保存记录' : '设计已保存到当前工作区');
    } catch (error) {
      if (!disposed) {
        announce(error.message, true);
        try { populate((await context.request(api)).designs); selector.value = ''; } catch { /* keep the draft */ }
      }
    } finally {
      pending.delete(session);
      complete();
      if (!disposed) sync();
    }
  }
  function replay(key) {
    history[key]();
    changed();
    destination = {};
    draw();
  }
  function changed() {
    session.draft = history.design;
    session.dirty = true;
    sync();
  }
  function sync() {
    const saving = pending.has(session);
    undo.disabled = !history.canUndo || preview;
    redo.disabled = !history.canRedo || preview;
    save.disabled = saving;
    reset.disabled = selector.disabled = file.disabled = saving;
    remove.disabled = !session.key || saving;
    generate.disabled = !history.design.blocks.length;
    save.title = session.dirty ? '还有未保存的更改' : '保存设计';
    toggle.setAttribute('aria-pressed', String(preview));
    toggle.querySelector('span').textContent = preview ? '返回设计' : '预览界面';
  }
  function edit(callback, repaint = true) {
    act(() => {
      const next = history.edit(callback);
      if (typeof next === 'string') current = next;
      changed();
      if (repaint) draw();
      else paintCanvas();
    });
  }
  function insert(source, dest) {
    preview = false;
    destination = {};
    edit(design => place(design.blocks, componentCatalog, source, dest));
  }
  function beginDrag(event, source) {
    event.stopPropagation();
    drag = source;
    event.dataTransfer.setData(mime, JSON.stringify(source));
    event.dataTransfer.effectAllowed = source.key ? 'move' : 'copy';
    const id = source.id || findBlock(history.design.blocks, source.key).block.id;
    for (const item of target.querySelectorAll('[data-slot]')) {
      item.dataset.accepts = String(slotAccepts(inventoryById(item.dataset.owner), item.dataset.slot, id));
    }
  }
  function endDrag() {
    drag = null;
    for (const item of target.querySelectorAll('[data-accepts],.lab-drop-active')) {
      delete item.dataset.accepts; item.classList.remove('lab-drop-active');
    }
  }
  function allowDrop(zone, dest) {
    zone.addEventListener('dragover', event => {
      if (!drag || !event.dataTransfer.types.includes(mime)) return;
      event.stopPropagation();
      if (zone.dataset.accepts === 'false') return;
      event.preventDefault();
      zone.classList.add('lab-drop-active');
    });
    zone.addEventListener('dragleave', event => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('lab-drop-active');
    });
    zone.addEventListener('drop', event => {
      if (!drag || !event.dataTransfer.types.includes(mime)) return;
      event.stopPropagation(); event.preventDefault();
      const source = drag;
      endDrag();
      const anchor = [...zone.children].find(child => {
        if (!child.dataset.key) return false;
        const r = child.getBoundingClientRect();
        return dest.slot ? event.clientX < r.left + r.width/2 : event.clientY < r.top + r.height/2;
      });
      insert(source, {...dest, before: anchor?.dataset.key});
    });
  }
  function pick(key, dest) {
    current = key;
    destination = dest;
    for (const elem of target.querySelectorAll('[data-key]')) elem.classList.toggle('lab-selected', elem.dataset.key === key);
    for (const elem of target.querySelectorAll('[data-slot]')) elem.classList.toggle('lab-selected',
      elem.dataset.slot === dest.slot && elem.dataset.parent === dest.parent);
    settings();
  }
  function renderBlock(block, nested) {
    const entry = inventoryById(block.id);
    const wrapper = el('div', 'lab-block' + (nested ? ' lab-nested' : ''));
    wrapper.dataset.key = block.key;
    wrapper.classList.toggle('lab-selected', current === block.key);
    const handle = button(title(entry), () => pick(block.key, {}), 'layouts', nested);
    handle.classList.add('lab-handle');
    handle.draggable = true;
    handle.addEventListener('dragstart', event => beginDrag(event, {key: block.key}));
    handle.addEventListener('dragend', endDrag);
    const host = el('div', 'lab-block-body');
    applyLayout(host, block.layout);
    wrapper.append(handle, host);
    const slots = {};
    for (const [name, def] of Object.entries(entry.slots || {})) {
      const dest = {parent: block.key, slot: name};
      const zone = el('div', 'lab-zone');
      zone.dataset.slot = name;
      zone.dataset.parent = block.key;
      zone.dataset.owner = block.id;
      zone.title = def.title + ' · ' + def.accepts.map(id => title(inventoryById(id))).join('、');
      const slotButton = button(def.title || name, () => pick('', dest), 'plus');
      slotButton.classList.add('lab-slot');
      for (const child of block.slots[name] || []) zone.append(renderBlock(child, true));
      zone.append(slotButton);
      allowDrop(zone, dest);
      slots[name] = [zone];
    }
    mounted.push(mountComponent(block.id, host, {props: block.props, slots, emit: event => announce('触发 ' + event)}));
    return wrapper;
  }
  function release() {
    for (const instance of mounted.splice(0).reverse()) instance?.dispose?.();
  }
  function paintCanvas() {
    release();
    target.replaceChildren();
    if (preview) {
      menu.element.inert = true;
      menu.element.style.opacity = '.5';
    } else {
      menu.element.inert = false;
      menu.element.style.opacity = '';
    }
    if (preview) {
      mounted.push(mountDesign(target, history.design, {catalog:componentCatalog, mountComponent,
        connect: block => ({emit: name => announce(title(inventoryById(block.id)) + ' · ' + name)})}));
      return;
    }
    const page = el('div', 'lab-page');
    target.append(page);
    allowDrop(page, {});
    for (const block of history.design.blocks) page.append(renderBlock(block, false));
    const append = button('拖到这里或点击左侧组件', () => pick('', {}), 'plus');
    append.classList.add('lab-append');
    page.append(append);
    if (!history.design.blocks.length) {
      const starter = button('使用项目管理示例', () => load(projectTemplate(componentCatalog)), 'layouts');
      starter.classList.add('lab-template');
      page.append(starter);
    }
  }
  function settings() {
    panel.replaceChildren(el('h4', 'lab-section-title', '插件信息'));
    for (const {name, value} of [at('name','插件名称'), at('id','插件编号')]) {
      const item = property(name, {type:'string',title:value}, history.design[name], () => {});
      const input = item.querySelector('input');
      input.maxLength = name === 'name' ? 80 : 100;
      input.disabled = preview;
      input.addEventListener('change', () => {
        if (history.design[name] !== input.value.trim()) edit(next => {next[name] = input.value.trim();}, false);
        input.value = history.design[name];
      });
      panel.append(item);
    }
    if (preview) {
      panel.append(el('p', 'lab-muted', '使用示例数据预览。插件业务可在导出后补充。'));
      return;
    }
    if (destination.slot) {
      const owner = findBlock(history.design.blocks, destination.parent)?.block;
      if (owner) {
        const def = inventoryById(owner.id).slots[destination.slot];
        panel.append(el('h4', 'lab-section-title', def.title + ' · 可添加'));
        for (const id of def.accepts) panel.append(button(title(inventoryById(id)), () => insert({id}, destination), 'plus'));
        return;
      }
    }
    const item = findBlock(history.design.blocks, current);
    if (!item) {
      panel.append(el('p', 'lab-muted', '拖入组件，或点工具栏里的 + 选择允许放入的内容。点组件上方的手柄调整参数和顺序。'));
      return;
    }
    const {block, index, list} = item;
    const entry = inventoryById(block.id);
    panel.append(el('h4', 'lab-section-title', title(entry)));
    const tools = el('div', 'lab-actions');
    function swap(offset) {
      edit(draft => {
        const siblings = findBlock(draft.blocks, current).list;
        siblings.splice(index + offset, 0, siblings.splice(index, 1)[0]);
      });
    }
    const prev = button('向前移动', () => swap(-1), 'back', true);
    const next = button('向后移动', () => swap(1), 'next', true);
    prev.disabled = index === 0;
    next.disabled = index === list.length - 1;
    tools.append(prev, next, button('复制组件', () => edit(draft => duplicate(findBlock(draft.blocks, current))), 'copy', true),
      button('移除组件', () => edit(draft => {
        findBlock(draft.blocks, current).list.splice(index, 1);
        for (const item of allBlocks(draft.blocks)) if (item.treeTarget === current) delete item.treeTarget;
        return '';
      }), 'delete', true));
    panel.append(tools);
    const set = group => (key, value) => edit(draft => {
      findBlock(draft.blocks, current).block[group][key] = value;
    }, false);
    options(panel, entry, block.props, set('props'));
    if (['wb.search-box','wb.mode-capsule'].includes(block.id)) {
      const trees = allBlocks(history.design.blocks).filter(item => item.id === 'wb.tree-workspace');
      const link = el('label', 'lab-property', '联动树图');
      link.append(select('联动树图', [['','不联动'], ...trees.map((tree, i) => [tree.key, '树图 ' + (i + 1)])],
        block.treeTarget || '', key => edit(draft => {
          const control = findBlock(draft.blocks, current).block;
          if (key) control.treeTarget = key;
          else delete control.treeTarget;
        })));
      panel.append(link);
    }
    for (const [key, label, min, max, fallback] of [['width','宽度（%）',10,100,100], ['height','高度（0 自动）',0,1800,0]]) {
      panel.append(property(key, {type:'number', title: label, minimum:min, maximum:max}, block.layout[key] ?? fallback,
        value => set('layout')(key, value)));
    }
  }
  function draw() {
    sync();
    settings();
    paintCanvas();
  }
  if (first) insert({id:first.id, props:first.props}, {});
  else draw();
  async function refreshList() {
    const request = ++listRequest;
    if (pending.has(session)) await pending.get(session);
    if (disposed || request !== listRequest) return;
    sync();
    const {designs} = await context.request(api);
    if (!disposed && request === listRequest) populate(designs);
  }
  refreshList().catch(error => { if (!disposed) announce(error.message, true); });
  return () => { disposed = true; release(); menu.dispose(); };
}
