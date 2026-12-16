import { explainConfigField } from "./configFieldHelp.mjs";
import { createRequestId } from "./requestId.mjs";
import { createSearchableCombobox } from "./searchableCombobox.mjs";

const make = (tag, text, className) => { const n = document.createElement(tag); if (text) n.textContent = text; if (className) n.className = className; if (tag === "button") n.type = "button"; return n; };
const aliases = { node_id: ["node_id", "id", "card_id"], card_id: ["card_id", "id", "node_id"], title: ["title", "question", "name"], content_md: ["content_md", "answer", "answer_md", "body"], question: ["question", "title", "front"], answer: ["answer", "content_md", "back"], parent_id: ["parent_id"], hint: ["hint"], due_at: ["due_at"] };
const help = { node_id: "node-id", parent_id: "parent-id", title: "title", content_md: "answer", card_id: "card-id", question: "question", answer: "answer" };

export function createPluginDataEditor({ scope, postApi, readDraft, applyDraft, onDirty, onMessage, onModeChange }) {
  const root = make("section", null, "wb-data-authoring"); root.hidden = true;
  const toggle = make("div", null, "wb-data-view-toggle"); toggle.setAttribute("role", "group"); toggle.setAttribute("aria-label", "查询编辑方式");
  const graphical = make("button", "选表设置"), sql = make("button", "SQL"); toggle.append(graphical, sql);
  const form = make("div", null, "wb-data-query-form"), source = make("select"), mapping = make("div", null, "wb-data-mapping");
  source.setAttribute("aria-label", "当前数据表"); const label = make("label", "当前数据表"); label.append(source);
  const orderColumn = make("select"), direction = make("select"); orderColumn.setAttribute("aria-label", "数据排序字段"); direction.setAttribute("aria-label", "数据排序方向");
  direction.append(new Option("从小到大", "asc"), new Option("从大到小", "desc"));
  const orderLabel = make("label", "数据顺序"); orderLabel.append(orderColumn, direction);
  const filterSummary = make("p", null, "action-hint"), status = make("p", null, "action-hint"); status.setAttribute("role", "status");
  let selectedRoot = null, rootPending = false, rootsGeneration = 0, rootsPromise = Promise.resolve();
  const rootPicker = createSearchableCombobox({ ariaLabel: "起始节点（包含下级）", placeholder: "全部节点，可搜索标题选择起点", optionValue: item => item.title, optionLabel: item => item.title,
    onSelect: item => { selectedRoot = item.id; rootPending = false; dirty(); },
    onInput: text => { rootPending = !!text; if (!text) selectedRoot = null; dirty(); } });
  const rootLabel = make("div", null, "wb-data-root-field"), clearRoot = make("button", "全部节点");
  const rootCaption = make("label", "起始节点（包含下级）"); rootCaption.append(explainConfigField(rootCaption, "starting-node"));
  clearRoot.addEventListener("click", () => { selectedRoot = null; rootPending = false; rootPicker.setValue(""); rootPicker.close(); dirty(); });
  rootLabel.append(rootCaption, rootPicker, clearRoot);
  form.append(label, mapping, rootLabel, orderLabel, filterSummary); root.append(toggle, form, status);
  let template = null, mode = "sql", entries = [], model = null, mappingInputs = {}, generation = 0, editing = null, pending = null, loaded = false;
  let filters = [], sourceFilters = [], extraOrder = [], changes = new Map();
  const dirty = () => { pending = null; onDirty(); };
  const setMode = value => { mode = value; form.hidden = mode !== "graphical"; graphical.setAttribute("aria-pressed", String(mode === "graphical")); sql.setAttribute("aria-pressed", String(mode === "sql")); onModeChange(mode); };
  const roles = () => template.contract === "tree-nodes/v1"
    ? [{ name: "node_id", label: "编号" }, { name: "parent_id", label: "上级编号" }, { name: "title", label: "标题" }, { name: "content_md", label: "正文" }]
    : [{ name: "card_id", label: "编号" }, { name: "question", label: "标题（问题）" }, { name: "answer", label: "正文（答案）" }, { name: "hint", label: "提示" }, { name: "node_id", label: "所属章节（可选）" }, { name: "due_at", label: "原表到期时间（可选）" }];
  const fieldValues = () => Object.fromEntries(Object.entries(mappingInputs).map(([key, input]) => [key, input.value]));
  const refreshRoots = () => rootsPromise = (async () => {
    const version = ++rootsGeneration;
    rootLabel.hidden = template?.contract !== "tree-nodes/v1";
    if (rootLabel.hidden) return;
    const fields = fieldValues();
    if (!source.value || !fields.node_id || !fields.title || !fields.parent_id) { rootPicker.setOptions([]); rootPicker.querySelector('input').disabled = true; return; }
    rootPicker.querySelector('input').disabled = false;
    try {
      const result = await postApi('/api/plugin/config/query-roots', { ...scope, source: { name: source.value, mapping: fields } });
      if (version !== rootsGeneration) return;
      rootPicker.setOptions(result.roots || []);
      const current = result.roots?.find(item => String(item.id) === String(selectedRoot));
      if (selectedRoot !== null && !current) { rootPending = true; status.textContent = '原起始节点不在当前表中，请重新选择或点击全部节点。'; }
      else { rootPending = false; rootPicker.setValue(current?.title || ''); }
    } catch (error) { if (version === rootsGeneration) { rootPending = true; status.textContent = '起始节点读取失败：' + error.message; } }
  })();
  const paint = (values = {}) => {
    mapping.replaceChildren(); mappingInputs = {};
    const columns = entries.find(item => item.name === source.value)?.columns.map(c => c.name) || [];
    for (const role of roles()) {
      const wrapper = make("label", role.label), input = make("select"); input.setAttribute("aria-label", `映射${role.label}`);
      input.append(new Option(role.name === "parent_id" ? "没有上级，全部平铺" : "不使用此字段", ""), ...columns.map(name => new Option(name, name)));
      const candidates = template.contract === 'review-cards/v1' && role.name === 'node_id' ? ['parent_id', 'node_id'] : aliases[role.name] || [role.name];
      input.value = Object.hasOwn(values, role.name) ? values[role.name] || "" : candidates.find(name => columns.includes(name)) || "";
      input.addEventListener("change", () => { editing = null; dirty(); void refreshRoots(); }); wrapper.append(explainConfigField(wrapper, help[role.name] || "mapping"), input); mapping.append(wrapper); mappingInputs[role.name] = input;
    }
    const outputs = [...new Set([...roles().filter(role => mappingInputs[role.name].value || role.name === "parent_id").map(role => role.name), ...columns])];
    orderColumn.replaceChildren(new Option("保持原有顺序", ""), ...outputs.map(name => new Option(name, name)));
    orderColumn.value = model?.order?.[0]?.column || ""; direction.value = model?.order?.[0]?.direction || "asc";
    filterSummary.textContent = filters.length || sourceFilters.length ? `已保存 ${filters.length + sourceFilters.length} 项筛选；在预览表格列头调整。` : "可在预览表格列头筛选，筛选条件会一起保存。";
    for (const [index, rule] of sourceFilters.entries()) {
      const chip = make("button", `${rule.column} ${rule.op || rule.kind} ${JSON.stringify(rule.value ?? rule.values ?? "")} ×`);
      chip.title = "移除此来源筛选"; chip.addEventListener("click", () => { sourceFilters.splice(index, 1); paint(fieldValues()); dirty(); }); filterSummary.append(chip);
    }
    void refreshRoots();
  };
  const adopt = query => {
    model = query; filters = structuredClone(query.filters || []); sourceFilters = structuredClone(query.sourceFilters || []); extraOrder = (query.order || []).slice(1); source.value = query.name;
    selectedRoot = query.subtree?.root ?? null; rootPending = false;
    const projection = query.projection || {}, tree = readDraft().settings.tree || {}, values = {};
    for (const role of roles()) {
      const output = role.name === "node_id" ? tree.id || role.name : role.name === "parent_id" ? tree.parent || role.name : role.name === "title" ? tree.title || role.name : role.name === "content_md" ? tree.details?.[0]?.column || role.name : role.name;
      if (Object.hasOwn(projection, output)) values[role.name] = projection[output];
      else if (projection["*"]) values[role.name] = output;
      else values[role.name] = "";
      if (role.name === 'due_at') values[role.name] = readDraft().settings.scheduler?.kind === 'interval' ? readDraft().settings.scheduler.due || '' : '';
    }
    paint(values);
  };
  const describe = () => postApi("/api/plugin/config/query-describe", readDraft());
  const prepare = async () => {
    const draft = readDraft();
    if (template && !loaded) throw new Error("数据表尚未加载成功，不能保存或覆盖；请返回后重新打开");
    if (!template || mode === "sql") return draft;
    await rootsPromise;
    if (rootPending) throw new Error("请从搜索结果选择起始节点，或点击全部节点");
    const order = orderColumn.value ? [{ column: orderColumn.value, direction: direction.value }, ...extraOrder] : [];
    const result = await postApi("/api/plugin/config/bind", { ...draft, source: { name: source.value, mapping: fieldValues() }, query: { name:source.value, projection: model?.projection, modules:model?.modules || [], sourceFilters, filters, order, ...(selectedRoot === null ? {} : { subtree: { root: selectedRoot } }) } });
    applyDraft(result.config); model = result.config.settings.query; return result.config;
  };
  graphical.addEventListener("click", async () => {
    if (mode === "graphical") return; graphical.disabled = true;
    try { const result = await describe(); if (!result.supported) { status.textContent = result.reason; return; } adopt(result.query); setMode("graphical"); status.textContent = ""; }
    catch (error) { status.textContent = error.message; } finally { graphical.disabled = false; }
  });
  sql.addEventListener("click", async () => {
    if (mode === "sql") return; sql.disabled = true;
    try { await prepare(); setMode("sql"); status.textContent = "SQL 与选表设置使用同一份草稿，切换不会保存。"; }
    catch (error) { status.textContent = error.message; } finally { sql.disabled = false; }
  });
  source.addEventListener("change", () => { if (changes.size) { source.value = model?.name || ""; status.textContent = "请先保存或恢复内容草稿，再更换数据表。"; return; } model = null; filters = []; sourceFilters = []; extraOrder = []; selectedRoot = null; rootPending = false; rootPicker.setValue(''); editing = null; paint(); dirty(); });
  for (const control of [orderColumn, direction]) control.addEventListener("change", () => { extraOrder = []; if (model) model.order = orderColumn.value ? [{column:orderColumn.value,direction:direction.value}] : []; dirty(); });
  return {
    root, get mode() { return mode; }, get available() { return !!template; }, get filters() { return filters; },
    async load(entry, spec) {
      const version = ++generation; ++rootsGeneration; template = spec; root.hidden = !spec; model = null; filters = []; sourceFilters = []; extraOrder = []; selectedRoot = null; rootPending = false; rootPicker.setValue(''); changes.clear(); pending = null; editing = null; loaded = false; status.textContent = "";
      if (!spec) { setMode("sql"); return; } status.textContent = "正在读取数据表…";
      try {
        const sources = await postApi("/api/plugin/config/sources", scope); if (version !== generation) return;
        entries = sources.sources || []; source.replaceChildren(new Option("请选择数据表", ""), ...entries.map(item => new Option(item.label || item.name, item.name))); loaded = true;
        if (!readDraft().sql.trim()) { setMode('graphical'); paint(); status.textContent = '请选择已有表，并为这份显示填写名称。'; return; }
        const result = await describe(); if (version !== generation) return;
        if (result.supported) { adopt(result.query); setMode("graphical"); status.textContent = ""; } else { filters = structuredClone(readDraft().settings.queryFilter?.filters || []); setMode("sql"); status.textContent = result.reason; }
      } catch (error) { if (version === generation) { setMode("sql"); status.textContent = error.message; } }
    },
    prepare,
    async preview() {
      const result = await postApi("/api/plugin/config/preview", await prepare()); editing = result.editing;
      for (const row of result.rows || []) { const change = changes.get(String(row[editing?.key])); if (change) Object.assign(row, change.values); }
      return result;
    },
    canEditCell(row, column) { return !!editing?.columns?.includes(column) && !!editing.versions?.[String(row[editing.key])]; },
    editCell(row, column, value) {
      if (!this.canEditCell(row, column)) throw new Error("此单元格没有可靠的可写来源");
      const key = row[editing.key], identity = String(key), change = changes.get(identity) || { key, version: editing.versions[identity], values: {} };
      change.values[column] = value; changes.set(identity, change); dirty();
    },
    async setFilters(next) {
      if (JSON.stringify(filters) === JSON.stringify(next)) return;
      if (mode === "sql") {
        const result = await describe();
        if (!result.supported) {
          const filtered = await postApi("/api/plugin/config/query-filter", { ...readDraft(), filters: next });
          applyDraft(filtered.config); filters = structuredClone(next); dirty(); return;
        }
        adopt(result.query); setMode("graphical");
      }
      filters = structuredClone(next); dirty(); await prepare(); filterSummary.textContent = `已设置 ${filters.length} 项筛选，将随资料保存。`;
    },
    async save() {
      const payload = { ...await prepare(), changes: [...changes.values()] }, signature = JSON.stringify(payload);
      if (!pending || pending.signature !== signature) pending = { signature, id: createRequestId(root.ownerDocument.defaultView.crypto) };
      return postApi("/api/plugin/config/query-save", { ...payload, request_id: pending.id });
    },
    fork() { changes.clear(); pending = null; },
    dispose() { ++generation; ++rootsGeneration; rootPicker.dispose(); },
  };
}
