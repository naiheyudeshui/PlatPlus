export const MAX_MANUAL_JSON = 1048576;
export const manualError = (message, code = "MANUAL_INVALID") => Object.assign(new Error(message), { code });
export const manualPath = value => typeof value === "string" && value.length <= 240 && /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(value);
const id = value => typeof value === "string" && value.length <= 120 && /^[A-Za-z][A-Za-z0-9_-]*$/.test(value);
const docId = value => typeof value === "string" && value.length <= 160 && /^(platform|plugin|product):[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(value);
const check = value => { if (!value) throw manualError("Invalid passive manual structure"); };
const fields = (obj, required, optional = []) => { check(obj && typeof obj === "object" && !Array.isArray(obj)); check(required.every(key => Object.hasOwn(obj, key)) && Object.keys(obj).every(key => [...required, ...optional].includes(key))); };
export function validateDocRef(ref) { fields(ref, ["documentId", "pageId"], ["anchor"]); check(docId(ref.documentId) && id(ref.pageId) && (!ref.anchor || id(ref.anchor))); return ref; }
export function validateManualPage(page) {
  fields(page, ["schema", "documentId", "pageId", "locale", "title", "nodes"]);
  check(page.schema === "workbench.manual-page/v1" && docId(page.documentId) && id(page.pageId) && typeof page.title === "string" && page.title.length <= 500);
  let count = 0; const headings = new Set();
  const children = (values, depth) => { check(Array.isArray(values) && depth <= 32); for (const node of values) visit(node, depth); };
  const visit = (node, depth) => {
    check(++count <= 20000 && node && typeof node.type === "string");
    switch (node.type) {
      case "text": fields(node, ["type", "text"]); check(typeof node.text === "string" && node.text.length <= 1000000); break;
      case "element": fields(node, ["type", "tag", "children"]); check(["p", "ul", "ol", "li", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "code", "br", "hr"].includes(node.tag)); children(node.children, depth + 1); break;
      case "heading": fields(node, ["type", "level", "id", "children"]); check(Number.isInteger(node.level) && node.level >= 1 && node.level <= 6 && id(node.id) && !headings.has(node.id)); headings.add(node.id); children(node.children, depth + 1); break;
      case "codeBlock": fields(node, ["type", "text"], ["language"]); check(typeof node.text === "string" && node.text.length <= 1000000 && (!node.language || /^[A-Za-z0-9_+-]{1,40}$/.test(node.language))); break;
      case "image": fields(node, ["type", "path", "alt"]); check(manualPath(node.path) && /\.(png|jpe?g|webp)$/i.test(node.path) && typeof node.alt === "string" && node.alt.length <= 1000); break;
      case "admonition": fields(node, ["type", "severity", "title", "children"]); check(["info", "warning", "error"].includes(node.severity) && typeof node.title === "string" && node.title.length <= 500); children(node.children, depth + 1); break;
      case "link": {
        fields(node, ["type", "target", "children"]); const target = node.target;
        if (target?.kind === "document") { fields(target, ["kind", "ref"]); validateDocRef(target.ref); }
        else if (target?.kind === "resource") { fields(target, ["kind", "path"]); check(manualPath(target.path)); }
        else { fields(target, ["kind", "url"]); check(target.kind === "external" && typeof target.url === "string" && target.url.length <= 2048 && /^https:\/\/[^\s]+$/.test(target.url)); const url = new URL(target.url); check(url.protocol === "https:" && !url.username && !url.password); }
        children(node.children, depth + 1); break;
      }
      default: throw manualError("Unsupported manual node");
    }
  }; children(page.nodes, 1); return page;
}
export function validateManualIndex(index, identity) {
  fields(index, ["schema", "documentId", "owner", "version", "revision", "defaultLocale", "locales", "entryPageId", "pages", "topicMap", "dependencies", "search", "files"]);
  check(index.schema === "workbench.manual-index/v1" && index.documentId === identity.documentId && index.version === identity.version && index.revision === identity.revision && /^[0-9a-f]{64}$/.test(index.revision));
  check(`${index.owner?.kind}:${index.owner?.id}` === index.documentId && id(index.entryPageId));
  check(Array.isArray(index.locales) && index.locales.length <= 30 && index.locales.includes(index.defaultLocale));
  check(index.files && Object.keys(index.files).length > 0 && Object.keys(index.files).length <= 2000);
  for (const [path, record] of Object.entries(index.files)) { fields(record, ["bytes", "sha256"]); check(manualPath(path) && Number.isInteger(record.bytes) && record.bytes >= 0 && record.bytes <= 20971520 && /^[0-9a-f]{64}$/.test(record.sha256)); }
  check(Array.isArray(index.pages) && index.pages.length > 0 && index.pages.length <= 5000); const keys = new Set();
  for (const page of index.pages) {
    fields(page, ["pageId", "title", "locale", "audience", "order", "readerPath", "htmlPath", "sourcePath", "anchors"], ["parentId"]);
    const key = `${page.locale}:${page.pageId}`; check(id(page.pageId) && !keys.has(key) && index.locales.includes(page.locale) && typeof page.title === "string" && page.title.length <= 500 && ["user", "administrator", "developer"].includes(page.audience) && Number.isInteger(page.order) && page.order >= 0); keys.add(key);
    check([page.readerPath, page.htmlPath, page.sourcePath].every(path => manualPath(path) && Object.hasOwn(index.files, path)));
    check(Array.isArray(page.anchors) && page.anchors.length <= 2000 && page.anchors.every(id) && new Set(page.anchors).size === page.anchors.length);
  }
  check(keys.has(`${index.defaultLocale}:${index.entryPageId}`));
  for (const page of index.pages) check(!page.parentId || keys.has(`${page.locale}:${page.parentId}`));
  check(index.topicMap && Object.keys(index.topicMap).length <= 1000);
  for (const ref of Object.values(index.topicMap)) { fields(ref, ["pageId"], ["anchor"]); check(index.pages.some(page => page.pageId === ref.pageId && (!ref.anchor || page.anchors.includes(ref.anchor)))); }
  check(index.search && Object.keys(index.search).length <= 30);
  for (const [locale, shards] of Object.entries(index.search)) check(index.locales.includes(locale) && Array.isArray(shards) && shards.length <= 200 && shards.every(path => manualPath(path) && Object.hasOwn(index.files, path)));
  check(Array.isArray(index.dependencies) && index.dependencies.length <= 50);
  for (const dep of index.dependencies) { fields(dep, ["documentId", "version", "revision", "manifestPath"]); check(docId(dep.documentId) && /^[0-9a-f]{64}$/.test(dep.revision) && manualPath(dep.manifestPath) && Object.hasOwn(index.files, dep.manifestPath)); }
  return index;
}
