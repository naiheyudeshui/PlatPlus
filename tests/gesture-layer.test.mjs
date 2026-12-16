import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createGestureLayer} from '../platform/web/gestureLayer.mjs';

function fixture() {
  const dom = new JSDOM(`<main>
    <section id="a"><article id="a1" data-pp-module="taskCard" data-pp-key="t1"></article>
      <article id="a2" data-pp-module="taskCard" data-pp-key="t2"></article></section>
    <section id="b"><article id="b1" data-pp-module="taskCard" data-pp-key="t3"></article></section>
  </main>`);
  const doc = dom.window.document;
  const calls = [];
  const layer = createGestureLayer(doc, {
    request: async (path, payload) => { calls.push({path, payload}); return {results: []}; },
    choose: async () => null,
  });
  const paneA = layer.attach(doc.querySelector('#a'), {pluginId: 'study.tasks', instanceId: 'a'});
  layer.attach(doc.querySelector('#b'), {pluginId: 'study.tasks', instanceId: 'b'});
  const spec = {
    id: 'study.tasks.taskCard>study.tasks.taskCard:drop:task.reorder',
    gesture: 'drop', effective: true,
    source: {plugin: 'study.tasks', module: 'taskCard'},
    target: {plugin: 'study.tasks', module: 'taskCard'},
    calls: [{function: 'study.tasks:task.reorder', this: 'source',
             args: {anchor_id: {from: 'target', field: 'key'}, placement: {from: 'gesture', field: 'placement'}}}],
    keep: [],
  };
  layer.update([spec]);
  return {dom, doc, layer, paneA, calls, spec};
}

test('a module can drop on another instance of itself and the host receives both keys', async () => {
  const f = fixture();
  await f.paneA.perform(f.doc.querySelector('#a1'), f.doc.querySelector('#b1'), {placement: 'after'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, '/api/v2/gesture');
  assert.deepEqual(f.calls[0].payload.source, {plugin: 'study.tasks', module: 'taskCard', key: 't1'});
  assert.deepEqual(f.calls[0].payload.target, {plugin: 'study.tasks', module: 'taskCard', key: 't3'});
  assert.deepEqual(f.calls[0].payload.values, {placement: 'after'});
  f.layer.dispose(); f.dom.window.close();
});

test('the same row is not a target for itself, while a sibling row is', async () => {
  const f = fixture();
  assert.equal(await f.paneA.perform(f.doc.querySelector('#a1'), f.doc.querySelector('#a1'), {placement: 'inside'}), null);
  assert.equal(f.calls.length, 0);
  await f.paneA.perform(f.doc.querySelector('#a1'), f.doc.querySelector('#a2'), {placement: 'before'});
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].payload.values, {placement: 'before'});
  f.layer.dispose(); f.dom.window.close();
});

test('update replaces the effective registry, so a disabled interaction stops matching', async () => {
  const f = fixture();
  f.layer.update([{...f.spec, effective: false}]);
  assert.equal(await f.paneA.perform(f.doc.querySelector('#a1'), f.doc.querySelector('#b1'), {placement: 'after'}), null);
  assert.equal(f.calls.length, 0);
  f.layer.dispose(); f.dom.window.close();
});

