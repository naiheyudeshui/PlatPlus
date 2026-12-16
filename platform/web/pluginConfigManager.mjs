import { createTreeMappingEditor } from "./treeMapping.mjs";
import { createPluginDataEditor } from "./pluginDataEditor.mjs?v=20261104-query3";
import { explainConfigField } from "./configFieldHelp.mjs";
import { renderTablePreview } from "./tablePreview.mjs";
import { createCollectionBundleActions } from "./collectionBundleActions.mjs";
import { createUiIcon } from "./icons.mjs";
import { editCellExplicit } from "./cellWorkflow.mjs?v=20261204-radial89";
import { createRequestId } from "./requestId.mjs";
import { confirmWorkbenchAction } from "./components/dialogs.mjs";
export { confirmWorkbenchAction } from "./components/dialogs.mjs";

function make(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (tag === "button") node.type = "button";
  return node;
}

export function addConfigCardControls(card, { name, onEdit, onDelete }) {
  const edit = make("button");
  edit.append(createUiIcon(edit.ownerDocument, "settings"));
  edit.className = "metric-card-edit";
  edit.setAttribute("aria-label", `编辑方案 ${name}`);
  edit.title = "编辑方案";
  const remove = make("button");
  remove.append(createUiIcon(remove.ownerDocument, "close"));
  remove.className = "metric-card-remove";
  remove.setAttribute("aria-label", `删除方案 ${name}`);
  remove.title = "删除方案";
  edit.addEventListener("click", (event) => { event.stopPropagation(); onEdit(); });
  remove.addEventListener("click", (event) => { event.stopPropagation(); onDelete(); });
  card.append(edit);
  if (onDelete) card.append(remove);
}

function deletionCopy(contract, name) {
  if (contract === "review-cards/v1") return {
    title: `删除复习方案“${name}”？`,
    message: "只删除这份 SQL 选卡方案。已经开始的复习轮次与评分记录保留，卡片和复习时间不受影响。",
  };
  if (contract === "tree-nodes/v1") return {
    title: `删除章节树方案“${name}”？`,
    message: "只删除这份 SQL 与字段映射方案。知识节点、卡片、父子关系和排序数据都不会删除。",
  };
  if (contract === "sqlite-trigger/v1") return {
    title: `删除触发器草稿“${name}”？`,
    message: "只删除保存的 SQL 草稿。若该草稿曾应用为 SQLite 触发器，数据库中的触发器仍会继续运行。",
  };
  return { title: `删除方案“${name}”？`, message: "只删除此配置方案，不修改该方案曾查询或写入的业务数据。" };
}

export async function openConfigManager(root, { api, postApi, pluginId, moduleId, onBack, initialId = "", initialDraft = null }) {
  const contents = [...root.childNodes];
  const editor = make("section");
  editor.className = "wb-config-editor";
  editor.dataset.helpPage = "config";
  const message = make("p");
  const contractHint = make("p");
  let dirty = false;
  let current = null;
  let entries = [];
  let contract = "";
  let dataTemplate = null;
  const scope = { plugin_id: pluginId, module_id: moduleId };
  const scoped = Boolean(initialId || initialDraft);
  let confirming = false;
  const confirm = options => confirmWorkbenchAction({ document: root.ownerDocument, owner: editor, ...options });
  const discard = message => confirm({ title: "放弃未保存的修改？", message, confirmLabel: "放弃修改", cancelLabel: "继续编辑" });
  const returnButton = make("button", "返回");
  returnButton.addEventListener("click", async () => {
    if (confirming) return;
    confirming = true;
    try { if (dirty && !await discard("返回后，本页尚未保存的修改会丢失。已保存的资料和学习记录保留。")) return; }
    finally { confirming = false; }
    if (!editor.isConnected) return;
    root.replaceChildren(...contents);
    onBack?.(current);
  });
  const picker = make("select");
  picker.setAttribute("aria-label", "管理已有方案");
  const inputs = {};
  const field = (key, label, multiline = false) => {
    const wrapper = make("label"); wrapper.className = "wb-config-field";
    const caption = make("span", label); caption.className = "wb-config-field-label";
    caption.append(explainConfigField(wrapper, key)); wrapper.append(caption);
    const input = make(multiline ? "textarea" : "input");
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => { dirty = true; previewHost.hidden = true; message.textContent = "草稿已修改，请重新校验后保存。"; });
    if (multiline && key !== "sql") input.dataset.small = "1";
    inputs[key] = input;
    wrapper.append(input);
    editor.append(wrapper); return wrapper;
  };
  const top = make("header"); top.className = "wb-config-editor-header";
  const more = make("details"), secondary = make("div"); more.className = "wb-config-more"; secondary.className = "wb-config-actions";
  more.append(make("summary", "更多操作"), secondary);
  top.append(returnButton, make("h3", "编辑资料"), more);
  editor.append(top, contractHint);
  if (!scoped) editor.append(picker);
  const nameField = field("name", "方案名称"); nameField.querySelector(".wb-config-field-label").firstChild.textContent = "资料名称";
  const sqlField = field("sql", "SQL 取数与字段对应", true);
  const sqlDetails = make("details"); sqlDetails.className = "wb-config-query";
  sqlDetails.append(make("summary", "高级查询（SQL）"));
  sqlField.replaceWith(sqlDetails); sqlDetails.append(sqlField);
  const parameterField = field("parameters", "默认参数（JSON 对象）", true);
  const settingsField = field("settings", "模块设置（JSON 对象）", true);
  const advanced = make("details"); advanced.className = "wb-config-advanced";
  advanced.append(make("summary", "高级查询配置"), parameterField, settingsField);
  const sqlBox = make("div"); sqlBox.className = "wb-sql-editor";
  const lines = make("pre", "1"); lines.className = "wb-sql-lines"; lines.setAttribute("aria-hidden", "true");
  inputs.sql.wrap = "off"; inputs.sql.spellcheck = false; inputs.sql.autocapitalize = "off";
  inputs.sql.replaceWith(sqlBox); sqlBox.append(lines, inputs.sql);
  const numberLines = () => { lines.textContent = Array.from({ length: inputs.sql.value.split("\n").length }, (_, i) => i + 1).join("\n"); };
  inputs.sql.addEventListener("input", numberLines);
  inputs.sql.addEventListener("scroll", () => { lines.scrollTop = inputs.sql.scrollTop; });
  inputs.sql.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault(); inputs.sql.setRangeText("  ", inputs.sql.selectionStart, inputs.sql.selectionEnd, "end");
    inputs.sql.dispatchEvent(new inputs.sql.ownerDocument.defaultView.Event("input", { bubbles: true }));
  });
  const treeMapping = createTreeMappingEditor(inputs.settings, () => { dirty = true; });
  treeMapping.root.hidden = true;
  advanced.append(treeMapping.root); editor.append(advanced);
  const actions = make("div");
  actions.className = "wb-config-actions";
  const bundles = createCollectionBundleActions({ document, confirm });
  const preview = make("pre");
  preview.className = "wb-config-preview";
  const previewHost = make("section"); previewHost.className = "wb-config-result"; previewHost.hidden = true;
  const showPreview = result => {
    previewHost.hidden = false; previewHost.replaceChildren(make("h4", "校验结果"));
    const summary = make("p", `${result.rows?.length ?? result.rowCount ?? 0} 行 · ${result.truncated ? "预览已截断" : "校验通过"}${result.validation ? " · 树关系已检查" : ""}`);
    previewHost.append(summary);
    const sqlDetails = make("details"), generated = make("pre"); sqlDetails.className = "wb-preview-sql";
    generated.textContent = inputs.sql.value;
    sqlDetails.append(make("summary", "查看生成的 SQL"), generated); previewHost.append(sqlDetails);
    previewHost.append(make("p", result.editing?.columns?.length ? "选中标题或正文后可编辑；点击保存后才写入原资料。" : result.editing?.reason || "此处展示查询结果。"));
    if (result.rows && result.columns) {
      const table = make("div"); previewHost.append(table);
      let tableState;
      const labels = { ...Object.fromEntries((dataTemplate?.fields || []).map(field => [field.name, field.label])), learning_enabled: "参与学习" };
      const columns = result.columns;
      tableState = renderTablePreview(table, { rows: result.rows, columns, labels,
        initialFilters: dataEditor.filters,
        onFiltersChange: filters => { void dataEditor.setFilters(filters).then(() => dataEditor.preview()).then(showPreview).catch(error => { message.textContent = error.message; }); },
        canEditCell: (row, column) => dataEditor.canEditCell(row, column),
        onEditCell: !result.editing?.columns?.length ? undefined : (cell, row, column) => {
          if (cell.wbCellEditor?.active) return;
          editCellExplicit(cell, { value: row[column], column, maxLength: 200000,
            save: value => { dataEditor.editCell(row, column, value); row[column] = value; },
            onSaved: () => { previewHost.hidden = false; tableState.render(); message.textContent = "预览内容已修改为草稿，请重新校验并保存资料。"; },
            onError: error => { message.textContent = error.message; },
          });
        },
      });
    }
    const details = make("details"); details.append(make("summary", "查看校验详情"), preview);
    preview.textContent = JSON.stringify(result.validation || { columns: result.columns, truncated: result.truncated }, null, 2);
    previewHost.append(details);
  };
  const readObject = (key, label) => {
    let value;
    try { value = JSON.parse(inputs[key].value); }
    catch { throw new Error(`${label}需要有效的 JSON 对象；不需要时填写 {}`); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}必须是 JSON 对象；不需要时填写 {}`);
    return value;
  };
  const readDraft = () => ({ ...scope, id: current?.id, revision: current?.revision,
    name: inputs.name.value, sql: inputs.sql.value, parameters: readObject("parameters", "默认参数"), settings: readObject("settings", "模块设置") });
  const applyDraft = value => {
    inputs.sql.value = value.sql; inputs.parameters.value = JSON.stringify(value.parameters || {}, null, 2); inputs.settings.value = JSON.stringify(value.settings || {}, null, 2);
    numberLines(); if (contract === "tree-nodes/v1") treeMapping.refresh();
  };
  const dataEditor = createPluginDataEditor({ scope, postApi, readDraft, applyDraft,
    onDirty: () => { dirty = true; previewHost.hidden = true; message.textContent = "草稿已修改，请重新校验后保存。"; },
    onMessage: text => { message.textContent = text; },
    onModeChange: mode => { sqlDetails.hidden = mode !== "sql"; sqlDetails.open = true; advanced.hidden = !!dataTemplate; editor.dataset.sourceMode = mode; },
  });
  editor.insertBefore(dataEditor.root, sqlDetails);
  message.setAttribute("role", "status");
  const load = async (entry = null) => {
    current = entry?.id ? entry : null;
    inputs.name.value = entry?.name || "";
    inputs.sql.value = entry?.sql ?? (contract === "review-cards/v1" ? "SELECT card_id, front AS question, back AS answer, node_id FROM v_study_node_cards ORDER BY node_title, card_id" : contract === "tree-nodes/v1" ? "SELECT * FROM v_study_knowledge_nodes ORDER BY sort_order, title, node_id" : "SELECT 1 AS value");
    inputs.parameters.value = JSON.stringify(entry?.parameters || {}, null, 2);
    inputs.settings.value = JSON.stringify(entry?.settings || {}, null, 2);
    treeMapping.root.hidden = contract !== "tree-nodes/v1";
    if (!treeMapping.root.hidden) treeMapping.refresh();
    numberLines(); previewHost.hidden = true;
    dirty = false;
    await dataEditor.load(entry, dataTemplate);
    const deleteData=editor.querySelector("[data-delete-data]");
    if(deleteData)deleteData.hidden=entry?.settings?.dataSource?.mode!=="owned";
    const exportBundle=editor.querySelector("[data-export-bundle]");
    if(exportBundle)exportBundle.hidden=entry?.settings?.dataSource?.mode!=="owned";
    const migrateWorkspace=editor.querySelector("[data-migrate-workspace]");
    if(migrateWorkspace)migrateWorkspace.hidden=entry?.settings?.dataSource?.mode!=="owned";
  };
  const reload = async (selected = "") => {
    const payload = await api(`/api/plugin/configs?plugin_id=${encodeURIComponent(pluginId)}&module_id=${encodeURIComponent(moduleId)}`);
    entries = payload.configs;
    contract = payload.definition?.contract || "";
    dataTemplate = payload.definition?.dataAuthoring || null;
    contractHint.hidden = !!dataTemplate;
    // The list toolbar owns create/copy/import/delete/export for data modules.
    more.hidden = !!dataTemplate;
    if (dataTemplate) more.remove();
    contractHint.textContent = {
      "review-cards/v1": "复习方案：选择已有数据，或填写自己的问题与答案。系统会检查卡片编号、字段和调度方式；保存不开始学习、不记录评分。",
      "tree-nodes/v1": "一份资料对应一棵树。标题显示在节点上，内容点击后查看；编号自动生成。选择已有表时，再指定哪些列作为标题和内容。",
      "scalar-number/v1": "指标：SQL 必须返回一行一列有限数字。保存后可显式应用到指标栏。",
      "sqlite-trigger/v1": "触发器：保存仅保存草稿，应用才改变数据库。替换现有触发器时 settings 中指定 replace_name。",
    }[contract] || "只读 SQL，使用 :参数名 绑定默认参数。";
    const apply = actions.querySelector("[data-apply]");
    if (apply) apply.hidden = !["sqlite-trigger/v1", "scalar-number/v1"].includes(contract);
    editor.querySelectorAll("[data-list-action]").forEach(button => { button.hidden = ["tree-nodes/v1", "review-cards/v1"].includes(contract); });
    picker.replaceChildren(new Option("新建方案", ""), ...entries.map((entry) => new Option(entry.name, entry.id)));
    picker.value = selected;
  };
  picker.addEventListener("change", async () => {
    if (dirty && !await discard("切换资料后，本页尚未保存的修改会丢失。")) { picker.value = current?.id || ""; return; }
    void load(entries.find((entry) => entry.id === picker.value)).catch(error => { message.textContent = error.message; });
  });
  const action = (label, handler, { extra = false, list = false } = {}) => {
    const button = make("button", label);
    button.addEventListener("click", async () => {
      const controls = [...editor.querySelectorAll("button,input,select,textarea")];
      const previous = controls.map(control => control.disabled);
      controls.forEach((control) => { control.disabled = true; });
      try { await handler(); } catch (error) { message.textContent = error.message; }
      finally { controls.forEach((control, index) => { control.disabled = previous[index]; }); }
    });
    (extra ? secondary : actions).append(button); if (list) button.dataset.listAction = "1";
    return button;
  };
  action("新建", async () => { if (!dirty || await discard("新建资料前，需要放弃本页未保存的修改。")) { await load(); picker.value = ""; } }, { extra: true, list: true });
  action("复制", () => { current = null; dataEditor.fork(); picker.value = ""; inputs.name.value += "（副本）"; dirty = true; }, { extra: true, list: true });
  const previewButton = action("校验 / 预览", async () => {
    const result = dataEditor.available ? await dataEditor.preview() : await postApi("/api/plugin/config/preview", await dataEditor.prepare());
    showPreview(result);
    message.textContent = result.truncated ? "结果已截断，仅展示预览上限。" : "校验通过；未修改业务数据。";
  });
  previewButton.dataset.helpAction = "preview";
  const saveButton = action("保存", async () => {
    const saved = dataEditor.available ? await dataEditor.save() : await postApi("/api/plugin/config/save", await dataEditor.prepare());
    await reload(saved.id); await load(saved); message.textContent = "已保存；进行中的会话不受影响。";
  });
  saveButton.className = "primary"; saveButton.dataset.helpAction = "save";
  const exportBundle = action("导出方案及附件 ZIP", async () => {
    if (await bundles.exportCurrent(current, { dirty })) message.textContent = "已开始下载已保存方案及附件。请在浏览器下载列表或系统文件选择器中确认保存完成。";
  });
  secondary.append(exportBundle); exportBundle.dataset.exportBundle = "1"; exportBundle.hidden = true;
  const migrateWorkspace = action("关联旧方案工作区", async () => {
    if (await bundles.migrateCurrent(current, { dirty })) message.textContent = "旧方案已关联到当前工作区，附件引用已重建；可继续导出方案 ZIP。";
  });
  migrateWorkspace.dataset.migrateWorkspace = "1";
  migrateWorkspace.hidden = true;
  secondary.append(migrateWorkspace);
  const importBundleFile = make("input"); importBundleFile.type = "file";
  importBundleFile.accept = ".zip,application/zip"; importBundleFile.hidden = true;
  const importBundle = action("导入方案副本 ZIP", () => { importBundleFile.disabled = false; importBundleFile.click(); });
  importBundle.dataset.importBundle = "1";
  secondary.append(importBundle); importBundle.dataset.listAction = "1";
  importBundleFile.addEventListener("change", async () => {
    const file = importBundleFile.files?.[0]; importBundleFile.value = "";
    if (!file || (dirty && !await discard("导入后将切换资料，本页尚未保存的修改会丢失。"))) return;
    const controls = [...editor.querySelectorAll("button,input,select,textarea")];
    const previous = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try {
      const imported = await bundles.importFile(file);
      if (!imported) return;
      if (imported.config.plugin_id === pluginId && imported.config.module_id === moduleId) {
        await reload(imported.config.id); await load(imported.config);
        message.textContent = "已导入新方案、数据和附件，原方案保留。";
      } else message.textContent = `已导入 ${imported.config.plugin_id} / ${imported.config.name}，请前往对应插件查看。`;
    } catch (error) { message.textContent = error.message; }
    finally { controls.forEach((control, index) => { control.disabled = previous[index]; }); }
  });
  editor.append(importBundleFile);
  action("删除", async () => {
    if (!current || !await confirm(deletionCopy(contract, current.name))) return;
    await postApi("/api/plugin/config/delete", { ...scope, id: current.id, revision: current.revision });
    await reload(); await load(); message.textContent = "方案已删除。";
  }, { extra: true, list: true });
  const deleteData=action("删除基础表及全部数据",async()=>{
    if(!current)throw new Error("请先选择已保存的自有数据方案");
    const instance_id=root.closest?.("[data-instance-id]")?.dataset.instanceId;
    const payload={...scope,id:current.id,revision:current.revision,instance_id};
    const result=await postApi("/api/plugin/config/delete-data-preview",payload);
    if(!result.allowed){
      const detail=result.conflicts.map(item=>`${item.plugin_id} / ${item.name}${item.input_slot?` / ${item.input_slot}`:""}${item.path?`：${item.path}`:""}${item.reason?`：${item.reason}`:""}`).join("\n");
      document.dispatchEvent(new CustomEvent("workbench:help",{detail:{title:"基础表正在使用，无法删除",body:detail,hint:"请先解除列出的数据绑定；原数据保持不变。"}}));
      await confirm({title:"基础表正在使用，无法删除",message:detail+"\n请先解除这些使用关系。原数据保持不变。",confirmLabel:"知道了",danger:false});
      return;
    }
    const attachmentNote=result.attachments?.length ? ` 当前登记关联 ${result.attachments.length} 个附件，文件本体及保留引用会保留。` : " 文件不会随此操作删除，旧插件未登记的引用尚未全量重建。";
    if(!await confirm({title:`删除“${result.name}”及全部数据？`,message:`实际表：${result.table}，共 ${result.rows} 行。此操作将移除当前方案及基础表，不能通过恢复默认模板找回。${attachmentNote}`,confirmLabel:"确认删除全部数据"}))return;
    await postApi("/api/plugin/config/delete-data",{...payload,token:result.token,request_id:createRequestId()});
    await reload();await load();message.textContent="基础表及当前方案已删除。";
  });
  deleteData.dataset.deleteData="1";
  deleteData.className="danger";deleteData.hidden=true;
  secondary.append(deleteData);
  const apply = action("应用已保存方案", async () => {
    if (!current || dirty) throw new Error("请先保存当前方案再应用");
    const detail = contract === "sqlite-trigger/v1" ? "此操作将创建或替换数据库触发器" : "此操作将更新指标栏定义，可在指标设置中启用";
    if (!await confirm({ title: "应用已保存方案？", message: `${detail}，是否继续？`, confirmLabel: "应用", danger: false })) return;
    await postApi("/api/plugin/config/apply", { ...scope, id: current.id, revision: current.revision });
    message.textContent = "已应用。刷新工作台可查看结果。";
  });
  apply.dataset.apply = "1";
  apply.hidden = true;
  action("恢复默认模板", async () => {
    if (!await confirm({ title: "恢复默认模板？", message: "默认方案的自定义修改将被覆盖，其他方案保留。", confirmLabel: "恢复模板" })) return;
    const result = await postApi("/api/plugin/config/restore", scope);
    await reload(); await load(); message.textContent = `已恢复 ${result.restored} 个默认模板。`;
  }, { extra: true });
  action("恢复", async () => {
    if (dirty && !await discard("将恢复上次保存的内容，本页尚未保存的修改会丢失。")) return;
    const id = current?.id || ""; await reload(id); await load(entries.find(entry => entry.id === id));
    message.textContent = "已恢复上次保存的内容。";
  });
  editor.append(actions, message, previewHost);
  editor.inert=true;
  editor.setAttribute("aria-busy","true");
  message.textContent="正在加载方案和数据来源…";
  root.replaceChildren(editor);
  const lifecycle = new root.ownerDocument.defaultView.MutationObserver(() => { if (!editor.isConnected) { dataEditor.dispose(); lifecycle.disconnect(); } });
  lifecycle.observe(root.ownerDocument.body, { childList: true, subtree: true });
  try {
    await reload(initialId);
    message.textContent = "";
    await load(entries.find((entry) => entry.id === initialId) || initialDraft);
    dirty = Boolean(initialDraft && !current && (initialDraft.name?.trim() || initialDraft.sql?.trim()));
    if (dirty && !message.textContent) message.textContent = "这是未保存的方案副本；保存后会新增自定义方案。";
  } catch (error) { message.textContent = error.message; }
  finally {editor.inert=false;editor.removeAttribute("aria-busy");editor.dataset.ready="true";}
}

export async function renderModulePanel(root, { api, postApi, pluginId, moduleId }) {
  const picker = make("select");
  const result = make("pre");
  result.className = "wb-config-preview";
  const manage = make("button", "管理方案");
  const preview = make("button", "预览");
  let entries = [];
  const reload = async () => {
    const selected = picker.value;
    const payload = await api(`/api/plugin/configs?plugin_id=${encodeURIComponent(pluginId)}&module_id=${encodeURIComponent(moduleId)}`);
    entries = payload.configs;
    picker.replaceChildren(...entries.map((entry) => new Option(entry.name, entry.id)));
    if (entries.some((entry) => entry.id === selected)) picker.value = selected;
    if (!entries.length) result.textContent = "暂无方案，请进入管理方案新建。";
  };
  manage.addEventListener("click", () => { void openConfigManager(root, { api, postApi, pluginId, moduleId, onBack: () => { void reload(); } }); });
  preview.addEventListener("click", async () => {
    const entry = entries.find((item) => item.id === picker.value);
    if (!entry) return;
    try { result.textContent = JSON.stringify(await postApi("/api/plugin/config/preview", entry), null, 2); }
    catch (error) { result.textContent = error.message; }
  });
  root.replaceChildren(picker, preview, manage, result);
  await reload();
}
