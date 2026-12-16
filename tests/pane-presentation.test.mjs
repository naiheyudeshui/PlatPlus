import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaneSizeObserver, selectPresentation, viewNames } from '../platform/web/panePresentation.mjs';

const board = { name: 'board' };
const list = { name: 'list', when: { widthBelowPx: 360 } };
const size = (widthPx, heightPx = 500) => ({ widthPx, heightPx });
const view = name => ({ id: name, mode: name });

test('pane conditions use fractional CSS pixels and exact bounds', () => {
  assert.deepEqual(selectPresentation([list, board], size(359.9)), view('list'));
  assert.deepEqual(selectPresentation([list, board], size(360)), view('board'));
  const compact = { name: 'compact', when: { minWidthPx: 350, widthBelowPx: 500, minHeightPx: 200, heightBelowPx: 300 } };
  assert.deepEqual(selectPresentation([compact, board], size(350, 200)), view('compact'));
  assert.deepEqual(selectPresentation([compact, board], size(349.9, 200)), view('board'));
  assert.deepEqual(selectPresentation([compact, board], size(500, 200)), view('board'));
  assert.deepEqual(selectPresentation([compact, board], size(350, 199.9)), view('board'));
  assert.deepEqual(selectPresentation([compact, board], size(350, 300)), view('board'));
});

test('the first matching view wins, orientation still applies and names may repeat', () => {
  const first = { name: 'first', when: { orientation: 'square' } };
  const second = { name: 'second', when: { orientation: 'square' } };
  assert.deepEqual(selectPresentation([first, second, board], size(320, 300)), view('first'));
  assert.deepEqual(selectPresentation([second, first, board], size(320, 300)), view('second'));
  assert.deepEqual(selectPresentation([first, board], size(330, 300)), view('board'));
  const views = [{ name: 'compact', when: { heightBelowPx: 200 } }, { name: 'full', when: { minWidthPx: 600 } }, { name: 'compact' }];
  assert.deepEqual(selectPresentation(views, size(400, 500)), view('compact'));
  assert.deepEqual(viewNames(views), ['compact', 'full']);
});

test('manual selection precedes size and invalid or missing sizes fall back to the last view', () => {
  assert.deepEqual(selectPresentation([list, board], size(300), 'board'), view('board'));
  assert.deepEqual(selectPresentation([list, board], size(500), 'list'), view('list'));
  assert.deepEqual(selectPresentation([list, board], size(300), 'unknown'), view('list'));
  assert.deepEqual(selectPresentation([list, board], size(0)), view('board'));
  assert.deepEqual(selectPresentation([list, board], null), view('board'));
});

test('one observer batches separate panes, skips hidden panes and releases queued observations', () => {
  const seen = [];
  const watched = new Set();
  const frames = new Map();
  let emit, frameId = 0;
  const observer = createPaneSizeObserver({
    ResizeObserver: class {
      constructor(receive) { emit = receive; }
      observe(pane, options) { assert.equal(options.box, 'content-box'); watched.add(pane); }
      unobserve(pane) { watched.delete(pane); }
      disconnect() { watched.clear(); }
    },
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const a = { isConnected: true }, b = { isConnected: true };
  const unobserveA = observer.observe(a, value => seen.push(['a', value]));
  observer.observe(b, value => seen.push(['b', value]));
  const entry = (target, width) => ({ target, contentRect: { width, height: 400 } });
  const flush = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  };

  assert.equal(watched.size, 2);
  emit([entry(a, 350), entry(b, 600)]);
  emit([entry(a, 359.75)]);
  assert.deepEqual(seen, []);
  assert.equal(frames.size, 1);
  flush();
  assert.deepEqual(seen, [['a', size(359.75, 400)], ['b', size(600, 400)]]);

  emit([entry(a, 360), entry(b, 610)]);
  emit([entry(b, 0)]);
  unobserveA();
  flush();
  assert.equal(watched.size, 1);
  assert.equal(seen.length, 2);

  emit([entry(b, 610)]);
  observer.dispose();
  assert.equal(watched.size, 0);
  assert.equal(frames.size, 0);
});

test('missing ResizeObserver delivers the fallback', () => {
  const observer = createPaneSizeObserver({});
  let size;
  observer.observe({}, value => { size = value; })();
  assert.equal(size, null);
  observer.dispose();
});
