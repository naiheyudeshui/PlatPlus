import {browse} from './browse.mjs';
import {designer} from './designer.mjs';
import {controls} from './ui.mjs';

function verify(root, ui, context, announce) {
  const {el, button, doc} = ui;
  const panel = el('section', 'lab-verify');
  root.append(panel);
  let disposed = false;
  const status = el('p', 'lab-muted', '正在检查工作区…');
  panel.append(status);
  async function identify() {
    const {profile} = await context.request('/api/health');
    if (disposed) return;
    const inside = profile?.id === 'component-lab-sandbox';
    const action = button(inside ? '关闭临时工作区' : '打开临时工作区', async () => {
      action.disabled = true;
      let child;
      try {
        if (inside) {
          if (!doc.defaultView.confirm('关闭临时工作区并清除全部演示修改？')) {
            action.disabled = false;
            return;
          }
          await context.request('/api/component-lab/close', {});
          panel.replaceChildren(el('h3', '', '该临时工作区已关闭，可返回原工作台。'));
          return;
        }
        child = doc.defaultView.open('about:blank', '_blank');
        if (child) child.opener = null;
        status.textContent = '正在准备示例数据…';
        const {url} = await context.request('/api/component-lab/workspace', {});
        const link = el('a', '', '进入临时工作区');
        link.href = url; link.rel = 'noopener'; link.target = '_blank';
        if (child && !child.closed) child.location.replace(url);
        status.replaceChildren(link);
        action.disabled = false;
      } catch (error) {
        child?.close(); action.disabled = false;
        status.textContent = error.message;
      }
    }, inside ? 'delete' : 'expand');
    action.classList.add(inside ? 'danger' : 'primary');
    panel.replaceChildren(el('h3', '', inside ? '正在临时工作区中' : '用真实的前后端验证'),
      el('p', '', '临时工作区使用独立的数据库和示例数据。每个服务同时保留一份临时工作区，再次打开会接着上次的内容。'),
      el('h4', '', '试试让导图与需求联动'),
      el('p', '', '1. 在思维导图中打开知识导图，切换到大纲。'),
      el('p', '', '2. 将「项目开发」拖到「统一搜索框」上。'),
      el('p', '', '3. 打开需求详情检查来源。刷新后仍能看到关联。'),
      el('p', 'lab-muted', '在临时工作区的组件实验室切到「验证」即可关闭。关闭所有临时工作区标签页后约 15 分钟自动清理。'),
      action, status);
    status.textContent = '';
  }
  identify().catch(error => { if (!disposed) announce(error.message, true); });
  return () => { disposed = true; };
}

export function mount(container, context = {}) {
  const doc = container.ownerDocument;
  const ui = controls(doc);
  const {el, icon, button} = ui;
  const state = context.state ?? {};
  const root = el('section', 'wb-component-lab');
  root.dataset.componentLab = 'true';
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = new URL('./styles.css', import.meta.url);
  const header = el('header', 'lab-header');
  const heading = el('h2');
  heading.append(icon('app'), el('span', '', '公共组件实验室'));
  const modes = el('div', 'lab-tabs');
  const status = el('div', 'lab-notice');
  status.setAttribute('role', 'status');
  const surface = el('div', 'lab-main-grid');
  let release = null, timer;
  function announce(text, error = false) {
    clearTimeout(timer);
    status.classList.toggle('lab-error', error);
    status.textContent = text;
    timer = setTimeout(() => { status.textContent = ''; }, error ? 8000 : 3500);
  }
  function switchTo(mode, source) {
    release?.();
    state.labMode = mode;
    surface.replaceChildren();
    surface.dataset.mode = mode;
    status.textContent = '';
    for (const option of modes.children) option.setAttribute('aria-pressed', String(option.dataset.mode === mode));
    if (mode === 'design') release = designer(surface, ui, context, state, announce, source);
    else if (mode === 'verify') release = verify(surface, ui, context, announce);
    else release = browse(surface, ui, state, announce, item => switchTo('design', item));
  }
  for (const [mode, name, glyph] of [['browse','浏览','library'],['design','设计','layouts'],['verify','验证','check']]) {
    const option = button(name, () => switchTo(mode), glyph);
    option.dataset.mode = mode;
    modes.append(option);
  }
  header.append(heading, modes);
  root.append(css, header, status, surface);
  container.replaceChildren(root);
  switchTo(state.labMode || 'browse');
  return {
    dispose() { release?.(); clearTimeout(timer); root.remove(); },
    refresh() { switchTo(state.labMode); }
  };
}
export const renderComponentLab = mount;
