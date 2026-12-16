// Theme state belongs to the host, so multiple settings panes share one revision.
export const THEME_PRESETS = Object.freeze([
  { id: "ocean", zh: "海蓝", en: "Ocean", accent: "#4ea3ff" },
  { id: "graphite", zh: "深空科技", en: "Deep space", accent: "#55d9f0" },
  { id: "forest", zh: "森林", en: "Forest", accent: "#34b88a" },
  { id: "violet", zh: "紫罗兰", en: "Violet", accent: "#ae84ed" },
  { id: "sunset", zh: "日落", en: "Sunset", accent: "#e9915c" },
  { id: "rose", zh: "玫瑰", en: "Rose", accent: "#e57ea0" },
]);
const IMAGE_LIMIT = 900000;
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || "") ? value.toLowerCase() : fallback;
const rgb = hex => hex.slice(1).match(/../g).map(x => parseInt(x, 16));
const hex = values => `#${values.map(x => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("")}`;
const mix = (a, b, amount) => hex(rgb(a).map((x, i) => x * (1 - amount) + rgb(b)[i] * amount));
// Neighboring hues make supporting colors that still belong to the wallpaper.
function shiftHue(source, degrees) {
  const [r,g,b] = rgb(source).map(x => x / 255), hi = Math.max(r,g,b), lo = Math.min(r,g,b), d = hi-lo;
  if (!d) return source;
  const light = (hi+lo)/2, saturation = d/(1-Math.abs(2*light-1));
  let hue = hi===r ? ((g-b)/d)%6 : hi===g ? (b-r)/d+2 : (r-g)/d+4;
  hue = ((hue*60+degrees)%360+360)%360;
  const c=(1-Math.abs(2*light-1))*saturation, x=c*(1-Math.abs((hue/60)%2-1)), m=light-c/2;
  const parts = hue<60?[c,x,0]:hue<120?[x,c,0]:hue<180?[0,c,x]:hue<240?[0,x,c]:hue<300?[x,0,c]:[c,0,x];
  return hex(parts.map(v=>(v+m)*255));
}
const luminance = value => rgb(value).map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
export const themeContrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
// Images are validated once and immutable. Slider frames share the same record
// instead of serializing or scanning a potentially 900 KB data URL each time.
const clone = value => ({ ...value });
const validatedImages = new WeakSet();
const originalImages = new WeakMap();
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const themeImageSource = image => image?.assetId ? `/api/platform/files/${image.assetId}/content` : image?.dataUrl;
export function canonicalTheme(config) {
  const value = normalize(config);
  if (value.image?.assetId) { const { assetId, width, height, name } = value.image; value.image = { assetId, width, height, name }; }
  return value;
}
function normalizeImage(image) {
  if (!image || typeof image !== "object") return null;
  if (validatedImages.has(image)) return image;
  if (typeof image.assetId === "string" && ASSET_ID.test(image.assetId)) {
    const result = Object.freeze({ assetId: image.assetId, width: Number.isFinite(image.width) && image.width > 0 ? Math.round(image.width) : 1, height: Number.isFinite(image.height) && image.height > 0 ? Math.round(image.height) : 1, name: String(image.name || "").slice(0, 120) });
    validatedImages.add(result); return result;
  }
  if (!(typeof image.dataUrl === "string" && image.dataUrl.length <= IMAGE_LIMIT && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(image.dataUrl) && Number.isFinite(image.width) && Number.isFinite(image.height) && image.width > 0 && image.height > 0 && image.width <= 1280 && image.height <= 1280)) return null;
  const result = Object.freeze({ dataUrl: image.dataUrl, width: Math.round(image.width), height: Math.round(image.height), name: String(image.name || "").slice(0, 120) });
  validatedImages.add(result);
  return result;
}
function palette(accent, mode, preset) {
  if (preset === "graphite") return { accent, page: mode === "light" ? "#eef3fa" : "#090f1b", panel: mode === "light" ? "#ffffff" : "#111c2e" };
  return { accent, page: mix(accent, mode === "light" ? "#ffffff" : "#080b10", .91), panel: mix(accent, mode === "light" ? "#ffffff" : "#10151c", .88) };
}
// Legacy records lack a policy. Preserve deliberate colors and infer auto only
// when both surfaces match the old generated palette (or were unspecified).
export function themePaletteMode(value = {}) {
  if (["auto", "custom"].includes(value.paletteMode)) return value.paletteMode;
  const preset = THEME_PRESETS.find(p => p.id === value.preset) || THEME_PRESETS[0];
  const accent = color(value.accent, preset.accent), defaults = palette(accent, value.mode === "light" ? "light" : "dark", value.preset || preset.id);
  return ["page", "panel"].every(key => !/^#[0-9a-f]{6}$/i.test(value[key] || "") || value[key].toLowerCase() === defaults[key]) ? "auto" : "custom";
}
// Reflect HSL lightness, preserving hue and saturation rather than RGB complements.
function oppositeSurface(source) {
  const channels = rgb(source).map(x => x / 255), lo = Math.min(...channels), hi = Math.max(...channels);
  return hex(channels.map(x => (x + 1 - hi - lo) * 255));
}
export function themeWithSurface(config, key, source) {
  if (!["page", "panel"].includes(key)) throw new Error("Unknown theme surface");
  const value = normalize(config), other = value.mode === "dark" ? "light" : "dark";
  const next = color(source, value[key]);
  return normalize({ ...value, preset: "custom", paletteMode: "custom", [key]: next,
    palettes: { ...value.palettes, [other]: { ...value.palettes[other], [key]: oppositeSurface(next) } } });
}
export function themeForMode(config, mode) {
  const value = normalize(config);
  return normalize({ ...value, mode, ...value.palettes[mode] });
}
function normalize(value = {}, fallbackMode = "dark") {
  const mode = value.mode === "light" ? "light" : value.mode === "dark" ? "dark" : fallbackMode;
  const preset = THEME_PRESETS.find(p => p.id === value.preset) || THEME_PRESETS[0];
  const presetId = ["custom", "image", ...THEME_PRESETS.map(p => p.id)].includes(value.preset) ? value.preset : preset.id;
  const accent = color(value.accent, preset.accent), defaults = palette(accent, mode, presetId);
  const paletteMode = themePaletteMode({ ...value, mode });
  const surfaces = { page: color(value.page, defaults.page), panel: color(value.panel, defaults.panel) };
  const other = mode === "dark" ? "light" : "dark";
  const variant = name => Object.fromEntries(["page", "panel"].map(key => [key, color(value.palettes?.[name]?.[key], oppositeSurface(surfaces[key]))]));
  const palettes = paletteMode === "auto"
    ? Object.fromEntries(["dark", "light"].map(name => { const p = palette(accent, name, presetId); return [name, { page: p.page, panel: p.panel }]; }))
    : { [mode]: surfaces, [other]: variant(other) };
  return { version: 4, mode, preset: ["custom", "image", ...THEME_PRESETS.map(p => p.id)].includes(value.preset) ? value.preset : preset.id,
    palettes, paletteMode, accent, page: paletteMode === "auto" ? defaults.page : color(value.page, defaults.page), panel: paletteMode === "auto" ? defaults.panel : color(value.panel, defaults.panel),
    style: value.style === "neumorphic" ? "neumorphic" : "office",
    image: normalizeImage(value.image),
    blur: Number.isFinite(Number(value.blur)) ? Math.max(0, Math.min(40, Number(value.blur))) : 18,
    overlay: Number.isFinite(Number(value.overlay)) ? Math.max(.2, Math.min(.9, Number(value.overlay))) : .36,
    surfaceOpacity: Number.isFinite(Number(value.surfaceOpacity)) ? Math.max(0, Math.min(1, Number(value.surfaceOpacity))) : .38 };
}

export function deriveThemeTokens(config) {
  const value = normalize(config), dark = value.mode === "dark", text = dark ? "#ffffff" : "#111111";
  // Keep a shared readable text color even when custom page and panel differ greatly.
  const readable = source => {
    let result = source;
    for (let amount = .05; themeContrast(result, text) < 7 && amount <= 1; amount += .05) result = mix(source, dark ? "#000000" : "#ffffff", amount);
    return result;
  };
  const page = readable(value.page), panel = value.style === "neumorphic" && value.paletteMode === "auto" ? page : readable(value.panel), raised = value.style === "neumorphic" ? panel : readable(mix(panel, text, .045));
  const canvas = readable(mix(panel, page, .5)), input = readable(mix(panel, page, .7)), surfaces = [page, panel, raised, canvas, input];
  let muted = mix(text, panel, .28);
  for (let amount = .25; surfaces.some(surface => themeContrast(muted, surface) < 4.5) && amount >= 0; amount -= .025) muted = mix(text, panel, amount);
  let accent = value.accent;
  for (let amount = .05; surfaces.some(surface => themeContrast(accent, surface) < 4.5) && amount <= 1; amount += .05) accent = mix(value.accent, text, amount);
  const accentText = themeContrast(accent, "#000000") >= themeContrast(accent, "#ffffff") ? "#000000" : "#ffffff";
  const semantic = source => {
    let result = source;
    for (let amount = .05; surfaces.some(surface => themeContrast(result, surface) < 4.5) && amount <= 1; amount += .05) result = mix(source, text, amount);
    return result;
  };
  const highlight = mix(panel, "#ffffff", dark ? .08 : .8), shade = mix(panel, "#000000", dark ? .36 : .16);
  return { "--surface": panel, "--hover": mix(panel, accent, .1), "--selection": mix(panel, accent, .2),
    "--theme-secondary": semantic(shiftHue(value.accent, 32)), "--theme-tertiary": semantic(shiftHue(value.accent, -32)),
    "--material": panel, "--material-highlight": highlight, "--material-shade": shade,
    "--control-raised": `-3px -3px 8px ${highlight}, 3px 3px 8px ${shade}`,
    "--control-inset": `inset 2px 2px 5px ${shade}, inset -2px -2px 5px ${highlight}`,
    "--surface-raised": `-5px -5px 16px ${highlight}, 5px 5px 16px ${shade}`,
    "--danger": semantic(dark ? "#ff8799" : "#b42336"), "--success": semantic(dark ? "#58dfb7" : "#11734f"), "--warning": semantic(dark ? "#f5c76b" : "#845300"),
    "--chart-secondary": semantic(shiftHue(value.accent, 32)), "--chart-tertiary": semantic(shiftHue(value.accent, -32)), "--chart-grid": mix(panel, text, .12),
    "--shadow": dark ? "0 18px 50px #0005" : "0 16px 42px #182c4618", "--page": page, "--panel": panel, "--panel-raised": raised, "--canvas": canvas, "--input": input, "--text": text, "--text-muted": muted,
    "--accent": accent, "--accent-contrast": accentText, "--accent-soft": mix(panel, accent, .16), "--view-accent": accent,
    "--table-accent": accent, "--focus": accent, "--border": mix(panel, text, .14), "--border-strong": mix(panel, text, .3) };
}

export function extractDominantColor(pixels) {
  const buckets = new Map();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255;
    if (alpha < .1) continue;
    const channels = [pixels[i], pixels[i + 1], pixels[i + 2]], key = channels.map(x => x >> 4).join(":");
    const entry = buckets.get(key) || { weight: 0, channels: [0, 0, 0] };
    entry.weight += alpha; channels.forEach((x, index) => { entry.channels[index] += x * alpha; }); buckets.set(key, entry);
  }
  const winner = [...buckets.values()].sort((a, b) => b.weight - a.weight)[0];
  if (!winner) throw new Error("theme.image.transparent");
  return hex(winner.channels.map(x => x / winner.weight));
}

export function createThemeService({ document = globalThis.document, storage, storageKey = "workbench-theme", legacyStorageKey = "study-theme", fallbackMode = "dark", onError = () => {} } = {}) {
  const win = document.defaultView, root = document.documentElement;
  let saved, error = "", persisted = true, disposed = false, revision = 0, previewOwner = null;
  const report = reason => { error = String(reason?.message || reason); try { onError(reason); } catch {} };
  try { storage ||= win.localStorage; saved = JSON.parse(storage?.getItem(storageKey) || "null"); } catch (reason) { report(reason); }
  let oldMode = fallbackMode;
  try {
    const previous = storage?.getItem(legacyStorageKey);
    if (previous === "light" || previous === "dark") oldMode = previous;
  } catch (reason) { report(reason); }
  let committed = normalize([2, 3, 4].includes(saved?.version) ? saved : { mode: oldMode, preset: "graphite" }), current = clone(committed);
  let savedThemePresent = [2, 3, 4].includes(saved?.version);
  const subscribers = new Set(), oldStyles = new Map(), originalTheme = root.getAttribute("data-theme"), originalImageFlag = root.getAttribute("data-wb-theme-image"), originalColorScheme = root.style.colorScheme;
  const originalStyle = root.getAttribute("data-wb-style");
  const themeMeta = document.querySelector('meta[name="theme-color"]'), originalMetaColor = themeMeta?.getAttribute("content");
  const displayImages = new Map();
  let displayWanted = null, displayLoad = null, displayGeneration = 0, displayError = "";
  const background = document.createElement("div"); background.className = "wb-theme-background"; background.setAttribute("aria-hidden", "true");
  document.body.append(background);
  if (!document.querySelector('link[data-wb-theme-style]')) {
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = new URL("./theme.css?v=20261202-styles", import.meta.url).href; link.dataset.wbThemeStyle = "true"; document.head.append(link);
  }
  const snapshot = () => ({ ...clone(current), revision, preview: previewOwner !== null, persisted, error, imageLoading: Boolean(displayLoad), imageError: displayError });
  const displayImageSource = image => image?.assetId ? displayImages.get(image.assetId) : image?.dataUrl;
  function syncDisplayImage() {
    const assetId = current.image?.assetId || null;
    if (displayWanted === assetId) return;
    displayWanted = assetId; displayGeneration++; displayLoad?.controller.abort(); displayLoad = null; displayError = "";
    if (!assetId || displayImages.has(assetId) || typeof win.fetch !== "function") return;
    const generation = displayGeneration, controller = new win.AbortController();
    displayLoad = { controller };
    const active = () => !disposed && generation === displayGeneration && !controller.signal.aborted;
    void (async () => {
      let bitmap, sourceUrl;
      try {
        const response = await win.fetch(themeImageSource({ assetId }), { credentials: "same-origin", redirect: "error", signal: controller.signal });
        if (!response.ok) throw new Error("theme.image.download");
        const contentLength = Number(response.headers?.get?.("content-length"));
        if (Number.isFinite(contentLength) && contentLength > 12 * 1024 * 1024) throw new Error("theme.image.size");
        let blob;
        if (response.body?.getReader) {
          const reader = response.body.getReader(), chunks = []; let bytes = 0;
          try {
            while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > 12 * 1024 * 1024) throw new Error("theme.image.size"); chunks.push(part.value); }
          } catch (reason) { try { await reader.cancel(reason); } catch {} throw reason; }
          finally { reader.releaseLock(); }
          blob = new win.Blob(chunks, { type: response.headers?.get?.("content-type")?.split(";")[0] || "" });
        } else blob = await response.blob();
        if (!active()) return;
        if (!blob.size || blob.size > 12 * 1024 * 1024) throw new Error("theme.image.size");
        if (!["image/jpeg", "image/png", "image/webp"].includes(blob.type)) throw new Error("theme.image.type");
        if (win.createImageBitmap) bitmap = await win.createImageBitmap(blob);
        else {
          sourceUrl = win.URL.createObjectURL(blob);
          bitmap = await new Promise((resolve, reject) => { const image = new win.Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("theme.image.decode")); image.src = sourceUrl; });
        }
        if (!active()) return;
        const width = bitmap.width || bitmap.naturalWidth, height = bitmap.height || bitmap.naturalHeight;
        if (!width || !height || width * height > 40000000) throw new Error("theme.image.dimensions");
        const scale = Math.min(1280 / width, 1280 / height, 1), canvas = document.createElement("canvas"), output = canvas.getContext("2d");
        if (!output) throw new Error("theme.image.canvas");
        canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
        output.fillStyle = current.page; output.fillRect(0, 0, canvas.width, canvas.height); output.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const variant = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error("theme.image.encode")), "image/jpeg", .82));
        if (!active()) return;
        const url = win.URL.createObjectURL(variant); displayImages.set(assetId, url);
        while (displayImages.size > 3) { const oldest = displayImages.keys().next().value; win.URL.revokeObjectURL(displayImages.get(oldest)); displayImages.delete(oldest); }
      } catch (reason) {
        if (active()) { displayError = String(reason?.message || reason); try { onError(reason); } catch {} }
      } finally {
        bitmap?.close?.(); if (sourceUrl) win.URL.revokeObjectURL(sourceUrl);
        if (active()) { displayLoad = null; publish(); }
      }
    })();
  }
  let paletteKey, tokens, lastImage, projectionKey;
  const setToken = (name, value) => {
      if (!oldStyles.has(name)) oldStyles.set(name, { value: root.style.getPropertyValue(name), priority: root.style.getPropertyPriority(name) });
      if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  };
  const publish = () => {
    syncDisplayImage();
    const nextPalette = [current.mode, current.style, current.accent, current.page, current.panel].join(":");
    const nextProjection = `${nextPalette}:${Boolean(current.image)}`;
    const themeChanged = nextProjection !== projectionKey;
    if (paletteKey !== nextPalette) { tokens = deriveThemeTokens(current); paletteKey = nextPalette; }
    if (themeChanged) {
      // Raised surfaces/inputs remain solid so menus and editing controls stay
      // readable. Ordinary plugin panels/canvases share the adjustable tint.
      for (const [name, value] of Object.entries(tokens)) {
        const translucent = current.style === "office" && current.image && ["--panel", "--canvas"].includes(name);
        setToken(name, translucent ? `color-mix(in srgb,${value} var(--wb-theme-surface-percent),transparent)` : value);
      }
      projectionKey = nextProjection;
    }
    setToken("--wb-theme-surface-percent", `${Math.round(current.surfaceOpacity * 100)}%`);
    if (root.dataset.theme !== current.mode) root.dataset.theme = current.mode;
    if (root.style.colorScheme !== current.mode) root.style.colorScheme = current.mode;
    const imageFlag = current.image ? "true" : "false";
    if (root.dataset.wbThemeImage !== imageFlag) root.dataset.wbThemeImage = imageFlag;
    if (root.dataset.wbStyle !== current.style) root.dataset.wbStyle = current.style;
    if (themeMeta && themeMeta.getAttribute("content") !== tokens["--page"]) themeMeta.setAttribute("content", tokens["--page"]);
    const source = displayImageSource(current.image);
    if (lastImage !== source) { background.style.backgroundImage = source ? `url("${source}")` : "none"; lastImage = source; }
    const filter = `blur(${current.blur}px)`;
    if (background.style.filter !== filter) background.style.filter = filter;
    if (background.style.getPropertyValue("--wb-theme-overlay") !== String(current.overlay)) background.style.setProperty("--wb-theme-overlay", String(current.overlay));
    if (background.hidden !== !current.image) background.hidden = !current.image;
    const state = snapshot();
    // Backdrop-only adjustments must not reconfigure every business plugin.
    if (themeChanged) document.dispatchEvent(new win.CustomEvent("workbench:themechange", { detail: { theme: current.mode, config: state, revision, persisted } }));
    for (const fn of subscribers) { try { fn(state); } catch (reason) { try { onError(reason); } catch {} } }
  };
  const persist = () => {
    try {
      if (!storage) throw new Error("theme.storage.unavailable");
      if (committed.version === 4) {
        const previous = storage.getItem(storageKey);
        let previousVersion;
        try { previousVersion = previous && JSON.parse(previous).version; } catch {}
        // If retaining the rollback copy fails, leave the v2 record intact.
        if ([2, 3].includes(previousVersion) && !storage.getItem(`${storageKey}:legacy-v${previousVersion}`)) storage.setItem(`${storageKey}:legacy-v${previousVersion}`, previous);
      }
      storage.setItem(storageKey, JSON.stringify(canonicalTheme(committed))); savedThemePresent = true; persisted = true; error = "";
      // Legacy mode is only a compatibility hint; the v2 record remains authoritative.
      try { storage.setItem(legacyStorageKey, committed.mode); } catch {}
    } catch (reason) { persisted = false; report(reason); }
  };
  const onStorage = event => {
    if (event.key !== storageKey || !event.newValue || disposed) return;
    try { const next = JSON.parse(event.newValue); if (![2, 3, 4].includes(next.version)) return; committed = normalize(next); current = clone(committed); previewOwner = null; savedThemePresent = true; persisted = true; error = ""; revision++; publish(); } catch (reason) { report(reason); }
  };
  win.addEventListener("storage", onStorage);
  publish();
  return {
    snapshot,
    displayImageSource,
    hasSavedTheme() { return savedThemePresent; },
    // Startup policy must not mistake a migrated v2 browser preference for a
    // managed theme merely because its in-memory contract is now v4.
    startedWithLocalTheme() { return saved?.version === 2; },
    originalImage(image) { return originalImages.get(image); },
    subscribe(fn) { if (disposed) return () => {}; subscribers.add(fn); return () => subscribers.delete(fn); },
    preview(config, owner) { if (disposed) return snapshot(); if (owner == null) throw new Error("theme.preview.ownerRequired"); current = normalize(config, committed.mode); previewOwner = owner; revision++; error = ""; publish(); return snapshot(); },
    apply(config, owner) { if (disposed) return snapshot(); committed = normalize(config, committed.mode); current = clone(committed); previewOwner = null; revision++; persist(); publish(); return snapshot(); },
    cancel(owner) { if (disposed || owner == null || previewOwner !== owner) return false; current = clone(committed); previewOwner = null; revision++; error = ""; publish(); return true; },
    toggle() { if (disposed) return snapshot(); const mode = current.mode === "dark" ? "light" : "dark"; return this.apply(themeForMode(current, mode)); },
    reset() { return this.apply(normalize({ preset: "graphite", style: "office" })); },
    async importImage(file) {
      if (disposed) throw new Error("theme.disposed");
      if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("theme.image.type");
      if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 12 * 1024 * 1024) throw new Error("theme.image.size");
      let bitmap, url;
      try {
        if (win.createImageBitmap) bitmap = await win.createImageBitmap(file);
        else {
          url = win.URL.createObjectURL(file);
          bitmap = await new Promise((resolve, reject) => { const image = new win.Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("theme.image.decode")); image.src = url; });
        }
        const width = bitmap.width || bitmap.naturalWidth, height = bitmap.height || bitmap.naturalHeight;
        if (!width || !height || width * height > 40000000) throw new Error("theme.image.dimensions");
        const sample = document.createElement("canvas"), context = sample.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("theme.image.canvas");
        sample.width = Math.max(1, Math.round(width * Math.min(64 / width, 64 / height, 1))); sample.height = Math.max(1, Math.round(height * Math.min(64 / width, 64 / height, 1)));
        context.drawImage(bitmap, 0, 0, sample.width, sample.height);
        const accent = extractDominantColor(context.getImageData(0, 0, sample.width, sample.height).data);
        const canvas = document.createElement("canvas"), output = canvas.getContext("2d");
        if (!output) throw new Error("theme.image.canvas");
        const scale = Math.min(1280 / width, 1280 / height, 1);
        canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
        output.fillStyle = current.page; output.fillRect(0, 0, canvas.width, canvas.height); output.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let dataUrl;
        for (const quality of [.82, .68, .52, .36]) { dataUrl = canvas.toDataURL("image/jpeg", quality); if (dataUrl.length <= IMAGE_LIMIT) break; }
        if (!dataUrl?.startsWith("data:image/jpeg;base64,") || dataUrl.length > IMAGE_LIMIT) throw new Error("theme.image.compressedSize");
        if (disposed) throw new Error("theme.disposed");
        const image = normalizeImage({ dataUrl, width: canvas.width, height: canvas.height, name: String(file.name || "").slice(0, 120) });
        originalImages.set(image, file);
        return { image, ...palette(accent, current.mode), preset: "image", paletteMode: "auto" };
      } finally { bitmap?.close?.(); if (url) win.URL.revokeObjectURL(url); }
    },
    dispose() {
      if (disposed) return;
      disposed = true; win.removeEventListener("storage", onStorage); subscribers.clear(); background.remove();
      displayGeneration++; displayLoad?.controller.abort(); displayLoad = null;
      for (const url of displayImages.values()) win.URL.revokeObjectURL(url); displayImages.clear();
      for (const [name, old] of oldStyles) { if (old.value) root.style.setProperty(name, old.value, old.priority); else root.style.removeProperty(name); }
      if (originalTheme == null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", originalTheme);
      if (originalImageFlag == null) root.removeAttribute("data-wb-theme-image"); else root.setAttribute("data-wb-theme-image", originalImageFlag);
      if (originalStyle == null) root.removeAttribute("data-wb-style"); else root.setAttribute("data-wb-style", originalStyle);
      if (themeMeta) { if (originalMetaColor == null) themeMeta.removeAttribute("content"); else themeMeta.setAttribute("content", originalMetaColor); }
      if (originalColorScheme) root.style.colorScheme = originalColorScheme; else root.style.removeProperty("color-scheme");
    },
  };
}
