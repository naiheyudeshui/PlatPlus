import { canonicalTheme, deriveThemeTokens } from "./themeService.mjs?v=20261202-styles";
import { themeImageSource } from "./themeService.mjs?v=20261202-styles";
import { createUiIcon } from "../icons.mjs";

/** A small actual page/surface/text projection, shared by cards and the editor. */
export function createThemePreview(document) {
  const node = (cls, text) => { const result = document.createElement("span"); result.className = cls; if (text) result.textContent = text; return result; };
  const element = node("wb-theme-sample wb-theme-card-thumb"), image = document.createElement("img"), overlay = node("wb-theme-sample-overlay"), panel = node("wb-theme-sample-panel");
  image.alt = ""; image.loading = "lazy"; image.decoding = "async";
  const heading = node("wb-theme-sample-heading", "Aa"), line = node("wb-theme-sample-line"), short = node("wb-theme-sample-line is-short"), action = node("wb-theme-sample-action");
  panel.append(heading, line, short, action);
  const mode = node("wb-theme-sample-mode"), swatches = node("wb-theme-card-swatches"); swatches.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) swatches.append(document.createElement("i"));
  element.append(image, overlay, panel, mode, swatches);
  let previousMode;
  const set = (target, property, value) => { if (target.style.getPropertyValue(property) !== value) target.style.setProperty(property, value); };
  function update(config) {
    const value = canonicalTheme(config), tokens = deriveThemeTokens(value), en = document.documentElement.lang.startsWith("en");
    element.dataset.themeMode = value.mode; element.dataset.paletteMode = value.paletteMode; element.dataset.style = value.style;
    const description = (value.style === "neumorphic" ? (en ? "Neumorphic" : "拟物") : (en ? "Office" : "办公")) + " · " + (value.mode === "dark" ? (en ? "Dark" : "深色") : (en ? "Light" : "浅色")) + " · " + (value.paletteMode === "auto" ? (en ? "Linked colors" : "自动联动") : (en ? "Custom colors" : "手动配色"));
    element.setAttribute("aria-label", description); mode.title = description;
    if (previousMode !== value.mode) { mode.replaceChildren(createUiIcon(document, value.mode === "dark" ? "moon" : "sun")); previousMode = value.mode; }
    set(element, "background-color", tokens["--page"]); set(element, "color", tokens["--text"]);
    const source = themeImageSource(value.image); image.hidden = !source;
    if (source && image.getAttribute("src") !== source) image.src = source;
    if (!source) image.removeAttribute("src");
    set(image, "filter", `blur(${Math.min(value.blur / 8, 4)}px)`);
    overlay.hidden = !source; set(overlay, "background-color", tokens["--page"]); set(overlay, "opacity", String(value.overlay));
    set(panel, "background-color", source && value.style === "office" ? `color-mix(in srgb,${tokens['--panel']} ${Math.round(value.surfaceOpacity * 100)}%,transparent)` : tokens["--panel"]);
    set(panel, "box-shadow", value.style === "neumorphic" ? tokens["--surface-raised"] : "0 4px 16px #0002");
    set(action, "box-shadow", value.style === "neumorphic" ? tokens["--control-raised"] : "none");
    set(panel, "border-color", tokens["--border"]); set(action, "background-color", tokens["--accent"]);
    for (const [i, key] of ["--accent", "--page", "--panel"].entries()) { set(swatches.children[i], "background-color", tokens[key]); swatches.children[i].title = tokens[key]; }
  }
  return { element, update };
}
