export const PLUGIN_MIME = "application/x-workbench-plugin";
export const CLEAR_MIME = "application/x-workbench-clear";
const TRANSFER_MIME = "application/x-workbench-transfer";

let session = null;

export function currentDrag() {
  return session;
}

/** A pane drag starts on the pane itself. A descendant element keeps its own gesture. */
export function isLayoutDragSource(eventTarget, dragHost) {
  return eventTarget === dragHost;
}

function dataset() {
  return document?.documentElement?.dataset || null;
}

function remember(next) {
  session = next;
  const data = dataset();
  if (!data) return;
  data.wbDrag = next.kind;
  if (next.label) data.wbTransferLabel = next.label;
  else delete data.wbTransferLabel;
  if (next.type) data.wbTransferType = next.type;
  else delete data.wbTransferType;
}

export function endDrag() {
  session = null;
  const data = dataset();
  if (data) {
    delete data.wbDrag;
    delete data.wbTransferLabel;
    delete data.wbTransferType;
  }
  document?.querySelectorAll?.(".wb-drag-chip").forEach((node) => node.remove());
}

function preview(event, text) {
  if (!document?.body || !event.dataTransfer?.setDragImage) return;
  const chip = document.createElement("div");
  chip.className = "wb-drag-chip";
  chip.textContent = text || "";
  document.body.append(chip);
  event.dataTransfer.setDragImage(chip, 12, 12);
}

function finishOnEnd() {
  if (!document?.addEventListener) return;
  const end = () => {
    document.removeEventListener("dragend", end, true);
    endDrag();
  };
  document.addEventListener("dragend", end, true);
}

export function beginLayoutDrag(event, id, label = "插件") {
  event.dataTransfer.setData(PLUGIN_MIME, id);
  event.dataTransfer.effectAllowed = "copyMove";
  remember({ kind: "layout", id });
  preview(event, label);
  finishOnEnd();
}

export function beginClearDrag(event) {
  event.dataTransfer.setData(CLEAR_MIME, "1");
  event.dataTransfer.effectAllowed = "move";
  remember({ kind: "clear" });
  preview(event, "清空");
  finishOnEnd();
}

export function beginTransferDrag(event, { payload, type, label }) {
  event.stopPropagation();
  event.dataTransfer.setData(TRANSFER_MIME, payload);
  event.dataTransfer.effectAllowed = "copy";
  remember({ kind: "transfer", type, label });
  preview(event, label);
  finishOnEnd();
}

export function layoutDragId(dataTransfer) {
  return dataTransfer?.getData?.(PLUGIN_MIME) || "";
}
