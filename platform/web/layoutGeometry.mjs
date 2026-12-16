// Fixed insertion floor shared by click placement, drag previews and drops.
// Two panes plus the splitter fit in a 326px-wide workspace.
export const MIN_PANE_PX = 160;
export const RESIZE_MIN_PANE_PX = 80;
export const SPLITTER_PX = 6;
export const DROP_EDGE_FRACTION = 0.25;

/** Cell metrics used by page thumbnails and pane size classes. */
export function gridMetrics(width, height) {
  const safeWidth = Math.max(1, Number(width) || 0);
  const safeHeight = Math.max(1, Number(height) || 0);
  return {
    pixels: { width: safeWidth, height: safeHeight },
    cells: { cols: Math.max(1, Math.floor(safeWidth / 72)), rows: Math.max(1, Math.floor(safeHeight / 30)) },
    orientation: Math.abs(safeWidth - safeHeight) < 30 ? "square" : safeWidth > safeHeight ? "landscape" : "portrait",
  };
}

export function splitAxis(zone) {
  return zone === "left" || zone === "right" ? "width" : zone === "top" || zone === "bottom" ? "height" : null;
}

export function canSplitRect(rect, zone, minPane = MIN_PANE_PX) {
  const axis = splitAxis(zone);
  if (!axis || !rect) return false;
  const available = Number(rect[axis]) || 0;
  return available >= minPane * 2 + SPLITTER_PX;
}

export function ratioBoundsForRect(rect, orientation, minPane = MIN_PANE_PX) {
  const axis = orientation === "horizontal" ? "height" : "width";
  const available = Math.max(1, Number(rect?.[axis]) || 1);
  const minimum = Math.min(0.49, (minPane + SPLITTER_PX / 2) / available);
  // Only the per-side minimum constrains the drag. A per-pane pixel cap turns
  // into a lower bound for the opposite side and stops a wide workspace from
  // shrinking the second pane (e.g. 2600px - 1600px leaves it at ~1000px).
  return { min: Math.max(0.04, minimum), max: Math.min(0.96, 1 - minimum) };
}

export function clampRatioForRect(rect, orientation, ratio, minPane = MIN_PANE_PX) {
  const bounds = ratioBoundsForRect(rect, orientation, minPane);
  const value = Number(ratio);
  return Math.min(bounds.max, Math.max(bounds.min, Number.isFinite(value) ? value : 0.5));
}
