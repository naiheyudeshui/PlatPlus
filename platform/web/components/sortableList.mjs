import { layoutRect, layoutScale } from "../viewportGeometry.mjs";

/** Sensor-independent list / uniform-grid sorting. Business order changes only on drop. */
export function createSortableList({ container, axis = "horizontal", getId = el => el.dataset.sortId,
  getItems = () => [...container.children].filter(el => getId(el)), getDragId,
  externalSize = () => ({ width: 38, height: 38 }), onCommit, onError = () => {}, duration = 140 } = {}) {
  if (!container || !(typeof axis === "function" || ["horizontal", "vertical", "grid"].includes(axis))) throw new Error("Sortable list needs a container and a valid axis");
  const doc = container.ownerDocument, view = doc.defaultView;
  const resolveAxis = () => {
    const value = typeof axis === "function" ? axis() : axis;
    if (!["horizontal", "vertical", "grid"].includes(value)) throw new Error("Invalid sortable axis");
    return value;
  };
  let mode, horizontal, grid, start, length, scroll;
  const configure = value => {
    mode = value; horizontal = mode === "horizontal"; grid = mode === "grid";
    start = horizontal ? "left" : "top"; length = horizontal ? "width" : "height"; scroll = horizontal ? "scrollLeft" : "scrollTop";
  };
  const listeners = [], originalPosition = container.style.position;
  const ownsPosition = view.getComputedStyle(container).position === "static" || !view.getComputedStyle(container).position;
  if (ownsPosition) container.style.position = "relative";
  let session = null, point = null, frame = null, disposed = false;
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options); listeners.push(() => target.removeEventListener(type, handler, options));
  };
  const stopFrame = () => { if (frame != null) view.cancelAnimationFrame?.(frame); frame = null; };
  const cancel = () => {
    stopFrame(); point = null;
    if (!session) return;
    for (const item of session.items) for (const [property, value, priority] of item.saved) {
      if (value) item.el.style.setProperty(property, value, priority); else item.el.style.removeProperty(property);
    }
    session.slot.remove(); container.classList.remove("is-sortable-preview"); session = null;
  };
  const begin = id => {
    const nextAxis = resolveAxis();
    if (session?.id === id && mode === nextAxis) return;
    cancel(); configure(nextAxis);
    const bounds = layoutRect(container), offset = container[scroll];
    const items = getItems().map(el => {
      const r = layoutRect(el);
      return { el, id: getId(el), size: r[length], position: r[start] - bounds[start] + offset,
        x: r.left - bounds.left + container.scrollLeft, y: r.top - bounds.top + container.scrollTop, width: r.width, height: r.height,
        saved: ["transform", "transition", "opacity"].map(property => [property, el.style.getPropertyValue(property), el.style.getPropertyPriority(property)]) };
    });
    const source = items.find(item => item.id === id), fallback = externalSize(id), style = view.getComputedStyle(container);
    // Grid cells already exist in the directory, even for a drag from the Dock.
    // Lists can additionally accept external items with the supplied size.
    if (grid && !source) return false;
    const slot = doc.createElement("span"); slot.className = "wb-sortable-slot"; slot.setAttribute("aria-hidden", "true");
    slot.style.cssText = "position:absolute;pointer-events:none;box-sizing:border-box;border:2px dashed var(--accent,#258568);border-radius:8px;background:var(--accent-soft,#25856822);z-index:1";
    const gap = parseFloat((horizontal ? style.columnGap : style.rowGap) || style.gap) || 0;
    session = { id, items, byId: new Map(items.map(item => [item.id, item])), source, bounds, gap, slot, before: undefined, order: [],
      reducedMotion: view.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
      size: source?.size || fallback[length],
      origin: items[0]?.position ?? (parseFloat(horizontal ? style.paddingLeft : style.paddingTop) || 0) };
    container.append(slot); container.classList.add("is-sortable-preview");
    if (source) source.el.style.opacity = ".25";
    return true;
  };
  const schedule = () => {
    if (disposed || frame != null || !view.requestAnimationFrame) return;
    frame = view.requestAnimationFrame(() => { frame = null; paint(); });
  };
  const paint = () => {
    if (!session || !point) return;
    if (resolveAxis() !== mode) { cancel(); return; }
    const scale = layoutScale(container);
    const xInLayout = point.x / scale, yInLayout = point.y / scale;
    const s = session, coordinate = (horizontal ? xInLayout : yInLayout) - s.bounds[start] + container[scroll];
    const rest = s.items.filter(item => item.id !== s.id);
    let index;
    if (grid) {
      const x = xInLayout - s.bounds.left + container.scrollLeft, y = yInLayout - s.bounds.top + container.scrollTop;
      // Choose a cached cell, never the animated DOM geometry. Picking the
      // target cell's ordinal gives stable insertion on both sides of a row.
      const target = s.items.reduce((best, item) => {
        const distance = Math.hypot(x - item.x - item.width / 2, y - item.y - item.height / 2);
        return !best || distance < best.distance ? { item, distance } : best;
      }, null).item;
      index = Math.min(s.items.indexOf(target), rest.length);
    } else index = rest.findIndex(item => coordinate < item.position + item.size / 2);
    const before = rest[index]?.id ?? null;
    if (before !== s.before) {
      s.before = before;
      const order = rest.map(item => item.id); order.splice(index < 0 ? order.length : index, 0, s.id); s.order = order;
      let position = s.origin;
      for (const [ordinal, id] of order.entries()) {
        const item = s.byId.get(id), size = id === s.id ? s.size : item.size;
        const cell = grid ? s.items[ordinal] : null;
        if (id === s.id) Object.assign(s.slot.style, grid
          ? { left: `${cell.x}px`, top: `${cell.y}px`, width: `${cell.width}px`, height: `${cell.height}px` }
          : horizontal
          ? { left: `${position}px`, top: "0px", width: `${size}px`, height: "100%" }
          : { top: `${position}px`, left: "0px", height: `${size}px`, width: "100%" });
        if (item) {
          const delta = position - item.position;
          item.el.style.transition = s.reducedMotion ? "none" : `transform ${duration}ms ease-out`;
          item.el.style.transform = `translate3d(${grid ? cell.x - item.x : horizontal ? delta : 0}px,${grid ? cell.y - item.y : horizontal ? 0 : delta}px,0)`;
        }
        position += size + s.gap;
      }
    }
    // Only a live edge hover owns a scrolling frame loop. Hit geometry remains
    // in content coordinates, so scrolling does not require measuring items.
    const client = horizontal ? xInLayout : yInLayout, edge = 22, end = s.bounds[start] + s.bounds[length];
    const velocity = client < s.bounds[start] + edge ? -7 : client > end - edge ? 7 : 0;
    if (velocity) {
      const previous = container[scroll]; container[scroll] += velocity;
      if (container[scroll] !== previous) schedule();
    }
  };
  const preview = event => {
    const id = getDragId?.(event);
    if (!id || disposed) { cancel(); return false; }
    if (begin(id) === false) return false;
    point = { x: event.clientX, y: event.clientY };
    event.preventDefault(); event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    if (view.requestAnimationFrame) schedule(); else paint();
    return true;
  };
  const commit = value => {
    try { Promise.resolve(onCommit?.(value)).catch(error => { if (!disposed) onError(error); }); }
    catch (error) { onError(error); }
  };
  // Moving rows can put a different descendant under a stationary pointer.
  // Accept that entry too, so releasing before the next dragover still drops.
  listen(container, "dragenter", preview);
  listen(container, "dragover", preview);
  listen(container, "dragleave", event => {
    if (!session || container.contains(event.relatedTarget)) return;
    const r = session.bounds;
    if (event.relatedTarget || event.clientX < r.left || event.clientX >= r.left + r.width || event.clientY < r.top || event.clientY >= r.top + r.height) cancel();
  });
  listen(container, "drop", event => {
    if (!preview(event)) return;
    stopFrame(); paint();
    if (!session) return;
    const value = { id: session.id, beforeId: session.before, order: [...session.order] };
    cancel(); commit(value);
  });
  listen(doc, "dragover", event => { if (session && !container.contains(event.target)) cancel(); }, true);
  listen(doc, "drop", cancel); listen(doc, "dragend", cancel); listen(view, "blur", cancel); listen(view, "resize", cancel);
  listen(doc, "keydown", event => { if (event.key === "Escape") cancel(); }, true);
  listen(container, "keydown", event => {
    const nextAxis = resolveAxis();
    if (session && nextAxis !== mode) cancel();
    configure(nextAxis);
    const earlier = horizontal || grid ? "ArrowLeft" : "ArrowUp", later = horizontal || grid ? "ArrowRight" : "ArrowDown";
    if (!event.altKey || ![earlier, later].includes(event.key)) return;
    const items = getItems(), item = items.find(el => el === event.target || el.contains(event.target));
    if (!item) return;
    event.preventDefault(); event.stopPropagation(); cancel();
    const index = items.indexOf(item), next = index + (event.key === earlier ? -1 : 1);
    if (next < 0 || next >= items.length) return;
    const order = items.map(getId), id = getId(item); order.splice(index, 1); order.splice(next, 0, id);
    commit({ id, beforeId: order[next + 1] ?? null, order });
  });
  listen(doc, "scroll", event => { if (event.target === container) schedule(); else cancel(); }, true);
  const observer = view.ResizeObserver ? new view.ResizeObserver(() => {
    if (!session) return;
    const r = container.getBoundingClientRect();
    if (r.width !== session.bounds.width || r.height !== session.bounds.height) cancel();
  }) : null;
  observer?.observe(container);
  return { cancel, refresh: cancel,
    get candidate() { return session ? { id: session.id, beforeId: session.before, order: [...session.order] } : null; },
    dispose() { disposed = true; cancel(); observer?.disconnect(); for (const remove of listeners.splice(0)) remove(); if (ownsPosition) container.style.position = originalPosition; },
  };
}
