/**
 * 数据与连接 (redesign 7): host bindings, interactions, references and access.
 *
 * - 表绑定: where each abstract table of each plugin lives, own or shared, field mapping,
 *   who else uses the table; rebinding is previewed (rows, conflicts) before it runs.
 * - 交互: every registration and candidate with its calls, chained calls and kept
 *   references; confirm, disable, switch a chained call off.
 * - 引用: the association tables and their views, with how many references point at
 *   rows that were deleted.
 */
const TABS = [['bindings', '表绑定'], ['interactions', '交互'], ['references', '引用']];
const MODE = { own: '自有', shared: '共享' };
const RELATION = { own: '插件内', copy: '复制', reference: '引用', shared: '共享' };
const ACCESS_LABEL = {
  'schema.list': '查看表结构',
  'records.read': '读取记录',
  'records.update': '修改记录',
  'records.delete': '删除整行',
  'query.read': '运行只读指标查询',
};
const ACCESS_STATE = {pending: '待批准', approved: '已批准', rejected: '已拒绝', revoked: '已撤销'};

function make(document, tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  if (tag === 'button') node.type = 'button';
  return node;
}

const end = (names, side) => `${names.get(side.plugin) || side.plugin} · ${side.module}`;

export function relationOf(spec) {
  if (spec.relation) return spec.relation;
  if (spec.source.plugin === spec.target.plugin) return 'own';
  if (spec.keep?.length) return 'reference';
  if ((spec.calls || []).some(call => call.this === 'source')) return 'shared';
  return 'copy';
}

export async function openDataConnections(document, {
  request, pluginNames, onChange, onError = () => {}, initial = 'bindings', pluginId,
}) {
  const view = document.defaultView;
  const dialog = make(document, 'dialog', null, 'wb-connection-panel wb-data-connections');
  dialog.setAttribute('aria-labelledby', 'wb-data-title');
  const title = make(document, 'h2', pluginId ? `${pluginNames.get(pluginId) || pluginId} · 数据与连接` : '数据与连接');
  title.id = 'wb-data-title';
  const tabs = make(document, 'div', null, 'wb-data-tabs');
  tabs.setAttribute('role', 'tablist');
  const body = make(document, 'div', null, 'wb-connection-list');
  const close = make(document, 'button', '关闭');
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.append(title, tabs, body, close);
  document.body.append(dialog);
  let active = initial;
  let generation = 0;
  const requestId = prefix => `${prefix}-${view.crypto.randomUUID()}`;
  const names = pluginNames;

  for (const [id, label] of pluginId ? [...TABS, ['access', '授权']] : TABS) {
    const tab = make(document, 'button', label);
    tab.setAttribute('role', 'tab');
    tab.dataset.tab = id;
    tab.addEventListener('click', () => { active = id; void paint().catch(onError); });
    tabs.append(tab);
  }

  async function act(button, work) {
    button.disabled = true;
    try {
      const change = await work();
      await onChange?.(change);
      await paint();
    } catch (error) {
      button.disabled = false;
      onError(error);
    }
  }

  async function paintBindings(body) {
    const { bindings, tables } = await request('/api/v2/bindings' +
      (pluginId ? '?' + new URLSearchParams({plugin: pluginId}) : ''));
    const intro = make(document, 'p', '每个插件的每张抽象表落在哪张实际表。共享表同时受各插件守卫约束；改绑会先预览要合并的行和冲突。');
    body.append(intro);
    const choices = tables.filter(item => item.status === 'active').map(item => item.name);
    const visible = bindings.filter(item => !pluginId || item.plugin === pluginId);
    if (!visible.length) body.append(make(document, 'p', '该插件还没有实际表绑定。'));
    if (pluginId && visible.some(item => item.state === 'active')) {
      await paintProfiles(body, visible, choices);
    }
    for (const item of visible) {
      const row = make(document, 'section', null, 'wb-connection');
      row.dataset.binding = `${item.plugin}:${item.table}`;
      row.append(make(document, 'h3', `${names.get(item.plugin) || item.plugin} · ${item.table}`));
      row.append(make(document, 'p', `实际表 ${item.concrete}（${MODE[item.mode] || item.mode}${item.state === 'active' ? '' : '，已卸下'}）`));
      const others = item.users.filter(user => user !== item.plugin);
      if (others.length) row.append(make(document, 'p', '同表插件：' + others.map(user => names.get(user) || user).join('、'), 'wb-connection-effects'));
      const fields = Object.entries(item.mapping).filter(([field, column]) => field !== column);
      row.append(make(document, 'p', fields.length ? '字段对应：' + fields.map(([field, column]) => `${field}→${column}`).join('，') : '字段同名对应',
        'wb-connection-effects'));
      for (const warning of item.warnings || []) row.append(make(document, 'p', warning.message, 'wb-connection-status'));
      if (item.state === 'active') {
        const actions = make(document, 'div', null, 'wb-connection-actions');
        const select = make(document, 'select');
        select.setAttribute('aria-label', '改绑到');
        for (const name of ['', ...choices.filter(name => name !== item.concrete)]) {
          const option = make(document, 'option', name || '改绑到…');
          option.value = name;
          select.append(option);
        }
        const preview = make(document, 'button', '预览改绑');
        const report = make(document, 'p', null, 'wb-connection-effects');
        preview.addEventListener('click', async () => {
          if (!select.value) return;
          try {
            const concrete = select.value;
            const result = await request('/api/v2/rebind/preview', { plugin: item.plugin, table: item.table, concrete });
            if (concrete !== select.value) return;
            report.textContent = `合并 ${result.rows} 行，冲突 ${result.conflicts.length} 处，拒绝 ${result.refused.length} 行`;
            const apply = make(document, 'button', '执行改绑');
            apply.addEventListener('click', () => act(apply, () => request('/api/v2/rebind/apply', {
              plugin: item.plugin, table: item.table, concrete, hash: result.hash, requestId: requestId('rebind') })));
            report.append(' ', apply);
          } catch (error) { onError(error); }
        });
        select.addEventListener('change', () => { report.textContent = ''; });
        actions.append(select, preview);
        row.append(actions, report);
      }
      body.append(row);
    }
    const retired = pluginId ? [] : tables.filter(item => item.status === 'retired');
    for (const item of retired) {
      const row = make(document, 'section', null, 'wb-connection');
      row.append(make(document, 'h3', item.name), make(document, 'p', '改绑后留下的旧表，只读保留。'));
      const drop = make(document, 'button', '删除旧表');
      drop.addEventListener('click', () => act(drop, () => request('/api/v2/tables/drop', { table: item.name, requestId: requestId('drop') })));
      row.append(drop);
      body.append(row);
    }
  }

  async function paintProfiles(body, bindings, available) {
    const {profiles} = await request('/api/v2/binding-profiles?' + new URLSearchParams({plugin: pluginId}));
    const section = make(document, 'section', null, 'wb-connection');
    section.append(make(document, 'h3', '表绑定配置'));
    const result = make(document, 'div', null, 'wb-connection-effects');
    let previewVersion = 0;
    const preview = async (button, payload) => {
      const current = ++previewVersion;
      button.disabled = true;
      result.replaceChildren();
      try {
        const report = await request('/api/v2/binding-profiles/preview', {plugin: pluginId, ...payload});
        if (current !== previewVersion) return;
        for (const table of report.tables) {
          result.append(make(document, 'p', `${table.table}：${table.from} → ${table.to}${table.create ? '（新建）' : ''}`));
          if (table.users.length) result.append(make(document, 'p', '共用插件：' + table.users.join('、')));
          for (const warning of table.warnings) result.append(make(document, 'p', warning.message));
        }
        if (report.connections.length) result.append(make(document, 'p', '相关连接：' + report.connections.join('、')));
        for (const reason of report.blockers) result.append(make(document, 'p', reason));
        if (!report.blockers.length) {
          const submit = make(document, 'button', payload.action === 'save' ? '保存配置' : '确认切换');
          submit.addEventListener('click', () => act(submit, () => request('/api/v2/binding-profiles/apply', {
            plugin: pluginId, ...payload, hash: report.hash, requestId: requestId('binding-profile'),
          })));
          result.append(submit);
        }
      } catch (error) {
        if (current === previewVersion) result.append(make(document, 'p', error.message));
      } finally {
        button.disabled = false;
      }
    };
    for (const profile of profiles) {
      const row = make(document, 'p', `${profile.name} · ${Object.values(profile.tables).join(' + ')}`);
      if (profile.active) row.append('（当前使用）');
      else {
        const button = make(document, 'button', '预览切换');
        button.addEventListener('click', () => void preview(button, {action: 'switch', name: profile.name}));
        row.append(' ', button);
      }
      section.append(row);
    }
    const name = make(document, 'input');
    name.setAttribute('aria-label', '配置名称');
    name.placeholder = '配置名称';
    name.maxLength = 80;
    const selections = new Map();
    section.append(name);
    for (const binding of bindings) {
      const label = make(document, 'label', binding.table + ' ');
      const select = make(document, 'select');
      select.setAttribute('aria-label', binding.table);
      for (const table of [...new Set([binding.concrete, ...available]), '']) {
        const option = make(document, 'option', table || '按契约新建表');
        option.value = table;
        select.append(option);
      }
      label.append(select);
      selections.set(binding.table, select);
      section.append(label);
    }
    const newProfile = make(document, 'button', '预览新配置');
    newProfile.addEventListener('click', () => void preview(newProfile, {action: 'save', name: name.value,
      tables: Object.fromEntries([...selections].map(([table, select]) => [table, select.value || null]))}));
    section.addEventListener('input', () => { previewVersion++; result.replaceChildren(); });
    section.append(newProfile, result);
    body.append(section);
  }

  function describeCalls(spec) {
    const parts = [];
    (spec.calls || []).forEach((call, index) => {
      const after = call.when?.after ? `（${call.when.after} 完成后）` : '';
      const off = call.disabled ? '，已关闭' : '';
      parts.push({ index, text: `${call.function}${after}${off}`, chained: Boolean(call.when), disabled: Boolean(call.disabled) });
    });
    return parts;
  }

  function fillText(call) {
    return Object.entries(call.args || {}).map(([arg, from]) => {
      if (from && typeof from === 'object') return `${arg} ← ${from.from || ''}${from.field ? '.' + from.field : ''}${'value' in from ? ' = ' + JSON.stringify(from.value) : ''}`;
      return `${arg} ← ${JSON.stringify(from)}`;
    }).join('；');
  }

  async function paintInteractions(body) {
    const { interactions, candidates } = await request('/api/v2/interactions');
    body.append(make(document, 'p', '拖放、贴附和拉伸登记了要调用的函数。可以确认或停用；后续函数可以单独关闭，关闭后只保留引用。'));
    for (const spec of [...interactions, ...candidates.map(item => ({ ...item, state: 'candidate' }))]) {
      if (pluginId && spec.source.plugin !== pluginId && spec.target.plugin !== pluginId &&
          !(spec.calls || []).some(call => call.function.split(':')[0] === pluginId)) continue;
      const row = make(document, 'section', null, 'wb-connection');
      row.dataset.interaction = spec.id;
      row.dataset.status = spec.state === 'candidate' ? 'pending' : spec.effective ? 'confirmed' : 'rejected';
      row.append(make(document, 'h3', spec.label || spec.id));
      row.append(make(document, 'p', `${end(names, spec.source)} → ${end(names, spec.target)}（${spec.gesture}，${RELATION[relationOf(spec)]}）`));
      const state = spec.state === 'candidate' ? '候选，未确认' : spec.state === 'confirmed' ? (spec.effective ? '已确认' : '已确认，暂不可用') : '已停用';
      row.append(make(document, 'small', `${state}${spec.decidedBy ? ' · ' + (spec.decidedBy === 'workbench-preset' ? '工作台预设' : spec.decidedBy) : ''}${spec.reason ? ' · ' + spec.reason : ''}`,
        'wb-connection-status'));
      for (const call of describeCalls(spec)) {
        const line = make(document, 'p', call.text, 'wb-connection-effects');
        const fill = fillText(spec.calls[call.index]);
        if (fill) line.append(make(document, 'small', ' · ' + fill));
        if (call.chained && spec.state !== 'candidate') {
          const toggle = make(document, 'button', call.disabled ? '打开后续函数' : '关闭后续函数');
          toggle.dataset.callIndex = String(call.index);
          toggle.addEventListener('click', () => act(toggle, () => request('/api/v2/interactions/call-state',
            { id: spec.id, index: call.index, enabled: call.disabled })));
          line.append(' ', toggle);
        }
        row.append(line);
      }
      for (const keep of spec.keep || []) {
        row.append(make(document, 'p', `保持引用：${keep.attachable}（挂在 ${keep.on}，显示 ${Object.keys(keep.map || {}).join('、') || '键'}）`, 'wb-connection-effects'));
      }
      const actions = make(document, 'div', null, 'wb-connection-actions');
      const choices = spec.state === 'candidate' ? [['confirm', '确认']] : spec.state === 'confirmed' ? [['disabled', '停用']] : [['confirmed', '恢复']];
      for (const [decision, label] of choices) {
        const button = make(document, 'button', label);
        button.addEventListener('click', () => act(button, () => decision === 'confirm'
          ? request('/api/v2/interactions/register', { spec: strip(spec) })
          : request('/api/v2/interactions/state', { id: spec.id, state: decision })));
        actions.append(button);
      }
      row.append(actions);
      body.append(row);
    }
  }

  const strip = spec => Object.fromEntries(Object.entries(spec).filter(([key]) =>
    !['state', 'decidedBy', 'changedAt', 'effective', 'reason', 'label'].includes(key)));

  async function paintReferences(body) {
    const { references } = await request('/api/v2/references');
    body.append(make(document, 'p', '宿主生成的关联表和视图。来源被删除的引用保留，标为“来源已删除”。'));
    const visible = references.filter(item => !pluginId || item.plugin === pluginId ||
          item.sources.some(source => source.plugin === pluginId));
    if (!visible.length) body.append(make(document, 'p', '还没有引用。'));
    for (const item of visible) {
      const row = make(document, 'section', null, 'wb-connection');
      row.dataset.reference = item.name;
      row.append(make(document, 'h3', `${names.get(item.plugin) || item.plugin} · ${item.table}.${item.attachable}`));
      row.append(make(document, 'p', `关联表 ${item.name}${item.view ? '，视图 ' + item.view : ''}（${item.cardinality === 'one' ? '每行一个' : '每行多个'}）`));
      row.append(make(document, 'p', `${item.total} 条引用，来源已删除 ${item.orphaned} 条` +
        (item.sources.length ? '；来自 ' + item.sources.map(source => `${names.get(source.plugin) || source.plugin}·${source.table} ${source.count}`).join('、') : ''),
        'wb-connection-effects'));
      const show = make(document, 'button', '查看引用');
      const list = make(document, 'ul', null, 'wb-data-rows');
      show.addEventListener('click', async () => {
        try {
          const { rows } = await request(`/api/v2/references/rows?${new URLSearchParams({ plugin: item.plugin, table: item.table, attachable: item.attachable })}`);
          list.replaceChildren(...rows.slice(0, 50).map(ref => make(document, 'li',
            `${ref.owner_key} ← ${names.get(ref.source_plugin) || ref.source_plugin}:${ref.source_key}${ref.orphaned_at ? '（来源已删除）' : ''}`)));
          if (!rows.length) list.replaceChildren(make(document, 'li', '没有引用'));
        } catch (error) { onError(error); }
      });
      row.append(show, list);
      body.append(row);
    }
  }

  function paintAccessRequest(body, capabilities, objects) {
    const form = make(document, 'form', null, 'wb-connection wb-access-request');
    form.append(make(document, 'h3', '新增授权申请'));
    function field(label, type) {
      const wrapper = make(document, 'label', label);
      const input = make(document, type);
      wrapper.append(input);
      form.append(wrapper);
      return input;
    }
    function option(select, value, label = value) {
      const row = make(document, 'option', label);
      row.value = value;
      select.append(row);
    }
    const capability = field('允许的操作', 'select');
    for (const name of capabilities) option(capability, name, ACCESS_LABEL[name]);
    const table = field('实际表或视图', 'select');
    const columnList = make(document, 'fieldset', null, 'wb-access-columns');
    const purpose = make(document, 'input');
    const purposeLabel = make(document, 'label', '用途');
    purpose.required = true;
    purpose.maxLength = 500;
    purposeLabel.append(purpose);
    const submit = make(document, 'button', '提交申请');
    submit.type = 'submit';
    form.append(columnList, purposeLabel, submit);
    const selected = () => objects.find(object => object.name === table.value);
    const selectedColumns = () => Array.from(columnList.querySelectorAll('input:checked'), input => input.value);
    const removing = () => capability.value === 'records.delete';
    const updating = () => capability.value === 'records.update';
    const ready = () => Boolean(selected() && (removing() || selectedColumns().length) && purpose.value.trim());
    const updateSubmit = () => { submit.disabled = !ready(); };

    function renderColumns() {
      const object = selected();
      columnList.replaceChildren(make(document, 'legend', removing() ? '影响范围' : '允许的列'));
      if (removing()) {
        columnList.append(make(document, 'p', '删除权限涵盖该表整行，删除时仍会显示影响并要求确认。'));
      } else if (object) {
        for (const column of object.columns) {
          if (updating() && (column.primaryKey || column.generated || column.name === object.versionColumn)) continue;
          const label = make(document, 'label', column.name);
          const check = make(document, 'input');
          check.type = 'checkbox';
          check.value = column.name;
          label.prepend(check);
          columnList.append(label);
        }
      }
      updateSubmit();
    }

    function renderTables() {
      const previous = table.value;
      table.replaceChildren();
      option(table, '', '请选择');
      for (const object of objects) {
        const keys = object.columns.filter(column => column.primaryKey).length;
        if ((removing() || updating()) && (object.kind !== 'table' || keys !== 1)) continue;
        option(table, object.name);
      }
      if ([...table.options].some(row => row.value === previous)) table.value = previous;
      renderColumns();
    }
    capability.addEventListener('change', renderTables);
    table.addEventListener('change', renderColumns);
    columnList.addEventListener('change', updateSubmit);
    purpose.addEventListener('input', updateSubmit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!submit.disabled && ready()) void act(submit, () => request('/api/v2/access/request', {
        plugin: pluginId, capability: capability.value, table: table.value, columns: selectedColumns(),
        purpose: purpose.value.trim(), requestId: requestId('access'),
      }));
    });
    renderTables();
    body.append(form);
  }

  function paintAccessRecord(body, record) {
    const item = make(document, 'section', null, 'wb-connection');
    item.setAttribute('aria-label', record.purpose);
    item.append(make(document, 'h3', record.purpose), make(document, 'p', ACCESS_STATE[record.state] || record.state));
    const {scope, result} = record;
    if (record.kind === 'capability') {
      item.append(make(document, 'p', ACCESS_LABEL[scope.name] || scope.name));
      if (scope.name === 'query.read') {
        const query = make(document, 'details');
        query.append(make(document, 'summary', '查看 SQL 与读取范围'), make(document, 'pre', scope.sql));
        const reads = scope.reads || [];
        query.append(make(document, 'p', reads.length
          ? reads.map(([table, column]) => column ? `${table}.${column}` : `${table}（行数）`).join('、')
          : '查询未读取工作区表。'));
        item.append(query);
      } else if (scope.table) {
        item.append(make(document, 'p', `${scope.table} · ${scope.columns?.join('、') || '整行'}`));
      } else if (result?.objects) {
        const list = make(document, 'details');
        list.append(make(document, 'summary', `登记了 ${Object.keys(result.objects).length} 张表或视图`));
        for (const [table, columns] of Object.entries(result.objects)) {
          list.append(make(document, 'p', `${table} · ${columns.join('、')}`));
        }
        item.append(list);
      }
    } else {
      item.append(make(document, 'p', JSON.stringify(scope)));
    }
    const actions = make(document, 'div', null, 'wb-connection-actions');
    function decide(label, state) {
      const button = make(document, 'button', label);
      button.addEventListener('click', () => void act(button, () => request('/api/v2/access/decide', {
        requestId: record.requestId, state,
      })));
      actions.append(button);
    }
    if (record.kind === 'capability' && record.state === 'pending') {
      decide('批准', 'approved');
      decide('拒绝', 'rejected');
    } else if (record.kind === 'capability' && record.state === 'approved') {
      decide('撤销授权', 'revoked');
    }
    if (actions.childElementCount) item.append(actions);
    body.append(item);
  }

  async function paintAccess(body) {
    const {requests, capabilities = []} = await request('/api/v2/access?' + new URLSearchParams({plugin: pluginId}));
    const supported = capabilities.filter(name => Object.hasOwn(ACCESS_LABEL, name) && name !== 'query.read');
    if (supported.length) {
      const {objects} = await request('/api/schema');
      paintAccessRequest(body, supported, objects);
    }
    if (!requests.length) body.append(make(document, 'p', '该插件还没有登记的授权申请。'));
    for (const record of requests) paintAccessRecord(body, record);
  }

  async function paint() {
    const current = ++generation;
    for (const tab of tabs.children) tab.setAttribute('aria-selected', String(tab.dataset.tab === active));
    const content = document.createDocumentFragment();
    if (active === 'bindings') await paintBindings(content);
    else if (active === 'interactions') await paintInteractions(content);
    else if (active === 'access') await paintAccess(content);
    else await paintReferences(content);
    if (current === generation) body.replaceChildren(content);
  }

  await paint();
  dialog.showModal();
  return dialog;
}
