import { layoutRect, layoutViewport } from "./viewportGeometry.mjs";

export function createSearchableCombobox({
  options = [],
  placeholder = "搜索或选择",
  ariaLabel = placeholder,
  className = "",
  optionLabel = (option) => String(option.label ?? option.value ?? ""),
  optionValue = (option) => String(option.value ?? ""),
  onInput,
  onSelect,
}) {
  const root = document.createElement("div");
  root.className = `wb-searchable-combobox ${className}`.trim();
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", ariaLabel);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  const list = document.createElement("div");
  list.className = "wb-searchable-combobox-list";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  root.append(input, list);
  let allOptions = [...options];
  let composing = false;
  const position = () => {
    if (!root.closest(".wb-preview-actions")) return;
    const rect = layoutRect(input);
    list.style.position = "fixed";
    list.style.left = rect.left + "px"; list.style.top = rect.bottom + 4 + "px";
    list.style.width = rect.width + "px";
    list.style.maxHeight = Math.max(80, Math.min(300, layoutViewport(list).height - rect.bottom - 12)) + "px";
  };
  const render = () => {
    const query = input.value.trim().toLocaleLowerCase();
    list.replaceChildren(...allOptions.filter((option) => optionLabel(option).toLocaleLowerCase().includes(query) || optionValue(option).toLocaleLowerCase().includes(query)).map((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wb-searchable-combobox-option";
      button.setAttribute("role", "option");
      button.textContent = optionLabel(option);
      button.addEventListener("click", () => { input.value = optionValue(option); list.hidden = true; input.setAttribute("aria-expanded", "false"); onSelect?.(option); });
      return button;
    }));
    list.hidden = false;
    position();
    input.setAttribute("aria-expanded", "true");
  };
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); };
  const onViewportChange = (event) => {
    if (!list.hidden && !list.contains(event.target)) position();
  };
  document.addEventListener("scroll", onViewportChange, true);
  window.addEventListener("resize", onViewportChange);
  const onOutsidePointer = (event) => { if (!root.contains(event.target)) close(); };
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; onInput?.(input.value); render(); });
  input.addEventListener("input", () => { if (composing || input.isComposing) return; onInput?.(input.value); render(); });
  input.addEventListener("focus", render);
  input.addEventListener("keydown", (event) => { if (composing || event.isComposing || event.keyCode === 229) return; if (event.key === "Escape") close(); });
  document.addEventListener("pointerdown", onOutsidePointer, true);
  root.setOptions = (nextOptions) => { allOptions = [...nextOptions]; if (!composing && !list.hidden) render(); };
  root.getValue = () => input.value.trim();
  root.setValue = (value) => { input.value = value || ""; };
  root.close = close;
  root.dispose = () => { document.removeEventListener("pointerdown", onOutsidePointer, true); document.removeEventListener("scroll", onViewportChange, true); window.removeEventListener("resize", onViewportChange); };
  return root;
}
