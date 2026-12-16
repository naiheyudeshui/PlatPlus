import { BSP_SCHEMA, MIN_RATIO, MAX_RATIO } from "../bspLayout.mjs";
import { parseVersion } from "../capabilityRegistry.mjs";

export const PAGE_TEMPLATE_SCHEMA = "workbench.page-template/v1";
export const PAGE_TEMPLATE_LIMITS = Object.freeze({ bytes: 131072, leaves: 64, depth: 16 });
const clone = value => structuredClone(value);
const ownObject = value => value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = message => { throw new TypeError(message); };
const fields = (value, allowed, required) => {
  if (!ownObject(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail("Unexpected or missing page template fields");
};
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
const pluginId = value => text(value, 160) && /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(value);
const identity = value => text(value, 1024);
// Optional capture of the workbench frame. It only drives the thumbnail's
// device shape; applying a template never changes the live frame.
const viewport = value => ownObject(value)
  && Object.keys(value).length === 2 && Object.hasOwn(value, "width") && Object.hasOwn(value, "height")
  && Number.isSafeInteger(value.width) && Number.isSafeInteger(value.height)
  && value.width >= 1 && value.width <= 100000 && value.height >= 1 && value.height <= 100000;
// getRandomValues also works on ordinary HTTP LAN origins where randomUUID is absent.
export function createPageTemplateId(prefix = "page") {
  const bytes = new Uint8Array(16); globalThis.crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Layout-only and data-free. Never normalize or silently repair imported trees. */
export function assertPageTemplate(value) {
  fields(value, ["schema", "id", "title", "layout", "pluginVersions", "viewport"], ["schema", "id", "title", "layout", "pluginVersions"]);
  if (value.schema !== PAGE_TEMPLATE_SCHEMA || !text(value.id, 160) || !text(value.title, 120)) fail("Invalid page template identity or title");
  if (Object.hasOwn(value, "viewport") && !viewport(value.viewport)) fail("Invalid page template viewport");
  fields(value.layout, ["schema", "tree"], ["schema", "tree"]);
  if (value.layout.schema !== BSP_SCHEMA || !ownObject(value.pluginVersions)) fail("Invalid page template layout or versions");
  const nodes = new Set(), instances = new Set(), references = new Set(), seen = new WeakSet();
  let leafCount = 0;
  const visit = (node, depth) => {
    if (node === null && depth === 0) return;
    if (depth > PAGE_TEMPLATE_LIMITS.depth || !ownObject(node) || seen.has(node)) fail("Page layout is cyclic or too deep");
    seen.add(node);
    if (!identity(node.id) || nodes.has(node.id)) fail("Duplicate or missing layout node identity");
    nodes.add(node.id);
    if (node.kind === "leaf") {
      fields(node, ["kind", "id", "pluginId", "instanceId"], ["kind", "id", "pluginId", "instanceId"]);
      if (node.pluginId === null && node.instanceId === null) { if (++leafCount > PAGE_TEMPLATE_LIMITS.leaves) fail("Too many page panes"); return; }
      if (!pluginId(node.pluginId) || !identity(node.instanceId) || instances.has(node.instanceId)) fail("Invalid plugin or duplicate instance identity");
      instances.add(node.instanceId); references.add(node.pluginId);
      if (++leafCount > PAGE_TEMPLATE_LIMITS.leaves) fail("Too many page panes");
    } else {
      fields(node, ["kind", "id", "orientation", "ratio", "first", "second"], ["kind", "id", "orientation", "ratio", "first", "second"]);
      if (node.kind !== "split" || !["horizontal", "vertical"].includes(node.orientation) || typeof node.ratio !== "number" || !Number.isFinite(node.ratio) || node.ratio < MIN_RATIO || node.ratio > MAX_RATIO) fail("Invalid page split");
      visit(node.first, depth + 1); visit(node.second, depth + 1);
    }
  };
  visit(value.layout.tree, 0);
  for (const [id, version] of Object.entries(value.pluginVersions)) {
    if (!pluginId(id) || !references.has(id) || !text(version, 160)) fail("Unexpected plugin version reference");
    parseVersion(version);
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > PAGE_TEMPLATE_LIMITS.bytes) fail("Page template exceeds the size limit");
  return value;
}

export function createPageTemplate({ tree, plugins = [], title, id = createPageTemplateId("page"), viewport }) {
  const referenced = new Set();
  const collect = node => { if (!node) return; if (node.kind === "leaf") { if (node.pluginId) referenced.add(node.pluginId); } else { collect(node.first); collect(node.second); } };
  // Check bounded shape before traversing a caller-supplied layout.
  const value = { schema: PAGE_TEMPLATE_SCHEMA, id, title, layout: { schema: BSP_SCHEMA, tree: clone(tree) }, pluginVersions: {} };
  if (viewport !== undefined) value.viewport = { width: viewport.width, height: viewport.height };
  assertPageTemplate(value); collect(value.layout.tree);
  for (const plugin of plugins) if (referenced.has(plugin.id) && plugin.version) value.pluginVersions[plugin.id] = plugin.version;
  return assertPageTemplate(value);
}

export function parsePageTemplate(source) {
  if (typeof source !== "string" || new TextEncoder().encode(source).length > PAGE_TEMPLATE_LIMITS.bytes) fail("Page template exceeds the size limit");
  return assertPageTemplate(JSON.parse(source));
}

export function inspectPageTemplate(value, plugins) {
  assertPageTemplate(value);
  const available = new Map(plugins.map(plugin => [plugin.id, plugin])), missing = new Set(), incompatible = [], warnings = [];
  const visit = node => {
    if (!node) return;
    if (node.kind === "split") { visit(node.first); visit(node.second); return; }
    if (!node.pluginId) return;
    const plugin = available.get(node.pluginId);
    if (!plugin) missing.add(node.pluginId);
  };
  visit(value.layout.tree);
  for (const [id, saved] of Object.entries(value.pluginVersions)) {
    const current = available.get(id)?.version;
    if (!current) { if (available.has(id)) warnings.push({ id, saved, current: null }); continue; }
    if (parseVersion(saved).numbers[0] !== parseVersion(current).numbers[0]) incompatible.push({ id, saved, current });
    else if (saved !== current) warnings.push({ id, saved, current });
  }
  return { ok: missing.size === 0 && incompatible.length === 0, missing: [...missing], incompatible, warnings };
}

/** Every pane and split gets a fresh identity; the saved template is immutable. */
export function instantiatePageTemplate(value, plugins, makeId = createPageTemplateId) {
  const compatibility = inspectPageTemplate(value, plugins);
  if (!compatibility.ok) throw new Error(`Page plugins unavailable or incompatible: ${[...compatibility.missing, ...compatibility.incompatible.map(item => item.id)].join(", ")}`);
  const remap = node => {
    if (!node) return null;
    if (node.kind === "leaf") return { ...node, id: makeId("leaf"), instanceId: node.pluginId ? makeId("instance") : null };
    return { ...node, id: makeId("split"), first: remap(node.first), second: remap(node.second) };
  };
  const tree = remap(value.layout.tree);
  assertPageTemplate({ ...value, layout: { schema: BSP_SCHEMA, tree } });
  return { tree, compatibility };
}
