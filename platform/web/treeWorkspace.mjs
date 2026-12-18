import {bindSearchBox} from './components/search-box/index.mjs';
import {createToolbar} from './components/toolbar/index.mjs';
import {createRelations} from './components/relation-badge/index.mjs';
import { layoutRect, layoutScale, layoutViewport } from "./viewportGeometry.mjs";
import { treeClipboard, registerTreeSurface, treeSurfaceAt } from './treeTransfers.mjs';
import { createDragFeedback } from './components/dragFeedback.mjs';
import { createResponsiveActionGroup } from './components/responsiveActionGroup.mjs';
import { createDocumentTab, createWorkspaceModeCapsule } from './components/documentWorkspace.mjs';
import { createUiIcon } from './icons.mjs?v=20261204-radial89';
import { measureNodeDraft } from './treeNodeGeometry.mjs?v=20261204-radial89';
let treeWorkspaceSequence = 0;

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") node.type = "button";
  return node;
}

// Editors opened from the node actions are named after the action: a new
// topic has no title yet, so neither its tab nor its empty title may borrow
// the name of the node the action started from. Existing nodes keep their
// own title in the tab.
const TREE_EDIT_COPY = {
  zh: {
    child: { action: "新增子主题" },
    sibling: { action: "新增同级主题" },
    content: { action: "编辑内容", tab: "编辑节点内容", placeholder: "标题", empty: "未填写标题" },
  },
  en: {
    child: { action: "Add child topic" },
    sibling: { action: "Add sibling topic" },
    content: { action: "Edit content", tab: "Edit node content", placeholder: "Title", empty: "Untitled" },
  },
};

export function treeEditCopy(operation, { node = null, doc = globalThis.document } = {}) {
  const locale = String(doc?.documentElement?.lang || "").toLowerCase().startsWith("en") ? "en" : "zh";
  const adding = operation === "child" || operation === "sibling";
  const copy = TREE_EDIT_COPY[locale][adding ? operation : "content"];
  if (adding) return { action: copy.action, tabTitle: copy.action, titlePlaceholder: copy.action, emptyTitle: copy.action };
  return { action: copy.action, tabTitle: String(node?.title ?? "").trim() || copy.tab, titlePlaceholder: copy.placeholder, emptyTitle: copy.empty };
}

export function indexTree(roots) {
  const nodes = new Map();
  const pending = [...roots].reverse().map((node) => ({ node, parent: null, depth: 1 }));
  while (pending.length) {
    const { node, parent, depth } = pending.pop();
    const id = String(node.id);
    if (nodes.has(id) || depth > 256 || nodes.size >= 5000) throw new Error("树存在重复节点、环或超出 5000 节点/256 层限制");
    nodes.set(id, { ...node, id, parent_id: parent, depth });
    for (const child of [...(node.children || [])].reverse()) pending.push({ node: child, parent: id, depth: depth + 1 });
  }
  return nodes;
}

export function filterTree(roots, selectedIds) {
  const index = indexTree(roots);
  const keep = new Set();
  for (const key of selectedIds) {
    let node = index.get(String(key));
    while (node && !keep.has(node.id)) {
      keep.add(node.id); node = index.get(node.parent_id);
    }
  }
  const copies = new Map([...index].filter(([key]) => keep.has(key)).map(([key, node]) => [key, { ...node, children: [] }]));
  const result = [];
  for (const node of copies.values()) (copies.get(node.parent_id)?.children || result).push(node);
  return { roots: result, addedAncestors: keep.size - new Set(selectedIds.map(String)).size };
}

export function createTreeWorkspace(root, { roots, detailFields = [], searchText, minScale = 0, externalMode = false, externalSearch = false, actionsHost, renderMarkdown, onSelect, onOpenNode, toolbarActions = [], loadRelations, decorateNode, renderOutlineDetail, onBack, onRefresh, showRefresh = true, onEdit, onInlineEdit, onMove, onReorder, onDelete, onCopy, onPaste, onExportArticle, onUndo, onRedo, canUndo = false, canRedo = false, initialRoot = "", initialMode = "graph", initialState = null, title = "" }) {
  const index = indexTree(roots);
  const workspaceId = ++treeWorkspaceSequence;
  let focus = initialRoot && index.has(String(initialRoot)) ? String(initialRoot) : "";
  let mode = initialMode === "outline" ? "outline" : "graph";
  let zoom = initialState?.zoom || 1;
  let fitAll = initialState?.fitAll ?? false;
  let outlineScrollTop = Math.max(0, Number(initialState?.outlineScrollTop) || 0);
  let outlineRestoreFrame = null;
  let disposed = false;
  let graphScrollLeft = 0, graphScrollTop = 0;
  let selectedId = index.has(initialState?.selectedId) ? initialState.selectedId : null;
  let pointerDrag = null;
  let suppressClick = false;
  const clipboard = treeClipboard(root.ownerDocument);
  let transferBusy = false, copyFeedback = null, externalTarget = null;
  const clearExternal = () => {
    externalTarget?.element.classList.remove('is-tree-copy-target', 'is-tree-copy-rejected');
    externalTarget = null;
    copyFeedback?.dispose({ animate: false }); copyFeedback = null;
  };
  const activePointers = new Map();
  const collapsed = new Set(initialState?.collapsed || []);
  const expandedContent = new Set(initialState?.expandedContent || []);
  const graphNodeAt = (clientX, clientY) => {
    const candidates = document.elementsFromPoint?.(clientX, clientY) || [document.elementFromPoint?.(clientX, clientY)].filter(Boolean);
    for (const candidate of candidates) {
      const node = candidate.closest?.(".wb-tree-graph-node");
      if (node && browser.contains(node) && !node.classList.contains('wb-tree-drag-ghost')) return node;
    }
    return null;
  };
  const clearDropPreview = () => {
    canvas.querySelectorAll(".wb-tree-drop-guide").forEach((element) => element.remove());
    canvas.querySelectorAll(".is-drop-target,.is-drop-parent,.is-invalid-drop-target,.is-drop-before,.is-drop-after").forEach((element) => element.classList.remove("is-drop-target", "is-drop-parent", "is-invalid-drop-target", "is-drop-before", "is-drop-after"));
    canvas.querySelectorAll(".wb-tree-drop-shift").forEach((element) => {
      element.setAttribute("transform", element.dataset.dropTransform || element.getAttribute("transform") || "");
      delete element.dataset.dropTransform;
      element.classList.remove("wb-tree-drop-shift");
    });
  };
  const shiftDropNode = (element, deltaY) => {
    if (!element) return;
    const original = element.dataset.dropTransform || element.getAttribute("transform") || "";
    element.dataset.dropTransform = original;
    const match = original.match(/^translate\(([-+.\deE]+),([-+.\deE]+)\)$/);
    if (!match) return;
    element.setAttribute("transform", `translate(${match[1]},${Number(match[2]) + deltaY})`);
    element.classList.add("wb-tree-drop-shift");
  };
  const previewSiblingInsertion = (sourceId, targetId, placement) => {
    const target = [...canvas.querySelectorAll(".wb-tree-graph-node")].find((element) => element.dataset.nodeId === String(targetId));
    if (!target) return;
    target.classList.add(placement === "before" ? "is-drop-before" : "is-drop-after");
    const parentId = index.get(String(targetId))?.parent_id ?? null;
    const siblings = [...canvas.querySelectorAll(".wb-tree-graph-node")].filter((element) => {
      const id = String(element.dataset.nodeId);
      return id !== String(sourceId) && (index.get(id)?.parent_id ?? null) === parentId;
    });
    const targetIndex = siblings.indexOf(target);
    const gap = 16;
    if (placement === "before") {
      shiftDropNode(target, gap);
      shiftDropNode(siblings[targetIndex - 1], -gap);
    } else {
      shiftDropNode(target, -gap);
      shiftDropNode(siblings[targetIndex + 1], gap);
    }
  };
  const siblingGapAt = (sourceId, x, y) => {
    if (!onReorder) return null;
    const parentId = index.get(String(sourceId))?.parent_id ?? null;
    const siblings = [...canvas.querySelectorAll(".wb-tree-graph-node")]
      .filter((element) => !element.classList.contains("wb-tree-drag-ghost") && element.dataset.nodeId !== String(sourceId)
        && (index.get(element.dataset.nodeId)?.parent_id ?? null) === parentId)
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && x >= rect.left - 24 && x <= rect.right + 24)
      .sort((a, b) => a.rect.top - b.rect.top);
    for (let i = 0; i < siblings.length; i++) {
      const { element, rect } = siblings[i];
      // Finite end zones prevent empty canvas far away from reordering cards.
      if (i === 0 && y >= rect.top - 64 && y < rect.top) return { element, placement: "before" };
      const next = siblings[i + 1];
      if (next && y > rect.bottom && y < next.rect.top) {
        return y < (rect.bottom + next.rect.top) / 2
          ? { element, placement: "after" } : { element: next.element, placement: "before" };
      }
      if (!next && y > rect.bottom && y <= rect.bottom + 64) return { element, placement: "after" };
    }
    return null;
  };
  const isDescendant = (sourceId, targetId) => {
    let current = index.get(String(targetId));
    while (current?.parent_id) {
      if (String(current.parent_id) === String(sourceId)) return true;
      current = index.get(String(current.parent_id));
    }
    return false;
  };
  let pan = { x: initialState?.pan?.x || 0, y: initialState?.pan?.y || 0 };
  let dragGhost = null;
  const contentFields = (node) => (node.details || detailFields).filter((field,i) => String(node.data?.[field.column] ?? "").trim() || (onInlineEdit&&i===0));
  const contentHeights=new Map();let renderedBodies=new Map(),lastScale=initialState?.scale||1,scaleLocked=Boolean(initialState?.scale);
  const contentHeight = (node) => {
    if(contentHeights.has(node.id))return contentHeights.get(node.id);
    const length = contentFields(node).reduce((total, field) => total + String(node.data?.[field.column] ?? "").length, 0);
    return Math.min(420, Math.max(220, 132 + Math.ceil(length / 42) * 22));
  };
  const inlineBodies=new Map();
  let lastNodeTap=null;
  const rememberTap=(node,event)=>{lastNodeTap={id:node.id,x:event.clientX,y:event.clientY,at:Date.now()};};
  const repeatTapThroughMenu=event=>{
    if(!onInlineEdit||!nodeMenu?.contains(event.target)||!lastNodeTap||Date.now()-lastNodeTap.at>400||Math.hypot(event.clientX-lastNodeTap.x,event.clientY-lastNodeTap.y)>8)return;
    const id=lastNodeTap.id;lastNodeTap=null;event.preventDefault();event.stopImmediatePropagation();closeNodeMenu();void startInline(id,'title');
  };
  root.ownerDocument.addEventListener('pointerdown',repeatTapThroughMenu,true);
  const protectDraft=action=>action&&((...args)=>{
    const body=[...inlineBodies.values()].find(body=>body.wbCellEditor?.active);
    if(body){status.textContent='请先保存或取消节点正文编辑，再离开、刷新或修改树。';body.wbCellEditor.focus();return;}
    return action(...args);
  });
  onBack=protectDraft(onBack);onRefresh=protectDraft(onRefresh);onEdit=protectDraft(onEdit);
  onInlineEdit=protectDraft(onInlineEdit);onMove=protectDraft(onMove);onReorder=protectDraft(onReorder);
  onDelete=protectDraft(onDelete);onPaste=protectDraft(onPaste);onUndo=protectDraft(onUndo);onRedo=protectDraft(onRedo);
  const contentBody = (node) => {
    if(renderedBodies.has(node.id))return renderedBodies.get(node.id);
    const retained=inlineBodies.get(node.id);
    if(retained?.wbCellEditor?.active)return retained;
    const body = make("div", null, "wb-tree-inline-content");
    renderedBodies.set(node.id,body);
    inlineBodies.set(node.id,body);
    // Safari/iPad requires an explicit XHTML namespace for HTML placed inside
    // an SVG foreignObject. Without it, table layout can escape the node's
    // coordinate system and appear at the SVG/page origin.
    body.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
    const fields = contentFields(node);
    for (const field of fields) {
      const section = make("section");
      const value = String(node.data?.[field.column] ?? "");
      if (fields.length > 1) section.append(make("h4", field.label || field.column));
      const rendered = make("div");
      if (field.format === "markdown" && renderMarkdown) renderMarkdown(value, rendered);
      else { rendered.textContent = value; rendered.className = "wb-tree-plain"; }
      highlightFindHits(rendered, findQuery());
      section.append(rendered); body.append(section);
    }
    if(onInlineEdit){
      const tools=make('div',null,'wb-tree-inline-edit-tools'),edit=make('button');edit.title='进入完整编辑页';edit.setAttribute('aria-label',edit.title);edit.append(createUiIcon(root.ownerDocument,'expand-edit'));
      edit.addEventListener('click',()=>{selectedId=node.id;void requestEdit('content');});
      tools.append(edit);body.append(tools);
    }
    body.addEventListener("click", (event) => {event.stopPropagation();if(!body.wbCellEditor?.active&&!event.target.closest('button,a')&&!holdsContentSelection())selectNode(node.id);});
    body.addEventListener("keydown", (event) => event.stopPropagation());
    return body;
  };
  const toggleContent = (node) => {
    if (!contentFields(node).length || expandedContent.has(node.id)) expandedContent.delete(node.id); else expandedContent.add(node.id);
    draw();
  };
  const startInline=async (id,field='body')=>{
    const node=index.get(String(id));if(!node||!onInlineEdit)return;
    const retained=inlineBodies.get(node.id);if(retained?.wbCellEditor?.active){retained.wbCellEditor.setField?.(field);return;}
    selectedId=node.id;expandedContent.add(node.id);closeNodeMenu();draw();
    try{await onInlineEdit(node,inlineBodies.get(node.id),{field});}catch(error){status.textContent=error.message;}
  };
  const browser = make("section", null, "wb-tree-browser");
  const header = make("header", null, "wb-tree-header");
  const workspaceTitle = String(title || "").trim();
  // The active plan is presented as a browser-like document tab. It remains
  // separate from the operation toolbar so the title never consumes tool
  // space on narrow panes and can be closed without touching tree state.
  const documentTab = workspaceTitle ? createDocumentTab(root.ownerDocument, {
    title: workspaceTitle, label: "树图", icon: "library", onClose: () => onBack?.(),
  }) : null;
  if (documentTab) {
    documentTab.element.classList.add("wb-tree-context-title");
    header.append(documentTab.element);
  }
  const toolbar = createToolbar(root.ownerDocument,{label:'树图工具栏'});
  const [navigation, tools, modes] = toolbar.children;
  const relations = loadRelations && createRelations(root.ownerDocument, {
    keys:[...index.keys()],load:loadRelations,redraw:()=>draw(), initial:initialState?.relations
  });
  tools.append(...toolbarActions);
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "树图操作");
  const tip = make("div", null, "wb-tree-tip");
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  let tipTimer = 0;
  const hideTip = () => { clearTimeout(tipTimer); tip.hidden = true; };
  const showTip = (anchor) => {
    const label = anchor.getAttribute("aria-label") || "";
    if (!label) return;
    tip.textContent = label;
    tip.hidden = false;
    const rect = layoutRect(anchor);
    const viewport = layoutViewport(tip);
    const width = tip.offsetWidth || 80;
    const left = Math.min(viewport.width - width - 8, Math.max(8, rect.left + rect.width / 2 - width / 2));
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.min(viewport.height - 36, rect.bottom + 6)}px`;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(hideTip, 1600);
  };
  const iconSvg = (markup) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${markup}</svg>`;
  const iconButton = (label, markup) => {
    const button = make("button", null, "wb-tree-icon-button");
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = iconSvg(markup);
    button.addEventListener("pointerenter", (event) => { if (event.pointerType !== "touch") showTip(button); });
    button.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hideTip(); });
    button.addEventListener("focus", () => showTip(button));
    button.addEventListener("blur", hideTip);
    button.addEventListener("pointerdown", (event) => { if (event.pointerType === "touch") showTip(button); });
    return button;
  };
  const findButton = iconButton("查找", `<circle cx="11" cy="11" r="6"/><path d="M20 20l-3.5-3.5"/>`);
  const back = iconButton("返回方案", `<path d="M19 12H6"/><path d="M11 7l-5 5 5 5"/>`);
  const refresh = iconButton("刷新", `<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v6h-6"/>`);
  const modeCapsule = createWorkspaceModeCapsule(root.ownerDocument, {
    label: "树图与大纲", active: mode,
    items: [{ id: "graph", label: "切换到树图", icon: "tree", includeText: false }, { id: "outline", label: "切换到大纲", icon: "review", includeText: false }],
    onChange: next => setMode(next),
  });
  const viewSwitch = modeCapsule.element;
  viewSwitch.classList.add("wb-tree-view-switch");
  const [graphView, outlineView] = [...viewSwitch.querySelectorAll("button")];
  const restore = iconButton("恢复全图", `<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>`);
  const exportArticle = iconButton("导出 Markdown 文章", '<path d="M14 2H6v20h12V6zM14 2v5h5M12 10v8m-3-3 3 3 3-3"/>');
  exportArticle.disabled = index.size === 0;
  exportArticle.addEventListener('click', async () => {
    if (!onExportArticle || exportArticle.disabled || disposed) return;
    exportArticle.disabled = true;
    status.textContent = '正在整理当前树图与附件…';
    try {
      const result = await onExportArticle({ rootIds: focus ? [focus] : roots.map(node => String(node.id)), nodeIds: [...index.keys()] });
      if (!disposed) status.textContent = result?.downloaded === false ? '' : '文章 ZIP 下载已启动，解压后打开 Markdown 文件';
    } catch (error) { if (!disposed) status.textContent = `导出失败：${error.message}`; }
    finally { if (!disposed) exportArticle.disabled = index.size === 0; }
  });
  if (onExportArticle) tools.append(exportArticle);
  let editPending = false;
  const requestEdit = async (operation) => {
    const inline=inlineBodies.get(selectedId)?.wbCellEditor;
    if(operation==='content'&&inline?.active){inline.expand();return;}
    if (!onEdit || !selectedId || editPending) return;
    editPending = true;
    try { await onEdit(operation, index.get(selectedId)); }
    catch (error) { status.textContent = `编辑失败：${error.message}`; }
    finally { editPending = false; }
  };
  const fit = iconButton("适应画布", `<path d="M9 4H5v4"/><path d="M15 4h4v4"/><path d="M9 20H5v-4"/><path d="M15 20h4v-4"/><path d="M8 12h8"/>`);
  const zoomIn = iconButton("放大", `<path d="M12 6v12"/><path d="M6 12h12"/>`);
  const zoomOut = iconButton("缩小", `<path d="M6 12h12"/>`);
  const undoButton = iconButton("撤销 Ctrl+Z", '<path d="M9 5 4 10l5 5"/><path d="M4 10h9a6 6 0 0 1 6 6v3"/>');
  const redoButton = iconButton("重做 Ctrl+Y", '<path d="m15 5 5 5-5 5"/><path d="M20 10h-9a6 6 0 0 0-6 6v3"/>');
  undoButton.disabled = !canUndo; redoButton.disabled = !canRedo;
  const runHistory = async (callback) => {
    if (!callback || undoButton.dataset.busy) return;
    undoButton.dataset.busy = "true"; undoButton.disabled = redoButton.disabled = true; historyGroup.sync();
    try { await callback(); } catch (error) { status.textContent = error.message; }
    finally { delete undoButton.dataset.busy; undoButton.disabled = !canUndo; redoButton.disabled = !canRedo; historyGroup.sync(); }
  };
  undoButton.addEventListener("click", () => void runHistory(onUndo));
  redoButton.addEventListener("click", () => void runHistory(onRedo));
  const groupError = error => { status.textContent = error.message; };
  const historyGroup = createResponsiveActionGroup({ document: root.ownerDocument, label: '编辑历史',
    trigger: iconButton('撤销与重做', '<path d="M9 5 4 10l5 5M4 10h9a6 6 0 0 1 6 6v3"/><path d="m17 3 3 3-3 3"/>'),
    actions: [{id:'undo',label:'撤销',button:undoButton},{id:'redo',label:'重做',button:redoButton}], onError: groupError });
  if (onUndo || onRedo) tools.append(historyGroup.element);
  const collapseAll = iconButton('全部折叠', '<path d="m5 5 7 5 7-5M5 19l7-5 7 5M5 12h14"/>');
  const expandNext = iconButton('展开下一层', '<path d="M5 4h14M12 5v10m-4-4 4 4 4-4M5 20h14"/>');
  const expandAll = iconButton('全部展开', '<path d="m5 9 7-5 7 5M5 15l7 5 7-5M5 12h14"/>');
  const expansionGroup = createResponsiveActionGroup({ document: root.ownerDocument, label:'树图展开控制',
    trigger:iconButton('树图展开选项','<path d="M12 3v5M5 12V8h14v4M5 17v4m-3-2h6M16 19h6"/><rect x="9" y="2" width="6" height="4" rx="1"/>'),
    actions:[{id:'collapse-all',label:'全部折叠',button:collapseAll},{id:'expand-next',label:'展开下一层',button:expandNext},{id:'expand-all',label:'全部展开',button:expandAll}], onError:groupError });
  tools.append(expansionGroup.element);
  const copyNode = async (node) => {
    if (!onCopy || !node || disposed) return;
    const envelope = await onCopy(node);
    if (envelope) clipboard.set(envelope);
    if (!disposed) status.textContent = `已复制“${node.title}”及其子节点，可在另一树图粘贴`;
    return envelope;
  };
  const pasteNode = async (envelope = clipboard.value, parentId = null) => {
    if (!onPaste || !envelope || disposed || transferBusy) throw new Error('目标树暂时不能接收，请稍后重试');
    transferBusy = true; syncPasteButton();
    try { return await onPaste(envelope, parentId); }
    finally { transferBusy = false; if (!disposed) syncPasteButton(); }
  };
  const pasteButton = iconButton('粘贴为独立根', '<rect x="8" y="4" width="8" height="4" rx="1"/><path d="M8 6H5v15h14V6h-3M12 11v6m-3-3h6"/>');
  const syncPasteButton = () => { pasteButton.disabled = !onPaste || !clipboard.value || transferBusy; };
  const unsubscribeClipboard = clipboard.subscribe(syncPasteButton);
  syncPasteButton();
  if (onPaste) tools.append(pasteButton);
  pasteButton.addEventListener('click', () => { void pasteNode().catch(error => { status.textContent = `粘贴失败：${error.message}`; }); });
  const unregisterSurface = registerTreeSurface(browser, { canPaste: () => !disposed && !browser.hidden && !transferBusy && Boolean(onPaste), paste: pasteNode });
  tools.append(restore, ...(externalSearch ? [] : [findButton]), ...(showRefresh ? [refresh] : []));
  browser.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.repeat
        || event.target.closest?.("input,textarea,select,[contenteditable]")) return;
    const key = event.key.toLowerCase();
    if (key === 'c' || key === 'v') {
      if (root.ownerDocument.getSelection?.()?.toString()) return;
      const action = key === 'c' && onCopy && selectedId ? () => copyNode(index.get(selectedId))
        : key === 'v' && onPaste && clipboard.value ? () => pasteNode(clipboard.value, selectedId || null) : null;
      if (action) { event.preventDefault(); event.stopPropagation(); Promise.resolve().then(action).catch(error => { status.textContent = error.message; }); }
      return;
    }
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    if (key === "y" || event.shiftKey) { if (canRedo) void runHistory(onRedo); }
    else if (canUndo) void runHistory(onUndo);
  });
  if (onBack) navigation.prepend(back);
  if (!externalMode) modes.append(viewSwitch);
  if (relations) tools.append(relations.button);
  if (actionsHost && externalMode && externalSearch && !onBack) {
    actionsHost.replaceChildren(...tools.childNodes);
  } else header.append(toolbar);
  if (relations) header.append(relations.panel);
  const status = make("p", null, "action-hint wb-tree-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  let statusTimer = 0;
  const StatusObserver = root.ownerDocument.defaultView?.MutationObserver;
  const statusObserver = StatusObserver ? new StatusObserver(() => {
    clearTimeout(statusTimer);
    const message = status.textContent;
    // Errors remain available for reading and retrying; routine feedback fades
    // without reserving a row or changing the camera's available height.
    if (/^(已复制|子树已复制|正在|松开后|节点移动完成)/.test(message)) {
      statusTimer = setTimeout(() => { if (!disposed && status.textContent === message) status.textContent = ""; }, 5500);
    }
  }) : null;
  statusObserver?.observe(status, { childList: true, characterData: true, subtree: true });
  const findPanel = make("div", null, "wb-tree-find-panel"); findPanel.hidden = !initialState?.findOpen;
  const positionFindPanel = () => {
    findPanel.style.top = `${header.offsetHeight + 4}px`;
  };
  const findInput = make("input"); findInput.type = "search"; findInput.placeholder = "查找标题或节点内容"; findInput.setAttribute("aria-label", "查找标题或节点内容");
  findInput.value = initialState?.findQuery || "";
  const findCount = make("span", "0 / 0", "wb-tree-find-count");
  const findPrevious = iconButton("上一个匹配", '<path d="m6 15 6-6 6 6"/>');
  const findNext = iconButton("下一个匹配", '<path d="m6 9 6 6 6-6"/>');
  const findSubmit = iconButton("执行搜索", '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>');
  const findClose = make("button", "关闭");
  findPanel.append(findInput, findSubmit, findCount, findPrevious, findNext, findClose);
  const canvas = make("div", null, "wb-tree-canvas"); canvas.tabIndex = 0;
  canvas.dataset.helpPage = "graph";
  canvas.setAttribute("aria-label", "树状图，拖动画布或使用缩放按钮");
  const viewport = make("div", null, "wb-tree-viewport");
  const canvasControls = make("div", null, "wb-tree-canvas-controls");
  canvasControls.setAttribute("role", "group");
  canvasControls.setAttribute("aria-label", "画布缩放");
  canvasControls.append(zoomOut, zoomIn, fit);
  viewport.append(canvas, canvasControls);
  const list = make("div", null, "wb-tree-outline"); list.hidden = true;
  list.dataset.helpPage = "outline";
  browser.append(header, status, findPanel, viewport, list, tip);
  const detail = make("section", null, "wb-tree-detail"); detail.hidden = true;
  detail.dataset.helpPage = "node-detail";
  root.replaceChildren(browser, detail);
  const visibleRoots = () => focus ? [index.get(focus)] : roots;
  const currentBranchState = () => {
    const scope = indexTree(visibleRoots()), shown = new Set();
    for (const [id, node] of scope) if (!node.parent_id || (shown.has(node.parent_id) && !collapsed.has(node.parent_id))) shown.add(id);
    return { scope, frontier: [...scope.values()].filter(node => shown.has(node.id) && node.children?.length && collapsed.has(node.id)) };
  };
  collapseAll.addEventListener('click', () => {
    if (minScale) { pan = {x:0,y:0}; zoom = 1; fitAll = false; }
    for (const [id, node] of currentBranchState().scope) {
      if (node.children?.length) collapsed.add(id);
      expandedContent.delete(id);
    }
    draw();
  });
  expandNext.addEventListener('click', () => {
    for (const node of currentBranchState().frontier) {
      collapsed.delete(node.id);
      const pending = [...(node.children || [])];
      while (pending.length) {
        const child = pending.pop();
        if (child.children?.length) collapsed.add(String(child.id));
        pending.push(...(child.children || []));
      }
    }
    draw();
  });
  expandAll.addEventListener('click', () => {
    for (const id of currentBranchState().scope.keys()) collapsed.delete(id);
    draw();
  });
  const svgNode = (tag, attributes = {}) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    return element;
  };
  const showDetail = (id) => {
    const node = index.get(String(id));
    if (!node) return;
    selectedId = node.id;
    const detailHeader = make("header", null, "wb-tree-header");
    const returnButton = make("button", "返回树页面");
    const setRoot = make("button", "以此节点为根", "primary");
    const detailActions = make("div", null, "wb-config-actions"); detailActions.append(returnButton, setRoot);
    detailHeader.append(make("h3", node.title), detailActions);
    detail.replaceChildren(detailHeader, make("p", `节点 ${node.id} · ${node.children?.length || 0} 个子节点`, "action-hint"));
    returnButton.addEventListener("click", () => { browser.hidden = false; detail.hidden = true; resize(); });
    setRoot.addEventListener("click", () => {
      focus = node.id;
      // Changing the root can change the graph dimensions dramatically. Reset
      // the viewport so the newly selected subtree is immediately visible.
      zoom = 1;
      pan = { x: 0, y: 0 };
      browser.hidden = false;
      detail.hidden = true;
      draw();
      // `hidden` changes are laid out asynchronously. The first draw can
      // therefore see a zero-sized canvas; resize again after two frames so
      // the new root is fitted without requiring a manual toolbar click.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (focus !== node.id || browser.hidden) return;
        zoom = 1;
        pan = { x: 0, y: 0 };
        resize();
      }));
    });
    const fields = node.details || detailFields;
    for (const field of fields) {
      const section = make("section", null, "wb-tree-detail-module");
      const body = make("div"); const value = String(node.data?.[field.column] ?? "");
      section.append(make("h4", field.label || field.column));
      if (field.format === "markdown" && renderMarkdown) renderMarkdown(value, body);
      else { body.textContent = value || "暂无内容"; body.className = "wb-tree-plain"; }
      section.append(body); detail.append(section);
    }
    if (!fields.length) detail.append(make("p", "此方案没有配置详情模块，可返回方案设置添加。"));
    for (const card of node.cards || []) {
      const section = make("section", null, "wb-tree-detail-module"); const body = make("div");
      section.append(make("h4", card.front || "关联卡片"));
      if (renderMarkdown) renderMarkdown(card.back || "", body); else body.textContent = card.back || "";
      section.append(body); detail.append(section);
    }
    browser.hidden = true; detail.hidden = false; detail.scrollTop = 0;
  };
  let svg = null;
  let dimensions = { width: 1, height: 1 };
  let findMatches = [];
  let findIndex = initialState?.findIndex ?? -1;

  let nodeMenu = null;
  const closeNodeMenu = ({ restoreFocus = false } = {}) => {
    const targetId = nodeMenu?.dataset.nodeId;
    nodeMenu?.remove();
    nodeMenu = null;
    if (targetId) {
      [...browser.querySelectorAll("[data-node-id]")].find((element) => element.dataset.nodeId === targetId)?.setAttribute("aria-expanded", "false");
    }
    if (restoreFocus && targetId) {
      [...browser.querySelectorAll("[data-node-id]")].find((element) => element.dataset.nodeId === targetId)?.focus();
    }
  };
  const positionNodeMenu = () => {
    if (!nodeMenu) return;
    const surface = mode === "graph" ? canvas : list;
    const target = [...surface.querySelectorAll("[data-node-id]")].find((element) => element.dataset.nodeId === nodeMenu.dataset.nodeId);
    if (!target || surface.hidden) { closeNodeMenu(); return; }
    const surfaceRect = layoutRect(surface);
    const targetRect = layoutRect(target);
    const browserRect = layoutRect(browser);
    const size = nodeMenu.offsetWidth || 228;
    const gap = 18;
    const rightLeft = targetRect.right + gap;
    const leftLeft = targetRect.left - size - gap;
    const roomOnRight = surfaceRect.right - targetRect.right;
    const roomOnLeft = targetRect.left - surfaceRect.left;
    const preferredLeft = roomOnRight >= size + gap || roomOnRight >= roomOnLeft ? rightLeft : leftLeft;
    const left = Math.max(surfaceRect.left + 8, Math.min(preferredLeft, surfaceRect.right - size - 8));
    const top = Math.max(surfaceRect.top + 8, Math.min(targetRect.top + targetRect.height / 2 - size / 2, surfaceRect.bottom - size - 8));
    nodeMenu.dataset.side = preferredLeft === rightLeft ? "right" : "left";
    nodeMenu.style.left = `${left - browserRect.left}px`;
    nodeMenu.style.top = `${top - browserRect.top}px`;
  };
  const openNodeMenu = (nodeId, { focusFirst = false } = {}) => {
    const node = index.get(String(nodeId));
    if (!node) return;
    closeNodeMenu();
    const menu = make("div", null, "wb-tree-radial-menu");
    menu.dataset.nodeId = node.id;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", `${node.title} 的节点操作`);
    const center = make("div", null, "wb-tree-radial-center");
    const centerIcon = make("span", "◎", "wb-tree-radial-center-icon");
    const centerLabel = make("span", "节点操作", "wb-tree-radial-center-label");
    center.append(centerIcon, centerLabel); menu.append(center);
    const actions = [
      { icon: "＋", label: treeEditCopy("child", { doc: root.ownerDocument }).action, shortcut: "Tab", enabled: Boolean(onEdit), run: () => requestEdit("child") },
      { icon: "⇥", label: treeEditCopy("sibling", { doc: root.ownerDocument }).action, shortcut: "Enter", enabled: Boolean(onEdit), run: () => requestEdit("sibling") },
      { icon: "✎", label: treeEditCopy("content", { doc: root.ownerDocument }).action, shortcut: "Shift+Enter", enabled: Boolean(onEdit), run: () => requestEdit("content") },
      { icon: "⧉", label: "复制子树", shortcut: "Ctrl+C", enabled: Boolean(onCopy), run: () => copyNode(node) },
      { icon: "▣", label: "粘贴为子主题", shortcut: "Ctrl+V", enabled: Boolean(onPaste && clipboard.value), run: () => pasteNode(clipboard.value, node.id) },
      { icon: "⌾", label: "以此节点为根", enabled: true, run: () => {
        focus = node.id;
        selectedId = node.id;
        zoom = 1;
        pan = { x: 0, y: 0 };
        draw();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (focus !== node.id || browser.hidden) return;
          zoom = 1;
          pan = { x: 0, y: 0 };
          resize();
        }));
      } },
      { icon: "×", label: "删除节点", shortcut: "Delete", enabled: Boolean(onDelete), danger: true, run: () => onDelete?.(node) },
    ].filter((action) => action.enabled);
    const updateCenter = (action) => { centerIcon.textContent = action.icon; centerLabel.textContent = action.label; };
    const centerPoint = 110;
    const outerRadius = 106;
    const innerRadius = 54;
    const iconRadius = 81;
    const sectorPolygon = (startAngle, endAngle) => {
      const points = [];
      const steps = 10;
      for (let step = 0; step <= steps; step++) {
        const angle = startAngle + (endAngle - startAngle) * step / steps;
        points.push(`${centerPoint + Math.cos(angle) * outerRadius}px ${centerPoint + Math.sin(angle) * outerRadius}px`);
      }
      for (let step = steps; step >= 0; step--) {
        const angle = startAngle + (endAngle - startAngle) * step / steps;
        points.push(`${centerPoint + Math.cos(angle) * innerRadius}px ${centerPoint + Math.sin(angle) * innerRadius}px`);
      }
      return `polygon(${points.join(",")})`;
    };
    actions.forEach((action, actionIndex) => {
      const sectorAngle = Math.PI * 2 / actions.length;
      const angle = -Math.PI / 2 + actionIndex * sectorAngle;
      const gapAngle = Math.PI / 180 * 1.5;
      const button = make("button", null, `wb-tree-radial-item${action.danger ? " is-danger" : ""}`);
      button.setAttribute("role", "menuitem");
      if(action.icon==='✎')button.dataset.nodeFullEdit=node.id;
      button.setAttribute("aria-label", action.shortcut ? `${action.label}（${action.shortcut}）` : action.label);
      button.title = action.shortcut ? `${action.label} · ${action.shortcut}` : action.label;
      button.style.clipPath = sectorPolygon(angle - sectorAngle / 2 + gapAngle, angle + sectorAngle / 2 - gapAngle);
      const icon = make("span", action.icon, "wb-tree-radial-item-icon");
      icon.style.left = `${centerPoint + Math.cos(angle) * iconRadius}px`;
      icon.style.top = `${centerPoint + Math.sin(angle) * iconRadius}px`;
      button.append(icon);
      button.addEventListener("pointerenter", () => updateCenter(action));
      button.addEventListener("focus", () => updateCenter(action));
      button.addEventListener("click", (event) => {
        event.stopPropagation(); closeNodeMenu();
        Promise.resolve().then(action.run).catch((error) => { status.textContent = `节点操作失败：${error.message}`; });
      });
      menu.append(button);
    });
    menu.addEventListener("pointerdown", (event) => event.stopPropagation());
    menu.addEventListener("keydown", (event) => {
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const current = Math.max(0, items.indexOf(document.activeElement));
      if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1;
        items[(current + direction + items.length) % items.length]?.focus();
      } else if (event.key === "Home") { event.preventDefault(); items[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); items.at(-1)?.focus(); }
      else if (event.key === "Escape") { event.preventDefault(); closeNodeMenu({ restoreFocus: true }); }
    });
    browser.append(menu); nodeMenu = menu;
    [...browser.querySelectorAll("[data-node-id]")].find((element) => element.dataset.nodeId === node.id)?.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => { positionNodeMenu(); if (focusFirst) menu.querySelector('[role="menuitem"]')?.focus(); });
  };
  const findQuery = () => findInput.value.trim();
  const findRanges = (text, query) => {
    const ranges = [];
    const source = String(text || "");
    const needle = String(query || "").trim().toLocaleLowerCase();
    if (!needle) return ranges;
    const lower = source.toLocaleLowerCase();
    let from = 0;
    while (from < lower.length) {
      const found = lower.indexOf(needle, from);
      if (found < 0) break;
      ranges.push([found, found + needle.length]);
      from = found + needle.length;
    }
    return ranges;
  };
  const appendHighlightedText = (parent, text, query) => {
    const source = String(text || "");
    const ranges = findRanges(source, query);
    if (!ranges.length) { parent.append(document.createTextNode(source)); return; }
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) parent.append(document.createTextNode(source.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.className = "wb-tree-find-hit";
      mark.textContent = source.slice(start, end);
      parent.append(mark);
      cursor = end;
    }
    if (cursor < source.length) parent.append(document.createTextNode(source.slice(cursor)));
  };
  const highlightFindHits = (element, query) => {
    if (!element || !String(query || "").trim()) return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const texts = [];
    let current = walker.nextNode();
    while (current) { texts.push(current); current = walker.nextNode(); }
    for (const textNode of texts) {
      if (!findRanges(textNode.nodeValue, query).length || !textNode.parentNode) continue;
      const holder = document.createElement("span");
      appendHighlightedText(holder, textNode.nodeValue, query);
      textNode.parentNode.replaceChild(holder, textNode);
    }
  };
  const nodeInFocus = (node) => {
    if (!focus) return true;
    let current = node;
    while (current) {
      if (current.id === focus) return true;
      current = current.parent_id ? index.get(current.parent_id) : null;
    }
    return false;
  };
  const searchableText = (node) => [node.title, searchText?.(node), ...contentFields(node).map((field) => node.data?.[field.column])].filter(Boolean).join("\n").toLocaleLowerCase();
  const updateFindMatches = () => {
    const query = findQuery().toLocaleLowerCase();
    findMatches = query ? [...index.values()].filter((node) => nodeInFocus(node) && searchableText(node).includes(query)) : [];
    if (findIndex >= findMatches.length) findIndex = findMatches.length ? findMatches.length - 1 : -1;
    findCount.textContent = findMatches.length ? `${Math.max(findIndex + 1, 1)} / ${findMatches.length}` : "0 / 0";
    findPrevious.disabled = findMatches.length < 2; findNext.disabled = findMatches.length < 2;
  };
  const centerSelected = () => {
    requestAnimationFrame(() => {
      const element = [...canvas.querySelectorAll(".wb-tree-graph-node")].find((item) => item.dataset.nodeId === selectedId);
      if (!element || mode !== "graph") return;
      const canvasRect = layoutRect(canvas); const nodeRect = layoutRect(element);
      pan.x += canvasRect.left + canvasRect.width / 2 - (nodeRect.left + nodeRect.width / 2);
      pan.y += canvasRect.top + canvasRect.height / 2 - (nodeRect.top + nodeRect.height / 2);
      resize();
      const hit = element.querySelector(".wb-tree-find-hit");
      const scroller = hit?.closest?.(".wb-tree-inline-content, .wb-tree-inline-editor-header");
      if (hit && scroller) {
        const hitRect = layoutRect(hit);
        const box = layoutRect(scroller);
        if (hitRect.top < box.top || hitRect.bottom > box.bottom) scroller.scrollTop += hitRect.top - box.top - 12;
      }
    });
  };
  const goToFindMatch = (direction = 1) => {
    updateFindMatches(); if (!findMatches.length) return;
    findIndex = (findIndex + direction + findMatches.length) % findMatches.length;
    reveal(findMatches[findIndex].id);
    findCount.textContent = (findIndex+1)+' / '+findMatches.length;
  };
  function reveal(id) {
    const node = index.get(String(id));
    if(!node || disposed) return;
    if(!nodeInFocus(node)) focus='';
    selectedId = node.id;
    if (minScale) fitAll = false;
    onSelect?.(node);
    let parent = node.parent_id; while (parent) { collapsed.delete(parent); parent = index.get(parent)?.parent_id; }
    const query = findQuery().toLocaleLowerCase();
    const bodyHit = query && contentFields(node).some((field) => String(node.data?.[field.column] ?? "").toLocaleLowerCase().includes(query));
    if (bodyHit) expandedContent.add(node.id);
    draw();
    if (mode === "outline") requestAnimationFrame(() => [...list.querySelectorAll("[data-node-id]")].find((item) => item.dataset.nodeId === node.id)?.scrollIntoView({ block: "center" }));
    else centerSelected();
  }
  const resize = () => {
    positionFindPanel();
    if (!svg) return;
    const editing=[...inlineBodies.values()].some(body=>body.wbCellEditor?.active);
    if(editing)scaleLocked=true;
    const fitScale = Math.min(Math.max(canvas.clientWidth || 800, 200) / dimensions.width, Math.max(canvas.clientHeight || 600, 200) / dimensions.height, 1);
    const scale = editing||scaleLocked ? lastScale : fitAll ? fitScale : Math.max(fitScale, minScale);
    lastScale=scale;
    svg.style.width = `${dimensions.width * scale * zoom}px`;
    svg.style.height = `${dimensions.height * scale * zoom}px`;
    svg.style.transform = `translate(${pan.x}px, ${pan.y}px)`;
    requestAnimationFrame(()=>{
      if(disposed)return;
      for(const tools of canvas.querySelectorAll('.is-selected .wb-tree-inline-edit-tools')){
        tools.style.bottom='4px';const r=tools.getBoundingClientRect(),clip=canvas.getBoundingClientRect(),controls=canvasControls.getBoundingClientRect();
        const scale=r.width/tools.offsetWidth||1;
        let bottom=Math.min(clip.bottom,root.ownerDocument.defaultView.innerHeight);
        if(r.right>controls.left&&r.left<controls.right)bottom=Math.min(bottom,controls.top-8);
        tools.style.bottom=`${4+Math.max(0,r.bottom-bottom)/scale}px`;
      }
    });
    positionNodeMenu();
  };
  const draw = () => {
    renderedBodies=new Map();
    if (!canvas.hidden) {
      graphScrollLeft = canvas.scrollLeft;
      graphScrollTop = canvas.scrollTop;
    }
    if (!list.hidden && list.childElementCount && outlineRestoreFrame === null) outlineScrollTop = list.scrollTop;
    // Editing/remounting can restore expansion for content that was deleted.
    // Drop stale state before measuring or rendering either tree view.
    for (const id of expandedContent) {
      const node = index.get(String(id));
      if (!node || !contentFields(node).length) expandedContent.delete(id);
    }
    closeNodeMenu();
    updateFindMatches();
    const visible = indexTree(visibleRoots());
    const branches = [...visible.values()].filter(node => node.children?.length);
    collapseAll.disabled = !branches.some(node => !collapsed.has(node.id)) && ![...visible.keys()].some(id => expandedContent.has(id));
    expandAll.disabled = !branches.some(node => collapsed.has(node.id));
    expandNext.disabled = currentBranchState().frontier.length === 0;
    expansionGroup.sync();
    for (const [key, node] of visible) {
      if (node.parent_id && (!visible.has(node.parent_id) || collapsed.has(node.parent_id))) visible.delete(key);
    }
    positionFindPanel();
    restore.disabled = !focus;
    restore.hidden = !focus;
    viewport.hidden = mode !== "graph";
    canvas.hidden = mode !== "graph"; list.hidden = mode !== "outline";
    graphView.setAttribute("aria-pressed", String(mode === "graph"));
    outlineView.setAttribute("aria-pressed", String(mode === "outline"));
    modeCapsule.setActive(mode);
    for (const button of [zoomIn, zoomOut, fit]) button.hidden = mode !== "graph";
    if (mode === "outline") {
      list.replaceChildren();
      const pending = [...visibleRoots()].reverse().map((node) => ({ node, depth: 0 }));
      while (pending.length) {
        const { node, depth } = pending.pop();
        const row = make("div", null, "wb-tree-outline-row"); row.style.paddingLeft = `${depth * 20 + 8}px`;
        const toggle = make("button", node.children?.length ? collapsed.has(String(node.id)) ? "▸" : "▾" : "·");
        toggle.disabled = !node.children?.length; toggle.setAttribute("aria-label", `展开或收起 ${node.title}`);
        toggle.setAttribute("aria-expanded", String(!collapsed.has(String(node.id))));
        toggle.addEventListener("click", () => {
          const key = String(node.id);
          if (collapsed.has(key)) collapsed.delete(key);
          else {
            collapsed.add(key);
            const pending = [...(node.children || [])];
            while (pending.length) {
              const child = pending.pop();
              if (child.children?.length) collapsed.add(String(child.id));
              pending.push(...(child.children || []));
            }
          }
          draw();
        });
        const select = make("button"); select.dataset.nodeId = String(node.id);
        appendHighlightedText(select, node.title, findQuery());
        select.className = "wb-tree-outline-title";
        select.setAttribute("aria-expanded", String(expandedContent.has(String(node.id))));
        decorateNode?.(select, node);
        select.addEventListener("click", () => {
          selectedId = String(node.id);
          onSelect?.(node);
          if (onOpenNode) {
            list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
            select.setAttribute('aria-current','true');
            onOpenNode(node);
          } else if (contentFields(node).length) toggleContent(index.get(String(node.id)));
          else if (!onSelect) draw();
          else {
            list.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
            select.setAttribute("aria-current", "true");
          }
        });
        select.addEventListener("dblclick", (event) => { event.preventDefault(); selectedId = String(node.id); void requestEdit("content"); });
        row.append(toggle, select); list.append(row);
        relations?.decorate(row,node);
        if ((onSelect || onOpenNode) && String(node.id) === selectedId) select.setAttribute("aria-current", "true");
        const supplement = renderOutlineDetail?.(node);
        if (supplement) row.append(supplement);
        if (expandedContent.has(String(node.id))) list.append(contentBody(node));
        if (!collapsed.has(String(node.id))) for (const child of [...(node.children || [])].reverse()) pending.push({ node: child, depth: depth + 1 });
      }
      if (outlineRestoreFrame !== null) window.cancelAnimationFrame?.(outlineRestoreFrame);
      outlineRestoreFrame = null;
      let restored = false;
      const frame = requestAnimationFrame(() => {
        restored = true;
        outlineRestoreFrame = null;
        if (!disposed && mode === "outline") list.scrollTop = outlineScrollTop;
      });
      if (!restored) outlineRestoreFrame = frame;
      return;
    }
    canvas.replaceChildren();
    if (!visible.size) { canvas.append(make("p", "没有可显示的节点")); return; }
    const positions = new Map();
    const heights = new Map();
    const childrenOf = (node) => (node.children || []).filter((child) => visible.has(String(child.id)));
    const nodeWidths = new Map();
    const titleTextWidths = new Map();
    const titleWidths = new Map();
    const multipleLayers = minScale && [...visible.values()].some(node => node.depth > 1);
    const preferred = multipleLayers ? ((canvas.clientWidth || 900) - 128) / 2 : 760;
    const availableNodeWidth = Math.max(minScale ? 320 : 360, Math.min(preferred, (canvas.clientWidth || 900) / Math.max(zoom, 1) - 48));
    const estimateTextWidth = (value) => Array.from(String(value || "")).reduce((sum, character) => sum + (/^[\u0000-\u007f]$/.test(character) ? 9 : 16), 0);
    for (const node of visible.values()) {
      const titleEstimate = estimateTextWidth(node.title) + (minScale ? 36 + (node.children?.length ? 44 : 0) : 32);
      const contentEstimate = expandedContent.has(node.id) ? Math.min(500, Math.max(0, ...contentFields(node).map((field) => Math.min(500, estimateTextWidth(String(node.data?.[field.column] ?? "")) / 3)))) : 0;
      const width = Math.min(availableNodeWidth, Math.max(300, titleEstimate, contentEstimate + 48));
      nodeWidths.set(node.id, width);
    }
    const levelWidths = new Map();
    for (const node of visible.values()) levelWidths.set(node.depth - 1, Math.max(levelWidths.get(node.depth - 1) || 0, nodeWidths.get(node.id)));
    for (const node of visible.values()) {
      const width = levelWidths.get(node.depth - 1);
      nodeWidths.set(node.id, width);
      const titleWidth = width - (node.children?.length ? 44 : 0);
      titleWidths.set(node.id, titleWidth);
      titleTextWidths.set(node.id, titleWidth - (contentFields(node).length ? 40 : 0));
    }
    const draftTitleHeights=new Map();
    for(const node of visible.values()){
      if(!expandedContent.has(node.id)||inlineBodies.get(node.id)?.wbCellEditor?.active)continue;
      const body=contentBody(node),previous=body.style.cssText,probe=make('div',null,'study-tree-workspace');
      probe.style.cssText=`position:fixed;left:-100000px;top:0;width:${nodeWidths.get(node.id)}px;height:auto;visibility:hidden;pointer-events:none;`;
      body.style.cssText+=';height:auto;max-height:none;overflow:visible;';probe.append(body);root.ownerDocument.body.append(probe);
      contentHeights.set(node.id,Math.min(420,Math.max(64,Math.ceil(body.scrollHeight))));body.style.cssText=previous;probe.remove();
      if(onInlineEdit){const size=measureNodeDraft(root.ownerDocument,{title:node.title,content_md:String(node.data?.[contentFields(node)[0]?.column]??'')},nodeWidths.get(node.id),renderMarkdown);contentHeights.set(node.id,Math.min(420,size.body));draftTitleHeights.set(node.id,size.title);}
    }
    const linesById = new Map();
    for (const node of visible.values()) {
      const lines = []; let line = ""; let width = 0; let lineStart = 0;
      const title = String(node.title || "");
      const maxTitleWidth = titleTextWidths.get(node.id) - 18;
      for (let index = 0; index < title.length; index++) {
        const character = title[index];
        const advance = /[\u0000-\u007f]/.test(character) ? 9 : 16;
        if (character === "\n" || (line && width + advance > maxTitleWidth)) {
          lines.push({ text: line, start: lineStart }); line = ""; width = 0;
          lineStart = character === "\n" ? index + 1 : index;
          if (character === "\n") continue;
        }
        if (!line) lineStart = index;
        line += character; width += advance;
      }
      lines.push({ text: line, start: lineStart }); linesById.set(node.id, lines);
    }
    const labelSpace = node => relations?.has(node.id) && !draftTitleHeights.has(node.id) ? 28 : 0;
    const titleHeight = (node) => draftTitleHeights.get(node.id) || Math.max(64, (linesById.get(node.id) || []).length * 22 + 24) + labelSpace(node);
    const nodeHeight = (node) => titleHeight(node) + (expandedContent.has(node.id) ? contentHeight(node) : 0);
    const layoutNodes=()=>{positions.clear();heights.clear();
    for (const node of [...visible.values()].reverse()) {
      heights.set(node.id, Math.max(nodeHeight(node) + 24, childrenOf(node).reduce((sum, child) => sum + heights.get(String(child.id)), 0)));
    }
    const depthWidths = new Map();
    for (const node of visible.values()) depthWidths.set(node.depth - 1, Math.max(depthWidths.get(node.depth - 1) || 0, nodeWidths.get(node.id)));
    const depthOffsets = new Map();
    let depthOffset = 24;
    for (const depth of [...depthWidths.keys()].sort((a, b) => a - b)) { depthOffsets.set(depth, depthOffset); depthOffset += depthWidths.get(depth) + 80; }
    let offset = 12;
    const pending = [];
    for (const node of visibleRoots()) {
      pending.push({ node: visible.get(String(node.id)), top: offset });
      offset += heights.get(String(node.id));
    }
    while (pending.length) {
      const { node, top } = pending.pop();
      positions.set(node.id, { horizontal: depthOffsets.get(node.depth - 1) || 24, vertical: top + (heights.get(node.id) - nodeHeight(node)) / 2 + titleHeight(node) / 2 });
      let childTop = top;
      for (const child of childrenOf(node)) {
        pending.push({ node: visible.get(String(child.id)), top: childTop });
        childTop += heights.get(String(child.id));
      }
    }
    dimensions = { width: Math.max(...[...positions].map(([id, position]) => position.horizontal + nodeWidths.get(id))) + 24, height: Math.max(offset + 12, 100) };
    };layoutNodes();
    svg = svgNode("svg", { viewBox: `0 0 ${dimensions.width} ${dimensions.height}`, role: "group", "aria-label": "树节点关系图" });
    const edges = svgNode("g", { class: "wb-tree-edges", "aria-hidden": "true" });
    const nodesLayer = svgNode("g", { class: "wb-tree-nodes" });
    svg.append(edges, nodesLayer);
    let nodeSequence = 0;
    for (const node of visible.values()) {
      const position = positions.get(node.id);
      if (node.parent_id !== null && visible.has(node.parent_id)) {
        const parent = positions.get(node.parent_id);
        edges.append(svgNode("path", { d: `M${parent.horizontal + nodeWidths.get(node.parent_id)},${parent.vertical} C${parent.horizontal + nodeWidths.get(node.parent_id) + 36},${parent.vertical} ${position.horizontal - 36},${position.vertical} ${position.horizontal},${position.vertical}`, class: "wb-tree-edge" }));
      }
      const nodeWidth = nodeWidths.get(node.id);
      const titleTextWidth = titleTextWidths.get(node.id);
      const titleWidth = titleWidths.get(node.id);
      const group = svgNode("g", { transform: `translate(${position.horizontal},${position.vertical - titleHeight(node) / 2})`, tabindex: "0", role: "button", "aria-label": node.title, "aria-pressed": node.id === selectedId, "aria-haspopup": "menu", "aria-expanded": "false", "data-node-id": node.id, draggable: "false", class: `wb-tree-graph-node${node.id === selectedId ? " is-selected" : ""}` });
      const clipId = `wb-tree-clip-${workspaceId}-${++nodeSequence}`;
      const clip = svgNode("clipPath", { id: clipId, clipPathUnits: "userSpaceOnUse" });
      clip.append(svgNode("rect", { width: nodeWidth, height: nodeHeight(node), rx: 10 }));
      const definitions = svgNode("defs"); definitions.append(clip); group.append(definitions);
      const surface = svgNode("g", { "clip-path": `url(#${clipId})`, class: "wb-tree-node-surface" });
      surface.append(svgNode("rect", { width: nodeWidth, height: nodeHeight(node), class: "wb-tree-node-background" }));
      group.append(surface);
      const title = svgNode("title"); title.textContent = node.title; group.append(title);
      const label = svgNode("text", { class: "wb-tree-node-title", "xml:space": "preserve" });
      const lines = linesById.get(node.id);
      const startY = (titleHeight(node) - labelSpace(node) - lines.length * 22) / 2 + 16;
      const query = findQuery();
      const ranges = findRanges(node.title, query);
      lines.forEach((line, lineIndex) => {
        const y = startY + lineIndex * 22;
        let x = 14;
        let local = 0;
        const text = line.text || "";
        while (local < text.length) {
          const absolute = line.start + local;
          const hit = ranges.find(([start, end]) => absolute >= start && absolute < end);
          const next = ranges.find(([start]) => start > absolute);
          const endLocal = hit
            ? Math.min(text.length, local + (hit[1] - absolute))
            : Math.min(text.length, next ? next[0] - line.start : text.length);
          const piece = text.slice(local, Math.max(endLocal, local + 1));
          const width = Array.from(piece).reduce((sum, character) => sum + (/[\u0000-\u007f]/.test(character) ? 9 : 16), 0);
          if (hit) surface.append(svgNode("rect", { x, y: y - 13, width: Math.max(width, 1), height: 18, rx: 2, class: "wb-tree-find-hit" }));
          const span = svgNode("tspan", { x, y });
          if (hit) span.setAttribute("class", "pp-find-text");
          span.textContent = piece; label.append(span);
          x += width; local += piece.length;
        }
        if (!text) { const span = svgNode("tspan", { x: 14, y }); span.textContent = ""; label.append(span); }
      });
      surface.append(label);
      decorateNode?.(group, node);
      if (onOpenNode) { group.removeAttribute('aria-haspopup'); group.removeAttribute('aria-expanded'); }
      if (!draftTitleHeights.has(node.id)) relations?.decorate(group,node,{height:titleHeight(node),width:titleTextWidth});
      label.addEventListener("click", (event) => { event.stopPropagation(); if(!holdsContentSelection()){rememberTap(node,event);selectNode(node.id, { menu: true });} });
      label.addEventListener("dblclick", (event) => { event.preventDefault();event.stopPropagation(); selectedId = node.id;if(onInlineEdit)void startInline(node.id,'title');else void requestEdit("content"); });
      group.addEventListener("click", (event) => {
        if (event.target.closest?.(".wb-tree-node-control, .wb-tree-inline-content, .wb-tree-inline-editor-header")) return;
        if (suppressClick) { suppressClick = false; return; }
        if (holdsContentSelection()) return;
        rememberTap(node,event);selectNode(node.id, { menu: true });
      });
      group.addEventListener("dblclick", (event) => {
        if (event.target.closest?.(".wb-tree-node-control, .wb-tree-inline-content, .wb-tree-inline-editor-header")) return;
        event.preventDefault();
        selectedId = node.id;
        if(onInlineEdit)void startInline(node.id,'title');else void requestEdit("content");
      });
     group.addEventListener("keydown", (event) => {
       if ((onOpenNode && event.key === "Enter") || event.key === " " || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
         event.preventDefault(); event.stopPropagation(); selectNode(node.id, { menu: true, focusFirst: true });
       }
     });
      if (onMove || onCopy) {
        group.addEventListener("pointerdown", (event) => {
          if (activePointers.size > 1 || event.button !== 0 || event.target.closest?.(".wb-tree-node-control, .wb-tree-inline-content, .wb-tree-inline-editor-header")) return;
          // A touch drag may emit no compatibility click. A new physical
          // press must not inherit suppression from that previous gesture.
          suppressClick = false;
          closeNodeMenu();
          pointerDrag = { sourceId: node.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: position.horizontal, originY: position.vertical - titleHeight(node) / 2, active: false, target: null };
          group.setPointerCapture?.(event.pointerId);
        });
        group.addEventListener("pointermove", (event) => {
          if (activePointers.size > 1 || !pointerDrag || pointerDrag.pointerId !== event.pointerId) return;
          const distance = Math.hypot(event.clientX - pointerDrag.startX, event.clientY - pointerDrag.startY);
          if (!pointerDrag.active && distance < 6) return;
          if (!pointerDrag.active) {
            pointerDrag.active = true;
            suppressClick = true;
            group.classList.add("is-dragging");
            dragGhost = group.cloneNode(true);
            dragGhost.removeAttribute("tabindex");
            dragGhost.classList.add("wb-tree-drag-ghost");
            dragGhost.setAttribute("pointer-events", "none");
            svg?.append(dragGhost);
          }
          event.preventDefault();
          clearDropPreview();
          const surface = onCopy ? treeSurfaceAt(root.ownerDocument, event.clientX, event.clientY, browser) : null;
          if (surface) {
            if (externalTarget?.element !== surface.element) clearExternal();
            externalTarget = surface;
            const accepted = surface.canPaste();
            surface.element.classList.toggle('is-tree-copy-target', accepted);
            surface.element.classList.toggle('is-tree-copy-rejected', !accepted);
            copyFeedback ||= createDragFeedback({ source: group, content: [make('span', `⧉ ${node.title}`)] });
            copyFeedback.move(event);
            if (dragGhost) dragGhost.style.display = 'none';
            pointerDrag.target = null; pointerDrag.placement = null;
            status.textContent = accepted ? '松开后复制到此树，成为独立根；原树保留' : '此树暂时不能接收节点';
            return;
          }
          clearExternal();
          if (dragGhost) dragGhost.style.display = '';
          if (dragGhost) {
            const bounds = svg?.getBoundingClientRect?.();
            const scale = bounds?.width && dimensions.width ? bounds.width / dimensions.width : 1;
            const deltaX = (event.clientX - pointerDrag.startX) / Math.max(scale, 0.01);
            const deltaY = (event.clientY - pointerDrag.startY) / Math.max(scale, 0.01);
            dragGhost.setAttribute("transform", `translate(${pointerDrag.originX + deltaX},${pointerDrag.originY + deltaY})`);
          }
          const hit = onMove ? graphNodeAt(event.clientX, event.clientY) : null;
          const gap = !hit ? siblingGapAt(node.id, event.clientX, event.clientY) : null;
          const target = gap?.element || hit;
          if (target && target.dataset.nodeId !== node.id) {
            const targetId = String(target.dataset.nodeId);
            const invalid = isDescendant(node.id, targetId);
            pointerDrag.target = invalid ? null : targetId;
            const rect = target.getBoundingClientRect();
            const sameParent = index.get(node.id)?.parent_id === index.get(targetId)?.parent_id;
            pointerDrag.placement = gap?.placement || (sameParent && event.clientY < rect.top + rect.height * .28 ? "before" : sameParent && event.clientY > rect.bottom - rect.height * .28 ? "after" : "inside");
            if (invalid) { target.classList.add("is-invalid-drop-target"); status.textContent = "不能移动到自身或其后代"; }
            else if (pointerDrag.placement === "inside") { target.classList.add("is-drop-target", "is-drop-parent"); status.textContent = `松开后成为“${index.get(targetId)?.title || targetId}”的子节点`; }
            else { previewSiblingInsertion(node.id, targetId, pointerDrag.placement); status.textContent = `松开后插入到“${index.get(targetId)?.title || targetId}”${pointerDrag.placement === "before" ? "之前" : "之后"}`; }
          } else { pointerDrag.target = null; pointerDrag.placement = null; }
          // Preview only: no parent/order is persisted until pointerup.
          const bounds = svg.getBoundingClientRect();
          const sx = bounds.width ? dimensions.width / bounds.width : 1;
          const sy = bounds.height ? dimensions.height / bounds.height : sx;
          const parentId = pointerDrag.target && pointerDrag.placement === "inside"
            ? pointerDrag.target : index.get(node.id)?.parent_id;
          const parent = positions.get(parentId);
          if (parent) {
            const startX = parent.horizontal + nodeWidths.get(parentId);
            // Match the ghost's translation, retaining the original grab offset.
            // Ordinary edges join the left midpoint of the node's title.
            const endX = pointerDrag.originX + (event.clientX - pointerDrag.startX) * sx;
            const endY = pointerDrag.originY + (event.clientY - pointerDrag.startY) * sx + titleHeight(node) / 2;
            const bend = (startX + endX) / 2;
            svg.append(svgNode("path", { d: `M${startX},${parent.vertical} C${bend},${parent.vertical} ${bend},${endY} ${endX},${endY}`, class: "wb-tree-drop-guide wb-tree-drag-connection", fill: "none", stroke: "var(--accent)", "stroke-width": 2, "stroke-dasharray": "6 4", "vector-effect": "non-scaling-stroke", "pointer-events": "none" }));
          }
          if (pointerDrag.target && pointerDrag.placement !== "inside") {
            const rect = target.getBoundingClientRect();
            const y = ((pointerDrag.placement === "before" ? rect.top : rect.bottom) - bounds.top) * sy;
            svg.append(svgNode("path", { d: `M${(rect.left - bounds.left) * sx},${y} H${(rect.right - bounds.left) * sx}`, class: "wb-tree-drop-guide wb-tree-insertion-line", fill: "none", stroke: "var(--accent)", "stroke-width": 3, "vector-effect": "non-scaling-stroke", "pointer-events": "none" }));
          }
        });
        group.addEventListener("pointerup", (event) => {
          if (!pointerDrag || pointerDrag.pointerId !== event.pointerId) return;
          const drag = pointerDrag; pointerDrag = null;
          const destination = onCopy && drag.active ? treeSurfaceAt(root.ownerDocument, event.clientX, event.clientY, browser) : null;
          clearExternal();
          group.classList.remove("is-dragging");
          dragGhost?.remove(); dragGhost = null;
          clearDropPreview();
          if (drag.active && destination?.canPaste()) {
            status.textContent = '正在复制子树…';
            Promise.resolve().then(() => copyNode(node)).then(envelope => {
              if (!destination.canPaste()) throw new Error('目标树已关闭或正在更新，请在目标树重新粘贴');
              return destination.paste(envelope);
            }).then(() => { if (!disposed) status.textContent = '子树已复制到目标树，原树保留'; })
              .catch(error => { if (!disposed) status.textContent = `复制失败：${error.message}`; });
          } else if (!drag.active && event.pointerType === 'touch') {
            // Android WebView can omit click after an SVG pointer capture.
            // Finish an actual tap here instead of requiring a second tap.
            selectedId = node.id;
            draw();
            requestAnimationFrame(() => { if (!disposed) openNodeMenu(node.id); });
          } else if (drag.active && drag.target) {
            const action = drag.placement === "inside" ? onMove : onReorder;
            status.textContent = drag.placement === "inside" ? "正在移动节点…" : "正在调整同级顺序…";
            Promise.resolve(action?.(drag.sourceId, drag.target, drag.placement)).then(() => { status.textContent = "节点移动完成"; }).catch((error) => { status.textContent = `节点移动失败：${error.message}`; });
          }
          try { group.releasePointerCapture?.(event.pointerId); } catch { /* redraw may detach the captured SVG node */ }
        });
        group.addEventListener("pointercancel", () => { pointerDrag = null; clearExternal(); group.classList.remove("is-dragging"); dragGhost?.remove(); dragGhost = null; clearDropPreview(); });
        group.addEventListener('lostpointercapture', () => { if (pointerDrag) { pointerDrag = null; clearExternal(); group.classList.remove('is-dragging'); dragGhost?.remove(); dragGhost = null; clearDropPreview(); } });
      }
      const control = (label, glyph, x, width, top, height, action, expanded, disabled = false, kind = "") => {
        const button = svgNode("g", { transform: `translate(${x},${top})`, role: "button", tabindex: disabled ? -1 : 0, "aria-label": label, "aria-expanded": expanded, "aria-disabled": disabled, class: `wb-tree-node-control${kind ? ` wb-tree-${kind}-control` : ""}` });
        button.append(svgNode("rect", { width, height, class: "wb-tree-control-background" }));
        button.append(svgNode("rect", { x: 4, y: 4, width: width - 8, height: height - 8, rx: 6, class: "wb-tree-control-focus" }));
        const symbol = svgNode("text", { x: width / 2, y: height / 2, "text-anchor": "middle", "dominant-baseline": "central" }); symbol.textContent = glyph; button.append(symbol);
        const activate = (event) => {
          event.stopPropagation();
          event.preventDefault();
          if (disabled) return;
          action();
          if (event.type === "keydown") {
            const replacement = [...canvas.querySelectorAll(".wb-tree-node-control")].find((element) => element.closest(".wb-tree-graph-node")?.dataset.nodeId === node.id && element.getAttribute("aria-label") === label);
            replacement?.focus();
          }
        };
        button.addEventListener("click", activate);
        button.addEventListener("pointerdown", (event) => { event.stopPropagation(); });
        button.addEventListener("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); activate(event); } });
        surface.append(button);
      };
      const childControlHeight = titleHeight(node);
      // Keep the expanded branch visible, even when the full tree is taller than its pane.
      if (node.children?.length) control(`展开或收起子树 ${node.title}`, collapsed.has(node.id) ? "+" : "−", titleWidth, nodeWidth - titleWidth, 0, childControlHeight, () => {
        const before = minScale && layoutRect(group);
        if (collapsed.has(node.id)) collapsed.delete(node.id); else collapsed.add(node.id);
        draw();
        if (before) {
          const replacement = [...canvas.querySelectorAll('.wb-tree-graph-node')].find(item => item.dataset.nodeId === node.id);
          if (!replacement) return;
          const bounds = layoutRect(canvas), after = layoutRect(replacement);
          pan.x += Math.max(bounds.left + 10, Math.min(after.left, bounds.right - after.width - 10)) - after.left;
          pan.y += Math.max(bounds.top + 10, Math.min(before.top, bounds.bottom - after.height - 10)) - after.top;
          resize();
        }
      }, !collapsed.has(node.id), !node.children?.length, "child");
      if (contentFields(node).length) control(`展开或收起内容 ${node.title}`, expandedContent.has(node.id) ? "▴" : "▾", titleTextWidth, titleWidth - titleTextWidth, 0, titleHeight(node), () => toggleContent(node), expandedContent.has(node.id), !contentFields(node).length, "content");
      if (expandedContent.has(node.id)) {
        const body = contentBody(node);
        const foreign = svgNode("foreignObject", { x: 0, y: titleHeight(node), width: nodeWidth, height: contentHeight(node) });
        body.addEventListener("dblclick", (event) => { event.stopPropagation(); event.preventDefault(); selectedId = node.id;if(onInlineEdit)void startInline(node.id,'body');else void requestEdit("content"); });
        foreign.append(body); surface.append(foreign);
        body.resizeNodeDraft=(draft,measure)=>{
          if(!body.wbCellEditor?.active)return;
          const titleEstimate=estimateTextWidth(draft.title)+32;
          const contentEstimate=Math.min(500,estimateTextWidth(draft.content_md)/3);
          const w=Math.min(availableNodeWidth,Math.max(nodeWidth,titleEstimate,contentEstimate+48));
          const measured=measure(w),size={...measured,body:Math.min(420,Math.max(64,measured.body))};
          nodeWidths.set(node.id,w);contentHeights.set(node.id,size.body);draftTitleHeights.set(node.id,size.title);
          const h=size.title+size.body;
          for(const shape of [group.querySelector('clipPath rect'),group.querySelector('.wb-tree-node-background'),group.querySelector('.wb-tree-node-frame')]){shape.setAttribute('width',w);shape.setAttribute('height',h);}
          foreign.setAttribute('y',size.title);foreign.setAttribute('width',w);foreign.setAttribute('height',size.body);
          const childStart = w - (node.children?.length ? 44 : 0);
          const heading=body.wbCellEditor.titleElement?.closest('foreignObject');if(heading){heading.setAttribute('width',childStart-40);heading.setAttribute('height',size.title);}
          for(const [kind,x] of [['content',childStart-40],['child',childStart]]){
            const c=group.querySelector('.wb-tree-'+kind+'-control');if (!c) continue;c.setAttribute('transform',`translate(${x},0)`);
            c.querySelector('.wb-tree-control-background').setAttribute('height',size.title);c.querySelector('.wb-tree-control-focus').setAttribute('height',size.title-8);c.querySelector('text').setAttribute('y',size.title/2);
          }
          group.querySelector('.wb-tree-node-separators').setAttribute('d',`M${childStart},0 V${size.title} M0,${size.title} H${w}`);
          group.querySelector('.wb-tree-insert-before').setAttribute('d',`M8,2 H${w-8}`);group.querySelector('.wb-tree-insert-after').setAttribute('d',`M8,${h-2} H${w-8}`);
          layoutNodes();
          for(const n of visible.values()){const pos=positions.get(n.id),g=[...nodesLayer.children].find(g=>g.dataset.nodeId===n.id);g?.setAttribute('transform',`translate(${pos.horizontal},${pos.vertical-titleHeight(n)/2})`);}
          edges.replaceChildren();for(const n of visible.values())if(n.parent_id!==null&&visible.has(n.parent_id)){
            const a=positions.get(n.parent_id),b=positions.get(n.id),x=a.horizontal+nodeWidths.get(n.parent_id);
            edges.append(svgNode('path',{d:`M${x},${a.vertical} C${x+36},${a.vertical} ${b.horizontal-36},${b.vertical} ${b.horizontal},${b.vertical}`,class:'wb-tree-edge'}));
          }
          svg.setAttribute('viewBox',`0 0 ${dimensions.width} ${dimensions.height}`);resize();
        };

        if(body.wbCellEditor?.active&&body.wbCellEditor.titleElement){
          const heading=svgNode('foreignObject',{x:0,y:0,width:titleTextWidth,height:titleHeight(node)});heading.append(body.wbCellEditor.titleElement);surface.append(heading);label.style.visibility='hidden';
        }
      }
      const separators = svgNode("path", { d: `M${titleWidth},0 V${titleHeight(node)}${expandedContent.has(node.id) ? ` M0,${titleHeight(node)} H${nodeWidth}` : ""}`, class: "wb-tree-node-separators" });
      if (node.children?.length || expandedContent.has(node.id)) surface.append(separators);
      group.append(svgNode("rect", { width: nodeWidth, height: nodeHeight(node), rx: 10, class: "wb-tree-node-frame" }));
      group.append(svgNode("path", { d: `M8,2 H${nodeWidth - 8}`, class: "wb-tree-insert-marker wb-tree-insert-before" }));
      group.append(svgNode("path", { d: `M8,${nodeHeight(node) - 2} H${nodeWidth - 8}`, class: "wb-tree-insert-marker wb-tree-insert-after" }));
      nodesLayer.append(group);
    }
    canvas.append(svg); resize();
    canvas.scrollLeft = graphScrollLeft;
    canvas.scrollTop = graphScrollTop;
  };
  // Redrawing the SVG after a node click replaces the focused DOM element.
  // Restore focus to the replacement node so the canvas-level shortcuts (Tab,
  // Enter, Delete, Ctrl+C/V) continue to work after selecting a node.  The
  // focus operation is deferred until the redraw has committed; otherwise the
  // browser keeps focus on the detached SVG group and keyboard input is lost.
  const focusSelectedNode = (nodeId) => {
    if (disposed) return;
    requestAnimationFrame(() => {
      if (disposed || inlineBodies.get(String(nodeId))?.wbCellEditor?.active) return;
      const replacement = [...canvas.querySelectorAll(".wb-tree-graph-node")]
        .find((element) => element.dataset.nodeId === String(nodeId));
      replacement?.focus({ preventScroll: true });
    });
  };
  // A drag-selection that starts in node content but is released outside it
  // still clicks the node. Keep that text selection for copying instead of
  // redrawing the node (which drops the selection) and opening the menu.
  const holdsContentSelection = () => {
    const selection = root.ownerDocument.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.toString().trim()) return false;
    const inContent = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(".wb-tree-inline-content, .wb-tree-inline-editor-header");
    return Boolean(inContent(selection.anchorNode) || inContent(selection.focusNode));
  };
  const selectNode = (nodeId, { menu = false, focusFirst = false } = {}) => {
    const editingAtSelection=Boolean(inlineBodies.get(String(nodeId))?.wbCellEditor?.active);
    selectedId = String(nodeId);
    onSelect?.(index.get(selectedId));
    if(mode==='graph'&&svg){
      for(const group of canvas.querySelectorAll('.wb-tree-graph-node')){const selected=group.dataset.nodeId===selectedId;group.classList.toggle('is-selected',selected);group.setAttribute('aria-pressed',String(selected));}
      resize();
    }else draw();
    if (menu && onOpenNode) { onOpenNode(index.get(selectedId)); return; }
    focusSelectedNode(nodeId);
    if (menu) requestAnimationFrame(() => {if(editingAtSelection||!inlineBodies.get(String(nodeId))?.wbCellEditor?.active)openNodeMenu(nodeId, { focusFirst });});
  };
  canvas.addEventListener("keydown", (event) => {
    if(event.key==='Escape'&&nodeMenu){event.preventDefault();event.stopPropagation();closeNodeMenu({restoreFocus:true});return;}
    if (event.target.closest?.("input,textarea,select,a,button,[contenteditable],.wb-tree-inline-content,.wb-tree-node-control")) return;
    if (event.key === "Delete" && onDelete && selectedId && !event.isComposing && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); event.stopPropagation(); void onDelete(index.get(selectedId)); return; }
    if (!onEdit || !selectedId || event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    let operation = null;
    if (event.key === "Tab" && !event.shiftKey) operation = "child";
    if (event.key === "Enter") operation = event.shiftKey ? "content" : "sibling";
    if (!operation) return;
    event.preventDefault(); event.stopPropagation();
    void requestEdit(operation);
  }, true);
  let drag = null;
  let pinch = null;
  const pointerKey = (event) => event.pointerId ?? "mouse";
  const zoomLimit = () => {
    // Keep a practical range while allowing detailed inspection of large trees.
    // The logarithmic node term avoids an unbounded maximum for a 5000-node tree.
    const visibleCount = Math.max(1, indexTree(visibleRoots()).size);
    const sizeFactor = Math.max(dimensions.width, dimensions.height) / 1200;
    return Math.min(160, Math.max(32, 32 + Math.ceil(Math.log2(visibleCount + 1) * 4 + sizeFactor * 8)));
  };
  const clampZoom = (value) => Math.max(0.15, Math.min(zoomLimit(), value));
  const zoomAt = (clientX, clientY, nextZoom) => {
    if (!svg || mode !== "graph") return;
    nextZoom = clampZoom(nextZoom);
    if (nextZoom === zoom) return;
    const before = svg.getBoundingClientRect();
    const ratio = nextZoom / zoom;
    zoom = nextZoom;
    resize();
    const after = svg.getBoundingClientRect();
    const pageScale = layoutScale(svg);
    pan.x += (clientX - (after.left + (clientX - before.left) * ratio)) / pageScale;
    pan.y += (clientY - (after.top + (clientY - before.top) * ratio)) / pageScale;
    resize();
  };
  const pinchMetrics = () => {
    const [a, b] = [...activePointers.values()];
    return {
      distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  };
  const beginPinch = () => {
    drag = null;
    clearExternal();
    if (pointerDrag) {
      pointerDrag = null;
      dragGhost?.remove();
      dragGhost = null;
      clearDropPreview();
      for (const element of canvas.querySelectorAll(".is-dragging")) element.classList.remove("is-dragging");
    }
    suppressClick = true;
    const metrics = pinchMetrics();
    pinch = { distance: metrics.distance, zoom, lastMidX: metrics.midX, lastMidY: metrics.midY };
    for (const id of activePointers.keys()) {
      try { canvas.setPointerCapture(id); } catch { /* synthetic events may not expose a live pointer */ }
    }
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (mode !== "graph" || (event.pointerType === "mouse" && event.button !== 0)) return;
    activePointers.set(pointerKey(event), { x: event.clientX, y: event.clientY });
    if (activePointers.size >= 2) {
      beginPinch();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.target.closest?.('[role="button"], .wb-tree-inline-content, .wb-tree-inline-editor-header')) return;
    closeNodeMenu();
    event.preventDefault();
    drag = { x: event.clientX, y: event.clientY, left: pan.x, top: pan.y };
    try { canvas.setPointerCapture(event.pointerId); } catch { /* synthetic events may not expose a pointer id */ }
  }, true);
  canvas.addEventListener("pointermove", (event) => {
    const key = pointerKey(event);
    if (activePointers.has(key)) activePointers.set(key, { x: event.clientX, y: event.clientY });
    if (activePointers.size >= 2 && pinch) {
      event.preventDefault();
      event.stopPropagation();
      const metrics = pinchMetrics();
      pan.x += metrics.midX - pinch.lastMidX;
      pan.y += metrics.midY - pinch.lastMidY;
      pinch.lastMidX = metrics.midX;
      pinch.lastMidY = metrics.midY;
      resize();
      zoomAt(metrics.midX, metrics.midY, pinch.zoom * (metrics.distance / pinch.distance));
      return;
    }
    if (!drag) return;
    const pageScale = layoutScale(canvas);
    pan = { x: drag.left + (event.clientX - drag.x) / pageScale, y: drag.top + (event.clientY - drag.y) / pageScale };
    resize();
  }, true);
  const endPointer = (event) => {
    activePointers.delete(pointerKey(event));
    if (activePointers.size >= 2) {
      const metrics = pinchMetrics();
      pinch = { distance: metrics.distance, zoom, lastMidX: metrics.midX, lastMidY: metrics.midY };
      return;
    }
    pinch = null;
    if (activePointers.size === 1) {
      const point = [...activePointers.values()][0];
      drag = { x: point.x, y: point.y, left: pan.x, top: pan.y };
      return;
    }
    drag = null;
  };
  canvas.addEventListener("pointerup", endPointer, true);
  canvas.addEventListener("pointercancel", endPointer, true);
  canvas.addEventListener("lostpointercapture", () => { if (activePointers.size < 2) drag = null; });
  canvas.addEventListener("selectstart", (event) => {
    if (drag || pinch || !event.target.closest?.(".wb-tree-inline-content, .wb-tree-inline-editor-header")) event.preventDefault();
  });
  canvas.addEventListener("wheel", (event) => {
    if (!svg || mode !== "graph" || event.target.closest?.(".wb-tree-inline-content, .wb-tree-inline-editor-header")) return;
    event.preventDefault();
    if (drag || pinch) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight || 600 : 1;
    zoomAt(event.clientX, event.clientY, zoom * Math.exp(-Math.max(-500, Math.min(500, event.deltaY * unit)) * 0.002));
  }, { passive: false });
  back.addEventListener("click", () => onBack?.());
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try { await onRefresh?.(); } catch (error) { status.textContent = `刷新失败：${error.message}；保留当前已加载的树。`; }
    finally { refresh.disabled = false; }
  });
  const setMode = (next) => {
    const selected = next === "outline" ? "outline" : "graph";
    if (!disposed && selected !== mode) { mode = selected; draw(); }
  };
  graphView.addEventListener("click", () => setMode("graph"));
  outlineView.addEventListener("click", () => setMode("outline"));
  restore.addEventListener("click", () => { focus = ""; draw(); });
  zoomIn.addEventListener("click", () => { zoom = Math.min(zoom * 1.4, zoomLimit()); resize(); });
  zoomOut.addEventListener("click", () => { zoom = Math.max(zoom / 1.4, 0.15); resize(); });
  fit.addEventListener("click", () => { scaleLocked=false;fitAll=true;zoom = 1; pan = { x: 0, y: 0 }; resize(); });
  findButton.addEventListener("click", () => { findPanel.hidden = !findPanel.hidden; if (!findPanel.hidden) { positionFindPanel(); findInput.focus(); updateFindMatches(); } });
  findClose.addEventListener("click", () => { findPanel.hidden = true; findInput.value = ""; findMatches = []; findIndex = -1; draw(); });
  const runFindInput = () => { findIndex = -1; updateFindMatches(); if (findMatches.length) goToFindMatch(1); };
  const searchBox = bindSearchBox({input:findInput, onInput:runFindInput,
    getOptions: keyword => [...index.values()].filter(node => nodeInFocus(node) && searchableText(node).includes(keyword.trim().toLocaleLowerCase()))
      .map(node => ({id:node.id,label:node.title,description:index.get(node.parent_id)?.title || workspaceTitle || '根级'})),
    onSelect(item) {
      if (!findQuery()) findInput.value = item.label;
      updateFindMatches();
      findIndex = findMatches.findIndex(node => node.id === item.id) - 1;
      goToFindMatch(1);
    }, onSubmit: (_,event) => goToFindMatch(event.shiftKey ? -1 : 1),
    onEscape: () => { findPanel.hidden = true; findButton.focus(); }
  });
  findPrevious.addEventListener("click", () => goToFindMatch(-1));
  findNext.addEventListener("click", () => goToFindMatch(1));
  findSubmit.addEventListener("click", () => { findIndex = -1; goToFindMatch(1); });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  observer?.observe(canvas);
  draw();
  relations?.start();
  return { reveal, waitForDetails:()=>relations?.waitForClose(), dispose: () => { searchBox.dispose(); actionsHost?.replaceChildren(); relations?.dispose(); disposed = true; root.ownerDocument.removeEventListener('pointerdown',repeatTapThroughMenu,true); for(const body of inlineBodies.values())body.wbCellEditor?.dispose(); inlineBodies.clear(); historyGroup.dispose(); expansionGroup.dispose(); clearTimeout(statusTimer); statusObserver?.disconnect(); pointerDrag = null; clearExternal(); dragGhost?.remove(); unsubscribeClipboard(); unregisterSurface(); if (outlineRestoreFrame !== null) window.cancelAnimationFrame?.(outlineRestoreFrame); closeNodeMenu(); observer?.disconnect(); }, editInline:startInline, showDetail, setMode, getState: () => ({ fitAll, findOpen:!findPanel.hidden, findQuery:findInput.value, findIndex, relations:relations?.state(), root: focus, mode, selectedId, zoom, scale:scaleLocked?lastScale:undefined, pan: { ...pan }, outlineScrollTop: mode === "outline" && outlineRestoreFrame === null ? list.scrollTop : outlineScrollTop, collapsed: [...collapsed], expandedContent: [...expandedContent] }) };
}
