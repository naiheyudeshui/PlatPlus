import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { themeForMode } from "./themeService.mjs?v=20261202-styles";
import { createThemePreview } from "./themePreview.mjs?v=20261202-styles";
import { downloadFile } from "../fileAssets.mjs";
import { createUiIcon } from "../icons.mjs";
import { createExpandableToolbar } from "../components/expandableToolbar.mjs?v=20261118-card-actions2";

/** Theme cards use the same disclosure and icons as the mind-map cards. */
export function renderThemeGallery(root, { library, getDraft, preview, cancel, flush, editor, appearanceSettings, document = root.ownerDocument }) {
  const win = document.defaultView, section = document.createElement("section");
  section.className = "wb-theme-gallery"; root.prepend(section);
  let disposed = false, busy = false, selected = null, editingId = null, expandedId = null, confirmDelete = null;
  const disclosures = [], previews = new Map();
  const t = (zh, en) => document.documentElement.lang.startsWith("en") ? en : zh;
  const el = (tag, text, cls) => { const node = document.createElement(tag); if (text) node.textContent = text; if (cls) node.className = cls; return node; };
  const header = el("header", null, "wb-theme-gallery-header"), title = el("h2"), tools = el("div", null, "wb-theme-gallery-tools");
  // Search stays collapsed behind an icon until asked for, like the mind map's find.
  const search = el("input"); search.type = "search"; search.dataset.field = "themeSearch"; search.hidden = true;
  const status = el("p", null, "wb-theme-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const grid = el("div", null, "wb-theme-card-grid"), confirmation = el("section", null, "wb-theme-confirmation");
  const input = el("input"); input.type = "file"; input.accept = ".zip,application/zip"; input.hidden = true; input.dataset.field = "galleryBundle";
  const label = el("label"), nameCaption = el("span"), name = el("input"); name.type = "text"; name.maxLength = 80; name.dataset.field = "themeName"; label.append(nameCaption, name);
  const editorHeader = el("header", null, "wb-theme-editor-header"), editorTitle = el("h3"), editorActions = el("div", null, "wb-theme-actions");
  editorHeader.append(editorTitle);
  editor?.prepend(editorHeader, label); editor?.append(editorActions);

  function button(parent, zh, en, icon, action, id, { async = true } = {}) {
    const node = el("button"); node.type = "button"; node.dataset.galleryAction = id;
    node.dataset.labelZh = zh; node.dataset.labelEn = en;
    if (icon) { node.className = "wb-theme-icon-action"; node.append(createUiIcon(document, icon)); }
    else node.textContent = t(zh, en);
    node.title = t(zh, en); node.setAttribute("aria-label", t(zh, en));
    node.addEventListener("click", () => { if (!busy) { if (async) void run(action); else action(); } });
    parent.append(node); return node;
  }
  function availability() { for (const node of root.querySelectorAll("button,input,select")) if (!appearanceSettings?.contains(node)) node.disabled = busy || node.dataset.autoLocked === "true"; }
  async function run(action) {
    if (busy || disposed) return;
    busy = true; status.dataset.error = "false"; status.textContent = t("正在处理主题…", "Processing theme…"); availability();
    try { flush(); await action(); if (!disposed) status.textContent = t("已完成。", "Done."); }
    catch (error) {
      if (!disposed) {
        status.textContent = error.status === 409 ? t("主题库已在其他设备更改，请刷新列表后重新核对。", "Themes changed on another device. Reload and review.") : t("操作未完成，原有方案仍保留：", "The operation failed; existing themes are retained: ") + error.message;
        status.dataset.error = "true";
      }
    } finally { busy = false; if (!disposed) { paint(); availability(); } }
  }
  function closeEditor() {
    cancel?.(); if (editor) editor.hidden = true;
    selected = null; editingId = null; confirmDelete = null; paint();
  }
  function startEdit(entry, copy = false) {
    flush(); selected = entry?.id || null; editingId = copy ? null : entry?.id || null;
    preview(entry ? themeForMode(entry.config, getDraft().mode) : { ...getDraft(), paletteMode: "auto" });
    name.value = entry ? entry.name + (copy ? t(" 副本", " copy") : "") : "";
    expandedId = null; confirmDelete = null;
    if (editor) editor.hidden = false;
    paint(); editor?.scrollIntoView?.({ block: "nearest", behavior: "instant" }); name.focus();
  }
  button(editorHeader, "取消编辑", "Cancel editing", "close", closeEditor, "close-editor", { async: false });
  const save = button(editorActions, "保存并设为默认", "Save as new default", null, async () => {
    selected = await library.add(getDraft(), name.value, { makeDefault: true }); editingId = selected;
  }, "save-default"); save.className = "primary";
  const update = button(editorActions, "保存修改并设为默认", "Update and set default", null, () => library.update(editingId, getDraft(), { makeDefault: true, name: name.value }), "update-default"); update.className = "primary";
  button(editorActions, "另存为新主题", "Save as a new theme", null, async () => { selected = await library.add(getDraft(), name.value); editingId = selected; }, "save-copy");
  const rename = button(editorActions, "保存名称", "Save name", null, () => library.rename(editingId, name.value), "rename");

  const searchToggle = button(tools, "搜索主题", "Search themes", "search", () => setSearchOpen(search.hidden), "search", { async: false });
  searchToggle.setAttribute("aria-expanded", "false");
  function setSearchOpen(open) {
    search.hidden = !open; searchToggle.setAttribute("aria-expanded", String(open)); searchToggle.classList.toggle("is-active", open);
    if (open) { search.focus(); return; }
    themeSearch.close();
    const filtered = search.value !== ""; search.value = ""; if (filtered) paint(); searchToggle.focus();
  }
  const themeSearch = bindSearchBox({
    input: search, onInput: paint, fill: true, onEscape: () => setSearchOpen(false),
    getOptions(query) {
      const data = library.snapshot()?.value;
      return (data?.entries ?? []).filter(entry => entry.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
        .map(entry => ({id:entry.id, label:entry.name, description:entry.id === data.defaultId
          ? t("默认主题", "Default theme") : t("外观", "Appearance")}));
    },
    onSelect(item) {
      paint();
      const card = [...grid.children].find(el => el.dataset.themeId === item.id);
      card?.querySelector(".wb-theme-card-preview")?.click();
    },
  });
  button(tools, "新增主题", "New theme", "plus", () => startEdit(null), "new", { async: false });
  const importButton = button(tools, "导入主题 ZIP", "Import theme ZIP", "import", () => input.click(), "import", { async: false });
  button(tools, "刷新列表", "Reload themes", "refresh", () => library.read(), "reload");
  const cancelButton = button(tools, "取消预览", "Cancel preview", "undo", closeEditor, "cancel-preview", { async: false });
  const initialize = button(tools, "启用或迁移主题库", "Create or migrate theme library", "plus", () => library.initialize(), "initialize");
  header.append(title, search, tools); section.append(header); if (appearanceSettings) section.append(appearanceSettings); section.append(status, grid, confirmation, input);
  input.addEventListener("change", () => { const file = input.files?.[0]; if (file) void run(async () => { selected = await library.importTheme(file); input.value = ""; }); });

  async function exportEntry(entry) {
    const filename = entry.name.replace(/[\\/:*?"<>|]/g, "_") + ".zip";
    if (typeof win.StudyNative?.downloadFile === "function") win.StudyNative.downloadFile(new URL(library.exportUrl(entry.id), document.location.href).href, filename, "application/zip");
    else downloadFile(await library.exportTheme(entry.id), filename, document);
  }
  function paint() {
    if (disposed) return;
    for (const disclosure of disclosures.splice(0)) disclosure.dispose();
    grid.replaceChildren(); previews.clear(); confirmation.replaceChildren(); confirmation.hidden = !confirmDelete;
    const data = library.snapshot()?.value;
    title.textContent = t("外观", "Appearance");
    search.placeholder = t("搜索主题", "Search themes"); search.setAttribute("aria-label", search.placeholder);
    input.setAttribute("aria-label", t("导入主题 ZIP", "Import theme ZIP"));
    nameCaption.textContent = t("主题名称", "Theme name"); editorTitle.textContent = editingId ? t("编辑主题", "Edit theme") : t("新增主题", "New theme");
    initialize.hidden = !!data; importButton.hidden = !data; searchToggle.hidden = !data; tools.querySelector('[data-gallery-action="new"]').hidden = !data;
    cancelButton.hidden = !selected && !!editor?.hidden;
    save.hidden = !!editingId; update.hidden = !editingId; rename.hidden = !editingId;
    if (!data) { grid.append(el("p", t("先启用主题库，原有默认壁纸会保留。", "Create the library to retain your existing default wallpaper."))); return; }
    const query = search.value.trim().toLocaleLowerCase();
    for (const entry of data.entries.filter(entry => entry.name.toLocaleLowerCase().includes(query))) {
      const card = el("article", null, "wb-theme-card"); card.dataset.themeId = entry.id; card.classList.toggle("is-selected", selected === entry.id);
      const cardHeader = el("header", null, "wb-theme-card-header"), caption = el("strong", entry.name);
      cardHeader.append(caption);
      if (entry.id === data.defaultId) cardHeader.append(el("span", t("默认主题", "Default"), "wb-theme-default-badge"));
      const choose = el("button", null, "wb-theme-card-preview"); choose.type = "button";
      choose.setAttribute("aria-pressed", String(selected === entry.id)); choose.setAttribute("aria-label", t("预览：", "Preview: ") + entry.name);
      const sample = createThemePreview(document); previews.set(entry.id, { sample, config: entry.config });
      sample.update(entry.id === selected && editor && !editor.hidden ? getDraft() : themeForMode(entry.config, getDraft().mode)); choose.append(sample.element);
      choose.addEventListener("click", () => {
        if (busy) return; flush(); selected = entry.id; editingId = null; if (editor) editor.hidden = true; confirmDelete = null; preview(themeForMode(entry.config, getDraft().mode)); paint();
        grid.querySelector(`[data-theme-id="${entry.id}"] .wb-theme-card-preview`)?.focus({ preventScroll: true });
      });
      const settings = el("button"); settings.type = "button"; settings.title = t("设置：", "Settings: ") + entry.name; settings.setAttribute("aria-label", settings.title); settings.append(createUiIcon(document, "settings"));
      const actions = el("div", null, "wb-theme-card-actions");
      button(actions, "编辑", "Edit", "edit", () => startEdit(entry), "edit", { async: false });
      button(actions, "复制", "Copy", "copy", () => startEdit(entry, true), "copy", { async: false });
      button(actions, "设为默认", "Set default", "check", () => library.setDefault(entry.id), "set-default");
      button(actions, "导出主题 ZIP", "Export theme ZIP", "export", () => exportEntry(entry), "export");
      button(actions, "删除", "Delete", "delete", () => { confirmDelete = entry.id; expandedId = null; paint(); confirmation.scrollIntoView?.({ block: "nearest" }); confirmation.querySelector("button")?.focus(); }, "delete", { async: false }).classList.add("is-danger");
      const disclosure = createExpandableToolbar({ document, trigger: settings, content: actions, label: t("主题操作：", "Theme actions: ") + entry.name, anchor: "end" });
      disclosure.element.classList.add("wb-theme-card-toolbar"); disclosure.setExpanded(expandedId === entry.id, { animate: false });
      settings.addEventListener("click", () => { expandedId = disclosure.expanded ? entry.id : null; for (const other of disclosures) if (other !== disclosure) other.setExpanded(false); });
      disclosure.element.addEventListener("keydown", event => { if (event.key === "Escape" && !disclosure.expanded && expandedId === entry.id) expandedId = null; });
      disclosures.push(disclosure); card.append(cardHeader, choose, disclosure.element); grid.append(card);
    }
    if (!grid.childElementCount) grid.append(el("p", t("没有匹配的主题", "No matching themes")));
    if (confirmDelete) {
      const entry = data.entries.find(entry => entry.id === confirmDelete);
      if (entry) {
        confirmation.append(el("p", entry.id === data.defaultId ? t("请先将另一方案设为默认，再删除此方案。", "Choose another default before deleting this theme.") : t(`确认删除“${entry.name}”？其他主题和被引用的图片会保留。`, `Delete “${entry.name}”? Other themes and referenced images are retained.`)));
        if (entry.id !== data.defaultId) button(confirmation, "确认删除", "Confirm delete", null, async () => { await library.remove(entry.id); if (selected === entry.id) selected = null; confirmDelete = null; }, "confirm-delete");
        button(confirmation, "保留主题", "Keep theme", null, () => { confirmDelete = null; paint(); }, "cancel-delete", { async: false });
      }
    }
    for (const node of section.querySelectorAll("[data-label-zh]")) translate(node);
    for (const node of editor?.querySelectorAll("[data-label-zh]") || []) translate(node);
  }
  function translate(node) { const label = t(node.dataset.labelZh, node.dataset.labelEn); node.title = label; node.setAttribute("aria-label", label); if (!node.querySelector("svg")) node.textContent = label; }
  const unsubscribe = library.subscribe(() => { paint(); availability(); });
  const language = () => paint(); document.addEventListener("workbench:languagechange", language);
  void library.read().catch(() => { status.textContent = t("无法读取主题库，请检查连接后刷新。", "Cannot read themes. Check the connection and reload."); status.dataset.error = "true"; });
  paint();
  function refreshPreview() {
    for (const [id, { sample, config }] of previews) sample.update(id === selected && editor && !editor.hidden ? getDraft() : themeForMode(config, getDraft().mode));
  }
  return { refreshPreview, dispose() { disposed = true; themeSearch.dispose(); for (const disclosure of disclosures.splice(0)) disclosure.dispose(); unsubscribe(); document.removeEventListener("workbench:languagechange", language); section.remove(); } };
}
