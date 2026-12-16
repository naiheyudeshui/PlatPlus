export function createTreeMappingEditor(settingsInput, onDirty) {
  const root = document.createElement("fieldset");
  root.className = "wb-tree-mapping";
  const legend = document.createElement("legend");
  legend.textContent = "树关系与详情模块";
  root.append(legend);
  const fields = {};
  const field = (name, label, options = null) => {
    const wrapper = document.createElement("label");
    wrapper.textContent = label;
    const input = document.createElement(options ? "select" : "input");
    input.setAttribute("aria-label", label);
    if (options) for (const [value, text] of options) input.append(new Option(text, value));
    fields[name] = input;
    wrapper.append(input); root.append(wrapper);
    input.addEventListener("change", sync);
  };
  const modules = document.createElement("div");
  const warning = document.createElement("p");
  const read = () => {
    const value = JSON.parse(settingsInput.value || "{}");
    if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("模块设置必须是 JSON 对象");
    return value;
  };
  function sync() {
    try {
      const value = read();
      value.tree = { ...(value.tree || {}), id: fields.id.value, parent: fields.parent.value, title: fields.title.value, orphans: fields.orphans.value,
        details: [...modules.children].map((row) => ({ column: row.querySelector('[data-field="column"]').value, label: row.querySelector('[data-field="label"]').value, format: row.querySelector("select").value })) };
      settingsInput.value = JSON.stringify(value, null, 2);
      warning.textContent = ""; onDirty();
    } catch (error) { warning.textContent = error.message; }
  }
  field("id", "节点 ID 列"); field("parent", "父节点 ID 列"); field("title", "节点标题列");
  field("orphans", "缺失父节点处理", [["error", "报错，要求关系完整"], ["root", "提升为根并警告"]]);
  const addRow = (detail = {}) => {
    const row = document.createElement("div"); row.className = "wb-config-actions";
    for (const [key, label] of [["column", "详情来源列"], ["label", "详情模块名称"]]) {
      const input = document.createElement("input"); input.dataset.field = key;
      input.setAttribute("aria-label", label); input.placeholder = label; input.value = detail[key] || "";
      input.addEventListener("input", sync); row.append(input);
    }
    const format = document.createElement("select"); format.setAttribute("aria-label", "详情显示格式");
    format.append(new Option("Markdown", "markdown"), new Option("纯文本", "text")); format.value = detail.format || "markdown";
    format.addEventListener("change", sync);
    const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "删除模块";
    remove.addEventListener("click", () => { row.remove(); sync(); });
    row.append(format, remove); modules.append(row);
  };
  const add = document.createElement("button"); add.type = "button"; add.textContent = "新增详情模块";
  add.addEventListener("click", () => { addRow(); sync(); });
  root.append(modules, add, warning);
  const refresh = () => {
    try {
      const mapping = read().tree || {};
      fields.id.value = mapping.id || "node_id"; fields.parent.value = mapping.parent || "parent_id"; fields.title.value = mapping.title || "title";
      fields.orphans.value = mapping.orphans || "error";
      modules.replaceChildren();
      for (const detail of mapping.details || [{ column: "answer_md", label: "知识详情", format: "markdown" }]) addRow(detail);
      warning.textContent = "";
    } catch (error) { warning.textContent = error.message; }
  };
  settingsInput.addEventListener("input", refresh);
  return { root, refresh };
}
