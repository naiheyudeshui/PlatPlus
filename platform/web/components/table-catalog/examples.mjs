import {renderObjectNavigator} from '../tableSurface.mjs';
import {disposeSidebarSections} from '../../workbenchPlatform.mjs?v=20261028-bsp1';

const objects = [
  {name:'demo_tasks', name_zh:'项目任务', kind:'table'},
  {name:'demo_categories', name_zh:'任务类别', kind:'table'},
  {name:'demo_today', name_zh:'今日任务', kind:'view'},
];

export function mount(root,{doc, emit}) {
  const nav = doc.createElement('nav');
  nav.className = 'wb-table-catalog';
  nav.setAttribute('aria-label','示例表目录');
  nav.style.height = '330px';
  root.append(nav);
  const storageKey = 'pp.lab.table-catalog.' + Math.random().toString(36).slice(2);
  function draw(activeName) {
    renderObjectNavigator(nav, {objects, activeName, storageKey,
      onSelect(item, section) {
        draw(item.name);
        emit('select', {name:item.name, kind:item.kind, section});
      }
    });
  }
  draw('');
  return {dispose() {
    nav.disposeNavigator?.();
    disposeSidebarSections(nav);
    for (const suffix of ['', ':controls', ':state', ':order']) {
      doc.defaultView.localStorage.removeItem(storageKey + suffix);
    }
    nav.remove();
  }};
}
