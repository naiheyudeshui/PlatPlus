const api = '/api/repository-bundles';

function downloadBundle(doc, bundle, filename, parent) {
  const {URL, Blob} = doc.defaultView;
  const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2) + '\n'], {type: 'application/json'}));
  const link = doc.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  parent.append(link);
  link.click();
  link.remove();
  doc.defaultView.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportPluginBundle(container, {request, pluginId}, {tree, node} = {}) {
  const params = new URLSearchParams({scope: pluginId});
  if (tree) params.set('tree', tree);
  if (node) params.set('node', node);
  const bundle = await request(`${api}/export?${params}`);
  downloadBundle(container.ownerDocument, bundle, `${node || tree || pluginId}.json`, container);
}

export function openPluginBundleImport(container, context, title) {
  const doc = container.ownerDocument;
  const dialog = doc.createElement('dialog');
  dialog.className = 'wb-plugin-bundle-dialog';
  dialog.setAttribute('aria-label', title);
  const header = doc.createElement('header');
  const heading = doc.createElement('h2');
  heading.textContent = title;
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = '关闭';
  close.addEventListener('click', () => dialog.close());
  header.append(heading, close);
  const content = doc.createElement('div');
  dialog.append(header, content);
  container.append(dialog);
  const mounted = mountRepositoryBundlePanel(content, context, {scope: context.pluginId});
  const dispose = () => { mounted.dispose(); dialog.remove(); };
  dialog.addEventListener('close', dispose, {once: true});
  dialog.showModal();
  return dispose;
}

export function mountRepositoryBundlePanel(container, {request, refreshRegistry, refreshPanes, showHelp}, {scope: pluginScope} = {}) {
  const doc = container.ownerDocument;
  const root = doc.createElement('section');
  root.className = 'wb-repository-bundles';
  root.dataset.ppModule = 'view';
  const stylesheet = doc.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('./repositoryBundlePanel.css', import.meta.url);
  root.append(stylesheet);
  const add = (tag, text, parent = root) => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    return parent.appendChild(element);
  };
  const scopeLabel = add('label', '导出范围');
  const scope = add('select', null, scopeLabel);
  const all = add('option', '需求与导图试点的全部数据', scope);
  all.value = '';
  const refreshTrees = add('button', '刷新需求树列表');
  const exportNotice = add('p');
  exportNotice.setAttribute('role', 'status');
  const download = add('button', '导出 JSON');
  const fileLabel = add('label', '选择要导入的 JSON 文件');
  const file = add('input', '', fileLabel);
  file.type = 'file';
  file.accept = '.json,application/json';
  const configLabel = add('label', '同时应用包内的导图拖放连接设置');
  const config = doc.createElement('input');
  config.type = 'checkbox';
  configLabel.prepend(config);
  const actions = add('div');
  actions.className = 'wb-repository-bundle-actions';
  const previewButton = add('button', '预览合并', actions);
  const mergeButton = add('button', '确认合并', actions);
  const helpButton = add('button', '帮助', actions);
  for (const button of [download, refreshTrees, previewButton, mergeButton, helpButton]) button.type = 'button';
  helpButton.addEventListener('click', () => showHelp?.('view'));
  if (pluginScope) {
    for (const element of [scopeLabel, refreshTrees, exportNotice, download, configLabel, helpButton]) element.remove();
  }
  const status = add('p');
  status.setAttribute('role', 'status');
  const details = add('div');
  const comparison = add('div');
  container.replaceChildren(root);

  let pending = null;
  let busy = false;
  let disposed = false;
  let loadingTrees = false;
  let choices = emptyChoices();

  function emptyChoices() {
    return {nodes: Object.create(null), connections: Object.create(null)};
  }

  function updateButtons() {
    download.disabled = file.disabled = config.disabled = busy;
    scope.disabled = busy;
    refreshTrees.disabled = loadingTrees;
    previewButton.disabled = busy || !file.files.length;
    mergeButton.disabled = busy || !pending;
  }

  async function loadTrees() {
    if (loadingTrees) return;
    loadingTrees = true;
    updateButtons();
    try {
      const {trees, truncated} = await request(`${api}/export-options`);
      if (disposed) return;
      const previous = scope.value;
      scope.replaceChildren(all);
      for (const tree of trees) {
        const option = add('option', `${tree.title} · ${tree.id}`, scope);
        option.value = tree.id;
      }
      if (trees.some(tree => tree.id === previous)) scope.value = previous;
      else if (previous) exportNotice.textContent = '原先选中的需求树已不可用。请重新选择导出范围。';
      if (truncated) exportNotice.textContent = '列表只显示前 5000 棵需求树。';
    } catch (error) {
      if (!disposed) exportNotice.textContent = error.message;
    } finally {
      loadingTrees = false;
      if (!disposed) updateButtons();
    }
  }

  function invalidate() {
    pending = null;
    choices = emptyChoices();
    details.replaceChildren();
    comparison.replaceChildren();
    status.textContent = '';
    updateButtons();
  }

  async function run(action) {
    busy = true;
    updateButtons();
    try { await action(); }
    catch (error) { if (!disposed) status.textContent = error.message; }
    finally {
      busy = false;
      if (!disposed) updateButtons();
    }
  }

  function compare(item, group, key, disabled) {
    const field = add('fieldset', null, comparison);
    add('legend', key, field);
    const versions = add('div', null, field);
    versions.className = 'wb-bundle-versions';
    for (const [label, value] of [['本地版本', item.local], ['包内版本', item.incoming]]) {
      const side = add('section', null, versions);
      add('strong', label, side);
      if (group === 'nodes') {
        add('p', value.title, side);
        add('small', `需求树 ${value.tree_id} · 父节点 ${value.parent_id || '根级'}`, side);
        add('pre', value.content_md || '空正文', side);
      } else if (value) {
        add('p', value.enabled ? '启用' : '停用', side);
        add('pre', JSON.stringify(value.definition, null, 2), side);
      } else {
        add('p', '本地没有这条规则', side);
      }
    }
    if (item.reason) add('p', item.reason, field);
    const select = add('select', null, field);
    select.setAttribute('aria-label', `${key} 选择保留的版本`);
    for (const [value, text] of [
      ...(group === 'nodes' ? [['', '请选择']] : []),
      ['local', '保留本地'], ['incoming', '采用包内'],
    ]) {
      const option = add('option', text, select);
      option.value = value;
      option.disabled = value === 'incoming' && disabled;
    }
    select.value = item.choice || '';
    select.addEventListener('change', () => {
      if (select.value) choices[group][key] = select.value;
      else delete choices[group][key];
      pending = null;
      status.textContent = '选择已更新，请重新预览。';
      updateButtons();
    });
  }

  function show(plan) {
    details.replaceChildren();
    comparison.replaceChildren();
    const {insert, unchanged, references} = plan.counts;
    add('p', `新增 ${insert} 条记录，已有 ${unchanged} 条相同记录，附带 ${references} 条引用。`, details);
    const {currentEnabled, incomingEnabled, apply} = plan.configuration;
    const state = enabled => enabled ? '开启' : '关闭';
    if (!pluginScope) add('p', `拖放连接：当前${state(currentEnabled)}，包内${state(incomingEnabled)}。${apply ? '合并时应用包内设置。' : '合并时保留当前设置。'}`, details);
    if (plan.conflicts.length) {
      add('p', `有 ${plan.conflicts.length} 项冲突。`, details);
      const list = add('ul', '', details);
      for (const conflict of plan.conflicts) add('li', `${conflict.unit} · ${conflict.key} · ${conflict.reason}`, list);
    }
    if (plan.replacementCount) add('p', `将替换 ${plan.replacementCount} 个需求节点。`, details);
    const nodes = plan.nodeConflicts || [];
    const rules = (plan.connections || []).filter(item => item.different);
    if (nodes.length) add('h3', `需求节点冲突（${nodes.length}）`, comparison);
    for (const node of nodes) compare(node, 'nodes', node.key, false);
    if (rules.length) add('h3', `连接设置差异（${rules.length}）`, comparison);
    for (const rule of rules) {
      if (config.checked && rule.id === 'mindmap>requirements') continue;
      compare(rule, 'connections', rule.id, Boolean(rule.reason));
    }
    if (plan.warnings?.length) add('p', `宿主记录了 ${plan.warnings.length} 项触发器访问提示。`, details);
  }

  file.addEventListener('change', invalidate);
  config.addEventListener('change', invalidate);
  refreshTrees.addEventListener('click', () => void loadTrees());
  download.addEventListener('click', () => run(async () => {
    const tree = scope.value;
    exportNotice.textContent = '正在导出…';
    let bundle;
    try {
      bundle = await request(`${api}/export${tree ? '?' + new URLSearchParams({tree}) : ''}`);
    } catch (error) {
      if (!disposed) exportNotice.textContent = error.message;
      return;
    }
    if (disposed) return;
    downloadBundle(doc, bundle, 'platplus-repository-bundle.json', root);
    exportNotice.textContent = tree
      ? `已导出所选需求树，包含 ${bundle.plugins['study.requirements'].nodes.length} 个需求节点，附带 ${bundle.references.length} 条证据关联。`
      : '仓库数据包已导出。';
  }));
  previewButton.addEventListener('click', () => run(async () => {
    const selected = file.files[0];
    if (!selected) return;
    pending = null;
    details.replaceChildren();
    status.textContent = '正在检查导入文件…';
    let bundle;
    try { bundle = JSON.parse(await selected.text()); }
    catch { throw new Error('文件内容需要是有效的 JSON。'); }
    if (disposed) return;
    const payload = {bundle, applyConfiguration: config.checked, choices, ...(pluginScope ? {scope: pluginScope} : {})};
    const plan = await request(`${api}/preview`, payload);
    if (disposed) return;
    show(plan);
    if (!plan.conflicts.length && plan.previewToken) {
      pending = {...payload, previewToken: plan.previewToken, requestId: doc.defaultView.crypto.randomUUID()};
    }
    status.textContent = pending ? '预览完成，可以确认合并。' : '请先处理冲突，再重新预览。';
  }));
  mergeButton.addEventListener('click', () => run(async () => {
    if (!pending) return;
    status.textContent = '正在合并…';
    const result = await request(`${api}/import`, pending);
    if (disposed) return;
    pending = null;
    show(result);
    status.textContent = result.applied ? '合并完成。' : '请根据预览重新确认。';
    if (result.applied) {
      refreshPanes?.(['study.mindmap', 'study.requirements']);
      if (!pluginScope) void loadTrees();
      if (result.configuration.apply || result.connections?.some(rule => rule.choice === 'incoming')) {
        await refreshRegistry?.();
      }
      choices = emptyChoices();
    }
  }));
  updateButtons();
  if (!pluginScope) void loadTrees();
  return {refresh: loadTrees, dispose() { disposed = true; root.remove(); }};
}
