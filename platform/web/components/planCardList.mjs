import { createSortableList } from "./sortableList.mjs";
import { bindTouchDrag } from "../touchDrag.mjs?v=20261102-touch-owner1";
import { createDragFeedback } from "./dragFeedback.mjs";

/** Presentation ordering with optional host persistence. Never changes source rows. */
export function createPlanCardList({ container, storageKey, getSelectedId, onSelect,
  canInteract = () => true, onError = () => {}, onDragStart = () => {}, onDragEnd = () => {}, onOrderChange = () => {}, onActivate = () => {} }) {
  const doc = container.ownerDocument, view = doc.defaultView;
  const mime = "application/x-workbench-plan-order";
  let order = [], dragId = null, ghost = null, suppressUntil = 0, disposed = false;
  let releases = [];
  try {
    const saved = storageKey ? JSON.parse(view.localStorage.getItem(storageKey) || "[]") : [];
    if (Array.isArray(saved)) order = [...new Set(saved.filter(id => typeof id === "string"))];
  } catch { /* Unavailable storage does not prevent reading/selecting plans. */ }
  const items = () => [...container.children].filter(el => el.classList.contains("study-plan-card"));
  const idOf = el => el.dataset.configId;
  const markSelected = () => {
    for (const card of items()) {
      const selected = idOf(card) === getSelectedId();
      card.classList.toggle("is-selected", selected);
      card.setAttribute("aria-current", String(selected));
      card.querySelector(".study-plan-select")?.setAttribute("aria-pressed", String(selected));
    }
  };
  const select = id => {
    if (disposed || !canInteract()) return false;
    if (id !== getSelectedId()) onSelect(id);
    markSelected();
    return true;
  };
  const activate = id => { if (select(id)) onActivate(id); };
  const stop = () => { dragId = null; ghost?.dispose(); ghost = null; for (const card of items()) card.classList.remove("is-drag-source"); };
  const sorter = createSortableList({ container, axis: "grid", getItems: items, getId: card => card.dataset.sortId,
    getDragId: () => canInteract() ? dragId : null,
    onCommit: ({ id, order: next }) => {
      if (!canInteract()) return;
      const visible = next.map(token => token.slice(5));
      const selected = new Set(visible), moving = [...visible];
      order = order.map(key => selected.has(key) ? moving.shift() : key).concat(moving);
      try { if (storageKey) view.localStorage.setItem(storageKey, JSON.stringify(order)); }
      catch (error) { onError(new Error(`排序已调整，但未能保存到浏览器：${error.message}`)); }
      Promise.resolve().then(() => onOrderChange(visible)).catch(onError);
      const byId = new Map(items().map(card => [idOf(card), card]));
      for (const key of order) if (byId.has(key)) container.append(byId.get(key));
      suppressUntil = Date.now() + 450;
      const focused = doc.activeElement?.closest?.(".study-plan-card");
      if (focused && focused.dataset.sortId === id) focused.focus();
    }, onError,
  });
  const finish = () => { if (dragId !== null) suppressUntil = Date.now() + 450; stop(); onDragEnd(); };
  const escape = event => { if (event.key === "Escape") { sorter.cancel(); finish(); } };
  doc.addEventListener("dragend", finish);
  doc.addEventListener("keydown", escape);
  view.addEventListener("blur", finish);

  return {
    setOrder(next) { if (Array.isArray(next)) order = [...new Set(next.filter(id => typeof id === "string"))]; },
    getOrder() { return [...order]; },
    ordered(entries) {
      const positions = new Map(order.map((id, index) => [id, index]));
      return [...entries].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
    },
    select,
    beforeRender() { sorter.cancel(); stop(); for (const release of releases.splice(0)) release(); },
    bind(card, id) {
      card.dataset.configId = id;
      card.tabIndex = 0;
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", card.querySelector(".study-plan-select").textContent);
      card.draggable = true;
      // Keep the built-in tree's API ID unchanged while using a nonempty drag token.
      card.dataset.sortId = `plan:${id}`;
      const choose = card.querySelector(".study-plan-select");
      const handle = doc.createElement("button"); handle.type="button"; handle.className="wb-plan-card-handle";
      handle.dataset.helpAction = "plan-drag";
      handle.setAttribute("aria-label", `拖动 ${choose.textContent}`); handle.title="拖动资料；卡片空白处可上下滑动";
      const dots=doc.createElement("span"); dots.setAttribute("aria-hidden","true");
      for(let n=0;n<6;n++) dots.append(doc.createElement("i")); handle.append(dots); card.append(handle);
      handle.addEventListener("click", event => { event.stopPropagation(); if (Date.now() >= suppressUntil) select(id); });
      choose.addEventListener("click", () => { if (Date.now() >= suppressUntil) activate(id); });
      card.addEventListener("click", event => {
        if (Date.now() < suppressUntil || event.target.closest("button,a,input,select,textarea")) return;
        activate(id);
      });
      card.addEventListener("keydown", event => {
        if (event.target !== card || !["Enter", " "].includes(event.key)) return;
        event.preventDefault(); activate(id);
      });
      const start = event => {
        if (!canInteract() || (event.target.closest?.("button") && !event.target.closest(".study-plan-select,.wb-plan-card-handle"))) {
          event.preventDefault(); return;
        }
        event.stopPropagation();
        dragId = card.dataset.sortId;
        event.dataTransfer.setData(mime, dragId);
        event.dataTransfer.effectAllowed = "move";
        card.classList.add("is-drag-source");
        onDragStart(id, event);
        if (event.wbTouchDrag) {
          ghost = createDragFeedback({ source:card, className:"study-plan-drag-ghost", content:[doc.createTextNode(card.getAttribute("aria-label"))] });
        }
      };
      card.addEventListener("dragstart", start);
      const move = touch => ghost?.move(touch);
      releases.push(bindTouchDrag(handle, { startOnMove:true, onStart:start, onMove:move, onEnd:finish }));
      releases.push(bindTouchDrag(card, {
        accepts: target => !target.closest(".wb-plan-card-handle") && (!target.closest("button,a,input,select,textarea") || !!target.closest(".study-plan-select")),
        onStart: start,
        onMove: move,
        onEnd: finish,
      }));
      markSelected();
    },
    dispose() {
      disposed = true; sorter.dispose(); stop();
      for (const release of releases.splice(0)) release();
      doc.removeEventListener("dragend", finish); doc.removeEventListener("keydown", escape); view.removeEventListener("blur", finish);
    },
  };
}
