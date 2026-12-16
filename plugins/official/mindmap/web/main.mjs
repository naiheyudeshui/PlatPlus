/**
 * study.mindmap pane: the study tree workspace over this plugin's nodes (ADR 0016).
 *
 * The workspace reads one map (all active nodes) and edits through node.* functions; a node
 * dragged from the outline to a timer becomes its subject, a task dropped on a node is
 * attached to it and both sides show the reference. Cards belong to study.review and are
 * not shown here. Saved map queries, copy and paste and edit history come later.
 */
import { PASS, mountStudyPanel } from '/platform/web/study/mount.mjs';
import { renderNodeTreePanel } from '/platform/web/study/studyTreeWorkspace.mjs';
import { exportPluginBundle, openPluginBundleImport } from '/platform/web/components/repositoryBundlePanel.mjs';

export const MAP_ID = 'study.mindmap.default';
const MAP = { id: MAP_ID, plugin_id: 'study.mindmap', module_id: 'trees', name: '知识导图', sql: '', parameters: {},
              settings: {}, revision: 1, contract_version: 'tree-nodes/v1', builtin: true };

/** Tasks attached to a node (the host's reference view), as one line of text. */
export function linkedTasks(node) {
  let refs = node.tasks;
  if (typeof refs === 'string') { try { refs = JSON.parse(refs); } catch { refs = []; } }
  return (Array.isArray(refs) ? refs : []).map(ref => ref.state === 'deleted' ? `${ref.title || ref.key}（来源已删除）`
    : ref.state === 'unavailable' ? `${ref.key}（暂不可用）` : `${ref.title}${ref.status === 'completed' ? '（已完成）' : ''}`).join('、');
}

/** A node row as the tree-nodes/v1 row the study tree draws. */
export function treeRow(node) {
  const { tasks, ...rest } = node;
  return { ...rest, node_id: node.id, answer_md: node.content_md, source_type: 'node', source_id: null,
           owner_node_id: null, card_id: null, linked_tasks: linkedTasks(node) };
}

/** Nodes (parents first) as the tree result the study tree workspace reads. */
export function treeResult(nodes) {
  const rows = nodes.map(treeRow);
  const byId = new Map(rows.map(row => [row.node_id, { ...row, id: row.node_id, data: row, children: [], detail_1: row.content_md,
                                                        detail_2: row.linked_tasks }]));
  const roots = [];
  let depth = 0;
  for (const node of byId.values()) {
    const parent = node.parent_id && byId.get(node.parent_id);
    if (parent) parent.children.push(node);
    else { node.parent_id = null; roots.push(node); }
  }
  const walk = (list, level) => { for (const node of list) { depth = Math.max(depth, level); walk(node.children, level + 1); } };
  walk(roots, 1);
  return {
    columns: ['node_id', 'parent_id', 'title', 'content_md', 'answer_md', 'source_type', 'sort_order', 'status', 'item_type',
              'linked_tasks', 'detail_1', 'detail_2'],
    rows: rows.map(row => ({ ...row, detail_1: row.content_md, detail_2: row.linked_tasks })), roots, node_count: rows.length,
    detail_fields: [{ column: 'content_md', label: '节点内容', format: 'markdown' }, { column: 'linked_tasks', label: '关联任务', format: 'text' }],
    truncated: false,
    validation: { valid: true, kind: !roots.length ? 'empty' : roots.length === 1 ? 'tree' : 'forest', root_count: roots.length, max_depth: depth, warnings: [] },
    editing: { provider: 'study-knowledge/v1' }, scopes: [],
  };
}

export function mindmapApi(call) {
  const list = async () => (await call('node.list', { args: {}, write: false })).nodes;
  const read = async id => {
    const node = (await list()).find(item => item.id === id);
    if (!node) throw new Error('节点不存在、已停用或不属于可编辑知识库');
    return { node: treeRow(node), version: node.updated_at };
  };
  async function save(payload) {
    const id = payload.node_id;
    const fresh = async created => ({ ...(await read(created)) });
    switch (payload.operation) {
      case 'content': {
        const args = { content_md: payload.content_md ?? '' };
        if (payload.title) args.title = payload.title;
        await call('node.edit', { this: id, args, expected: payload.version });
        return fresh(id);
      }
      case 'child':
      case 'sibling': {
        const created = await call('node.create', { args: { title: payload.title, content_md: payload.content_md || '',
          ...(payload.operation === 'child' ? { parent_id: id } : { after_id: id }) } });
        return fresh(created.node.id);
      }
      case 'move':
        await call('node.move', { this: id, args: { anchor_id: payload.target_node_id, zone: 'inside' }, expected: payload.version });
        return fresh(id);
      case 'reorder':
        await call('node.move', { this: id, args: { anchor_id: payload.target_node_id, zone: payload.position }, expected: payload.version });
        return fresh(id);
      case 'delete':
        await call('node.delete', { this: id, args: { mode: payload.delete_mode }, expected: payload.version });
        return { node: { node_id: id, deleted: true } };
      default:
        throw new Error('导图暂不支持撤销、重做和粘贴');
    }
  }
  return async (path, payload) => {
    const url = new URL(path, 'http://pane');
    switch (url.pathname) {
      case '/api/plugin/configs': return { configs: [MAP], moduleOrder: { persisted: true, order: [MAP_ID] } };
      case '/api/study/tree': return treeResult(await list());
      case '/api/study/knowledge/read': return read(payload.node_id);
      case '/api/study/knowledge/save': return save(payload);
      case '/api/plugin/config/lease':
      case '/api/plugin/config/order': return { ok: true };
      case '/api/study/tree-insights': return { insights: {} };
      case '/api/study/time': throw new Error('请把节点拖到番茄钟或秒表上开始计时');
      default: return PASS;
    }
  };
}

export function mount(container, context) {
  const doc = container.ownerDocument;
  let disposeImport;
  const exchangeActions = () => {
    const actions = doc.createElement('div');
    actions.className = 'wb-repository-bundle-actions';
    const importButton = doc.createElement('button');
    importButton.type = 'button';
    importButton.textContent = '导入导图';
    importButton.addEventListener('click', () => {
      disposeImport = openPluginBundleImport(container, context, '导入导图');
    });
    const download = doc.createElement('button');
    download.type = 'button';
    download.textContent = '导出导图';
    download.addEventListener('click', async () => {
      download.disabled = true;
      status.textContent = '';
      try {
        await exportPluginBundle(container, context);
        status.textContent = '已导出知识导图';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        download.disabled = false;
      }
    });
    const status = doc.createElement('span');
    status.setAttribute('role', 'status');
    actions.append(importButton, download, status);
    return actions;
  };
  const mounted = mountStudyPanel(container, context, renderNodeTreePanel, {
    api: mindmapApi(context.call),
    extra: {exchangeActions},
  });
  // Outline rows are HTML drag sources for drops on other panes (timers); the graph keeps its own pointer moves.
  const mark = () => {
    for (const row of container.querySelectorAll('button[data-node-id]:not([draggable="true"])')) {
      if (row.closest('.wb-tree-radial-menu')) continue;
      row.draggable = true;
      row.dataset.ppModule = 'nodeCard';
      row.dataset.ppKey = row.dataset.nodeId;
    }
  };
  const observer = new doc.defaultView.MutationObserver(mark);
  observer.observe(container, { childList: true, subtree: true });
  const dragstart = event => {
    const row = event.target.closest?.('button[data-node-id]');
    if (row) context.gestures?.start(event, row.textContent.trim().slice(0, 40));
  };
  container.addEventListener('dragstart', dragstart);
  mark();
  return { ...mounted, dispose() { disposeImport?.(); observer.disconnect(); container.removeEventListener('dragstart', dragstart); mounted.dispose(); } };
}
