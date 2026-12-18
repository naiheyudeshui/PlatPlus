import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { layoutRect, layoutScale, layoutViewport } from "./viewportGeometry.mjs";
﻿const SIDEBAR_COLLAPSED_HEIGHT = 46;
const SIDEBAR_COLLAPSE_AT = 86;
import { createUiIcon } from "./icons.mjs";
const DRAG_THRESHOLD = 4;
const sidebarResizeObservers = new WeakMap();
const sidebarSplitterRoots = new WeakSet();

// Drag a splitter between two sections to resize them; dragging a section
// below its minimum collapses it.  Bound once per navigator root.
function bindSidebarSplitters(root) {
  if (sidebarSplitterRoots.has(root)) return;
  sidebarSplitterRoots.add(root);
  root.addEventListener("pointerdown", (event) => {
    const splitter = event.target.closest?.(".splitter");
    if (!splitter || splitter.parentElement !== root || !splitter.dataset.splitter?.startsWith("sidebar:")) return;
    event.preventDefault();
    splitter.setPointerCapture?.(event.pointerId);
    document.body.classList.add("resizing");
    const index = Number(splitter.dataset.splitter.split(":")[1]);
    const onMove = (moveEvent) => resizeSidebarSection(root, index, moveEvent.clientY, splitter);
    const onUp = (upEvent) => {
      splitter.releasePointerCapture?.(upEvent.pointerId);
      document.body.classList.remove("resizing");
      splitter.removeEventListener("pointermove", onMove);
      splitter.removeEventListener("pointerup", onUp);
      splitter.removeEventListener("pointercancel", onUp);
    };
    splitter.addEventListener("pointermove", onMove);
    splitter.addEventListener("pointerup", onUp);
    splitter.addEventListener("pointercancel", onUp);
  });
}

const ICONS = {
  refresh: "refresh",
  moon: "moon",
  sun: "sun",
  collapse: "collapse",
  expand: "next",
};

const SECTION_ICONS = {
  open: "\u25be",
  closed: "\u25b8",
};

const DEFAULT_LOCALE = "zh";
const WORKBENCH_I18N = {
  zh: {
    "language.label": "\u8bed\u8a00",
    "language.zh": "\u4e2d\u6587",
    "language.en": "English",
    "theme.switchLight": "\u5207\u6362\u5230\u65e5\u95f4\u4e3b\u9898",
    "theme.switchDark": "\u5207\u6362\u5230\u591c\u95f4\u4e3b\u9898",
    "pane.collapse": "\u6536\u8d77\u533a\u57df",
    "pane.expand": "\u5c55\u5f00\u533a\u57df",
    "sidebar.collapse": "\u6536\u8d77\u5de6\u4fa7\u5bfc\u822a",
    "sidebar.expand": "\u5c55\u5f00\u5de6\u4fa7\u5bfc\u822a",
    "section.collapse": "\u6298\u53e0\u6b64\u680f\u76ee",
    "section.expand": "\u5c55\u5f00\u6b64\u680f\u76ee",
    "section.search": "\u641c\u7d22\u6b64\u680f\u76ee",
    "nav.favorites": "\u5e38\u7528",
    "nav.views": "\u5916\u89c2\u89c6\u56fe",
    "nav.tables": "\u539f\u59cb\u57fa\u672c\u8868",
    "nav.favoriteHint": "\u4ece\u4e0b\u65b9\u53ef\u62d6\u62fd\u81f3\u6b64",
    "nav.createView": "+ \u65b0\u5efa\u5916\u89c2\u89c6\u56fe",
    "button.clearFilters": "\u6e05\u9664\u7b5b\u9009",
    "button.addRecord": "\u65b0\u589e\u8bb0\u5f55",
    "tab.fields": "\u5b57\u6bb5\u8bf4\u660e",
    "tab.sql": "SQL",
    "grid.empty": "\u628a\u8868\u6216\u89c6\u56fe\u62d6\u5230\u8fd9\u91cc\uff0c\u6216\u5728\u76ee\u5f55\u4e2d\u70b9\u51fb\u5b83\u3002",
    "metric.add": "\u65b0\u589e\u6307\u6807",
    "metric.editBuiltins": "\u7f16\u8f91\u5185\u7f6e\u6307\u6807",
    "metric.manage": "\u7ba1\u7406\u6307\u6807",
    "metric.done": "\u5b8c\u6210\u6307\u6807\u7ba1\u7406",
    "section.settings": "\u680f\u76ee\u8bbe\u7f6e",
    "section.remove": "\u5220\u9664",
    "section.editView": "\u7f16\u8f91\u89c6\u56fe",
    "filter.clear": "\u6e05\u9664",
    "filter.apply": "\u5e94\u7528",
    "filter.search": "\u641c\u7d22",
    "filter.minimum": "\u6700\u5c0f\u503c",
    "filter.maximum": "\u6700\u5927\u503c",
    "filter.values": "\u53ef\u9009\u503c",
  },
  en: {
    "language.label": "Language",
    "language.zh": "Chinese",
    "language.en": "English",
    "theme.switchLight": "Switch to light theme",
    "theme.switchDark": "Switch to dark theme",
    "pane.collapse": "Collapse pane",
    "pane.expand": "Expand pane",
    "sidebar.collapse": "Collapse left navigation",
    "sidebar.expand": "Expand left navigation",
    "section.collapse": "Collapse this section",
    "section.expand": "Expand this section",
    "section.search": "Search this section",
    "nav.favorites": "Favorites",
    "nav.views": "Visual Views",
    "nav.tables": "Base Tables",
    "nav.favoriteHint": "Drag tables or views here",
    "nav.createView": "+ New Visual View",
    "button.clearFilters": "Clear Filters",
    "button.addRecord": "Add Record",
    "tab.fields": "Fields",
    "tab.sql": "SQL",
    "grid.empty": "Drop a table or view here, or click it in a catalog.",
    "metric.add": "Add Metric",
    "metric.editBuiltins": "Edit Built-ins",
    "metric.manage": "Manage Metrics",
    "metric.done": "Finish Metric Management",
    "section.settings": "Section settings",
    "section.remove": "Remove",
    "section.editView": "Edit view",
    "filter.clear": "Clear",
    "filter.apply": "Apply",
    "filter.search": "Search",
    "filter.minimum": "Minimum",
    "filter.maximum": "Maximum",
    "filter.values": "Values",
  },
};

let activeLocale = DEFAULT_LOCALE;
let hostTranslations = {};

Object.assign(WORKBENCH_I18N.zh, {
  "language.label": "\u8bed\u8a00",
  "language.zh": "\u4e2d\u6587",
  "language.en": "English",
  "theme.switchLight": "\u5207\u6362\u5230\u65e5\u95f4\u4e3b\u9898",
  "theme.switchDark": "\u5207\u6362\u5230\u591c\u95f4\u4e3b\u9898",
  "pane.collapse": "\u6536\u8d77\u533a\u57df",
  "pane.expand": "\u5c55\u5f00\u533a\u57df",
  "sidebar.collapse": "\u6536\u8d77\u5de6\u4fa7\u5bfc\u822a",
  "sidebar.expand": "\u5c55\u5f00\u5de6\u4fa7\u5bfc\u822a",
  "section.collapse": "\u6298\u53e0\u6b64\u680f\u76ee",
  "section.expand": "\u5c55\u5f00\u6b64\u680f\u76ee",
  "section.search": "\u641c\u7d22\u6b64\u680f\u76ee",
  "section.settings": "\u680f\u76ee\u8bbe\u7f6e",
  "section.remove": "\u5220\u9664",
  "section.editView": "\u7f16\u8f91\u89c6\u56fe",
  "filter.clear": "\u6e05\u9664",
  "filter.apply": "\u5e94\u7528",
  "filter.search": "\u641c\u7d22",
  "filter.minimum": "\u6700\u5c0f\u503c",
  "filter.maximum": "\u6700\u5927\u503c",
  "filter.values": "\u53ef\u9009\u503c",
});

export function t(key, replacements = {}) {
  const table = { ...(WORKBENCH_I18N[activeLocale] || WORKBENCH_I18N[DEFAULT_LOCALE]), ...(hostTranslations[activeLocale] || {}) };
  const fallback = { ...WORKBENCH_I18N[DEFAULT_LOCALE], ...(hostTranslations[DEFAULT_LOCALE] || {}) };
  const template = table[key] || fallback[key] || key;
  return Object.entries(replacements).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), template);
}

export function getWorkbenchLanguage() {
  return activeLocale;
}

export function applyWorkbenchLanguage(root = document) {
  document.documentElement.lang = activeLocale === "en" ? "en" : "zh-CN";
  document.documentElement.dataset.language = activeLocale;
  root.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
  root.querySelectorAll("[data-i18n-title]").forEach((node) => {
    const value = t(node.dataset.i18nTitle);
    node.title = value;
    node.setAttribute("aria-label", value);
  });
  root.querySelectorAll("[data-i18n-placeholder]").forEach((node) => { node.placeholder = t(node.dataset.i18nPlaceholder); });
}

export function setupLanguageSelect({ select, storageKey, initial = DEFAULT_LOCALE, translations = {}, onChange } = {}) {
  hostTranslations = translations || {};
  const supported = ["zh", "en"];
  activeLocale = supported.includes(localStorage.getItem(storageKey)) ? localStorage.getItem(storageKey) : initial;
  if (!supported.includes(activeLocale)) activeLocale = DEFAULT_LOCALE;
  const host = select?.closest(".language-control") || select?.parentElement || null;
  let trigger = null;
  let menu = null;
  if (host) {
    host.classList.add("language-menu-control");
    host.replaceChildren();
    trigger = Object.assign(document.createElement("button"), { type: "button", className: "language-button icon-button", textContent: activeLocale === "zh" ? "\u4e2d" : "EN" });
    trigger.dataset.languageTrigger = "true";
    menu = Object.assign(document.createElement("div"), { className: "language-menu", hidden: true });
    host.append(trigger, menu);
  }
  const apply = ({ notify = false } = {}) => {
    if (select) {
      select.value = activeLocale;
      select.title = t("language.label");
      select.setAttribute("aria-label", t("language.label"));
    }
    if (trigger) {
      trigger.textContent = activeLocale === "zh" ? "\u4e2d" : "EN";
      trigger.title = t("language.label");
      trigger.setAttribute("aria-label", t("language.label"));
      trigger.setAttribute("aria-expanded", String(menu && !menu.hidden));
    }
    if (menu) {
      menu.querySelectorAll("button").forEach((option) => {
        option.classList.toggle("active", option.dataset.locale === activeLocale);
        option.setAttribute("aria-pressed", String(option.dataset.locale === activeLocale));
      });
    }
    localStorage.setItem(storageKey, activeLocale);
    applyWorkbenchLanguage(document);
    if (notify) {
      onChange?.(activeLocale);
      document.dispatchEvent(new CustomEvent("workbench:languagechange", { detail: { locale: activeLocale } }));
    }
  };
  if (select) {
    select.replaceChildren(new Option(t("language.zh"), "zh"), new Option(t("language.en"), "en"));
    select.addEventListener("change", () => {
      activeLocale = supported.includes(select.value) ? select.value : DEFAULT_LOCALE;
      apply({ notify: true });
    });
  }
  if (menu && trigger) {
    const close = () => { menu.hidden = true; trigger.setAttribute("aria-expanded", "false"); };
    const renderMenu = () => {
      menu.replaceChildren(...supported.map((locale) => {
        const option = Object.assign(document.createElement("button"), { type: "button", textContent: t(`language.${locale}`) });
        option.dataset.locale = locale;
        option.addEventListener("click", () => {
          activeLocale = locale;
          if (select) select.value = locale;
          close();
          apply({ notify: true });
        });
        return option;
      }));
    };
    renderMenu();
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      trigger.setAttribute("aria-expanded", String(!menu.hidden));
      renderMenu();
      apply();
    });
    document.addEventListener("pointerdown", (event) => { if (!host.contains(event.target)) close(); });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
    document.addEventListener("workbench:languagechange", () => { renderMenu(); apply(); });
  }
  apply();
  return { get locale() { return activeLocale; }, setLocale(locale) { activeLocale = supported.includes(locale) ? locale : DEFAULT_LOCALE; apply({ notify: true }); } };
}

export function setupThemeToggle({ button, storageKey, initial = "dark" }) {
  const state = { mode: localStorage.getItem(storageKey) || initial };
  const apply = () => {
    document.documentElement.dataset.theme = state.mode;
    button.dataset.icon = state.mode === "dark" ? "moon" : "sun";
    button.title = state.mode === "dark" ? t("theme.switchLight") : t("theme.switchDark");
    button.setAttribute("aria-label", button.title);
    localStorage.setItem(storageKey, state.mode);
    applyIconButtons(document);
    document.dispatchEvent(new CustomEvent("workbench:themechange", { detail: { theme: state.mode } }));
  };
  button.addEventListener("click", () => {
    state.mode = state.mode === "dark" ? "light" : "dark";
    apply();
  });
  document.addEventListener("workbench:languagechange", apply);
  apply();
  return state;
}

export function applyIconButtons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((node) => {
    if (node.dataset.systemPlugin) return;
    const icon = ICONS[node.dataset.icon];
    if (!icon) return;
    node.replaceChildren(createUiIcon(node.ownerDocument, icon));
    node.classList.add("symbol-button");
  });
}

export function renderSidebarSections(root, sections, { storageKey, onSelect, onRender }) {
  bindSidebarSplitters(root);
  root.dataset.sidebarStateStorageKey = `${storageKey}:state`;
  const favorites = loadJson(storageKey, []);
  const itemOrder = loadJson(`${storageKey}:order`, {});
  const collapsed = loadJson(root.dataset.sidebarStateStorageKey, {});
  const visibleSections = sections.map((section) => (
    section.id === "favorites" ? { ...section, items: orderItems(favoriteItems(sections, favorites), itemOrder[section.id]) } : { ...section, items: orderItems(section.items, itemOrder[section.id]) }
  ));

  root.replaceChildren();
  visibleSections.forEach((section, index) => {
    const pane = document.createElement("section");
    pane.className = `pane ${section.className || ""}`.trim();
    pane.dataset.sectionId = section.id;
    pane.dataset.sectionSize = section.size || "1fr";
    if (section.collapsedWhenEmpty && !section.items.length && collapsed[section.id] === undefined) collapsed[section.id] = true;
    if (section.items.some((item) => item.active)) pane.classList.add("section-active");
    if (collapsed[section.id]) pane.classList.add("section-collapsed");

    const title = document.createElement("div");
    title.className = "pane-title";
    title.innerHTML = `<h2>${section.title}</h2><span>${section.items.length}</span>`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "section-toggle";
    toggle.textContent = collapsed[section.id] ? SECTION_ICONS.closed : SECTION_ICONS.open;
    toggle.title = collapsed[section.id] ? t("section.expand") : t("section.collapse");
    toggle.setAttribute("aria-label", toggle.title);
    toggle.addEventListener("click", () => {
      collapsed[section.id] = !collapsed[section.id];
      localStorage.setItem(root.dataset.sidebarStateStorageKey, JSON.stringify(collapsed));
      renderSidebarSections(root, sections, { storageKey, onSelect, onRender });
    });
    title.prepend(toggle);
    installFavoriteDrop(title, section, favorites, storageKey, root, collapsed, sections, onSelect, onRender, itemOrder);

    const list = Object.assign(document.createElement("div"), { className: "nav-list" });
    installFavoriteDrop(list, section, favorites, storageKey, root, collapsed, sections, onSelect, onRender, itemOrder);
    section.items.forEach((item) => {
      list.append(navItem(section, item, favorites, storageKey, () => onSelect(section, item), () => {
        renderSidebarSections(root, sections, { storageKey, onSelect, onRender });
      }));
    });
    pane.append(title, list);
    root.append(pane);

    if (index < visibleSections.length - 1) {
      const splitter = Object.assign(document.createElement("div"), { className: "splitter horizontal" });
      splitter.dataset.splitter = `sidebar:${index}`;
      splitter.role = "separator";
      splitter.setAttribute("aria-orientation", "horizontal");
      root.append(splitter);
    }
  });
  localStorage.setItem(root.dataset.sidebarStateStorageKey, JSON.stringify(collapsed));
  applySidebarRows(root, visibleSections);
  if (typeof ResizeObserver === "function" && !sidebarResizeObservers.has(root)) {
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => applySidebarRows(root, sidebarSections(root)));
    });
    observer.observe(root);
    sidebarResizeObservers.set(root, observer);
  }
  // Section titles can change height on their own (fonts, wrapping); the row
  // budget depends on them, so they are observed as well.
  // Re-observe after every render so replaced titles are not kept alive.
  const observer = sidebarResizeObservers.get(root);
  if (observer) {
    observer.disconnect();
    observer.observe(root);
    root.querySelectorAll(":scope > .pane > .pane-title").forEach((title) => observer.observe(title));
  }
  onRender?.(root);
}

export function disposeSidebarSections(root) {
  sidebarResizeObservers.get(root)?.disconnect();
  sidebarResizeObservers.delete(root);
}

export function installNavigatorControls(root, descriptors, { storageKey, rerender }) {
  const controlKey = `${storageKey}:controls`;
  const controls = loadJson(controlKey, {});
  const update = (sectionId, patch) => {
    controls[sectionId] = { ...(controls[sectionId] || {}), ...patch };
    localStorage.setItem(controlKey, JSON.stringify(controls));
  };

  for (const descriptor of descriptors) {
    const pane = root.querySelector(`.pane[data-section-id="${CSS.escape(descriptor.id)}"]`);
    const title = pane?.querySelector(".pane-title");
    const list = pane?.querySelector(".nav-list");
    if (!pane || !title || !list) continue;
    const state = controls[descriptor.id] || {};
    pane.classList.toggle("navigator-settings", Boolean(state.settings));
    const actions = document.createElement("div");
    actions.className = "pane-controls";
    if (descriptor.search) {
      const search = Object.assign(document.createElement("button"), { type: "button", className: `pane-control${state.search ? " active" : ""}`, textContent: "\u2315", title: "Search this section" });
      search.textContent = "\u2315";
      search.title = t("section.search");
      search.setAttribute("aria-label", search.title);
      search.addEventListener("click", () => { update(descriptor.id, { search: !state.search }); rerender(); });
      actions.append(search);
    }
    if (descriptor.settings) {
      const settings = Object.assign(document.createElement("button"), { type: "button", className: `pane-control${state.settings ? " active" : ""}`, textContent: "\u2699", title: "Section settings" });
      settings.textContent = "\u2699";
      settings.title = t("section.settings");
      settings.setAttribute("aria-label", settings.title);
      settings.addEventListener("click", () => { update(descriptor.id, { settings: !state.settings }); rerender(); });
      actions.append(settings);
    }
    if (actions.childElementCount) title.insertBefore(actions, title.querySelector("span"));
    if (state.search) {
      const input = Object.assign(document.createElement("input"), { type: "search", className: "navigator-search", placeholder: "Search this section", value: state.query || "" });
      const filter = () => {
        const query = input.value.trim().toLocaleLowerCase();
        list.querySelectorAll(".nav-item").forEach((item) => { item.hidden = Boolean(query) && !item.textContent.toLocaleLowerCase().includes(query); });
      };
      input.placeholder = t("section.search");
      bindSearchBox({input, onInput(query) { update(descriptor.id, { query }); filter(); },
        getResults: () => list.querySelectorAll(".nav-item:not([hidden])"),
        onEscape() { update(descriptor.id, { search: false, query: "" }); rerender(); }});
      list.prepend(input); filter(); requestAnimationFrame(() => input.focus());
    }
    if (state.settings && descriptor.hint) list.prepend(Object.assign(document.createElement("div"), { className: "favorite-drop-hint", textContent: descriptor.hint }));
    if (state.settings && descriptor.create) {
      const create = Object.assign(document.createElement("button"), { type: "button", className: "create-view-card", textContent: descriptor.create.label });
      create.addEventListener("click", descriptor.create.onClick); list.prepend(create);
    }
    if (state.settings && descriptor.remove) {
      list.querySelectorAll(".nav-item").forEach((item) => {
        const id = item.dataset.itemId;
        if (!descriptor.remove.canRemove?.(id)) return;
        const remove = Object.assign(document.createElement("button"), { type: "button", className: "view-delete", textContent: "\u00d7", title: "Remove" });
        remove.textContent = "\u00d7";
        remove.title = t("section.remove");
        remove.setAttribute("aria-label", remove.title);
        remove.addEventListener("click", (event) => { event.stopPropagation(); descriptor.remove.onRemove(id); });
        item.append(remove);
      });
    }
    if (state.settings && descriptor.edit) {
      list.querySelectorAll(".nav-item").forEach((item) => {
        const id = item.dataset.itemId;
        if (!descriptor.edit.canEdit?.(id)) return;
        const edit = Object.assign(document.createElement("button"), { type: "button", className: "view-edit", textContent: "\u2699", title: "Edit view" });
        edit.textContent = "\u2699";
        edit.title = t("section.editView");
        edit.setAttribute("aria-label", edit.title);
        edit.addEventListener("click", (event) => { event.stopPropagation(); descriptor.edit.onEdit(id); });
        item.append(edit);
      });
    }
  }
}

function installFavoriteDrop(target, section, favorites, storageKey, root, collapsed, sections, onSelect, onRender, itemOrder) {
  target.addEventListener("dragover", (event) => {
    event.preventDefault();
  });
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    const source = JSON.parse(event.dataTransfer.getData("application/x-workbench-item") || "null");
    if (!source?.id || (section.id !== source.section && section.id !== "favorites")) return;
    if (section.id === "favorites" && !favorites.includes(source.id)) favorites.push(source.id);
    const targetItem = event.target.closest(".nav-item");
    const order = [...(itemOrder[section.id] || section.items.map((item) => item.id))].filter((id) => id !== source.id);
    const at = targetItem ? Math.max(0, order.indexOf(targetItem.dataset.itemId)) : order.length;
    order.splice(at, 0, source.id);
    itemOrder[section.id] = order;
    localStorage.setItem(`${storageKey}:order`, JSON.stringify(itemOrder));
    localStorage.setItem(storageKey, JSON.stringify(favorites));
    collapsed.favorites = false;
    localStorage.setItem(root.dataset.sidebarStateStorageKey, JSON.stringify(collapsed));
    renderSidebarSections(root, sections, { storageKey, onSelect, onRender });
  });
}

function navItem(section, item, favorites, storageKey, select, rerender) {
  const button = document.createElement("button");
  button.type = "button";
  button.draggable = true;
  button.dataset.itemId = item.id;
  button.className = `nav-item ${section.itemClass || ""} ${item.active ? "active" : ""}`.trim();
  const icon=document.createElement("b"), label=document.createElement("span"),detail=document.createElement("small");
  icon.textContent=item.kind || section.kind || "ITEM";label.textContent=item.label;detail.textContent=item.detail || item.id;
  button.append(icon,label,detail);button.title=[item.label,item.detail || item.id].filter(Boolean).join(" · ");
  button.setAttribute("aria-label",button.title);
  button.addEventListener("click", select);
  button.addEventListener("dragstart", (event) => { event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.setData("application/x-workbench-item", JSON.stringify({ id: item.id, section: section.id })); });
  return button;
}

function orderItems(items, order = []) { const rank = new Map(order.map((id, index) => [id, index])); return [...items].sort((left, right) => (rank.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.id) ?? Number.MAX_SAFE_INTEGER)); }

function applySidebarRows(root, sections) {
  const collapsed = loadJson(root.dataset.sidebarStateStorageKey, {});
  const panes = [...root.querySelectorAll(":scope > .pane")];
  if (!panes.length) return;

  // Allocate the sidebar from one explicit height budget.  The old `fr`
  // rows let a large lower section consume the whole grid and move the
  // other sections unpredictably.  A section's natural height is its title
  // plus its cards; when the natural sum exceeds H, open sections share the
  // remaining budget and their nav lists scroll independently.
  const gap = 6;
  // clientHeight includes padding; the grid tracks only get the content box.
  const style = getComputedStyle(root);
  const contentHeight = root.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
  const available = Math.max(0, contentHeight - gap * Math.max(0, panes.length - 1));
  const rows = panes.map((pane) => {
    const id = pane.dataset.sectionId;
    const title = Math.max(SIDEBAR_COLLAPSED_HEIGHT, pane.querySelector(":scope > .pane-title")?.offsetHeight || SIDEBAR_COLLAPSED_HEIGHT);
    const list = pane.querySelector(":scope > .nav-list");
    const count = list?.querySelectorAll(":scope > .nav-item").length || 0;
    const cardHeights = [...(list?.querySelectorAll(":scope > .nav-item") || [])].map((item) => Math.max(50, item.offsetHeight || 50));
    const cardStep = cardHeights.length ? cardHeights.reduce((sum, height) => sum + height, 0) / cardHeights.length + 6 : 0;
    return { pane, collapsed: pane.classList.contains("section-collapsed") || Boolean(collapsed[id]), title, natural: title + (count ? 16 + count * cardStep : 16) };
  });
  const open = rows.filter((row) => !row.collapsed);
  const collapsedHeight = rows.filter((row) => row.collapsed).reduce((sum, row) => sum + row.title, 0);
  const naturalOpen = open.reduce((sum, row) => sum + Math.max(118, row.natural), 0);
  const openBudget = Math.max(0, available - collapsedHeight);
  // Rows must never be derived px-for-px from the root's own height: when the
  // root is content-sized (e.g. an auto-height shell), writing H back into the
  // grid grows H, the ResizeObserver fires, and the sections stretch forever.
  // Use `fr` for the flexible part instead.  In a definite-height pane the
  // `fr` track absorbs the leftover space; in an auto-height pane it falls
  // back to its minimum, so the layout is a fixed point either way.
  const share = Math.floor(openBudget / Math.max(1, open.length));
  const lastOpen = open[open.length - 1];
  const openTrack = (row) => {
    const natural = Math.max(118, Math.round(row.natural));
    if (naturalOpen <= openBudget) return row === lastOpen ? `minmax(${natural}px, 1fr)` : `${natural}px`;
    // Never allocate less than a title plus one complete card.  If the
    // total exceeds H, open sections share the space and their lists scroll.
    return natural <= share ? `${natural}px` : `minmax(${Math.round(row.title + 50)}px, 1fr)`;
  };
  const defaultRows = rows.flatMap((row, index) => {
    const track = row.collapsed ? `${row.title}px` : openTrack(row);
    return index < rows.length - 1 ? [track, `${gap}px`] : [track];
  });
  // Do not revive a persisted row string here: it was measured against a
  // previous H/card count and is precisely what caused one section to affect
  // another after redraw.  Manual splitter movement still updates the live
  // grid until the next intentional recomputation.
  root.style.gridTemplateRows = defaultRows.join(" ");
}

function resizeSidebarSection(column, index, clientY, splitter) {
  const left = column?.querySelector?.(":scope > .pane") ? column : splitter?.parentElement;
  if (!left) return;
  const panes = [...left.querySelectorAll(":scope > .pane")];
  const firstPane = [...panes.slice(0, index + 1)].reverse().find((pane) => !pane.classList.contains("section-collapsed"));
  const secondPane = panes.slice(index + 1).find((pane) => !pane.classList.contains("section-collapsed"));
  if (!firstPane || !secondPane) return;

  const firstRect = layoutRect(firstPane);
  const secondRect = layoutRect(secondPane);
  const splitterRect = layoutRect(splitter);
  const fixedRowsBeforeHandle = splitterRect.top - firstRect.bottom;
  const pairTop = firstRect.top + fixedRowsBeforeHandle;
  const pairHeight = firstRect.height + secondRect.height;
  const firstHeight = clientY / layoutScale(splitter) - pairTop;
  const secondHeight = pairHeight - firstHeight;
  if (firstHeight <= SIDEBAR_COLLAPSE_AT) {
    collapseSidebarPane(left, firstPane.dataset.sectionId);
    return;
  }
  if (secondHeight <= SIDEBAR_COLLAPSE_AT) {
    collapseSidebarPane(left, secondPane.dataset.sectionId);
    return;
  }
  const rows = panes.flatMap((pane, position) => {
    const height = pane === firstPane
      ? firstHeight
      : pane === secondPane
        ? secondHeight
        : pane.classList.contains("section-collapsed")
          ? SIDEBAR_COLLAPSED_HEIGHT
          : layoutRect(pane).height;
    return position < panes.length - 1 ? [`${Math.round(height)}px`, "6px"] : [`${Math.round(height)}px`];
  });
  left.style.gridTemplateRows = rows.join(" ");
}

function collapseSidebarPane(root, sectionId) {
  const collapsed = loadJson(root.dataset.sidebarStateStorageKey, {});
  collapsed[sectionId] = true;
  localStorage.setItem(root.dataset.sidebarStateStorageKey, JSON.stringify(collapsed));
  const pane = root.querySelector(`.pane[data-section-id="${CSS.escape(sectionId)}"]`);
  if (pane) pane.classList.add("section-collapsed");
  applySidebarRows(root, sidebarSections(root));
}

function sidebarSections(root) {
  return [...root.querySelectorAll(":scope > .pane")].map((pane) => ({
    id: pane.dataset.sectionId,
    size: pane.dataset.sectionSize || "1fr",
  }));
}

function favoriteItems(sections, favorites) {
  const map = new Map();
  sections.filter((section) => section.id !== "favorites").forEach((section) => {
    section.items.forEach((item) => map.set(item.id, item));
  });
  return favorites.map((id) => map.get(id)).filter(Boolean);
}

function loadJson(storageKey, fallback) {
  try {
    return JSON.parse(localStorage.getItem(storageKey) || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

export function describeColumnFilter(columns, rows, columnName) {
  const column = (columns || []).find((item) => (item.name || item) === columnName) || {};
  const values = [...new Set((rows || []).map((row) => row[columnName]).filter((value) => value !== null && value !== undefined && String(value) !== ""))];
  const numeric = /int|real|float|double|numeric|decimal/i.test(column.type || "");
  if (numeric) return { kind: "range", values: values.map(Number).filter(Number.isFinite).sort((a, b) => a - b), column };
  if (column.foreign_key || (values.length >= 2 && values.length <= 16)) {
    return { kind: "choices", values: values.map(String).sort((a, b) => a.localeCompare(b)), column };
  }
  return { kind: "text", values: [], column };
}

export function openTableFilterPopover({ anchor, descriptor, current, onApply, onClear, labels = {} }) {
  document.querySelector(".table-filter-popover")?.remove();
  const text = {
    clear: labels.clear || t("filter.clear"),
    apply: labels.apply || t("filter.apply"),
    search: labels.search || t("filter.search"),
    minimum: labels.minimum || t("filter.minimum"),
    maximum: labels.maximum || t("filter.maximum"),
    values: labels.values || t("filter.values"),
  };
  const popover = document.createElement("section");
  popover.className = "table-filter-popover";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", `${descriptor.column?.name || ""} filter`);
  const close = () => {
    popover.remove();
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("keydown", onKeydown);
  };
  const onOutside = (event) => { if (!popover.contains(event.target) && event.target !== anchor) close(); };
  const onKeydown = (event) => { if (event.key === "Escape") close(); };
  const content = document.createElement("div");
  content.className = "table-filter-content";
  let readFilter = () => null;
  if (descriptor.kind === "choices") {
    const search = document.createElement("input");
    search.type = "search"; search.placeholder = text.search; search.className = "table-filter-search";
    const list = document.createElement("div"); list.className = "table-filter-choice-list";
    const selected = new Set(current?.values || []);
    descriptor.values.forEach((value) => {
      const label = document.createElement("label");
      const input = document.createElement("input"); input.type = "checkbox"; input.value = value; input.checked = selected.has(value);
      label.append(input, document.createTextNode(value)); list.append(label);
    });
    bindSearchBox({ input: search, getResults: () => list.querySelectorAll("label:not([hidden]) input"), onInput() {
      const needle = search.value.trim().toLocaleLowerCase();
      list.querySelectorAll("label").forEach((label) => { label.hidden = Boolean(needle) && !label.textContent.toLocaleLowerCase().includes(needle); });
    }});
    content.append(search, list);
    readFilter = () => ({ column: descriptor.column.name, kind: "choices", values: [...list.querySelectorAll("input:checked")].map((input) => input.value) });
  } else if (descriptor.kind === "range") {
    const min = document.createElement("input"); min.type = "number"; min.step = "any"; min.placeholder = text.minimum; min.value = current?.min || "";
    const max = document.createElement("input"); max.type = "number"; max.step = "any"; max.placeholder = text.maximum; max.value = current?.max || "";
    content.append(min, max);
    readFilter = () => ({ column: descriptor.column.name, kind: "range", min: min.value, max: max.value });
  } else {
    const input = document.createElement("input"); input.type = "search"; input.placeholder = text.search; input.value = current?.value || "";
    bindSearchBox({input, onSubmit: () => apply.click()});
    content.append(input);
    readFilter = () => ({ column: descriptor.column.name, kind: "text", value: input.value.trim() });
  }
  const footer = document.createElement("footer");
  const clear = document.createElement("button"); clear.type = "button"; clear.textContent = text.clear;
  const apply = document.createElement("button"); apply.type = "button"; apply.className = "primary"; apply.textContent = text.apply;
  clear.addEventListener("click", () => { onClear?.(); close(); });
  apply.addEventListener("click", () => { onApply?.(readFilter()); close(); });
  footer.append(clear, apply); popover.append(content, footer); document.body.append(popover);
  const rect = layoutRect(anchor), viewport = layoutViewport(popover);
  popover.style.left = `${Math.max(8, Math.min(rect.left, viewport.width - popover.offsetWidth - 8))}px`;
  popover.style.top = `${Math.max(8, Math.min(rect.bottom + 4, viewport.height - popover.offsetHeight - 8))}px`;
  requestAnimationFrame(() => { document.addEventListener("pointerdown", onOutside, true); document.addEventListener("keydown", onKeydown); popover.querySelector("input")?.focus(); });
  return popover;
}

