import {createLeaf,findLeaf,splitLeaf,replaceLeaf,removeLeaf,clearLeaf,updateRatio,normalizeLayout,validateLayout,walkLeaves} from '/platform/web/bspLayout.mjs';
import {createBspWorkspaceRenderer} from '/platform/web/bspWorkspaceRenderer.mjs';
import {createRequestId} from '/platform/web/requestId.mjs';
import {createPaneSizeObserver, selectPresentation} from '/platform/web/panePresentation.mjs';
import {createGestureLayer} from '/platform/web/gestureLayer.mjs';
import {chooseWorkbenchAction} from '/platform/web/components/actionMenu.mjs';
import {createNoticeArea, readNotices} from '/platform/web/notices.mjs';
import {createUiIcon} from '/platform/web/icons.mjs';
import {beginLayoutDrag, beginTransferDrag, currentDrag, layoutDragId} from '/platform/web/dragGesture.mjs';
import {createApplicationLauncher} from '/platform/web/shell/applicationLauncher.mjs';
import {createPageTemplate, instantiatePageTemplate} from '/platform/web/shell/pageTemplate.mjs';
import {createLayoutThumbnail} from '/platform/web/shell/layoutThumbnail.mjs';
import {installDockBars} from '/platform/web/shell/dockBars.mjs';
import {createSystemTools} from '/platform/web/shell/systemTools.mjs';
import {createAppearance} from '/platform/web/shell/appearance.mjs';
import {createAppearanceMenu} from '/platform/web/systemTools/appearanceMenu.mjs';
import {mountFeedbackForm} from '/platform/web/shell/feedbackForm.mjs';
import {migrateLegacyPreferences, toHostPageTemplate} from '/platform/web/shell/legacyPreferences.mjs';

const workspace = document.querySelector('#workspace');
const container = workspace.querySelector('.wb-bsp-host');
const status = document.querySelector('#status');
let layoutStorage = 'platplus.official.layout.v1';
let mounts=[],renderer,root,preferred;
let activeLeaf = null;
let gestureLayer, openPlugin, refreshRegistry, initialLayout;
const pageTemplateById = new Map();
const SYSTEM_TOOL_MIME = 'application/x-platplus-system-tool';
const PAGE_TEMPLATE_MIME = 'application/x-platplus-page-template';
const catalog=new Map(),pluginMounts=new Map();
const message = text => { status.textContent = text; };
const unique = () => createRequestId();
const initial = () => initialLayout ? structuredClone(initialLayout) : createLeaf(preferred, unique());
const states = new Map();
const feedbackContext = pane => ({pluginId: pane?.pluginId || undefined, instanceId: pane?.instanceId || undefined});
function applicationIcon(app) {
  if (!app.icon) return null;
  const plugin = catalog.get(app.plugin);
  const accent = plugin?.iconAccent;
  if (accent) return {src: app.icon, mode: 'layered',
    accentSrc: `/plugins/${app.plugin}/${accent}`, tintAccent: true};
  return {src: app.icon, mode: plugin && app.plugin !== 'official.component-lab' ? 'template' : 'original'};
}
// Official plugins: the study workspace and the platform tools ported with it.
const paneSizes = createPaneSizeObserver(window);

let notices, changeFeed, appearance;
// Mounted panes by instance, for the change feed and for plugins asking what is open.
const livePanes = new Map();

/**
 * Every call of the page goes through here. A pane's calls name the pane, which holds and
 * is checked against edit leases (ADR 0014); notices and failures of every plugin are
 * shown the same way (ADR 0015).
 */
async function request(path, payload, options={}) {
  const {pane, quiet, ...init} = options;
  const headers = {...(init.headers || {})};
  if (pane) { headers['X-PlatPlus-Plugin'] = pane.pluginId; headers['X-PlatPlus-Instance'] = pane.instanceId; }
  const response = await fetch(path, payload === undefined ? {...init, headers} :
    {...init, method:'POST', headers:{...headers, 'Content-Type':'application/json'}, body:JSON.stringify(payload)});
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.detail || data.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data.code;
    if (data.lock) error.lock = data.lock;
    if (error.code === 'lock' && !quiet) notices?.lock(error);
    throw error;
  }
  if (!quiet) notices?.show(readNotices(response));
  if (payload !== undefined) changeFeed?.soon();
  return data;
}

/** Polls the write record and tells each open pane whose plugin uses a changed table. */
function createChangeFeed({interval = 2500} = {}) {
  let cursor = null, timer = null, pending = null, stopped = false;
  const relevant = (users, pane) => users.some(user => user.plugin === pane.pluginId && (!user.instance || user.instance === pane.instanceId));
  const ownOnly = (feed, pane) => !feed.outside && feed.sources.length > 0 &&
    feed.sources.every(source => source.plugin === pane.pluginId && source.instance === pane.instanceId);
  async function poll() {
    if (stopped) return;
    try {
      const feed = await request('/api/changes' + (cursor == null ? '' : `?since=${cursor}`), undefined, {quiet: true});
      const first = cursor == null;
      cursor = feed.cursor;
      if (!first && Object.keys(feed.tables).length) {
        for (const [instanceId, pane] of livePanes) {
          if (!relevant(feed.users, pane) || ownOnly(feed, pane)) continue;
          try { pane.mounted()?.dataChanged?.({tables: feed.tables, sources: feed.sources}); }
          catch (error) { console.error(instanceId, error); }
        }
      }
    } catch { /* the next poll retries */ }
  }
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (document.visibilityState === 'visible') await poll(); schedule(); }, interval);
  };
  return {
    async start() { await poll(); schedule(); },
    soon() { clearTimeout(pending); pending = setTimeout(poll, 150); },
    dispose() { stopped = true; clearTimeout(timer); clearTimeout(pending); },
  };
}

async function showDataConnections(pluginId) {
  const {openDataConnections} = await import('/platform/web/dataConnections.mjs');
  return openDataConnections(document, {
    request, pluginId, pluginNames: new Map([...catalog.values()].map(item => [item.id, item.name])),
    onChange: async change => {
      await refreshRegistry?.();
      const scopeChanged = change?.kind === 'capability' && ['approved', 'revoked'].includes(change.state);
      if (change?.action !== 'switch' && !scopeChanged) return;
      for (const pane of livePanes.values()) {
        if (pane.pluginId === change.plugin) pane.mounted()?.dataChanged?.({tables: {}, sources: []});
      }
    },
    onError: error => message(error.message),
  });
}

function renderPluginPane(leaf, pane) {
  const panel = document.createElement('div');
  panel.className = 'wb-plugin-instance';
  panel.addEventListener('pointerdown', () => { activeLeaf = leaf; }, true);
  panel.addEventListener('focusin', () => { activeLeaf = leaf; });
  if (!leaf.pluginId) {
    panel.classList.add('wb-empty-pane');
    panel.textContent = '从应用栏拖入插件';
    return panel;
  }

  const plugin = catalog.get(leaf.pluginId);
  if (!states.has(leaf.instanceId)) states.set(leaf.instanceId, {});
  const state = states.get(leaf.instanceId);
  const views = plugin.views;
  const content = document.createElement('div');
  content.className = 'workbench-pane-content';
  content.setAttribute('aria-busy', 'true');

  let size, active, mounted, binding;
  function release() {
    try { mounted?.dispose(); }
    finally {
      mounted = undefined;
      binding?.dispose();
      binding = undefined;
    }
  }

  function update() {
    const presentation = selectPresentation(views, size, state.presentationId);
    if (presentation.id === active?.id) return;
    try {
      // The pane root is the view target; annotations inside it register themselves.
      content.dataset.ppView = presentation.id;
      if (mounted?.updatePresentation) {
        mounted.updatePresentation(presentation);
      } else {
        release();
        content.replaceChildren();
        const pane = {pluginId: leaf.pluginId, instanceId: leaf.instanceId};
        // A platplus/2 pane calls its own functions; drops between panes go through the host (ADR 0016).
        const gestures = gestureLayer?.attach(content, {pluginId: plugin.id, instanceId: leaf.instanceId});
        binding = gestures;
        mounted = pluginMounts.get(plugin.id)(content, {
          request: (path, payload, options = {}) => request(path, payload, {...options, pane}),
          hostService: (name, payload) => {
            const path = `/api/v2/service/${encodeURIComponent(name)}`;
            return payload === undefined
              ? request(`${path}?${new URLSearchParams({plugin: plugin.id})}`, undefined, {pane})
              : request(path, {plugin: plugin.id, payload}, {pane});
          },
          call: (fn, {this: self, args = {}, expected, board, bindingId, write = true, signal} = {}) => request('/api/v2/call', {
            plugin: plugin.id, function: fn, this: self ?? null, args, expected, board, bindingId,
            ...(write ? {requestId: crypto.randomUUID()} : {})}, {pane, quiet: !write, signal}).then(result => result.value),
          stretch: (module, key, values) => request('/api/v2/gesture', {gesture: 'stretch', requestId: crypto.randomUUID(), values,
            source: {plugin: plugin.id, module, key}, target: {plugin: plugin.id, module, key}}, {pane}),
          referencedBy: (table, key) => request(`/api/v2/referenced-by?${new URLSearchParams({plugin: plugin.id, table, key})}`, undefined, {quiet: true}),
          gestures, instanceId: leaf.instanceId, state, presentation, pluginId: plugin.id,
          appearance: plugin.services?.includes('theme.manage') ? appearance : undefined,
          openDataConnections: plugin.services?.includes('plugins.manage') ? showDataConnections : undefined,
          showHelp: target => openOfficialHelp({workspaceId:'bootstrap',pluginId:leaf.pluginId,instanceId:leaf.instanceId,targetId:target})
            .catch(error => message(error.message)),
          openTasks: taskId => openPlugin('study.tasks',{taskId}),
          openPane: (pluginId, options = {}) => { if (catalog.has(pluginId)) openPlugin(pluginId, options); },
          openPanes: () => [...livePanes.values()].map(item => ({pluginId: item.pluginId, instanceId: item.instanceId})),
          refreshRegistry: () => refreshRegistry?.(),
          refreshPanes: pluginIds => {
            const change = {tables: {}, sources: []};
            for (const pane of livePanes.values()) {
              if (pluginIds.includes(pane.pluginId)) pane.mounted()?.dataChanged?.(change);
            }
          },
          taskId: state.taskId,
        });

      }
      active = presentation;
      panel.dataset.presentation = presentation.id;
    } catch (error) {
      release();
      active = undefined;
      delete panel.dataset.presentation;
      delete content.dataset.ppView;
      content.textContent = error.message;
      message(error.message);
    } finally {
      content.removeAttribute('aria-busy');
    }
  }

  // Presentation is automatic: the pane size observer selects the view. The old
  // workbench had no per-pane "展示方式" selector either.
  panel.append(content);

  const stop = paneSizes.observe(pane, measured => {
    size = measured;
    update();
  });
  livePanes.set(leaf.instanceId, {pluginId: leaf.pluginId, instanceId: leaf.instanceId, mounted: () => mounted});
  mounts.push({ dispose() { stop(); release(); livePanes.delete(leaf.instanceId); } });
  return panel;
}

async function openOfficialHelp(target) {
  // A platplus/2 pane names a module or function of its own; others a registered target.
  const locale = document.documentElement.lang;
  const params = new URLSearchParams({plugin:target.pluginId,target:target.targetId,instance:target.instanceId,locale});
  if (target.moduleId) params.set('module', target.moduleId);
  const manual = await request('/api/manuals/context?'+params);
  const {openManual} = await import('/platform/web/manualHelp.mjs');
  if (!manual) throw new Error('这里还没有说明');
  return openManual(document, manual, target, locale, request, navigateManual);
}

function navigateManual(params) {
  openHelpCatalog(undefined, Object.fromEntries(params)).catch(error => notices.error(error, '帮助'));
}

async function openHelpCatalog(selectControl, selection) {
  const {openHandbook} = await import('/platform/web/manualHelp.mjs');
  openHandbook(document, {request, selectControl, selection});
}

function paint() {
  for (const mounted of mounts) mounted.dispose();
  mounts = [];
  renderer ??= createBspWorkspaceRenderer({container,
    renderLeaf: renderPluginPane,
    onRatioChange(id, ratio) { root=updateRatio(root,id,ratio); renderer.preview.bind(root); save(); },
    onPaneAction(id, action) {
      const pluginId=walkLeaves(root).find(item=>item.id===id)?.pluginId||preferred;
      if (action==='split-rows'||action==='split-columns') root=splitLeaf(root,id,action==='split-rows'?'bottom':'right',pluginId,unique());
      else if (action==='clear') root=clearLeaf(root,id);
      else if (action==='close') root=removeLeaf(root,id);
      save(); paint();
    },
    onDrop(candidate) {
      if (!candidate.tree) return false;
      if (candidate.source === 'official.bug-feedback') {
        const pane = findLeaf(root, candidate.targetLeafId);
        states.set(candidate.instanceId, {feedbackContext: feedbackContext(pane)});
      }
      root=candidate.tree; save(); paint(); return true;
    },
    onDropRejected({error = new Error('当前空间不足，无法放置窗格')} = {}) {
      if (notices) notices.error(error, '窗格布局');
      else message(error.message);
    }
  });
  renderer.render(root);
  const active = new Set(walkLeaves(root).map(leaf=>leaf.instanceId));
  for (const key of states.keys()) if (!active.has(key)) states.delete(key);
  message("");
}

function save() {
  try { localStorage.setItem(layoutStorage,JSON.stringify(root)); }
  catch { message('当前浏览器无法保存布局'); }
}

async function loadMountablePlugins() {
  const {plugins} = await request('/api/plugins', undefined, {quiet: true});
  const active = new Set(plugins.map(plugin => plugin.id));
  const added = [];
  for (const plugin of plugins) {
    if (catalog.has(plugin.id)) continue;
    const {mount} = await import(`/plugins/${plugin.id}/${plugin.entry}`);
    added.push({plugin, mount});
  }
  for (const id of catalog.keys()) {
    if (active.has(id)) continue;
    catalog.delete(id);
    pluginMounts.delete(id);
  }
  for (const {plugin, mount} of added) {
    catalog.set(plugin.id, plugin);
    pluginMounts.set(plugin.id, mount);
  }
  if (root) {
    const inactivePanes = walkLeaves(root).filter(leaf => leaf.pluginId && !active.has(leaf.pluginId));
    for (const leaf of inactivePanes) {
      root = clearLeaf(root, leaf.id);
      states.delete(leaf.instanceId);
    }
    if (inactivePanes.length) { save(); paint(); }
  }
}

async function start() {
  const health=await request('/api/health');
  await loadMountablePlugins();
  if (!catalog.size || health.product!=='PlatPlus') throw new Error('工作台初始化失败');
  {
    if (health.profile?.id) {
      layoutStorage = `platplus.${health.profile.id}.layout.v1`;
      const layout = normalizeLayout(health.profile.layout?.tree);
      if (validateLayout(layout, new Set(catalog.keys())).valid && walkLeaves(layout).length) initialLayout = layout;
    }
    notices = createNoticeArea(document, {pluginName: id => catalog.get(id)?.name || id});
    changeFeed = createChangeFeed();
    changeFeed.start();
    const legacy = migrateLegacyPreferences(window.localStorage);
    const appearanceError = error => notices.error(error, '外观');
    appearance = createAppearance(document, {
      fallbackMode: legacy.theme || document.documentElement.dataset.theme,
      onError: appearanceError,
    });
    document.documentElement.lang = localStorage.getItem('platplus.locale') === 'en' ? 'en' : 'zh-CN';
    const legacyPageLibrary = legacy.pageLibrary;
    const launcher = createApplicationLauncher({
      document,
      mount: document.querySelector('#app-launcher'),
      storage: window.localStorage,
      storageKey: 'platplus.apps.v1',
      onActivate: id => openPlugin(id),
      onBeginDrag: (event, id, title) => beginLayoutDrag(event, id, title),
      getDropApplication: event => {
        const drag = currentDrag();
        if (drag?.kind !== 'layout') return null;
        const source = layoutDragId(event.dataTransfer) || drag.id;
        return findLeaf(root, source)?.pluginId || source;
      },
      onError: error => message(error.message),
    });
    const pinnedDefaults = new Set([
      'official.sqlite-triggers', 'official.table-print', 'study.calendar', 'study.metrics',
      'study.mindmap', 'study.pomodoro', 'study.review', 'study.tasks', 'study.stopwatch',
      'study.table-catalog', 'study.table-grid',
    ]);
    const renderApps = (apps, systemPanes) => launcher.setApplications(apps
      .filter(app => app.state !== 'uninstalled' && catalog.has(app.plugin) &&
        app.group !== 'system' && !systemPanes.has(app.plugin))
      .map(app => ({
        applicationId: app.plugin,
        label: app.name,
        searchTerms: [app.plugin, app.name],
        defaultPinned: pinnedDefaults.has(app.plugin),
        icon: app.icon,
        iconDescriptor: applicationIcon(app),
      })));
    const pageMount = document.querySelector('#page-tools');
    const pageButton = document.createElement('button');
    pageButton.type = 'button';
    pageButton.className = 'wb-page-templates-button';
    pageButton.title = '页面组合';
    pageButton.setAttribute('aria-label', '页面组合');
    pageButton.append(createUiIcon(document, 'layouts'));
    pageMount.append(pageButton);
    const pagePins = document.createElement('span');
    pagePins.className = 'wb-page-pins';
    pageMount.append(pagePins);
    const applyPageTemplate = item => {
      const template = {schema: 'workbench.page-template/v1', id: item.id, title: item.title,
        layout: item.layout, pluginVersions: {}, ...(item.viewport ? {viewport: item.viewport} : {})};
      const next = instantiatePageTemplate(template, [...catalog.values()]).tree;
      const previous = root;
      root = normalizeLayout(next);
      if (!validateLayout(root, new Set(catalog.keys())).valid || !walkLeaves(root).length) throw new Error('页面组合没有可用的窗格');
      pageUndo = previous;
      save(); paint(); closePageDialog();
    };
    const importLegacyPages = async () => {
      if (!legacyPageLibrary.length || localStorage.getItem('platplus.page-templates:legacy-imported')) return;
      const items = legacyPageLibrary.map(toHostPageTemplate).filter(Boolean);
      if (items.length) await request('/api/v2/page-templates/import', {items});
      localStorage.setItem('platplus.page-templates:legacy-imported', new Date().toISOString());
    };
    void importLegacyPages().catch(error => message(error.message));
    let pageDialog = null;
    let pageUndo = null;
    const closePageDialog = () => { pageDialog?.remove(); pageDialog = null; };
    const openPageDialog = async () => {
      closePageDialog();
      const dialog = document.createElement('dialog');
      dialog.className = 'wb-page-template-dialog';
      const heading = document.createElement('div');
      heading.className = 'wb-page-template-heading';
      const title = document.createElement('h2');
      title.textContent = '页面组合与复用';
      title.id = 'wb-page-template-title';
      dialog.setAttribute('aria-labelledby', title.id);
      const closeButton = document.createElement('button');
      closeButton.type = 'button'; closeButton.textContent = '关闭';
      heading.append(title, closeButton);
      const notice = document.createElement('p');
      notice.className = 'wb-page-template-notice';
      notice.textContent = '保存当前布局模板，打开时生成新实例；业务数据、方案绑定和授权不复制。';
      const nameInput = document.createElement('input');
      nameInput.placeholder = '页面组合名称';
      nameInput.value = '我的布局';
      nameInput.setAttribute('aria-label', '页面组合名称');
      const saveButton = document.createElement('button');
      saveButton.type = 'button'; saveButton.textContent = '保存当前布局';
      const undoButton = document.createElement('button');
      undoButton.type = 'button'; undoButton.textContent = '撤销上次布局应用';
      undoButton.disabled = !pageUndo;
      const nameRow = document.createElement('div');
      nameRow.className = 'wb-page-template-actions';
      const nameLabel = document.createElement('label');
      nameLabel.textContent = '模板名称';
      nameLabel.append(nameInput);
      nameRow.append(nameLabel, saveButton, undoButton);
      const list = document.createElement('div');
      list.className = 'wb-page-template-list';
      const editor = document.createElement('div');
      editor.className = 'wb-page-template-editor';
      editor.append(heading, notice, nameRow, list);
      dialog.append(editor);
      document.body.append(dialog);
      pageDialog = dialog;
      closeButton.addEventListener('click', closePageDialog);
      undoButton.addEventListener('click', () => {
        if (!pageUndo) return;
        root = pageUndo; pageUndo = null; save(); paint(); closePageDialog();
      });
      saveButton.addEventListener('click', async () => {
        const name = nameInput.value.trim();
        if (!name) return;
        const template = createPageTemplate({tree: root, plugins: [...catalog.values()], title: name,
          viewport: {width: window.innerWidth, height: window.innerHeight}});
        await request('/api/v2/page-templates', {title: template.title, layout: template.layout,
          viewport: template.viewport, icon: {kind: 'library', name: 'layouts'}});
        await renderPageTemplates();
      });
      const renderPageTemplates = async () => {
        const {pageTemplates} = await request('/api/v2/page-templates', undefined, {quiet: true});
        pageTemplateById.clear();
        for (const item of pageTemplates) pageTemplateById.set(item.id, item);
        const labels = Object.fromEntries([...catalog].map(([id, plugin]) => [id, plugin.name]));
        const icons = Object.fromEntries([...catalog].filter(([, plugin]) => plugin.icon).map(([id, plugin]) =>
          [id, applicationIcon({plugin: id, icon: `/plugins/${id}/${plugin.icon}`})]));
        for (const tool of systemToolsById.values()) {
          if (tool.panePluginId && !icons[tool.panePluginId]) {
            icons[tool.panePluginId] = {kind: 'builtin', name: tool.icon || 'toolbox'};
          }
        }
        list.replaceChildren();
        if (!pageTemplates.length) {
          const empty = document.createElement('p');
          empty.textContent = '还没有保存的页面组合。';
          list.append(empty);
          return;
        }
        for (const item of pageTemplates) {
          const card = document.createElement('article');
          card.className = 'wb-page-template-card';
          card.dataset.pageTemplate = item.id;
          let thumb = null;
          try { thumb = createLayoutThumbnail(document, item.layout.tree, labels, icons, item.viewport); } catch {}
          const body = document.createElement('div');
          body.className = 'wb-page-template-card-body';
          const name = document.createElement('strong');
          name.textContent = item.title;
          const apply = document.createElement('button');
          apply.type = 'button'; apply.textContent = '应用';
          const rename = document.createElement('button');
          rename.type = 'button'; rename.textContent = '重命名';
          const pin = document.createElement('button');
          pin.type = 'button'; pin.textContent = item.pinned ? '取消固定' : '固定';
          const icon = document.createElement('select');
          icon.setAttribute('aria-label', '页面组合图标');
          for (const [value, label] of [['layouts', '页面'], ['app', '应用'], ['tree', '导图'], ['calendar', '日历']]) {
            const option = document.createElement('option');
            option.value = value; option.textContent = label;
            option.selected = item.icon?.name === value;
            icon.append(option);
          }
          const remove = document.createElement('button');
          remove.type = 'button'; remove.textContent = '删除';
          body.append(name, apply, rename, pin, icon, remove);
          const update = async fields => {
            const next = await request('/api/v2/page-templates/update', {
              id: item.id, expectedRevision: item.revision, fields,
            });
            await renderPageTemplates();
            return next;
          };
          rename.addEventListener('click', async () => {
            const next = window.prompt('页面组合名称', item.title);
            if (next?.trim()) await update({title: next.trim()});
          });
          pin.addEventListener('click', async () => { await update({pinned: !item.pinned}); });
          icon.addEventListener('change', async () => { await update({icon: {kind: 'library', name: icon.value}}); });
          card.append(...(thumb ? [thumb] : []), body);
          apply.addEventListener('click', () => {
            try { applyPageTemplate(item); } catch (error) { message(error.message); }
          });
          remove.addEventListener('click', async () => {
            await request('/api/v2/page-templates/delete', {id: item.id});
            await renderPageTemplates();
          });
          list.append(card);
        }
        pagePins.replaceChildren(...pageTemplates.filter(item => item.pinned).map(item => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'wb-page-pin';
          button.title = item.title;
          button.draggable = true;
          button.setAttribute('aria-label', item.title);
          button.append(createUiIcon(document, item.icon?.name || 'layouts'));
          button.addEventListener('dragstart', event => {
            event.dataTransfer.setData(PAGE_TEMPLATE_MIME, item.id);
            event.dataTransfer.effectAllowed = 'copy';
          });
          button.addEventListener('click', () => {
            try { applyPageTemplate(item); } catch (error) { message(error.message); }
          });
          return button;
        }));
      };
      await renderPageTemplates();
      dialog.showModal?.();
    };
    pageButton.addEventListener('click', () => { void openPageDialog().catch(error => message(error.message)); });
    const systemMount = document.querySelector('#system-tools');
    const applyLocale = locale => {
      document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
      try { localStorage.setItem('platplus.locale', locale); } catch {}
      document.dispatchEvent(new CustomEvent('workbench:languagechange', {detail: {locale}}));
    };
    const openLanguageTool = () => {
      const dialog = document.createElement('dialog');
      dialog.className = 'wb-language-dialog';
      dialog.setAttribute('aria-label', '语言 / Language');
      dialog.addEventListener('close', () => dialog.remove(), {once: true});
      const title = document.createElement('strong');
      title.textContent = '语言 / Language';
      dialog.append(title);
      for (const [locale, label] of [['zh', '中文'], ['en', 'English']]) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = label;
        button.addEventListener('click', () => { applyLocale(locale); dialog.close(); });
        dialog.append(button);
      }
      document.body.append(dialog);
      dialog.showModal?.();
    };
    const openFeedbackTool = () => {
      const dialog = document.createElement('dialog');
      dialog.className = 'wb-feedback-dialog';
      dialog.setAttribute('aria-label', '问题反馈');
      const mounted = mountFeedbackForm(dialog, {request, state: {feedbackContext: feedbackContext(activeLeaf)}});
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '关闭';
      close.addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => { mounted.dispose(); dialog.remove(); }, {once: true});
      dialog.append(close);
      document.body.append(dialog);
      dialog.showModal();
    };
    const closePane = id => {
      if (!findLeaf(root, id)) return;
      if (walkLeaves(root).length <= 1) throw new Error('请至少保留一个窗格');
      root = removeLeaf(root, id);
      if (activeLeaf?.id === id) activeLeaf = null;
      save(); paint();
    };
    const helpTarget = event => {
      if (!container.contains(event.target)) return null;
      const target = gestureLayer.helpTarget(event.target);
      if (target) return {element: target.element, run: () => openOfficialHelp({workspaceId: 'bootstrap', ...target})};
      return null;
    };
    let helpArmed = false;
    const armHelp = () => {
      helpArmed = true;
      notices.show([{level: 'info', plugin: '帮助', message: '请选择要查看帮助的控件。按 Esc 取消。'}]);
    };
    document.addEventListener('keydown', event => { if (event.key === 'Escape') helpArmed = false; }, true);
    document.addEventListener('click', event => {
      if (!helpArmed || !container.contains(event.target)) return;
      const show = helpTarget(event);
      if (!show) return;
      helpArmed = false;
      event.preventDefault(); event.stopPropagation();
      Promise.resolve().then(show.run).catch(error => notices.error(error, '帮助'));
    }, true);

    let appearanceMenu, appearanceAnchor;
    const commands = {
      help: () => openHelpCatalog(armHelp),
      language: openLanguageTool,
      theme(target) {
        const anchor = target.isConnected ? target : document.querySelector('[data-dock-trigger="system"]');
        if (appearanceAnchor !== anchor) {
          appearanceMenu?.dispose();
          appearanceAnchor = anchor;
          appearanceMenu = createAppearanceMenu({
            document, anchor, themeService: appearance.themeService, onError: appearanceError,
            openSettings: () => openPlugin('official.system-theme'),
          });
        }
        appearanceMenu.toggle();
      },
      refresh: () => window.location.reload(),
      feedback: openFeedbackTool,
      delete: ({pane = activeLeaf} = {}) => closePane(pane?.id),
    };
    const systemToolsById = new Map();
    let draggedToolId;
    let docks;
    const systemTools = createSystemTools({
      toolbar: systemMount,
      activate: (tool, anchor) => tool.command === 'theme' ? commands.theme(anchor) : commands[tool.command](),
      beginDrag(event, tool, label) {
        helpArmed = false;
        appearanceMenu?.close();
        if (tool.panePluginId) {
          beginLayoutDrag(event, tool.panePluginId, label);
          return;
        }
        draggedToolId = tool.id;
        beginTransferDrag(event, {type: SYSTEM_TOOL_MIME, payload: tool.id, label});
      },
      layout: () => docks?.measure(),
      onError: error => notices.error(error, '系统工具'),
    });
    window.addEventListener('pagehide', () => { appearanceMenu?.dispose(); docks?.dispose(); systemTools.dispose(); }, {once: true});
    for (const name of ['styles.css', 'studyTasks.css', 'studyCalendar.css', 'studyAppearance.css']) {
      const link=document.createElement('link');
      link.rel='stylesheet'; link.href='/platform/web/study/'+name;
      document.head.append(link);
    }
    gestureLayer = createGestureLayer(document, {
      request, onError: error => message(error.message),
      choose: (choices, anchor) => chooseWorkbenchAction({document, anchor, items: choices}),
      // Both panes of a drop show what it changed, whoever sent the request.
      onDone: ({source, target, result}) => {
        // A prefill wrote nothing yet; the target pane holds the board until it starts.
        if (result?.board) return;
        for (const pane of [source, target]) livePanes.get(pane.instanceId)?.mounted()?.dataChanged?.(
          {tables: {}, sources: [], ...(pane === target ? {gesture: result} : {})});
      },
    });
    const loadRegistrations = async () => {
      const registry = await request('/api/v2/registry', undefined, {quiet: true});
      gestureLayer.update(registry.interactions);
      systemToolsById.clear();
      for (const tool of registry.systemTools || []) {
        if (tool.state !== 'available' || !Object.hasOwn(commands, tool.command)) continue;
        const panePluginId = tool.config?.panePluginId;
        systemToolsById.set(tool.id, {...tool, panePluginId: catalog.has(panePluginId) ? panePluginId : undefined});
      }
      systemTools.setTools([...systemToolsById.values()]);
      renderApps(registry.apps || [], new Set([...systemToolsById.values()].map(tool => tool.panePluginId)));
      return registry;
    };
    refreshRegistry = async () => {
      await loadMountablePlugins();
      const registry = await loadRegistrations();
      document.dispatchEvent(new Event('workbench:pluginschange'));
      return registry;
    };
    await loadRegistrations();
    docks = installDockBars({
      workspace: {container, pageTemplateStorageKey: 'platplus.page-templates'},
      toolbar: systemMount,
      pageTools: pageMount,
      systemTools,
      onError: error => notices.error(error, '系统工具'),
    });
    const paneAt = event => {
      const leaf = event.target?.closest?.('.wb-bsp-leaf');
      return leaf && container.contains(leaf) ? findLeaf(root, leaf.dataset.leafId) : null;
    };
    const dropAction = event => {
      const drag = currentDrag();
      const trash = event.target.closest?.('[data-system-tool="system.delete"]');
      if (drag?.kind === 'layout') {
        if (!trash) return null;
        const pane = findLeaf(root, drag.id);
        return pane?.pluginId ? {pane, trash, close: true, run: () => closePane(pane.id)} : null;
      }
      const pane = paneAt(event);
      if (!pane) return null;
      const tool = drag?.type === SYSTEM_TOOL_MIME && systemToolsById.get(draggedToolId);
      if (tool && !tool.panePluginId) {
        if (tool.command === 'help') {
          if (!pane.pluginId && catalog.has('system.help')) return {pane, run: () => {
            root = replaceLeaf(root, pane.id, 'system.help', unique());
            save(); paint();
          }};
          const target = helpTarget(event);
          return target && {pane, control: target.element, run: target.run};
        }
        return {pane, close: tool.command === 'delete', run: () => commands[tool.command]({pane})};
      }
      if (event.dataTransfer?.types.includes(PAGE_TEMPLATE_MIME)) {
        return {pane, run: () => {
          const item = pageTemplateById.get(event.dataTransfer.getData(PAGE_TEMPLATE_MIME));
          if (item) applyPageTemplate(item);
        }};
      }
      return null;
    };
    let markedPane, markedTrash, markedControl;
    const clearToolPreview = () => {
      markedPane?.removeAttribute('data-system-drop');
      markedTrash?.classList.remove('is-trash-target');
      markedControl?.removeAttribute('data-help-drop');
      markedPane = markedTrash = markedControl = undefined;
    };
    const previewTool = event => {
      clearToolPreview();
      const action = dropAction(event);
      if (!action) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = action.trash ? 'move' : 'copy';
      if (action.control) {
        markedControl = action.control;
        markedControl.setAttribute('data-help-drop', '');
        return;
      }
      if (action.trash) renderer.preview.restore('close-pane', true);
      markedPane = container.querySelector(`[data-leaf-id="${CSS.escape(action.pane.id)}"]`);
      const blocked = action.close && walkLeaves(root).length <= 1;
      markedPane?.setAttribute('data-system-drop', blocked ? 'blocked' : action.close ? 'close' : 'action');
      markedTrash = action.trash;
      markedTrash?.classList.add('is-trash-target');
    };
    document.addEventListener('dragenter', previewTool, true);
    document.addEventListener('dragover', previewTool, true);
    document.addEventListener('dragleave', event => {
      if (!event.wbTouchDrag && !event.relatedTarget) clearToolPreview();
    }, true);
    const cancelToolDrag = () => { draggedToolId = undefined; clearToolPreview(); };
    document.addEventListener('dragend', cancelToolDrag, true);
    window.addEventListener('blur', cancelToolDrag);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') cancelToolDrag(); }, true);
    document.addEventListener('drop', event => {
      clearToolPreview();
      const action = dropAction(event);
      if (!action) return;
      event.preventDefault(); event.stopPropagation();
      try { Promise.resolve(action.run()).catch(error => notices.error(error, '系统工具')); }
      catch (error) { notices.error(error, '系统工具'); }
    }, true);
    preferred = walkLeaves(initialLayout).find(leaf => leaf.pluginId)?.pluginId ??
      (catalog.has('study.tasks') ? 'study.tasks' : catalog.keys().next().value);
    if (health.profile?.id === 'component-lab-sandbox') {
      const notice = document.createElement('strong');
      notice.textContent = '临时工作区';
      notice.style.color = 'var(--warning)';
      document.querySelector('#page-tools').after(notice);
    }
    if (health.profile?.title) document.title = `PlatPlus · ${health.profile.title}`;
  }
  try {
    const cached=JSON.parse(localStorage.getItem(layoutStorage)||'null');
    root=normalizeLayout(cached);
    if (!validateLayout(root,new Set(catalog.keys())).valid || !walkLeaves(root).length) root=null;
  } catch { root=null; }
  root ||= initial();
  openPlugin=(pluginId, options={})=>{
    if (!catalog.has(pluginId)) return;
    preferred=pluginId;
    const {newInstance = false, ...paneState} = options;
    const leaves=walkLeaves(root);
    const empty=leaves.find(leaf=>!leaf.pluginId);
    const existing=newInstance ? null : leaves.find(leaf=>leaf.pluginId===pluginId);
    if (existing && !empty) {
      activeLeaf=existing;
      states.set(existing.instanceId,{...states.get(existing.instanceId),...paneState});
      container.querySelector(`[data-leaf-id="${CSS.escape(existing.id)}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
      return;
    }
    const instanceId=unique();
    states.set(instanceId,paneState);
    if (empty) { root=replaceLeaf(root,empty.id,pluginId,instanceId); save(); paint(); return; }
    const first=leaves[0];
    root=first?splitLeaf(root,first.id,container.clientWidth<600?'bottom':'right',pluginId,instanceId):createLeaf(pluginId,instanceId);
    save(); paint();
  };
  paint();
  document.querySelector('.app-shell').inert = false;
  document.querySelector('#workbench-loading').hidden = true;
}
start().catch(error => {
  console.error(error);
  document.querySelector('#workbench-loading').textContent = `工作台打开失败：${error.message}`;
});
window.addEventListener('pagehide',()=>{ changeFeed?.dispose();notices?.dispose();for(const item of mounts)item.dispose();appearance?.dispose();paneSizes.dispose();renderer?.dispose();gestureLayer?.dispose(); });
