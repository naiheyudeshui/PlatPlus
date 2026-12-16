import { layoutRect, layoutScale } from "./viewportGeometry.mjs";
import { createLivePanePreview } from "./livePanePreview.mjs?v=20261102-final-fit1";
import { appendDragGrip } from './components/dragGrip.mjs';
export { projectBspLeafRects } from "./bspDrop.mjs";
import { beginLayoutDrag, currentDrag, isLayoutDragSource, layoutDragId } from "./dragGesture.mjs";
import { clampRatioForRect, RESIZE_MIN_PANE_PX } from "./layoutGeometry.mjs";
import { bindTouchDrag } from "./touchDrag.mjs?v=20261102-touch-owner1";
import { createExpandableToolbar } from "./components/expandableToolbar.mjs?v=20261201-empty-pane";
import { createUiIcon } from "./icons.mjs?v=20261201-empty-pane";

/** BSP owns geometry; plugin business data never enters this renderer. */
export function createBspWorkspaceRenderer({ container, renderLeaf, onDrop, onRatioChange, onDropRejected, onPaneAction, preview: sharedPreview, revision = 0 }) {
  if (!container) throw new Error("BSP renderer requires a container");
  const doc = container.ownerDocument, view = doc.defaultView;
  const preview = sharedPreview || createLivePanePreview({ container });
  let disposed = false, cleanup = [], sensor = null, holdTimer, suppressedClick;
  let pressedLeaf = null;
  let openToolbar = null;
  const closeToolbar = () => { openToolbar?.setExpanded(false); openToolbar = null; };
  const releasePressed = () => { pressedLeaf?.classList.remove("is-move-pressed"); pressedLeaf = null; };
  const pressLeaf = (leaf) => { releasePressed(); pressedLeaf = leaf; leaf.classList.add("is-move-pressed"); };
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanup.push(() => target.removeEventListener(type, handler, options));
  };
  const status = doc.createElement("div");
  status.className = "wb-layout-live-status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const markersOff = () => container.querySelectorAll(".wb-bsp-drop-zone").forEach((el) => el.remove());
  const clearPreview = () => { markersOff(); preview.restore(); };
  const sensorOff = () => {
    view.clearTimeout?.(holdTimer); holdTimer = null;
    if (sensor?.started) suppressedClick = {control: sensor.control, until: Date.now() + 500};
    if (sensor?.pointerId != null && doc.documentElement.hasPointerCapture?.(sensor.pointerId)) doc.documentElement.releasePointerCapture(sensor.pointerId);
    sensor = null;
    doc.querySelectorAll(".wb-app-menu.is-dragging").forEach((el) => el.classList.remove("is-dragging"));
  };
  const cancel = () => { releasePressed(); sensorOff(); clearPreview(); };
  const submit = (event) => {
    const selected = preview.freeze();
    if (!selected) { clearPreview(); return; }
    let result;
    try { result = onDrop?.({ ...selected, event }); } catch { preview.fail(); return; }
    const done = (accepted) => {
      // A real render consumes the handoff synchronously. Standalone clients
      // must still release their frozen session if they never render.
      if (preview.state === "committing") { if (accepted === false) preview.fail(); else preview.detach(); }
    };
    if (result?.then) Promise.resolve(result).then(done, () => preview.fail()); else done(result);
  };
  const over = (event) => {
    const drag = currentDrag();
    if (drag?.kind !== "layout") return;
    if (preview.state === "committing") { if (container.contains(event.target)) event.preventDefault(); return; }
    if (!container.contains(event.target)) { clearPreview(); return; }
    event.preventDefault(); markersOff();
    preview.update(drag.id, event.clientX, event.clientY);
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  };
  const drop = (event) => {
    const drag = currentDrag();
    if (drag?.kind !== "layout" || !container.contains(event.target)) return;
    event.preventDefault();
    preview.update(layoutDragId(event.dataTransfer) || drag.id, event.clientX, event.clientY);
    const value = preview.flush();
    if (value?.allowed === false) { onDropRejected?.({ zone: value.zone, rect: value.rect, event }); clearPreview(); return; }
    submit(event);
  };
  const inputSource = (target) => {
    const control = target.closest?.("[data-layout-source],.wb-launcher-shortcut,.wb-launcher-result");
    if (!control || control.disabled || (control.matches(".wb-layout-drag-handle") && !container.contains(control))) return null;
    return { control, id: control.dataset.layoutSource || control.dataset.pluginId };
  };
  const keyboardPreview = () => {
    const target = sensor.targets[sensor.index], r = target.rect, zone = sensor.zone;
    const x = zone === "left" ? r.left + 1 : zone === "right" ? r.right - 1 : r.left + r.width / 2;
    const y = zone === "top" ? r.top + 1 : zone === "bottom" ? r.bottom - 1 : r.top + r.height / 2;
    preview.update(sensor.id, x, y); preview.flush();
    status.textContent = `${target.label} · ${zone}；Tab 切换窗格，Enter 放置，Escape 取消`;
  };
  const keydown = (event) => {
    if (event.key === "Escape") { cancel(); return; }
    if (sensor?.mode === "keyboard") {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", "Enter", " "].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Enter" || event.key === " ") { submit(event); sensorOff(); releasePressed(); return; }
      if (event.key === "Tab") sensor.index = (sensor.index + (event.shiftKey ? -1 : 1) + sensor.targets.length) % sensor.targets.length;
      else sensor.zone = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" }[event.key];
      keyboardPreview(); return;
    }
    if (event.key !== " " || preview.state === "committing") return;
    const source = inputSource(event.target); if (!source?.id) return;
    const targets = [...container.querySelectorAll(".wb-bsp-leaf")].filter((el) => el.dataset.leafId !== source.id)
      .map((el) => ({ rect: el.getBoundingClientRect(), label: el.dataset.pluginId }));
    if (!targets.length) return;
    event.preventDefault(); event.stopPropagation();
    sensor = { ...source, started: true, mode: "keyboard", targets, index: 0, zone: "replace" };
    const leaf = source.control.closest(".wb-bsp-leaf"); if (leaf) pressLeaf(leaf);
    keyboardPreview();
  };
  const renderNode = (node) => {
    if (!node) return doc.createElement("div");
    if (node.kind === "leaf") {
      const leaf = doc.createElement("section"); leaf.className = "wb-bsp-leaf";
      Object.assign(leaf.dataset, { leafId: node.id, pluginId: node.pluginId || "", instanceId: node.instanceId || "" }); leaf.draggable = false;
      // A draggable ancestor blocks text selection in everything inside it, and
      // Chrome decides between "drag element" and "select text" before a
      // pointerdown handler's attribute change takes effect. So the leaf is only
      // armed while the (unpressed) pointer rests on the leaf's own frame, never
      // over its content; explicit child drag sources (including the move
      // handle) remain draggable at all times.
      const armDrag = event => { if (!event.buttons) leaf.draggable = !!node.pluginId && event.target === leaf; };
      const restoreDrag = () => { leaf.draggable = false; };
      listen(leaf, "pointerover", armDrag);
      listen(leaf, "pointermove", armDrag);
      listen(leaf, "pointerleave", restoreDrag);
      listen(leaf, "pointerdown", event => { leaf.draggable = !!node.pluginId && event.target === leaf; }, true);
      listen(doc, "pointerup", restoreDrag, true);
      listen(doc, "pointercancel", restoreDrag, true);
      listen(doc, "dragend", restoreDrag, true);
      listen(view, "blur", restoreDrag);
      listen(leaf, "dragstart", (event) => { if (isLayoutDragSource(event.target, leaf)) beginLayoutDrag(event, node.id, "插件"); });
      const content = renderLeaf(node, leaf); if (content) leaf.append(content);
      const handle = doc.createElement("button"); handle.type = "button"; handle.className = "wb-layout-drag-handle wb-bsp-move-handle";
      appendDragGrip(handle);
      handle.dataset.layoutSource = node.id; handle.draggable = !!node.pluginId;
      handle.title = "窗格操作：点击展开，拖动或长按移动；空格启动键盘移动"; handle.setAttribute("aria-label", `${node.pluginId}：${handle.title}`);
      let toolbar;
      if (onPaneAction) {
        const leading = doc.createElement("div"), trailing = doc.createElement("div");
        for (const [action, label, icon, group] of [
          ["split-rows", "上下拆分", "split-rows", leading],
          ["split-columns", "左右拆分", "split-columns", leading],
          ["clear", "清空窗格", "clear-pane", trailing],
          ["close", "关闭窗格", "close", trailing],
        ]) {
          const button = doc.createElement("button"); button.type = "button";
          button.title = label; button.setAttribute("aria-label", label); button.append(createUiIcon(doc, icon));
          listen(button, "click", () => {
            closeToolbar();
            Promise.resolve().then(() => onPaneAction(node.id, action)).catch(error => onDropRejected?.({ error }));
          });
          group.append(button);
        }
        toolbar = createExpandableToolbar({ document:doc, trigger:handle, content:trailing, leadingContent:leading, label:"窗格操作", animateHeight:false });
        toolbar.element.classList.add("wb-pane-actions");
        listen(handle, "click", () => {
          if (toolbar.expanded) { if (openToolbar !== toolbar) closeToolbar(); openToolbar = toolbar; }
          else if (openToolbar === toolbar) openToolbar = null;
        });
        leaf.append(toolbar.element); cleanup.push(() => toolbar.dispose());
      } else leaf.append(handle);
      const beginMove = event => {
        if (!node.pluginId) return;
        closeToolbar(); suppressedClick = {control: handle, until: Date.now() + 500};
        pressLeaf(leaf); beginLayoutDrag(event, node.id, "插件");
      };
      listen(handle, "pointerdown", event => { if (event.button === 0) pressLeaf(leaf); });
      listen(handle, "touchstart", event => { if (event.touches.length === 1) pressLeaf(leaf); }, { passive: true });
      listen(handle, "dragstart", (event) => { event.stopPropagation(); beginMove(event); });
      cleanup.push(bindTouchDrag(handle, { startOnMove: true, onStart: beginMove, onEnd: releasePressed }));
      cleanup.push(bindTouchDrag(leaf, { accepts: (target) => !!node.pluginId && target === leaf, onStart: (event) => beginLayoutDrag(event, node.id, "插件") }));
      return leaf;
    }
    const split = doc.createElement("div"); split.className = `wb-bsp-split wb-bsp-split-${node.orientation}`; split.dataset.splitId = node.id;
    const first = renderNode(node.first), second = renderNode(node.second);
    let displayedRatio = Number(node.ratio), resizeCancel = null, resizeVersion = 0;
    const applyRatio = (ratio) => { displayedRatio = Number(ratio); first.style.flex = `0 0 ${displayedRatio * 100}%`; second.style.flex = "1 1 0"; }; applyRatio(node.ratio);
    const splitter = doc.createElement("button"); splitter.type = "button"; splitter.className = "wb-bsp-splitter";
    splitter.dataset.splitId = node.id; splitter.setAttribute("aria-label", "Resize pane");
    listen(splitter, "touchstart", event => {
      // Safari can start a native text selection even after pointerdown was cancelled.
      if (view.PointerEvent && event.touches.length === 1) event.preventDefault();
    }, { passive: false });
    listen(splitter, "pointerdown", (event) => {
      if (event.button !== 0 || container.classList.contains("is-resizing-split")) return;
      clearPreview(); event.preventDefault(); splitter.setPointerCapture?.(event.pointerId);
      container.classList.add("is-resizing-split");
      const previousRatio = displayedRatio, version = ++resizeVersion;
      const rect = layoutRect(split), scale = layoutScale(split), horizontal = node.orientation === "horizontal";
      const ratio = (e) => clampRatioForRect(rect, node.orientation, horizontal ? (e.clientY / scale - rect.top) / rect.height : (e.clientX / scale - rect.left) / rect.width, RESIZE_MIN_PANE_PX);
      const owns = e => e.pointerId === event.pointerId;
      const move = e => { if (owns(e)) applyRatio(ratio(e)); };
      const detach = () => {
        resizeCancel = null;
        container.classList.remove("is-resizing-split");
        view.removeEventListener("pointermove", move); view.removeEventListener("pointerup", end);
        view.removeEventListener("pointercancel", abort); view.removeEventListener("blur", abort);
        doc.removeEventListener("selectstart", preventSelection, true);
        splitter.removeEventListener("lostpointercapture", abort);
        if (splitter.hasPointerCapture?.(event.pointerId)) splitter.releasePointerCapture(event.pointerId);
      };
      const abort = e => {
        if (e?.pointerId != null && !owns(e)) return;
        detach(); applyRatio(previousRatio);
      };
      const preventSelection = e => e.preventDefault();
      const end = e => {
        if (!owns(e)) return;
        const next = ratio(e);
        // Committing is not cancellation: retain the preview while persistence
        // is pending instead of briefly restoring the old layout on pointerup.
        detach(); applyRatio(next);
        const rollback = () => { if (!disposed && version === resizeVersion && split.isConnected) applyRatio(previousRatio); };
        try { Promise.resolve(onRatioChange?.(node.id, next)).catch(rollback); }
        catch { rollback(); }
      };
      resizeCancel = abort;
      view.addEventListener("pointermove", move); view.addEventListener("pointerup", end);
      view.addEventListener("pointercancel", abort); view.addEventListener("blur", abort);
      doc.addEventListener("selectstart", preventSelection, true);
      splitter.addEventListener("lostpointercapture", abort);
    });
    cleanup.push(() => { resizeVersion++; resizeCancel?.(); });
    split.append(first, splitter, second); return split;
  };
  const clear = () => { closeToolbar(); releasePressed(); sensorOff(); markersOff(); preview.detach(); for (const remove of cleanup.splice(0)) remove(); container.replaceChildren(); };
  const render = (root) => {
    if (disposed) return;
    clear(); container.append(renderNode(root), status); preview.bind(root, revision);
    listen(doc, "dragenter", over); listen(doc, "dragover", over); listen(container, "drop", drop);
    // Moving leaf boxes generate leave events without actual pointer movement.
    listen(doc, "dragleave", (event) => {
      if (event.wbTouchDrag) return;
      if (event.relatedTarget && !container.contains(event.relatedTarget)) clearPreview();
      else if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= view.innerWidth || event.clientY >= view.innerHeight)) clearPreview();
    });
    listen(doc, "drop", (event) => { if (!container.contains(event.target)) clearPreview(); });
    listen(doc, "dragend", clearPreview); listen(view, "blur", cancel); listen(doc, "keydown", keydown, true);
    listen(doc, "pointerdown", event => { if (openToolbar && !openToolbar.element.contains(event.target)) closeToolbar(); });
    listen(doc, "keydown", event => { if (event.key === "Escape") closeToolbar(); });
    listen(doc, "pointerup", releasePressed); listen(doc, "touchend", releasePressed);
    listen(doc, "touchcancel", releasePressed); listen(doc, "dragend", releasePressed);
    listen(doc, "pointercancel", () => { if (currentDrag()?.kind !== "layout") releasePressed(); });
    listen(doc, "click", event => {
      if (suppressedClick?.control.contains(event.target) && Date.now() < suppressedClick.until) {
        event.preventDefault(); event.stopPropagation();
      }
    }, true);
    listen(doc, "contextmenu", (event) => { if (inputSource(event.target)) event.preventDefault(); });
  };
  return { render, clear, preview, dispose: () => { disposed = true; clear(); if (!sharedPreview) preview.dispose(); } };
}
