import { createApplicationLauncherState, searchApplications } from "./applicationLauncherState.mjs?v=20261029-grid-sort1";
import { bindTouchDrag } from "../touchDrag.mjs?v=20261102-touch-owner1";
import { createSortableList } from "../components/sortableList.mjs?v=20261119-paired2";
import { createUiIcon, createPluginIcon } from "../icons.mjs";
import { positionAnchoredPanel } from "./anchoredPanel.mjs";

export const applicationLauncherLabels = {
  zh: { all: "全部应用", search: "搜索应用…", pinned: "固定应用", pin: "固定", unpin: "取消固定", empty: "没有找到应用", clear: "清空搜索", opening: "正在打开应用", failed: "无法打开应用", storage: "固定偏好未能保存，本次会话仍可使用", fallback: "应用", hint: "点击打开 · 拖到 Dock 固定，拖到工作区创建窗格（触屏请长按）", orderVertical: "拖动图标调整顺序 · Alt＋上下方向键也可排序", order: "拖动图标调整顺序 · Alt＋左右方向键也可排序" },
  en: { all: "All apps", search: "Search apps…", pinned: "Pinned apps", pin: "Pin", unpin: "Unpin", empty: "No apps found", clear: "Clear search", opening: "Opening app", failed: "Unable to open app", storage: "Pin preferences could not be saved; they remain available for this session", fallback: "App", hint: "Click to open · Drag to Dock to pin, or to the workspace to create a pane (hold on touch)", orderVertical: "Drag icons to reorder · Or use Alt + Up/Down", order: "Drag icons to reorder · Or use Alt + Left/Right" },
};
let sequence = 0;

/** Shared host chrome. It knows applications and preferences, never plugin renderers or databases. */
export function createApplicationLauncher({ document, mount, storage, storageKey = "workbench-bsp-dock", labels = {}, onActivate, onBeginDrag, getDropApplication, onChangePins, onError }) {
  // Other products can mount this component without editing their shared CSS.
  if (!document.querySelector("link[data-wb-application-launcher]")) {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/platform/web/shell/applicationLauncher.css?v=20261213-shell1";
    stylesheet.dataset.wbApplicationLauncher = "true";
    document.head.append(stylesheet);
  }
  const view = document.defaultView;
  let text = { ...applicationLauncherLabels.zh, ...labels };
  let actions = [];
  let disposed = false;
  let composing = false;
  let restoreTarget = null;
  const dragBindings = new Map();
  let dragOrigin = null;
  let keepMenuOnDragEnd = false;
  let storageFailed = false;
  const pending = new Set();
  const listeners = [];
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    listeners.push(() => target.removeEventListener(type, handler, options));
  };
  const element = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value != null) el.textContent = value;
    if (tag === "button") el.type = "button";
    return el;
  };
  const nameButton = (button, name) => { button.title = name; button.setAttribute("aria-label", name); };
  const root = element("div", "wb-application-launcher");
  const appButton = element("button", "app-launcher-button wb-launcher-icon-button");
  // A grid rather than a product badge; kept code-native for theme inheritance.
  const glyph = createUiIcon(document, "app");
  glyph.setAttribute("aria-hidden", "true");
  appButton.append(glyph);
  const dock = element("nav", "wb-bsp-dock wb-launcher-pins");
  root.append(appButton, dock);
  mount.append(root);
  const menu = element("section", "wb-app-menu wb-launcher-panel");
  menu.hidden = true;
  menu.id = `wb-launcher-${++sequence}`;
  menu.setAttribute("role", "dialog");
  const title = element("strong", "wb-launcher-title");
  title.id = `${menu.id}-title`;
  menu.setAttribute("aria-labelledby", title.id);
  const panelSearch = element("input", "wb-launcher-panel-search");
  panelSearch.type = "search";
  panelSearch.id = `${menu.id}-search`;
  panelSearch.hidden = true;
  const searchToggle = element("button", "wb-launcher-search-toggle");
  searchToggle.append(createUiIcon(document, "search"));
  searchToggle.setAttribute("aria-controls", panelSearch.id);
  searchToggle.setAttribute("aria-expanded", "false");
  const heading = element("div", "wb-launcher-heading");
  heading.append(title, searchToggle);
  const hint = element("p", "wb-launcher-hint");
  const results = element("div", "wb-launcher-results");
  const status = element("p", "wb-launcher-status");
  status.setAttribute("role", "status");
  menu.append(heading, panelSearch, hint, results, status);
  document.body.append(menu);
  for (const control of [appButton]) {
    control.setAttribute("aria-controls", menu.id);
    control.setAttribute("aria-expanded", "false");
    control.setAttribute("aria-haspopup", "dialog");
  }
  const state = createApplicationLauncherState({ storage, storageKey, onError: () => {
    if (storageFailed) return;
    storageFailed = true;
    status.textContent = text.storage;
    onError?.(new Error(text.storage));
  } });
  const position = () => {
    if (menu.hidden) return;
    positionAnchoredPanel(menu, root);
  };
  const close = ({ restoreFocus = false } = {}) => {
    sortable.cancel(); directorySortable.cancel();
    menu.hidden = true;
    appButton.setAttribute("aria-expanded", "false");
    panelSearch.hidden = true;
    searchToggle.setAttribute("aria-expanded", "false");
    if (document.activeElement === panelSearch) panelSearch.blur();
    if (restoreFocus && restoreTarget?.isConnected) {
      restoreTarget.focus();
    }
  };
  const icon = (app) => {
    const wrap = element("span", "wb-launcher-app-icon");
    wrap.setAttribute("aria-hidden", "true");
    const fallback = element("span", "wb-launcher-fallback");
    fallback.append(createUiIcon(document, "app"));
    wrap.append(fallback);
    if (app.icon) {
      const img = createPluginIcon(document, app.iconDescriptor || { src: app.icon, mode: "original" }, {
        onError: () => { img.remove(); fallback.hidden = false; },
      });
      fallback.hidden = true;
      wrap.append(img);
    }
    return wrap;
  };
  const activate = async (id) => {
    if (disposed || pending.has(id) || !state.applications().some((app) => app.applicationId === id)) return;
    pending.add(id);
    status.textContent = text.opening;
    menu.setAttribute("aria-busy", "true");
    try {
      await onActivate?.(id);
      if (!disposed) { status.textContent = storageFailed ? text.storage : ""; close(); }
    } catch (error) {
      if (!disposed) {
        status.textContent = `${text.failed}: ${error.message || error}`;
        // A Dock launch error is not a request to open All apps. Keep an
        // already-open directory and let the host show its error otherwise.
        onError?.(error);
      }
    } finally {
      pending.delete(id);
      if (!disposed && !pending.size) menu.removeAttribute("aria-busy");
    }
  };
  const finishDrag = () => {
    menu.classList.remove("is-dragging");
    if (dragOrigin && !keepMenuOnDragEnd) close();
    dragOrigin = null; keepMenuOnDragEnd = false;
  };
  listen(document, "dragend", finishDrag);
  const drag = (button, app) => {
    button.draggable = Boolean(onBeginDrag);
    const start = (event) => {
      onBeginDrag?.(event, app.applicationId, app.label);
      dragOrigin = results.contains(button) ? "directory" : "dock";
      keepMenuOnDragEnd = false;
      // Keep the native drag source painted. The directory remains a target
      // while sorting; leaving its bounds reaches existing workspace targets.
      if (menu.contains(button)) menu.classList.add("is-dragging");
    };
    button.addEventListener("dragstart", start);
    if (onBeginDrag) dragBindings.set(button, bindTouchDrag(button, { onStart: start }));
    button.addEventListener("dragend", () => {
      finishDrag();
      // A committed reorder replaces the source DOM. Native dragend still
      // reaches that detached button, but cannot bubble to host cleanup.
      if (!button.isConnected) document.dispatchEvent(new view.Event("dragend"));
    });
  };
  const changed = () => { render(); onChangePins?.(state.pinnedIds()); };
  const pin = (id, value) => { state.setPinned(id, value); changed(); };
  const dockAxis = () => view.getComputedStyle(dock).flexDirection.startsWith("column") ? "vertical" : "horizontal";
  const sortable = createSortableList({
    container: dock, axis: dockAxis,
    getDragId: event => {
      const id = getDropApplication?.(event);
      return state.applications().some(app => app.applicationId === id) ? id : null;
    },
    externalSize: () => {
      const width = parseFloat(view.getComputedStyle(dock).getPropertyValue("--wb-sortable-size")) || 38;
      return { width, height: dock.querySelector(".wb-launcher-shortcut")?.getBoundingClientRect().height || 38 };
    },
    onCommit: ({ id, beforeId }) => {
      if (state.placePinned(id, beforeId)) changed();
    },
    onError,
  });
  const directorySortable = createSortableList({
    container: results, axis: "grid", getId: row => row.dataset.applicationId,
    getDragId: event => {
      const id = getDropApplication?.(event);
      return [...results.children].some(row => row.dataset.applicationId === id) ? id : null;
    },
    onCommit: ({ id, beforeId }) => {
      keepMenuOnDragEnd = true;
      if (state.placeApplication(id, beforeId, { unpin: dragOrigin === "dock" })) changed();
    },
    onError,
  });
  const receive = (target, handler) => {
    target.addEventListener("dragover", (event) => {
      if (!getDropApplication?.(event)) return;
      event.preventDefault();
      event.stopPropagation();
      target.classList.add("is-drop-target");
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    target.addEventListener("dragleave", () => target.classList.remove("is-drop-target"));
    target.addEventListener("drop", (event) => {
      target.classList.remove("is-drop-target");
      const id = getDropApplication?.(event);
      if (!id || !state.applications().some((app) => app.applicationId === id)) return;
      event.preventDefault();
      event.stopPropagation();
      handler(id);
    });
  };
  const renderResults = () => {
    directorySortable.refresh();
    const focused = results.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.dataset.applicationId;
    const focusedAction = focused?.dataset.action;
    const scroll = results.scrollTop;
    for (const [button, dispose] of dragBindings) if (results.contains(button)) { dispose(); dragBindings.delete(button); }
    results.replaceChildren();
    const pinned = state.pinnedIds();
    for (const app of searchApplications([...state.applications(), ...actions], panelSearch.value)) {
      const row = element("div", "wb-launcher-row");
      if (app.href) {
        const link = element("a", "wb-app-menu-item wb-launcher-result");
        link.href = app.href;
        link.draggable = false;
        link.dataset.applicationId = app.applicationId;
        link.dataset.action = "activate";
        nameButton(link, app.label);
        link.append(icon(app), element("span", "wb-launcher-app-name", app.label));
        link.addEventListener("click", () => close());
        row.append(link);
        results.append(row);
        continue;
      }
      row.dataset.applicationId = app.applicationId;
      const launch = element("button", "wb-app-menu-item wb-launcher-result");
      launch.dataset.pluginId = app.applicationId;
      launch.dataset.applicationId = app.applicationId;
      launch.dataset.action = "activate";
      launch.append(icon(app), element("span", "wb-launcher-app-name", app.label));
      launch.title = app.label;
      launch.addEventListener("click", () => { void activate(app.applicationId); });
      drag(launch, app);
      const controls = element("div", "wb-launcher-row-actions");
      const isPinned = pinned.includes(app.applicationId);
      const toggle = element("button", "wb-launcher-pin");
      toggle.append(createUiIcon(document, "pin"));
      toggle.dataset.applicationId = app.applicationId;
      toggle.dataset.action = "pin";
      toggle.setAttribute("aria-pressed", String(isPinned));
      nameButton(toggle, `${isPinned ? text.unpin : text.pin}: ${app.label}`);
      toggle.addEventListener("click", () => pin(app.applicationId, !isPinned));
      controls.append(toggle);
      row.append(launch, controls);
      results.append(row);
    }
    if (!results.children.length) {
      results.append(element("p", "wb-launcher-empty", text.empty));
      if (panelSearch.value) {
        const clear = element("button", "wb-launcher-clear", text.clear);
        clear.addEventListener("click", () => { setQuery(""); panelSearch.focus(); });
        results.append(clear);
      }
    }
    results.scrollTop = scroll;
    if (focused) {
      const replacement = [...results.querySelectorAll("button,a[href]")].find((button) => button.dataset.applicationId === focusedId && button.dataset.action === focusedAction && !button.disabled);
      (replacement || (panelSearch.hidden ? searchToggle : panelSearch)).focus();
    }
  };
  const render = () => {
    sortable.refresh();
    const scroll = dock.scrollLeft, scrollTop = dock.scrollTop;
    const focusedId = dock.contains(document.activeElement) ? document.activeElement.dataset.pluginId : null;
    for (const [button, dispose] of dragBindings) if (dock.contains(button)) { dispose(); dragBindings.delete(button); }
    dock.replaceChildren();
    for (const id of state.pinnedIds()) {
      const app = state.applications().find((entry) => entry.applicationId === id);
      if (!app) continue;
      const button = element("button", "wb-bsp-dock-item wb-launcher-shortcut");
      button.dataset.pluginId = id;
      button.dataset.sortId = id;
      nameButton(button, app.label);
      button.append(icon(app));
      button.addEventListener("click", () => { void activate(id); });
      drag(button, app);
      dock.append(button);
    }
    dock.scrollLeft = scroll; dock.scrollTop = scrollTop;
    if (focusedId) [...dock.children].find((button) => button.dataset.pluginId === focusedId)?.focus({ preventScroll: true });
    renderResults();
  };
  const setQuery = (query) => { panelSearch.value = query; renderResults(); };
  const open = ({ query, focusSearch = false, source = document.activeElement } = {}) => {
    if (disposed) return;
    if (menu.hidden) restoreTarget = source;
    if (query !== undefined) setQuery(query);
    menu.hidden = false;
    appButton.setAttribute("aria-expanded", "true");
    panelSearch.hidden = !(focusSearch || query);
    searchToggle.setAttribute("aria-expanded", String(!panelSearch.hidden));
    position();
    if (focusSearch) panelSearch.focus();
  };
  listen(appButton, "click", () => { if (menu.hidden) { open({ query: "", source: appButton }); searchToggle.focus({ preventScroll: true }); } else close({ restoreFocus: true }); });
  listen(searchToggle, "click", () => {
    panelSearch.hidden = !panelSearch.hidden;
    searchToggle.setAttribute("aria-expanded", String(!panelSearch.hidden));
    if (panelSearch.hidden) { setQuery(""); searchToggle.focus(); }
    else panelSearch.focus();
  });
  for (const input of [panelSearch]) {
    listen(input, "compositionstart", () => { composing = true; });
    listen(input, "compositionend", () => { composing = false; setQuery(input.value); });
    listen(input, "input", () => { if (!composing) setQuery(input.value); });
    listen(input, "keydown", (event) => {
      if (composing || event.isComposing || event.keyCode === 229) return;
      const buttons = [...results.querySelectorAll(".wb-launcher-result")];
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault(); (event.key === "ArrowDown" ? buttons[0] : buttons.at(-1))?.focus();
      } else if (event.key === "Enter" && buttons[0]) { event.preventDefault(); buttons[0].click(); }
    });
  }
  listen(results, "keydown", (event) => {
    if (event.defaultPrevented || event.altKey) return;
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || !event.target.matches(".wb-launcher-result")) return;
    const buttons = [...results.querySelectorAll(".wb-launcher-result")];
    const index = buttons.indexOf(event.target);
    const firstTop = buttons[0]?.getBoundingClientRect().top;
    const columns = Math.max(1, buttons.filter(button => Math.abs(button.getBoundingClientRect().top - firstTop) < 1).length);
    const offset = event.key === "ArrowDown" ? columns : event.key === "ArrowUp" ? -columns : event.key === "ArrowRight" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + offset + buttons.length) % buttons.length;
    event.preventDefault(); buttons[next]?.focus();
  });
  listen(document, "keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden && !composing && !event.isComposing) { event.preventDefault(); close({ restoreFocus: true }); }
  });
  listen(document, "pointerdown", (event) => { if (!root.contains(event.target) && !menu.contains(event.target)) close(); });
  listen(view, "resize", position);
  listen(document, "workbench:dockchange", () => { sortable.cancel(); dock.title = dockAxis() === "vertical" ? text.orderVertical : text.order; position(); });
  listen(document, "workbench:dockdragstart", () => close());
  listen(view, "scroll", position, true);
  if (view.visualViewport) { listen(view.visualViewport, "resize", position); listen(view.visualViewport, "scroll", position); }
  receive(appButton, (id) => pin(id, false));
  receive(menu, (id) => pin(id, false));
  const setLabels = (next) => {
    text = { ...text, ...next };
    nameButton(appButton, text.all); nameButton(searchToggle, text.search);
    for (const input of [panelSearch]) { input.placeholder = text.search; input.setAttribute("aria-label", text.search); }
    dock.setAttribute("aria-label", text.pinned); dock.title = dockAxis() === "vertical" ? text.orderVertical : text.order;
    results.title = text.order;
    title.textContent = text.all; hint.textContent = text.hint;
    if (storageFailed) status.textContent = text.storage;
    render();
  };
  setLabels(labels);
  return {
    setActions(next) { actions = next; renderResults(); },
    setApplications(applications) { if (!disposed) { state.setApplications(applications); render(); } },
    setLabels,
    open,
    close,
    getPinnedIds: () => state.pinnedIds(),
    dispose() { disposed = true; sortable.dispose(); directorySortable.dispose(); for (const dispose of dragBindings.values()) dispose(); dragBindings.clear(); for (const remove of listeners.splice(0)) remove(); root.remove(); menu.remove(); },
  };
}
