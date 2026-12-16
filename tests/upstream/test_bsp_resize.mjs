import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createBspWorkspaceRenderer } from "../../platform/web/bspWorkspaceRenderer.mjs";
import { createLeaf, splitLeaf } from "../../platform/web/bspLayout.mjs";

function fixture(onRatioChange, orientation = "vertical") {
  const dom = new JSDOM('<div id="host"></div>');
  const host = dom.window.document.querySelector('#host');
  const root = splitLeaf(createLeaf('a', 'a', 'a'), 'a', orientation === 'vertical' ? 'right' : 'bottom', 'b', 'b');
  const renderer = createBspWorkspaceRenderer({ container: host, renderLeaf: () => null, onRatioChange });
  renderer.render(root);
  const split = host.querySelector('.wb-bsp-split');
  split.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 });
  const splitter = host.querySelector('.wb-bsp-splitter');
  const fire = (type, position, pointerId = 1) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: position, clientY: position, pointerId, button: 0 });
    (type === 'pointerdown' ? splitter : dom.window).dispatchEvent(event);
  };
  return { dom, renderer, fire, first: split.firstElementChild,
    dispose() { renderer.dispose(); dom.window.close(); } };
}

for (const orientation of ['vertical', 'horizontal']) {
  test(`${orientation}: pointerup retains the final width throughout a delayed save`, async () => {
    let resolve, called = 0;
    const saved = new Promise(done => { resolve = done; });
    const ui = fixture(() => { called++; return saved; }, orientation);
    try {
      ui.fire('pointerdown', 500); ui.fire('pointermove', 800);
      assert.equal(ui.first.style.flexBasis, '80%');
      ui.fire('pointerup', 800);
      assert.equal(ui.first.style.flexBasis, '80%', 'must not restore the old 50% while saving');
      assert.equal(called, 1);
      resolve(); await saved;
      assert.equal(ui.first.style.flexBasis, '80%');
    } finally { ui.dispose(); }
  });
}

test('cancel restores the previous ratio without saving; other pointers cannot finish a gesture', () => {
  let called = 0;
  const ui = fixture(() => called++);
  try {
    ui.fire('pointerdown', 500); ui.fire('pointermove', 800);
    ui.fire('pointermove', 200, 2); ui.fire('pointerup', 200, 2);
    assert.equal(ui.first.style.flexBasis, '80%');
    assert.equal(called, 0);
    ui.fire('pointercancel', 800);
    assert.equal(ui.first.style.flexBasis, '50%');
    assert.equal(called, 0);
    ui.fire('pointermove', 200); ui.fire('pointerup', 200);
    assert.equal(ui.first.style.flexBasis, '50%');
  } finally { ui.dispose(); }
});

test('a splitter drag suppresses native selection only until the gesture ends', () => {
  const ui = fixture(() => {});
  const doc = ui.dom.window.document;
  const selectText = () => ui.first.dispatchEvent(new ui.dom.window.Event('selectstart', { bubbles: true, cancelable: true }));
  try {
    assert.equal(selectText(), true);
    ui.fire('pointerdown', 500);
    assert.equal(selectText(), false);
    ui.fire('pointerup', 600);
    assert.equal(selectText(), true);
    ui.fire('pointerdown', 600);
    ui.fire('pointercancel', 650);
    assert.equal(selectText(), true);
  } finally { ui.dispose(); }
});

test('save failure rolls back once, but an older rejection cannot reset a newer gesture', async () => {
  const pending = [];
  const ui = fixture(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  try {
    ui.fire('pointerdown', 500); ui.fire('pointermove', 800); ui.fire('pointerup', 800);
    pending[0].reject(new Error('offline')); await Promise.resolve(); await Promise.resolve();
    assert.equal(ui.first.style.flexBasis, '50%');
    ui.fire('pointerdown', 500); ui.fire('pointermove', 700); ui.fire('pointerup', 700);
    ui.fire('pointerdown', 700); ui.fire('pointermove', 600);
    pending[1].reject(new Error('old request')); await Promise.resolve(); await Promise.resolve();
    assert.equal(ui.first.style.flexBasis, '60%');
    ui.fire('pointercancel', 600);
    assert.equal(ui.first.style.flexBasis, '70%');
  } finally { ui.dispose(); }
});

test('lost capture and window blur cancel; disposal removes the active resize listeners', () => {
  let called = 0;
  const ui = fixture(() => called++);
  try {
    for (const ending of ['lostpointercapture', 'blur']) {
      ui.fire('pointerdown', 500); ui.fire('pointermove', 800);
      if (ending === 'blur') ui.dom.window.dispatchEvent(new ui.dom.window.Event('blur'));
      else {
        const event = new ui.dom.window.Event(ending);
        Object.assign(event, { pointerId: 1 });
        ui.dom.window.document.querySelector('.wb-bsp-splitter').dispatchEvent(event);
      }
      assert.equal(ui.first.style.flexBasis, '50%');
      assert.equal(called, 0);
    }
    ui.fire('pointerdown', 500); ui.fire('pointermove', 700);
    ui.renderer.dispose();
    ui.fire('pointermove', 900); ui.fire('pointerup', 900);
    assert.equal(called, 0);
    assert.equal(ui.first.style.flexBasis, '50%');
  } finally { ui.dispose(); }
});
