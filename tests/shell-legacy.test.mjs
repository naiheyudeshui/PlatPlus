import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateLegacyPreferences, toHostPageTemplate} from '../platform/web/shell/legacyPreferences.mjs';

const library = {
  schema: 'workbench.page-template-library/v1',
  revision: 1,
  items: [{pinned: true, template: {id: 'page-old', title: '旧布局', layout: {schema: 'workbench.layout.bsp/v1', tree: {kind: 'leaf', id: 'l', pluginId: 'study.tasks', instanceId: 'i'}}, viewport: {width: 390, height: 844}}}],
};

test('legacy shell preferences migrate once without overwriting new keys', () => {
  const data = new Map([
    ['workbench-bsp-dock', JSON.stringify({version: 2, pinnedIds: ['study.tasks'], directoryIds: ['study.tasks']})],
    ['workbench-bsp-dock:dock-bars', JSON.stringify({edges: {apps: 'left'}})],
    ['workbench-bsp-dock:page-templates', JSON.stringify(library)],
    ['study-theme', 'dark'],
    ['study-language', 'en'],
    ['platplus.apps.v1', JSON.stringify({version: 2, pinnedIds: ['keep'], directoryIds: []})],
  ]);
  const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
  const report = migrateLegacyPreferences(storage);
  assert.equal(report.apps, false, 'existing PlatPlus app preferences win');
  assert.equal(report.dock, true);
  assert.equal(report.theme, 'dark');
  assert.equal(report.locale, 'en');
  assert.equal(report.pageLibrary.length, 1);
  assert.equal(toHostPageTemplate(report.pageLibrary[0]).id, 'page-old');
  assert.equal(JSON.parse(data.get('platplus.apps.v1')).pinnedIds[0], 'keep');
  assert.ok(data.get('platplus.page-templates:dock-bars'));
  const again = migrateLegacyPreferences(storage);
  assert.equal(again.marker, true);
});
