import { assetContentUrl, createFileAssets } from "../fileAssets.mjs";
import { beginTransferDrag } from "../dragGesture.mjs";
import { createTransferEnvelope, serializeTransfer } from "../transferBus.mjs";

// A deliberately dependency-free preview surface.  Heavy office/document
// conversion belongs to a host capability; this first renderer only reads
// managed bytes and never evaluates HTML, scripts or SQL.
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]);
const EXTENSIONS = new Map([
  ["md", "markdown"], ["markdown", "markdown"], ["csv", "csv"], ["json", "json"], ["obj", "obj"],
  ["pdf", "pdf"], ["doc", "office"], ["docx", "office"], ["ppt", "office"], ["pptx", "office"],
  ["xls", "office"], ["xlsx", "office"], ["ods", "office"], ["odt", "office"],
]);
const text = (document, value, className) => {
  const node = document.createElement("span");
  node.textContent = value == null ? "" : String(value);
  if (className) node.className = className;
  return node;
};
const button = (document, label, className) => {
  const node = document.createElement("button"); node.type = "button"; node.textContent = label;
  if (className) node.className = className; return node;
};
const extension = (name) => String(name || "").split(".").pop().toLowerCase();
const formatFor = (meta) => {
  const mediaType = String(meta?.mediaType || "").toLowerCase();
  if (IMAGE_TYPES.has(mediaType)) return "image";
  if (mediaType === "application/pdf") return "pdf";
  return EXTENSIONS.get(extension(meta?.name)) || "text";
};
const safeAsset = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function csvRows(raw) {
  const rows = [], lines = String(raw || "").split(/\r?\n/).filter((line) => line.trim());
  for (const line of lines) {
    const cells = []; let value = "", quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"' && quoted && line[i + 1] === '"') { value += '"'; i += 1; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === "," && !quoted) { cells.push(value); value = ""; }
      else value += ch;
    }
    cells.push(value); rows.push(cells);
  }
  const width = Math.max(0, ...rows.map((row) => row.length));
  return rows.map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")]);
}

function parseObj(raw) {
  const vertices = [], faces = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/); if (!parts.length) continue;
    if (parts[0] === "v" && parts.length >= 4) {
      const point = parts.slice(1, 4).map(Number); if (point.every(Number.isFinite)) vertices.push(point);
    } else if (parts[0] === "f" && parts.length >= 4) {
      const indexes = parts.slice(1).map((part) => Number(part.split("/")[0])).filter(Number.isInteger).map((index) => index < 0 ? vertices.length + index : index - 1);
      for (let i = 1; i < indexes.length - 1; i += 1) faces.push([indexes[0], indexes[i], indexes[i + 1]]);
    }
  }
  return { vertices, faces };
}

function renderMarkdownPreview(document, root, raw) {
  root.replaceChildren();
  let code = false, codeBlock = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    if (line.trim().startsWith("```")) {
      if (code) { const pre = document.createElement("pre"); pre.textContent = codeBlock.join("\n"); root.append(pre); codeBlock = []; }
      code = !code; continue;
    }
    if (code) { codeBlock.push(line); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    const list = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    const node = document.createElement(heading ? `h${heading[1].length}` : list || ordered ? "li" : "p");
    node.textContent = heading ? heading[2] : list ? list[1] : ordered ? ordered[1] : line;
    if (line.trim()) root.append(node);
  }
  if (codeBlock.length) { const pre = document.createElement("pre"); pre.textContent = codeBlock.join("\n"); root.append(pre); }
}

function renderTable(document, root, rows) {
  root.replaceChildren(); if (!rows.length) return;
  const table = document.createElement("table"), head = document.createElement("thead"), body = document.createElement("tbody");
  const header = rows[0]; const tr = document.createElement("tr");
  for (const cell of header) { const th = document.createElement("th"); th.textContent = cell; tr.append(th); } head.append(tr);
  for (const row of rows.slice(1, 501)) { const item = document.createElement("tr"); for (const cell of row) { const td = document.createElement("td"); td.textContent = cell; item.append(td); } body.append(item); }
  table.append(head, body); root.append(table);
}

function renderObj(document, root, scene) {
  root.replaceChildren(); const canvas = document.createElement("canvas"); canvas.className = "wb-universal-obj"; canvas.width = 900; canvas.height = 560; root.append(canvas);
  const draw = () => { const ctx = canvas.getContext("2d"); if (!ctx) return; const { vertices, faces } = scene; ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = "#0b1220"; ctx.fillRect(0, 0, canvas.width, canvas.height); if (!vertices.length) return;
    const mins = [0, 1, 2].map((axis) => Math.min(...vertices.map((v) => v[axis] || 0))), maxs = [0, 1, 2].map((axis) => Math.max(...vertices.map((v) => v[axis] || 0)));
    const center = mins.map((value, axis) => (value + maxs[axis]) / 2), span = Math.max(1e-9, ...mins.map((value, axis) => maxs[axis] - value));
    const fit = Math.min(canvas.width, canvas.height) / span * .38, yaw = -.62, pitch = .48, cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const point = (v) => { const x = ((v[0] || 0) - center[0]) * cy - ((v[1] || 0) - center[1]) * sy; const y = ((v[0] || 0) - center[0]) * sy + ((v[1] || 0) - center[1]) * cy; const yy = y * cp - ((v[2] || 0) - center[2]) * sp; return [x * fit + canvas.width / 2, canvas.height / 2 - yy * fit]; };
    ctx.strokeStyle = "#82d9c1"; ctx.lineWidth = 1; for (const face of faces) { ctx.beginPath(); face.forEach((index, i) => { const v = vertices[index]; if (!v) return; const [x, y] = point(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke(); }
  }; draw();
}

function renderDownloadFallback(document, root, meta, message) {
  root.replaceChildren();
  const card = document.createElement("div"); card.className = "wb-universal-download-card";
  const note = text(document, message, "wb-universal-download-note");
  const link = document.createElement("a"); link.className = "primary"; link.href = assetContentUrl(meta.assetId);
  link.download = meta.name || "file"; link.textContent = "下载原文件";
  card.append(note, link); root.append(card);
}

function injectStyles(document) {
  const href = "/platform/web/components/universalVisualizerPanel.css";
  if (document.querySelector(`link[data-wb-universal-style="${href}"]`)) return null;
  const link = document.createElement("link"); link.rel = "stylesheet"; link.href = href;
  link.dataset.wbUniversalStyle = href; (document.head || document.documentElement).append(link); return link;
}

export function renderUniversalVisualizerPanel(panel, { transferBus, pluginId, instanceId, fileAssets = createFileAssets() } = {}) {
  const document = panel.ownerDocument, key = `${pluginId}::${instanceId}`, files = fileAssets;
  const controller = new AbortController();
  let disposed = false, current = null, rendering = 0;
  const style = injectStyles(document);
  panel.classList.add("wb-universal-visualizer");
  const status = text(document, "将文件拖到这里，或选择一个文件开始预览。", "wb-universal-status");
  const content = document.createElement("div"); content.className = "wb-universal-content";
  const title = document.createElement("h3"); title.textContent = "万用可视化";
  const input = document.createElement("input"); input.type = "file"; input.accept = ".md,.markdown,.csv,.json,.obj,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.ods,.odt,image/*"; input.hidden = true;
  const choose = button(document, "打开文件", "primary"); choose.addEventListener("click", () => input.click()); input.addEventListener("change", () => { const file = input.files?.[0]; input.value = ""; if (file) void upload(file); });
  const header = document.createElement("div"); header.className = "wb-universal-header"; header.append(title, choose);
  panel.replaceChildren(header, status, content, input);

  const show = (label, value) => { if (disposed) return; status.textContent = label; content.replaceChildren(value); };
  const renderAsset = async (reference) => {
    const generation = ++rendering;
    if (!safeAsset(reference?.assetId)) throw new Error("资源身份无效");
    const meta = await files.metadata(reference.assetId, {signal: controller.signal});
    if (disposed || generation !== rendering) return;
    const kind = formatFor(meta); current = { ...meta, kind };
    const drag = document.createElement("div"); drag.className = "wb-universal-current"; drag.draggable = true; drag.textContent = `${meta.name} · 拖动给其他插件`; drag.addEventListener("dragstart", (event) => beginTransferDrag(event, { type: "workbench.file/ref", label: meta.name, payload: serializeTransfer(createTransferEnvelope("workbench.file/ref", meta)) }));
    panel.querySelector(".wb-universal-current")?.remove(); header.after(drag);
    if (kind === "image") { const image = document.createElement("img"); image.src = assetContentUrl(meta.assetId); image.alt = meta.name; image.loading = "lazy"; show(`${meta.name} · 图片`, image); return; }
    if (kind === "pdf") {
      const frame = document.createElement("object"); frame.type = "application/pdf"; frame.data = assetContentUrl(meta.assetId); frame.className = "wb-universal-pdf";
      const fallback = document.createElement("a"); fallback.href = assetContentUrl(meta.assetId); fallback.download = meta.name || "document.pdf"; fallback.textContent = "下载 PDF"; frame.append(fallback);
      show(`${meta.name} · PDF`, frame); return;
    }
    if (kind === "office") { const view = document.createElement("div"); renderDownloadFallback(document, view, meta, "Office 文件已安全保存。当前可直接下载，后续可由宿主转换为可视化预览。"); show(`${meta.name} · 文档文件`, view); return; }
    const bytes = await files.readContent(meta.assetId, {signal: controller.signal});
    if (disposed || generation !== rendering) return;
    const raw = new TextDecoder().decode(bytes);
    if (kind === "markdown") { const article = document.createElement("article"); renderMarkdownPreview(document, article, raw); show(`${meta.name} · Markdown`, article); }
    else if (kind === "csv") { const table = document.createElement("div"); renderTable(document, table, csvRows(raw)); show(`${meta.name} · CSV`, table); }
    else if (kind === "json") { const pre = document.createElement("pre"); try { pre.textContent = JSON.stringify(JSON.parse(raw), null, 2); } catch { pre.textContent = raw; } show(`${meta.name} · JSON`, pre); }
    else if (kind === "obj") { const scene = parseObj(raw), view = document.createElement("div"); renderObj(document, view, scene); show(`${meta.name} · OBJ（${scene.vertices.length} 个顶点，${scene.faces.length} 个三角面）`, view); }
    else { const pre = document.createElement("pre"); pre.textContent = raw.slice(0, 500000); show(`${meta.name} · 文本`, pre); }
  };
  const upload = async (file) => {
    const options = {signal: controller.signal};
    try {
      status.textContent = `正在上传 ${file.name}…`;
      const state = await files.status(options);
      if (!state.ready && !state.initialized) await files.initialize(options);
      const result = await files.upload(file, options);
      await renderAsset(result.asset);
    } catch (error) {
      if (!disposed) status.textContent = `打开失败：${error.message}`;
    }
  };
  panel.addEventListener("dragover", (event) => { if ([...(event.dataTransfer?.items || [])].some((item) => item.kind === "file")) { event.preventDefault(); panel.classList.add("is-file-target"); } });
  panel.addEventListener("dragleave", () => panel.classList.remove("is-file-target")); panel.addEventListener("drop", (event) => { panel.classList.remove("is-file-target"); const file = event.dataTransfer?.files?.[0]; if (!file) return; event.preventDefault(); void upload(file); });
  const unregister = transferBus?.register(key, { offers: [{ type: "workbench.file/ref" }], accepts: [{ type: "workbench.file/ref" }, { type: "workbench.row/ref" }] }, {
    "workbench.file/ref": (payload) => renderAsset(payload),
    "workbench.row/ref": (payload) => { const pre = document.createElement("pre"); pre.textContent = JSON.stringify(payload.row, null, 2); show(`${payload.name} · 数据行`, pre); },
  });
  panel.refresh = async () => { if (current?.assetId) await renderAsset(current); };
  panel.dispose = () => {
    disposed = true; controller.abort(); unregister?.(); panel.classList.remove("wb-universal-visualizer"); panel.replaceChildren();
    if (style?.parentNode && !document.querySelector(".wb-universal-visualizer")) style.remove();
  };
  return panel;
}
