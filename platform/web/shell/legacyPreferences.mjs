/**
 * One-shot migration of browser preferences written by the old 3dworkbench
 * shell. New keys always win; damaged values are left untouched.
 */
export const LEGACY_APP_KEY = "workbench-bsp-dock";
export const LEGACY_PAGE_KEY = "workbench-bsp-dock:page-templates";
export const LEGACY_DOCK_KEY = "workbench-bsp-dock:dock-bars";
export const LEGACY_THEME_KEYS = ["workbench-theme", "study-theme"];
export const LEGACY_LOCALE_KEYS = ["workbench-locale", "workbench-language", "study-language"];

export function readLegacyPageLibrary(storage) {
  try {
    const raw = storage?.getItem(LEGACY_PAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || value.schema !== "workbench.page-template-library/v1" || !Array.isArray(value.items)) return null;
    return value.items;
  } catch {
    return null;
  }
}

export function toHostPageTemplate(item) {
  const template = item?.template;
  if (!template || typeof template.title !== "string" || !template.layout) return null;
  return {
    id: template.id,
    title: template.title,
    layout: template.layout,
    viewport: template.viewport,
    pinned: !!item.pinned,
    icon: item.icon || null,
  };
}

export function migrateLegacyPreferences(storage, {appsKey = "platplus.apps.v1", pageKey = "platplus.page-templates"} = {}) {
  const report = {apps: false, dock: false, locale: null, pageLibrary: [], theme: null, marker: false};
  if (!storage) return report;
  const marker = "platplus.migrated.v1";
  try {
    if (storage.getItem(marker)) { report.marker = true; return report; }
    const apps = storage.getItem(LEGACY_APP_KEY);
    if (apps && !storage.getItem(appsKey)) {
      const value = JSON.parse(apps);
      if (value?.version === 2 && Array.isArray(value.pinnedIds)) {
        storage.setItem(appsKey, apps);
        report.apps = true;
      }
    } else if (apps && storage.getItem(appsKey)) {
      // Existing PlatPlus preferences are authoritative.
    }
    const dock = storage.getItem(LEGACY_DOCK_KEY);
    if (dock && !storage.getItem(`${pageKey}:dock-bars`)) {
      const value = JSON.parse(dock);
      if (value && typeof value === "object") {
        storage.setItem(`${pageKey}:dock-bars`, dock);
        report.dock = true;
      }
    }
    for (const key of LEGACY_LOCALE_KEYS) {
      const value = storage.getItem(key);
      if (value && !storage.getItem("platplus.locale")) {
        storage.setItem("platplus.locale", value);
        report.locale = value;
        break;
      }
    }
    for (const key of LEGACY_THEME_KEYS) {
      const value = storage.getItem(key);
      if (value === "light" || value === "dark") { report.theme = value; break; }
    }
    report.pageLibrary = readLegacyPageLibrary(storage) || [];
    storage.setItem(marker, new Date().toISOString());
  } catch {
    // Damaged storage is intentionally preserved for manual recovery.
  }
  return report;
}
