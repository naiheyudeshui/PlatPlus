/** REQ-APP-002: edit local requirements and display the host's evidence references. */
import {renderMarkdown} from '/platform/web/study/studyMarkdown.mjs';
import {createTreeWorkspace} from '/platform/web/treeWorkspace.mjs';
import {exportPluginBundle, openPluginBundleImport} from '/platform/web/components/repositoryBundlePanel.mjs';

const stages = new Map([
  ['OPEN', ['待定', '#b98316']],
  ['DRAFT', ['草案', '#8172c2']],
  ['ACCEPTED', ['已确认', '#258290']],
  ['IN_PROGRESS', ['实施中', '#267bc4']],
  ['IMPLEMENTED', ['待验证', '#6b63ba']],
  ['VERIFIED', ['已验证', '#388454']],
  ['BLOCKED', ['阻塞', '#c05b51']],
  ['DEFERRED', ['暂缓', '#7b8496']],
  ['RESOLVED', ['已答', '#388454']],
  ['CLOSED', ['已回收', '#7b8496']],
]);
function stageFor(node) {
  if (stages.has(node.status)) return node.status;
  const prefix = /^\[([^\]]+)\]/.exec(node.title)?.[1];
  if (prefix === 'DRAFT') return 'DRAFT';
  return [...stages].find(([, [label]]) => label === prefix)?.[0];
}

function requirementTitle(node) {
  const prefix = /^\[[^\]]+\]\s*/.exec(node.title);
  const bare = prefix ? node.title.slice(prefix[0].length) : node.title;
  const stage = stages.get(stageFor(node));
  const title = stage ? `[${stage[0]}] ${bare}` : node.title;
  return bare.startsWith(`${node.req_id} `) ? title : `${node.req_id} ${title}`;
}

export function mount(container, context) {
  const doc = container.ownerDocument;
  const abort = new AbortController();
  const state = context.state || {};
  const build = (tag, text) => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    return element;
  };
  const label = (text, control) => {
    const item = build('label', text + ' ');
    item.append(control);
    return item;
  };
  const listen = (element, event, handle) => element.addEventListener(event, handle, { signal: abort.signal });
  const page = build('section');
  page.className = 'pp-requirements';
  const stylesheet = build('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('./style.css', import.meta.url);
  page.append(stylesheet);
  const heading = build('h2', '需求管理');
  const trees = build('select');
  const treeIntro = build('details');
  const treeBody = build('div');
  treeIntro.append(build('summary', '需求树说明'), treeBody);
  treeIntro.hidden = true;
  const status = build('p');
  status.setAttribute('role', 'status');
  const treeForm = build('form');
  const treeTitle = build('input');
  treeTitle.required = true;
  treeTitle.maxLength = 500;
  treeForm.append(label('树名称', treeTitle), build('button', '创建需求树'));
  const editor = build('form');
  const identifier = build('input');
  identifier.required = true;
  identifier.placeholder = 'REQ-APP-001 或 Q-APP-001';
  identifier.maxLength = 80;
  const parent = build('select');
  const title = build('input');
  title.required = true;
  title.maxLength = 500;
  const body = build('textarea');
  body.rows = 5;
  body.maxLength = 200000;
  const submit = build('button', '保存需求');
  const clear = build('button', '新建需求');
  clear.type = 'button';
  const bodyLabel = label('正文 Markdown', body);
  editor.append(label('需求编号', identifier), label('父需求', parent), label('需求标题', title), bodyLabel, submit);
  const placement = build('form');
  const destination = build('select');
  const move = build('button', '移动需求');
  const remove = build('button', '删除需求');
  remove.type = 'button';
  placement.append(label('移动到', destination), move, remove);
  const selectedStage = build('p');
  selectedStage.className = 'pp-requirement-stage';
  const graphEvidence = build('div');
  graphEvidence.className = 'pp-requirement-graph-evidence';
  const discussion = build('section');
  discussion.setAttribute('aria-label', '讨论记录');
  discussion.hidden = true;
  const history = build('div');
  const rawDiscussion = build('details');
  const rawBody = build('pre');
  rawDiscussion.append(build('summary', '查看正文 Markdown'), rawBody);
  const replyForm = build('form');
  const replyText = build('textarea');
  replyText.rows = 4;
  replyText.required = true;
  replyText.maxLength = 200000;
  const action = build('select');
  const replyButton = build('button', '保存本轮内容');
  replyForm.append(label('讨论操作', action), label('本轮内容', replyText), replyButton);
  discussion.append(history, replyForm, rawDiscussion);
  const list = build('div');
  list.className = 'pp-requirements-tree';
  list.setAttribute('role', 'region');
  list.setAttribute('aria-label', '需求节点');
  const actions = build('div');
  actions.className = 'pp-requirements-actions';
  const importButton = build('button', '导入需求');
  const exportTree = build('button', '导出需求树');
  const exportNode = build('button', '导出所选节点');
  for (const button of [importButton, exportTree, exportNode]) button.type = 'button';
  actions.append(clear, importButton, exportTree, exportNode);
  page.append(heading, label('需求树', trees), treeIntro, treeForm, actions, status, list, selectedStage,
    graphEvidence, editor, placement, discussion);
  container.replaceChildren(page);

  let editing = null;
  let availableNodes = [];
  let changingPlacement = false;
  let generation = 0;
  let session = null;
  let disposeImport;
  const run = async action => {
    status.textContent = '';
    try { await action(); } catch (error) { status.textContent = error.message; }
  };
  const option = (value, name) => {
    const element = build('option', name);
    element.value = value;
    return element;
  };
  function updatePlacement(node) {
    placement.hidden = !node;
    if (!node) return;
    const excluded = new Set([node.req_id]);
    const children = new Map();
    for (const entry of availableNodes) {
      if (!children.has(entry.parent_id)) children.set(entry.parent_id, []);
      children.get(entry.parent_id).push(entry.req_id);
    }
    const pending = [node.req_id];
    while (pending.length) {
      for (const key of children.get(pending.pop()) ?? []) {
        if (!excluded.has(key)) {
          excluded.add(key);
          pending.push(key);
        }
      }
    }
    const isQuestion = node.req_id.startsWith('Q-');
    const options = availableNodes.filter(item => !excluded.has(item.req_id))
      .map(item => option(item.req_id, item.req_id));
    if (!isQuestion) options.unshift(option('', '根级'));
    destination.replaceChildren(...options);
    destination.value = node.parent_id ?? '';
    destination.disabled = changingPlacement;
    move.disabled = changingPlacement || !options.length;
    remove.hidden = isQuestion;
    remove.disabled = changingPlacement || excluded.size > 1 || JSON.parse(node.evidence || '[]').length > 0;
  }
  function select(node = null) {
    editing = node;
    updatePlacement(node);
    identifier.value = node?.req_id ?? '';
    identifier.readOnly = Boolean(node);
    parent.value = node?.parent_id ?? '';
    parent.disabled = Boolean(node);
    title.value = node?.title ?? '';
    body.value = node?.content_md ?? '';
    const rounds = node?.discussion || [];
    clear.hidden = !state.treeId;
    exportTree.disabled = !state.treeId;
    exportNode.disabled = !node;
    selectedStage.hidden = !node;
    selectedStage.textContent = node ? `${node.req_id} · ${stages.get(stageFor(node))?.[0] || '未标注状态'}` : '';
    graphEvidence.replaceChildren(...(node ? [evidenceList(node)].filter(Boolean) : []));
    editor.hidden = !state.treeId || Boolean(rounds.length);
    discussion.hidden = !rounds.length;
    replyText.value = '';
    if (!rounds.length) return;
    rawDiscussion.open = false;
    rawBody.textContent = node.content_md;
    history.replaceChildren();
    for (const round of rounds) {
      history.append(build('h3', `第 ${round.number} 轮`));
      for (const [heading, value] of [['本轮问题', round.question], ['用户回复', round.reply], ['Agent 回复', round.response]]) {
        if (!value) continue;
        const detail = build('div');
        renderMarkdown(value, detail);
        history.append(build('h4', heading), detail);
      }
    }
    const latest = rounds.at(-1);
    replyForm.hidden = node.questionStatus !== 'OPEN';
    const actions = latest.response ? [['next', '开启下一轮'], ['conclusion', '记录已确认结论']]
      : latest.reply ? [['response', '记录 Agent 回复']] : [['reply', '回复或追问']];
    action.replaceChildren(...actions.map(([value, name]) => option(value, name)));
    if (node.discussionConclusion) {
      const outcome = build('div');
      renderMarkdown(node.discussionConclusion, outcome);
      history.append(build('h3', '结论'), outcome);
    }
  }
  function evidenceList(node) {
    const evidence = JSON.parse(node.evidence || '[]');
    if (!evidence.length) return null;
    const sources = build('ul');
    sources.className = 'pp-requirement-evidence';
    sources.setAttribute('aria-label', `${node.req_id} 的来源`);
    for (const ref of evidence) {
      const suffix = { deleted: '（来源已删除）', unavailable: '（来源暂不可用）' }[ref.state] || '';
      const source = build('li', `${ref.title || ref.key}${suffix}`);
      source.title = `${ref.plugin}:${ref.key}`;
      sources.append(source);
    }
    return sources;
  }
  function decorateNode(element, {data: node}) {
    element.dataset.ppModule = 'requirement';
    element.dataset.ppKey = node.req_id;
    const stage = stageFor(node);
    if (!stage) return;
    const [, color] = stages.get(stage);
    element.dataset.requirementStatus = stage;
    element.style.setProperty('--requirement-tone', color);
    const background = element.querySelector('.wb-tree-node-background');
    if (!background) return;
    const svg = tag => doc.createElementNS('http://www.w3.org/2000/svg', tag);
    const gradient = svg('linearGradient');
    gradient.id = element.querySelector('clipPath').id + '-status';
    gradient.setAttribute('x2', '100%');
    gradient.setAttribute('y2', '45%');
    const start = svg('stop'), end = svg('stop');
    end.setAttribute('offset', '85%');
    start.setAttribute('class', 'pp-requirement-gradient-start');
    end.setAttribute('class', 'pp-requirement-gradient-end');
    gradient.append(start, end);
    element.querySelector('defs').append(gradient);
    background.style.fill = `url(#${gradient.id})`;
  }
  function renderTree(previous) {
    session?.dispose();
    const entries = new Map(availableNodes.map(node => [node.req_id, {
      id: node.req_id, parent_id: node.parent_id, title: requirementTitle(node), data: node, children: [],
    }]));
    const roots = [];
    for (const node of entries.values()) {
      const parent = entries.get(node.parent_id);
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    list.hidden = !state.treeId;
    session = createTreeWorkspace(list, {
      roots, renderMarkdown, showRefresh: false, initialMode: previous?.mode || 'outline',
      initialRoot: previous?.root, initialState: {...previous, selectedId: editing?.req_id},
      onSelect: node => { if (node && node.data !== editing) select(node.data); },
      decorateNode, renderOutlineDetail: node => evidenceList(node.data),
    });
  }
  async function refresh() {
    const current = ++generation;
    const { trees: available } = await context.call('tree.list', { write: false });
    if (abort.signal.aborted || current !== generation) return;
    state.treeId = available.some(tree => tree.id === state.treeId) ? state.treeId : available[0]?.id;
    trees.replaceChildren(...available.map(tree => option(tree.id, tree.title)));
    if (state.treeId) trees.value = state.treeId;
    const intro = available.find(tree => tree.id === state.treeId)?.content_md;
    treeIntro.hidden = !intro;
    if (intro) renderMarkdown(intro, treeBody);
    clear.hidden = !state.treeId;
    editor.hidden = !state.treeId || Boolean(editing?.discussion?.length);
    const { nodes } = state.treeId ? await context.call('requirement.list', { args: { tree_id: state.treeId }, write: false }) : { nodes: [] };
    if (abort.signal.aborted || current !== generation) return;
    availableNodes = nodes;
    const previous = parent.value;
    parent.replaceChildren(option('', '根级'), ...nodes.map(node => option(node.req_id, node.req_id)));
    parent.value = nodes.some(node => node.req_id === previous) ? previous : '';
    if (editing && !nodes.some(node => node.req_id === editing.req_id)) select();
    renderTree(session?.getState());
    updatePlacement(editing);
    exportTree.disabled = !state.treeId;
  }
  function changePlacement(action, args) {
    const current = editing;
    changingPlacement = true;
    updatePlacement(current);
    run(async () => {
      const result = await context.call(action, {this: current.req_id, expected: current.revision, args});
      await refresh();
      if (editing === current) select(result.node);
      renderTree(session?.getState());
      status.textContent = result.node ? '位置已更新' : '需求已删除';
    }).finally(() => { changingPlacement = false; updatePlacement(editing); });
  }
  listen(placement, 'submit', event => {
    event.preventDefault();
    if (!editing || destination.value === (editing.parent_id ?? '')) return;
    changePlacement('requirement.move', destination.value ? {parent_id: destination.value} : {});
  });
  listen(remove, 'click', () => {
    if (editing && doc.defaultView.confirm(`删除 ${editing.req_id}「${editing.title}」？`)) {
      changePlacement('requirement.delete', {confirm: true});
    }
  });
  listen(trees, 'change', () => { state.treeId = trees.value; select(); run(refresh); });
  listen(clear, 'click', () => { select(); renderTree(session?.getState()); });
  listen(importButton, 'click', () => {
    disposeImport = openPluginBundleImport(page, context, '导入需求');
  });
  async function download(button, node) {
    button.disabled = true;
    await run(async () => {
      await exportPluginBundle(page, context, {tree: state.treeId, node});
      status.textContent = node ? `已导出 ${node} 及其子节点` : '已导出当前需求树';
    });
    exportTree.disabled = !state.treeId;
    exportNode.disabled = !editing;
  }
  listen(exportTree, 'click', () => void download(exportTree));
  listen(exportNode, 'click', () => { if (editing) void download(exportNode, editing.req_id); });
  listen(replyForm, 'submit', event => {
    event.preventDefault();
    const current = editing;
    if (!current?.discussion?.length) return;
    replyButton.disabled = true;
    run(async () => {
      const {node} = await context.call('discussion.append', {this: current.req_id, expected: current.revision,
        args: {round: current.discussion.at(-1).number, section: action.value, text: replyText.value}});
      await refresh();
      if (editing === current) select(node);
      status.textContent = '讨论已保存';
    }).finally(() => { replyButton.disabled = false; });
  });
  listen(treeForm, 'submit', event => {
    event.preventDefault();
    run(async () => {
      const { tree } = await context.call('tree.create', { args: { title: treeTitle.value } });
      state.treeId = tree.id;
      treeTitle.value = '';
      select();
      await refresh();
    });
  });
  listen(editor, 'submit', event => {
    event.preventDefault();
    submit.disabled = true;
    run(async () => {
      const args = { title: title.value, content_md: body.value };
      const { node } = editing
        ? await context.call('requirement.edit', { this: editing.req_id, expected: editing.revision, args })
        : await context.call('requirement.create', { args: { ...args, req_id: identifier.value.trim(), tree_id: state.treeId,
          ...(parent.value ? { parent_id: parent.value } : {}) } });
      await refresh();
      select(node);
      renderTree(session?.getState());
      status.textContent = '需求已保存';
    }).finally(() => { submit.disabled = false; });
  });
  select();
  run(refresh);
  return { dataChanged() { return run(refresh); }, dispose() { abort.abort(); session?.dispose(); disposeImport?.(); } };
}
