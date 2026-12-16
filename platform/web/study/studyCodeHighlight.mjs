// Code blocks for the shared Markdown renderer: offline syntax colouring and a
// resident copy button. Colours come from semantic CSS variables in
// studyCode.css (light and dark sets), never from a highlight.js theme file.
import hljs from "./vendor/highlight/core.min.js";
import bash from "./vendor/highlight/languages/bash.min.js";
import c from "./vendor/highlight/languages/c.min.js";
import cpp from "./vendor/highlight/languages/cpp.min.js";
import css from "./vendor/highlight/languages/css.min.js";
import java from "./vendor/highlight/languages/java.min.js";
import javascript from "./vendor/highlight/languages/javascript.min.js";
import json from "./vendor/highlight/languages/json.min.js";
import markdown from "./vendor/highlight/languages/markdown.min.js";
import python from "./vendor/highlight/languages/python.min.js";
import shell from "./vendor/highlight/languages/shell.min.js";
import sql from "./vendor/highlight/languages/sql.min.js";
import typescript from "./vendor/highlight/languages/typescript.min.js";
import xml from "./vendor/highlight/languages/xml.min.js";
import yaml from "./vendor/highlight/languages/yaml.min.js";

const highlighter = hljs.newInstance();
const grammars = { bash, c, cpp, css, java, javascript, json, markdown, python, shell, sql, typescript, xml, yaml };
for (const [name, grammar] of Object.entries(grammars)) highlighter.registerLanguage(name, grammar);
// Labels people commonly write in notes that the bundled grammars cover.
highlighter.registerAliases(["sqlite", "mysql", "postgresql", "postgres", "psql", "plsql", "tsql"], { languageName: "sql" });
highlighter.registerAliases(["jsonc", "json5"], { languageName: "json" });
highlighter.registerAliases(["powershell-console", "terminal"], { languageName: "shell" });
highlighter.configure({ classPrefix: "hljs-" });
// Aliases resolve to the same definition; report the canonical name.
const canonicalNames = new Map(Object.keys(grammars).map(name => [highlighter.getLanguage(name), name]));

// Larger blocks stay plain so a long pasted log cannot stall a phone render.
export const CODE_HIGHLIGHT_LIMIT = 60000;

/**
 * Highlight one fenced block. Only an explicit, bundled language is coloured;
 * unlabeled blocks are not auto-detected (see studyCode.css header). The
 * returned HTML escapes all source text; the caller still sanitizes it.
 */
export function highlightCode(text, lang) {
  const label = String(lang || "").trim().split(/\s+/)[0].toLowerCase();
  if (!label || String(text ?? "").length > CODE_HIGHLIGHT_LIMIT) return null;
  const grammar = highlighter.getLanguage(label);
  if (!grammar) return null;
  const language = canonicalNames.get(grammar);
  if (!language) return null;
  try {
    return { language, html: highlighter.highlight(String(text ?? ""), { language: label, ignoreIllegals: true }).value };
  } catch { return null; }
}

const styledDocuments = new WeakSet();
function ensureCodeStyles(document) {
  if (!document?.head || styledDocuments.has(document)) return;
  styledDocuments.add(document);
  if (document.querySelector("link[data-study-code-styles]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet"; link.dataset.studyCodeStyles = "";
  link.href = new URL("./studyCode.css?v=20261127-rel3", import.meta.url).href;
  document.head.append(link);
}

const english = document => String(document?.documentElement?.lang || "").toLowerCase().startsWith("en");
const copyLabels = document => english(document)
  ? { idle: "Copy code", done: "Copied", failed: "Copy failed. Long-press to select the text." }
  : { idle: "复制代码", done: "已复制", failed: "复制失败，请长按选中文字复制" };

function copyIcon(document, name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", width: "16", height: "16", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(key, value);
  for (const d of name === "check" ? ["m5 12 4 4L19 6"] : ["M8 8h12v13H8z", "M4 16H2V3h12v2"]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", d); svg.append(path);
  }
  return svg;
}

/** Copy plain text. The async Clipboard API needs a secure context, which a
 * phone opening the LAN address over http does not have, so fall back to a
 * temporary textarea and execCommand within the same click. */
export async function copyPlainText(document, text) {
  const view = document.defaultView;
  try {
    if (view?.isSecureContext && view.navigator?.clipboard?.writeText) { await view.navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through to the legacy path */ }
  const focused = document.activeElement, area = document.createElement("textarea");
  area.value = text; area.setAttribute("readonly", ""); area.setAttribute("aria-hidden", "true");
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.body.append(area); area.focus({ preventScroll: true }); area.select();
  let copied = false;
  try { copied = Boolean(document.execCommand?.("copy")); } catch { copied = false; }
  area.remove(); focused?.focus?.({ preventScroll: true });
  return copied;
}

/** Wrap rendered code blocks so the copy button sits inside the block's own
 * hover area (no gap to cross) and stays visible on touch screens. */
export function enhanceCodeBlocks(root, { copy = copyPlainText } = {}) {
  const document = root.ownerDocument;
  ensureCodeStyles(document);
  for (const pre of root.querySelectorAll("pre")) {
    const code = pre.querySelector(":scope > code");
    if (!code || pre.closest(".study-diagram, .study-code-block")) continue;
    const labels = copyLabels(document);
    const block = document.createElement("div"); block.className = "study-code-block";
    if (code.dataset.language) block.dataset.language = code.dataset.language;
    const button = document.createElement("button"); button.type = "button"; button.className = "study-code-copy";
    button.setAttribute("aria-label", labels.idle); button.title = labels.idle; button.dataset.state = "idle";
    const status = document.createElement("span"); status.className = "study-code-copy-status"; status.setAttribute("role", "status");
    button.append(copyIcon(document, "copy"), status);
    let timer = 0;
    const settle = (state, text) => {
      document.defaultView?.clearTimeout(timer);
      button.dataset.state = state; status.textContent = text; button.title = text || labels.idle;
      button.replaceChildren(copyIcon(document, state === "done" ? "check" : "copy"), status);
      if (state !== "idle") timer = document.defaultView?.setTimeout(() => settle("idle", ""), state === "done" ? 1600 : 3200);
    };
    button.addEventListener("pointerdown", event => event.stopPropagation());
    button.addEventListener("dblclick", event => { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener("click", async event => {
      event.preventDefault(); event.stopPropagation();
      const ok = await copy(document, code.textContent.replace(/\n$/, ""));
      settle(ok ? "done" : "failed", ok ? labels.done : labels.failed);
    });
    pre.before(block); block.append(pre, button);
  }
}
