// SQLite triggers: every trigger in the database with where it came from (ADR 0013).
// Triggers compiled from plugin declarations and the platform's write records are only
// listed here. Users (and agents through the API) may add their own triggers: the host
// measures what the trigger reads and writes, shows it, and installs it only after
// that preview is confirmed. Only user and agent triggers can be removed here.
import {confirmWorkbenchAction} from '/platform/web/components/dialogs.mjs';

const KIND = {
  declared: '插件声明编译', audit: '平台写入记录', user: '用户或智能体添加',
  observed: '启动步骤建立，未声明', unrecorded: '迁移账本外建立',
};
const ORIGIN = { plugin: '插件', platform: '平台', user: '用户', agent: '智能体', import: '导入' };
const TEMPLATE = `CREATE TRIGGER my_trigger AFTER UPDATE OF status ON study_schedule_item
BEGIN
  UPDATE study_schedule_item SET note = 'status ' || NEW.status WHERE id = NEW.id;
END`;

export function mount(container, context) {
  const doc = container.ownerDocument;
  const make = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  const panel = make('section', null, 'trigger-panel');
  container.append(panel);
  let disposed = false, triggers = [], showAudit = false, status = '', editing = false, preview = null, draft = TEMPLATE;

  const origin = (trigger) => {
    if (!trigger.origin) return KIND[trigger.kind];
    const who = ORIGIN[trigger.origin.kind] || trigger.origin.kind;
    return trigger.origin.id ? `${who} ${trigger.origin.id}` : who;
  };

  const remove = async (trigger, button) => {
    const accepted = await confirmWorkbenchAction({document:doc, owner:button, title:'删除触发器',
      message:`删除「${trigger.name}」？以后修改「${trigger.table}」时，这条规则将不再执行。删除会记入迁移账本。`});
    if (!accepted || disposed || !button.isConnected) return;
    button.disabled = true;
    try {
      await context.request('/api/triggers/delete', { name: trigger.name, requestId: `trigger-delete-${crypto.randomUUID()}` });
      status = `已删除 ${trigger.name}`;
      await load();
    } catch (error) {
      status = error.message;
      render();
    }
  };

  const card = (trigger) => {
    const article = make('article', null, 'trigger-card');
    article.dataset.kind = trigger.kind;
    const name = make('strong', trigger.name);
    name.title = trigger.name;
    const meta = make('small', [trigger.timing, trigger.event, trigger.table, origin(trigger)].filter(Boolean).join(' · '));
    const text = trigger.sources.length ? `${KIND[trigger.kind]}：${trigger.sources.join('、')}` : KIND[trigger.kind];
    const description = make('p', text, 'trigger-card-description');
    const scope = make('small', trigger.writes?.length ? `写入 ${trigger.writes.join('、')}` : '', 'trigger-card-scope');
    scope.title = [trigger.reads?.length ? `读取 ${trigger.reads.join('、')}` : '', scope.textContent].filter(Boolean).join('\n');
    const sql = make('code', trigger.sql);
    sql.title = trigger.sql;
    article.append(name, meta, description, scope, sql);
    if (trigger.removable) {
      const button = make('button', '删除', 'trigger-card-remove');
      button.addEventListener('click', () => remove(trigger, button));
      article.append(button);
    }
    return article;
  };

  const editor = () => {
    const form = make('div', null, 'trigger-editor');
    const area = make('textarea');
    area.value = draft;
    area.rows = 7;
    area.spellcheck = false;
    area.setAttribute('aria-label', '触发器 SQL');
    const actions = make('div', null, 'trigger-editor-actions');
    const check = make('button', '预览影响');
    check.addEventListener('click', async () => {
      const sql = draft;
      check.disabled = true;
      try {
        const result = await context.request('/api/triggers/preview', { sql });
        if (disposed || !editing || draft !== sql || !form.isConnected) return;
        preview = result;
        status = '';
      } catch (error) {
        if (disposed || !editing || draft !== sql || !form.isConnected) return;
        preview = null;
        status = error.message;
      } finally {
        check.disabled = false;
      }
      render();
    });
    const create = make('button', preview?.exists ? '替换' : '创建', 'primary');
    create.disabled = !preview;
    create.addEventListener('click', async () => {
      try {
        const done = await context.request('/api/triggers/create', {
          sql: draft, scopeHash: preview.scopeHash, replace: Boolean(preview.exists), requestId: `trigger-create-${crypto.randomUUID()}`,
        });
        status = `已创建 ${done.name}`;
        editing = false;
        preview = null;
        draft = TEMPLATE;
        await load();
      } catch (error) {
        status = error.message;
        render();
      }
    });
    const cancel = make('button', '取消');
    cancel.addEventListener('click', () => { editing = false; preview = null; render(); });
    actions.append(check, create, cancel);
    // Any edit invalidates the preview: creating needs the scope of exactly this SQL.
    area.addEventListener('input', () => {
      draft = area.value;
      preview = null;
      create.disabled = true;
      form.querySelector('.trigger-preview')?.remove();
    });
    form.append(area);
    if (preview) {
      const owned = preview.owners.filter((item) => item.entities.length)
        .map((item) => `${item.table}（${item.entities.join('、')}）`);
      const facts = make('dl', null, 'trigger-preview');
      for (const [term, value] of [
        ['触发器', `${preview.name} · ${preview.timing} ${preview.event} · ${preview.table}`],
        ['读取', preview.reads.join('、') || '无'], ['写入', preview.writes.join('、') || '无'],
        ['涉及插件的数据', owned.join('；') || '无'],
      ]) facts.append(make('dt', term), make('dd', value));
      form.append(facts);
    }
    form.append(actions);
    return form;
  };

  const render = () => {
    if (disposed) return;
    const audit = triggers.filter((item) => item.kind === 'audit').length;
    const shown = showAudit ? triggers : triggers.filter((item) => item.kind !== 'audit');
    const outside = triggers.filter((item) => item.kind === 'observed' || item.kind === 'unrecorded').length;
    const own = triggers.filter((item) => item.kind === 'user').length;
    const header = make('div', null, 'trigger-panel-header');
    const heading = make('div');
    const summary = `共 ${triggers.length} 个，其中平台写入记录 ${audit} 个${own ? `，用户或智能体添加 ${own} 个` : ''}${outside ? `，声明以外 ${outside} 个` : ''}。`;
    const hint = make('p', status || summary, 'action-hint');
    hint.setAttribute('role', 'status');
    heading.append(make('h3', 'SQLite 触发器'), hint);
    const tools = make('div', null, 'trigger-panel-tools');
    const add = make('button', '新建触发器');
    add.disabled = editing;
    add.addEventListener('click', () => { editing = true; status = ''; render(); });
    const toggle = make('button', showAudit ? '隐藏写入记录触发器' : '显示写入记录触发器');
    toggle.setAttribute('aria-pressed', String(showAudit));
    toggle.addEventListener('click', () => { showAudit = !showAudit; render(); });
    tools.append(add, toggle);
    header.append(heading, tools);
    const grid = make('div', null, 'trigger-card-grid');
    if (!shown.length) grid.append(make('div', '暂无 SQLite 触发器', 'trigger-empty'));
    shown.forEach((trigger) => grid.append(card(trigger)));
    panel.replaceChildren(header, ...(editing ? [editor()] : []), grid);
  };

  const load = () => context.request('/api/triggers').then((result) => { triggers = result.triggers; render(); })
    .catch((error) => { status = error.message; render(); });
  load();

  return {
    updatePresentation() {},
    dataChanged() {},
    dispose() { disposed = true; panel.remove(); },
  };
}
