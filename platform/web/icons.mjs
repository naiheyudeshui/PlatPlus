/** Trusted 24px line shapes. Plugin SVG resources are never inserted into DOM. */
export const iconPaths = Object.freeze({
  save: ["M4 3h13l4 4v14H3V3z", "M7 3v6h10V3M7 21v-8h10v8"],
  undo: ["m8 4-5 5 5 5", "M3 9h11a6 6 0 0 1 0 12"],
  redo: ["m16 4 5 5-5 5", "M21 9H10a6 6 0 0 0 0 12"],
  preview: ["M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"],
  export: ["M12 16V3m-5 5 5-5 5 5", "M4 15v6h16v-6"],
  "zoom-in": ["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z", "m15 15 6 6M6 10h8M10 6v8"],
  "zoom-out": ["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z", "m15 15 6 6M6 10h8"],
  flowchart: ["M9 2h6v5H9zM3 17h6v5H3zM15 17h6v5h-6zM12 7v5M6 17v-5h12v5"],
  diagram: ["M1.5 8.5h6v7h-6zM13 7l5 5-5 5-5-5ZM7.5 12H8M18 12h4m-2-2 2 2-2 2M13 17v4H4.5v-5.5"],
  app: ["M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"],
  layouts: ["M3 4h18v16H3zM3 8h18M11 8v12M11 14h10"],
  "sidebar-left": ["M3 4h18v16H3zM9 4v16"],
  "split-rows": ["M3 3h18v18H3zM3 12h18"],
  "split-columns": ["M3 3h18v18H3zM12 3v18"],
  "clear-pane": ["M3 4h18v16H3z", "M7 9h10M7 13h10"],
  monitor: ["M3 5h18v11H3z", "M9 20h6M12 16v4"],
  phone: ["M7.5 3.5h9v17h-9z", "M10.5 17.5h3"],
  calendar: ["M3 5h18v16H3zM7 3v4m10-4v4M3 10h18", "M8 14h3v3H8z"],
  clock: ["M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z", "M12 7v5l3 2"],
  bell: ["M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z", "M10 20h4"],
  star: ["m12 2 3 7 7 .6-5.4 4.7 1.7 7-6.3-3.8L5.7 21l1.7-7L2 9.6 9 9z"],
  heart: ["M20 7c-2-4-6-3-8 0-2-3-6-4-8 0-3 5 3 9 8 13 5-4 11-8 8-13Z"],
  bookmark: ["M6 3h12v18l-6-4-6 4z"],
  folder: ["M3 5h7l2 3h9v12H3z"],
  document: ["M5 2h10l4 4v16H5zM15 2v5h4M8 12h8m-8 4h8"],
  chart: ["M3 20h18M4 16l5-5 4 3 7-9"],
  target: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z", "M12 10v4m-2-2h4"],
  pin: ["m8 3 8 0-1 6 3 3v2H6v-2l3-3z", "M12 14v8"],
  home: ["m3 11 9-8 9 8v10H3z", "M9 21v-7h6v7"],
  cloud: ["M7 18H5a4 4 0 0 1 0-8 7 7 0 0 1 14 1 3.5 3.5 0 0 1 0 7H7z"],
  toolbox: ["M3 8h18v12H3zM8 8V4h8v4M3 12h18M10 12v3h4v-3"],
  search: ["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z", "m15 15 6 6"],
  delete: ["M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"],
  refresh: ["M20 8a8 8 0 1 0 0 8", "M20 3v5h-5"],
  help: ["M8 7a4 4 0 1 1 6.5 3.1C13 11.2 12 12.2 12 15", "M12 19h.01"],
  bug: ["M9 8a3 3 0 0 1 6 0v1a5 5 0 0 1 2 4v2H7v-2a5 5 0 0 1 2-4Z", "M9 4V2m6 2V2M5 10H2m20 0h-3M6 17l-2 3m14-3 2 3M8 20h8"],
  moon: ["M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10Z"],
  sun: ["M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z", "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"],
  language: ["M3 5h12M9 3v2M5 5c0 5 4 8 9 10M12 5c0 5-4 8-9 10", "M14 21l4-10 4 10m-6-4h4"],
  plus: ["M12 5v14M5 12h14"],
  copy: ["M8 8h12v13H8z", "M4 16H2V3h12v2"],
  edit: ["m14 4 6 6M4 14 15 3l6 6-11 11-7 1Z"],
  import: ["M12 3v12m-5-5 5 5 5-5", "M4 15v6h16v-6"],
  check: ["m5 12 4 4L19 6"],
  lock: ["M8 10V7a4 4 0 0 1 8 0v3", "M6 10h12v11H6z"],
  unlock: ["M8 10V7a4 4 0 0 1 7.5-2", "M6 10h12v11H6z"],
  close: ["m6 6 12 12M6 18 18 6"],
  expand: ["M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5"],
  "expand-edit": ["M7 3H3v4m14-4h4v4M3 17v4h4m10 0h4v-4", "m8 14 7-7 2 2-7 7-3 1zM14 8l2 2"],
  collapse: ["m14 6-6 6 6 6"],
  next: ["m10 6 6 6-6 6"],
  back: ["m11 5-7 7 7 7M4 12h16"],
  settings: ["m10 3-.6 2.2-2 .9-2-.6-2 3.5L5 10.5v3l-1.6 1.6 2 3.5 2-.6 2 .9L10 21h4l.6-2.1 2-.9 2 .6 2-3.5-1.6-1.6v-3l1.6-1.5-2-3.5-2 .6-2-.9L14 3Z", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"],
  tree: ["M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4"],
  review: ["M8 3h12v15M4 6h13v15H4z", "m7 13 3 3 4-5"],
  image: ["M4 5h16v14H4z", "m6 16 4-4 3 3 2-2 3 3", "M8 9h.01"],
  bold: ["M7 4h6a4 4 0 0 1 0 8H7z", "M7 12h7a4 4 0 0 1 0 8H7z", "M7 4v16"],
  italic: ["M10 4h8M6 20h8M14 4 10 20"],
  code: ["m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"],
  link: ["M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1", "M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1"],
  catalog: ["M3 5h6l2 3h10v12H3z", "M7 12h10M7 16h7"],
  table: ["M3 4h18v16H3zM3 9h18M3 14h18M9 9v11M15 9v11"],
  contents: ["M9 5h12M9 12h12M9 19h12", "M3 5h1M3 12h1M3 19h1"],
  numbering: ["M10 5h11M10 12h11M10 19h11", "M3 3h1v5M3 8h3M3 11h3v2l-3 3h3M3 19h3v3H3M4 20h2"],
  tag: ["M3 3h8l10 10-8 8L3 11Z", "M7.5 7.5h.01"],
  metrics: ["M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7"],
  library: ["M3 4h4v16H3zM7 4h4v16H7zM13 4l5-1 3 16-5 1zM3 8h8M15 8l4-.8"],
  pomodoro: ["M12 7c5 0 8 3 8 7s-3.5 7-8 7-8-3-8-7 3-7 8-7Z", "M12 11v4l3 2"],
  stopwatch: ["M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z", "M9 2h6m-3 3V2m6.5 5.5 1.5-1.5M12 9v4l3 2"],
  package: ["m12 3 9 5v9l-9 5-9-5V8Z", "m3 8 9 5 9-5M12 13v9M7.5 5.5l9 5v4"],
  trigger: ["m13 3-9 11h7l-1 7L20 9h-8Z"],
  print: ["M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11h.01"],
  qr: ["M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h3v3h3v3h-6z"],
});
const ns = "http://www.w3.org/2000/svg";
const attributes = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" };

export function iconSvg(name) {
  if (!iconPaths[name]) throw new Error(`Unknown UI icon: ${name}`);
  return `<svg xmlns="${ns}" ${Object.entries(attributes).map(([key, value]) => `${key}="${value}"`).join(" ")}>${iconPaths[name].map(d => `<path d="${d}"/>`).join("")}</svg>\n`;
}

export function ensureIconStyles(document) {
  if (document.querySelector("link[data-wb-icons]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/platform/web/icons.css?v=20261101-icons1";
  link.dataset.wbIcons = "true";
  document.head.append(link);
}

export function createUiIcon(document, name = "app") {
  ensureIconStyles(document);
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ ...attributes, width: "20", height: "20", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(key, value);
  svg.classList.add("wb-icon", "wb-ui-icon");
  svg.dataset.uiIcon = name;
  for (const d of iconPaths[name] || iconPaths.app) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** Resolve only declared package-local resources, retaining legacy original art. */
export function resolvePluginIcon(plugin) {
  const pack = plugin?.package || (plugin?.baseUrl ? plugin : null);
  const manifest = pack?.manifest || plugin?.manifest || plugin;
  if (!manifest?.icon) return null;
  const id = manifest.id || plugin.id || plugin.pluginId;
  const origin = globalThis.location?.origin || "http://localhost";
  const resource = path => pack?.baseUrl
    ? new URL(path, new URL(pack.baseUrl, origin)).href
    : `/api/plugin/resource/${encodeURIComponent(id)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const style = manifest.iconPresentation || { mode: "original" };
  return {
    src: pack?.baseUrl ? resource(manifest.icon) : `/api/plugin/icon/${encodeURIComponent(id)}`,
    mode: style.mode || "original",
    accentSrc: style.mode === "layered" && style.accent ? resource(style.accent) : null,
  };
}

export function createPluginIcon(document, descriptor, { onError } = {}) {
  ensureIconStyles(document);
  const root = document.createElement("span");
  root.className = "wb-icon wb-plugin-icon";
  root.setAttribute("aria-hidden", "true");
  const fallback = () => { root.dataset.iconMode = "fallback"; root.replaceChildren(createUiIcon(document, "app")); };
  if (!descriptor?.src) { fallback(); return root; }
  const mode = ["template", "layered"].includes(descriptor.mode) ? descriptor.mode : "original";
  root.dataset.iconMode = mode;
  const image = document.createElement("img");
  image.alt = ""; image.draggable = false;
  image.className = mode === "original" ? "wb-icon-original" : "wb-icon-probe";
  image.addEventListener("error", () => { fallback(); onError?.(); }, { once: true });
  image.src = descriptor.src;
  root.append(image);
  const maskLayer = (src, secondary = false) => {
    const layer = document.createElement("span");
    layer.className = secondary ? "wb-icon-tint wb-icon-accent-tint" : "wb-icon-tint";
    const mask = `url(${JSON.stringify(src)})`;
    layer.style.setProperty("mask-image", mask);
    layer.style.setProperty("-webkit-mask-image", mask);
    return layer;
  };
  if (mode !== "original") {
    root.append(maskLayer(descriptor.src));
    if (mode === "layered" && descriptor.accentSrc) {
      if (descriptor.tintAccent) {
        root.append(maskLayer(descriptor.accentSrc, true));
      } else {
        const accent = document.createElement("img");
        accent.className = "wb-icon-accent"; accent.alt = ""; accent.draggable = false;
        accent.addEventListener("error", () => accent.remove(), { once: true });
        accent.src = descriptor.accentSrc;
        root.append(accent);
      }
    }
  }
  return root;
}
