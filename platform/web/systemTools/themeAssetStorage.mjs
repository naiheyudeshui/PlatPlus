import { canonicalTheme } from "./themeService.mjs?v=20261202-styles";

function newRequestId(win) { const bytes = win.crypto.getRandomValues(new Uint8Array(16)); return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(""); }
export const THEME_SETTING_KEY = "official.system-theme.default";

// Explicit writes only: constructing this adapter and inspecting readiness never
// initializes storage or uploads a browser's existing private wallpaper.
export function createThemeAssetStorage({ themeService, fileAssets, document = globalThis.document, settingKey = THEME_SETTING_KEY } = {}) {
  let initialized = false, settingRevision = 0, generation = 0, disposed = false;
  const assetByImage = new WeakMap();
  const importRequests = new WeakMap(), importedThemes = new Map();
  const draftAssets = new Set();
  const releasePins = () => {
    for (const id of draftAssets) { fileAssets?.releasePin?.(id)?.catch(() => {}); }
    draftAssets.clear();
  };
  const ensureCurrent = (token, revision) => {
    if (disposed || token !== generation || revision !== themeService.snapshot().revision) { releasePins(); throw new Error("theme.assets.stale"); }
  };
  const api = {
    origin: document.location.origin,
    get available() { return Boolean(fileAssets); },
    async status() { if (!fileAssets) return { initialized: false, available: false }; const result = await fileAssets.status(); initialized = Boolean(result.initialized); return result; },
    async initialize() { if (!fileAssets) throw new Error("theme.assets.unavailable"); const result = await fileAssets.initialize(); initialized = true; return result; },
    async load({ apply = true, key = settingKey } = {}) {
      const token = ++generation, revision = themeService.snapshot().revision;
      if (!initialized && !(await api.status()).initialized) return null;
      const setting = await fileAssets.getSetting(key);
      ensureCurrent(token, revision);
      if (key === settingKey) settingRevision = setting.revision;
      if (!setting.value) return null;
      if (![3, 4].includes(setting.value.version)) throw new Error("theme.assets.version");
      if (apply) themeService.apply(setting.value);
      return setting;
    },
    async prepare(config) {
      if (!initialized) throw new Error("theme.assets.initializeRequired");
      const token = ++generation, revision = themeService.snapshot().revision;
      let image = config.image;
      if (image && !image.assetId) {
        let asset = assetByImage.get(image);
        if (!asset) {
          let file = themeService.originalImage?.(image);
          if (!file) {
            const dataUrl = image.dataUrl, comma = dataUrl.indexOf(","), binary = document.defaultView.atob(dataUrl.slice(comma + 1));
            const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
            file = new document.defaultView.File([bytes], image.name || "browser-wallpaper.jpg", { type: dataUrl.slice(5, dataUrl.indexOf(";")) });
          }
          ensureCurrent(token, revision);
          const uploaded = await fileAssets.upload(file, { requestId: newRequestId(document.defaultView) });
          asset = uploaded.asset; assetByImage.set(image, asset); draftAssets.add(asset.assetId);
        }
        image = { assetId: asset.assetId, width: image.width, height: image.height, name: asset.name || image.name };
      }
      ensureCurrent(token, revision);
      return canonicalTheme({ ...config, version: 4, image });
    },
    async save(config, owner) {
      const value = await api.prepare(config);
      const token = generation, revision = themeService.snapshot().revision;
      const image = value.image;
      // Read the revision before the first save, and let the server reject other
      // devices' concurrent updates rather than overwrite them silently.
      if (settingRevision === 0) { const setting = await fileAssets.getSetting(settingKey); ensureCurrent(token, revision); settingRevision = setting.revision; }
      const setting = await fileAssets.saveSetting(settingKey, value, settingRevision, { assetIds: image?.assetId ? [image.assetId] : [] });
      if (image?.assetId) draftAssets.delete(image.assetId);
      settingRevision = setting.revision;
      ensureCurrent(token, revision);
      themeService.apply(value, owner);
      return setting;
    },
    async exportTheme({ key = settingKey } = {}) {
      if (!initialized) throw new Error("theme.assets.initializeRequired");
      return fileAssets.exportBundle({ scope: "theme", key });
    },
    exportThemeUrl({ key = settingKey } = {}) {
      if (!initialized) throw new Error("theme.assets.initializeRequired");
      const path = fileAssets.bundleExportUrl ? fileAssets.bundleExportUrl({ scope: "theme", key }) : `/api/platform/files/bundles/export?${new URLSearchParams({ scope: "theme", key })}`;
      const url = new URL(path, document.location.href); if (url.origin !== document.location.origin) throw new Error("theme.assets.exportOrigin"); return url.href;
    },
    async importTheme(file) {
      if (!initialized) throw new Error("theme.assets.initializeRequired");
      if (!file || !file.size) throw new Error("theme.assets.emptyBundle");
      let requestId = importRequests.get(file);
      if (!requestId) { requestId = newRequestId(document.defaultView); importRequests.set(file, requestId); }
      const receipt = await fileAssets.importBundle(file, { requestId, expectedScope: "theme" });
      const imported = receipt?.imported;
      if (receipt?.scope !== "theme" || !/^official\.system-theme\.imported\.[a-zA-Z0-9._-]+$/.test(imported?.key || "") || ![3, 4].includes(imported?.value?.version)) throw new Error("theme.assets.invalidReceipt");
      // Import adds a preset to the library only. Its content is never applied
      // until the user explicitly selects it in the theme panel.
      importedThemes.set(imported.key, { key: imported.key, name: imported.value.image?.name || imported.key, revision: imported.revision });
      return receipt;
    },
    listImported() { return [...importedThemes.values()].map(item => ({ ...item })); },
    cancel() { generation++; releasePins(); },
    dispose() { disposed = true; generation++; releasePins(); },
  };
  return api;
}
