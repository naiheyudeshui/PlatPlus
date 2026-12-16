import { MAX_RATIO, MIN_RATIO } from "./bspLayout.mjs";
import { SPLITTER_PX } from "./layoutGeometry.mjs";

/** Fit the complete candidate, retaining ratios unless a leaf floor needs space. */
export function fitBspLayout(candidate, bounds, minimumForLeaf) {
  if (!candidate || !(bounds?.width > 0 && bounds?.height > 0)) return null;
  const minima = new Map();
  const measure = (node) => {
    let minimum;
    if (node.kind === "leaf") minimum = minimumForLeaf(node);
    else {
      const a = measure(node.first), b = measure(node.second);
      if (!a || !b) return null;
      const horizontal = node.orientation === "horizontal";
      minimum = { width: horizontal ? Math.max(a.width, b.width) : a.width + SPLITTER_PX + b.width,
        height: horizontal ? a.height + SPLITTER_PX + b.height : Math.max(a.height, b.height) };
    }
    if (!minimum || !Number.isFinite(minimum.width) || !Number.isFinite(minimum.height) || minimum.width <= 0 || minimum.height <= 0) return null;
    minima.set(node, minimum); return minimum;
  };
  if (!measure(candidate)) return null;
  const fit = (node, width, height) => {
    const minimum = minima.get(node);
    if (width + 1e-6 < minimum.width || height + 1e-6 < minimum.height) return null;
    if (node.kind === "leaf") return node;
    const horizontal = node.orientation === "horizontal", available = horizontal ? height : width;
    const dimension = horizontal ? "height" : "width";
    const low = Math.max(MIN_RATIO, minima.get(node.first)[dimension] / available);
    const high = Math.min(MAX_RATIO, 1 - (minima.get(node.second)[dimension] + SPLITTER_PX) / available);
    if (low > high + 1e-9) return null;
    const ratio = Math.max(low, Math.min(high, node.ratio));
    const firstSize = available * ratio, secondSize = available - firstSize - SPLITTER_PX;
    const first = fit(node.first, horizontal ? width : firstSize, horizontal ? firstSize : height);
    const second = fit(node.second, horizontal ? width : secondSize, horizontal ? secondSize : height);
    return first && second ? { ...node, ratio, first, second } : null;
  };
  return fit(candidate, bounds.width, bounds.height);
}
