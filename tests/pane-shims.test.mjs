// The platplus/2 panes reuse the study UI kit; each answers the kit's requests with its own
// functions (ADR 0016, redesign 9.6). The gesture layer names what a drop or a help drop points at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { calendarApi, placed } from '/plugins/study.calendar/web/main.mjs';
import { laps, subjectText } from '/plugins/study.stopwatch/web/main.mjs';
import { withSubject } from '/plugins/study.pomodoro/web/main.mjs';
import { treeResult } from '/plugins/study.mindmap/web/main.mjs';
import { mountStudyPanel } from '/platform/web/study/mount.mjs';
import { createGestureLayer } from '/platform/web/gestureLayer.mjs';

const EVENT = { id: 'e1', title: '读书', start_at: '2026-12-14T09:00', plan_end: '2026-12-14T09:40', duration_min: 40,
                updated_at: 'v1' };

function recorder(event = EVENT) {
  const calls = [], stretches = [];
  const call = async (fn, options) => {
    calls.push([fn, options.this ?? null, options.args]);
    return fn === 'event.get' ? { event } : fn === 'event.list' ? { events: [event], total: 1 } : {};
  };
  const stretch = async (module, key, values) => { stretches.push([module, key, values]); };
  return { calls, stretches, api: calendarApi(call, stretch) };
}
const update = (api, values, expected = 'v1') => api('/api/study/tasks', { op: 'task.update', id: 'e1', expected_updated_at: expected, values });
const writes = calls => calls.filter(([fn]) => fn !== 'event.get');

test('dragging only the end of an event is the registered stretch from its current start', async () => {
  const { calls, stretches, api } = recorder();
  await update(api, { plan_end: '2026-12-14T10:00' });
  assert.deepEqual(stretches, [['eventBlock', 'e1', { start_at: '2026-12-14T09:00', plan_end: '2026-12-14T10:00' }]]);
  assert.deepEqual(writes(calls), []);
});

test('moving, clearing and renaming call the calendar functions', async () => {
  let { calls, stretches, api } = recorder();
  await update(api, { start_at: '2026-12-14T11:00' });
  assert.deepEqual(writes(calls), [['event.edit', 'e1', { start_at: '2026-12-14T11:00' }]]);
  ({ calls, api } = recorder());
  await update(api, { start_at: null, plan_end: null });
  assert.deepEqual(writes(calls), [['event.unschedule', 'e1', {}]]);
  ({ calls, stretches, api } = recorder());
  await update(api, { title: '精读' });
  assert.deepEqual(writes(calls), [['event.edit', 'e1', { title: '精读' }]]);
  assert.deepEqual(stretches, []);
});

test('an edit prepared on an older version is refused before anything is written', async () => {
  const { calls, api } = recorder();
  await assert.rejects(update(api, { title: 'x' }, 'v0'), error => error.status === 409);
  assert.deepEqual(writes(calls), []);
});

test('a placement by a drop reaches the calendar undo handler', async () => {
  const { calls } = recorder();
  const call = async (fn, options) => { calls.push([fn, options.this]); return { event: EVENT }; };
  const seen = [];
  await placed(call)({ id: 'e1', before: { start_at: null } }, new Map([['task.schedule', value => seen.push(value)]]));
  assert.equal(seen[0].item.id, 'e1');
  assert.deepEqual(seen[0].before, { start_at: null });
});

test('the study panels read a stopwatch tree, a linked subject and attached tasks', () => {
  const tree = { segments: [{ seq: 1, status: 'done', elapsed_seconds: 60, ended_at: 'a' },
                            { seq: 2, status: 'done', elapsed_seconds: 30, ended_at: 'b' },
                            { seq: 3, status: 'running', elapsed_seconds: 5 }] };
  assert.deepEqual(laps(tree).map(lap => [lap.lap_number, lap.total_seconds]), [[2, 90], [1, 60]]);
  assert.equal(subjectText({ subject__plugin: 'study.tasks', subject__title: '读书', subject__state: 'ok' }), '关联：读书');
  assert.match(subjectText({ subject__plugin: 'study.tasks', subject__key: 'T1', subject__state: 'deleted' }), /来源已删除/);
  const session = withSubject({ id: 's', subject__plugin: 'study.tasks', subject__key: 'T1', subject__title: '读书', subject__state: 'ok' });
  assert.deepEqual(session.subject_refs, ['schedule.item:T1']);
  const tree2 = treeResult([{ id: 'n1', parent_id: null, title: '根', sort_order: 0, status: 'active', item_type: 'node',
                              tasks: JSON.stringify([{ plugin: 'study.tasks', key: 'T1', title: '读书', state: 'ok' }]) }]);
  assert.ok(JSON.stringify(tree2).includes('读书'));
});

test('a gesture result goes to the handler the panel registered for it, other changes reload', async () => {
  const dom = new JSDOM('<div id="pane"></div>');
  const container = dom.window.document.querySelector('#pane');
  let reloads = 0, handled = null;
  const render = (panel, { interactions }) => {
    interactions.handle('task.schedule', value => { handled = value; });
    panel.refresh = () => { reloads += 1; };
  };
  const context = { presentation: { mode: 'full' }, gestures: { alias() {}, slot() {}, start() {} }, request: async () => ({}) };
  const mounted = mountStudyPanel(container, context, render, {
    api: async () => ({}), results: { 'study.calendar:event.place': (value, handlers) => handlers.get('task.schedule')(value) },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  mounted.dataChanged({ gesture: { results: [{ function: 'study.calendar:event.place', value: { id: 'e1' } }] } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual([handled, reloads], [{ id: 'e1' }, 0]);
  mounted.dataChanged({ tables: {} });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(reloads, 1);
  mounted.dispose();
});

test('a help drop preserves both the control and its containing module, only inside platplus/2 panes', () => {
  const dom = new JSDOM(`<section id="tasks"><div data-pp-module="taskForm"><button data-pp-op="task.create"><span id="label">新增</span></button></div>
    <article data-pp-module="taskCard" data-pp-key="T1"><b id="title">读书</b></article></section><p id="outside">x</p>`);
  const document = dom.window.document;
  const layer = createGestureLayer(document, { request: async () => ({}), choose: async () => null });
  layer.attach(document.querySelector('#tasks'), { pluginId: 'study.tasks', instanceId: 'tasks-1' });
  const at = id => layer.helpTarget(document.querySelector(id));
  assert.deepEqual(at('#label'), {pluginId: 'study.tasks', instanceId: 'tasks-1', targetId: 'task.create', moduleId: 'taskForm',
    element: document.querySelector('button')});
  assert.deepEqual(at('#title'), {pluginId: 'study.tasks', instanceId: 'tasks-1', targetId: 'taskCard', moduleId: 'taskCard',
    element: document.querySelector('article')});
  assert.equal(at('#outside'), null);
  layer.dispose();
});
