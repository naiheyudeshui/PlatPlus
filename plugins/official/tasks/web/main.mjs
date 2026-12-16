/**
 * study.tasks pane: the study task workspace, calling this plugin's own functions (ADR 0016).
 *
 * The workspace was written against study-kb's task endpoint; `tasksApi` answers those
 * requests with task.* functions so the panel keeps every feature without knowing the host.
 */
import { mountStudyPanel, numericParams, unsupported } from '/platform/web/study/mount.mjs';
import { renderTaskWorkspace } from '/platform/web/study/studyTaskWorkspace.mjs';

const LIST_ARGS = ['archived', 'status', 'include_closed', 'category_id', 'parent_id', 'tag_id', 'quadrant', 'search', 'time',
                   'from', 'to', 'calendar', 'with_ancestors', 'today', 'limit', 'offset'];
const SERIES_FIELDS = ['title', 'note', 'start_at', 'due_at', 'plan_end', 'all_day', 'duration_min', 'rrule', 'repeat_from',
                       'category_id', 'importance', 'priority'];

export async function listTasks(call, params) {
  if (params.get('id')) {
    const [list, detail] = await Promise.all([call('task.list', { args: { limit: 1, include_closed: true }, write: false }),
      call('task.get', { this: params.get('id'), args: {}, write: false })]);
    return { ...list, items: [detail.item], total: 1 };
  }
  return call('task.list', { args: numericParams(params, LIST_ARGS), write: false });
}

/** A study-kb schedule editor body as task values. */
export function seriesValues(body) {
  const values = {};
  for (const field of SERIES_FIELDS) if (field in body) values[field] = body[field];
  if ('estimate_min' in body && !('duration_min' in body)) values.duration_min = body.estimate_min;
  return values;
}

/**
 * 把任务窗格发出的命令交给宿主（REQ-DEV-001）。
 * 新增任务时传入 values 和可选的 parent_id，返回宿主调用结果。保存失败交回界面提示。
 * @param {Function} call 宿主为当前窗格提供的插件函数调用入口。
 * @returns {Function} 供任务面板调用的请求函数。
 */
export function tasksApi(call) {
  const one = (fn, payload, args = {}) => call(fn, { this: payload.id, args, expected: payload.expected_updated_at });
  const commands = {
    'task.create': payload => call('task.create', { args: { values: payload.values || {}, ...(payload.parent_id ? { parent_id: payload.parent_id } : {}) } }),
    'task.create_child': payload => call('task.create', { args: { values: payload.values || {}, parent_id: payload.parent_id } }),
    'task.update': payload => one('task.update', payload, { values: payload.values || {} }),
    'task.set_status': payload => one('task.setStatus', payload, { status: payload.status }),
    'quadrant.set': payload => one('task.setQuadrant', payload, { importance: payload.importance, priority: payload.priority }),
    'importance.set': payload => one('task.update', payload, { values: { importance: payload.value } }),
    'priority.set': payload => one('task.update', payload, { values: { priority: payload.value } }),
    'category.set': payload => one('task.assignCategory', payload, { category_id: payload.value ?? null }),
    'task.reparent': payload => payload.anchor_id
      ? one('task.reorder', payload, { anchor_id: payload.anchor_id, placement: payload.placement })
      : one('task.reparent', payload, { parent_id: payload.parent_id ?? null, ...(payload.sort_order != null ? { sort_order: payload.sort_order } : {}) }),
    'task.reorder': payload => one('task.reorder', payload, { anchor_id: payload.anchor_id, placement: payload.placement }),
    'task.archive': payload => one('task.archive', payload),
    'task.restore': payload => one('task.restore', payload),
    'task.delete': payload => one('task.delete', payload, { mode: payload.mode || 'promote' }),
    'tag.add': payload => one('task.addTag', payload, { tag_id: payload.tag_id }),
    'tag.remove': payload => one('task.removeTag', payload, { tag_id: payload.tag_id }),
    'dependency.add': payload => one('task.addDependency', payload, { successor_id: payload.successor_id, lag_min: payload.lag_min ?? 0 }),
    'dependency.remove': payload => one('task.removeDependency', payload, { successor_id: payload.successor_id }),
    'worklog.create': payload => call('worklog.record', { this: payload.task_id, args: { work: payload.values || {}, source: 'manual' } }),
    'worklog.update': payload => call('worklog.update', { this: payload.worklog_id, args: { values: payload.values || {} } }),
    'worklog.delete': payload => call('worklog.delete', { this: payload.worklog_id, args: {} }),
    'category.save': payload => call('category.save', { args: dictionary(payload) }),
    'category.archive': payload => call('category.archive', { this: payload.id, args: {} }),
    'category.reorder': payload => call('category.reorder', { this: payload.id, args: { before_id: payload.before_id ?? null } }),
    'tag.save': payload => call('tag.save', { args: dictionary(payload) }),
    'tag.archive': payload => call('tag.archive', { this: payload.id, args: {} }),
    'tag.reorder': payload => call('tag.reorder', { this: payload.id, args: { before_id: payload.before_id ?? null } }),
  };
  const schedule = {
    complete: payload => one('occurrence.finish', payload, { occurrence_key: payload.occurrence_key, status: 'completed' }),
    skip: payload => one('occurrence.finish', payload, { occurrence_key: payload.occurrence_key, status: 'skipped' }),
    reopen: payload => one('occurrence.reopen', payload, { occurrence_key: payload.occurrence_key }),
    move: payload => one('occurrence.move', payload, { occurrence_key: payload.occurrence_key, start_at: payload.start_at }),
    create: payload => call('task.create', { args: { values: seriesValues(payload) } }),
    update: payload => one('task.update', payload, { values: seriesValues(payload.values || payload) }),
    delete: payload => one('task.delete', payload, { mode: 'promote' }),
    cancel: payload => one('task.setStatus', payload, { status: 'cancelled' }),
  };
  return async (path, payload) => {
    const url = new URL(path, 'http://pane');
    if (url.pathname === '/api/study/tasks') {
      if (payload === undefined) return listTasks(call, url.searchParams);
      const command = commands[payload.op];
      if (!command) throw new Error('任务列表不支持这个操作：' + payload.op);
      return command(payload);
    }
    if (url.pathname === '/api/study/schedule') {
      if (payload === undefined) {
        const result = await call('task.list', { args: { from: url.searchParams.get('from'), to: url.searchParams.get('to'),
          calendar: true, include_closed: true, limit: 200 }, write: false });
        return { occurrences: result.calendar_items || [], items: result.items, today: result.today };
      }
      const action = schedule[payload.op];
      if (!action) throw new Error('任务列表不支持这个日程操作：' + payload.op);
      return action(payload);
    }
    return unsupported(path);
  };
}

const dictionary = payload => Object.fromEntries(['id', 'name', 'color'].filter(key => payload[key] != null).map(key => [key, payload[key]]));

export function mount(container, context) {
  return mountStudyPanel(container, context, renderTaskWorkspace, { api: tasksApi(context.call) });
}
