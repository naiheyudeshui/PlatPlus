function normalizeOptions(options = []) {
  return options.map((option) => typeof option === "object"
    ? { value: String(option.value ?? ""), label: String(option.label ?? option.value ?? "") }
    : { value: String(option), label: String(option) });
}

function createEditor(documentRef, { editor, options, value, rows = 2, maxLength }) {
  let input;
  if (editor === "select") {
    input = documentRef.createElement("select");
    for (const choice of normalizeOptions(options)) {
      const option = documentRef.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      input.append(option);
    }
  } else if (editor === "textarea") {
    input = documentRef.createElement("textarea");
    input.rows = rows;
    input.wrap = "soft";
  } else {
    input = documentRef.createElement("input");
    input.type = editor === "number" ? "number" : "text";
    if (editor === "number") input.step = "any";
  }
  input.className = "cell-editor";
  if (maxLength) input.maxLength = maxLength;
  input.value = value;
  return input;
}

export function editCellInline(cell, {
  value = "",
  editor = "text",
  options = [],
  rows = 2,
  maxLength,
  format = (nextValue) => nextValue || "—",
  save,
  onError,
} = {}) {
  if (!cell || cell.classList.contains("cell-editing")) return null;
  const original = value == null ? "" : String(value);
  const input = createEditor(cell.ownerDocument, { editor, options, value: original, rows, maxLength });
  const originalDisplay = cell.textContent;
  let finished = false;

  const restore = () => {
    cell.classList.remove("cell-editing", "cell-saving");
    cell.textContent = originalDisplay;
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    restore();
  };
  const commit = async () => {
    if (finished) return;
    const nextValue = input.value;
    if (nextValue === original) { cancel(); return; }
    finished = true;
    cell.classList.add("cell-saving");
    input.disabled = true;
    try {
      await save?.(nextValue);
      cell.classList.remove("cell-editing", "cell-saving");
      cell.textContent = format(nextValue);
    } catch (error) {
      restore();
      onError?.(error);
    }
  };

  cell.classList.add("cell-editing");
  cell.replaceChildren(input);
  input.focus();
  input.select?.();
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (input.tagName !== "TEXTAREA" || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void commit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  input.addEventListener("blur", () => { void commit(); }, { once: true });
  return { input, commit, cancel };
}

export function attachInlineCellEditor(cell, options, { event = "dblclick" } = {}) {
  cell.classList.add("inline-editable-cell");
  cell.tabIndex = 0;
  cell.addEventListener(event, () => editCellInline(cell, typeof options === "function" ? options() : options));
  cell.addEventListener("keydown", (keyboardEvent) => {
    if (keyboardEvent.target !== cell || (keyboardEvent.key !== "Enter" && keyboardEvent.key !== "F2")) return;
    keyboardEvent.preventDefault();
    editCellInline(cell, typeof options === "function" ? options() : options);
  });
  return cell;
}
