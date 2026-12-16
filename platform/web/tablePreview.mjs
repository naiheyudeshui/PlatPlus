import { describeColumnFilter, openTableFilterPopover } from "./workbenchPlatform.mjs";
import { renderTableRows } from "./components/tableSurface.mjs";
import { createUiIcon } from "./icons.mjs";

export function rowMatchesFilter(row, filter) {
  const value = row[filter.column];
  if (filter.kind === "compare") {
    const other = filter.value;
    if (filter.op === "IS" || filter.op === "=") return value === other;
    if (filter.op === "IS NOT" || filter.op === "!=" || filter.op === "<>") return value !== other;
    if (filter.op === ">") return value > other;
    if (filter.op === "<") return value < other;
    if (filter.op === ">=") return value >= other;
    if (filter.op === "<=") return value <= other;
    return false;
  }
  if (filter.kind === "choices") return !filter.values?.length || filter.values.includes(String(value ?? ""));
  if (filter.kind === "range") return value != null && value !== "" && Number.isFinite(Number(value)) && (filter.min === "" || Number(value) >= Number(filter.min)) && (filter.max === "" || Number(value) <= Number(filter.max));
  return !filter.value || String(value ?? "").toLocaleLowerCase().includes(filter.value.toLocaleLowerCase());
}

export function renderTablePreview(root, { rows, columns, labels = {}, onChange, onFiltersChange, onEditCell, canEditCell = () => false, initialFilters = [], ariaLabel = "数据候选表格", leadingActions = [], extraActions = [], trailingActions = [] }) {
  const filters = new Map(initialFilters.map((filter, index) => [filter.kind === "compare" ? `${filter.column}:${index}` : filter.column, filter]));
  let page = 0;
  const pageSize = 50;
  const make = (tag, text, className) => { const node = document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; if (tag === "button") node.type = "button"; return node; };
  const summary = make("p"); summary.setAttribute("role", "status");
  const actions = make("div", null, "wb-config-actions wb-unified-action-bar wb-preview-actions");
  const iconAction = (label, icon, className = "") => {
    const button = make("button", null, `wb-unified-action ${className}`.trim());
    button.setAttribute("aria-label", label); button.title = label;
    button.append(createUiIcon(root.ownerDocument, icon));
    const text = make("span", label, "wb-visually-hidden"); button.append(text);
    return button;
  };
  const clear = iconAction("清空列筛选", "close");
  const previous = make("button", "上一页");
  const next = make("button", "下一页");
  let selectedCell = null;
  const edit = iconAction("编辑选中内容", "edit"); edit.hidden = !onEditCell; edit.disabled = true;
  const editSelected = () => { if (selectedCell && canEditCell(selectedCell.row, selectedCell.column)) onEditCell?.(selectedCell.cell, selectedCell.row, selectedCell.column); };
  edit.addEventListener("click", editSelected);
  for (const [button, label, path] of [[previous, "上一页", "m6 15 6-6 6 6"], [next, "下一页", "m6 9 6 6 6-6"]]) {
    button.textContent = ""; button.setAttribute("aria-label", label); button.title = label;
    button.className = "wb-tree-icon-button";
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="' + path + '"/></svg>';
  }
  const frame = make("div", null, "wb-preview-frame");
  const table = make("table"); table.setAttribute("aria-label", ariaLabel); table.style.tableLayout = "fixed"; frame.append(table);
  actions.append(...leadingActions, clear, ...extraActions, edit, previous, next, ...trailingActions); root.replaceChildren(summary, actions, frame);
  const width = (column) => { const values = rows.slice(0, 80).map((row) => String(row[column] ?? "").replace(/\s+/g, " ")); const length = Math.max(String(labels[column] || column).length, ...values.map((value) => Math.min(value.length, 36))); return Math.max(112, Math.min(320, 28 + length * 8)); };
  const render = () => {
    const filtered = rows.filter((row) => [...filters.values()].every((filter) => rowMatchesFilter(row, filter)));
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize)); page = Math.min(Math.max(page, 0), pages - 1);
    summary.textContent = `全部 ${rows.length} 条 · 筛选后 ${filtered.length} 条 · 第 ${page + 1} / ${pages} 页`; previous.disabled = page === 0; next.disabled = page >= pages - 1;
    const widths = columns.map(width);
    table.style.setProperty("--table-min-width", `${widths.reduce((sum, value) => sum + value, 0)}px`);
    const head = document.createElement("thead"); const header = document.createElement("tr");
    const clearColumn = column => { for (const [key, filter] of filters) if (filter.column === column) filters.delete(key); };
    const filtersChanged = () => { page = 0; render(); onFiltersChange?.([...filters.values()]); };
    columns.forEach((column, index) => { const cell = document.createElement("th"); cell.style.width = `${widths[index]}px`; const active = [...filters.values()].some(filter => filter.column === column); const button = make("button", `${labels[column] || column}${active ? " ●" : "⌄"}`); button.setAttribute("aria-label", `筛选 ${labels[column] || column}`); button.addEventListener("click", () => { const descriptor = describeColumnFilter(columns.map((name) => ({ name })), rows, column); openTableFilterPopover({ anchor: button, descriptor, current: filters.get(column), labels: { clear: "清除本列", apply: "应用", search: "搜索", minimum: "最小值", maximum: "最大值", values: "可选值" }, onApply: (filter) => { clearColumn(column); filters.set(column, filter); filtersChanged(); }, onClear: () => { clearColumn(column); filtersChanged(); } }); }); cell.append(button); header.append(cell); }); head.append(header);
    const body = document.createElement("tbody");
    selectedCell = null; edit.disabled = true;
    renderTableRows(body, { rows: filtered.slice(page * pageSize, (page + 1) * pageSize), columns, columnWidth: width,
      onSelectCell: (cell, row, column) => { selectedCell = { cell, row, column }; edit.disabled = !canEditCell(row, column); },
      onEditCell: (cell, row, column) => { if (canEditCell(row, column)) onEditCell?.(cell, row, column); },
    });
    body.querySelectorAll("td").forEach(cell => cell.classList.add("wb-preview-long-text"));
    table.replaceChildren(head, body); onChange?.(filtered);
  };
  clear.addEventListener("click", () => { filters.clear(); page = 0; render(); onFiltersChange?.([]); }); previous.addEventListener("click", () => { page -= 1; render(); }); next.addEventListener("click", () => { page += 1; render(); }); render();
  return { render, rows: () => rows.filter((row) => [...filters.values()].every((filter) => rowMatchesFilter(row, filter))), filters: () => [...filters.values()] };
}
