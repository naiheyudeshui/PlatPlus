// Table print: reads one approved table or view through this pane's binding.
const PLUGIN = 'official.table-print';
const LIMIT = 2000, PAGE = 500;

const escapeHtml = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function printTable(view, title, kind, columns, rows) {
  const popup = view.open('', '_blank');
  if (!popup) throw new Error('浏览器阻止了打印窗口，请允许本站点打开新窗口后重试。');
  const header = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('');
  const body = rows.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(row[column] == null ? '' : String(row[column]))}</td>`).join('')}</tr>`).join('');
  popup.document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)} - 打印</title><style>
    @page { margin: 14mm; }
    :root { color-scheme: light; font-family: "Segoe UI", Arial, sans-serif; color: #172033; background: #fff; }
    body { margin: 0; font-size: 11px; }
    header { display: flex; justify-content: space-between; gap: 20px; align-items: end; margin-bottom: 14px; border-bottom: 2px solid #bd7a2d; padding-bottom: 8px; }
    h1 { margin: 0; font-size: 18px; } p { margin: 2px 0 0; color: #64748b; }
    .meta { text-align: right; color: #64748b; white-space: nowrap; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 7px; text-align: left; vertical-align: top; overflow-wrap: anywhere; word-break: break-word; white-space: pre-wrap; }
    th { background: #f1f5f9; color: #334155; font-weight: 700; }
    tr:nth-child(even) td { background: #f8fafc; }
    .empty { padding: 26px; text-align: center; color: #64748b; }
  </style></head><body><header><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(kind)}</p></div><div class="meta">${rows.length} 行<br>${escapeHtml(new Date().toLocaleString())}</div></header><table><thead><tr>${header}</tr></thead><tbody>${body || `<tr><td class="empty" colspan="${Math.max(columns.length, 1)}">没有记录</td></tr>`}</tbody></table></body></html>`);
  popup.document.close();
  popup.focus();
  view.setTimeout(() => popup.print(), 220);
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
  const panel = make('section', null, 'print-panel');
  panel.dataset.ppModule = 'view';
  const picker = make('select');
  picker.setAttribute('aria-label', '选择要打印的表或视图');
  const summary = make('div', '选择一张表或视图。', 'print-summary');
  const message = make('p', '', 'action-hint');
  message.setAttribute('role', 'status');
  const print = make('button', '打印', 'primary');
  print.disabled = true;
  panel.append(make('h3', '打印表格'), picker, summary, print, message);
  container.append(panel);
  let disposed = false, objects = [], binding = null, loaded = null, version = 0, sourcesVersion = 0;

  function clear() {
    ++version;
    loaded = null;
    summary.textContent = '选择一张表或视图。';
    print.disabled = true;
  }

  const drawPicker = () => {
    const empty = make('option', '选择表或视图…');
    empty.value = '';
    picker.replaceChildren(empty, ...objects.map((item) => {
      const option = make('option', `${item.kind === 'view' ? '视图' : '表'} · ${item.name}`);
      option.value = item.name;
      return option;
    }));
    picker.value = binding?.source || '';
  };

  const load = async () => {
    const current = ++version;
    const source = binding.source;
    const revision = binding.revision;
    const rows = [];
    let columns = [], more = true;
    while (more && rows.length < LIMIT) {
      const page = await context.request('/api/bindings/records', {
        ...args, op: 'read', bindingRevision: revision, limit: PAGE, offset: rows.length,
      });
      if (disposed || current !== version) return;
      columns = page.columns;
      rows.push(...page.items);
      more = page.hasMore;
    }
    const object = objects.find((item) => item.name === source);
    loaded = { object, columns, rows: rows.slice(0, LIMIT) };
    summary.textContent = `${source} · ${loaded.rows.length} 行 · ${columns.length} 列${more ? `（只打印前 ${LIMIT} 行）` : ''}`;
    print.disabled = !columns.length;
    message.textContent = '';
  };

  const bind = async (source) => {
    clear();
    const bound = await context.request('/api/bindings', {
      ...args, source, apply: true, expectedRevision: binding?.revision ?? 0,
    });
    binding = { source, revision: bound.revision };
    context.state.table = source;
    drawPicker();
    await load();
  };

  picker.addEventListener('change', () => {
    if (picker.value && picker.value !== binding?.source) bind(picker.value).catch((error) => { message.textContent = error.message; drawPicker(); });
  });
  print.addEventListener('click', () => {
    if (!loaded) return;
    try {
      printTable(doc.defaultView, loaded.object?.name || binding.source, loaded.object?.kind === 'view' ? '视图' : '表', loaded.columns, loaded.rows);
    } catch (error) {
      message.textContent = error.message;
    }
  });

  async function refreshSources() {
    const current = ++sourcesVersion;
    objects = [];
    drawPicker();
    clear();
    try {
      const query = new URLSearchParams({ pluginId: PLUGIN, instanceId: context.instanceId });
      const [schema, bindings] = await Promise.all([context.hostService('records.read'), context.request('/api/bindings?' + query)]);
      if (disposed || current !== sourcesVersion) return;
      objects = schema.objects;
      const saved = bindings.bound?.rows;
      binding = saved ? { source: saved.source, revision: saved.revision } : null;
      drawPicker();
      const wanted = context.state.table || saved?.source;
      if (wanted && !objects.some(item => item.name === wanted))
        message.textContent = `尚未获准读取 ${wanted}，请另选数据源或在插件管理中申请。`;
      else if (wanted && wanted !== saved?.source) await bind(wanted);
      else if (saved) await load();
    } catch (error) {
      if (!disposed && current === sourcesVersion) message.textContent = error.message;
    }
  }
  refreshSources();

  return {
    updatePresentation() {},
    dataChanged({ tables }) {
      if (!Object.keys(tables).length) refreshSources();
      else if (binding && tables[binding.source]) {
        clear();
        load().catch(error => { message.textContent = error.message; });
      }
    },
    dispose() { disposed = true; panel.remove(); },
  };
}
