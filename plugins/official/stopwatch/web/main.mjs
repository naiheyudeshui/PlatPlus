/**
 * study.stopwatch pane: a total and its segments (ADR 0016).
 *
 * The study stopwatch shows laps; here a lap is a closed segment of the running total.
 * A task or node dropped on the pane becomes the subject of the running total, or starts
 * one when none runs; finishing closes the open segment and the total, and the registered
 * follow-up records the time in the task's worklog.
 */
import { PASS, mountStudyPanel } from '/platform/web/study/mount.mjs';
import { renderTimerPanel } from '/platform/web/study/studyTimers.mjs';

/** Closed segments as the laps the study stopwatch lists, newest first. */
export function laps(tree) {
  let total = 0;
  const result = [];
  for (const segment of [...(tree?.segments || [])].sort((a, b) => a.seq - b.seq)) {
    if (segment.status !== 'done') continue;
    total += segment.elapsed_seconds;
    result.push({ lap_number: segment.seq, split_seconds: segment.elapsed_seconds, total_seconds: total, recorded_at: segment.ended_at });
  }
  return result.reverse();
}

export function subjectText(tree) {
  if (!tree?.subject__plugin) return '';
  if (tree.subject__state === 'deleted') return `关联：${tree.subject__title || tree.subject__key}（来源已删除）`;
  if (tree.subject__state === 'unavailable') return '关联：来源暂不可用';
  return `关联：${tree.subject__title}`;
}

export function stopwatchApi(call, show = () => {}) {
  const state = async () => {
    const value = await call('watch.state', { args: {}, write: false });
    show(value.current);
    return { ...value, laps: laps(value.current) };
  };
  return async (path, payload) => {
    const url = new URL(path, 'http://pane');
    if (url.pathname !== '/api/study/time') return PASS;
    if (payload === undefined) return state();
    const action = payload.action;
    if (action === 'start') await call('watch.start', { args: {} });
    else {
      const current = (await call('watch.state', { args: {}, write: false })).current;
      if (!current) throw new Error('秒表尚未开始');
      const fn = { pause: 'watch.pause', resume: 'watch.resume', lap: 'watch.lap', reset: 'watch.reset', finish: 'watch.finish' }[action];
      if (!fn) throw new Error('秒表操作无效');
      await call(fn, { this: current.id, args: {} });
    }
    return state();
  };
}

export function mount(container, context) {
  const doc = container.ownerDocument;
  const bar = doc.createElement('div');
  bar.className = 'study-stopwatch-subject';
  const subject = doc.createElement('span');
  subject.className = 'study-time-subjects';
  // Finishing closes the open segment and the total; the follow-up registered for a dragged
  // task then writes its worklog (redesign 6.4).
  const finish = doc.createElement('button');
  finish.type = 'button';
  finish.textContent = '结束并记录';
  finish.hidden = true;
  bar.append(subject, finish);
  let panel = null, running = null;
  finish.addEventListener('click', async () => {
    if (!running) return;
    finish.disabled = true;
    try {
      await context.call('watch.finish', { this: running.id, args: {} });
      panel?.refreshContext?.();
    } catch (error) { subject.textContent = error.message; }
    finally { finish.disabled = false; }
  });
  const show = current => {
    running = current;
    finish.hidden = !current;
    // The running total is where a dropped row attaches; without one a drop starts it.
    if (panel) {
      panel.dataset.ppModule = 'stopwatch';
      if (current) panel.dataset.ppKey = current.id; else delete panel.dataset.ppKey;
    }
    subject.textContent = subjectText(current);
    bar.hidden = !current && !subject.textContent;
  };
  const mounted = mountStudyPanel(container, context, renderTimerPanel, {
    api: stopwatchApi(context.call, show), extra: { kind: 'stopwatch', mode: context.presentation.mode },
  });
  panel = container.querySelector('.productivity-panel');
  panel.dataset.ppModule = 'stopwatch';
  bar.hidden = true;
  container.prepend(bar);
  return mounted;
}
