// General table: reads one approved table or view through its own pane binding.
// Every granted edit is a recorded
// records.update call; plugins that judge the row record their verdicts (ADR 0011).
// Editing a cell leases its row until the editor closes; a save names the row version
// and the old value it was prepared on; deleting a row shows its impact first, and the
// table reloads when another pane or caller changes what it shows (ADR 0014).
import { renderObjectGrid } from '/platform/web/components/tableSurface.mjs';
import { editCellInline } from '/platform/web/inlineCellEditor.mjs';
import { createRequestId } from '/platform/web/requestId.mjs';

const PLUGIN = 'study.table-grid';
const LIMIT = 300;

/** Grid text to a stored value: empty means NULL where allowed, numbers stay numbers. */
export function storedValue(text, { type = '', nullable = true } = {}) {
  if (text === '' && nullable) return null;
  const upper = String(type).toUpperCase();
  const numeric = upper.includes('INT') || /REAL|FLOA|DOUB|NUM|DEC/.test(upper);
  if (numeric && text.trim() !== '' && Number.isFinite(Number(text))) {
    const number = Number(text);
    return upper.includes('INT') && !Number.isInteger(number) ? text : number;
  }
  return text;
}

export function mount(container, context) {
  const doc = container.ownerDocument;
  const make = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  const args = { pluginId: PLUGIN, instanceId: context.instanceId, inputId: 'rows' };
  const lockKey = `platplus.table-grid.lock:${context.instanceId}`;
  const session = { objects: [], binding: null, result: null, filters: {}, selectedRow: null, offset: 0,
    editLocked: localStorage.getItem(lockKey) !== '0' };
  let disposed = false, version = 0, sourcesVersion = 0;
  const leases = new Set();
  const editing = () => Boolean(dataPane.querySelector('td.cell-editing'));

  const panel = make('section', null, 'wb-table-grid platplus-table-grid');
  panel.dataset.ppModule = 'view';
  panel.dataset.mode = context.presentation.mode || context.presentation.id;
  const bar = make('div', null, 'platplus-table-grid-bar');
  const label = make('label', '数据源');
  const picker = make('select');
  picker.setAttribute('aria-label', '选择表或视图');
  label.append(picker);
  const status = make('p', '', 'platplus-table-grid-status');
  status.setAttribute('role', 'status');
  const pager = make('span', null, 'platplus-table-grid-pager');
  const previous = make('button', '上一页');
  const next = make('button', '下一页');
  const remove = make('button', '删除所选行');
  previous.addEventListener('click', () => turn(-1));
  next.addEventListener('click', () => turn(1));
  remove.addEventListener('click', () => removeSelected().catch(error => say(error.message)));
  pager.append(previous, next, remove);
  pager.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap';
  bar.append(label, pager, status);
  const dataPane = make('section', null, 'pane data-pane');
  panel.style.cssText = 'display:flex;flex-direction:column;height:100%;min-height:0';
  bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:6px 8px';
  label.style.cssText = 'display:flex;align-items:center;gap:6px;white-space:nowrap';
  status.style.cssText = 'margin:0;font-size:12px;opacity:.75';
  dataPane.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column;border-right:0';
  panel.append(bar, dataPane);
  container.append(panel);

  const say = text => { if (!disposed) status.textContent = text; };
  const objectOf = name => session.objects.find(item => item.name === name);

  function drawPicker() {
    const current = session.binding?.source || '';
    const empty = make('option', '选择表或视图…');
    empty.value = '';
    const groups = [['table', '表'], ['view', '视图']].map(([kind, title]) => {
      const group = make('optgroup');
      group.label = title;
      group.append(...session.objects.filter(item => item.kind === kind).map(item => {
        const option = make('option', item.name);
        option.value = item.name;
        return option;
      }));
      return group;
    });
    picker.replaceChildren(empty, ...groups);
    picker.value = current;
  }

  function render() {
    const result = session.result;
    dataPane.hidden = !result;
    if (!result) {
      dataPane.replaceChildren();
      previous.disabled = next.disabled = remove.disabled = true;
      return;
    }
    const object = objectOf(result.source) || { name: result.source, columns: [] };
    renderObjectGrid(dataPane, {
      object: { ...object, columns: object.columns.map(column => ({ ...column, primary_key: column.primaryKey, not_null: column.notNull })) },
      result: { columns: result.columns, rows: result.items },
      filters: session.filters,
      selectedRow: session.selectedRow,
      editLocked: session.editLocked,
      onFilter(column, filter) {
        const kept = Object.fromEntries(Object.entries(session.filters).filter(([name]) => name !== column));
        session.filters = filter ? { ...kept, [column]: filter } : kept;
        render();
      },
      onClearFilters() { session.filters = {}; render(); },
      onSelectRow(row) { session.selectedRow = row; remove.disabled = !deletable(); },
      onToggleLock() {
        session.editLocked = !session.editLocked;
        localStorage.setItem(lockKey, session.editLocked ? '1' : '0');
        render();
      },
      onAdd() { say('新增记录请使用拥有这张表的插件；表格只修改已有记录的字段。'); },
      onEditCell: edit,
    });
    const writable = new Set(result.writable);
    dataPane.querySelectorAll('thead th').forEach(cell => cell.classList.toggle('platplus-read-only', !writable.has(cell.textContent)));
    dataPane.querySelector('.wb-grid-add')?.setAttribute('hidden', '');
    const first = result.items.length ? result.offset + 1 : 0;
    const range = `第 ${first}–${result.offset + result.items.length} 行，共 ${result.total} 行`;
    previous.disabled = result.offset === 0;
    next.disabled = !result.hasMore;
    remove.disabled = !deletable();
    say(`${result.writable.length ? `可编辑 ${result.writable.length} 列` : '只读字段'} · ${range}`);
  }

  const deletable = () => Boolean(session.selectedRow && session.result?.deletable);

  function turn(direction) {
    if (editing()) { say('请先保存或取消正在编辑的单元格。'); return; }
    session.offset = Math.max(0, session.offset + direction * LIMIT);
    load().catch(error => say(error.message));
  }

  /** Lease the row for this pane while its cell editor is open; released when the editor closes. */
  async function leaseRow(cell, result, row, column) {
    if (result.kind !== 'table' || result.key.length !== 1) return null;
    const held = await context.request('/api/leases', {
      op: 'acquire', label: `${result.source}.${column}`, items: [{ table: result.source, key: row[result.key[0]] }],
    });
    const renew = setInterval(() => {
      context.request('/api/leases', { op: 'renew', group: held.group }, { quiet: true }).catch(() => {});
    }, Math.max(10, held.ttl / 2) * 1000);
    const watcher = new MutationObserver(() => {
      if (cell.classList.contains('cell-editing') || cell.classList.contains('cell-saving')) return;
      release();
    });
    const release = () => {
      leases.delete(release);
      watcher.disconnect();
      clearInterval(renew);
      context.request('/api/leases', { op: 'release', group: held.group }, { quiet: true }).catch(() => {});
    };
    if (disposed || !cell.isConnected) { release(); return; }
    leases.add(release);
    watcher.observe(cell, { attributes: true, attributeFilter: ['class'] });
    return held;
  }

  function impactText(impact) {
    const lines = [`删除 ${impact.table} 的记录 ${impact.key}？`];
    for (const item of impact.references) {
      const what = { CASCADE: '会一并删除', 'SET NULL': '会被清空引用', 'SET DEFAULT': '会改回默认值' }[item.onDelete] || '会阻止删除';
      if (item.rows) lines.push(`· ${item.table}.${item.column} 有 ${item.rows} 行引用它，${what}`);
    }
    const plugins = [...new Set(impact.users.filter(item => item.plugin !== PLUGIN || item.instance !== context.instanceId)
      .map(item => item.instance ? `${item.plugin}（窗格 ${item.instance}）` : item.plugin))];
    if (plugins.length) lines.push(`· 使用这张表的插件和模块：${plugins.join('、')}`);
    const open = (context.openPanes?.() || []).filter(pane => pane.instanceId !== context.instanceId &&
      impact.users.some(item => item.plugin === pane.pluginId && (!item.instance || item.instance === pane.instanceId)));
    if (open.length) lines.push(`· 当前打开并会受影响的窗格：${open.map(pane => pane.pluginId).join('、')}`);
    if (impact.triggers.length) lines.push(`· 这张表上的触发器：${impact.triggers.map(item => item.name).join('、')}`);
    if (impact.leases.length) lines.push(`· 正在编辑：${impact.leases.map(item => item.holder.plugin || item.holder.kind).join('、')}`);
    lines.push('删除会留下记录，拥有这张表的插件仍可能拒绝。');
    return lines.join('\n');
  }

  async function removeSelected() {
    const result = session.result, row = session.selectedRow;
    if (!deletable() || editing()) return;
    const key = row[result.key[0]];
    const impact = await context.request('/api/impact?' + new URLSearchParams({ table: result.source, key: String(key) }));
    if (!doc.defaultView.confirm(impactText(impact))) return;
    await context.request('/api/bindings/records', {
      ...args, op: 'delete', requestId: createRequestId(), bindingRevision: session.binding.revision,
      key: { [result.key[0]]: key }, values: {}, impactHash: impact.hash,
      ...(result.version ? { expectedVersion: row[result.version] } : {}),
    });
    await load();
    say(`已删除 ${key}。`);
  }

  function edit(cell, row, column) {
    const result = session.result;
    if (!result || editing()) return;
    if (session.editLocked) { say('编辑已锁定，点工具栏的锁图标解锁后再修改。'); return; }
    if (!result.writable.includes(column)) {
      say(result.key.includes(column) ? `${column} 是主键，不能修改。` : `${column} 在这个数据源上只读。`);
      return;
    }
    const type = result.types[column] || '';
    const object = objectOf(result.source);
    const nullable = !(object?.columns.find(item => item.name === column)?.notNull);
    const value = row[column];
    const long = typeof value === 'string' && (value.length > 60 || value.includes('\n'));
    leaseRow(cell, result, row, column).then(() => {
      if (!disposed && cell.isConnected) open();
    }).catch(error => say(error.message));
    const open = () => editCellInline(cell, {
      value: value == null ? '' : String(value),
      editor: long ? 'textarea' : 'text', rows: 4,
      async save(text) {
        const requestId = createRequestId();
        const key = Object.fromEntries(result.key.map(name => [name, row[name]]));
        await context.request('/api/bindings/records', {
          ...args, op: 'update', requestId, bindingRevision: session.binding.revision,
          key, values: { [column]: storedValue(text, { type, nullable }) }, expected: { [column]: value },
          ...(result.version ? { expectedVersion: row[result.version] } : {}),
        });
        // Verdicts of the owner's checks arrive as workbench notices (ADR 0015).
        await load();
        say(`已保存 ${column}。`);
      },
      onError(error) { say(error.message); },
    });
  }

  async function load() {
    const current = ++version;
    if (!session.binding) { session.result = null; render(); return; }
    const result = await context.request('/api/bindings/records', {
      ...args, op: 'read', bindingRevision: session.binding.revision, limit: LIMIT, offset: session.offset,
    });
    if (disposed || current !== version) return;
    session.result = { ...result, kind: objectOf(result.source)?.kind };
    session.selectedRow = null;
    render();
  }

  async function bind(source) {
    const bound = await context.request('/api/bindings', {
      ...args, source, apply: true, expectedRevision: session.binding?.revision ?? 0,
    });
    session.binding = { source, revision: bound.revision };
    session.filters = {};
    session.offset = 0;
    context.state.table = source;
    drawPicker();
    await load();
  }

  picker.addEventListener('change', () => {
    if (editing()) { say('请先保存或取消正在编辑的单元格。'); drawPicker(); return; }
    const source = picker.value;
    if (!source || source === session.binding?.source) return;
    bind(source).catch(error => { say(error.message); drawPicker(); });
  });

  async function refreshSources() {
    const current = ++sourcesVersion;
    ++version;
    for (const release of leases) release();
    session.objects = [];
    session.result = null;
    session.selectedRow = null;
    drawPicker();
    render();
    try {
      const query = new URLSearchParams({ pluginId: PLUGIN, instanceId: context.instanceId });
      const [schema, bindings] = await Promise.all([context.hostService('records.read'), context.request('/api/bindings?' + query)]);
      if (disposed || current !== sourcesVersion) return;
      session.objects = schema.objects;
      const saved = bindings.bound?.rows;
      session.binding = saved ? { source: saved.source, revision: saved.revision } : null;
      drawPicker();
      const wanted = context.state.table || saved?.source;
      if (wanted && !objectOf(wanted)) say(`尚未获准读取 ${wanted}，请另选数据源或在插件管理中申请。`);
      else if (wanted && wanted !== saved?.source) await bind(wanted);
      else if (saved) await load();
      else say('选择一张表或视图。表格只修改已有记录，每次修改都会留下记录。');
    } catch (error) {
      if (current === sourcesVersion) say(error.message);
    }
  }
  refreshSources();

  return {
    updatePresentation(nextPresentation) { panel.dataset.mode = nextPresentation.mode || nextPresentation.id; },
    dataChanged({ tables }) {
      if (!Object.keys(tables).length) { refreshSources(); return; }
      if (disposed || !session.binding || editing() || !tables[session.result?.source]) return;
      load().then(() => say(`其他窗格或调用方修改了 ${session.result.source}，已刷新。`)).catch(error => say(error.message));
    },
    dispose() {
      disposed = true;
      for (const release of leases) release();
      panel.remove();
    },
  };
}
