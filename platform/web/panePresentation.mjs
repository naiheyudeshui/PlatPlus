function matchesPane(when, { widthPx, heightPx }) {
  if (when.minWidthPx !== undefined && widthPx < when.minWidthPx) return false;
  if (when.widthBelowPx !== undefined && widthPx >= when.widthBelowPx) return false;
  if (when.minHeightPx !== undefined && heightPx < when.minHeightPx) return false;
  if (when.heightBelowPx !== undefined && heightPx >= when.heightBelowPx) return false;
  if (!when.orientation) return true;
  const orientation = Math.abs(widthPx - heightPx) < 30
    ? 'square' : widthPx > heightPx ? 'landscape' : 'portrait';
  return when.orientation === orientation;
}

function hasSize(size) {
  return Number.isFinite(size?.widthPx) && size.widthPx > 0
    && Number.isFinite(size?.heightPx) && size.heightPx > 0;
}

/**
 * Select a view from a validated manifest's ordered `views` list.
 * A manually chosen view name wins; otherwise the first view whose `when` matches the
 * pane size wins; the last view has no `when` and is the fallback. A name may repeat
 * (the same view under several size conditions). Returns { id, mode } with both set to
 * the view name so plugins keep reading `presentation.mode`.
 */
export function selectPresentation(views, size, manualName) {
  const view = name => ({ id: name, mode: name });
  if (views.some(item => item.name === manualName)) return view(manualName);
  if (hasSize(size)) {
    const match = views.find(item => item.when && matchesPane(item.when, size));
    if (match) return view(match.name);
  }
  return view(views[views.length - 1].name);
}

/** Distinct view names in declaration order, for a manual chooser. */
export function viewNames(views) {
  return [...new Set(views.map(item => item.name))];
}

/** Read the same content box that @container wb-pane queries. */
export function createPaneSizeObserver(view) {
  const subscribers = new Map();
  const pending = new Map();
  let frame = null;

  const observer = typeof view.ResizeObserver === 'function'
    ? new view.ResizeObserver(entries => {
        for (const { target, contentRect } of entries) {
          if (!subscribers.has(target)) continue;
          const size = { widthPx: contentRect.width, heightPx: contentRect.height };
          if (hasSize(size)) pending.set(target, size);
          else pending.delete(target);
        }
        if (frame === null && pending.size) frame = view.requestAnimationFrame(deliver);
      })
    : null;

  function deliver() {
    frame = null;
    const ready = [...pending];
    pending.clear();
    for (const [pane, size] of ready) {
      if (pane.isConnected) subscribers.get(pane)?.(size);
    }
  }

  return {
    observe(pane, onSize) {
      if (!observer) {
        onSize(null);
        return () => {};
      }
      subscribers.set(pane, onSize);
      observer.observe(pane, { box: 'content-box' });
      return () => {
        subscribers.delete(pane);
        pending.delete(pane);
        observer.unobserve(pane);
      };
    },
    dispose() {
      observer?.disconnect();
      if (frame !== null) view.cancelAnimationFrame(frame);
      frame = null;
      subscribers.clear();
      pending.clear();
    },
  };
}
