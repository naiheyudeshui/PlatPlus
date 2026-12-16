import { createUiIcon } from "../icons.mjs";

export const PAGE_ZOOM_LEVELS = Object.freeze([80, 90, 100, 110, 120, 130, 140, 150]);
export const PAGE_ZOOM_KEY = "workbench-page-zoom";

export function readPageZoom(storage) {
  try {
    const value = Number(storage?.getItem(PAGE_ZOOM_KEY));
    return PAGE_ZOOM_LEVELS.includes(value) ? value : 100;
  } catch { return 100; }
}

export function zoomViewportContent(scale, deviceWidth) {
  const width = Math.max(1, Math.round(deviceWidth / scale));
  return `width=${width}, initial-scale=${Number((deviceWidth / width).toFixed(4))}`;
}

export function createPageZoom({ document, storage, onChange = () => {} }) {
  const win = document.defaultView, root = document.documentElement;
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta && !meta.dataset.wbBaseViewport) meta.dataset.wbBaseViewport = meta.content;
  // A touch-enabled desktop still ignores viewport meta zoom.
  const { userAgent, userAgentData, maxTouchPoints } = win.navigator;
  const mobileBrowser = userAgentData?.mobile || /Android|iPhone|iPad|Mobile/i.test(userAgent)
    || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  const touchViewport = Boolean(meta && win.visualViewport && (root.dataset.studyContentScale || mobileBrowser));
  const originalZoom = root.style.zoom;
  const originalScale = root.style.getPropertyValue("--wb-page-scale");
  const subscribers = new Set();
  let percent = readPageZoom(storage);
  const apply = () => {
    root.dataset.wbPageZoom = String(percent);
    if (!touchViewport) {
      root.style.zoom = percent === 100 ? "" : String(percent / 100);
      root.style.setProperty("--wb-page-scale", String(percent / 100));
      return;
    }
    const baseScale = Number(root.dataset.studyContentScale) || 1;
    const width = Math.round(win.visualViewport.width * win.visualViewport.scale) || win.screen?.width || win.innerWidth;
    const next = percent === 100 ? meta.dataset.wbBaseViewport : zoomViewportContent(baseScale * percent / 100, width);
    if (meta.content !== next) meta.content = next;
  };
  const set = (value, { persist = true } = {}) => {
    const next = PAGE_ZOOM_LEVELS.includes(value) ? value : 100;
    if (next === percent) return percent;
    percent = next;
    if (persist) {
      try {
        if (percent === 100) storage?.removeItem(PAGE_ZOOM_KEY);
        else storage?.setItem(PAGE_ZOOM_KEY, String(percent));
      } catch { /* Continue with session zoom if storage is blocked. */ }
    }
    apply();
    onChange(percent);
    for (const subscriber of subscribers) subscriber(percent);
    return percent;
  };
  const step = direction => {
    const index = PAGE_ZOOM_LEVELS.indexOf(percent) + Math.sign(direction);
    return set(PAGE_ZOOM_LEVELS[Math.min(PAGE_ZOOM_LEVELS.length - 1, Math.max(0, index))]);
  };
  let resizeFrame = 0;
  const onRotation = () => {
    if (!touchViewport || percent === 100) return;
    win.cancelAnimationFrame?.(resizeFrame);
    resizeFrame = win.requestAnimationFrame?.(apply) ?? 0;
  };
  const onStorage = event => {
    if (event.storageArea === storage && (event.key === PAGE_ZOOM_KEY || event.key === null)) {
      set(readPageZoom(storage), { persist: false });
    }
  };
  win.addEventListener("orientationchange", onRotation);
  win.screen?.orientation?.addEventListener?.("change", onRotation);
  win.addEventListener("storage", onStorage);
  apply();
  return {
    levels: PAGE_ZOOM_LEVELS,
    get value() { return percent; },
    set, zoomIn: () => step(1), zoomOut: () => step(-1), reset: () => set(100),
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener); },
    dispose() {
      subscribers.clear();
      win.cancelAnimationFrame?.(resizeFrame);
      win.removeEventListener("orientationchange", onRotation);
      win.screen?.orientation?.removeEventListener?.("change", onRotation);
      win.removeEventListener("storage", onStorage);
      if (touchViewport) meta.content = meta.dataset.wbBaseViewport;
      else {
        root.style.zoom = originalZoom;
        if (originalScale) root.style.setProperty("--wb-page-scale", originalScale);
        else root.style.removeProperty("--wb-page-scale");
      }
      delete root.dataset.wbPageZoom;
    },
  };
}

export function createPageZoomSection(document, zoom) {
  const section = document.createElement("section");
  section.className = "wb-theme-page-zoom";
  const heading = document.createElement("h3");
  const controls = document.createElement("div");
  controls.className = "wb-zoom-control";
  controls.setAttribute("role", "group");
  const button = (action, icon, onClick) => {
    const node = document.createElement("button");
    node.type = "button";
    node.dataset.zoomAction = action;
    if (icon) node.append(createUiIcon(document, icon));
    node.addEventListener("click", onClick);
    return node;
  };
  const smaller = button("out", "zoom-out", zoom.zoomOut);
  const reset = button("reset", null, zoom.reset);
  const larger = button("in", "zoom-in", zoom.zoomIn);
  controls.append(smaller, reset, larger);
  section.append(heading, controls);
  const paint = () => {
    const en = document.documentElement.lang.startsWith("en");
    heading.textContent = en ? "Page zoom" : "页面缩放";
    controls.setAttribute("aria-label", heading.textContent);
    reset.textContent = `${zoom.value}%`;
    for (const [node, zh, english] of [
      [smaller, "缩小页面", "Zoom out page"],
      [reset, `当前 ${zoom.value}%，恢复到 100%`, `Current zoom ${zoom.value}%, restore to 100%`],
      [larger, "放大页面", "Zoom in page"],
    ]) {
      node.title = en ? english : zh;
      node.setAttribute("aria-label", node.title);
    }
    smaller.disabled = zoom.value <= zoom.levels[0];
    larger.disabled = zoom.value >= zoom.levels.at(-1);
  };
  document.addEventListener("workbench:languagechange", paint);
  const unsubscribe = zoom.subscribe(paint);
  paint();
  return { element: section, dispose() { unsubscribe(); document.removeEventListener("workbench:languagechange", paint); section.remove(); } };
}
