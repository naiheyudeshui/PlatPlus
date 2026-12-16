import { mountStudyPanel, PASS } from '/platform/web/study/mount.mjs';
import { renderMetricsPanel } from '/platform/web/components/metricsPanel.mjs';

const reads = {
  '/api/metrics': 'metrics.read',
  '/api/metric-definitions': 'metrics.definitions',
  '/api/dashboard': 'metrics.dashboard',
  '/api/metric/preview': 'metrics.preview',
};
const writes = {
  '/api/metric-definition': 'metrics.saveDefinition',
  '/api/metric-definition/delete': 'metrics.deleteDefinition',
  '/api/dashboard': 'metrics.saveDashboard',
};

export function mount(container, context) {
  const mounted = mountStudyPanel(container, context, renderMetricsPanel, {
    api(path, payload) {
      if (path === '/api/metric/preview' || (payload === undefined && reads[path])) {
        return context.call(reads[path], { args: payload, write: false });
      }
      if (writes[path]) {
        const args = path === '/api/dashboard' ? { settings: JSON.stringify(payload) } : payload;
        return context.call(writes[path], { args });
      }
      return PASS;
    },
    extra: { pluginId: 'study.metrics', presentationMode: context.presentation.mode },
  });
  const panel = container.querySelector('.productivity-panel');
  panel.classList.add('wb-plugin-content');
  panel.dataset.ppModule = 'view';
  return mounted;
}
