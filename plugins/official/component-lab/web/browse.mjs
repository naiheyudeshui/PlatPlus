import {mountExample} from '/platform/web/components/catalog.mjs';
import {renderMarkdown} from '/platform/web/study/studyMarkdown.mjs';
import {componentInventory, inventoryById} from './componentInventory.mjs';
import {title, description} from './ui.mjs';

export function browse(root, ui, state, announce, startDesign) {
  const {doc, el, button, options, viewport, catalog} = ui;
  let entry = inventoryById(state.component) || componentInventory.find(item => item.demo);
  const menu = catalog({onSelect: item => select(item)});
  const main = el('section', 'lab-main');
  const panel = el('aside', 'lab-settings');
  const backdrop = el('div', 'lab-viewport');
  const target = el('div', 'lab-sample');
  const header = el('div', 'lab-hero');
  const tabs = el('div', 'lab-tabs');
  const detail = el('div', 'lab-detail');
  const actions = el('div', 'lab-actions');
  const bar = el('div', 'lab-bar');
  const reset = button('重置示例', () => select(entry), 'refresh', true);
  const toggle = button('销毁实例', () => {
    if (active) { release(); target.append(el('p', 'lab-muted', '已销毁，点击重新挂载恢复示例。')); }
    else run();
    sync();
  });
  const add = button('加入设计', () => startDesign({...entry, props}), 'plus');
  add.classList.add('primary');
  const life = el('span', 'lab-count');
  bar.append(life, viewport(backdrop, target), reset);
  actions.append(toggle, add);
  backdrop.append(target);
  const article = el('article', 'lab-article');
  const log = el('ol', 'lab-log');
  main.append(header, bar, backdrop, tabs, detail);
  root.append(menu.element, main, panel);
  const events = [];
  let props, active, tab = '说明书', generation = 0;
  function sync() {
    const name = active ? '销毁实例' : '重新挂载';
    toggle.textContent = name;
    toggle.setAttribute('aria-label', name);
    toggle.title = name;
    toggle.disabled = !entry.demo;
    add.disabled = !entry.designable;
    life.textContent = active ? '运行中' : entry.demo ? '未挂载' : '待整理';
  }
  function release() {
    ++generation;
    active?.dispose?.();
    active = null;
    delete target.dataset.componentMounted;
    target.replaceChildren();
    sync();
  }
  function updateLog() {
    log.replaceChildren();
    if (!events.length) log.append(el('li', 'lab-muted', '试试点击、输入或拖动示例，这里会显示事件。'));
    for (const [name, value] of events) {
      const line = el('li');
      line.append(el('b', '', name), el('code', '', value));
      log.append(line);
    }
    const badge = tabs.querySelector('.lab-count');
    if (badge) badge.textContent = events.length;
  }
  function run() {
    release();
    const revision = generation;
    if (!entry.demo) {
      target.append(el('p', 'lab-muted', '此组件尚未提供试用入口，请先查阅说明书。'));
      return;
    }
    function emit(name, value) {
      if (generation !== revision) return;
      let text;
      try { text = typeof value === 'string' ? value : JSON.stringify(value); }
      catch { text = String(value); }
      events.unshift([name, (text ?? '').slice(0, 600)]);
      if (events.length > 40) events.pop();
      updateLog();
    }
    try {
      active = mountExample(entry.id, target, {props: {...props}, emit, slots: {}}) || {};
      target.dataset.componentMounted = 'true';
    } catch (error) {
      target.replaceChildren(el('p', 'lab-error', error.message));
      delete target.dataset.componentMounted;
    }
    sync();
  }
  function changeTab(label) {
    tab = label;
    for (const item of tabs.children) item.setAttribute('aria-pressed', String(label === item.dataset.tab));
    detail.replaceChildren();
    if (label === '说明书') detail.append(article);
    if (label === '事件') detail.append(log);
    if (label === '接入代码') {
      const code = entry.code || '';
      const copy = button('复制代码', async () => {
        try { await doc.defaultView.navigator.clipboard.writeText(code); announce('已复制接入代码'); }
        catch { announce('请选中代码后复制', true); }
      }, 'copy');
      copy.disabled = !code;
      detail.append(copy, el('pre', 'lab-code', code || '暂未提供示例代码'));
    }
    detail.scrollTop = 0;
  }
  for (const label of ['说明书', '接入代码', '事件']) {
    const tabButton = button(label, () => changeTab(label));
    tabButton.dataset.tab = label;
    if (label === '事件') tabButton.append(el('span', 'lab-count', '0'));
    tabs.append(tabButton);
  }
  function select(item) {
    entry = item;
    state.component = entry.id;
    menu.mark(entry.id);
    header.replaceChildren(el('h3', '', title(entry)), el('span', 'lab-id', entry.id + ' · ' + entry.version),
      el('p', 'lab-muted', description(entry)));
    target.dataset.component = entry.id;
    panel.replaceChildren(el('h4', 'lab-section-title', '参数设置'));
    props = {};
    for (const [name, field] of Object.entries(entry.properties ?? {})) props[name] = field.default;
    options(panel, entry, props, (name, value) => { props[name] = value; run(); });
    if (!Object.keys(props).length) panel.append(el('p', 'lab-muted', '此示例可直接操作'));
    panel.append(actions);
    for (const [key, value] of [['直接或间接引用此文件', entry.consumers], ['事件', entry.events], ['后台协作', entry.services], ['实现位置', entry.entry]]) {
      panel.append(el('h4', 'lab-section-title', key));
      const rows = Array.isArray(value) ? value : (value ? [value] : []);
      if (!rows.length) panel.append(el('p', 'lab-muted', '暂无登记'));
      for (const row of rows) panel.append(el('code', 'lab-tag', typeof row === 'string' ? row : row.name));
    }
    events.length = 0;
    updateLog();
    renderMarkdown(entry.manual || '说明书整理中。', article);
    changeTab(tab);
    run();
    main.scrollTop = 0;
  }
  select(entry);
  return () => { menu.dispose(); release(); renderMarkdown('', article); };
}
