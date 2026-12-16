import { componentInventory } from "./componentInventory.mjs";
import { createWorkbenchComponent } from "./componentRuntime.mjs";

const labels = {
  zh: { title: "公共组件实验室", subtitle: "查看、试用并追踪工作台组件", catalog: "组件目录", preview: "实时试用", details: "契约与版本", try: "重新挂载", dispose: "销毁实例", ready: "实例已挂载", disposed: "实例已销毁", runtime: "宿主引用", bundled: "插件内置", native: "已统一", adapter: "兼容适配", pending: "待迁移", empty: "没有可用组件" },
  en: { title: "Component lab", subtitle: "Inspect, try and track workbench components", catalog: "Catalog", preview: "Live trial", details: "Contract & versions", try: "Mount again", dispose: "Dispose instance", ready: "Instance mounted", disposed: "Instance disposed", runtime: "Runtime", bundled: "Bundled", native: "Native", adapter: "Adapter", pending: "Pending", empty: "No components" },
};
const localeOf = context => String(typeof context.locale === "function" ? context.locale() : context.locale || "zh-CN").toLowerCase().startsWith("en") ? "en" : "zh";
const text = (context, key) => labels[localeOf(context)][key];
const demoCopy = {
  table: { zh: ["表格预览", "浏览一组模拟记录；不会读取真实表格。", "查看示例记录"], en: ["Table preview", "Browse simulated rows; no real table is read.", "View sample rows"] },
  metrics: { zh: ["指标卡片", "展示一个内存中的数字指标；不会查询数据库。", "刷新示例指标"], en: ["Metric card", "Shows an in-memory metric; no database query is made.", "Refresh sample metric"] },
  tree: { zh: ["树结构工具", "操作一个小型模拟树；不会改变知识树。", "展开示例节点"], en: ["Tree tool", "Operate a small simulated tree; no knowledge tree is changed.", "Expand sample node"] },
  drag: { zh: ["拖放反馈", "拖动这个示例按钮，查看组件如何反馈拖放状态。", "拖动示例按钮"], en: ["Drag feedback", "Drag the sample button to see the drop feedback.", "Drag sample button"] },
  default: { zh: ["交互按钮", "点击按钮触发一次模拟事件；不会保存任何内容。", "触发示例事件"], en: ["Interactive button", "Click to trigger a simulated event; nothing is saved.", "Trigger sample event"] },
};
const copyFor = (context, entry) => (demoCopy[entry.demo] || demoCopy.default)[localeOf(context)];
const cssByDocument = new WeakSet();
function installStyles(doc) { if (cssByDocument.has(doc)) return; const link = doc.createElement("link"); link.rel = "stylesheet"; link.href = new URL("./styles.css", import.meta.url).href; link.dataset.wbComponentLabStyle = "true"; doc.head.append(link); cssByDocument.add(doc); }
const node = (doc, tag, content, className) => { const el = doc.createElement(tag); if (content !== undefined && content !== null) el.textContent = content; if (className) el.className = className; return el; };

export function renderComponentLab(panel, context = {}) {
  panel.dispose?.(); const doc = panel.ownerDocument; installStyles(doc);
  let disposed = false, selected = componentInventory[0], handle = null, status = "";
  const root = node(doc, "section", null, "wb-component-lab"); root.dataset.componentLab = "true";
  const header = node(doc, "header"); const heading = node(doc, "div"); heading.append(node(doc, "h2", text(context, "title")), node(doc, "small", text(context, "subtitle"))); header.append(heading); root.append(header);
  const main = node(doc, "div", null, "wb-component-lab-main"), catalog = node(doc, "section", null, "wb-component-lab-panel"), preview = node(doc, "section", null, "wb-component-lab-panel wb-component-lab-preview"), details = node(doc, "section", null, "wb-component-lab-panel");
  catalog.append(node(doc, "h3", text(context, "catalog"))); const list = node(doc, "div", null, "wb-component-lab-list"); catalog.append(list); main.append(catalog, preview, details); root.append(main); panel.replaceChildren(root);
  const fixture = (entry, target) => {
    target.replaceChildren(); const copy = copyFor(context, entry); target.append(node(doc, "h4", copy[0], "wb-component-lab-demo-title"), node(doc, "p", copy[1], "wb-component-lab-demo-copy")); const toolbar = node(doc, "div", null, "wb-component-lab-toolbar");
    if (entry.demo === "table") { const table = node(doc, "table", null, "wb-component-lab-table"); table.innerHTML = "<thead><tr><th>字段</th><th>示例值</th></tr></thead><tbody><tr><td>title</td><td>组件试用数据</td></tr><tr><td>status</td><td>active</td></tr></tbody>"; target.append(table); }
    else if (entry.demo === "metrics") { target.append(node(doc, "strong", "42"), node(doc, "p", "fixture metric — 不读取真实数据库")); }
    else if (entry.demo === "tree") { target.append(node(doc, "strong", "知识根节点"), node(doc, "ul", null, "wb-component-lab-tree")); target.querySelector("ul").append(node(doc, "li", "子节点 A"), node(doc, "li", "子节点 B")); }
    else if (entry.demo === "drag") { const drag = node(doc, "button", "拖动此示例", "primary"); drag.draggable = true; toolbar.append(drag); target.append(toolbar); }
    else { const button = node(doc, "button", "点击试用", "primary"); button.addEventListener("click", () => { status = "fixture event: click"; render(); }); toolbar.append(button); target.append(toolbar); }
    target.append(node(doc, "p", "这是内存 fixture，不会修改业务数据", "wb-component-lab-status"));
  };
  const render = () => {
    if (disposed) return; list.replaceChildren();
    for (const entry of componentInventory) { const item = node(doc, "button", null, "wb-component-lab-item"); item.type = "button"; item.setAttribute("aria-selected", String(entry.id === selected.id)); item.append(node(doc, "strong", entry.id), node(doc, "small", `${entry.kind} · ${entry.entry}`)); item.addEventListener("click", () => { if (entry.id !== selected.id) { void handle?.dispose(); handle = null; } selected = entry; status = ""; render(); }); list.append(item); }
    preview.replaceChildren(node(doc, "h3", text(context, "preview"))); const selectedTitle = node(doc, "div", null, "wb-component-lab-selected"); selectedTitle.append(node(doc, "strong", selected.id), node(doc, "small", `${selected.kind} · ${copyFor(context, selected)[0]}`)); preview.append(selectedTitle); const demo = node(doc, "div", null, "wb-component-lab-demo"); preview.append(demo); fixture(selected, demo); const copy = copyFor(context, selected); const demoButton = demo.querySelector("button"); if (demoButton) demoButton.textContent = copy[2]; const demoStatus = demo.querySelector(".wb-component-lab-status"); if (demoStatus) demoStatus.textContent = localeOf(context) === "en" ? "Demo data only · never writes business data" : "仅使用演示数据 · 不会写入真实业务数据";
    const actions = node(doc, "div", null, "wb-component-lab-actions"); const mountButton = node(doc, "button", text(context, "try")); mountButton.addEventListener("click", async () => { await handle?.dispose(); handle = createWorkbenchComponent({ id: selected.id, version: selected.version, document: doc, mount: ({ root }) => { root.dataset.componentMounted = "true"; }, dispose: ({ root }) => { delete root.dataset.componentMounted; } }); await handle.mount(demo); status = text(context, "ready"); const statusNode = demo.querySelector(".wb-component-lab-status"); if (statusNode) statusNode.textContent = status; mountButton.disabled = true; }); const disposeButton = node(doc, "button", text(context, "dispose")); disposeButton.addEventListener("click", async () => { await handle?.dispose(); handle = null; status = text(context, "disposed"); render(); }); actions.append(mountButton, disposeButton); preview.append(actions); if (status) preview.append(node(doc, "p", status, "wb-component-lab-status"));
    details.replaceChildren(node(doc, "h3", text(context, "details"))); const dl = node(doc, "dl", null, "wb-component-lab-kv"); const rows = [["ID", selected.id], ["Version", selected.version], ["Kind", selected.kind], ["Source", selected.owner], ["Consumers", selected.consumers.join(", ")], ["Distribution", text(context, selected.distribution.mode)], ["Migration", text(context, selected.compatibility)], ["Entry", selected.entry], ["Capabilities", selected.capabilities.join(", ")]]; for (const [label, value] of rows) { dl.append(node(doc, "dt", label), node(doc, "dd", value)); } details.append(dl);
  };
  panel.classList.add("wb-component-lab"); panel.dispose = () => { if (disposed) return; disposed = true; void handle?.dispose(); panel.replaceChildren(); }; panel.refresh = () => { render(); }; render(); return { dispose: panel.dispose, refresh: panel.refresh };
}

export function mount(panel, context = {}) { return renderComponentLab(panel, context); }

