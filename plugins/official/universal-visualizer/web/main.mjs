import { createFileAssets } from '/platform/web/fileAssets.mjs';
import { renderUniversalVisualizerPanel } from '/platform/web/components/universalVisualizerPanel.mjs';

export function mount(container, context) {
  const panel = container.ownerDocument.createElement('div');
  panel.className = 'productivity-panel';
  container.append(panel);
  const fileAssets = createFileAssets({pane: context});
  renderUniversalVisualizerPanel(panel, {...context, fileAssets});
  return {
    updatePresentation() {},
    dispose() {
      panel.dispose?.();
      panel.remove();
    },
  };
}
