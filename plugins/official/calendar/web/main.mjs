/**
 * study.calendar pane: the study calendar over this plugin's events (ADR 0016).
 *
 * Bound to the task table the events are the tasks; on its own the calendar keeps its own
 * events. Either way the pane calls only event.* functions; a resize is the stretch the
 * host registered (event.resize), a task dropped on the time grid runs event.place.
 */
import { mountStudyPanel, numericParams, unsupported } from '/platform/web/study/mount.mjs';
import { renderCalendarPanel } from '/platform/web/study/studyCalendarPlugin.mjs';


/** An event as the row the study calendar draws. */
export function eventItem(event) {
  return { ...event, item_id: event.id, occurrence_key: event.start_at || '', status: 'needs_action', rrule: '',
           category_id: null, tags: [], importance: 0, priority: 0, note: '', recurring: false };
}

export function calendarApi(call, stretch) {
  const read = args => call('event.list', { args, write: false });
  async function update(payload) {
    const values = payload.values || {}, id = payload.id;
    const current = (await call('event.get', { this: id, args: {}, write: false })).event;
    if (payload.expected_updated_at && current.updated_at !== payload.expected_updated_at) {
      const error = new Error('日程已更新，请刷新后重试');
      error.status = 409;
      throw error;
    }
    const start = values.start_at || current.start_at;
    if ('start_at' in values && !values.start_at) await call('event.unschedule', { this: id, args: {} });
    // Dragging an edge (only the end, or the start with the end) is the stretch the host registered.
    else if (values.plan_end && start?.includes('T')) await stretch('eventBlock', id, { start_at: start, plan_end: values.plan_end });
    else {
      const args = {};
      if (values.title != null && values.title !== current.title) args.title = values.title;
      if (values.start_at != null) args.start_at = values.start_at;
      if (values.duration_min != null) args.duration_min = values.duration_min;
      if (Object.keys(args).length) await call('event.edit', { this: id, args });
    }
    return { item: eventItem((await call('event.get', { this: id, args: {}, write: false })).event) };
  }
  return async (path, payload) => {
    const url = new URL(path, 'http://pane');
    if (url.pathname !== '/api/study/tasks') return unsupported(path);
    if (payload !== undefined) {
      if (payload.op !== 'task.update') throw new Error('日历只能修改日程的标题和时间');
      return update(payload);
    }
    const params = url.searchParams;
    if (params.get('id')) {
      const { event } = await call('event.get', { this: params.get('id'), args: {}, write: false });
      return { items: [eventItem(event)], total: 1, categories: [], tags: [] };
    }
    if (params.get('search')) {
      const result = await read({ search: params.get('search') });
      return { items: result.events.map(eventItem), total: result.total, categories: [], tags: [] };
    }
    const args = numericParams(params, ['from', 'to']);
    const result = await read(args);
    const items = result.events.map(eventItem);
    return { items, calendar_items: items, total: items.length, categories: [], tags: [] };
  };
}

/** A task placed by a drop: the calendar keeps it for undo and says it was saved. */
export const placed = call => async (value, handlers) => {
  const { event } = await call('event.get', { this: value.id, args: {}, write: false });
  await handlers.get('task.schedule')?.({ item: eventItem(event), before: value.before });
};

export function mount(container, context) {
  return mountStudyPanel(container, context, renderCalendarPanel, {
    api: calendarApi(context.call, context.stretch),
    results: { 'study.calendar:event.place': placed(context.call) },
  });
}
