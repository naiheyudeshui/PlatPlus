import {actionButton} from './button/index.mjs';
import {openPluginBundleImport, exportPluginBundle} from './repositoryBundlePanel.mjs';

export function treeExchange(container, context, name) {
  const doc = container.ownerDocument;
  let close;
  return {
    importButton() {
      const label = '导入' + name;
      return actionButton(doc, {label, icon: 'import', run() {
        close?.();
        close = openPluginBundleImport(container, context, label);
      }});
    },
    exportButton(label, options = {}, report) {
      return actionButton(doc, {label, icon: 'export', async run(button) {
        button.disabled = true;
        try { await exportPluginBundle(container, context, options); report('下载已开始'); }
        catch (error) { report(error.message, 'error'); }
        finally { button.disabled = false; }
      }});
    },
    dispose() { close?.(); },
  };
}

export function treeRows(rows, describe) {
  const entries = new Map();
  for (const data of rows) {
    const node = {...describe(data), data, children: []};
    if (entries.has(node.id)) throw new Error('节点编号重复');
    entries.set(node.id, node);
  }
  const roots = [];
  for (const node of entries.values()) {
    const parent = entries.get(node.parent_id);
    if (parent) parent.children.push(node);
    else { node.parent_id = null; roots.push(node); }
  }
  let depth = 0, seen = 0;
  const pending = roots.map(n => [n, 1]);
  while (pending.length) {
    const [node, level] = pending.pop();
    seen++;
    depth = Math.max(depth, level);
    for (const child of node.children) pending.push([child, level + 1]);
  }
  if (seen !== rows.length) throw new Error('节点存在循环引用');
  return {roots, depth};
}

/** One tone, shared by the HTML outline and SVG graph. */
export function toneNode(element, tone) {
  element.style.setProperty('--node-tone', tone);
  element.classList.add('pp-tone');
  const background = element.querySelector('.wb-tree-node-background');
  if (!background) return;
  const svg = tag => element.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
  const gradient = svg('linearGradient');
  gradient.id = element.querySelector('clipPath').id + '-tone';
  gradient.setAttribute('y2', '45%');
  const start = svg('stop'), end = svg('stop');
  end.setAttribute('offset', '85%');
  start.style.stopColor = 'color-mix(in srgb, var(--node-tone) 25%, var(--panel-raised))';
  end.style.stopColor = 'var(--panel-raised)';
  gradient.append(start, end);
  element.querySelector('defs').append(gradient);
  background.style.fill = 'url(#' + gradient.id + ')';
}
