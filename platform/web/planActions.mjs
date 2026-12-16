import { confirmWorkbenchAction } from "./pluginConfigManager.mjs?v=20261103-plan-tools1";
import { createCollectionBundleActions, COLLECTION_ADAPTER } from "./collectionBundleActions.mjs";
import { createFileAssets } from "./fileAssets.mjs";
import { createRequestId } from "./requestId.mjs";
import { chooseWorkbenchAction } from "./components/actionMenu.mjs";

export function createPlanActions({ document, scope, contract, getEntries, postApi, loadRows, onCreated, onEdit, onDelete, onError }) {
  let busy = false, disposed = false, dialog = null;
  const lifetime = new document.defaultView.AbortController();
  const files = createFileAssets(), bundles = createCollectionBundleActions({ document, files, confirm: confirmWorkbenchAction });
  const copies = new Map();
  const input = document.createElement("input"); input.type = "file"; input.accept = ".zip,application/zip"; input.hidden = true; document.body.append(input);
  const isTree = contract === "tree-nodes/v1";
  const create = (name, rows, request_id, settings = {}) => postApi("/api/plugin/config/create-data", { ...scope, name, dataset_name: name, parameters: {}, settings, rows, request_id });
  const nameDialog = () => new Promise(resolve => {
    dialog = document.createElement("dialog"); dialog.className = "wb-plan-name-dialog";
    const form = document.createElement("form"), heading = document.createElement("h3"), label = document.createElement("label"), name = document.createElement("input"), note = document.createElement("p"), actions = document.createElement("div"), cancel = document.createElement("button"), save = document.createElement("button");
    heading.textContent = isTree ? "新建思维导图" : "新建复习资料";
    label.textContent = "资料名称"; name.required = true; name.maxLength = 120; name.setAttribute("aria-label", "资料名称"); label.append(name);
    note.textContent = isTree ? "保存后会建立一份独立资料和同名根节点，随后可在树图里添加内容。" : "保存后会建立一份独立资料，随后可编辑问题和答案。";
    note.setAttribute("role", "status"); cancel.type = "button"; cancel.textContent = "取消"; save.type = "submit"; save.textContent = "保存"; save.className = "primary";
    actions.className = "wb-config-actions"; actions.append(cancel, save); form.append(heading, label, note, actions); dialog.append(form); document.body.append(dialog);
    const current = dialog; let pending = null, saving = false;
    cancel.addEventListener("click", () => current.close());
    current.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
    current.addEventListener("close", () => { current.remove(); if (dialog === current) dialog = null; resolve(null); }, { once: true });
    form.addEventListener("submit", async event => {
      event.preventDefault(); if (saving) return;
      const value = name.value.trim(); if (!value) { name.focus(); return; }
      if (!pending || pending.name !== value) pending = { name: value, id: createRequestId(document.defaultView.crypto) };
      saving = true; name.disabled = cancel.disabled = save.disabled = true;
      try {
        const rows = isTree ? [{ node_id: "n1", parent_id: "", title: value, content_md: "", learning_enabled: false }] : [{ card_id: "n1", question: value, answer: "", hint: "", learning_enabled: true }];
        const result = await create(value, rows, pending.id);
        current.remove(); if (dialog === current) dialog = null; resolve(result.config);
      } catch (error) { note.textContent = "保存未确认，名称已保留：" + error.message; save.textContent = "重试保存"; }
      finally { saving = false; name.disabled = cancel.disabled = save.disabled = false; }
    });
    if (current.showModal) current.showModal(); else current.setAttribute("open", "");
    name.focus();
  });
  const uniqueName = name => {
    const names = new Set(getEntries().map(e => e.name)); let i = 1, next;
    do { const suffix = i === 1 ? "（副本）" : `（副本 ${i}）`; next = name.slice(0, 120 - suffix.length) + suffix; i++; } while (names.has(next));
    return next;
  };
  const copy = async entry => {
    const key = `${entry.id}:${entry.revision || 0}`;
    let pending = copies.get(key);
    if (!pending) {
      if (!await confirmWorkbenchAction({ title: `复制“${entry.name}”？`, message: "建立独立资料，复制标题、内容及托管附件。副本使用默认复习设置，不复制掌握程度、评分和撤销历史；原资料保留。", confirmLabel: "创建副本", danger: false })) return null;
      pending = { id: createRequestId(document.defaultView.crypto), name: uniqueName(entry.name) }; copies.set(key, pending);
    }
    if (entry.settings?.dataSource?.mode === "owned") {
      if (!pending.config) {
        if (!await bundles.ensureReady()) return null;
        pending.blob ||= await files.exportBundle({ scope: "unit", adapter: COLLECTION_ADAPTER, id: entry.id, pluginId: scope.plugin_id, copyName: pending.name });
        const result = await files.importBundle(pending.blob, { requestId: pending.id, expectedScope: "unit", expectedAdapter: COLLECTION_ADAPTER });
        if (!result?.ok || result.imported?.config?.plugin_id !== scope.plugin_id || result.imported?.config?.module_id !== scope.module_id) throw new Error("复制返回了不匹配的方案");
        pending.config = result.imported.config;
      }
    } else {
      pending.rows ||= await loadRows(entry);
      if (pending.rows.some(row => Object.values(row).some(value => typeof value === "string" && /wb-asset:\/\//.test(value)))) throw new Error("此绑定资料包含附件，请先使用方案包建立独立副本，避免副本依赖原附件。");
      pending.config = (await create(pending.name, pending.rows, pending.id)).config;
    }
    return pending.config;
  };
  const changed = async config => {
    if (disposed || !config) return;
    try { await onCreated(config); }
    catch (error) { throw new Error("资料已保存，但打开失败；请刷新列表后打开，无需重复新建。" + error.message); }
  };
  input.addEventListener("change", async () => {
    const file = input.files?.[0]; input.value = ""; if (!file || busy || disposed) return;
    busy = true;
    try {
      const result = await bundles.importFile(file);
      if (result?.config && (result.config.plugin_id !== scope.plugin_id || result.config.module_id !== scope.module_id)) throw new Error("已导入到对应插件，请在该插件的方案列表查看。");
      await changed(result?.config);
    } catch (error) { onError(error); } finally { busy = false; }
  });
  return {
    get busy() { return busy; },
    async invoke(action, id, anchor) {
      if (busy || disposed) return;
      if (action === "import") { input.click(); return; }
      const entry = getEntries().find(item => item.id === id);
      if (action !== "new" && !entry) throw new Error("请先选择一个方案，或将操作图标拖到对应方案。");
      busy = true;
      try {
        if (action === "new") {
          const choice = await chooseWorkbenchAction({ document, anchor, signal: lifetime.signal, items: [{ id:'bind', label:'绑定已有表' }, { id:'create', label:'新建资料表' }] });
          if (disposed) return;
          if (choice === 'create') await changed(await nameDialog());
          else if (choice === 'bind') await onEdit(null);
        }
        else if (action === "copy") {
          const config = await copy(entry); await changed(config);
          if (config) copies.delete(`${entry.id}:${entry.revision || 0}`);
        }
        else if (action === "edit") await onEdit(entry);
        else if (action === "export") await bundles.exportCurrent(entry);
        else if (action === "delete") {
          const choice = await chooseWorkbenchAction({ document, anchor, signal: lifetime.signal, items: [{ id:'view', label:'移除当前显示' }, { id:'data', label:'删除资料表及数据', danger:true }] });
          if (disposed) return;
          if (choice === 'view') await onDelete(entry);
          else if (choice === 'data') {
            const payload = { ...scope, id:entry.id, revision:entry.revision, instance_id:anchor?.closest('[data-instance-id]')?.dataset.instanceId };
            let check;
            try { check = await postApi('/api/plugin/config/delete-data-preview', payload); }
            catch (error) { await confirmWorkbenchAction({ document, title:'此资料表不能在这里删除', message:error.message+'。可以选择移除当前显示，原表及数据会保留。', confirmLabel:'知道了', danger:false, signal:lifetime.signal }); return; }
            if (!check.allowed) {
              const message = check.conflicts.map(item => `${item.plugin_id} / ${item.name}${item.input_slot ? ' / '+item.input_slot : ''}${item.reason ? '：'+item.reason : ''}`).join('\n');
              await confirmWorkbenchAction({ document, title:'资料表仍在使用，无法删除', message:message+'\n请先解除这些绑定，原数据保持不变。', confirmLabel:'知道了', danger:false, signal:lifetime.signal }); return;
            }
            if (!await confirmWorkbenchAction({ document, title:`删除“${check.name}”及全部数据？`, message:`将删除资料表中的 ${check.rows} 条记录和当前显示。此操作不能通过恢复找回；附件文件本体保留。`, confirmLabel:'删除资料表及数据', signal:lifetime.signal })) return;
            await postApi('/api/plugin/config/delete-data', { ...payload, token:check.token, request_id:createRequestId(document.defaultView.crypto) });
            await onCreated(null);
          }
        }
      } finally { busy = false; }
    },
    dispose() { disposed = true; lifetime.abort(); dialog?.close(); input.remove(); },
  };
}
