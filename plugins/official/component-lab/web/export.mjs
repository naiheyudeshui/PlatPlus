import {checkDesign} from '/platform/web/designRuntime.mjs';

const entrySource = `// Generated. Keep custom logic in connect.mjs when regenerating.
import {componentCatalog, mountComponent} from '/platform/web/components/catalog.mjs';
import {mountDesign} from '/platform/web/designRuntime.mjs';
import {connect} from './connect.mjs';
import {design} from './layout.mjs';

export function mount(container, context) {
  return mountDesign(container, design, {
    catalog: componentCatalog, mountComponent,
    connect: block => connect(block, context, container),
  });
}
`;
const connector = `// 手写接入点。再次生成时请保留此文件。
export function connect(block, context, container) {
  return {
    emit(name, value) {
      container.dispatchEvent(new CustomEvent('design-event', {
        detail: {key: block.key, name, value}, bubbles: true,
      }));
    },
    // 先在清单中声明自己的只读业务函数，再接入搜索，例如
    // getOptions: async keyword => {
    //   const {items} = await context.call('project.list', {args: {search: keyword}, write: false});
    //   return items.map(row => ({id: row.id, label: row.title, description: row.path}));
    // },
  };
}
`;
export function pluginFiles(design, catalog) {
  checkDesign(design, catalog);
  if (!design.blocks.length) throw new Error('请先添加一个组件');
  const {id, name} = design;
  if (/^(official|system|study)\./.test(id)) throw new Error('自定义插件请使用自己的编号前缀，例如 demo.project');
  const folder = id.replace(/[.-]+/g, '-').replace(/-$/, '');
  const json = value => JSON.stringify(value, null, 2) + '\n';
  return Object.fromEntries(Object.entries({
    'plugin.json': json({format: 'platplus/2', id, version: '1.0.0', views: [{name: 'default'}]}),
    'web/main.mjs': entrySource,
    'web/layout.mjs': 'export const design = JSON.parse(' + JSON.stringify(json(design)) + ');\n',
    'web/connect.mjs': connector,
    'design.json': json(design),
    'locales/zh-CN.json': json({'plugin.name': name, 'plugin.description': '使用公共组件生成的界面示例'}),
    'assets/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 4h18v16H3zM3 9h18M9 9v11"/></svg>\n',
    'docs/help.md': '# 界面示例\n\n从全部应用打开插件，直接试用组件。当前使用演示内容。\n',
    'README.md': '# 安装界面插件\n\n1. 在生成此界面的 PlatPlus 版本中，将压缩包解压到 plugins/，确认能找到 plugins/' + folder + '/plugin.json。若已有同名目录，先备份自己的改动。\n2. 打开 examples/repo-workbench/app.json 或 examples/learning-workbench/app.json。在根对象中添加 "extraPlugins": ["' + folder + '"]，与原 plugins 字段并列，用逗号分隔。已有 extraPlugins 时将目录名追加到数组。\n3. 重启对应的工作台，从「全部应用」打开插件。\n\n业务回调放在 web/connect.mjs。组件事件通过 design-event 发出。再次导出时仅替换 web/layout.mjs 和 design.json，保留手写逻辑、清单和资源。\n',
  }).map(([path, text]) => [folder + '/' + path, text]));
}

// Uncompressed ZIP with UTF-8 names. Generated files are small text assets.
function record(...values) {
  const bytes = new Uint8Array(values.reduce((n, [size]) => n + size, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [size, value] of values) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += size;
  }
  return bytes;
}
function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
export function zipPlugin(files) {
  const encoder = new TextEncoder();
  const data = [], directory = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = encoder.encode(path), body = encoder.encode(text);
    const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc32(body)],
      [4, body.length], [4, body.length], [2, name.length], [2, 0]];
    const header = record([4, 0x04034b50], ...common);
    data.push(header, name, body);
    directory.push(record([4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name);
    offset += header.length + name.length + body.length;
  }
  const count = directory.length / 2;
  return new Blob([...data, ...directory, record([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count],
    [4, directory.reduce((length, bytes) => length + bytes.length, 0)], [4, offset], [2, 0])], {type: 'application/zip'});
}
