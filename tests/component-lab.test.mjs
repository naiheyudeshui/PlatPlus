import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {checkDesign, mountDesign} from '../platform/web/designRuntime.mjs';
import {allBlocks, designHistory, duplicate, place, projectTemplate} from '../plugins/official/component-lab/web/design.mjs';
import {pluginFiles, zipPlugin} from '../plugins/official/component-lab/web/export.mjs';
import {componentInventory as catalog} from '../plugins/official/component-lab/web/componentInventory.mjs';

test('designer accepts only the toolbar slots named in the catalog, and undo/redo preserves identity', () => {
  const history = designHistory(projectTemplate(catalog), catalog);
  const [toolbar] = history.design.blocks;
  const add = slot => history.edit(draft => place(draft.blocks, catalog, {id:'wb.button'}, {parent:toolbar.key, slot}));
  assert.throws(() => add('right'), /不能放在这里/);
  assert.equal(history.canUndo, false);
  const key = add('center');
  history.undo();
  assert.equal(history.design.blocks[0].slots.center.length, 1);
  history.redo();
  assert.equal(history.design.blocks[0].slots.center[1].key, key);
  history.edit(design => duplicate({list:design.blocks, index:0, block:design.blocks[0]}));
  const blocks = allBlocks(history.design.blocks);
  assert.equal(blocks.length, new Set(blocks.map(b => b.key)).size);
  history.edit(draft => place(draft.blocks, catalog, {key}, {before:toolbar.key}));
  assert.equal(history.design.blocks[0].key, key);
});

test('an imported toolbar can omit empty slots and receive its first action', () => {
  const design = projectTemplate(catalog);
  const bar = design.blocks[0];
  bar.slots = {};
  checkDesign(design, catalog);
  const key = place(design.blocks, catalog, {id:'wb.button'}, {parent:bar.key, slot:'left'});
  assert.equal(bar.slots.left[0].key, key);
  checkDesign(design, catalog);
});

test('untrusted layouts cannot add unregistered factories, event code, or escape the plugin directory', () => {
  for (const corrupt of [
    d => { d.id = '../test'; },
    d => { d.image = {assetId:'external'}; },
    d => { d.blocks[1].onclick = 'unknown'; },
    d => { d.blocks[0].props.onclick = 'runSomething()'; },
    d => { d.blocks[0].slots.left[0].props.icon = 'unknown'; },
    d => { d.blocks[0].slots.center[0].treeTarget = 'removed'; },
    d => { d.blocks[0].slots.right[0].id = 'wb.search-box'; },
    d => { d.blocks[0].version = '0.0.0'; },
    d => { d.blocks[1].layout.width = -10; },
    d => { d.blocks[1].key = d.blocks[0].key; },
  ]) {
    const design = projectTemplate(catalog);
    corrupt(design);
    assert.throws(() => checkDesign(design, catalog));
  }
});

test('saved project template connects mode and search events to the displayed tree only', () => {
  const doc = new JSDOM('<body></body>').window.document;
  const events = [], seen = {};
  let disposed = 0;
  const design = projectTemplate(catalog);
  const layout = mountDesign(doc.body, design, {catalog, mountComponent(id, host, {slots, emit}) {
    seen[id] = emit;
    host.append(...Object.values(slots).flat());
    return {dispose:()=>disposed++, reveal:id=>events.push(id), setMode:mode=>events.push(mode)};
  }});
  seen['wb.mode-capsule']('change','outline');
  seen['wb.search-box']('select',{id:'test'});
  assert.deepEqual(events, ['outline','test']);
  layout.dispose();
  assert.equal(disposed, 5);
  assert.equal(doc.body.children.length, 0);
});

test('exported ZIP separates generated layout and user logic, never grants business writes', async () => {
  const design = projectTemplate(catalog);
  design.name = '项目管理\n"标签"';
  const files = pluginFiles(design, catalog);
  assert.deepEqual(JSON.parse(files['demo-project/plugin.json']),
    {id:'demo.project', version:'1.0.0',format:'platplus/2',views:[{name:'default'}]});
  assert.ok(files['demo-project/web/connect.mjs']);
  assert.match(files['demo-project/README.md'], /"extraPlugins": \["demo-project"\]/);
  assert.throws(() => pluginFiles({...design, id:'official.component-lab'}, catalog), /编号前缀/);
  assert.deepEqual(JSON.parse(files['demo-project/design.json']), design);
  const url = 'data:text/javascript,' + encodeURIComponent(files['demo-project/web/layout.mjs']);
  assert.deepEqual((await import(url)).design,design);
  const bytes = new DataView(await zipPlugin(files).arrayBuffer());
  assert.equal(bytes.getUint32(0,true),0x04034b50);
  assert.equal(bytes.getUint32(bytes.byteLength-22,true),0x06054b50);
});
