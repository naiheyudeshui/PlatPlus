import { marked, Renderer, Tokenizer } from "./vendor/marked.esm.js";
import DOMPurify from "./vendor/purify.es.mjs";
import { enhanceCodeBlocks, highlightCode } from "./studyCodeHighlight.mjs?v=20261127-rel3";
marked.setOptions({ gfm: true, breaks: true });

const markdownToolIconPaths = Object.freeze({
  image: ["M4 5h16v14H4z", "m6 16 4-4 3 3 2-2 3 3", "M8 9h.01"],
  bold: ["M7 4h6a4 4 0 0 1 0 8H7z", "M7 12h7a4 4 0 0 1 0 8H7z", "M7 4v16"],
  italic: ["M10 4h8M6 20h8M14 4 10 20"],
  code: ["m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"],
  link: ["M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1", "M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1"],
  flowchart: ["M4 4h6v5H4z", "M14 4h6v5h-6z", "M14 15h6v5h-6z", "M10 6.5h4", "M7 9v3h10v3"],
});
function createMarkdownToolIcon(document, name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", width: "20", height: "20", "aria-hidden": "true" })) svg.setAttribute(key, value);
  svg.classList.add("wb-icon", "wb-ui-icon");
  for (const d of markdownToolIconPaths[name] || markdownToolIconPaths.code) { const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", d); svg.append(path); }
  return svg;
}

function createAttachmentIcon(document) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8"); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("width", "20"); svg.setAttribute("height", "20"); svg.setAttribute("aria-hidden", "true");
  svg.classList.add("wb-icon", "wb-ui-icon");
  for (const d of ["M12 3v12m-5-5 5 5 5-5", "M4 15v6h16v-6"]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", d); svg.append(path);
  }
  return svg;
}

// Platform Markdown extensions are deliberately small and data-only.  The
// CommonMark image syntax has no size field, so we encode a bounded hint in
// the title and apply it after sanitization.  This keeps arbitrary CSS/HTML
// out of user documents while preserving a portable Markdown source.
const IMAGE_ATTR = /^(?:width|height)=(?:\d{1,4}|\d{1,4}%)$|^fit=(?:contain|cover|fill)$/;
const DIMENSION = /^(\d{1,4})(%)?$/;
function normalizeImageHints(source) {
  return String(source ?? "").replace(/(!\[[^\]]*\]\([^\s)]+)(?:\s+"[^"]*")?\)(\{([^{}\n]*)\})/g, (all, image, _attrs, body) => {
    const attrs = String(body).trim().split(/\s+/).filter(Boolean).filter((item) => IMAGE_ATTR.test(item));
    return attrs.length ? `${image} "wb-image:${attrs.join(";")}")` : `${image})`;
  });
}

// CJK prose commonly places punctuation inside **...** directly beside the
// next word. CommonMark's flanking rule rejects e.g. **后果。**下面. Recognize
// paired double-star spans at the inline lexer boundary instead of rewriting
// the document. Block/code/escape handling stays with marked; unmatched and
// triple-star delimiters keep the standard parser's behaviour.
const standardEmStrong = Tokenizer.prototype.emStrong;
marked.use({ tokenizer: {
  emStrong(source, maskedSource, previous) {
    const standard = standardEmStrong.call(this, source, maskedSource, previous);
    if (standard) return standard;
    if (!source.startsWith("**") || /[\s*]/u.test(source[2] || " ")) return false;
    // marked already masks code spans, escaped punctuation and link targets.
    // Reuse that mask instead of maintaining a second Markdown scanner.
    const masked = maskedSource.slice(-source.length), end = masked.indexOf("**", 2);
    if (end < 3 || masked[end + 2] === "*" || /\s/u.test(source[end - 1])) return false;
    const raw = source.slice(0, end + 2), text = source.slice(2, end);
    return { type: "strong", raw, text, tokens: this.lexer.inlineTokens(text) };
  },
} });

function applyImageHint(image, hint) {
  const value = String(hint || "").replace(/^wb-image:/, "");
  if (!value) return;
  const style = [];
  for (const item of value.split(";")) {
    const [key, raw] = item.split("=");
    if (!raw || !["width", "height", "fit"].includes(key)) continue;
    if (key === "fit" && ["contain", "cover", "fill"].includes(raw)) image.style.objectFit = raw;
    if (key !== "fit") {
      const match = DIMENSION.exec(raw);
      if (match) image.style[key] = `${match[1]}${match[2] || "px"}`;
    }
  }
  if (style.length) image.style.cssText += `;${style.join(";")}`;
  image.removeAttribute("title");
  image.classList.add("study-md-sized-image");
}

const managedId = /^wb-asset:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// Resolve typed Markdown tokens before sanitizing; code examples and raw HTML
// are never rewritten and unknown URI schemes remain subject to DOMPurify.
function resolveAssetToken(token) {
  if (token.type !== "image" && token.type !== "link") return;
  const match = managedId.exec(token.href || "");
  if (match) token.href = `/api/platform/files/${match[1].toLowerCase()}/content`;
}
export function markdownAssetIds(text) {
  const ids = new Set(), tokens = marked.lexer(String(text || ""));
  marked.walkTokens(tokens, token => {
    if (token.type === "image" || token.type === "link") {
      const match = managedId.exec(token.href || ""); if (match) ids.add(match[1].toLowerCase());
    }
  });
  return [...ids];
}

function editorContains(editor, node) {
  return Boolean(editor && node && (node === editor || editor.contains(node)));
}

// Toolbar controls steal focus before their click handler runs. Remember the
// last editor range/caret so asynchronous Mermaid/file-picker actions insert
// at the user's position instead of appending to the end of the document.
function createEditorSelectionMemory(editor, document) {
  let saved = null;
  const remember = () => {
    if (!editor) return;
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
      saved = { kind: "text", start: editor.selectionStart ?? editor.value.length, end: editor.selectionEnd ?? editor.value.length };
      return;
    }
    const selection = document.defaultView?.getSelection?.();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range && editorContains(editor, range.startContainer) && editorContains(editor, range.endContainer)) saved = { kind: "range", range: range.cloneRange() };
  };
  ["blur", "focusout", "keyup", "mouseup", "input", "select"].forEach(type => editor?.addEventListener(type, remember));
  document.addEventListener("selectionchange", remember);
  remember();
  return { remember, get: () => saved, dispose: () => { ["blur", "focusout", "keyup", "mouseup", "input", "select"].forEach(type => editor?.removeEventListener(type, remember)); document.removeEventListener("selectionchange", remember); } };
}

function insertTextAtEditor(editor, text, memory, document) {
  const value = String(text ?? "");
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const saved = memory?.get?.();
    const start = saved?.kind === "text" ? saved.start : (editor.selectionStart ?? editor.value.length);
    const end = saved?.kind === "text" ? saved.end : (editor.selectionEnd ?? start);
    editor.focus(); editor.setRangeText(value, start, end, "end"); return true;
  }
  const selection = document.defaultView?.getSelection?.();
  const saved = memory?.get?.();
  let range = saved?.kind === "range" ? saved.range.cloneRange() : null;
  if (!range || !editorContains(editor, range.startContainer) || !editorContains(editor, range.endContainer)) {
    const current = selection?.rangeCount ? selection.getRangeAt(0) : null;
    range = current && editorContains(editor, current.startContainer) && editorContains(editor, current.endContainer) ? current : null;
  }
  editor.focus();
  if (!range) { editor.append(document.createTextNode(value)); return true; }
  range.deleteContents(); const node = document.createTextNode(value); range.insertNode(node); range.setStartAfter(node); range.collapse(true);
  selection?.removeAllRanges(); selection?.addRange(range); return true;
}

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/\"/g, "&quot;");

// Technical prose uses HTML-looking parameters and single-tilde ranges.
// Consume these literals before HTML/deletion parsing can leak their style
// across an article. Code, escapes and intentional deletions keep their rules.
const technicalLiteral = /(?=[A-Za-z0-9_]*_)[A-Za-z_][A-Za-z0-9_]*(?:<[A-Za-z][A-Za-z0-9_]*>)+|\d+(?:\.\d+)?~[+-]?\d+(?:\.\d+)?/;
const technicalLiteralStart = new RegExp('^(?:'+technicalLiteral.source+')');
marked.use({ extensions: [{
  name:'studyTechnicalLiteral',level:'inline',
  start:source=>source.search(technicalLiteral),
  tokenizer(source) {
    const match=technicalLiteralStart.exec(source);
    if(match)return {type:'studyTechnicalLiteral',raw:match[0]};
  },
  renderer:token=>escapeHtml(token.raw),
}] });

function balancedGroup(source, open) {
  if (source[open] !== "{") return null;
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}" && --depth === 0) return [source.slice(open + 1, index), index + 1];
  }
  return null;
}

const MATH_SYMBOLS = [
  ["varepsilon", "ε"], ["vartheta", "ϑ"], ["varsigma", "ς"], ["varrho", "ϱ"], ["varphi", "ϕ"], ["varpi", "ϖ"],
  ["rightarrow", "→"], ["leftarrow", "←"], ["therefore", "∴"], ["infty", "∞"], ["equiv", "≡"], ["approx", "≈"],
  ["lambda", "λ"], ["Lambda", "Λ"], ["alpha", "α"], ["beta", "β"], ["gamma", "γ"], ["Gamma", "Γ"],
  ["delta", "δ"], ["Delta", "Δ"], ["epsilon", "ε"], ["zeta", "ζ"], ["theta", "θ"], ["Theta", "Θ"],
  ["iota", "ι"], ["kappa", "κ"], ["sigma", "σ"], ["Sigma", "Σ"], ["omega", "ω"], ["Omega", "Ω"],
  ["times", "×"], ["cdot", "·"], ["ldots", "…"], ["cdots", "⋯"], ["dots", "…"], ["prod", "∏"],
  ["sum", "∑"], ["neq", "≠"], ["leq", "≤"], ["geq", "≥"], ["phi", "φ"], ["Phi", "Φ"],
  ["psi", "ψ"], ["Psi", "Ψ"], ["rho", "ρ"], ["tau", "τ"], ["eta", "η"], ["chi", "χ"], ["div", "÷"],
  ["pm", "±"], ["mu", "μ"], ["nu", "ν"], ["xi", "ξ"], ["Xi", "Ξ"], ["pi", "π"], ["Pi", "Π"],
  ["le", "≤"], ["ge", "≥"], ["to", "→"], ["in", "∈"], ["left", ""], ["right", ""],
];
const mathSymbolMap = new Map(MATH_SYMBOLS);
const mathSymbolPattern = new RegExp(
  `\\\\(?:${MATH_SYMBOLS.map(([name]) => name).sort((left, right) => right.length - left.length).join("|")})(?![A-Za-z])`,
  "g",
);

function replaceMathSymbols(value) {
  mathSymbolPattern.lastIndex = 0;
  return value.replace(mathSymbolPattern, (match) => mathSymbolMap.get(match.slice(1)) ?? match);
}

function latexToHtml(source) {
  let value = String(source ?? "").trim();
  const fragments = [];
  const stash = (html) => `\u0000${fragments.push(html) - 1}\u0000`;
  let index = 0;
  while ((index = value.indexOf("\\frac", index)) >= 0) {
    const first = balancedGroup(value, index + 5);
    const second = first && balancedGroup(value, first[1]);
    if (!second) { index += 5; continue; }
    value = value.slice(0, index) + stash(`<span class="study-math-frac"><span class="study-math-num">${latexToHtml(first[0])}</span><span class="study-math-den">${latexToHtml(second[0])}</span></span>`) + value.slice(second[1]);
    index += 1;
  }
  index = 0;
  while ((index = value.indexOf("\\text", index)) >= 0) {
    const group = balancedGroup(value, index + 5);
    if (!group) { index += 5; continue; }
    value = value.slice(0, index) + stash(`<span class="study-math-text">${escapeHtml(group[0]).replace(/\\%/g, "%")}</span>`) + value.slice(group[1]);
    index += 1;
  }
  for (const command of ["mathrm", "mathbf", "mathit", "underline", "overline"]) {
    index = 0;
    while ((index = value.indexOf(`\\${command}`, index)) >= 0) {
      const group = balancedGroup(value, index + command.length + 1);
      if (!group) { index += command.length + 1; continue; }
      const className = command === "mathbf" ? "study-math-bold" : command === "underline" ? "study-math-underline" : command === "overline" ? "study-math-overline" : "study-math-text";
      value = value.slice(0, index) + stash(`<span class="${className}">${latexToHtml(group[0])}</span>`) + value.slice(group[1]);
      index += 1;
    }
  }
  index = 0;
  while ((index = value.indexOf("\\sqrt", index)) >= 0) {
    const group = balancedGroup(value, index + 5);
    if (!group) { index += 5; continue; }
    value = value.slice(0, index) + stash(`<span class="study-math-root">√<span>${latexToHtml(group[0])}</span></span>`) + value.slice(group[1]);
    index += 1;
  }
  let html = replaceMathSymbols(escapeHtml(value))
    .replace(/\\%/g, "%").replace(/\\,/g, " ")
    .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
    .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
    .replace(/\^([A-Za-z0-9])/g, "<sup>$1</sup>")
    .replace(/_([A-Za-z0-9])/g, "<sub>$1</sub>")
    .replace(/[{}]/g, "");
  html = html.replace(/\u0000(\d+)\u0000/g, (_, fragment) => fragments[Number(fragment)] || "");
  return `<span class="study-math" role="math">${html}</span>`;
}

// Let the Markdown lexer recognize math, so literal dollars inside fenced
// code, inline code, and escaped text retain their original meaning.
marked.use({ extensions: [{
  name: "studyMath", level: "inline",
  start: (source) => source.indexOf("$"),
  tokenizer(source) {
    const match = /^\$\$([\s\S]+?)\$\$|^\$([^$\n]+?)\$/.exec(source);
    if (match) return { type: "studyMath", raw: match[0], text: match[1] ?? match[2] };
  },
  renderer: (token) => latexToHtml(token.text),
}] });

const { MERMAID_LIMITS, renderMermaidSvg, upgradeMermaidFigure } = await import(new URL(
  import.meta.url.startsWith("file:")
    ? "../components/mermaidRenderer.mjs"
    : "/platform/web/components/mermaidRenderer.mjs", import.meta.url));
const {attachMermaidFigureActions,chooseMermaidDocument,mermaidFence,bindMermaidDrop,mermaidSnapshot}=await import(new URL(import.meta.url.startsWith('file:')?'../components/mermaidBridge.mjs':'/platform/web/components/mermaidBridge.mjs',import.meta.url));
const {chooseWorkbenchAction}=await import(new URL(import.meta.url.startsWith('file:')?'../components/actionMenu.mjs':'/platform/web/components/actionMenu.mjs',import.meta.url));
const markdownDiagramCleanup=new WeakMap();

function balanceTableColumns(table) {
  const rows = [...table.rows];
  if (!rows.length) return;
  const columnCount = Math.max(...rows.map((row) => row.cells.length));
  if (!columnCount) return;
  const lengths = Array.from({ length: columnCount }, (_, column) => Math.min(160, Math.max(1, ...rows.map((row) => {
    const cell = row.cells[column];
    return cell ? cell.textContent.trim().replace(/\s+/g, " ").length : 0;
  }))));
  const weights = lengths.map((length) => 2 + Math.sqrt(length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const colgroup = document.createElement("colgroup");
  for (const weight of weights) {
    const col = document.createElement("col");
    col.style.width = `${(weight / total) * 100}%`;
    colgroup.append(col);
  }
  table.querySelector("colgroup")?.remove();
  table.prepend(colgroup);
}

export function renderMarkdown(text, targetEl, { mode = "render", assetUrls = {} } = {}) {
  if (!targetEl) return;
  for(const release of markdownDiagramCleanup.get(targetEl)||[])release();markdownDiagramCleanup.delete(targetEl);
  const raw = String(text ?? "").trim();
  if (mode === "source") {
    targetEl.textContent = raw || "—";
    targetEl.classList.remove("study-md");
    return;
  }
  if (!raw) {
    targetEl.innerHTML = '<span class="study-md-empty">—</span>';
    targetEl.classList.add("study-md");
    return;
  }
  const normalized = normalizeImageHints(raw);
  const renderer = new Renderer();
  const codeRenderer = renderer.code.bind(renderer);
  renderer.code = (token) => {
    const language = String(token.lang || "").toLowerCase();
    if (language !== "mermaid") {
      // Colour only explicitly labelled, bundled languages. highlight.js
      // escapes the source text itself and DOMPurify still sanitizes the
      // result; the canonical language name is a fixed identifier.
      const highlighted = token.escaped ? null : highlightCode(token.text || "", language);
      if (!highlighted) return codeRenderer(token);
      return `<pre><code class="hljs language-${highlighted.language}" data-language="${highlighted.language}">${highlighted.html}</code></pre>
`;
    }
    // Keep the source in a semantic figure first.  The local renderer below
    // replaces it with safe SVG when this syntax subset is understood, while
    // retaining the original source for inspection and offline fallback.
    const source = escapeHtml(token.text || "");
    return `<figure class="study-diagram study-diagram-mermaid" data-diagram="mermaid"><figcaption>流程图 / Mermaid</figcaption><pre><code>${source}</code></pre><small>当前设备未启用图形渲染，已保留流程图源码。</small></figure>`;
  };
  const html = DOMPurify.sanitize(marked.parse(normalized, { renderer, walkTokens: token => {
    resolveAssetToken(token);
    if (token.type !== 'image' && token.type !== 'link') return;
    let key; try { key = decodeURIComponent(token.href || ''); } catch { return; }
    if (Object.hasOwn(assetUrls, key)) token.href = assetUrls[key];
  } }), { USE_PROFILES: { html: true } });
  targetEl.innerHTML = html;
  targetEl.classList.add("study-md");
  const diagramReleases=[];let diagramNumber=0;
  for (const figure of targetEl.querySelectorAll(".study-diagram-mermaid")) {
    const source = figure.querySelector("code")?.textContent || "";
    const svg = renderMermaidSvg(targetEl.ownerDocument, source);
    const pre = figure.querySelector("pre");
    if (svg) {
      pre?.replaceWith(svg);
      figure.dataset.renderer = "mermaid-lite";
      const details = targetEl.ownerDocument.createElement("details"), summary = targetEl.ownerDocument.createElement("summary"), sourcePre = targetEl.ownerDocument.createElement("pre"), sourceCode = targetEl.ownerDocument.createElement("code");
      summary.textContent = "查看 Mermaid 源码"; sourceCode.textContent = source; sourcePre.append(sourceCode); details.append(summary, sourcePre); figure.append(details);
      figure.querySelector("small")?.remove();
    } else {
      const note = figure.querySelector("small"); if (note) note.textContent = source.length > MERMAID_LIMITS.source ? "Mermaid 内容过长，已保留源码。" : "无法识别此 Mermaid 语法，已保留源码。";
    }
    // Upgrade asynchronously to the full official Mermaid runtime.  The
    // synchronous renderer remains visible while the local asset is loading.
    void upgradeMermaidFigure(figure, source).catch(() => {});
    diagramReleases.push(attachMermaidFigureActions(figure,source,{title:`Mermaid ${++diagramNumber}`}));
  }
  if(diagramReleases.length)markdownDiagramCleanup.set(targetEl,diagramReleases);
  enhanceCodeBlocks(targetEl);
  for (const image of targetEl.querySelectorAll("img[title^='wb-image:']")) applyImageHint(image, image.getAttribute("title"));
  for (const table of targetEl.querySelectorAll("table")) {
    balanceTableColumns(table);
    if (table.parentElement?.classList.contains("study-table-scroll")) continue;
    const scroll = document.createElement("div");
    scroll.className = "study-table-scroll";
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "可横向滚动的表格");
    table.before(scroll);
    scroll.append(table);
  }
}

/** Attachments are copied into the connected library only after file selection.
 * The helper is independent of a specific tree/table editor and inserts plain
 * Markdown. Upload never saves the user's unsaved note automatically. */
export function attachAssetImport(toolbar, { getText, setText, getEditor, isActive = () => true, onStatus = () => {}, files, iconName = "import", label = "插入附件", title = "", className = "wb-unified-action" } = {}) {
  const document = toolbar.ownerDocument, win = document.defaultView;
  const button = document.createElement("button"), input = document.createElement("input");
  button.type = "button"; button.className = className; button.setAttribute("aria-label", label);
  button.title = title || "复制文件到当前连接的资料库，随完整备份携带";
  if (iconName) button.append(iconName === "image" ? createMarkdownToolIcon(document, "image") : createAttachmentIcon(document));
  const hiddenLabel = document.createElement("span"); hiddenLabel.className = "wb-visually-hidden"; hiddenLabel.textContent = label; button.append(hiddenLabel);
  input.type = "file"; input.hidden = true;
  let disposed = false;
  const controller = new AbortController();
  const editor = getEditor?.();
  const memory = editor ? createEditorSelectionMemory(editor, document) : null;
  button.addEventListener("click", () => {
    if (disposed) return;
    if (!isActive()) { onStatus("请等待正文加载或保存完成；保存未确认时请先重试保存。"); return; }
    input.click();
  });
  const importFile = async file => {
    if (!file || disposed || !isActive()) return;
    button.disabled = true;
    try {
      if (!files) files = (await import("/platform/web/fileAssets.mjs")).createFileAssets();
      const status = await files.status({ signal: controller.signal });
      if (!isActive() || disposed) return;
      if (!status.ready && !status.initialized) {
        const { confirmWorkbenchAction } = await import("/platform/web/components/dialogs.mjs");
        if (!await confirmWorkbenchAction({ document, signal: controller.signal, title: "启用资料库文件存储？", message: `将附件保存在当前服务 ${win.location.origin} 的资料库中。`, confirmLabel: "启用", danger: false })) return;
        if (!isActive() || disposed) return;
        await files.initialize({ signal: controller.signal });
      }
      onStatus("正在复制附件到资料库…");
      const result = await files.upload(file, { signal: controller.signal });
      if (!isActive() || disposed) {
        if (result.asset?.assetId) await files.releasePin?.(result.asset.assetId).catch(() => {});
        return;
      }
      const id = result.asset?.assetId;
      const uri = `wb-asset://${id}`;
      if (!managedId.test(uri)) throw new Error("服务返回无效的附件身份");
      const label = file.name.replace(/[\\\[\]<>\r\n]/g, "_");
      const image = /^image\/(png|jpeg|webp|gif)$/.test(file.type);
      const markdown = `${image ? "!" : ""}[${label}](${uri})`;
      if (editor) insertTextAtEditor(editor, `\n\n${markdown}`, memory, document);
      else setText(`${getText()}\n\n${markdown}`);
      onStatus("附件已复制；请保存正文以保存此引用。");
    } catch (error) { if (!disposed && isActive()) onStatus(`附件导入失败：${error.message}`); }
    finally { if (!disposed) button.disabled = false; }
  };
  input.addEventListener("change", () => { const file = input.files?.[0]; input.value = ""; void importFile(file); });
  toolbar.append(button, input);
  return { button, input, importFile, dispose() { disposed = true; controller.abort(); memory?.dispose(); button.remove(); input.remove(); } };
}

/**
 * Small, framework-neutral Markdown editing tools. The host supplies the
 * contenteditable element; this helper only inserts Markdown syntax and never
 * parses or persists the document itself.
 */
export function attachMarkdownFormatting(toolbar, { getEditor, onInput = () => {}, className = "wb-markdown-tool-group" } = {}) {
  const document = toolbar.ownerDocument;
  const group = document.createElement("div"); group.className = className;
  const actions = [
    ["加粗", "bold", value => `**${value || "文本"}**`],
    ["斜体", "italic", value => `*${value || "文本"}*`],
    ["行内代码", "code", value => `\`${value || "代码"}\``],
    ["插入链接", "link", value => `[${value || "链接文字"}](https://)`],
  ];
  const buttons = [];
  const memory = createEditorSelectionMemory(getEditor?.(), document);
  const insert = transform => {
    const editor = getEditor?.(); if (!editor) return;
    const saved = memory.get();
    const selected = saved?.kind === "range" ? saved.range.toString() : saved?.kind === "text" ? editor.value.slice(saved.start, saved.end) : "";
    const text = transform(selected);
    insertTextAtEditor(editor, text, memory, document);
    onInput();
  };
  for (const [label, icon, transform] of actions) {
    const button = document.createElement("button"); button.type = "button"; button.className = "wb-unified-action";
    button.setAttribute("aria-label", label); button.title = label; button.append(createMarkdownToolIcon(document, icon));
    button.append(Object.assign(document.createElement("span"), { className: "wb-visually-hidden", textContent: label }));
    button.addEventListener("click", () => insert(transform)); group.append(button); buttons.push(button);
  }
  toolbar.prepend(group);
  return { element: group, buttons, dispose: () => { memory.dispose(); group.remove(); } };
}

export function attachMermaidEditor(toolbar, { getEditor, onInput = () => {}, label = "插入流程图", isActive=()=>true, onStatus=()=>{}, dropTarget=null, store } = {}) {
  const document = toolbar.ownerDocument, button = document.createElement("button");
  const controller=new document.defaultView.AbortController(),dialogs=new Set();let disposed=false,choosing=false;
  const memory = createEditorSelectionMemory(getEditor?.(), document);
  button.type = "button"; button.className = "wb-unified-action"; button.setAttribute("aria-label", label); button.title = "插入或导入 Mermaid 流程图";
  button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');
  button.append(createMarkdownToolIcon(document, "flowchart"));
  const hiddenLabel = document.createElement("span"); hiddenLabel.className = "wb-visually-hidden"; hiddenLabel.textContent = label; button.append(hiddenLabel);
  const insert = value => {
    const editor = getEditor?.(); if (!editor||disposed||!isActive())throw new Error('请先打开可编辑的 Markdown 正文，并等待加载完成');
    const text=mermaidFence(value);
    insertTextAtEditor(editor, text, memory, document);
    onInput();
  };
  const open = () => {
    if(disposed||!isActive())return;
    const dialogPrototype = document.defaultView?.HTMLDialogElement?.prototype; if (dialogPrototype && !dialogPrototype.close) dialogPrototype.close = function () {};
    const dialog = document.createElement("dialog"); dialog.className = "study-mermaid-editor-dialog"; dialog.setAttribute("aria-label", "插入 Mermaid 流程图");
    const form = document.createElement("form"); form.method = "dialog"; const heading = document.createElement("h3"); heading.textContent = "插入 Mermaid 流程图"; const hint = document.createElement("p"); hint.textContent = "输入 Mermaid 源码，或通过工具栏选择已保存的图表。插入仅修改草稿。"; const area = document.createElement("textarea"); area.rows = 9; area.spellcheck = false; area.value = "flowchart TD\n  A[开始] --> B{是否完成?}\n  B -->|是| C[结束]\n  B -->|否| A"; area.setAttribute("aria-label", "Mermaid 源码"); const actions = document.createElement("footer"); const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "取消"; const confirm = document.createElement("button"); confirm.type = "submit"; confirm.className = "primary"; confirm.textContent = "插入到正文"; actions.append(cancel, confirm); form.append(heading, hint, area, actions); dialog.append(form);document.body.append(dialog);dialogs.add(dialog);const close=()=>{dialogs.delete(dialog);dialog.remove();};cancel.addEventListener("click",close);form.addEventListener("submit",event=>{event.preventDefault();try{if(area.value.trim())insert(area.value);close();}catch(error){hint.textContent=error.message;}});dialog.addEventListener('cancel',close,{once:true});dialog.showModal?.();if(!dialog.open)dialog.setAttribute('open','');area.focus();
  };
  button.addEventListener('click',async()=>{
    if(disposed||!isActive()||choosing)return;
    choosing=true;button.setAttribute('aria-expanded','true');
    try {
      let choice;
      try {choice=await chooseWorkbenchAction({document,anchor:button,signal:controller.signal,items:[
        {id:'new',label:'插入新的 Mermaid 语句'},
        {id:'existing',label:'导入现有的 Mermaid 图'},
      ]});} finally {button.setAttribute('aria-expanded','false');}
      if(disposed||!isActive())return;
      if(choice==='new')open();
      else if(choice==='existing'){
        const chosen=await chooseMermaidDocument({document,owner:toolbar,signal:controller.signal,store});
        if(chosen&&!disposed&&isActive()){insert(chosen.source);onStatus('图表已加入草稿，请保存正文。');}
      }
    } catch(error){if(!disposed)onStatus(error.message);}
    finally {choosing=false;}
  });
  const receive=payload=>{mermaidSnapshot(payload);insert(payload.source);onStatus('图表已加入草稿，请保存正文。');};
  const target=dropTarget||getEditor?.(),releaseDrop=target?bindMermaidDrop(target,{receive,canReceive:()=>!disposed&&isActive(),onError:error=>onStatus(error.message)}):null;
  toolbar.append(button);return {button,receive,canReceive:()=>!disposed&&isActive(),dispose:()=>{disposed=true;controller.abort();memory.dispose();releaseDrop?.();for(const dialog of dialogs)dialog.remove();dialogs.clear();button.remove();}};
}

export function attachMarkdownToggle(toolbar, valueEl, getText) {
  let mode = "render";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "study-md-toggle";
  btn.textContent = "源码";
  btn.title = "在 Markdown 渲染与源码之间切换";
  btn.addEventListener("click", () => {
    mode = mode === "render" ? "source" : "render";
    btn.textContent = mode === "render" ? "源码" : "渲染";
    renderMarkdown(getText(), valueEl, { mode });
  });
  toolbar.append(btn);
  return { refresh: () => renderMarkdown(getText(), valueEl, { mode }) };
}
