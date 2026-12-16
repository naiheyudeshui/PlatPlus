import { validateManualPage } from "./manualValidation.mjs";
let readerId = 0;
// Passive reader renderer for workbench.manual-page/v1. No innerHTML or
// executable attributes are accepted; links are created from typed targets.
const tags = new Set(["p", "ul", "ol", "li", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "code", "br", "hr"]);

export function renderManualPage(container, page, { document = container.ownerDocument, resourceUrl, onDocumentLink = () => {} } = {}) {
  validateManualPage(page);
  const prefix = `wb-reader-${++readerId}-`;
  const localResource = path => { const url = new URL(resourceUrl(path), document.location.href); if (!["http:", "https:"].includes(url.protocol) || url.origin !== document.location.origin || url.username || url.password) throw new TypeError("Manual resources must be same-origin"); return url.href; };
  const make = (tag) => document.createElement(tag);
  const render = (node) => {
    if (node.type === "text") return document.createTextNode(node.text);
    if (node.type === "heading") { const element = make(`h${node.level}`); element.id = prefix + node.id; element.dataset.manualAnchor = node.id; node.children.forEach(child => element.append(render(child))); return element; }
    if (node.type === "codeBlock") { const pre = make("pre"), code = make("code"); if (node.language) code.dataset.language = node.language; code.textContent = node.text; pre.append(code); return pre; }
    if (node.type === "image") { const image = make("img"); image.alt = node.alt || ""; image.loading = "lazy"; if (typeof resourceUrl === "function") image.src = localResource(node.path); return image; }
    if (node.type === "link") {
      const link = make("a"); node.children.forEach(child => link.append(render(child)));
      if (node.target.kind === "external") { link.href = node.target.url; link.target = "_blank"; link.rel = "noopener noreferrer"; }
      else if (node.target.kind === "document") { link.href = "#"; link.addEventListener("click", event => { event.preventDefault(); onDocumentLink(node.target.ref); }); }
      else if (typeof resourceUrl === "function") { link.href = localResource(node.target.path); link.target = "_blank"; link.rel = "noopener noreferrer"; }
      return link;
    }
    if (node.type === "admonition") { const aside = make("aside"); aside.dataset.severity = node.severity; const title = make("strong"); title.textContent = node.title; aside.append(title); node.children.forEach(child => aside.append(render(child))); return aside; }
    if (node.type === "element" && tags.has(node.tag)) { const element = make(node.tag); node.children.forEach(child => element.append(render(child))); return element; }
    throw new TypeError("Unsupported manual reader node");
  };
  container.replaceChildren(...page.nodes.map(render));
  return container;
}
