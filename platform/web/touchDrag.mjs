/** Long-press transport for the same drag/drop handlers used by desktop. */
export function bindTouchDrag(source, { onStart, onMove, onEnd, accepts = () => true, holdMs = 300, startOnMove = false } = {}) {
  const document = source.ownerDocument, view = document.defaultView;
  // Dedicated tools can drag immediately. Scrollable Dock/directory sources
  // keep the hold sensor, so ordinary swipes still belong to their scroller.
  const originalTouchAction = source.style.touchAction;
  if (startOnMove) source.style.touchAction = "none";
  let gesture = null, timer = null, lastClickBlock = null;
  const emit = (target, type, touch, dataTransfer) => {
    if (!target) return;
    const event = new view.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: touch.clientX, clientY: touch.clientY, dataTransfer, relatedTarget: null, wbTouchDrag: true });
    target.dispatchEvent(event); return event;
  };
  const hit = (touch) => document.elementFromPoint?.(touch.clientX, touch.clientY) || null;
  const moveTarget = (touch) => {
    onMove?.(touch);
    const target = hit(touch);
    if (target !== gesture.target) { emit(gesture.target, "dragleave", touch, gesture.dataTransfer); gesture.target = target; }
    emit(target, "dragover", touch, gesture.dataTransfer);
  };
  const activate = () => {
    if (!gesture || gesture.active) return;
    view.clearTimeout(timer); timer = null; gesture.active = true;
    onStart?.({ target: source, dataTransfer: gesture.dataTransfer, wbTouchDrag: true, preventDefault() {}, stopPropagation() {} });
    if (gesture) moveTarget(gesture.touch);
  };
  const stop = (event, drop = false) => {
    if (!gesture || gesture.ending) return;
    const ended = gesture; ended.ending = true; view.clearTimeout(timer); timer = null;
    if (ended.active) {
      event?.preventDefault(); const touch = [...(event?.changedTouches || [])].find((item) => item.identifier === ended.id) || ended.touch;
      if (drop) { moveTarget(touch); emit(gesture.target, "drop", touch, ended.dataTransfer); }
      else emit(ended.target, "dragleave", touch, ended.dataTransfer);
      const block = (click) => { if (click.detail && (source.contains(click.target) || ended.target?.contains(click.target))) { click.preventDefault(); click.stopImmediatePropagation(); } };
      document.addEventListener("click", block, true); const removeBlock = () => { document.removeEventListener("click", block, true); if (lastClickBlock === removeBlock) lastClickBlock = null; };
      lastClickBlock?.(); lastClickBlock = removeBlock; view.setTimeout(removeBlock, 450);
      emit(source.isConnected ? source : document, "dragend", touch, ended.dataTransfer);
      onEnd?.();
    }
    gesture = null; document.removeEventListener("touchmove", move); document.removeEventListener("touchend", end);
    document.removeEventListener("touchcancel", cancel); document.removeEventListener("touchstart", multi); view.removeEventListener("blur", cancel); document.removeEventListener("keydown", escape);
  };
  const move = (event) => {
    const touch = [...event.touches].find((item) => item.identifier === gesture?.id);
    if (!touch || event.touches.length !== 1) { stop(event); return; }
    if (!gesture.active) {
      const distance = Math.hypot(touch.clientX - gesture.origin.clientX, touch.clientY - gesture.origin.clientY);
      if (startOnMove && distance > 6) { gesture.touch = touch; activate(); }
      else { if (distance > 10) stop(); return; }
    }
    if (!gesture) return;
    event.preventDefault(); gesture.touch = touch; moveTarget(touch);
  };
  const end = (event) => stop(event, true), cancel = (event) => stop(event), multi = (event) => { if (event.touches.length !== 1) stop(event); }, escape = (event) => { if (event.key === "Escape") stop(event); };
  const start = (event) => {
    if (event.touches.length !== 1 || !accepts(event.target) || gesture) return;
    const touch = event.touches[0], values = new Map();
    const dataTransfer = { setData: (type, value) => values.set(type, String(value)), getData: (type) => values.get(type) || "", get types() { return [...values.keys()]; }, effectAllowed: "all", dropEffect: "none" };
    gesture = { id: touch.identifier, touch, origin: touch, target: null, dataTransfer, active: false };
    document.addEventListener("touchmove", move, { passive: false }); document.addEventListener("touchend", end, { passive: false }); document.addEventListener("touchcancel", cancel); document.addEventListener("touchstart", multi); view.addEventListener("blur", cancel); document.addEventListener("keydown", escape);
    timer = view.setTimeout(activate, holdMs);
  };
  const context = (event) => { if (gesture) event.preventDefault(); };
  // Android WebView can start an HTML drag after the hold sensor has already
  // claimed the same finger. That native handoff cancels the touch stream and
  // clears our preview. Keep one transport until this touch ends; mouse drags
  // (with no touch gesture) still reach their ordinary dragstart handlers.
  const nativeDrag = (event) => {
    if (gesture) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  source.addEventListener("dragstart", nativeDrag, true);
  source.addEventListener("touchstart", start, { passive: true }); source.addEventListener("contextmenu", context);
  return () => { stop(); lastClickBlock?.(); if (startOnMove) source.style.touchAction = originalTouchAction; source.removeEventListener("dragstart", nativeDrag, true); source.removeEventListener("touchstart", start); source.removeEventListener("contextmenu", context); };
}
