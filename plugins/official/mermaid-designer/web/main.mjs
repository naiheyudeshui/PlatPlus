import {renderMermaidDesigner} from './mermaidDesigner.mjs';
import {createMermaidStore} from './mermaidStore.mjs';
import {createFileAssets} from '/platform/web/fileAssets.mjs';

export function mount(panel, context = {}) {
  const files = createFileAssets({pane: context});
  return renderMermaidDesigner(panel, {...context, mermaidStore: context.mermaidStore ?? createMermaidStore(files)});
}
