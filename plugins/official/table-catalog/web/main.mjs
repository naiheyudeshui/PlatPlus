// Table catalog: lists the business tables and views through its host capability. Choosing one
// opens a general table pane bound to it; the catalog itself owns no data.
import { renderObjectNavigator } from '/platform/web/components/tableSurface.mjs';
import { disposeSidebarSections } from '/platform/web/workbenchPlatform.mjs';

export function mount(container, context) {
  const doc = container.ownerDocument;
  const panel = doc.createElement('nav');
  panel.className = 'wb-table-catalog platplus-table-catalog';
  panel.dataset.ppModule = 'view';
  panel.setAttribute('aria-label', '表目录');
  container.append(panel);
  let disposed = false, objects = [], activeName = '', revision = 0;
  const storageKey = `platplus.table-catalog:${context.instanceId}`;

  const draw = () => {
    if (disposed) return;
    renderObjectNavigator(panel, {
      objects: objects.map(item => ({ ...item, name_zh: item.entity ? `${item.name} · ${item.entity}` : item.name })),
      activeName, storageKey,
      onSelect(object) {
        activeName = object.name;
        draw();
        context.openPane?.('study.table-grid', { table: object.name, newInstance: true });
      },
    });
  };

  function refresh() {
    const current = ++revision;
    objects = [];
    draw();
    context.hostService('schema.list').then(schema => {
      if (disposed || current !== revision) return;
      objects = schema.objects;
      draw();
    }).catch(error => {
      if (disposed || current !== revision) return;
      const message = doc.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = error.message;
      panel.replaceChildren(message);
    });
  }
  refresh();

  return {
    updatePresentation() {},
    dataChanged({ tables }) { if (!Object.keys(tables).length) refresh(); },
    dispose() {
      disposed = true;
      panel.disposeNavigator?.();
      disposeSidebarSections(panel);
      panel.remove();
    },
  };
}
