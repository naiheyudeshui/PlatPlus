import { layoutRect, layoutScale } from "./viewportGeometry.mjs";
import { visualLayoutBox, moveLayoutBox } from './layoutMotion.mjs';
import { applyBspDrop, buildBspHitTree, hitBspRegion, paneGeometryKey, projectBspLeafRects } from "./bspDrop.mjs";
import { dropZoneForPoint } from "./bspLayout.mjs";
import { createDiagnostics } from "./pluginDiagnostics.mjs";

const DURATION = 160;
const identity = (r) => ({ ...r, opacity: 1 });
const shrink = (r) => ({ left: r.left + r.width / 2, top: r.top + r.height / 2, width: 0, height: 0, opacity: 0 });
const box = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });

/** Transient pane geometry. Normal resize observers own plugin presentation. */
export function createLivePanePreview({ container, debug = false } = {}) {
  const doc = container.ownerDocument, view = doc.defaultView;
  const logs = createDiagnostics({ level: debug ? "debug" : "off", maxEntries: 2048 });
  const counts = { inputs: 0, frames: 0, measurements: 0, projections: 0, styleBatches: 0, commits: 0 };
  const samples = [];
  let root, revision, geometry, hitTree, regions = [], items = new Map();
  let source, instanceId, marker, markerBox = null, markerAnimation = null, candidate, latest, frame = null, timer, state = "idle", generation = 0, handoff;
  let flattened = false, disposed = false;
  const raf = (fn) => view.requestAnimationFrame ? view.requestAnimationFrame(fn) : (fn(), null);
  const cancelFrame = () => { if (frame != null) view.cancelAnimationFrame?.(frame); frame = null; };
  const duration = () => view.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : DURATION;
  const log = (phase, status = "ok") => logs.write({ kind: "interface", phase, source, revision, status }, "debug");
  const diagnostics = {
    describe: () => ({ ...counts, state, enabled: debug, samples: samples.length, revision }),
    entries: () => logs.entries(), samples: () => samples.map((r) => ({ ...r })),
    csv: () => {
      const keys = ["time", "phase", "source", "target", "zone", "revision", "width", "height", "leaves", "changed", "durationMs"];
      const quote = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
      return [keys.join(","), ...samples.map((row) => keys.map((k) => quote(row[k])).join(","))].join("\r\n");
    },
  };
  const sample = (phase, start, changed = 0) => {
    if (!debug) return;
    samples.push({ time: new Date().toISOString(), phase, source, target: candidate?.targetLeafId,
      zone: candidate?.zone, revision, width: geometry?.width, height: geometry?.height,
      leaves: items.size, changed, durationMs: view.performance.now() - start });
    if (samples.length > 2048) samples.shift();
  };
  const visual = visualLayoutBox;
  const move = (item, to, ms = duration()) => moveLayoutBox(item, to, ms);
  const markerOff = () => { markerAnimation?.cancel(); markerAnimation = null; marker?.remove(); marker = null; markerBox = null; };
  const resetBoxes = () => {
    view.clearTimeout?.(timer); timer = null;
    for (const item of items.values()) {
      item.animation?.cancel(); item.animation = null;
      if (item.savedStyle == null) item.el.removeAttribute("style");
      else item.el.setAttribute("style", item.savedStyle);
    }
    container.classList.remove("is-live-pane-preview");
    flattened = false;
  };
  const reset = () => {
    generation++; cancelFrame(); markerOff(); resetBoxes();
    geometry = null; hitTree = null; candidate = null; latest = null; source = null; instanceId = null;
    state = "idle";
  };
  const measure = () => {
    const host = layoutRect(container);
    geometry = box(host);
    const projected = projectBspLeafRects(root, host.width, host.height);
    const byId = new Map([...container.querySelectorAll(".wb-bsp-leaf")].map((el) => [el.dataset.leafId, el]));
    regions = []; items = new Map();
    for (const region of projected) {
      const el = byId.get(region.leaf.id);
      if (!el) continue;
      const actual = layoutRect(el);
      // jsdom has no layout; the pure projector is its fixture fallback.
      const base = actual.width > 0 && actual.height > 0 ? { left: actual.left - host.left, top: actual.top - host.top, width: actual.width, height: actual.height } : box(region);
      regions.push({ ...base, leaf: region.leaf });
      items.set(paneGeometryKey(region.leaf), { el, base, from: identity(base), to: identity(base), savedStyle: el.getAttribute("style") });
    }
    hitTree = buildBspHitTree(root, regions); counts.measurements++;
  };
  const flatten = () => {
    if (flattened) return;
    for (const item of items.values()) {
      const { left, top, width, height } = item.base;
      Object.assign(item.el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    }
    container.classList.add("is-live-pane-preview"); flattened = true;
  };
  const begin = (id) => {
    if (disposed || state === "committing") return false;
    if (source === id && geometry) return true;
    reset(); source = id;
    instanceId = `${id}#${view.crypto?.randomUUID?.() || `${Date.now()}-${generation}`}`;
    measure(); state = "previewing"; log("begin");
    return true;
  };
  const restore = (reason = "cancel", immediate = false) => {
    if (state === "committing") return;
    generation++; cancelFrame(); markerOff(); candidate = null; latest = null;
    if (!geometry) return;
    log(reason); state = "restoring";
    let changed = 0;
    for (const item of items.values()) if (move(item, identity(item.base), immediate ? 0 : duration())) changed++;
    if (changed) counts.styleBatches++;
    view.clearTimeout?.(timer);
    const finish = () => { resetBoxes(); state = "idle"; geometry = null; source = null; };
    if (immediate || !duration()) finish(); else timer = view.setTimeout(finish, DURATION + 20);
  };
  const select = (x, y) => {
    const target = hitBspRegion(hitTree, x - geometry.left, y - geometry.top);
    if (!target) return null;
    const rect = { ...target, left: target.left + geometry.left, top: target.top + geometry.top };
    let zone = target.leaf.pluginId ? dropZoneForPoint(rect, x, y) : "replace";
    if (candidate?.targetLeafId === target.leaf.id && candidate.zone !== zone) {
      // Stay in the previous zone until 4px clear of its boundary.
      if ([-4, 4].some((dx) => [-4, 4].some((dy) => dropZoneForPoint(rect, x + dx, y + dy) === candidate.zone))) zone = candidate.zone;
    }
    return { source, targetLeafId: target.leaf.id, zone, rect, instanceId, revision,
      geometry: { width: geometry.width, height: geometry.height, regions } };
  };
  const show = (selected) => {
    const start = view.performance.now();
    if (!selected || selected.targetLeafId === source) { restore("invalid"); return null; }
    const key = `${source}|${selected.targetLeafId}|${selected.zone}|${revision}`;
    if (candidate?.key === key) return candidate;
    let result;
    try { result = applyBspDrop(root, source, selected.targetLeafId, selected.zone, instanceId, selected.geometry); } catch { /* invalid tree/drop */ }
    if (!result) {
      restore("invalid");
      return { ...selected, allowed: false };
    }
    view.clearTimeout?.(timer); generation++;
    const output = projectBspLeafRects(result.tree, geometry.width, geometry.height); counts.projections++;
    const destination = output.find((r) => r.leaf.instanceId === result.instanceId);
    if (!destination || [...items.values()].some((item) => !item.base.width || !item.base.height)) { restore("empty"); return null; }
    const destinations = new Map(output.map((r) => [paneGeometryKey(r.leaf), r]));
    flatten(); state = "previewing";
    candidate = { ...selected, allowed: true, key, instanceId: result.instanceId, tree: result.tree, destination };
    let changed = 0;
    for (const [id, item] of items) {
      const to = destinations.has(id) ? identity(destinations.get(id)) : shrink(item.base);
      if (move(item, to)) changed++;
    }
    if (!marker) {
      marker = doc.createElement("div"); marker.className = "wb-bsp-result-preview";
      marker.dataset.role = "inserted"; marker.setAttribute("aria-hidden", "true"); container.append(marker);
    }
    marker.dataset.zone = selected.zone; marker.dataset.instanceId = result.instanceId;
    // Marker uses the theme accent; its own transition mirrors the real panes,
    // with one destination rather than per-pane overlays.
    const nextBox = box(destination);
    if (markerBox && duration() && marker.animate) {
      markerAnimation?.cancel();
      markerAnimation = marker.animate([
        { left: `${markerBox.left}px`, top: `${markerBox.top}px`, width: `${markerBox.width}px`, height: `${markerBox.height}px` },
        { left: `${nextBox.left}px`, top: `${nextBox.top}px`, width: `${nextBox.width}px`, height: `${nextBox.height}px` },
      ], { duration: DURATION, easing: "ease-out" });
      markerAnimation.finished.then(() => { markerAnimation = null; }, () => {});
    }
    Object.assign(marker.style, { left: `${nextBox.left}px`, top: `${nextBox.top}px`, width: `${nextBox.width}px`, height: `${nextBox.height}px` });
    markerBox = nextBox;
    counts.styleBatches++; log("candidate"); sample("candidate", start, changed);
    return candidate;
  };
  const flush = () => {
    cancelFrame();
    if (!latest || !geometry || state === "committing") return candidate;
    counts.frames++;
    const point = latest; latest = null;
    return show(select(point.x, point.y));
  };
  const update = (id, x, y) => {
    counts.inputs++;
    if (!begin(id)) return;
    const scale = layoutScale(container);
    latest = { x: x / scale, y: y / scale };
    if (frame == null) frame = raf(() => { frame = null; flush(); });
  };
  const freeze = () => {
    const value = flush();
    if (!value?.allowed || !candidate) return null;
    state = "committing"; counts.commits++; log("commit");
    return candidate;
  };
  const detach = () => {
    if (state === "committing") {
      handoff = new Map([...items].map(([id, item]) => [id, visual(item)]));
      if (candidate) handoff.set(paneGeometryKey(candidate.destination.leaf), identity(candidate.destination));
    }
    // DOM rebuilding is synchronous: reset is never painted between old/new.
    const keep = handoff; reset(); handoff = keep;
  };
  const bind = (nextRoot, nextRevision = 0) => {
    root = nextRoot; revision = nextRevision;
    if (!handoff) return;
    const previous = handoff; handoff = null;
    measure(); flatten(); state = "restoring";
    for (const [id, item] of items) {
      const from = previous.get(id);
      if (!from) continue;
      item.from = from; item.to = from;
      move(item, identity(item.base));
    }
    timer = view.setTimeout(() => { resetBoxes(); geometry = null; state = "idle"; }, duration() + 20);
  };
  const fail = () => { if (state === "committing") { state = "previewing"; log("failure", "failed"); restore("failure"); } };
  const invalidate = (event) => {
    // Reflow can clamp a plugin's own scroll position. Internal scrolling
    // does not move the host or its immutable hit geometry.
    if (event?.type === "scroll" && container.contains(event.target)) return;
    if (!geometry || state === "committing") return;
    restore("geometry-change", true);
  };
  const observer = view.ResizeObserver ? new view.ResizeObserver(() => {
    if (!geometry) return;
    const rect = layoutRect(container);
    if (Math.abs(rect.width - geometry.width) > .01 || Math.abs(rect.height - geometry.height) > .01) invalidate();
  }) : null;
  observer?.observe(container);
  view.addEventListener("resize", invalidate);
  view.addEventListener("scroll", invalidate, true);
  return { bind, detach, update, flush, freeze, restore, fail, invalidate, diagnostics,
    discard() { handoff = null; reset(); },
    get candidate() { return candidate; }, get state() { return state; },
    dispose() { disposed = true; handoff = null; reset(); observer?.disconnect(); view.removeEventListener("resize", invalidate); view.removeEventListener("scroll", invalidate, true); },
  };
}
