import { createUiIcon } from "../icons.mjs";
import { positionAnchoredPanel } from "../shell/anchoredPanel.mjs";

/** Styles for the Appearance menu. */
export const SYSTEM_TOOLBAR_CSS = `
.wb-appearance-menu{display:grid;gap:2px;min-width:0;padding:6px;box-sizing:border-box}
.wb-appearance-menu button{display:flex;align-items:center;gap:10px;width:100%;min-height:40px;padding:6px 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--text);font-size:14px;text-align:start}
.wb-appearance-menu button:is(:hover,:focus-visible){border-color:color-mix(in srgb,var(--accent) 55%,transparent);background:color-mix(in srgb,var(--accent) 12%,transparent);outline:none}
.wb-appearance-menu button[aria-checked=true]{color:var(--accent)}
.wb-appearance-menu svg{width:20px;height:20px;flex:none;pointer-events:none}
.wb-appearance-menu .wb-appearance-label{flex:1 1 auto;min-width:0}
.wb-appearance-menu .wb-appearance-check{display:grid;place-items:center;width:18px;height:18px;margin-inline-start:auto;visibility:hidden}
.wb-appearance-menu .wb-appearance-check svg{width:16px;height:16px}
.wb-appearance-menu button[aria-checked=true] .wb-appearance-check{visibility:visible}
.wb-appearance-menu [role=separator]{height:1px;margin:3px 6px;background:var(--border)}
.wb-theme-page-zoom{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border:1px solid var(--border);border-radius:12px;background:var(--panel)}
.wb-theme-page-zoom h3{margin:0;font-size:13px;color:var(--text)}
.wb-zoom-control{display:inline-flex;align-items:stretch}
.wb-zoom-control button{display:grid;place-items:center;min-width:34px;padding:4px 8px;border-radius:0}
.wb-zoom-control button+button{margin-inline-start:-1px}
.wb-zoom-control button:first-child{border-start-start-radius:8px;border-end-start-radius:8px}
.wb-zoom-control button:last-child{border-start-end-radius:8px;border-end-end-radius:8px}
.wb-zoom-control svg{width:18px;height:18px}
.wb-zoom-control [data-zoom-action=reset]{min-width:52px;font-size:12px;font-variant-numeric:tabular-nums}
.wb-zoom-control button:disabled{cursor:default}
#theme-toggle[aria-expanded=true]{border-color:color-mix(in srgb,var(--accent) 55%,var(--border));background:color-mix(in srgb,var(--accent) 12%,var(--panel-raised));color:var(--accent)}
`;

const ITEMS = [
  { id: "settings", icon: "settings", zh: "设置", en: "Settings", titleZh: "设置：打开外观窗格", titleEn: "Settings: open the Appearance pane" },
  { id: "light", icon: "sun", zh: "明", en: "Light", titleZh: "明：浅色外观", titleEn: "Light appearance", mode: "light" },
  { id: "dark", icon: "moon", zh: "暗", en: "Dark", titleZh: "暗：深色外观", titleEn: "Dark appearance", mode: "dark" },
];

/**
 * The toolbar Appearance button opens this three-item menu instead of
 * switching directly: Settings opens the Appearance pane like any plugin,
 * Light / Dark reuse the theme service's persisted switch.
 */
export function createAppearanceMenu({ document, anchor, themeService, openSettings, onError = console.error }) {
  const win = document.defaultView;
  const en = () => (document.documentElement.lang || "").toLowerCase().startsWith("en");
  const t = (zh, english) => en() ? english : zh;
  let menu = null, buttons = [];
  anchor.setAttribute("aria-haspopup", "menu"); anchor.setAttribute("aria-expanded", "false");
  const paint = () => {
    const mode = themeService.snapshot().mode;
    for (const button of buttons) {
      const item = ITEMS.find(entry => entry.id === button.dataset.appearanceAction);
      button.querySelector(".wb-appearance-label").textContent = t(item.zh, item.en);
      button.title = t(item.titleZh, item.titleEn); button.setAttribute("aria-label", button.title);
      if (item.mode) { const checked = item.mode === mode; button.setAttribute("aria-checked", String(checked)); button.classList.toggle("active", checked); }
    }
    if (menu) menu.setAttribute("aria-label", t("外观", "Appearance"));
  };
  const position = () => { if (menu) positionAnchoredPanel(menu, anchor, { width: 188 }); };
  const focusItem = index => { if (buttons.length) buttons[(index + buttons.length) % buttons.length].focus(); };
  const close = ({ focusAnchor = false } = {}) => {
    if (!menu) return;
    document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", keydown, true);
    win.removeEventListener("resize", position); win.visualViewport?.removeEventListener?.("resize", position); document.removeEventListener("scroll", position, true);
    menu.remove(); menu = null; buttons = [];
    anchor.setAttribute("aria-expanded", "false"); anchor.removeAttribute("aria-controls");
    if (focusAnchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const outside = event => { if (menu && !menu.contains(event.target) && !anchor.contains(event.target)) close(); };
  const keydown = event => {
    if (!menu) return;
    const inside = menu.contains(document.activeElement) || document.activeElement === anchor;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close({ focusAnchor: true }); return; }
    if (!inside) return;
    if (event.key === "Tab") { close({ focusAnchor: true }); return; }
    const index = buttons.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index < 0 ? -1 : index - 1, ArrowLeft: index < 0 ? -1 : index - 1, Home: 0, End: -1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); event.stopPropagation(); focusItem(next);
  };
  const choose = item => {
    if (item.mode) {
      if (themeService.snapshot().mode !== item.mode) themeService.toggle();
      close({ focusAnchor: true }); return;
    }
    close();
    Promise.resolve().then(() => openSettings?.()).catch(error => {
      onError(error);
      document.dispatchEvent(new win.CustomEvent("workbench:help", { detail: { title: t("外观", "Appearance"), body: String(error?.message || error), hint: String(error?.message || error) } }));
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
    });
  };
  const open = ({ focus = "first" } = {}) => {
    if (menu) return;
    menu = document.createElement("div"); menu.id = "workbench-appearance-menu";
    menu.className = "language-menu wb-action-menu wb-appearance-menu"; menu.setAttribute("role", "menu");
    for (const item of ITEMS) {
      const button = document.createElement("button"); button.type = "button"; button.dataset.appearanceAction = item.id;
      button.setAttribute("role", item.mode ? "menuitemradio" : "menuitem");
      const icon = createUiIcon(document, item.icon); icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span"); label.className = "wb-appearance-label";
      button.append(icon, label);
      if (item.mode) { const check = document.createElement("span"); check.className = "wb-appearance-check"; check.setAttribute("aria-hidden", "true"); check.append(createUiIcon(document, "check")); button.append(check); }
      button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); choose(item); });
      menu.append(button); buttons.push(button);
      if (item.id === "settings") { const separator = document.createElement("div"); separator.setAttribute("role", "separator"); menu.append(separator); }
    }
    paint(); document.body.append(menu); position();
    anchor.setAttribute("aria-expanded", "true"); anchor.setAttribute("aria-controls", menu.id);
    document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", keydown, true);
    win.addEventListener("resize", position); win.visualViewport?.addEventListener?.("resize", position); document.addEventListener("scroll", position, true);
    focusItem(focus === "last" ? -1 : 0);
  };
  const toggle = () => { if (menu) close({ focusAnchor: true }); else open(); };
  const anchorKey = event => {
    if (menu || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault(); open({ focus: event.key === "ArrowUp" ? "last" : "first" });
  };
  anchor.addEventListener("keydown", anchorKey);
  return {
    get element() { return menu; }, get isOpen() { return Boolean(menu); },
    open, close, toggle, paint,
    dispose() { close(); anchor.removeEventListener("keydown", anchorKey); anchor.removeAttribute("aria-haspopup"); anchor.removeAttribute("aria-expanded"); },
  };
}
