import { createPageZoomSection } from "./pageZoom.mjs?v=20261129-zoom";
import { renderThemeGallery } from "./themeGallery.mjs?v=20261202-styles";
import { THEME_PRESETS, themeImageSource, themeForMode, themeWithSurface, deriveThemeTokens } from "./themeService.mjs?v=20261202-styles";
import { downloadFile } from "../fileAssets.mjs";
import { createThemePreview } from "./themePreview.mjs?v=20261202-styles";

const LABELS = {
  zh: { title: "外观", note: "配色会实时预览。点击应用保存到本机浏览器；图片只在本机处理，不会上传。", mode: "外观模式", dark: "深色", light: "浅色", accent: "强调色", page: "背景色", panel: "表面色", file: "本地背景图片（JPEG / PNG / WebP，最大 12 MB）", blur: "背景虚化", overlay: "背景遮罩", remove: "移除背景图", apply: "应用", cancel: "取消预览", reset: "恢复默认", preview: "正在预览，尚未保存", saved: "主题已保存", unsaved: "当前会话已应用，但浏览器保存失败，请检查可用存储空间。", imageBusy: "正在本机压缩和提取颜色…", imageReady: "已从图片提取主色调，点击应用保存", imageError: "无法读取图片，请选择有效的 JPEG、PNG 或 WebP 图片。", imageSize: "图片超过限制，请使用不大于 12 MB、4000 万像素的图片。", imageEmpty: "图片完全透明，无法提取颜色。", imageStorage: "图片压缩后仍过大，请选择较简单或更小的图片。", local: "图片与主题保存在本浏览器，与数据库备份分开。不同设备需要分别设置。", contrast: "文字对比度会自动校正；极端自定义背景色可能被适度调整。" },
  en: { title: "Appearance", note: "Colors preview immediately. Apply saves to this browser. Images are processed locally and never uploaded.", mode: "Appearance", dark: "Dark", light: "Light", accent: "Accent", page: "Background", panel: "Surface", file: "Local background (JPEG / PNG / WebP, up to 12 MB)", blur: "Background blur", overlay: "Background overlay", remove: "Remove background", apply: "Apply", cancel: "Cancel preview", reset: "Restore defaults", preview: "Previewing — not yet saved", saved: "Theme saved", unsaved: "Applied for this session, but browser storage failed. Check available storage space.", imageBusy: "Compressing and extracting colors locally…", imageReady: "Image colors extracted. Apply to save.", imageError: "Cannot read this image. Choose a valid JPEG, PNG or WebP image.", imageSize: "Use an image up to 12 MB and 40 megapixels.", imageEmpty: "This image is fully transparent; no color can be extracted.", imageStorage: "The compressed image is still too large. Choose a smaller or simpler image.", local: "Theme and image are stored in this browser separately from database backups. Set them separately on each device.", contrast: "Text contrast is corrected automatically; extreme custom surface colors may be adjusted." },
};
LABELS.zh.surfaceOpacity = "表面不透明度（越低越通透）";
LABELS.en.surfaceOpacity = "Surface opacity (lower reveals the image)";
Object.assign(LABELS.zh, { note: "配色实时预览。“应用”保存在本浏览器；“保存到资料库”会将图片上传到下方地址。", library: "资料库文件存储", initialize: "启用当前资料库的文件存储", saveLibrary: "保存到资料库", loadLibrary: "载入资料库主题", libraryReady: "主题和图片已保存到资料库，将随包含附件的备份携带。", libraryBusy: "正在处理资料库主题…", libraryError: "资料库操作失败；原浏览器主题仍保留。请检查连接后重试。", libraryStale: "主题已在其他窗格改变，请检查当前预览后重新保存。", libraryEnabled: "文件存储已启用，可以保存主题。", libraryEmpty: "资料库还没有已保存的主题。", local: "浏览器主题与数据库备份分开。保存到资料库时会上传图片；旧壁纸只保留压缩副本，新选图片将保存原文件。" });
Object.assign(LABELS.en, { note: "Colors preview immediately. Apply saves in this browser; Save to library uploads images to the address below.", library: "Library file storage", initialize: "Enable file storage for this library", saveLibrary: "Save to library", loadLibrary: "Load library theme", libraryReady: "Theme and image saved in the library and included in attachment backups.", libraryBusy: "Processing library theme…", libraryError: "Library operation failed. The previous browser theme is retained. Check the connection and retry.", libraryStale: "Another pane changed the theme. Review this preview and save again.", libraryEnabled: "File storage enabled. You can now save the theme.", libraryEmpty: "This library has no saved theme yet.", local: "Browser themes are separate from database backups. Saving to the library uploads the image: the compressed copy for old wallpapers, or the original for newly selected files." });
Object.assign(LABELS.zh, { exportTheme: "导出已保存主题（ZIP）", importTheme: "导入主题（ZIP）", importedThemes: "本次导入的主题", previewImported: "预览此主题", themeImported: "主题已导入资料库。请点击预览，再应用或保存为默认主题。", themeExported: "已导出资料库中保存的主题及背景图；当前未保存的预览不在包中。", bundleNote: "主题包包含配色及壁纸，可能含私人图片。导入不会自动改变当前主题，也不会安装程序。" });
Object.assign(LABELS.en, { exportTheme: "Export saved theme (ZIP)", importTheme: "Import theme (ZIP)", importedThemes: "Themes imported this session", previewImported: "Preview this theme", themeImported: "Theme imported into the library. Preview it, then Apply or Save as the default theme.", themeExported: "Exported the saved library theme and wallpaper. Unsaved previews are not included.", bundleNote: "Theme bundles contain colors and wallpaper, which may include private images. Importing does not change the active theme or install code." });
LABELS.zh.themeExportStarted = "已打开文件保存流程；请选择位置并等待下载完成。";
LABELS.en.themeExportStarted = "File saving started. Choose a location and wait for the download to finish.";
Object.assign(LABELS.zh, { style: "界面风格", office: "办公", neumorphic: "拟物", colors: "主题衔接配色", primaryColor: "主色", secondaryColor: "辅助色", tertiaryColor: "点缀色", backgroundColor: "底色", surfaceColor: "实体表面", textColor: "文字", styleHint: "办公采用清晰边界；拟物采用同材质实体与柔和凹凸光影。两种风格都支持壁纸并提取主题色，自动生成协调配色。", materialHint: "拟物控件保持实体表面，壁纸显示在工作区；背景虚化与遮罩仍可调整。表面透明度仅用于办公风格。" });
Object.assign(LABELS.en, { style: "Interface style", office: "Office", neumorphic: "Neumorphic", colors: "Coordinated theme colors", primaryColor: "Primary", secondaryColor: "Secondary", tertiaryColor: "Tertiary", backgroundColor: "Background", surfaceColor: "Material", textColor: "Text", styleHint: "Office uses clear edges; Neumorphic uses solid material and soft relief. Both support wallpaper, theme-color extraction and coordinated colors.", materialHint: "Neumorphic controls stay solid over the wallpaper. Blur and overlay remain adjustable; surface opacity applies only to Office." });
Object.assign(LABELS.zh, { paletteMode: "背景与表面配色", auto: "自动联动（推荐）", custom: "手动自定义", autoHint: "背景色和表面色会随明暗、主色一起调整。切换为手动自定义后，可单独修改。", customHint: "修改当前背景色或表面色时，对应的另一种明暗颜色会按同色相翻转明度，一同保存。" });
Object.assign(LABELS.en, { paletteMode: "Background and surface colors", auto: "Linked colors (recommended)", custom: "Custom colors", autoHint: "Both surfaces follow appearance and accent. Select custom colors to edit them independently.", customHint: "Changing a surface also updates its paired appearance by reflecting lightness while keeping its hue. Both are saved together." });
const copyConfig = state => ({ palettes: state.palettes, version: state.version, mode: state.mode, preset: state.preset, paletteMode: state.paletteMode, accent: state.accent, page: state.page, panel: state.panel, image: state.image, blur: state.blur, overlay: state.overlay, surfaceOpacity: state.surfaceOpacity, style: state.style });

export function renderThemePanel(panel, { themeService, themeAssets, themeLibrary, pageZoom } = {}) {
  if (!themeService) throw new Error("Theme panel requires themeService");
  panel.dispose?.();
  const document = panel.ownerDocument, win = document.defaultView, owner = Symbol("theme-panel");
  let disposed = false, imageGeneration = 0, draft = copyConfig(themeService.snapshot()), statusKey = "", statusError = false;
  let pendingFrame = null, publishing = false, libraryBusy = false, libraryInitialized = false, observedRevision = themeService.snapshot().revision;
  const requestFrame = win.requestAnimationFrame?.bind(win) || (fn => win.setTimeout(fn, 16));
  const cancelFrame = win.cancelAnimationFrame?.bind(win) || win.clearTimeout.bind(win);
  function dropPending() { if (pendingFrame !== null) cancelFrame(pendingFrame); pendingFrame = null; }
  function flushPending() { if (pendingFrame === null || disposed) return; dropPending(); preview(draft); }
  function scheduleRange(key, value) {
    draft = { ...draft, [key]: value };
    if (pendingFrame === null) pendingFrame = requestFrame(flushPending);
  }
  const root = document.createElement("section"); root.className = "wb-theme-panel";
  let gallery;
  const zoomSection = pageZoom ? createPageZoomSection(document, pageZoom) : null;
  const texts = [], controls = {}, presetButtons = [];
  const lang = () => document.documentElement.lang.toLowerCase().startsWith("en") ? "en" : "zh";
  const text = key => {
    const galleryLabels = lang() === "zh" ? { title: "调整主题", note: "配色实时预览，保存后完整保留壁纸和参数。", local: "选择图片会自动提取主色。可继续调整，再保存到主题库。", apply: "仅在本设备应用" } : { title: "Adjust theme", note: "Preview colors, then save the complete wallpaper and settings.", local: "Images provide an initial palette. Adjust it before saving to the theme library.", apply: "Apply on this device" };
    return (themeLibrary && galleryLabels[key]) || LABELS[lang()][key] || key;
  };
  function node(tag, key, className = "") { const result = document.createElement(tag); result.className = className; if (key) { texts.push([result, key]); result.textContent = text(key); } return result; }
  root.append(node("h2", "title"), node("p", "note", "wb-theme-note"));
  const presets = node("div", null, "wb-theme-presets");
  for (const preset of THEME_PRESETS) {
    const button = node("button"); button.type = "button"; button.dataset.preset = preset.id;
    const swatch = node("i"); swatch.setAttribute("aria-hidden", "true"); swatch.style.setProperty("--wb-swatch", preset.accent);
    const name = node("span"); button.append(swatch, name); presetButtons.push({ button, name, preset });
    button.addEventListener("click", () => { preview({ ...draft, preset: preset.id, accent: preset.accent, paletteMode: "auto", page: undefined, panel: undefined }); });
    presets.append(button);
  }
  if (!themeLibrary) root.append(presets);
  const fields = node("div", null, "wb-theme-fields");
  function field(key, input) { const label = node("label"), caption = node("span", key); input.dataset.field = key; input.name = key; label.append(caption, input); controls[key] = input; fields.append(label); return input; }
  const mode = field("mode", node("select"));
  for (const value of ["dark", "light"]) { const option = node("option", value); option.value = value; mode.append(option); }
  mode.addEventListener("change", () => preview(themeForMode(draft, mode.value)));
  const paletteMode = field("paletteMode", node("select"));
  for (const value of ["auto", "custom"]) { const option = node("option", value); option.value = value; paletteMode.append(option); }
  paletteMode.addEventListener("change", () => preview({ ...draft, paletteMode: paletteMode.value, palettes: undefined }));
  const paletteHint = node("p", null, "wb-theme-note wb-theme-palette-hint"); fields.append(paletteHint);
  const style = field("style", node("select"));
  for (const value of ["office", "neumorphic"]) { const option = node("option", value); option.value = value; style.append(option); }
  style.addEventListener("change", () => preview({ ...draft, style: style.value }));
  fields.append(node("p", "styleHint", "wb-theme-note wb-theme-style-hint"));
  for (const key of ["accent", "page", "panel"]) {
    const input = field(key, node("input")); input.type = "color";
    input.addEventListener("input", () => preview(key === "accent" ? { ...draft, accent: input.value, preset: "custom" } : themeWithSurface(draft, key, input.value)));
  }
  for (const [key, min, max, step] of [["blur", 0, 40, 1], ["overlay", .2, .9, .01], ["surfaceOpacity", 0, 1, .01]]) {
    const input = field(key, node("input")); input.type = "range"; input.min = min; input.max = max; input.step = step;
    input.addEventListener("input", () => scheduleRange(key, Number(input.value)));
    input.addEventListener("change", flushPending);
  }
  const sample = createThemePreview(document);
  sample.element.classList.add("wb-theme-editor-sample");
  const colors = node("section", null, "wb-theme-colors"); colors.append(node("h3", "colors"));
  const colorRows = [["primaryColor", "--accent"], ["secondaryColor", "--theme-secondary"], ["tertiaryColor", "--theme-tertiary"], ["backgroundColor", "--page"], ["surfaceColor", "--panel"], ["textColor", "--text"]].map(([key, token]) => {
    const row = node("div", null, "wb-theme-color"), swatch = node("i"), value = node("code"); swatch.setAttribute("aria-hidden", "true"); row.append(swatch, node("span", key), value); colors.append(row); return { token, swatch, value };
  });
  root.append(sample.element, fields, colors, node("p", "contrast", "wb-theme-note"));
  const imageSection = node("div", null, "wb-theme-image"), fileLabel = node("label"), file = node("input");
  file.type = "file"; file.accept = "image/jpeg,image/png,image/webp"; file.dataset.field = "file"; fileLabel.append(node("span", "file"), file);
  const image = node("img"); image.alt = ""; image.hidden = true;
  const remove = button("remove", () => { imageGeneration++; preview({ ...draft, image: null }); });
  const materialHint = node("p", "materialHint", "wb-theme-note");
  imageSection.append(fileLabel, image, remove, node("p", "local", "wb-theme-note"), materialHint); root.append(imageSection);
  const status = node("p", null, "wb-theme-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  root.append(status);
  const actions = node("div", null, "wb-theme-actions");
  function cancelPreview() { imageGeneration++; dropPending(); themeAssets?.cancel(); themeService.cancel(owner); draft = copyConfig(themeService.snapshot()); sync(); setStatus(""); }
  actions.append(button("apply", () => { imageGeneration++; dropPending(); themeAssets?.cancel(); const result = themeService.apply(draft, owner); setStatus(result.persisted ? "saved" : "unsaved", !result.persisted); }),
    button("cancel", cancelPreview),
    button("reset", () => { imageGeneration++; dropPending(); themeAssets?.cancel(); const result = themeService.reset(); setStatus(result.persisted ? "saved" : "unsaved", !result.persisted); }));
  root.append(actions); panel.replaceChildren(root);
  let initializeButton, saveLibraryButton, loadLibraryButton, exportThemeButton, importThemeFile;
  const importedButtons = [];
  async function libraryAction(action) {
    if (disposed || libraryBusy) return;
    flushPending(); libraryBusy = true; imageGeneration++; setStatus("libraryBusy"); updateAvailability();
    try { const result = await action(); if (!disposed) setStatus(result || "libraryReady"); }
    catch (reason) { if (!disposed) setStatus(String(reason?.message).endsWith("stale") ? "libraryStale" : "libraryError", true); }
    finally { libraryBusy = false; if (!disposed) updateAvailability(); }
  }
  function updateAvailability() {
    for (const control of root.querySelectorAll("button,input,select")) if (!zoomSection?.element.contains(control)) control.disabled = libraryBusy || control.dataset.autoLocked === "true";
    if (initializeButton) initializeButton.disabled = libraryBusy || libraryInitialized;
    if (saveLibraryButton) saveLibraryButton.disabled = libraryBusy || !libraryInitialized;
    if (loadLibraryButton) loadLibraryButton.disabled = libraryBusy || !libraryInitialized;
    if (exportThemeButton) exportThemeButton.disabled = libraryBusy || !libraryInitialized;
    if (importThemeFile) importThemeFile.disabled = libraryBusy || !libraryInitialized;
    for (const item of importedButtons) item.disabled = libraryBusy || !libraryInitialized;
  }
  if (themeAssets?.available && !themeLibrary) {
    const library = node("section", null, "wb-theme-library"), location = node("p");
    location.textContent = themeAssets.origin;
    library.append(node("h3", "library"), location);
    initializeButton = button("initialize", () => libraryAction(async () => { await themeAssets.initialize(); libraryInitialized = true; return "libraryEnabled"; }));
    saveLibraryButton = button("saveLibrary", () => libraryAction(async () => { await themeAssets.save(draft, owner); return "libraryReady"; }));
    loadLibraryButton = button("loadLibrary", () => libraryAction(async () => (await themeAssets.load()) ? "libraryReady" : "libraryEmpty"));
    exportThemeButton = button("exportTheme", () => libraryAction(async () => {
      if (typeof win.StudyNative?.downloadFile === "function") { win.StudyNative.downloadFile(themeAssets.exportThemeUrl(), "workbench-theme.zip", "application/zip"); return "themeExportStarted"; }
      const bundle = await themeAssets.exportTheme(); if (!disposed) downloadFile(bundle, "workbench-theme.zip", document); return "themeExported";
    }));
    const importLabel = node("label"); importThemeFile = node("input"); importThemeFile.type = "file"; importThemeFile.accept = ".zip,application/zip"; importThemeFile.dataset.field = "themeBundle";
    importLabel.append(node("span", "importTheme"), importThemeFile);
    const importedList = node("div", null, "wb-theme-imported");
    function updateImported() {
      importedButtons.length = 0; importedList.replaceChildren();
      const entries = themeAssets.listImported(); if (entries.length) importedList.append(node("h4", "importedThemes"));
      for (const entry of entries) {
        const row = node("div"), name = node("span"); name.textContent = entry.name;
        const select = button("previewImported", () => libraryAction(async () => { const setting = await themeAssets.load({ apply: false, key: entry.key }); if (!setting) throw new Error("theme.assets.missingPreset"); preview(setting.value); return "preview"; }));
        select.dataset.themeKey = entry.key; importedButtons.push(select); row.append(name, select); importedList.append(row);
      }
    }
    importThemeFile.addEventListener("change", () => {
      const selected = importThemeFile.files?.[0]; if (!selected) return;
      void libraryAction(async () => { await themeAssets.importTheme(selected); if (!disposed) updateImported(); return "themeImported"; }).finally(() => { if (!disposed) importThemeFile.value = ""; });
    });
    library.append(initializeButton, saveLibraryButton, loadLibraryButton, node("p", "bundleNote", "wb-theme-note"), exportThemeButton, importLabel, importedList); root.append(library); updateImported(); updateAvailability();
    themeAssets.status().then(result => { if (!disposed) { libraryInitialized = Boolean(result.initialized); updateAvailability(); } }).catch(() => { if (!disposed) setStatus("libraryError", true); });
  }
  function button(key, action) { const result = node("button", key); result.type = "button"; result.dataset.action = key; result.addEventListener("click", action); return result; }
  function setStatus(key, isError = false) { statusKey = key; statusError = isError; status.textContent = key ? text(key) : ""; status.dataset.error = String(isError); }
  function preview(config) { dropPending(); publishing = true; try { themeService.preview(config, owner); } finally { publishing = false; } setStatus("preview"); }
  function sync() {
    for (const [key, input] of Object.entries(controls)) if (input.value !== String(draft[key])) input.value = draft[key];
    for (const { button, name, preset } of presetButtons) { name.textContent = preset[lang()]; button.setAttribute("aria-pressed", String(draft.preset === preset.id)); }
    const source = themeService.displayImageSource ? themeService.displayImageSource(draft.image) : themeImageSource(draft.image);
    image.hidden = !source; remove.hidden = !draft.image;
    if (source) { if (image.getAttribute("src") !== source) image.src = source; } else image.removeAttribute("src");
    for (const key of ["page", "panel"]) { controls[key].dataset.autoLocked = String(draft.paletteMode === "auto"); controls[key].disabled = libraryBusy || draft.paletteMode === "auto"; }
    controls.surfaceOpacity.dataset.autoLocked = String(draft.style === "neumorphic");
    controls.surfaceOpacity.disabled = libraryBusy || draft.style === "neumorphic";
    materialHint.hidden = draft.style !== "neumorphic";
    const tokens = deriveThemeTokens(draft);
    for (const row of colorRows) { row.swatch.style.backgroundColor = tokens[row.token]; row.value.textContent = tokens[row.token]; }
    paletteHint.textContent = text(draft.paletteMode === "auto" ? "autoHint" : "customHint");
    sample.update(draft); gallery?.refreshPreview();
  }
  const unsubscribe = themeService.subscribe(state => { if (state.revision !== observedRevision) { if (!publishing) dropPending(); draft = copyConfig(state); observedRevision = state.revision; } sync(); if (!state.preview && !state.persisted) setStatus("unsaved", true); else if (state.imageError) setStatus("imageError", true); else if (state.preview) setStatus("preview"); else setStatus(""); });
  const onLanguage = () => { for (const [el, key] of texts) el.textContent = text(key); sync(); setStatus(statusKey, statusError); };
  document.addEventListener("workbench:languagechange", onLanguage);
  const observer = new win.MutationObserver(onLanguage); observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  file.addEventListener("change", async () => {
    const selected = file.files?.[0]; if (!selected) return;
    const generation = ++imageGeneration; file.disabled = true; setStatus("imageBusy");
    try {
      const result = await themeService.importImage(selected);
      if (disposed || generation !== imageGeneration) return;
      preview({ ...draft, ...result }); setStatus("imageReady");
    } catch (reason) {
      if (disposed || generation !== imageGeneration) return;
      const code = String(reason?.message || reason);
      setStatus(code.endsWith("transparent") ? "imageEmpty" : /size|dimensions/.test(code) ? "imageSize" : code.endsWith("compressedSize") ? "imageStorage" : "imageError", true);
    } finally { if (!disposed) { file.disabled = libraryBusy; file.value = ""; } }
  });
  panel.refresh = () => { if (disposed) return; dropPending(); draft = copyConfig(themeService.snapshot()); sync(); onLanguage(); };
  panel.dispose = () => { if (disposed) return; disposed = true; dropPending(); imageGeneration++; if (libraryBusy) themeAssets?.cancel(); unsubscribe(); observer.disconnect(); document.removeEventListener("workbench:languagechange", onLanguage); themeService.cancel(owner); zoomSection?.dispose(); root.remove(); };
  if (themeLibrary) {
    const editor = node("section", null, "wb-theme-editor"); editor.hidden = true;
    root.querySelector("h2").remove();
    editor.append(...root.childNodes); root.append(editor);
    gallery = renderThemeGallery(root,{library:themeLibrary,getDraft:()=>draft,preview,cancel:cancelPreview,flush:flushPending,editor,document,appearanceSettings:zoomSection?.element});
    const disposePanel=panel.dispose;panel.dispose=()=>{gallery.dispose();disposePanel()};
  } else if (zoomSection) root.querySelector("h2").after(zoomSection.element);
  sync();
  return panel;
}
