import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createApplicationLauncher} from '../platform/web/shell/applicationLauncher.mjs';
import {createPageTemplate, instantiatePageTemplate} from '../platform/web/shell/pageTemplate.mjs';

test('the migrated application launcher builds pinned entries from host applications', async () => {
  const dom = new JSDOM('<header><div id="mount"></div></header>');
  const doc = dom.window.document;
  const storage = new Map();
  const activated = [];
  const launcher = createApplicationLauncher({
    document: doc,
    mount: doc.querySelector('#mount'),
    storage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
    storageKey: 'test.apps',
    onActivate: id => activated.push(id),
  });
  launcher.setApplications([
    {applicationId: 'study.tasks', label: '任务列表', labelEn: 'Tasks', icon: null, defaultPinned: true},
    {applicationId: 'study.calendar', label: '日历', icon: null},
  ]);
  const shortcuts = [...doc.querySelectorAll('.wb-launcher-shortcut')];
  assert.ok(shortcuts.some(item => item.dataset.pluginId === 'study.tasks'));
  shortcuts.find(item => item.dataset.pluginId === 'study.tasks').click();
  assert.deepEqual(activated, ['study.tasks']);
  launcher.dispose();
  dom.window.close();
});

test('a saved page template instantiates with fresh pane identities', () => {
  const tree = {kind: 'leaf', id: 'leaf-1', pluginId: 'study.tasks', instanceId: 'instance-1'};
  const template = createPageTemplate({tree, plugins: [{id: 'study.tasks', version: '4.0.0'}], title: '工作'});
  assert.equal(template.pluginVersions['study.tasks'], '4.0.0');
  const fresh = instantiatePageTemplate(template, [{id: 'study.tasks', version: '4.0.0'}]);
  assert.notEqual(fresh.tree.instanceId, 'instance-1');
});
