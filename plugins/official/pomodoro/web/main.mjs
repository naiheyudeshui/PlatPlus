/**
 * study.pomodoro pane: the study countdown over this plugin's sessions and projects (ADR 0016).
 *
 * A task or node dropped on the timer is a prefill: the host keeps the blackboard and the
 * pane starts the session with it, so the session keeps a reference to what was dropped
 * (its current title, or 来源已删除) and the registered follow-up writes the worklog.
 */
import { PASS, mountStudyPanel } from '/platform/web/study/mount.mjs';
import { renderTimerPanel } from '/platform/web/study/studyTimers.mjs';

const REF_KIND = { 'study.tasks': 'schedule.item', 'study.mindmap': 'knowledge.node' };

/** The subject a session keeps, as the refs and labels the study timer shows. */
export function withSubject(session) {
  if (!session?.subject__plugin) return session;
  const kind = REF_KIND[session.subject__plugin] || session.subject__plugin;
  const ref = `${kind}:${session.subject__key}`;
  const title = session.subject__state === 'deleted' ? `${session.subject__title || ''}（来源已删除）`
    : session.subject__state === 'unavailable' ? '来源暂不可用' : session.subject__title;
  return { ...session, subject_refs: [ref], subjects: [{ ref, label: title }] };
}

export function pomodoroApi(call, request) {
  let prepared = null;   // {board, item}: a drop the pane has not started yet
  const labels = new Map();
  const state = async () => {
    const value = await call('timer.state', { args: { history: 20 }, write: false });
    const result = { ...value, current: withSubject(value.current), history: (value.history || []).map(withSubject), laps: [] };
    for (const session of [result.current, ...result.history]) {
      if (session?.subject__key) labels.set(String(session.subject__key), session.subject__title);
    }
    return result;
  };
  const current = async () => (await call('timer.state', { args: {}, write: false })).current;
  const drop = async () => {
    if (prepared) await request('/api/v2/board/drop', { board: prepared.board }, { quiet: true }).catch(() => {});
    prepared = null;
  };
  async function act(body) {
    const action = body.action;
    if (action === 'start') {
      const args = { task_text: body.task_text || '', project_id: body.project_id || null,
                     ...(body.planned_seconds ? { planned_seconds: body.planned_seconds } : {}) };
      if (prepared && body.subject_refs) {
        await call('timer.start', { args: { ...args, subject: prepared.subject }, board: prepared.board });
        prepared = null;
      } else {
        await drop();
        await call('timer.start', { args });
      }
    } else if (action === 'update') {
      await call('session.edit', { this: body.id, args: { task_text: body.task_text, note_text: body.note_text, project_id: body.project_id || null } });
    } else {
      const session = await current();
      if (!session) throw new Error('没有进行中的计时');
      const fn = { pause: 'timer.pause', resume: 'timer.resume', complete: 'timer.finish', abandon: 'timer.abandon' }[action];
      if (!fn) throw new Error('番茄钟不支持这个操作：' + action);
      await call(fn, { this: session.id, args: {} });
    }
    return state();
  }
  async function project(body) {
    if (body.action === 'save') await call('project.save', { args: Object.fromEntries(['id', 'name', 'color'].filter(key => body[key] != null).map(key => [key, body[key]])) });
    else if (body.action === 'archive' || body.action === 'restore') await call('project.archive', { this: body.id, args: { archived: body.action === 'archive' } });
    else throw new Error('项目操作无效');
    return state();
  }
  const api = async (path, payload) => {
    const url = new URL(path, 'http://pane');
    if (url.pathname === '/api/study/time') return payload === undefined ? state() : act(payload);
    if (url.pathname === '/api/study/time/project') return project(payload);
    // The prepared row: what the drop filled in, checked by the host when the session starts.
    if (url.pathname === '/api/study/tasks' && prepared && url.searchParams.get('id') === prepared.item.id) return { items: [prepared.item], total: 1 };
    if (url.pathname.startsWith('/api/study/node/')) {
      const title = labels.get(decodeURIComponent(url.pathname.split('/').pop()));
      if (title) return { node: { title } };
      const error = new Error('未找到');
      error.status = 404;
      throw error;
    }
    return PASS;
  };
  api.prefill = async (result, prepare) => {
    await drop();
    const subject = result.prefill?.subject || {};
    prepared = { board: result.board, subject,
                 item: { id: String(result.source.key), title: subject.title || result.source.label || '', status: 'needs_action',
                         duration_min: subject.duration_min || null, category_id: null } };
    await prepare({ item: prepared.item });
  };
  return api;
}

export function mount(container, context) {
  const api = pomodoroApi(context.call, context.request);
  let prepare = null;
  const mounted = mountStudyPanel(container, context, renderTimerPanel, {
    api, extra: { kind: 'pomodoro', mode: context.presentation.mode,
      interactions: context.gestures && { start: context.gestures.start, handle: (name, callback) => {
        if (name === 'timer.prepare') prepare = callback;
        return () => { if (prepare === callback) prepare = null; };
      } } },
  });
  const release = context.gestures?.onPrefill('timer', result => {
    if (!prepare) throw new Error('番茄钟尚未就绪');
    return api.prefill(result, prepare);
  });
  return { ...mounted, dispose() { release?.(); mounted.dispose(); } };
}
