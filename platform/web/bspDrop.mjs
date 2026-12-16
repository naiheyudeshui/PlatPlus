import { findLeaf, removeLeaf, replaceLeaf, splitLeaf } from "./bspLayout.mjs";
import { MIN_PANE_PX, SPLITTER_PX, splitAxis } from "./layoutGeometry.mjs";
import { fitBspLayout } from "./layoutFit.mjs";

export const paneGeometryKey = leaf => leaf.instanceId == null ? `pane:${leaf.id}` : `instance:${leaf.instanceId}`;

// Both preview and commit use this operation, including removal of the source
// and collapse of its old parent before the destination is split/replaced.
export function applyBspDrop(root, source, targetLeafId, zone, newInstanceId = "__preview__", geometry = null) {
  if (!source || !findLeaf(root, targetLeafId)) throw new Error("Unknown source or target");
  const sourceLeaf = findLeaf(root, source);
  if (sourceLeaf && !sourceLeaf.pluginId) return null;
  if (sourceLeaf?.id === targetLeafId) return null;
  const pluginId = sourceLeaf?.pluginId || source;
  const instanceId = sourceLeaf?.instanceId || newInstanceId;
  const remaining = sourceLeaf ? removeLeaf(root, source) : root;
  const target = findLeaf(remaining, targetLeafId);
  const effectiveZone = target.pluginId ? zone : "replace";
  let tree = effectiveZone === "replace"
    ? replaceLeaf(remaining, targetLeafId, pluginId, instanceId)
    : splitLeaf(remaining, targetLeafId, effectiveZone, pluginId, instanceId);
  if (geometry && effectiveZone !== "replace") {
    // Existing instances keep their compact floor even when moving changes a
    // leaf id. Judge after source removal, against the entire host, not the
    // target's pre-move half. New panes must add real room along the split axis.
    const regions = geometry.regions || projectBspLeafRects(root, geometry.width, geometry.height);
    const floors = new Map(regions.map(region => [paneGeometryKey(region.leaf), {
      width: Math.min(MIN_PANE_PX, region.width), height: Math.min(MIN_PANE_PX, region.height),
    }]));
    if (!sourceLeaf) {
      const targetKey = paneGeometryKey(target);
      const targetFloor = floors.get(targetKey);
      if (!targetFloor) return null;
      const floor = { ...targetFloor, [splitAxis(zone)]: MIN_PANE_PX };
      floors.set(targetKey, floor);
      floors.set(paneGeometryKey({ instanceId }), floor);
    }
    tree = fitBspLayout(tree, geometry, leaf => floors.get(paneGeometryKey(leaf)));
    if (!tree) return null;
  }
  return { tree, instanceId };
}

// Match renderer flex geometry: the first child's percentage is based on the
// entire split, and the fixed-width splitter is deducted from the second child.
export function projectBspLeafRects(root, width, height) {
  const output = [];
  const walk = (node, left, top, w, h) => {
    if (!node) return;
    if (node.kind === "leaf") { output.push({ leaf: { ...node }, left, top, width: w, height: h }); return; }
    const ratio = Math.min(.96, Math.max(.04, Number(node.ratio) || .5));
    if (node.orientation === "horizontal") {
      const first = h * ratio, gap = Math.min(SPLITTER_PX, Math.max(0, h - first));
      walk(node.first, left, top, w, first);
      walk(node.second, left, top + first + gap, w, Math.max(0, h - first - gap));
    } else {
      const first = w * ratio, gap = Math.min(SPLITTER_PX, Math.max(0, w - first));
      walk(node.first, left, top, first, h);
      walk(node.second, left + first + gap, top, Math.max(0, w - first - gap), h);
    }
  };
  walk(root, 0, 0, Math.max(0, Number(width) || 0), Math.max(0, Number(height) || 0));
  return output;
}

export function previewBspDrop(root, source, targetLeafId, zone, width, height) {
  const result = applyBspDrop(root, source, targetLeafId, zone);
  if (!result) return null;
  return projectBspLeafRects(result.tree, width, height).find((region) => region.leaf.instanceId === result.instanceId) || null;
}

// Hit tests use the unanimated tree, never the moving DOM. Cache once per
// geometry version; descent costs O(depth), including unbalanced trees.
export function buildBspHitTree(root, regions) {
  const byId = new Map(regions.map((region) => [region.leaf.id, region]));
  const build = (node) => {
    if (!node) return null;
    if (node.kind === "leaf") return byId.get(node.id) || null;
    const first = build(node.first), second = build(node.second);
    if (!first || !second) return first || second;
    const left = Math.min(first.left, second.left), top = Math.min(first.top, second.top);
    return { first, second, left, top, width: Math.max(first.left + first.width, second.left + second.width) - left,
      height: Math.max(first.top + first.height, second.top + second.height) - top };
  };
  return build(root);
}

export function hitBspRegion(tree, x, y) {
  const inside = (r) => r && x >= r.left && y >= r.top && x < r.left + r.width && y < r.top + r.height;
  let node = tree;
  while (inside(node)) {
    if (node.leaf) return node;
    node = inside(node.first) ? node.first : node.second;
  }
  return null; // Splitter gaps deliberately have no target.
}
