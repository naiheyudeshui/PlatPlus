import test from 'node:test';
import assert from 'node:assert/strict';
import {createLeaf,splitLeaf,removeLeaf,normalizeLayout,validateLayout,walkLeaves} from '../platform/web/bspLayout.mjs';
import {applyBspDrop} from '../platform/web/bspDrop.mjs';

test('moving an instance retains identity and closing collapses its split',()=>{
  const tree=splitLeaf(createLeaf('example.hello','a','a'),'a','right','example.hello','b');
  const moved=applyBspDrop(tree,'a','leaf-b','bottom');
  assert.equal(validateLayout(moved.tree,new Set(['example.hello'])).valid,true);
  assert.deepEqual(walkLeaves(moved.tree).map(x=>x.instanceId).sort(),['a','b']);
  const closed=removeLeaf(moved.tree,'leaf-b');
  assert.equal(closed.kind,'leaf');assert.equal(closed.instanceId,'a');
});
test('layout loading repairs ratios but rejects plugins unavailable to this host',()=>{
  const tree=splitLeaf(createLeaf('unknown','a','a'),'a','right','example.hello','b');tree.ratio=3;
  const normalized=normalizeLayout(tree);
  assert.ok(normalized.ratio<1);
  assert.equal(validateLayout(normalized,new Set(['example.hello'])).valid,false);
});
