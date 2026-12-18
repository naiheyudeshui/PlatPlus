import { createUiIcon } from "../icons.mjs";

function make(tag, text, className, document) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") node.type = "button";
  return node;
}

/**
 * Shared browser-like document tab used by tree, outline and child editors.
 * It deliberately has no product-specific state: callers own activation and
 * closing, while this component only exposes the interaction surface.
 */
export function createDocumentTab(document, {
  title = "未命名文档",
  label = "文档",
  icon = "file",
  onActivate = null,
  onClose = null,
  draggable = true,
  active = true,
} = {}) {
  const tab = make("div", null, "wb-document-tab", document);
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-selected", String(Boolean(active)));
  tab.draggable = Boolean(draggable);
  tab.tabIndex = 0;
  tab.title = title || label;
  const surface = make("button", null, "wb-document-tab-surface", document);
  surface.setAttribute("aria-label", `打开${title || label}`);
  surface.append(createUiIcon(document, icon));
  const text = make("span", title || label, "wb-document-tab-label", document);
  surface.append(text);
  const close = make("button", null, "wb-document-tab-close", document);
  close.setAttribute("aria-label", `关闭${title || label}`);
  close.title = `关闭${title || label}`;
  close.append(createUiIcon(document, "close"));
  tab.append(surface, close);

  const activate = event => {
    if (event?.target === close || close.contains(event?.target)) return;
    onActivate?.(event);
  };
  surface.addEventListener("click", activate);
  tab.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault(); activate(event);
    } else if (event.key === "Escape") {
      event.preventDefault(); onClose?.(event);
    }
  });
  close.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); onClose?.(event); });
  tab.addEventListener("dragstart", event => {
    if (!draggable) return;
    tab.classList.add("is-dragging");
    event.dataTransfer?.setData("text/plain", title || label);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  tab.addEventListener("dragend", () => tab.classList.remove("is-dragging"));

  return {
    element: tab,
    setTitle(next) {
      const value = String(next || label);
      text.textContent = value; tab.title = value;
      surface.setAttribute("aria-label", `打开${value}`);
      close.setAttribute("aria-label", `关闭${value}`); close.title = `关闭${value}`;
    },
    setActive(next) { tab.classList.toggle("is-active", Boolean(next)); tab.setAttribute("aria-selected", String(Boolean(next))); },
    dispose() { tab.remove(); },
  };
}

/** A compact, icon-first mode switch shared by tree and Markdown surfaces. */
export function createWorkspaceModeCapsule(document, {
  label = "视图模式",
  items = [],
  active = "",
  onChange = null,
} = {}) {
  const capsule = make("div", null, "wb-workspace-mode-capsule", document);
  capsule.setAttribute("role", "tablist");
  capsule.setAttribute("aria-label", label);
  const buttons = new Map();
  for (const item of items) {
    const button = make("button", null, "wb-workspace-mode-button", document);
    button.setAttribute("role", "tab");
    button.setAttribute("aria-label", item.label);
    button.title = item.label;
    button.append(createUiIcon(document, item.icon));
    // Some legacy icon-only toolbars intentionally expose no text node; an
    // editor can opt into a hidden label for host-side queries and fallback
    // accessibility text without changing the visual icon-first surface.
    if (item.includeText) button.append(make("span", item.label, "wb-visually-hidden", document));
    button.addEventListener("click", () => onChange?.(item.id));
    button.addEventListener('keydown', event => {
      const keys = [...buttons.keys()];
      const current = keys.indexOf(item.id);
      const next = {ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:keys.length-1}[event.key];
      if (next === undefined) return;
      event.preventDefault(); event.stopPropagation();
      const target = buttons.get(keys[(next+keys.length)%keys.length]);
      target.focus(); target.click();
    });
    buttons.set(item.id, button); capsule.append(button);
  }
  const setActive = id => {
    for (const [key, button] of buttons) {
      const selected = key === id;
      button.tabIndex = selected ? 0 : -1;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", String(selected));
    }
  };
  setActive(active);
  return { element: capsule, setActive };
}
