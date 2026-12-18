import {openMermaidViewer} from '../mermaidViewer.mjs';
import {renderMermaidSvg} from '../mermaidRenderer.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root, {doc, emit}) {
  const diagram = renderMermaidSvg(doc, 'graph LR\nA[需求] --> B[实现] --> C[验收]');
  diagram.style.width = '100%';
  // The viewer clones the SVG outside the original Markdown style scope.
  for (const node of diagram.querySelectorAll('.study-mermaid-node')) {
    node.style.fill = 'var(--accent-soft, transparent)';
    node.style.stroke = 'var(--accent, currentColor)';
  }
  for (const edge of diagram.querySelectorAll('.study-mermaid-edge')) {
    edge.style.stroke = 'currentColor';
    edge.style.fill = 'none';
  }
  for (const label of diagram.querySelectorAll('text')) label.style.fill = 'currentColor';
  let close;
  root.append(diagram, actionButton(doc, {label: '放大查看', run() {
    close?.();
    close = openMermaidViewer(root);
    emit('open');
  }}));
  return {dispose() { close?.(); }};
}
