import {renderUniversalVisualizerPanel} from '../universalVisualizerPanel.mjs';
import {createChoiceDropdown} from '../dropdown/index.mjs';
import {createRequestId} from '../../requestId.mjs';

const examples = [
  ['进度.csv', '项目,阶段,数量\n需求管理,待讨论,6\n公共组件,实施中,4\n使用手册,已完成,18'],
  ['验收.md', '# 组件验收\n- 缩小窗格，检查按钮是否可见\n- 切到暗色，检查文字是否清晰'],
  ['项目.json', '{"name":"公共组件","status":"实施中","items":["搜索框","下拉菜单"]}'],
];

export function mount(root, {doc, emit, signal}) {
  const panel = doc.createElement('div');
  panel.style.height = '270px';
  let current, preview;
  function remember(file) {
    if (!/\.(md|markdown|csv|json|txt)$/i.test(file.name) || file.size > 256 * 1024)
      throw new Error('请试用 256 KB 以内的 CSV、Markdown、JSON 或 TXT 文件。');
    current = {file, assetId:createRequestId()};
    return {assetId:current.assetId, name:file.name, mediaType:'text/plain'};
  }
  const fileAssets = {
    async status() { return {ready:true}; },
    async upload(file) { return {asset:remember(file)}; },
    async metadata(assetId) {
      if (assetId !== current?.assetId) throw new Error('请重新选择示例文件');
      return {assetId, name:current.file.name, mediaType:'text/plain'};
    },
    async readContent(assetId) {
      // The sample reference cannot be transferred to real workspace plugins.
      panel.querySelector('.wb-universal-current')?.remove();
      const bytes = await current.file.arrayBuffer();
      if (!signal.aborted && assetId === current?.assetId) emit('preview', current.file.name.split('.').pop());
      return bytes;
    },
  };
  const transferBus = {
    register(key, types, handlers) {
      preview = handlers['workbench.file/ref'];
      return () => { preview = null; };
    },
  };
  function select(value) {
    const [name, text] = examples[Number(value)];
    preview(remember(new doc.defaultView.File([text], name))).catch(error => {
      if (!signal.aborted) panel.querySelector('.wb-universal-status').textContent = error.message;
    });
  }
  const picker = createChoiceDropdown({document:doc, label:'选择示例文件', value:'0',
    options:examples.map(([name], i) => ({value:String(i), label:name})), onChange:select});
  root.append(picker.element, panel);
  renderUniversalVisualizerPanel(panel, {transferBus, fileAssets, pluginId:'official.component-lab', instanceId:createRequestId()});
  panel.querySelector('input[type=file]').accept = '.csv,.md,.markdown,.json,.txt';
  select('0');
  return {dispose() {
    picker.dispose();
    panel.dispose();
    current = null;
    panel.remove();
    picker.element.remove();
  }};
}
