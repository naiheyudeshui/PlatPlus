import {createFileAssets} from '../fileAssets.mjs';
import {createThemeService} from '../systemTools/themeService.mjs?v=20261202-styles';
import {createThemeAssetStorage} from '../systemTools/themeAssetStorage.mjs';
import {createThemeLibrary} from '../systemTools/themeLibrary.mjs';
import {createPageZoom} from '../systemTools/pageZoom.mjs?v=20261129-zoom';
import {SYSTEM_TOOLBAR_CSS} from '../systemTools/appearanceMenu.mjs';

export function createAppearance(document, {fallbackMode, onError}) {
  const win = document.defaultView;
  let storage;
  try { storage = win.localStorage; } catch {}
  const themeService = createThemeService({
    document, storage, legacyStorageKey: 'platplus.theme', fallbackMode, onError,
  });
  const fileAssets = createFileAssets({fetcher: win.fetch.bind(win)});
  const themeAssets = createThemeAssetStorage({document, themeService, fileAssets});
  const themeLibrary = createThemeLibrary({document, themeService, themeAssets, fileAssets, onError});
  const pageZoom = createPageZoom({document, storage});
  const style = document.createElement('style');
  style.textContent = SYSTEM_TOOLBAR_CSS;
  document.head.append(style);
  const initial = themeService.snapshot();
  if (!themeService.hasSavedTheme()) {
    void themeAssets.status().then(async state => {
      if (!state.initialized || themeService.snapshot().revision !== initial.revision) return;
      if (!(await themeLibrary.loadDefault())) await themeAssets.load();
    }).catch(onError);
  }
  return {themeService, themeAssets, themeLibrary, pageZoom, dispose() {
    themeLibrary.dispose();
    themeAssets.dispose();
    pageZoom.dispose();
    themeService.dispose();
    style.remove();
  }};
}
