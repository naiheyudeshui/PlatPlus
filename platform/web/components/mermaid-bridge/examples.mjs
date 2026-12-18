import {bindMermaidDrag, bindMermaidDrop, mermaidFence, mermaidSnapshot} from '../mermaidBridge.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root, {doc, emit, signal}) {
  const diagram = {title: '发布流程', source: 'graph LR\nA[检查] --> B[发布]'};
  const target = doc.createElement('pre');
  target.setAttribute('role', 'status');
  target.style.cssText = 'padding:16px;border:2px dashed var(--border);white-space:pre-wrap;overflow-wrap:anywhere';
  target.textContent = '拖到这里，查看插入正文的 Markdown';
  function receive(copy) {
    if (signal.aborted) return;
    target.textContent = mermaidFence(copy.source).trim();
    emit('receive', copy.title);
  }
  const handle = actionButton(doc, {label: '拖动或点击复制「发布流程」',
    run: () => receive(mermaidSnapshot(diagram).payload)});
  root.append(handle, target);
  const releaseDrag = bindMermaidDrag(handle, diagram);
  const releaseDrop = bindMermaidDrop(target, {receive});
  return {dispose() { releaseDrag(); releaseDrop(); }};
}
