import {createUiIcon} from '/platform/web/icons.mjs';
import {deriveThemeTokens} from '/platform/web/systemTools/themeService.mjs';
import {createSearchBox} from '/platform/web/components/search-box/index.mjs';
import {componentInventory} from './componentInventory.mjs';

export const title = entry => entry.name?.['zh-CN'] || entry.name?.zh || entry.id;
export const description = entry => entry.description?.['zh-CN'] || entry.description?.zh || '';
const icons = {
  'wb.button':'plus', 'wb.search-box':'search', 'wb.toolbar':'layouts', 'wb.dropdown':'contents',
  'wb.tree-workspace':'tree', 'wb.relation-badge':'link', 'wb.mode-capsule':'split-columns',
  'wb.plan-card-list':'app', 'wb.dialog':'document', 'wb.action-menu':'settings',
  'wb.drag-feedback':'target', 'wb.table-surface':'table',
  'wb.article-print':'print', 'wb.article-search':'search', 'wb.document-workspace':'document',
  'wb.drag-grip':'target', 'wb.editor-expansion':'expand-edit', 'wb.expandable-toolbar':'toolbox',
  'wb.mermaid-bridge':'diagram', 'wb.mermaid-renderer':'flowchart', 'wb.mermaid-store':'save',
  'wb.mermaid-viewer':'zoom-in', 'wb.metrics-panel':'metrics', 'wb.repository-bundle':'package',
  'wb.responsive-action-group':'collapse', 'wb.sortable-list':'numbering', 'wb.table-catalog':'catalog',
  'wb.universal-visualizer':'chart',
};
const groups = {ui:'界面', interaction:'交互', visualization:'可视化', platform:'平台', diagnostic:'诊断', adapter:'适配'};

export function controls(doc) {
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icon = name => createUiIcon(doc, name);
  const button = (label, handler, glyph, compact = false) => {
    const b = el('button', 'lab-button');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    if (glyph) b.append(icon(glyph));
    if (!compact) b.append(el('span', '', label));
    b.addEventListener('click', handler);
    return b;
  };
  const select = (label, entries, value, change) => {
    const field = el('select', 'lab-select');
    field.setAttribute('aria-label', label);
    for (const [key, text] of entries) {
      const option = el('option', '', text);
      option.value = key;
      field.append(option);
    }
    field.value = value;
    field.addEventListener('change', () => change(field.value));
    return field;
  };
  const property = (name, field, value, change) => {
    const label = el('label', 'lab-property');
    const key = field.title || name;
    label.append(el('span', '', key));
    const input = el('input');
    if (field.enum) {
      label.append(select(key, field.enum.map(item => [item, item]), value, next =>
        change(field.enum.find(item => String(item) === next))));
    } else {
      input.setAttribute('aria-label', key);
      if (field.type === 'boolean') {
        input.type = 'checkbox';
        input.checked = value;
      } else {
        input.type = field.type === 'number' ? 'number' : 'text';
        input.value = value ?? '';
        input.maxLength = 500;
        if (field.minimum != null) input.min = field.minimum;
        if (field.maximum != null) input.max = field.maximum;
      }
      const read = () => input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
      input.addEventListener('input', event => {
        if (event.isComposing || (input.type === 'number' && !Number.isFinite(read()))) return;
        if (input.validity.valid) change(read());
      });
      input.addEventListener('change', () => input.reportValidity());
      label.append(input);
    }
    return label;
  };
  const options = (target, entry, props, update) => {
    for (const [key, field] of Object.entries(entry.properties ?? {})) {
      target.append(property(key, field, props[key] ?? field.default, value => update(key, value)));
    }
  };
  const catalog = ({onSelect, onDrag, onEnd, design = false}) => {
    const entries = componentInventory.filter(entry => !design || entry.designable);
    const menu = el('aside', 'lab-catalog');
    const results = el('div', 'lab-list');
    const search = createSearchBox({
      document: doc, placeholder: '搜索组件', onInput: render,
      getResults: () => results.querySelectorAll('button'),
      onEscape: () => { search.setValue(''); render(); },
    });
    const heading = el('div', 'lab-section-title', design ? '可拖入组件' : '组件目录');
    const count = el('span', 'lab-count');
    heading.append(count);
    menu.append(heading, search.element, results);
    let selected;
    function mark(id) {
      selected = id;
      for (const row of results.querySelectorAll('button')) row.setAttribute('aria-pressed', String(row.dataset.component === id));
    }
    function render(query = '') {
      const matches = entries.filter(item => [item.id, title(item), description(item), ...(item.consumers || [])]
        .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
      count.textContent = matches.length;
      results.replaceChildren();
      if (!matches.length) results.append(el('p', 'lab-muted', '没有匹配的组件'));
      for (const item of matches) {
        const row = button(title(item), () => onSelect(item), icons[item.id] || 'app');
        row.className = 'lab-item lab-button';
        row.dataset.component = item.id;
        row.setAttribute('aria-pressed', String(selected === item.id));
        row.append(el('small', '', !item.demo ? '待整理' : groups[item.kind] || item.kind));
        row.title = description(item);
        if (onDrag) {
          row.draggable = true;
          row.addEventListener('dragstart', event => onDrag(event, {id: item.id}));
          row.addEventListener('dragend', onEnd);
          row.title = '拖入画布，或点击添加 ' + title(item);
        }
        results.append(row);
      }
    }
    render();
    return {element: menu, mark, dispose: search.dispose};
  };
  const viewport = (pane, target) => {
    const options = el('div', 'lab-actions');
    const color = el('input', 'lab-color');
    color.type = 'color'; color.value = '#274b73'; color.hidden = true;
    color.setAttribute('aria-label', '预览背景色');
    let previous = [];
    function paint(key) {
      color.hidden = key !== 'custom';
      for (const name of previous) pane.style.removeProperty(name);
      pane.dataset.palette = key;
      if (key === 'host') return;
      const custom = key === 'custom';
      const light = custom ? parseInt(color.value.slice(3, 5), 16) >= 140 : key !== 'dark';
      const tokens = deriveThemeTokens({mode: light ? 'light' : 'dark', style: key === 'soft' ? 'neumorphic' : 'office',
        ...(custom ? {page: color.value, panel: color.value, paletteMode: 'custom'} : {})});
      previous = Object.keys(tokens);
      for (const [name, value] of Object.entries(tokens)) pane.style.setProperty(name, value);
    }
    color.addEventListener('input', () => paint('custom'));
    options.append(select('预览主题', [['host','跟随主题'],['light','浅色办公'],['dark','深色办公'],['soft','新拟物'],
      ['custom','自定义底色'],['contrast','高对比度']], 'host', paint), color,
      select('预览宽度', [['auto','自适应'],['360','360 px'],['580','580 px'],['980','980 px']], 'auto',
        width => target.style.width = width === 'auto' ? '100%' : width + 'px'),
      select('预览缩放', [75,100,125,150].map(value => [value, value+'%']), '100',
        scale => target.style.zoom = Number(scale) / 100));
    return options;
  };
  const download = (blob, filename) => {
    const url = doc.defaultView.URL.createObjectURL(blob);
    const link = el('a');
    link.href = url;
    link.download = filename;
    doc.body.append(link);
    link.click(); link.remove();
    doc.defaultView.setTimeout(() => doc.defaultView.URL.revokeObjectURL(url), 2000);
  };
  return {doc, el, icon, button, select, property, options, catalog, viewport, download};
}
