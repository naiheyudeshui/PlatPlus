import DOMPurify from "/platform/web/vendor/purify.es.mjs";

export const MERMAID_LIMITS = Object.freeze({ source: 12000, nodes: 80, edges: 120 });
const mermaidNodePattern = /^([A-Za-z][\w-]*)(?:\(\((.*?)\)\)|\[\[(.*?)\]\]|\[(.*?)\]|\{(.*?)\}|\((.*?)\)|>(.*?)\))?$/;
function mermaidLabel(id, shape) {
  const match = mermaidNodePattern.exec(String(shape || id).trim());
  const label = String(match?.[2] ?? match?.[3] ?? match?.[4] ?? match?.[5] ?? match?.[6] ?? match?.[7] ?? id).trim().slice(0, 180);
  const kind = match?.[2] !== undefined ? "circle" : match?.[3] !== undefined ? "round" : match?.[5] !== undefined ? "diamond" : match?.[6] !== undefined ? "circle" : "rect";
  return { id, label, kind };
}
function mermaidEdgeStyle(operator) {
  const op = String(operator || "-->");
  return { dashed: op.includes("."), thick: op.startsWith("="), endpoint: op.endsWith("o") ? "circle" : op.endsWith("x") ? "cross" : "arrow" };
}
function parseMermaidFlow(source) {
  const lines = String(source).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("%%"));
  const first = lines.shift() || "";
  const direction = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(first)?.[1]?.toUpperCase() || "TD";
  if (!/^(?:flowchart|graph)\b/i.test(first)) return null;
  const nodes = new Map(), edges = [];
  const ensure = token => {
    const text = String(token).trim().replace(/[;,]$/, "");
    if (!text || /^(?:subgraph|end)$/i.test(text)) return null;
    const match = /^([A-Za-z][\w-]*)(.*)$/.exec(text);
    if (!match) return null;
    const item = mermaidLabel(match[1], match[1] + match[2]);
    const previous = nodes.get(item.id);
    nodes.set(item.id, previous ? { ...previous, label: item.label !== item.id ? item.label : previous.label, kind: item.kind !== "rect" ? item.kind : previous.kind } : item);
    return item.id;
  };
  const edgePattern = /\s*(-->|-.->|==>|---|--o|--x)\s*(?:\|([^|]*)\|\s*)?/g;
  for (const line of lines) {
    if (/^(?:subgraph|end)\b/i.test(line)) continue;
    const matches = [...line.matchAll(edgePattern)];
    if (!matches.length) { ensure(line); continue; }
    let from = ensure(line.slice(0, matches[0].index));
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const end = index + 1 < matches.length ? matches[index + 1].index : line.length;
      const to = ensure(line.slice(match.index + match[0].length, end));
      if (from && to) edges.push({ from, to, label: String(match[2] || "").trim().slice(0, 180), ...mermaidEdgeStyle(match[1]) });
      from = to;
    }
  }
  if (!nodes.size || nodes.size > MERMAID_LIMITS.nodes || edges.length > MERMAID_LIMITS.edges) return null;
  return { direction, nodes: [...nodes.values()], edges };
}
function parseMermaidSequence(source) {
  const lines = String(source).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("%%"));
  if (!/^sequenceDiagram\b/i.test(lines.shift() || "")) return null;
  const participants = [], labels = new Map(), messages = [], add = (value, label = "") => {
    const id = String(value).trim();
    if (id && !participants.includes(id)) participants.push(id);
    if (id && label.trim()) labels.set(id, label.trim().slice(0, 180));
    return id;
  };
  for (const line of lines) {
    const participant = /^(?:participant|actor)\s+([\w-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (participant) { add(participant[1], participant[2] || participant[1]); continue; }
    const message = /^([A-Za-z_][\w-]*?)\s*(-->>|->>|-->|-.->|==>|--x|-x|->|--)\s*([A-Za-z_][\w-]*?)(?:\s*:\s*(.*))?$/i.exec(line);
    if (message) messages.push({ from: add(message[1]), to: add(message[3]), label: String(message[4] || "").slice(0, 180), ...mermaidEdgeStyle(message[2]), dashed: message[2].startsWith("--") || message[2].includes(".") });
  }
  if (!participants.length || participants.length > MERMAID_LIMITS.nodes || messages.length > MERMAID_LIMITS.edges) return null;
  return { participants, labels, messages };
}
function svgNode(doc, tag, attrs = {}) { const value = doc.createElementNS("http://www.w3.org/2000/svg", tag); for (const [key, item] of Object.entries(attrs)) value.setAttribute(key, String(item)); return value; }
function appendSvgText(doc, parent, text, { x, y, width = 180, className = "study-mermaid-label", anchor = "middle" } = {}) {
  const value = String(text || "").trim() || " "; const limit = Math.max(8, Math.floor(width / 10));
  const lines = [];
  for (let index = 0; index < value.length; index += limit) lines.push(value.slice(index, index + limit));
  const label = svgNode(doc, "text", { x, y: y - ((lines.length - 1) * 7), "text-anchor": anchor, class: className });
  lines.forEach((line, index) => { const span = svgNode(doc, "tspan", { x, dy: index ? 15 : 0 }); span.textContent = line; label.append(span); });
  parent.append(label); return label;
}
export function renderMermaidSvg(doc, source) {
  if (String(source).length > MERMAID_LIMITS.source) return null;
  const sequence = parseMermaidSequence(source); const flow = sequence ? null : parseMermaidFlow(source); if (!sequence && !flow) return null;
  const svg = svgNode(doc, "svg", { class: "study-mermaid-svg", role: "img", "aria-label": "Mermaid diagram" });
  const markerPrefix = `study-mermaid-${Math.random().toString(36).slice(2, 9)}`;
  const defs = svgNode(doc, "defs");
  const addMarker = (name, path, fill = "currentColor") => { const marker = svgNode(doc, "marker", { id: `${markerPrefix}-${name}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" }); marker.append(svgNode(doc, "path", { d: path, fill })); defs.append(marker); return `url(#${markerPrefix}-${name})`; };
  const arrowMarker = addMarker("arrow", "M 0 0 L 10 5 L 0 10 z");
  const circleMarker = addMarker("circle", "M 5 1 A 4 4 0 1 0 5 9 A 4 4 0 1 0 5 1", "none");
  const crossMarker = addMarker("cross", "M 2 2 L 8 8 M 8 2 L 2 8", "none");
  svg.append(defs);
  const edgeMarker = edge => edge.endpoint === "circle" ? circleMarker : edge.endpoint === "cross" ? crossMarker : arrowMarker;
  const edgeClass = edge => `study-mermaid-edge${edge.dashed ? " is-dashed" : ""}${edge.thick ? " is-thick" : ""}`;
  const addEdgeLabel = (edge, x, y) => {
    if (!edge.label) return;
    const width = Math.max(30, Math.min(220, edge.label.length * 8 + 14));
    const bg = svgNode(doc, "rect", { x: x - width / 2, y: y - 14, width, height: 20, rx: 5, class: "study-mermaid-edge-label-bg" });
    svg.append(bg); appendSvgText(doc, svg, edge.label, { x, y, width: width - 8, className: "study-mermaid-edge-label" });
  };
  if (sequence) {
    const width = Math.max(460, sequence.participants.length * 170), height = Math.max(230, 155 + sequence.messages.length * 58); svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const x = id => 85 + sequence.participants.indexOf(id) * 170, top = 18, boxH = 36, lineTop = 70, lineBottom = height - 26;
    sequence.participants.forEach(id => {
      const label = sequence.labels.get(id) || id, group = svgNode(doc, "g");
      group.append(svgNode(doc, "rect", { x: x(id) - 64, y: top, width: 128, height: boxH, rx: 9, class: "study-mermaid-node" }));
      appendSvgText(doc, group, label, { x: x(id), y: top + 23, width: 116 });
      group.append(svgNode(doc, "line", { x1: x(id), y1: lineTop, x2: x(id), y2: lineBottom, class: "study-mermaid-lifeline" }));
      group.append(svgNode(doc, "rect", { x: x(id) - 64, y: lineBottom, width: 128, height: boxH, rx: 9, class: "study-mermaid-node" }));
      appendSvgText(doc, group, label, { x: x(id), y: lineBottom + 23, width: 116 }); svg.append(group);
    });
    sequence.messages.forEach((message, index) => {
      const y = lineTop + 28 + index * 58, line = svgNode(doc, "line", { x1: x(message.from), y1: y, x2: x(message.to), y2: y, class: edgeClass(message), "marker-end": edgeMarker(message) });
      svg.append(line); addEdgeLabel(message, (x(message.from) + x(message.to)) / 2, y - 7);
    });
    return svg;
  }
  const horizontal = flow.direction === "LR" || flow.direction === "RL", levels = new Map(flow.nodes.map(node => [node.id, 0]));
  for (let pass = 0; pass < flow.nodes.length; pass += 1) for (const edge of flow.edges) levels.set(edge.to, Math.max(levels.get(edge.to) || 0, (levels.get(edge.from) || 0) + 1));
  const columns = new Map(); for (const item of flow.nodes) { const level = levels.get(item.id) || 0; if (!columns.has(level)) columns.set(level, []); columns.get(level).push(item); }
  const nodeW = 180, nodeH = 58, colGap = 46, rowGap = 52, maxColumn = Math.max(...columns.values().map(items => items.length), 1), maxLevel = Math.max(...columns.keys(), 0);
  const width = horizontal ? (maxLevel + 1) * (nodeW + colGap) + colGap : maxColumn * (nodeW + colGap) + colGap;
  const height = horizontal ? maxColumn * (nodeH + rowGap) + rowGap : (maxLevel + 1) * (nodeH + rowGap) + rowGap;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const positions = new Map();
  for (const [level, items] of columns) items.forEach((item, index) => {
    let x = horizontal ? colGap + level * (nodeW + colGap) : colGap + index * (nodeW + colGap);
    let y = horizontal ? rowGap + index * (nodeH + rowGap) : rowGap + level * (nodeH + rowGap);
    if (flow.direction === "RL") x = width - x - nodeW;
    if (flow.direction === "BT") y = height - y - nodeH;
    positions.set(item.id, { x, y });
  });
  for (const edge of flow.edges) {
    const from = positions.get(edge.from), to = positions.get(edge.to); if (!from || !to) continue;
    const down = to.y >= from.y, right = to.x >= from.x;
    let path, labelX, labelY;
    if (horizontal) {
      const sx = right ? from.x + nodeW : from.x, tx = right ? to.x : to.x + nodeW, sy = from.y + nodeH / 2, ty = to.y + nodeH / 2, bend = (sx + tx) / 2;
      path = `M${sx} ${sy} C${bend} ${sy},${bend} ${ty},${tx} ${ty}`; labelX = bend; labelY = (sy + ty) / 2 - 5;
    } else {
      const sx = from.x + nodeW / 2, tx = to.x + nodeW / 2, sy = down ? from.y + nodeH : from.y, ty = down ? to.y : to.y + nodeH, bend = (sy + ty) / 2;
      path = `M${sx} ${sy} C${sx} ${bend},${tx} ${bend},${tx} ${ty}`; labelX = (sx + tx) / 2; labelY = bend - 5;
    }
    svg.append(svgNode(doc, "path", { d: path, class: edgeClass(edge), "marker-end": edgeMarker(edge) })); addEdgeLabel(edge, labelX, labelY);
  }
  for (const item of flow.nodes) {
    const pos = positions.get(item.id), group = svgNode(doc, "g");
    if (item.kind === "diamond") group.append(svgNode(doc, "polygon", { points: `${pos.x + nodeW / 2},${pos.y} ${pos.x + nodeW},${pos.y + nodeH / 2} ${pos.x + nodeW / 2},${pos.y + nodeH} ${pos.x},${pos.y + nodeH / 2}`, class: "study-mermaid-node" }));
    else if (item.kind === "circle") group.append(svgNode(doc, "ellipse", { cx: pos.x + nodeW / 2, cy: pos.y + nodeH / 2, rx: nodeW / 2, ry: nodeH / 2, class: "study-mermaid-node" }));
    else group.append(svgNode(doc, "rect", { x: pos.x, y: pos.y, width: nodeW, height: nodeH, rx: item.kind === "round" ? 18 : 10, class: "study-mermaid-node" }));
    appendSvgText(doc, group, item.label, { x: pos.x + nodeW / 2, y: pos.y + nodeH / 2 + 5, width: nodeW - 20 }); svg.append(group);
  }
  return svg;
}

// The local renderer above is intentionally synchronous so Markdown remains
// usable on a cold/offline WebView.  A pinned official Mermaid UMD build is
// loaded only after a Mermaid fence is seen, then upgrades the placeholder in
// place.  One shared promise prevents every diagram from injecting another
// script tag; failures leave the safe local SVG/source fallback intact.
let mermaidRuntimePromise = null;
const configuredRuntimes = new WeakMap();
let renderQueue = Promise.resolve();
const figureVersions = new WeakMap();
let mermaidRenderSerial = 0;
const MERMAID_RUNTIME_SOURCE = new URL("../vendor/mermaid.min.js", import.meta.url).href;
function mermaidRuntimeFrom(doc) {
  return doc?.defaultView?.mermaid || globalThis.mermaid || null;
}
function ensureMermaidRuntime(doc) {
  const existing = mermaidRuntimeFrom(doc);
  if (existing?.render) return Promise.resolve(existing);
  if (!doc?.createElement || doc.defaultView?.navigator?.userAgent?.includes("jsdom")) return Promise.reject(new Error("Mermaid runtime unavailable"));
  if (mermaidRuntimePromise) return mermaidRuntimePromise;
  mermaidRuntimePromise = new Promise((resolve, reject) => {
    const finish = () => {
      const runtime = mermaidRuntimeFrom(doc);
      if (!runtime?.render) reject(new Error("Mermaid runtime did not expose render"));
      else resolve(runtime);
    };
    let script = doc.querySelector("script[data-study-mermaid-runtime]");
    if (script) {
      script.addEventListener("load", finish, { once: true });
      script.addEventListener("error", () => reject(new Error("Mermaid runtime failed to load")), { once: true });
      if (mermaidRuntimeFrom(doc)?.render) finish();
      return;
    }
    script = doc.createElement("script");
    script.async = true; script.src = MERMAID_RUNTIME_SOURCE; script.dataset.studyMermaidRuntime = "true";
    script.addEventListener("load", finish, { once: true });
    script.addEventListener("error", () => reject(new Error("Mermaid runtime failed to load")), { once: true });
    (doc.head || doc.documentElement || doc.body)?.append(script);
  });
  return mermaidRuntimePromise;
}
function configureMermaidRuntime(runtime, doc) {
  if (typeof runtime?.initialize !== "function") return;
  const css=doc.defaultView?.getComputedStyle(doc.documentElement);
  const color=(key,fallback)=>{const raw=css?.getPropertyValue(key).trim();return /^#[0-9a-f]{3,8}$/i.test(raw||'')?raw:fallback;};
  const dark=doc.documentElement.dataset.theme!=='light';
  const text=color('--text',dark?'#e0f0e8':'#1e3932'),panel=color('--panel-raised',dark?'#1e3c33':'#ffffff'),accent=color('--accent',dark?'#7de38d':'#2d6a4f');
  const signature=JSON.stringify([text,panel,accent]);
  if(configuredRuntimes.get(runtime)===signature)return;
  runtime.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    // Mermaid 12 reads this globally for its shared node/label renderer.
    // SVG-only sanitization intentionally removes HTML foreignObject labels.
    htmlLabels: false,
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges", "htmlLabels"],
    theme: "base",
    themeVariables: {background:panel,primaryColor:panel,primaryTextColor:text,primaryBorderColor:accent,lineColor:accent,textColor:text,secondaryColor:panel,tertiaryColor:panel,mainBkg:panel,nodeBorder:accent,edgeLabelBackground:panel,actorBkg:panel,actorBorder:accent,actorTextColor:text,signalColor:accent,signalTextColor:text,labelBoxBkgColor:panel,labelTextColor:text,loopTextColor:text,noteBkgColor:panel,noteTextColor:text,noteBorderColor:accent},
    flowchart: { useMaxWidth: true, htmlLabels: false, curve: "basis" },
    sequence: { useMaxWidth: true, wrap: true, mirrorActors: false },
  });
  configuredRuntimes.set(runtime,signature);
}
export async function upgradeMermaidFigure(figure, source) {
  const doc = figure?.ownerDocument;
  const version = (figureVersions.get(figure) || 0) + 1;
  figureVersions.set(figure, version);
  const runtime = await ensureMermaidRuntime(doc);
  if (!figure?.isConnected && doc?.documentElement?.contains(figure) !== true) return;
  const id = `studyMermaidFull${++mermaidRenderSerial}`;
  let result;
  try {
    const task=renderQueue.catch(()=>{}).then(()=>{
      if(!figure.isConnected||figureVersions.get(figure)!==version)return null;
      configureMermaidRuntime(runtime,doc);
      return runtime.render(id,String(source||""));
    });
    renderQueue=task;result=await task;
  } finally {
    // A rejected render can leave Mermaid's temporary error container in body.
    // Remove only this render's container; the Markdown figure keeps its fallback.
    doc.getElementById(`d${id}`)?.remove();
  }
  if (!figure.isConnected || figureVersions.get(figure) !== version || !result) return;
  const markup = typeof result === "string" ? result : result?.svg;
  if (!markup) throw new Error("Mermaid returned empty SVG");
  const safe = DOMPurify.sanitize(markup, { USE_PROFILES: { svg: true, svgFilters: true } });
  const holder = doc.createElement("div"); holder.innerHTML = safe;
  const svg = holder.querySelector("svg");
  if (!svg) throw new Error("Mermaid returned invalid SVG");
  svg.classList.add("study-mermaid-svg", "study-mermaid-svg-full");
  // Mermaid sequence lifelines intentionally extend past its final viewBox.
  // The lightweight fallback permits overflow, but official diagrams must clip
  // to their own bounds rather than drawing across the following content.
  svg.style.overflow = 'hidden';
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Mermaid diagram");
  const current = figure.querySelector(".study-mermaid-svg, pre");
  if (current) current.replaceWith(svg); else figure.prepend(svg);
  figure.dataset.renderer = "mermaid-full";
  figure.querySelector("small")?.remove();
  if (!figure.querySelector("details")) {
    const details = doc.createElement("details"), summary = doc.createElement("summary"), sourcePre = doc.createElement("pre"), sourceCode = doc.createElement("code");
    summary.textContent = "查看 Mermaid 源码"; sourceCode.textContent = source; sourcePre.append(sourceCode); details.append(summary, sourcePre); figure.append(details);
  }
  result?.bindFunctions?.(figure);
}

/** Shared preview handle. Source is text, never an evaluated script or HTML. */
export function createMermaidPreview(root, { source = "", onError = () => {} } = {}) {
  const doc = root.ownerDocument;
  let disposed = false, current = null;
  const setSource = raw => {
    if (disposed) return Promise.resolve(false);
    if (current) figureVersions.set(current, (figureVersions.get(current) || 0) + 1);
    const figure = doc.createElement("figure");
    figure.className = "study-diagram study-diagram-mermaid";
    figure.dataset.diagram = "mermaid";
    const pre = doc.createElement("pre"), code = doc.createElement("code");
    code.textContent = String(raw); pre.append(code); figure.append(pre);
    const lite = renderMermaidSvg(doc, raw);
    if (lite) { pre.replaceWith(lite); figure.dataset.renderer = "mermaid-lite"; }
    current = figure; root.replaceChildren(figure);
    return upgradeMermaidFigure(figure, raw).then(() => !disposed && current === figure && figure.dataset.renderer === "mermaid-full").catch(error => {
      if (!disposed && current === figure) {
        const note = doc.createElement("small"); note.textContent = "Mermaid 暂未渲染，源码已保留。";
        figure.append(note); onError(error);
      }
      return false;
    });
  };
  const ready = setSource(source);
  return { setSource, ready, dispose() {
    disposed = true;
    if (current) figureVersions.set(current, (figureVersions.get(current) || 0) + 1);
    root.replaceChildren();
  } };
}
