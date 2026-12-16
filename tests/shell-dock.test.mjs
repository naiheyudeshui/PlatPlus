import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {installDockBars} from '../platform/web/shell/dockBars.mjs';

test('the migrated dock bars group the launcher, pages and system tools', () => {
  const dom = new JSDOM(`<div class="app-shell">
    <header class="topbar">
      <div data-application-launcher><button class="app-launcher-button"></button></div>
      <div id="page-tools"><button class="wb-page-templates-button"></button></div>
      <nav id="system-tools"><button id="refresh"></button></nav>
    </header>
    <main id="workspace"></main>
  </div>`, {pretendToBeVisual: true});
  const doc = dom.window.document;
  const errors = [];
  const dock = installDockBars({
    workspace: {container: doc.querySelector('#workspace'), pageTemplateStorageKey: 'test'},
    toolbar: doc.querySelector('#system-tools'),
    pageTools: doc.querySelector('#page-tools'),
    onError: error => errors.push(error.message),
  });
  assert.equal(doc.querySelectorAll('.wb-dock-group').length, 3);
  assert.deepEqual([...doc.querySelectorAll('.wb-dock-group')].map(group => group.dataset.dockGroup).sort(),
    ['apps', 'pages', 'system']);
  dock.dispose();
  dom.window.close();
});
