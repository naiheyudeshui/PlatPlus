import {renderMetricsPanel} from '../metricsPanel.mjs';
import {createRequestId} from '../../requestId.mjs';

function sampleValue(sql) {
  const match = /^\s*select\s+(-?\d{1,9}(?:\.\d{1,4})?)\s*;?\s*$/i.exec(sql);
  if (!match) throw new Error('试用时请填写 SELECT 12 这样的数字示例。');
  return Number(match[1]);
}

function memoryMetrics(emit) {
  const defaults = [
    {id:'open', label:'待讨论', sql:'SELECT 6', system:true},
    {id:'active', label:'实施中', sql:'SELECT 4', system:true},
    {id:'done', label:'已完成', sql:'SELECT 18', system:true},
  ];
  let definitions = [...defaults];
  let dashboard = {enabled_metrics:defaults.map(item => item.id), custom_metrics:[],
    metric_labels:{}, builtin_metric_sql:{}};
  async function api(path) {
    switch (path) {
      case '/api/metric-definitions': return {definitions};
      case '/api/dashboard': return structuredClone(dashboard);
      case '/api/metrics': return Object.fromEntries([
        ...definitions.map(item => [item.id, sampleValue(item.sql)]),
        ...dashboard.custom_metrics.map(item => ['custom_' + item.id, sampleValue(item.sql)]),
      ]);
      default: throw new Error('示例只提供指标数据');
    }
  }
  async function postApi(path, item) {
    switch (path) {
      case '/api/metric/preview': {
        const value = sampleValue(item.sql);
        emit('preview', value);
        return {value};
      }
      case '/api/dashboard':
        dashboard = structuredClone(item);
        emit('save', [...dashboard.enabled_metrics, ...dashboard.custom_metrics.map(row => row.id)]);
        return structuredClone(dashboard);
      case '/api/metric-definition': {
        sampleValue(item.sql);
        const index = definitions.findIndex(row => row.id === item.id);
        if (index < 0) definitions.push({...item});
        else definitions[index] = {...definitions[index], ...item};
        return {definitions};
      }
      case '/api/metric-definition/delete': {
        const initial = defaults.find(row => row.id === item.id);
        definitions = definitions.filter(row => row.id !== item.id);
        if (initial) definitions.push(initial);
        dashboard.enabled_metrics = dashboard.enabled_metrics.filter(id => id !== item.id);
        delete dashboard.metric_labels[item.id];
        delete dashboard.builtin_metric_sql[item.id];
        emit('remove', item.id);
        return {definitions, dashboard:structuredClone(dashboard)};
      }
      default: throw new Error('示例只允许修改当前演示');
    }
  }
  return {api, postApi};
}

export function mount(root, {doc, emit, signal}) {
  const panel = doc.createElement('div');
  panel.className = 'wb-plugin-content';
  panel.style.height = '260px';
  root.append(panel);
  const pluginId = 'official.component-lab', instanceId = createRequestId();
  renderMetricsPanel(panel, {...memoryMetrics(emit), pluginId, instanceId}).catch(error => {
    if (!signal.aborted) panel.textContent = error.message;
  });
  return {dispose() {
    panel.dispose?.();
    panel.remove();
    // The real settings toggle remembers its pane. Discard only this sample's flag.
    try { doc.defaultView.localStorage.removeItem('wb.metrics.settings:' + pluginId + ':' + instanceId); }
    catch { /* Storage may be disabled. */ }
  }};
}
