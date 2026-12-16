import { confirmWorkbenchAction, openConfigManager } from "/platform/web/pluginConfigManager.mjs?v=20261104-query3";
import { createExpandableToolbar } from "/platform/web/components/expandableToolbar.mjs?v=20261118-card-actions2";
import { createPlanActions } from "/platform/web/planActions.mjs?v=20261117-mindmap1";
import { createTreeWorkspace, filterTree, indexTree, treeEditCopy } from "/platform/web/treeWorkspace.mjs?v=20261204-radial89";
import { createTreeArticleActions } from "/platform/web/treeArticle.mjs?v=20261111-article-frame1";
import { createTransferEnvelope } from '/platform/web/transferBus.mjs';
import { createUiIcon } from "/platform/web/icons.mjs";
import { createEditorAutosave } from './studyEditorAutosave.mjs?v=20261203-feedback80';
import { chooseEditorExit } from './studyEditorExit.mjs';
import { editNodeInline } from './studyNodeInlineEditor.mjs?v=20261204-radial89';
import { createRequestId as requestId } from './studyRequestId.mjs';
import * as markdownTools from "./studyMarkdown.mjs?v=20261127-rel3";
const { renderMarkdown } = markdownTools;
import { createPlanCardList } from "/platform/web/components/planCardList.mjs?v=20261117-mindmap1";
import { createDocumentTab, createWorkspaceModeCapsule } from "/platform/web/components/documentWorkspace.mjs?v=20261108-document-workspace1";
import { LOCATE_EVENT, applyEmphasisClasses, insightSummaryText, nodePomodoroStartPayload, notifyTimeChanged, openEntityLinkDialog, parseEntityRef, rememberTreeNodes, renderInsightSummary, treeNodeRef } from "./studyEntityLinks.mjs?v=20261127-rel3";
import { openNodeScheduleDialog } from "./studySchedule.mjs?v=20261210-plan1";

const REVIEW_COLORING_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-1.2-1-1.6-1-2.6 0-.8.7-1.4 1.6-1.4H16a5 5 0 0 0 5-5c0-4.1-4-7.4-9-7.4z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10.5" cy="7.2" r="1.2"/><circle cx="15" cy="7.6" r="1.2"/></svg>';

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") node.type = "button";
  return node;
}

function iconAction(document, label, icon, className = "", includeText = true) {
  const button = make("button", null, `wb-unified-action ${className}`.trim());
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(createUiIcon(document, icon));
  if (includeText) button.append(make("span", label, "wb-visually-hidden"));
  return button;
}

export async function renderNodeTreePanel(panel, { api, postApi, presentationMode, instanceId, transferBus, slot, interactions, linkageUi = false, exchangeActions }) {
  const articleActions = createTreeArticleActions({ document: panel.ownerDocument, renderMarkdown });
  const undoStack = [], redoStack = [], recorded = new Set();
  let historyBusy = false, pendingHistory = null;
  const recordEdit = (payload, result) => {
    if (result.history_available && payload.operation !== "history" && !recorded.has(payload.request_id)) {
      recorded.add(payload.request_id);
      undoStack.push(payload.request_id); if (undoStack.length > 100) undoStack.shift();
      redoStack.length = 0;
    }
  };
  const originalPostApi = postApi;
  const nodeRequest = (path, payload) => source?.config_id && data?.editing?.provider === "plugin-tree/v1" && path.startsWith("/api/study/knowledge/")
    ? { path: `/api/plugin/config/tree-${path.endsWith("/read") ? "read" : "save"}`, payload: { ...payload, plugin_id: "study.node-tree", module_id: "trees", config_id: source.config_id } }
    : { path, payload };
  const postNode = (path, payload) => { const request = nodeRequest(path, payload); return originalPostApi(request.path, request.payload); };
  postApi = async (path, payload) => {
    const result = await postNode(path, payload);
    if (path === "/api/study/knowledge/save") recordEdit(payload, result);
    return result;
  };
  panel.classList.add("study-tree-panel", "study-tree-workspace");
  const home = make("section");
  home.dataset.helpPage = "plans";
  const header = make("header", null, "study-review-header wb-plan-header-bar");
  const tools = make("div", null, "wb-plan-header-tools");
  const search = make("input", null, "study-mindmap-search"); search.type = "search";
  search.placeholder = "搜索思维导图"; search.setAttribute("aria-label", "搜索思维导图");
  search.dataset.helpAction = "mindmap-search";
  tools.append(search); header.append(make("h3", "思维导图"), tools);
  const visibleEntries = () => entries.filter(entry => entry.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
  const grid = make("div", null, "study-plan-grid");
  home.append(header, grid);
  const viewer = make("section", null, "study-tree-viewer"); viewer.hidden = true;
  const message = make("p", null, "study-tree-status"); message.setAttribute("role", "status");
  panel.replaceChildren(home, viewer, message);
  let entries = [], selectedId = "", data = null, filtered = [], session = null, source = null, busy = false;
  let cardTools = [], expandedId = "", orderChain = Promise.resolve(), orderLoaded = false;
  panel.updatePresentation = (next) => {
    presentationMode = next.presentationMode;
    session?.setMode(presentationMode === "outline" ? "outline" : "graph");
  };
  let messageTimer = null, disposed = false, cancelDelete = null, activeAssetImport = null, activeMarkdownFormatting = null, activeMermaidEditor = null;
  const paneId = instanceId || panel.closest("[data-instance-id]")?.dataset.instanceId;
  const cardList = createPlanCardList({ container: grid,
    storageKey: "study.plan-order:tree:module",
    getSelectedId: () => selectedId, canInteract: () => !busy && !planActions.busy,
    onSelect: id => { selectedId = id; updateLease(); },
    onActivate: () => { void prepare(); },
    onOrderChange: order => persistOrder({ operation: "reorder", order }).catch(error => { throw new Error(`排列已调整，但服务端保存失败：${error.message}`); }),
    onError: error => setMessage(error.message, "error"),
  });
  const persistOrder = change => {
    orderChain = orderChain.catch(() => {}).then(() => postApi("/api/plugin/config/order", {
      plugin_id: "study.node-tree", module_id: "trees", ...change,
    }));
    return orderChain;
  };
  let leasedConfig = "", leaseChain = Promise.resolve();
  const updateLease = (id = selectedId) => {
    if (!paneId) return;
    const previous = leasedConfig; leasedConfig = id;
    leaseChain = leaseChain.catch(() => {}).then(async () => {
      const scope = { plugin_id: "study.node-tree", module_id: "trees", instance_id: paneId };
      if (previous && previous !== id) await postApi("/api/plugin/config/lease", { ...scope, id: previous, release: true });
      if (id) await postApi("/api/plugin/config/lease", { ...scope, id });
    }).catch(error => { if (!disposed) setMessage(`数据使用登记失败：${error.message}`, "error"); });
  };
  const leaseTimer = paneId ? window.setInterval(() => updateLease(), 30000) : null;
  const setMessage = (text = "", state = "") => {
    if (disposed) return;
    if (messageTimer) { window.clearTimeout(messageTimer); messageTimer = null; }
    message.textContent = text;
    message.dataset.state = state;
    message.classList.toggle("is-visible", Boolean(text));
    if (text && state !== "error") {
      messageTimer = window.setTimeout(() => {
        message.textContent = "";
        message.dataset.state = "";
        message.classList.remove("is-visible");
        messageTimer = null;
      }, 2200);
    }
  };
  const page = (target) => {
    activeAssetImport?.dispose(); activeAssetImport = null; activeMermaidEditor?.dispose(); activeMermaidEditor = null;
    syncMermaidTransfer();
    for (const section of [home, viewer]) section.hidden = section !== target;
    panel.classList.toggle("is-browsing-tree", target === viewer);
    setMessage();
    window.dispatchEvent(new Event("resize"));
  };
  const run = async (operation, propagateError = false) => {
    if (busy) return;
    busy = true;
    const controls = [...panel.querySelectorAll("button,select,input")];
    const disabled = controls.map((control) => control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    try { await operation(); } catch (error) { setMessage(`操作失败：${error.message}`, "error"); if (propagateError) throw error; }
    finally {
      busy = false; controls.forEach((control, index) => { control.disabled = disabled[index]; });
    }
  };
  const fetchData = async (request) => {
    if (!request.config_id) throw new Error("请先新建或导入资料，再打开树图。");
    return api(`/api/study/tree?config_id=${encodeURIComponent(request.config_id)}`);
  };
  let localMutationRevision = 0;
  const findLocalNode = (id, roots = data?.roots || []) => {
    const wanted = String(id);
    const stack = [...roots].reverse();
    while (stack.length) {
      const node = stack.pop();
      if (String(node.id) === wanted) return node;
      stack.push(...[...(node.children || [])].reverse());
    }
    return null;
  };
  const materializeNode = (raw) => {
    const id = String(raw.node_id || raw.id);
    const node = { ...raw, id, children: [] };
    node.data = { ...raw, node_id: id };
    return node;
  };
  const rowForNode = (raw) => ({
    ...raw,
    node_id: String(raw.node_id || raw.id),
    parent_id: raw.parent_id ?? null,
    detail_1: raw.answer_md || raw.content_md || "",
  });
  const removeLocalNode = (id, recursive) => {
    const wanted = String(id);
    const victim = findLocalNode(wanted);
    if (!victim) return;
    const parent = victim.parent_id ? findLocalNode(victim.parent_id) : null;
    const siblings = parent ? parent.children : data.roots;
    const position = siblings.findIndex((item) => String(item.id) === wanted);
    if (position < 0) return;
    if (!recursive) {
      const children = victim.children || [];
      for (const child of children) {
        child.parent_id = victim.parent_id ?? null;
        if (child.data) child.data.parent_id = child.parent_id;
      }
      const promoted = new Set(children.map((child) => String(child.id)));
      data.rows = data.rows.map((row) => promoted.has(String(row.node_id)) ? { ...row, parent_id: victim.parent_id ?? null } : row);
      siblings.splice(position, 1, ...children);
    }
    else siblings.splice(position, 1);
    const removed = new Set();
    const collect = (node) => { removed.add(String(node.id)); for (const child of node.children || []) collect(child); };
    if (recursive) collect(victim);
    else removed.add(wanted);
    data.rows = data.rows.filter((row) => !removed.has(String(row.node_id)));
  };
  const applyLocalMutation = ({ operation, savedNode, beforeNode, deleteMode }) => {
    if (!data) return false;
    if (operation === "delete") {
      removeLocalNode(beforeNode?.node_id, deleteMode === "recursive");
      return true;
    }
    const raw = savedNode;
    if (!raw?.node_id) return false;
    const id = String(raw.node_id);
    const existing = findLocalNode(id);
    if (existing) {
      const children = existing.children || [];
      Object.assign(existing, materializeNode(raw), { children });
      data.rows = data.rows.map((row) => String(row.node_id) === id ? rowForNode(raw) : row);
      return true;
    }
    const created = materializeNode(raw);
    const parent = raw.parent_id ? findLocalNode(raw.parent_id) : null;
    const siblings=parent ? parent.children : data.roots;
    const origin=operation==='sibling'?siblings.findIndex(item=>item.id===beforeNode?.node_id):-1;
    if(origin>=0)siblings.splice(origin+1,0,created);else siblings.push(created);
    data.rows.push(rowForNode(raw));
    return true;
  };
  const showLocalMutation = (target, state) => {
    syncTreeRows(data);
    const selectedIds = filtered.map((row) => row.node_id);
    if (target && !selectedIds.includes(target)) selectedIds.push(target);
    const tree = filterTree(data.roots, selectedIds);
    showTree(tree.roots, state?.root || "", state);
  };
  const currentTreeState = () => session?.getState?.() || { mode: "graph", collapsed: [], expandedContent: [], zoom: 1, pan: { x: 0, y: 0 }, outlineScrollTop: 0 };
  const applyLocalPlacement = (sourceId, targetId, placement) => {
    const sourceNode = findLocalNode(sourceId);
    const targetNode = findLocalNode(targetId);
    if (!sourceNode || !targetNode || String(sourceId) === String(targetId)) return false;
    let ancestor = targetNode;
    while (ancestor) {
      if (String(ancestor.id) === String(sourceId)) return false;
      ancestor = ancestor.parent_id ? findLocalNode(ancestor.parent_id) : null;
    }
    const oldParent = sourceNode.parent_id ? findLocalNode(sourceNode.parent_id) : null;
    const oldSiblings = oldParent ? oldParent.children : data.roots;
    const oldIndex = oldSiblings.findIndex((node) => String(node.id) === String(sourceId));
    if (oldIndex < 0) return false;
    oldSiblings.splice(oldIndex, 1);
    if (placement === "inside") {
      targetNode.children ||= [];
      targetNode.children.push(sourceNode);
      sourceNode.parent_id = String(targetNode.id);
    } else {
      const parent = targetNode.parent_id ? findLocalNode(targetNode.parent_id) : null;
      const siblings = parent ? parent.children : data.roots;
      let index = siblings.findIndex((node) => String(node.id) === String(targetId));
      if (placement === "after") index += 1;
      siblings.splice(Math.max(0, index), 0, sourceNode);
      sourceNode.parent_id = parent ? String(parent.id) : null;
    }
    data.rows = data.rows.map((row) => String(row.node_id) === String(sourceId) ? { ...row, parent_id: sourceNode.parent_id } : row);
    return true;
  };
  const revalidateInBackground = (token, state) => {
    void fetchData({ ...source }).then((next) => {
      if (disposed || token !== localMutationRevision || viewer.hidden) return;
      data = next;
      // Use the live viewport state: validation may finish after the user
      // pans, zooms, collapses, or performs another mutation.
      const latestState = session?.getState?.() || state;
      showLocalMutation(latestState?.selectedId || "", latestState);
      setMessage("树数据已完成后台校验", "success");
    }).catch((error) => {
      if (!disposed && token === localMutationRevision) setMessage(`后台校验失败：${error.message}`, "error");
    });
  };
  const prepare = () => run(async () => {
    const request = { config_id: selectedId };
    const next = await fetchData(request);
    if (disposed) return;
    indexTree(next.roots);
    if (source?.config_id !== selectedId) { undoStack.length = 0; redoStack.length = 0; recorded.clear(); pendingHistory = null; }
    data = next; source = request;
    syncTreeRows(next);
    // Empty maps also open directly so the user can add their first node.
    showTree(next.roots);
    if (next.validation?.warnings?.length) setMessage(next.validation.warnings.join("；"), "warning");
    cardList.setOrder([selectedId, ...cardList.ordered(entries).map(entry => entry.id).filter(id => id !== selectedId)]);
    renderCards();
    try { await persistOrder({ operation: "open", id: selectedId }); }
    catch (error) { setMessage(`导图已打开，但最近顺序未保存：${error.message}`, "error"); }
  });
  const syncTreeRows = next => { filtered = next.rows; };
  const renderCards = () => {
    cardList.beforeRender();
    for (const tool of cardTools.splice(0)) tool.dispose();
    grid.replaceChildren();
    if (!entries.length) {
      const empty = make("div", null, "wb-data-empty");
      empty.append(make("p", "还没有思维导图"));
      for (const [text, action] of [["新建资料", "new"], ["导入资料包", "import"]]) {
        if (exchangeActions && action === "import") continue;
        const button = make("button", text); button.addEventListener("click", () => { void planActions.invoke(action, "", button).catch(error => setMessage(error.message, "error")); }); empty.append(button);
      }
      grid.append(empty);
    }
    if (entries.length && !visibleEntries().length) grid.append(make("p", "没有匹配的思维导图", "wb-data-empty"));
    for (const entry of cardList.ordered(visibleEntries())) {
      const card = make("article", null, `metric-card study-plan-card${entry.id === selectedId ? " is-selected" : ""}`);
      const choose = make("button", entry.name, "study-plan-select"); choose.setAttribute("aria-pressed", String(entry.id === selectedId));
      card.append(choose);
      const settings = iconAction(panel.ownerDocument, `设置：${entry.name}`, "settings", "", false);
      settings.dataset.helpAction = "mindmap-settings";
      const actions = make("div", null, "study-mindmap-card-actions");
      for (const [action, icon, label] of [["copy", "copy", "复制"], ["edit", "edit", "编辑"], ["export", "export", "导出"], ["delete", "delete", "删除"]]) {
        if (exchangeActions && action === "export") continue;
        const button = iconAction(panel.ownerDocument, label, icon, action === "delete" ? "is-danger" : "", false);
        button.dataset.planAction = action; button.dataset.helpAction = `plan-${action}`;
        button.addEventListener("click", () => {
          if (busy || planActions.busy) return;
          cardList.select(entry.id);
          void planActions.invoke(action, entry.id, button).catch(error => setMessage(error.message, "error"));
        });
        actions.append(button);
      }
      const disclosure = createExpandableToolbar({ document: panel.ownerDocument, trigger: settings, content: actions, label: `${entry.name}操作`, anchor: "end" });
      disclosure.element.classList.add("study-mindmap-card-toolbar");
      disclosure.setExpanded(entry.id === expandedId, { animate: false });
      settings.addEventListener("click", () => {
        expandedId = disclosure.expanded ? entry.id : "";
        for (const tool of cardTools) if (tool !== disclosure) tool.setExpanded(false);
      });
      disclosure.element.addEventListener("keydown", event => {
        if (event.key === "Escape" && !disclosure.expanded && expandedId === entry.id) expandedId = "";
      });
      cardTools.push(disclosure); card.append(disclosure.element);
      grid.append(card);
      cardList.bind(card, entry.id);
    }
  };
  const reload = async () => {
    await orderChain.catch(() => {});
    const payload = await api("/api/plugin/configs?plugin_id=study.node-tree&module_id=trees");
    if (disposed) return;
    entries = payload.configs;
    if (payload.moduleOrder) {
      if (!orderLoaded && !payload.moduleOrder.persisted) {
        let legacy = cardList.getOrder();
        try { if (!legacy.length) legacy = JSON.parse(window.localStorage.getItem(`study.plan-order:tree:${paneId || "default"}`) || "[]"); } catch { legacy = []; }
        if (Array.isArray(legacy) && legacy.length) {
          const valid = new Set(entries.map(entry => entry.id));
          const order = [...new Set([...legacy.filter(id => valid.has(id)), ...payload.moduleOrder.order])];
          try { await persistOrder({ operation: "reorder", order }); payload.moduleOrder.order = order; }
          catch (error) { setMessage(`旧排列未能保存：${error.message}`, "error"); }
        }
      }
      cardList.setOrder(payload.moduleOrder.order);
    }
    orderLoaded = true;
    if (!entries.some((entry) => entry.id === selectedId)) selectedId = cardList.ordered(entries)[0]?.id || "";
    updateLease();
    renderCards();
  };
  const deletePlan = async (entry) => run(async () => {
    const accepted = await confirmWorkbenchAction({
      title: `移除“${entry.name}”的当前显示？`,
      message: "移除这份显示配置，资料表、知识内容和学习历史保留。以后可以重新绑定这份资料。",
      confirmLabel: "移除当前显示",
    });
    if (!accepted) return;
    await postApi("/api/plugin/config/delete", { plugin_id: "study.node-tree", module_id: "trees", id: entry.id, revision: entry.revision });
    await reload();
    setMessage("思维导图显示已移除。", "success");
  });
  let editorGeneration = 0, activeAutosave=null, pendingInlineDraft=null, inlineReading=false;
  const beginInlineCreation=async(operation,node)=>{
    if(inlineReading)return;inlineReading=true;++localMutationRevision;
    let baseline;
    try{baseline=await postApi('/api/study/knowledge/read',{node_id:node.id});}finally{inlineReading=false;}
    if(disposed)return;
    const id=`draft:${requestId()}`,state=currentTreeState();
    const raw={node_id:id,title:'新主题',content_md:'',parent_id:operation==='child'?baseline.node.node_id:baseline.node.parent_id,item_type:'topic',role:'outline'};
    pendingInlineDraft={id,operation,source:node,baseline};
    applyLocalMutation({operation,savedNode:raw,beforeNode:baseline.node});
    state.expandedContent=[...new Set([...state.expandedContent,id])];state.collapsed=state.collapsed.filter(key=>key!==raw.parent_id);
    showLocalMutation(id,state);await session.editInline(id);
  };
  const editInlineNode = async (node,body,{field='body'}={}) => {
    if(inlineReading)return;inlineReading=true;++localMutationRevision;
    const originalSession=session;
    const draft=pendingInlineDraft?.id===node.id?pendingInlineDraft:null;
    let baseline;
    try{baseline=draft?.baseline||await postApi('/api/study/knowledge/read',{node_id:node.id});}finally{inlineReading=false;}
    if(disposed||session!==originalSession||!body.isConnected||viewer.querySelector('.study-tree-editor'))return;
    let operation=draft?.operation||'content';const sourceNode=draft?.source||node;
    const requests=new Map();
    const clearDraft=()=>{if(draft){removeLocalNode(draft.id,true);pendingInlineDraft=null;}};
    editNodeInline(body,{title:draft?'新主题':baseline.node.title,content:draft?'':baseline.node.content_md,isNew:Boolean(draft),field,renderMarkdown,
      save:async(value,id)=>{
        if(!requests.has(id))requests.set(id,{operation,node_id:baseline.node.node_id,version:baseline.version,request_id:id,...value});
        const result=await postApi('/api/study/knowledge/save',requests.get(id));
        baseline=result;operation='content';return result;
      },
      onSaved:saved=>{
        if(disposed||session!==originalSession)return;
        const state=currentTreeState(),token=++localMutationRevision;
        clearDraft();const id=saved.node.node_id;
        state.selectedId=id;state.expandedContent=[...new Set([...state.expandedContent,id])];
        applyLocalMutation({operation:draft?.operation||operation,savedNode:saved.node,beforeNode:draft?.baseline.node});
        showLocalMutation(id,state);revalidateInBackground(token,state);
        setMessage('节点已保存。','success');
      },
      onCancel:()=>{if(disposed||session!==originalSession)return;const state=currentTreeState();clearDraft();showLocalMutation(sourceNode.id,state);},
      onExpand:value=>{
        const state=currentTreeState();clearDraft();showLocalMutation(sourceNode.id,state);
        void editNode(operation,sourceNode,{baseline,draft:value,startEditing:true});
      },
    });
  };
  const editNode = async (operation, node, initial={}) => {
    activeAutosave?.dispose();activeAutosave=null;
    activeAssetImport?.dispose(); activeAssetImport = null; activeMermaidEditor?.dispose(); activeMermaidEditor = null;
    const generation = ++editorGeneration;
    const originalSession = session;
    const state = session.getState();
    // New topics are named after the action, never after the origin node.
    const editCopy = treeEditCopy(operation, { node, doc: panel.ownerDocument });
    const editor = make("form", null, "study-tree-editor");
    editor.dataset.helpPage = "node-edit";
    const editorHeader = make("header", null, "wb-tree-header wb-node-editor-header");
    const cancel = iconAction(panel.ownerDocument, "取消并返回", "back");
    const save = iconAction(panel.ownerDocument, "保存", "check", "primary"); save.type = "submit"; save.disabled = true;
    const editorActions = make("div", null, "wb-unified-action-bar study-tree-editor-actions");
    // Navigation/save stay left, formatting tools occupy the scrollable
    // centre, and presentation modes stay right.
    const editorNavigation = make("div", null, "wb-tree-navigation study-tree-editor-navigation");
    editorNavigation.append(cancel, save);
    const notice = make("p", "正在读取节点…", "study-tree-editor-hint");
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    const setEditorNotice = (text, state = "") => {
      notice.textContent = text;
      notice.title = text;
      if (state) notice.dataset.state = state;
      else delete notice.dataset.state;
    };
    const editorTab = createDocumentTab(panel.ownerDocument, {
      title: editCopy.tabTitle,
      label: "节点", icon: "review", onClose: () => cancel.click(),
    });
    editorTab.element.classList.add("wb-tree-context-title", "study-tree-editor-tab");
    const editorModesCapsule = createWorkspaceModeCapsule(panel.ownerDocument, {
      label: "节点内容状态", active: "preview",
      items: [{ id: "edit", label: "编辑内容", icon: "edit", includeText: true }, { id: "preview", label: "预览 Markdown", icon: "review", includeText: true }],
      onChange: next => setPreviewing(next === "preview"),
    });
    const editorModes = editorModesCapsule.element;
    editorModes.classList.add("study-tree-editor-mode-switch");
    const editButton = editorModes.querySelector('[aria-label="编辑内容"]');
    const previewButton = editorModes.querySelector('[aria-label="预览 Markdown"]');
    const editorTabRow = make("div", null, "wb-node-editor-tab-row");
    editorTabRow.append(editorTab.element, notice);
    const editorToolbar = make("div", null, "wb-tree-toolbar wb-node-editor-toolbar");
    editorToolbar.append(editorNavigation, editorActions, editorModes);
    editorHeader.append(editorTabRow, editorToolbar);
    const note = make("div", null, "study-tree-note");
    note.setAttribute("role", "group");
    note.setAttribute("aria-label", "节点笔记");
    const titleEl = make("div", null, "study-tree-note-title is-empty");
    titleEl.setAttribute("contenteditable", "true");
    titleEl.setAttribute("role", "textbox");
    titleEl.setAttribute("aria-multiline", "false");
    titleEl.setAttribute("aria-label", "编辑节点标题");
    titleEl.dataset.placeholder = editCopy.titlePlaceholder;
    const bodyEl = make("div", null, "study-tree-note-body is-empty");
    bodyEl.setAttribute("contenteditable", "true");
    bodyEl.setAttribute("role", "textbox");
    bodyEl.setAttribute("aria-multiline", "true");
    bodyEl.setAttribute("aria-label", "编辑节点 Markdown");
    bodyEl.dataset.placeholder = "正文";
    note.append(titleEl, bodyEl);
    const rendered = make("div", null, "study-tree-editor-preview");
    const previewTitle = make("h2", editCopy.emptyTitle, "study-tree-preview-title is-empty");
    const previewBody = make("div", null, "study-tree-preview-body");
    rendered.append(previewTitle, previewBody);
    const modeHint=make('aside',null,'study-tree-mode-hint');modeHint.hidden=true;modeHint.setAttribute('role','status');
    modeHint.append(make('span','当前为浏览模式，点击铅笔后可编辑正文。'));
    const enterEdit=make('button','编辑正文');enterEdit.className='primary';
    enterEdit.addEventListener('click',()=>{setPreviewing(false);bodyEl.focus();});
    const dismissHint=make('button','×');dismissHint.setAttribute('aria-label','关闭浏览模式提示');
    dismissHint.addEventListener('click',()=>{modeHint.hidden=true;});
    modeHint.append(enterEdit,dismissHint);editorHeader.append(modeHint);
    editor.append(editorHeader, note, rendered);
    const readMultiline = (el) => {
      const parts = [];
      const ensureBreak = () => { if (parts.length && !parts[parts.length - 1].endsWith("\n")) parts.push("\n"); };
      const walk = (node) => {
        if (node.nodeType === 3) { parts.push(node.textContent.replace(/\u00a0/g, " ")); return; }
        if (node.nodeType !== 1) return;
        if (node.nodeName === "BR") { parts.push("\n"); return; }
        const block = /^(DIV|P|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE)$/.test(node.nodeName);
        if (block) ensureBreak();
        for (const child of node.childNodes) walk(child);
        if (block) ensureBreak();
      };
      for (const child of el.childNodes) walk(child);
      return parts.join("").replace(/\n+$/, "");
    };
    const setMultiline = (el, value) => {
      const text = String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "");
      el.replaceChildren();
      if (!text) return;
      text.split("\n").forEach((line, index) => {
        if (index) el.append(document.createElement("br"));
        if (line) el.append(document.createTextNode(line));
      });
    };
    const titleText = () => (titleEl.textContent || "").replace(/\u00a0/g, " ");
    const bodyText = () => readMultiline(bodyEl);
    const titleCaretOffset = () => {
      const selection = window.getSelection?.();
      if (!selection?.rangeCount || !titleEl.contains(selection.anchorNode)) return titleText().length;
      const probe = selection.getRangeAt(0).cloneRange();
      probe.selectNodeContents(titleEl); probe.setEnd(selection.anchorNode, selection.anchorOffset);
      return probe.toString().length;
    };
    const moveTitleRemainderToBody = () => {
      const raw = titleText();
      const offset = Math.max(0, Math.min(raw.length, titleCaretOffset()));
      const title = raw.slice(0, offset).replace(/\s+$/, "");
      const remainder = raw.slice(offset).replace(/^\s+/, "");
      titleEl.textContent = title;
      if (remainder) {
        const existing = bodyText();
        setMultiline(bodyEl, existing ? `${remainder}\n${existing}` : remainder);
      }
      syncEmpty(); placeCaret(bodyEl, false);
    };
    const syncEmpty = () => {
      titleEl.classList.toggle("is-empty", !titleText().trim());
      bodyEl.classList.toggle("is-empty", !bodyText().trim());
    };
    const fillNote = (title, body) => { titleEl.textContent = title || ""; setMultiline(bodyEl, body || ""); syncEmpty(); };
    const placeCaret = (el, atEnd) => {
      el.focus();
      const selection = window.getSelection?.();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(!atEnd);
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const paintNotePreview = () => {
      const title = titleText().trim();
      previewTitle.textContent = title || editCopy.emptyTitle;
      previewTitle.classList.toggle("is-empty", !title);
      const body = bodyText();
      if (!body.trim()) {
        previewBody.className = "study-tree-preview-body";
        previewBody.replaceChildren(make("span", "正文", "study-md-empty"));
      } else renderMarkdown(body, previewBody);
    };
    const setPreviewing = (next) => {
      modeHint.hidden=true;
      previewButton.setAttribute("aria-pressed", String(next));
      editButton.setAttribute("aria-pressed", String(!next));
      editorModesCapsule.setActive(next ? "preview" : "edit");
      previewButton.title = next ? "正在预览，点击后编辑" : "预览 Markdown";
      editButton.title = next ? "编辑 Markdown" : "正在编辑";
      note.hidden = next;
      rendered.hidden = !next;
      if (next) paintNotePreview();
    };
    const lockNote = (locked) => {
      const value = locked ? "false" : "true";
      for (const el of [titleEl, bodyEl]) {
        el.contentEditable = value;
        el.setAttribute("contenteditable", value);
      }
    };
    setPreviewing(true);
    const oldSections = [...viewer.children]; oldSections.forEach((section) => { section.hidden = true; });
    viewer.append(editor);
    let baseline = null, saving = false, finishingSave=false, payload = null, saved = null, autoResult=null;
    const valid = () => !disposed && generation === editorGeneration && originalSession === session && !viewer.hidden;
    const markdownFormatting = activeMarkdownFormatting = markdownTools.attachMarkdownFormatting?.(editorActions, {
      getEditor: () => bodyEl,
      onInput: () => { syncEmpty(); paintNotePreview(); },
    });
    const mermaidEditor = activeMermaidEditor = markdownTools.attachMermaidEditor?.(editorActions, {
      getEditor: () => bodyEl,
      onInput: () => { syncEmpty(); paintNotePreview(); },
      dropTarget: editor,
      isActive: () => valid() && editor.isConnected && Boolean(baseline) && !saving && !payload,
      onStatus: message => setEditorNotice(message),
    });
    const assetImport = activeAssetImport = markdownTools.attachAssetImport?.(editorActions, {
      getText: bodyText,
      setText: value => { setMultiline(bodyEl, value); syncEmpty(); paintNotePreview(); },
      getEditor: () => bodyEl,
      isActive: () => valid() && editor.isConnected && Boolean(baseline) && !saving && !payload,
      onStatus: message => setEditorNotice(message),
      iconName: "image",
      label: "放入插件",
      title: "选择文件并放入当前插件正文",
    });
    if (assetImport?.button) editorActions.append(assetImport.button);
    let closing = false;
    const close = async () => {
      if (saving || finishingSave || closing || !valid()) return;
      const originalTitle = operation === "content" ? (baseline?.node.title || "").trim() : "";
      const originalBody = operation === "content" ? String(baseline?.node.content_md || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "") : "";
      const changed = baseline && (bodyText() !== originalBody || titleText().trim() !== originalTitle);
      if(!changed&&!payload&&!activeAutosave?.pending&&autoResult){saved=autoResult;finishEditor();await refreshTreeAfterSaveLocal(saved.node.node_id);return;}
      closing = true;
      try {
        if (payload || changed || activeAutosave?.pending) {
          const choice=await chooseEditorExit({document:panel.ownerDocument,owner:editor});
          if(choice==='continue')return;
          if(choice==='save'){closing=false;await runSave();return;}
        }
      } finally { closing = false; }
      if (!valid() || saving) return;
      activeAutosave?.dispose();activeAutosave=null; ++editorGeneration; markdownFormatting?.dispose(); if (activeMarkdownFormatting === markdownFormatting) activeMarkdownFormatting = null; mermaidEditor?.dispose(); if (activeMermaidEditor === mermaidEditor) activeMermaidEditor = null; assetImport?.dispose(); syncMermaidTransfer(); editor.remove();
      const browser = viewer.querySelector(".wb-tree-browser"); if (browser) browser.hidden = false;
      [...viewer.querySelectorAll(".wb-tree-graph-node")].find((element) => element.dataset.nodeId === node.id)?.focus();
    };
    const postWithTimeout = async (path, body, ms = 45000) => {
      const request = nodeRequest(path, body);
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), ms);
      try {
        const response = await fetch(request.path, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify(request.payload),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
        return data;
      } catch (error) {
        if (error.name === "AbortError") throw new Error("请求超过 45 秒，请检查网络或稍后重试。");
        throw error;
      } finally {
        window.clearTimeout(timer);
      }
    };
    const finishEditor = () => {
      activeAutosave?.dispose();activeAutosave=null;
      ++editorGeneration;
      markdownFormatting?.dispose(); if (activeMarkdownFormatting === markdownFormatting) activeMarkdownFormatting = null; mermaidEditor?.dispose(); if (activeMermaidEditor === mermaidEditor) activeMermaidEditor = null;
      assetImport?.dispose();
      syncMermaidTransfer();
      editor.remove();
      const browser = viewer.querySelector(".wb-tree-browser");
      if (browser) browser.hidden = false;
    };
    const refreshTreeAfterSave = async (target) => {
      const token = localMutationRevision;
      const next = await fetchData({ ...source });
      if (disposed || token !== localMutationRevision || viewer.hidden) return;
      data = next;
      syncTreeRows(next);
      const newTree = filterTree(next.roots, [...filtered.map((row) => row.node_id), target]);
      const newIndex = indexTree(newTree.roots);
      const ancestors = new Set();
      let parent = newIndex.get(target);
      while (parent) { ancestors.add(parent.id); parent = newIndex.get(parent.parent_id); }
      state.selectedId = target;
      state.collapsed = state.collapsed.filter((key) => !ancestors.has(key));
      if (operation === "content") state.expandedContent = [...new Set([...state.expandedContent, target])];
      if (state.root && !ancestors.has(state.root)) state.root = "";
      showTree(newTree.roots, state.root, state);
      setMessage(filtered.some((row) => row.node_id === target) ? "已保存。" : "已保存，并临时显示新节点及其祖先；原预览筛选条件未改变。", "success");
    };
    const refreshTreeAfterSaveLocal = async (target) => {
      const token = ++localMutationRevision;
      const localState = { ...state, collapsed: [...state.collapsed], expandedContent: [...state.expandedContent] };
      const applied = applyLocalMutation({ operation, savedNode: saved?.node, beforeNode: baseline?.node });
      if (!applied) return refreshTreeAfterSave(target);
      localState.selectedId = target;
      if (operation === "content") localState.expandedContent = [...new Set([...localState.expandedContent, target])];
      showLocalMutation(target, localState);
      setMessage("已保存，本地可见，正在后台校验", "pending");
      revalidateInBackground(token, localState);
    };
    cancel.addEventListener("click", close);
    editor.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(); } });
    titleEl.addEventListener("beforeinput", (event) => {
      if (titleEl.getAttribute("contenteditable") === "false") return;
      if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
        event.preventDefault(); moveTitleRemainderToBody();
      }
    });
    titleEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); moveTitleRemainderToBody(); }
    });
    bodyEl.addEventListener("keydown", (event) => {
      if (event.key !== "Backspace" || event.isComposing || bodyText()) return;
      const selection = window.getSelection?.();
      if (!selection?.rangeCount || !selection.getRangeAt(0).collapsed || !bodyEl.contains(selection.anchorNode)) return;
      const probe = selection.getRangeAt(0).cloneRange();
      probe.selectNodeContents(bodyEl);
      probe.setEnd(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
      if (probe.toString() !== "") return;
      event.preventDefault();
      placeCaret(titleEl, true);
    });
    titleEl.addEventListener("input", (event) => {
      if (!event.isComposing) {
        const raw = readMultiline(titleEl);
        const splitAt = raw.indexOf("\n");
        if (splitAt >= 0) {
          titleEl.textContent = raw.slice(0, splitAt).replace(/\s+$/, "");
          const rest = raw.slice(splitAt + 1).replace(/\s+$/, "");
          if (rest) setMultiline(bodyEl, bodyText() ? `${rest}\n${bodyText()}` : rest);
          placeCaret(bodyEl, false);
        }
      }
      syncEmpty();
    });
    bodyEl.addEventListener("input", syncEmpty);
    note.addEventListener("paste", (event) => {
      if (titleEl.getAttribute("contenteditable") === "false") return;
      const imageItem = [...(event.clipboardData?.items || [])].find(item => /^image\//.test(item.type || ""));
      if (imageItem) {
        const file = imageItem.getAsFile?.();
        event.preventDefault();
        if (file && assetImport?.importFile) void assetImport.importFile(file);
        else setEditorNotice("图片已读取，但当前资料库存储尚未就绪；请先使用“插入图片”启用存储。", "error");
        return;
      }
      const raw = event.clipboardData?.getData("text/plain");
      if (typeof raw !== "string" || raw === "") return;
      event.preventDefault();
      const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const splitAt = text.indexOf("\n");
      const inTitle = titleEl.contains(event.target);
      if (splitAt >= 0 && !titleText().trim() && !bodyText().trim()) {
        titleEl.textContent = text.slice(0, splitAt).trim();
        setMultiline(bodyEl, text.slice(splitAt + 1));
        syncEmpty();
        placeCaret(bodyEl, true);
        return;
      }
      const selection = window.getSelection?.();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const target = inTitle ? titleEl : bodyEl;
      const insert = inTitle ? text.slice(0, splitAt >= 0 ? splitAt : text.length) : text;
      if (range && target.contains(range.startContainer)) {
        range.deleteContents();
        const lines = insert.split("\n");
        const fragment = document.createDocumentFragment();
        let last = null;
        lines.forEach((line, index) => {
          if (index) last = fragment.appendChild(document.createElement("br"));
          if (line) last = fragment.appendChild(document.createTextNode(line));
        });
        range.insertNode(fragment);
        if (last) { range.setStartAfter(last); range.collapse(true); selection.removeAllRanges(); selection.addRange(range); }
      } else if (inTitle) titleEl.textContent += insert;
      else setMultiline(bodyEl, `${bodyText()}${bodyText() && insert ? "\n" : ""}${insert}`);
      if (inTitle && splitAt >= 0) {
        const rest = text.slice(splitAt + 1).replace(/\s+$/, "");
        if (rest) {
          const existing = bodyText();
          setMultiline(bodyEl, existing ? `${existing}\n${rest}` : rest);
        }
      }
      syncEmpty();
    });
    previewButton.addEventListener("click", () => {
      // The shared mode capsule already updates the presentation before this
      // listener runs. Do not derive the next state from `rendered.hidden`
      // here, or the preview click would immediately toggle itself back.
      setPreviewing(true);
    });
    editButton.addEventListener("click", () => {
      setPreviewing(false);
      (titleText().trim() ? bodyEl : titleEl).focus();
    });
    rendered.addEventListener("click", (event) => {
      if (event.target.closest("a, button")) return;
      const selection = window.getSelection?.();
      if (selection && !selection.isCollapsed) return;
      if(titleText().trim()||bodyText().trim()){modeHint.hidden=false;return;}
      setPreviewing(false);
      titleEl.focus();
    });
    const runSave = async () => {
      if (saving || finishingSave || !baseline || !valid()) return;
      const title = titleText().trim();
      if (!title) { setEditorNotice("请填写主题标题。", "error"); setPreviewing(false); titleEl.focus(); return; }
      if (title.length > 500) { setEditorNotice("标题不能超过 500 字。", "error"); setPreviewing(false); titleEl.focus(); return; }
      if (bodyText().length > 200000) { setEditorNotice("正文不能超过 200000 字。", "error"); setPreviewing(false); bodyEl.focus(); return; }
      finishingSave = true; save.disabled = true; cancel.disabled = true; previewButton.disabled = true; editButton.disabled = true;
      lockNote(true);
      setEditorNotice(activeAutosave?.busy||activeAutosave?.pending?"正在确认自动保存，随后保存并返回…":"正在保存并返回…", "pending");
      try {
        // Claim the manual action before waiting. Click and submit must not
        // launch two finish flows while an automatic request is in flight.
        if(activeAutosave?.busy||activeAutosave?.pending)await activeAutosave.flush({force:true});
        if (!valid()) return;
        saving=true;
        const commitPayload=async()=>{
          const result=await postWithTimeout("/api/study/knowledge/save",payload);
          if(!valid())return false;
          recordEdit(payload,result);saved=result;baseline=result;payload=null;
          return true;
        };
        // Confirm an uncertain old snapshot using its original request ID
        // before saving text typed after that attempt with the new version.
        if(payload&&!await commitPayload())return;
        const baselineBody=String(baseline.node.content_md||'').replace(/\r\n?/g,'\n').replace(/\n+$/,'');
        const unchanged=titleText().trim()===(baseline.node.title||'').trim()&&bodyText()===baselineBody;
        if(!unchanged||(operation!=='content'&&!saved)){
          payload={operation:saved?'content':operation,node_id:baseline.node.node_id,version:baseline.version,request_id:requestId(),title:titleText().trim(),content_md:bodyText()};
          if(!await commitPayload())return;
        }
        saved ||= autoResult||baseline;
        const target = saved.node.node_id;
        setEditorNotice("已保存，正在返回树图…", "success");
        finishEditor();
        try {
          await refreshTreeAfterSaveLocal(target);
        } catch (error) {
          setMessage(`节点已保存，但树图刷新失败：${error.message}。请点工具栏「刷新」。`, "error");
        }
      } catch (error) {
        setEditorNotice(`保存未确认，草稿已保留：${error.message}`, "error");
        save.title = "重试保存";save.setAttribute('aria-label','重试保存');
      } finally {
        saving = false; finishingSave=false; save.disabled = false; cancel.disabled = false; previewButton.disabled = false; editButton.disabled = false;
        lockNote(false);
      }
    };
    save.addEventListener("click", event => { event.preventDefault(); void runSave(); });
    editor.addEventListener("submit", (event) => { event.preventDefault(); void runSave(); });
    try {
      baseline = initial.baseline || await postApi("/api/study/knowledge/read", { node_id: node.id });
      if (!valid()) return;
      fillNote(initial.draft?.title ?? (operation === "content" ? baseline.node.title : ""), initial.draft?.content_md ?? (operation === "content" ? baseline.node.content_md : ""));
      editorTab.setTitle(treeEditCopy(operation, { node: baseline.node, doc: panel.ownerDocument }).tabTitle);
      if(operation==='content'){
        let composing=false;
        editor.addEventListener('compositionstart',()=>{composing=true;});editor.addEventListener('compositionend',()=>{composing=false;});
        activeAutosave=createEditorAutosave({view:window,
          capture:()=>({title:titleText().trim(),content_md:bodyText()}),
          ready:()=>valid()&&!saving&&!payload&&!composing&&titleText().trim().length>0&&titleText().trim().length<=500&&bodyText().length<=200000,
          commit:(snapshot,id)=>postWithTimeout('/api/study/knowledge/save',{operation:'content',node_id:baseline.node.node_id,version:baseline.version,request_id:id,...snapshot}),
          accept:(result,snapshot,id)=>{recordEdit({operation:'content',node_id:baseline.node.node_id,request_id:id,...snapshot},result);baseline=result;autoResult=result;setEditorNotice('已自动保存','success');},
          onError:error=>setEditorNotice(`自动保存未确认，正文保留，请检查网络或版本冲突：${error.message}`,'error'),
        });
      }
      const place = operation === "child" ? "新增在此节点下" : operation === "sibling" ? "新增到此节点的真实父级下，不是临时浏览根" : "保存标题和正文，允许空内容";
      setEditorNotice(`当前节点：${baseline.node.title}；${place}。新增主题不会自动生成复习卡；已有卡片只同步标题和正文。打开后先预览，第一行是标题，换行后是正文。`);
      save.disabled = false;
      setPreviewing(!initial.startEditing);
      syncMermaidTransfer();
    } catch (error) { if (valid()) setEditorNotice(`读取失败：${error.message}`, "error"); }
  };
  const replayHistory = async (from, to) => {
    if (disposed || historyBusy || !from.length) return;
    historyBusy = true;
    const state = currentTreeState();
    const token = ++localMutationRevision;
    try {
      const target = from.at(-1);
      if (pendingHistory?.target !== target) pendingHistory = { target, id: requestId() };
      const id = pendingHistory.id;
      await postNode("/api/study/knowledge/save", {
        operation: "history", target_request_id: target, request_id: id,
      });
      if (disposed) return;
      from.pop(); to.push(id);
      pendingHistory = null;
      const next = await fetchData({ ...source });
      if (disposed || token !== localMutationRevision || viewer.hidden) return;
      data = next; syncTreeRows(next);
      const latest = session?.getState?.() || state;
      const result = filterTree(next.roots, filtered.map((row) => row.node_id));
      if (latest.root && !indexTree(result.roots).has(latest.root)) latest.root = "";
      showTree(result.roots, latest.root || "", latest);
      setMessage("操作已完成。", "success");
    } catch (error) {
      if (!disposed && !pendingHistory) {
        // The history write succeeded; retain the new stack even if loading
        // failed, and refresh only through the toolbar on retry.
        showTree(filterTree(data.roots, filtered.map((row) => row.node_id)).roots, state.root, state);
        setMessage("操作已完成，但视图刷新失败，请刷新树图：" + error.message, "error");
      } else throw error;
    } finally { historyBusy = false; }
  };
  let pendingPaste = null, pasteBusy = false;
  const copyTreeNode = async node => {
    const configId = source?.config_id;
    if (!configId || disposed) throw new Error('请先打开一个树方案');
    const snapshot = await originalPostApi('/api/plugin/config/tree-copy', {
      plugin_id: 'study.node-tree', module_id: 'trees', config_id: configId, node_id: node.id,
    });
    return createTransferEnvelope('workbench.tree/subtree', { token: snapshot.token, title: snapshot.title, count: snapshot.count });
  };
  const pasteTreeNode = async (envelope, parentId = null) => {
    if (pasteBusy || busy || historyBusy || disposed || viewer.hidden || panel.querySelector('.study-tree-editor')) throw new Error('请等待当前树操作完成');
    if (envelope?.type !== 'workbench.tree/subtree') throw new Error('复制内容不是树节点');
    const configId = source?.config_id, config = entries.find(entry => entry.id === configId);
    if (!config) throw new Error('请重新打开目标树');
    if (pendingPaste && (pendingPaste.payload.config_id !== configId || pendingPaste.payload.token !== envelope.payload.token || (pendingPaste.payload.parent_id || null) !== parentId)) {
      throw new Error('上次粘贴尚未确认，请先用原复制内容重试');
    }
    const state = currentTreeState(), originalSession = session;
    const stillHere = () => !disposed && source?.config_id === configId && !viewer.hidden && session === originalSession;
    pendingPaste ||= { payload: { plugin_id: 'study.node-tree', module_id: 'trees', config_id: configId,
      revision: config.revision, token: envelope.payload.token, parent_id: parentId, request_id: requestId() } };
    const pending = pendingPaste;
    pasteBusy = true;
    try {
      const result = await originalPostApi('/api/plugin/config/tree-paste', pending.payload);
      recordEdit({ ...pending.payload, operation: 'paste' }, result);
      pendingPaste = null;
      const position = entries.findIndex(entry => entry.id === configId);
      if (position >= 0) entries[position] = result.config;
      if (!stillHere()) return;
      ++localMutationRevision;
      const next = await fetchData({ config_id: configId });
      if (!stillHere()) return;
      data = next;
      // Reveal the pasted subtree even when the current view uses a temporary root.
      syncTreeRows(next);
      const collapsed = new Set(state.collapsed || []), treeIndex = indexTree(next.roots);
      for (let current = treeIndex.get(parentId); current; current = treeIndex.get(current.parent_id)) collapsed.delete(current.id);
      showTree(next.roots, '', { ...state, root: '', collapsed: [...collapsed], selectedId: result.node.node_id, zoom: 1, pan: { x: 0, y: 0 } });
      setMessage(`已粘贴 ${result.count} 个节点，${parentId ? '作为当前节点的子主题加入' : '作为独立根加入'}；原树保留。`, 'success');
    } catch (error) {
      if (!pendingPaste) setMessage(`节点已粘贴，视图刷新失败，请使用通用刷新：${error.message}`, 'error');
      else if (error.status === 409 || error.status === 400 || error.status === 403) pendingPaste = null;
      throw error;
    } finally { pasteBusy = false; }
  };
  const transferId = `study.node-tree::${paneId || requestId()}`;
  let unregisterTransfer;
  const syncMermaidTransfer = () => {
    unregisterTransfer?.();
    if(disposed)return;
    unregisterTransfer = transferBus?.register(transferId, {
    offers: [{ type: 'workbench.tree/subtree' }, {type:'workbench.mermaid/source'}], accepts: [{ type: 'workbench.tree/subtree' }, ...(activeMermaidEditor?.canReceive() ? [{type:'workbench.mermaid/source'}] : [])],
  }, {
    'workbench.tree/subtree': (_payload, envelope, context) => pasteTreeNode(envelope, context?.parentId || null),
    'workbench.mermaid/source': payload => {
      if (!activeMermaidEditor?.canReceive()) { setMessage('请先打开一个节点的正文编辑，再放入图表。', 'error'); return; }
      return activeMermaidEditor.receive(payload);
    },
  });
  };
  syncMermaidTransfer();
  // Platypus phase one: review emphasis, node study actions and entity
  // locating. The shared tree host has no extension points for these yet, so
  // the adapter decorates its rendered DOM and never changes tree data.
  // The review-colouring toggle, node study strip and detail summary are
  // withdrawn from the default UI until the linkage design is redone;
  // `linkageUi: true` keeps them available for tests and later rework.
  // Locating a node from a pomodoro subject stays enabled.
  const reviewColoringKey = `study.node-tree.review-coloring:${paneId || "default"}`;
  let reviewColoring = false;
  try { reviewColoring = window.localStorage.getItem(reviewColoringKey) === "1"; } catch { reviewColoring = false; }
  let insightMap = null, insightConfig = "", insightToken = 0, insightErrorShown = false, activeLinkDialog = null, activeScheduleDialog = null;
  const currentInsights = () => insightConfig && insightConfig === source?.config_id ? insightMap : null;
  if (!linkageUi) reviewColoring = false;
  const paintEmphasis = () => applyEmphasisClasses(viewer, currentInsights(), reviewColoring);
  const loadInsights = async () => {
    const configId = source?.config_id;
    if (!configId || disposed) return null;
    const token = ++insightToken;
    try {
      const result = await api(`/api/study/tree-insights?config_id=${encodeURIComponent(configId)}`);
      if (disposed || token !== insightToken || source?.config_id !== configId) return currentInsights();
      const insights = result?.insights;
      insightMap = insights && typeof insights === "object" && !Array.isArray(insights) ? insights : {};
      insightConfig = configId; insightErrorShown = false;
      paintEmphasis();
      return insightMap;
    } catch (error) {
      // Insights are optional decoration: report once and keep the tree usable.
      if (!disposed && token === insightToken && !insightErrorShown) {
        insightErrorShown = true;
        setMessage(`复习数据暂不可用，树图不受影响：${error.message}`, "warning");
      }
      return currentInsights();
    }
  };
  const setReviewColoring = (next) => {
    reviewColoring = Boolean(next);
    try { window.localStorage.setItem(reviewColoringKey, reviewColoring ? "1" : "0"); } catch { /* storage is optional */ }
    viewer.classList.toggle("is-review-coloring", reviewColoring);
    for (const button of viewer.querySelectorAll(".study-review-coloring-toggle")) button.setAttribute("aria-pressed", String(reviewColoring));
    paintEmphasis();
    if (reviewColoring) void loadInsights();
  };
  const hostBrowser = () => [...viewer.children].find((child) => child.classList.contains("wb-tree-browser"));
  const addColoringToggle = () => {
    const tools = hostBrowser()?.querySelector(".wb-tree-toolbar-scroll");
    if (!tools || tools.querySelector(".study-review-coloring-toggle")) return;
    const button = make("button", null, "wb-tree-icon-button study-review-coloring-toggle");
    button.setAttribute("aria-label", "复习着色");
    button.title = "复习着色：红色有到期卡片，黄色有薄弱卡片，绿色复习正常";
    button.setAttribute("aria-pressed", String(reviewColoring));
    button.dataset.helpAction = "mindmap-review-coloring";
    button.innerHTML = REVIEW_COLORING_ICON;
    button.addEventListener("click", () => setReviewColoring(!reviewColoring));
    tools.append(button);
  };
  const rememberTreeLabels = () => {
    // Lets timer panels name (or mark stale) nodes referenced by sessions.
    if (source?.config_id && Array.isArray(data?.rows)) rememberTreeNodes(source.config_id, data.rows);
  };
  const openLinks = (node) => {
    const configId = source?.config_id;
    if (!configId) throw new Error("请先打开一个思维导图");
    activeLinkDialog?.close();
    activeLinkDialog = openEntityLinkDialog({
      document: panel.ownerDocument, api, postApi: originalPostApi,
      sourceRef: treeNodeRef(configId, node.id), title: node.title,
      onChanged: () => { if (reviewColoring || insightMap) void loadInsights(); },
      onClose: () => { activeLinkDialog = null; },
    });
  };
  const startNodePomodoro = async (node) => {
    const configId = source?.config_id;
    if (!configId) throw new Error("请先打开一个思维导图");
    let planned = null;
    try {
      // Same state read as the pomodoro panel: reuse its last duration.
      const state = await api("/api/study/time?kind=pomodoro");
      if (state?.current) throw Object.assign(new Error("已有进行中的番茄钟，请先完成或放弃"), { activeTimer: true });
      planned = state?.preferences?.planned_seconds;
    } catch (error) { if (error.activeTimer) throw error; }
    await originalPostApi("/api/study/time", nodePomodoroStartPayload({ configId, nodeId: node.id, title: node.title, plannedSeconds: planned }));
    notifyTimeChanged(panel.ownerDocument, "pomodoro");
    setMessage(`已开始番茄钟：${node.title}`, "success");
  };
  // "安排": a study task or review block scoped to this node; schedule panes
  // refresh from the study:schedule-changed event the dialog broadcasts.
  const scheduleNode = (node) => {
    const configId = source?.config_id;
    if (!configId) throw new Error("请先打开一个思维导图");
    activeScheduleDialog?.close();
    activeScheduleDialog = openNodeScheduleDialog({
      document: panel.ownerDocument, postApi: originalPostApi, configId, nodeId: node.id, title: node.title,
      onDone: ({ date, kind }) => setMessage(`已安排${kind === "review" ? "复习" : "学习"}到 ${date}：${node.title}`, "success"),
      onClose: () => { activeScheduleDialog = null; },
    });
  };
  const decorateDetail = async (nodeId, owner) => {
    const detail = [...viewer.children].find((child) => child.classList.contains("wb-tree-detail"));
    if (!detail || !source?.config_id) return;
    detail.querySelector(".study-node-insight")?.remove();
    const insights = await loadInsights();
    if (disposed || owner !== session || detail.hidden || owner.getState().selectedId !== nodeId) return;
    detail.querySelector(".study-node-insight")?.remove();
    const block = renderInsightSummary(panel.ownerDocument, insights?.[nodeId]);
    if (!block) return;
    const hint = [...detail.children].find((child) => child.classList.contains("action-hint"));
    if (hint) hint.after(block); else detail.append(block);
  };
  const raf = (callback) => (window.requestAnimationFrame ? window.requestAnimationFrame(callback) : callback());
  const decorateNodeMenu = (menu) => {
    const nodeId = menu.dataset.nodeId;
    const node = nodeId ? findLocalNode(nodeId) : null;
    if (!node || !source?.config_id || menu.querySelector(".study-node-study")) return;
    const owner = session;
    const strip = make("div", null, "study-node-study");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", `${node.title} 的学习操作`);
    const summary = insightSummaryText(currentInsights()?.[String(nodeId)]);
    if (summary) strip.append(make("p", summary, "study-node-study-summary"));
    const actions = [
      ["关联复习", "关联复习卡片/知识点", () => openLinks(node)],
      ["番茄钟", "用番茄钟学这个节点", () => startNodePomodoro(node)],
      ["安排", "安排到日程", () => scheduleNode(node), "mindmap-schedule"],
      ["详情", "节点详情与学习概况", () => owner.showDetail(String(node.id))],
    ];
    for (const [text, label, action, helpAction] of actions) {
      const button = make("button", text, "study-node-study-action");
      if (helpAction) button.dataset.helpAction = helpAction;
      button.setAttribute("role", "menuitem");
      button.setAttribute("aria-label", label);
      button.title = label;
      button.addEventListener("pointerdown", (event) => event.stopPropagation());
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        // The host closes its own menu on Escape and restores node focus.
        menu.dispatchEvent(new (panel.ownerDocument.defaultView.KeyboardEvent)("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        if (disposed || owner !== session) return;
        Promise.resolve().then(action).catch((error) => setMessage(`节点操作失败：${error.message}`, "error"));
      });
      strip.append(button);
    }
    menu.append(strip);
    // Runs after the host positions the menu: flip above when space is short.
    raf(() => {
      const browser = menu.parentElement;
      if (!browser || !strip.isConnected) return;
      const below = menu.offsetTop + menu.offsetHeight + strip.offsetHeight + 16;
      if (below > browser.clientHeight && menu.offsetTop > strip.offsetHeight + 16) strip.dataset.placement = "above";
    });
  };
  // Graph and outline nodes show knowledge records and receive tree.move; the shared tree
  // component redraws them, so annotate after every redraw (the host registers them).
  const annotateNodes = () => {
    if (!slot) return;
    for (const element of viewer.querySelectorAll('.wb-tree-graph-node[data-node-id], button[data-node-id]')) {
      if (element.closest('.wb-tree-radial-menu')) continue;
      element.dataset.ppModule = 'nodeCard';
      element.dataset.ppKey = element.dataset.nodeId;
    }
  };
  const decorateSession = () => {
    annotateNodes();
    const owner = session;
    if (!owner) return;
    const hostShowDetail = owner.showDetail;
    if (linkageUi) {
      owner.showDetail = (id) => { hostShowDetail(id); void decorateDetail(String(id), owner); };
      addColoringToggle();
    }
    viewer.classList.toggle("is-review-coloring", reviewColoring);
    rememberTreeLabels();
    paintEmphasis();
    // Refreshed or mutated trees may have new links or nodes: reload lazily.
    if (reviewColoring) void loadInsights();
  };
  const ViewerObserver = panel.ownerDocument.defaultView?.MutationObserver;
  const viewerObserver = ViewerObserver ? new ViewerObserver((records) => {
    let repaint = false;
    for (const record of records) {
      const target = record.target;
      if (target === viewer || target.classList?.contains("wb-tree-canvas") || target.classList?.contains("wb-tree-outline")) repaint = true;
      if (linkageUi) for (const added of record.addedNodes) if (added.classList?.contains("wb-tree-radial-menu")) decorateNodeMenu(added);
    }
    // Host redraws replace node elements; re-apply classes from the cache.
    if (repaint) annotateNodes();
    if (repaint && reviewColoring) paintEmphasis();
  }) : null;
  viewerObserver?.observe(viewer, { childList: true, subtree: true });
  const revealNode = async (configId, nodeId) => {
    if (source?.config_id !== configId || viewer.hidden || !data) {
      selectedId = configId; updateLease();
      await prepare();
    }
    if (disposed || source?.config_id !== configId || viewer.hidden || !data) return;
    const treeIndex = indexTree(data.roots);
    const target = treeIndex.get(String(nodeId));
    if (!target) { setMessage("该节点已不在当前思维导图中。", "error"); return; }
    const state = currentTreeState();
    const collapsed = new Set(state.collapsed || []);
    const ancestors = new Set();
    for (let current = treeIndex.get(target.parent_id); current; current = treeIndex.get(current.parent_id)) { collapsed.delete(String(current.id)); ancestors.add(String(current.id)); }
    const root = state.root && (ancestors.has(String(state.root)) || String(state.root) === String(nodeId)) ? state.root : "";
    const visible = filterTree(data.roots, [...filtered.map((row) => row.node_id), String(nodeId)]);
    showTree(visible.roots, root, { ...state, root, collapsed: [...collapsed], selectedId: String(nodeId) });
    setMessage(`已定位：${target.title}`, "success");
  };
  const onLocate = (event) => {
    const detail = event.detail;
    if (disposed || !detail || detail.handled) return;
    const parsed = parseEntityRef(detail.ref);
    if (parsed?.kind !== "tree.node" || !entries.some((entry) => entry.id === parsed.configId)) return;
    if (busy || panel.querySelector(".study-tree-editor,.wb-config-editor")) return;
    const reveal = () => { void revealNode(parsed.configId, parsed.nodeId).catch((error) => setMessage(`定位失败：${error.message}`, "error")); };
    // A pane already showing this map wins; others only offer a fallback.
    if (source?.config_id === parsed.configId && !viewer.hidden) { detail.handled = true; reveal(); }
    else if (Array.isArray(detail.fallbacks)) detail.fallbacks.push(reveal);
  };
  panel.ownerDocument.addEventListener(LOCATE_EVENT, onLocate);
  const invokeTreeDrop = (sourceId, targetId, zone) => {
    // A module move is the same host interaction as an HTML5 drop; the tree keeps
    // its own preview and delegates the commit.
    const nodeElement = id => panel.querySelector(`[data-node-id="${String(id).replace(/"/g, '\\"')}"]`);
    const sourceElement = nodeElement(sourceId), targetElement = nodeElement(targetId);
    if (interactions?.gesture && sourceElement && targetElement) {
      return interactions.gesture(sourceElement, targetElement, {zone});
    }
    return null;
  };
  const showTree = (roots, initialRoot = "", state = null) => {
    if (disposed) return;
    articleActions.closePreview?.();
    session?.dispose();
    page(viewer);
    const canEditKnowledge = Boolean(source?.config_id) && ["study-knowledge/v1", "plugin-tree/v1"].includes(data.editing?.provider);
    session = createTreeWorkspace(viewer, { roots, title: entries.find(entry => entry.id === source?.config_id)?.name || '', detailFields: data.detail_fields, renderMarkdown, initialRoot, initialMode: state?.mode || (presentationMode === "outline" ? "outline" : "graph"), initialState: state,
      canUndo: undoStack.length > 0, canRedo: redoStack.length > 0,
      onUndo: canEditKnowledge ? () => replayHistory(undoStack, redoStack) : null,
      onRedo: canEditKnowledge ? () => replayHistory(redoStack, undoStack) : null,
      onEdit: canEditKnowledge ? (operation,node)=>operation==='content'?editNode(operation,node,{startEditing:true}):beginInlineCreation(operation,node) : null,
      onInlineEdit: canEditKnowledge ? editInlineNode : null,
      onCopy: source?.config_id ? copyTreeNode : null,
      onExportArticle: source?.config_id ? view => {
        const config = entries.find(entry => entry.id === source.config_id);
        return articleActions.previewTree(config, { rootIds: view.rootIds, orderIds: view.nodeIds,
          sourceNodes: [...indexTree(data.roots)].map(([id, node]) => [id, node.parent_id]) }, { container: viewer });
      } : null,
      onPaste: canEditKnowledge ? (envelope, parentId) => transferBus ? transferBus.deliver(transferId, envelope, { parentId }) : pasteTreeNode(envelope, parentId) : null,
      onMove: canEditKnowledge ? async (sourceId, targetId) => {
        const optimisticToken = ++localMutationRevision;
        const optimisticState = currentTreeState();
        if (!applyLocalPlacement(sourceId, targetId, "inside")) throw new Error("不能移动到自身或其子节点");
        optimisticState.selectedId = String(sourceId);
        showLocalMutation(String(sourceId), optimisticState);
        try {
          const sourceNode = await postApi("/api/study/knowledge/read", { node_id: sourceId });
          if (disposed) return;
          if(interactions) await invokeTreeDrop(sourceId,targetId,'inside',sourceNode.version);
          else await postApi("/api/study/knowledge/save", { operation: "move", node_id: sourceId, target_node_id: targetId, version: sourceNode.version, request_id: requestId(), content_md: "" });
          const next = await fetchData({ ...source });
          if (disposed || optimisticToken !== localMutationRevision || viewer.hidden) return;
          data = next; syncTreeRows(next);
          const refreshed = filterTree(next.roots, filtered.map((row) => row.node_id));
          showTree(refreshed.roots, optimisticState.root || "", optimisticState);
        } catch (error) {
          if (!disposed && optimisticToken === localMutationRevision && !viewer.hidden) {
            const rollback = await fetchData({ ...source });
            if (disposed || optimisticToken !== localMutationRevision || viewer.hidden) return;
            data = rollback; syncTreeRows(rollback);
            const tree = filterTree(rollback.roots, filtered.map((row) => row.node_id));
            showTree(tree.roots, optimisticState.root || "", optimisticState);
          }
          throw error;
        }
      } : null,
      onReorder: canEditKnowledge ? async (sourceId, targetId, position) => {
        const optimisticToken = ++localMutationRevision;
        const optimisticState = currentTreeState();
        if (!applyLocalPlacement(sourceId, targetId, position)) throw new Error("无法调整该节点的位置");
        optimisticState.selectedId = String(sourceId);
        showLocalMutation(String(sourceId), optimisticState);
        try {
          const sourceNode = await postApi("/api/study/knowledge/read", { node_id: sourceId });
          if (disposed) return;
          if(interactions) await invokeTreeDrop(sourceId,targetId,position,sourceNode.version);
          else await postApi("/api/study/knowledge/save", { operation: "reorder", position, node_id: sourceId, target_node_id: targetId, version: sourceNode.version, request_id: requestId(), content_md: "" });
          const next = await fetchData({ ...source });
          if (disposed || optimisticToken !== localMutationRevision || viewer.hidden) return;
          data = next; syncTreeRows(next);
          const refreshed = filterTree(next.roots, filtered.map((row) => row.node_id));
          showTree(refreshed.roots, optimisticState.root || "", optimisticState);
        } catch (error) {
          if (!disposed && optimisticToken === localMutationRevision && !viewer.hidden) {
            const rollback = await fetchData({ ...source });
            if (disposed || optimisticToken !== localMutationRevision || viewer.hidden) return;
            data = rollback; syncTreeRows(rollback);
            const tree = filterTree(rollback.roots, filtered.map((row) => row.node_id));
            showTree(tree.roots, optimisticState.root || "", optimisticState);
          }
          throw error;
        }
      } : null,
      onDelete: canEditKnowledge ? async (node) => {
        const dialog = make("section", null, "study-tree-delete-dialog");
        dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true");
        dialog.append(make("h3", "删除知识节点"), make("p", `将从数据库删除“${node.title}”及其调度和评分。仅删除自身会将子节点上移；递归删除包含所有后代。可通过撤销恢复。`));
        const actions = make("div", null, "study-tree-delete-actions");
        const cancel = make("button", "取消");
        const self = make("button", "删除该节点");
        const recursive = make("button", "递归删除", "danger");
        actions.append(cancel, self, recursive); dialog.append(actions); document.body.append(dialog);
        const choice = await new Promise((resolve) => {
          cancelDelete = () => { dialog.remove(); resolve(null); };
          cancel.addEventListener("click", cancelDelete);
          self.addEventListener("click", () => resolve("self"));
          recursive.addEventListener("click", () => resolve("recursive"));
        });
        cancelDelete = null;
        dialog.remove(); if (!choice || disposed) return;
        try {
          const baseline = await postApi("/api/study/knowledge/read", { node_id: node.id });
          if (disposed) return;
          await postApi("/api/study/knowledge/save", { operation: "delete", delete_mode: choice, node_id: node.id, version: baseline.version, request_id: requestId(), content_md: "" });
          if (disposed) return;
          const token = ++localMutationRevision;
          const optimisticCurrent = currentTreeState();
          const optimisticParentId = node.parent_id && findLocalNode(node.parent_id) ? String(node.parent_id) : "";
          removeLocalNode(node.id, choice === "recursive");
          optimisticCurrent.selectedId = optimisticParentId;
          if (optimisticCurrent.root && !findLocalNode(optimisticCurrent.root)) optimisticCurrent.root = optimisticParentId;
          showLocalMutation(optimisticParentId, optimisticCurrent);
          setMessage("节点已删除，本地可见，正在后台校验", "pending");
          revalidateInBackground(token, optimisticCurrent);
        } catch (error) {
          setMessage(`删除未完成：${error.message}`, "error");
        }
      } : null,
      onBack: () => { renderCards(); page(home); },
      showRefresh: false,
    });
    if (exchangeActions) viewer.querySelector(".wb-tree-toolbar").append(exchangeActions());
    decorateSession();
    if (state?.selectedId) [...viewer.querySelectorAll(".wb-tree-graph-node")].find((element) => element.dataset.nodeId === state.selectedId)?.focus();
  };
  const openManager = initialId => run(() => openConfigManager(panel, {
    api, postApi, pluginId: "study.node-tree", moduleId: "trees", initialId,
    ...(!initialId ? { initialDraft: { name:'', sql:'', parameters:{}, settings:{} } } : {}),
    onBack: (entry) => { if (entry?.id) selectedId = entry.id; void run(reload); },
  }));
  const planActions = createPlanActions({ document: panel.ownerDocument,
    scope: { plugin_id: "study.node-tree", module_id: "trees" }, contract: "tree-nodes/v1",
    getEntries: () => entries, postApi,
    loadRows: async entry => {
      const tree = await fetchData({ config_id: entry.id });
      return tree.rows.map(row => ({ node_id: row.node_id, parent_id: row.parent_id || "", title: row.title,
        content_md: row.content_md ?? row.answer_md ?? row.detail_1 ?? "", learning_enabled: !!row.learning_enabled }));
    },
    onCreated: async entry => { if (!entry) { await reload(); return; } selectedId = entry.id; search.value = ""; await reload(); await prepare(); },
    onEdit: entry => openManager(entry?.id),
    onDelete: deletePlan,
    onError: error => setMessage(error.message, "error"),
  });
  const listActions = make("div", null, "wb-unified-action-bar");
  for (const [action, icon, label] of [["new", "plus", "新建思维导图"], ["import", "import", "导入思维导图"]]) {
    if (exchangeActions && action === "import") continue;
    const button = iconAction(panel.ownerDocument, label, icon, "", false); button.dataset.helpAction = `plan-${action}`;
    button.addEventListener("click", () => {
      if (!busy) void planActions.invoke(action, null, button).catch(error => setMessage(error.message, "error"));
    });
    listActions.append(button);
  }
  tools.append(listActions);
  if (exchangeActions) tools.append(exchangeActions());
  header.classList.add("wb-plan-sticky-header");
  search.addEventListener("input", () => { if (!busy) renderCards(); });
  panel.refresh = async () => {
    if (disposed || busy) return;
    if (panel.querySelector(".wb-config-editor,.study-tree-editor")) throw new Error("正在编辑，请先保存或返回后再刷新。");
    return run(async () => {
      if (!home.hidden) {
        await reload();
        return;
      }
      const target = viewer;
      const previousSession = session;
      const next = await fetchData({ ...source });
      if (disposed || target.hidden || session !== previousSession || panel.querySelector(".study-tree-editor")) return;
      indexTree(next.roots);
      const current = session.getState();
      data = next; syncTreeRows(next);
      const refreshed = filterTree(next.roots, filtered.map(row => row.node_id));
      showTree(refreshed.roots, current.root, current);
    }, true);
  };
  panel.dispose = () => { activeAutosave?.dispose();activeAutosave=null; disposed = true; ++insightToken; viewerObserver?.disconnect(); panel.ownerDocument.removeEventListener(LOCATE_EVENT, onLocate); activeLinkDialog?.close(); activeScheduleDialog?.close(); articleActions.dispose(); unregisterTransfer?.(); for (const tool of cardTools.splice(0)) tool.dispose(); planActions.dispose(); cardList.dispose(); activeMarkdownFormatting?.dispose(); activeMarkdownFormatting = null; activeMermaidEditor?.dispose(); activeMermaidEditor = null; activeAssetImport?.dispose(); activeAssetImport = null; if (leaseTimer) window.clearInterval(leaseTimer); updateLease(""); ++editorGeneration; ++localMutationRevision; cancelDelete?.(); if (messageTimer) window.clearTimeout(messageTimer); session?.dispose(); };
  await run(async () => {
    await reload();
  });
}
