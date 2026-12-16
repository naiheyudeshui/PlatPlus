export const TASKS_PATH = '/api/study/tasks';
export const TASK_CHANGED = 'study:tasks-changed';
export const TASK_STATES = [['needs_action','待完成'],['in_progress','进行中'],['completed','完成'],['cancelled','取消']];
export const TASK_QUADRANTS = {
  '11': '重要 · 高优先', '10': '重要 · 低优先',
  '01': '不重要 · 高优先', '00': '不重要 · 低优先',
};
export const TASK_QUADRANT_ORDER = ['11', '10', '01', '00'];
export const taskQuadrant = item => `${Number(item?.importance >= .5)}${Number(item?.priority >= .5)}`;
export const taskRequestId = () => globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const taskCommand = (op, item, extra = {}) => ({ op, request_id: taskRequestId(), ...(item ? { id:item.id || item.item_id, expected_updated_at:item.updated_at } : {}), ...extra });
export function notifyTasks(document, detail = {}) {
  document.dispatchEvent(new document.defaultView.CustomEvent(TASK_CHANGED,{detail}));
  document.dispatchEvent(new document.defaultView.CustomEvent('study:schedule-changed',{detail}));
}
