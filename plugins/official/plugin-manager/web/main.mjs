// The host capability exposes the installed registry and its lifecycle operations.
import {createSearchBox} from '/platform/web/components/search-box/index.mjs';
import {confirmWorkbenchAction} from '/platform/web/components/dialogs.mjs';

const stateLabel = { installed: '已安装', available: '可安装', uninstalled: '已卸载' };

export function mount(container, context = {}) {
  const doc = container.ownerDocument;
  const make = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  const root = make('section', null, 'wb-plugin-manager');
  const heading = make('div', null, 'wb-plugin-manager-heading');
  heading.append(make('h2', '插件管理'), make('small', '宿主登记与安装状态'));
  const status = make('p', '', 'wb-plugin-manager-status');
  status.setAttribute('role', 'status');
  const connectionButton = (label, pluginId) => {
    const button = make('button', label);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await context.openDataConnections(pluginId);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    return button;
  };
  if (context.openDataConnections) {
    const actions = make('div', null, 'wb-plugin-manager-actions');
    actions.append(connectionButton('工作区数据与连接'));
    heading.append(actions);
  }
  const list = make('div', null, 'wb-plugin-manager-list');
  const empty = make('p', '', 'wb-plugin-manager-empty');
  empty.hidden = true;
  const cards = new Map();
  let entries = [];
  function matches(query) {
    const keyword = query.trim().toLocaleLowerCase();
    return entries.filter(item => (item.label + ' ' + item.description).toLocaleLowerCase().includes(keyword));
  }
  function filter(value) {
    const shown = new Set(matches(value).map(item => item.id));
    for (const [id, card] of cards) card.hidden = !shown.has(id);
    empty.hidden = shown.size > 0;
    empty.textContent = entries.length ? '没有匹配的插件，请修改或清空搜索内容。' : '没有可管理的插件';
  }
  const search = createSearchBox({
    document:doc, ariaLabel:'搜索插件', placeholder:'按名称、插件 ID 或安装状态搜索',
    getOptions:matches, onInput:filter,
    onSelect({id}) {
      const card = cards.get(id);
      if (!card) return;
      card.focus({preventScroll:true});
      card.scrollIntoView({block:'nearest'});
    },
  });
  root.append(heading, search.element, status, list, empty);
  container.append(root);
  let disposed = false, busy = false;
  const style = doc.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./styles.css', import.meta.url).href;
  doc.head.append(style);

  const load = async () => {
    const { plugins } = await context.hostService('plugins.manage');
    if (disposed) return;
    search.close();
    cards.clear();
    entries = plugins.map(plugin => ({id:plugin.id, label:plugin.name || plugin.id,
      description:plugin.id + ' · ' + (stateLabel[plugin.state] || plugin.state)}));
    list.replaceChildren(...plugins.map(plugin => {
      const card = make('article', null, 'wb-plugin-manager-card');
      card.tabIndex = -1;
      card.setAttribute('aria-label', plugin.name || plugin.id);
      cards.set(plugin.id,card);
      const title = make('strong', plugin.name || plugin.id);
      const meta = make('small', `${plugin.id} · ${plugin.version} · ${stateLabel[plugin.state] || plugin.state}`);
      const shape = make('small', [
        plugin.tables?.length ? `表 ${plugin.tables.join(', ')}` : '',
        plugin.modules?.length ? `模块 ${plugin.modules.join(', ')}` : '',
      ].filter(Boolean).join(' · '), 'wb-plugin-manager-shape');
      const actions = make('div', null, 'wb-plugin-manager-actions');
      const installed = plugin.state === 'installed';
      if (plugin.manageable !== false) {
        const toggle = make('button', installed ? '卸载' : '安装');
        toggle.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          try {
            if (installed) {
              const accepted = await confirmWorkbenchAction({document:doc, owner:toggle,
                title:'卸载插件', message:`卸载「${plugin.name || plugin.id}」（${plugin.id}）？插件的数据表会保留。`,
                confirmLabel:'卸载'});
              if (!accepted || disposed || !toggle.isConnected) return;
            }
            status.textContent = installed ? '正在卸载…' : '正在安装…';
            await context.hostService('plugins.manage', {op: installed ? 'uninstall' : 'install', plugin: plugin.id});
            status.textContent = installed ? '已卸载' : '已安装';
            await load();
            await context.refreshRegistry?.();
          } catch (error) {
            status.textContent = error.message;
          } finally { busy = false; }
        });
        if (plugin.state === 'available') toggle.classList.add('is-primary');
        actions.append(toggle);
      }
      if (context.openDataConnections && plugin.state !== 'available') {
        actions.append(connectionButton('数据与连接', plugin.id));
      }
      card.append(title, meta, shape, actions);
      return card;
    }));
    filter(search.input.value);
  };
  void load().catch(error => { if (!disposed) status.textContent = error.message; });
  return {
    dispose() { disposed = true; search.dispose(); root.remove(); style.remove(); },
    refresh() { return load(); },
  };
}
