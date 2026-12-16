/** Pure BSP layout model. Rendering and persistence stay in the host. */
import { DROP_EDGE_FRACTION } from "./layoutGeometry.mjs";
import { createRequestId } from "./requestId.mjs";
export const BSP_SCHEMA = "workbench.layout.bsp/v1";
export const MIN_RATIO = 0.04;
export const MAX_RATIO = 0.96;

const DIRECTIONS = new Set(["top", "bottom", "left", "right"]);
const clone = (value) => value == null ? value : structuredClone(value);
const orientationFor = (direction) => direction === "top" || direction === "bottom" ? "horizontal" : "vertical";
const isLeaf = (node) => node?.kind === "leaf";
const isSplit = (node) => node?.kind === "split";
const walk = (node, fn) => { if (!node) return; fn(node); if (isSplit(node)) { walk(node.first, fn); walk(node.second, fn); } };
const find = (node, predicate) => { if (!node) return null; if (predicate(node)) return node; return isSplit(node) ? find(node.first, predicate) || find(node.second, predicate) : null; };
const replace = (node, id, next) => { if (!node) return node; if (node.id === id) return next; return isSplit(node) ? { ...node, first: replace(node.first, id, next), second: replace(node.second, id, next) } : node; };
const leaves = (root) => { const result = []; walk(root, (node) => { if (isLeaf(node)) result.push(node); }); return result; };
const splitId = (first, second) => `split-${first.id}-${second.id}`;

export function createLeaf(pluginId, instanceId = `${pluginId}#1`, id = `leaf-${instanceId}`) {
  if (!pluginId || typeof pluginId !== "string") throw new Error("pluginId is required");
  return { kind: "leaf", id, pluginId, instanceId };
}

export function createEmptyLeaf(id = `leaf-empty-${createRequestId()}`) {
  return { kind: "leaf", id, pluginId: null, instanceId: null };
}

export function clearLeaf(root, leafId) {
  const target = findLeaf(root, leafId);
  if (!target) throw new Error(`Unknown leaf: ${leafId}`);
  return replace(root, leafId, createEmptyLeaf(target.id));
}

export function findLeaf(root, leafId) { return find(root, (node) => isLeaf(node) && node.id === leafId); }
export function walkLeaves(root) { return leaves(root).map((leaf) => ({ ...leaf })); }

function makeSplit(target, direction, pluginId, instanceId) {
  if (!DIRECTIONS.has(direction)) throw new Error(`Unsupported BSP direction: ${direction}`);
  const inserted = pluginId ? createLeaf(pluginId, instanceId) : createEmptyLeaf();
  const first = direction === "top" || direction === "left" ? inserted : target;
  const second = first === inserted ? target : inserted;
  return { kind: "split", id: splitId(first, second), orientation: orientationFor(direction), ratio: 0.5, first, second };
}

export function splitLeaf(root, leafId, direction, pluginId, instanceId = `${pluginId}#1`) {
  const target = findLeaf(root, leafId);
  if (!target) throw new Error(`Unknown leaf: ${leafId}`);
  return replace(root, leafId, makeSplit(target, direction, pluginId, instanceId));
}

export function replaceLeaf(root, leafId, pluginId, instanceId = `${pluginId}#1`) {
  const target = findLeaf(root, leafId);
  if (!target) throw new Error(`Unknown leaf: ${leafId}`);
  return replace(root, leafId, { ...target, pluginId, instanceId });
}

function removeNode(node, leafId) {
  if (!node) return { root: null, found: false };
  if (isLeaf(node)) return node.id === leafId ? { root: null, found: true } : { root: node, found: false };
  const left = removeNode(node.first, leafId);
  if (left.found) return { root: left.root ? { ...node, first: left.root } : node.second, found: true };
  const right = removeNode(node.second, leafId);
  if (right.found) return { root: right.root ? { ...node, second: right.root } : node.first, found: true };
  return { root: node, found: false };
}

export function removeLeaf(root, leafId) {
  const result = removeNode(root, leafId);
  if (!result.found) throw new Error(`Unknown leaf: ${leafId}`);
  return result.root;
}

export function moveLeaf(root, sourceLeafId, targetLeafId, direction) {
  if (sourceLeafId === targetLeafId) throw new Error("Cannot move a leaf onto itself");
  const source = findLeaf(root, sourceLeafId);
  if (!source || !findLeaf(root, targetLeafId)) throw new Error("Unknown source or target leaf");
  return splitLeaf(removeLeaf(root, sourceLeafId), targetLeafId, direction, source.pluginId, source.instanceId);
}

export function updateRatio(root, splitIdValue, ratio) {
  const value = Number(ratio);
  if (!Number.isFinite(value)) throw new Error("ratio must be finite");
  let found = false;
  const map = (node) => { if (!node) return node; if (isSplit(node) && node.id === splitIdValue) { found = true; return { ...node, ratio: Math.min(MAX_RATIO, Math.max(MIN_RATIO, value)) }; } return isSplit(node) ? { ...node, first: map(node.first), second: map(node.second) } : node; };
  const result = map(root);
  if (!found) throw new Error(`Unknown split: ${splitIdValue}`);
  return result;
}

export function normalizeLayout(root) {
  const seenNodes = new Set(); const seenInstances = new Set();
  const normalize = (node) => {
    if (!node || !node.id || seenNodes.has(node.id)) return null;
    seenNodes.add(String(node.id));
    if (isLeaf(node)) {
      if (node.pluginId == null && node.instanceId == null) return createEmptyLeaf(String(node.id));
      if (!node.pluginId) return null;
      const pluginId = String(node.pluginId); const base = String(node.instanceId || `${pluginId}#1`);
      let instanceId = base; let suffix = 1; while (seenInstances.has(instanceId)) instanceId = `${base}#${++suffix}`; seenInstances.add(instanceId);
      return { kind: "leaf", id: String(node.id), pluginId, instanceId };
    }
    if (!isSplit(node) || !["horizontal", "vertical"].includes(node.orientation)) return null;
    const first = normalize(node.first); const second = normalize(node.second);
    if (!first) return second; if (!second) return first;
    const ratio = Number(node.ratio); return { kind: "split", id: String(node.id), orientation: node.orientation, ratio: Math.min(MAX_RATIO, Math.max(MIN_RATIO, Number.isFinite(ratio) ? ratio : 0.5)), first, second };
  };
  return normalize(clone(root));
}

/** Rebuild a one-sided migration chain into a balanced tree. */
export function rebalanceLayout(root) {
  const items = leaves(root);
  if (items.length < 3) return clone(root);
  const build = (values, depth = 0) => {
    if (values.length === 1) return values[0];
    const middle = Math.ceil(values.length / 2);
    const first = build(values.slice(0, middle), depth + 1);
    const second = build(values.slice(middle), depth + 1);
    return {
      kind: "split",
      id: splitId(first, second),
      orientation: depth % 2 === 0 ? "vertical" : "horizontal",
      ratio: values.length === 2 ? 0.5 : middle / values.length,
      first,
      second,
    };
  };
  return build(items);
}

export function validateLayout(root, registry) {
  const errors = []; const nodeIds = new Set(); const instanceIds = new Set(); const result = [];
  walk(root, (node) => {
    if (!node?.id || nodeIds.has(node.id)) errors.push(`duplicate or missing node id: ${node?.id || "<empty>"}`); nodeIds.add(node?.id);
    if (isLeaf(node)) { result.push(node); if (node.pluginId == null && node.instanceId == null) return; if (!node.pluginId || !node.instanceId) errors.push(`leaf ${node.id} is missing pluginId/instanceId`); if (instanceIds.has(node.instanceId)) errors.push(`duplicate instanceId: ${node.instanceId}`); instanceIds.add(node.instanceId); if (registry && !registry.has(node.pluginId)) errors.push(`unknown plugin: ${node.pluginId}`); }
    else if (isSplit(node) && (!["horizontal", "vertical"].includes(node.orientation) || !Number.isFinite(Number(node.ratio)) || node.ratio < MIN_RATIO || node.ratio > MAX_RATIO)) errors.push(`invalid split: ${node.id}`);
    else if (!isSplit(node)) errors.push(`invalid node kind: ${node?.kind}`);
  });
  return { valid: errors.length === 0, errors, leaves: result };
}

export function dropZoneForPoint(rect, clientX, clientY, edgeFraction = DROP_EDGE_FRACTION) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const x = (clientX - rect.left) / rect.width, y = (clientY - rect.top) / rect.height;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= 1 || y < 0 || y >= 1) return null;
  // Relative edge distance gives top/bottom their own corner area on narrow
  // panes, rather than letting the left/right checks consume every corner.
  const nearest = [["left", x], ["right", 1 - x], ["top", y], ["bottom", 1 - y]]
    .reduce((a, b) => b[1] < a[1] ? b : a);
  return nearest[1] <= edgeFraction ? nearest[0] : "replace";
}
