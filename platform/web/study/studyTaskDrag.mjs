import { bindTouchDrag } from "/platform/web/touchDrag.mjs?v=20261102-touch-owner1";
import { createDragFeedback } from "/platform/web/components/dragFeedback.mjs";

/** Task and property gestures share one hit test. Cross-pane transfers use the host bus. */
export function installTaskDrag(root, { apply, moveTask, canMove, offerTask, status, quadOf }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  let pointer, intent, timer, native, feedback, preview, suppress, sourceElement;
  let scrollFrame = null, scrollDirection = 0, scrollPoint = null;
  let sortSpacer=null,sortFrame=null;
  let previewBounds=null;
  const releases = new Map();

  function showTarget(target) {
    if (preview?.element === target?.element && preview?.placement === target?.placement) return;
    const bounds=target?.element.querySelector(':scope > .study-task-row-main')?.getBoundingClientRect();
    if(sortFrame!==null){win.cancelAnimationFrame?.(sortFrame);sortFrame=null;}
    sortSpacer?.remove();sortSpacer=null;
    if (preview) delete preview.element.dataset.taskDropPreview;
    preview = target;
    previewBounds=bounds;
    if (target) target.element.dataset.taskDropPreview = target.placement;
    if(target&&['before','after'].includes(target.placement)){
      sortSpacer=doc.createElement('div');sortSpacer.className='study-task-sort-space';
      if(target.placement==='before')target.element.before(sortSpacer);else target.element.after(sortSpacer);
      const height=Math.min(72,sourceElement?.getBoundingClientRect().height||36),spacer=sortSpacer;
      const expand=()=>{spacer.style.height=`${height}px`;sortFrame=null;};
      if(win.requestAnimationFrame)sortFrame=win.requestAnimationFrame(expand);else expand();
    }
  }

  function stop() {
    win.clearTimeout(timer);
    stopScrolling();
    pointer = intent = native = null;
    showTarget(null);
    feedback?.dispose({ animate: false });
    feedback = null;
    sourceElement?.classList.remove('is-drag-source');
    sourceElement = null;
    root.classList.remove("is-task-dragging", "is-task-reparenting");
  }

  function stopScrolling() {
    if (scrollFrame !== null) win.cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
    scrollDirection = 0;
    scrollPoint = null;
  }

  function followBoardEdge(touch) {
    const scroller = root.closest('.wb-plugin-instance');
    if (!scroller || !sourceElement?.closest('[data-task-quadrant-lane]')) return;
    const bounds = scroller.getBoundingClientRect();
    const inside = touch.clientX >= bounds.left && touch.clientX <= bounds.right
      && touch.clientY >= bounds.top && touch.clientY <= bounds.bottom;
    const direction = !inside ? 0 : touch.clientY < bounds.top + 42 ? -1 : touch.clientY > bounds.bottom - 42 ? 1 : 0;
    if (!direction) { stopScrolling(); return; }
    scrollPoint = touch;
    scrollDirection = direction;
    if (scrollFrame !== null) return;
    function scroll() {
      const before = scroller.scrollTop;
      scroller.scrollTop += scrollDirection * 10;
      if (scroller.scrollTop !== before) showTarget(targetAt(scrollPoint));
      scrollFrame = scroller.scrollTop === before ? null : win.requestAnimationFrame(scroll);
    }
    scrollFrame = win.requestAnimationFrame(scroll);
  }

  function targetAt(event) {
    if (!intent) return null;
    const hit = doc.elementFromPoint?.(event.clientX, event.clientY) || event.target;
    if(sortSpacer&&(hit===sortSpacer||sortSpacer.contains(hit)))return preview;
    let row = hit?.closest?.("[data-task-target],[data-facet-target],[data-task-root-drop],[data-task-list-drop]");
    if(!row && intent.kind==='task' && hit?.closest?.('.study-task-body') && root.contains(hit))row=root.querySelector('[data-task-list-drop]');
    if (!row || !root.contains(row)) return null;
    if (intent.kind === "facet") {
      if (row.matches('.is-context, .is-archived')) return null;
      return row.dataset.taskTarget ? { element: row, placement: "attribute", id: row.dataset.taskTarget, facet: intent.facet } : null;
    }
    const lane = row.closest('[data-task-quadrant-lane]');
    if (lane) {
      if (lane.dataset.taskQuadrantLane === quadOf?.(intent.id)) return null;
      return { element: lane, placement: "attribute", id: intent.id, facet: JSON.parse(lane.dataset.facetTarget) };
    }
    if (row.dataset.facetTarget) {
      return { element: row, placement: "attribute", id: intent.id, facet: JSON.parse(row.dataset.facetTarget) };
    }
    if(row.hasAttribute('data-task-list-drop')){
      const peers=[...root.querySelectorAll('[data-task-target]')].filter(n=>!n.parentElement.closest('[data-task-target]')&&n.dataset.taskTarget!==intent.id);
      const last=peers.at(-1);
      if(last&&canMove?.(intent.id,last.dataset.taskTarget,'after'))return{element:last,placement:'after',id:last.dataset.taskTarget};
      return canMove?.(intent.id,null,'root')?{element:row,placement:'root',id:null}:null;
    }
    const id = row.dataset.taskTarget || null;
    let placement = "root";
    if (id) {
      // Use the card's own header. Its whole rectangle also contains its descendants.
      const bounds = preview?.element===row&&previewBounds&&['before','after'].includes(preview.placement)
        ? previewBounds : (row.querySelector(":scope > .study-task-row-main") || row).getBoundingClientRect();
      const edge = Math.min(10, bounds.height / 4);
      placement = edge && event.clientY < bounds.top + edge ? "before"
        : edge && event.clientY > bounds.bottom - edge && event.clientY <= bounds.bottom ? "after" : "inside";
      if(preview?.element===row&&preview.placement==='after'&&event.clientY>=bounds.bottom-edge
        &&event.clientY<=row.getBoundingClientRect().bottom)placement='after';
    }
    return canMove?.(intent.id, id, placement) ? { element: row, placement, id } : null;
  }

  function deliver(source, target) {
    if (!source || !target) return;
    const action = target.facet ? () => apply(target.id, target.facet)
      : () => moveTask(source.id, target.id, target.placement);
    Promise.resolve().then(action).catch(error => status(error.message, true));
  }

  function start(source, handle, touch) {
    intent = source;
    root.classList.add("is-task-dragging");
    root.classList.toggle("is-task-reparenting", source.kind === "task" && Boolean(canMove?.(source.id, null, "root")));
    const element = handle.closest("[data-task-target],.study-task-facet") || handle;
    sourceElement = element;
    sourceElement.classList.add('is-drag-source');
    if (touch) {
      const visual=element.querySelector(':scope > .study-facet-label')||element.querySelector(':scope > .study-task-row-main');
      const label = element.querySelector(":scope > .study-task-row-main .study-task-title")?.textContent
        || handle.getAttribute("aria-label");
      if (visual || label) {const clone=visual?.cloneNode(true);clone?.querySelectorAll('[data-task-source],button.study-task-settings').forEach(n=>n.remove());feedback = createDragFeedback({ source: element, content: [clone||doc.createTextNode(label)] });}
    }
  }

  function nativeStart(event) {
    const handle = event.target.closest?.("[data-task-source]");
    if (!handle || !event.dataTransfer) return;
    const source = JSON.parse(handle.dataset.taskSource);
    stop();
    native = true;
    start(source, handle, event.wbTouchDrag);
    if(source.kind==='task')offerTask(event, source.id);
    else {
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('text/plain',handle.getAttribute('aria-label')||'');
    }
    const visual=handle.closest('.study-task-facet')?.querySelector('.study-facet-label')||handle.closest('.study-task-row-main');
    if(visual&&event.dataTransfer.setDragImage){const ghost=visual.cloneNode(true);ghost.querySelectorAll('[data-task-source],button.study-task-settings').forEach(n=>n.remove());ghost.style.cssText='position:fixed;left:-10000px;top:0;max-width:420px;';doc.body.append(ghost);event.dataTransfer.setDragImage(ghost,12,12);win.setTimeout(()=>ghost.remove(),0);}
  }

  function bindTaskHandle(handle) {
    releases.set(handle, bindTouchDrag(handle, {
      holdMs: 300,
      startOnMove: true,
      onStart: nativeStart,
      onMove: touch => { feedback?.move(touch);followBoardEdge(touch); },
      onEnd: stop,
    }));
  }

  function beforePaint() {
    for (const release of releases.values()) release();
    releases.clear();
    stop();
  }

  function down(event) {
    const handle = event.target.closest?.("[data-task-source]");
    if (!handle || releases.has(handle) || handle.draggable || (event.button != null && event.button !== 0)) return;
    const source = JSON.parse(handle.dataset.taskSource);
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, source, handle, moved: false };
    if (event.pointerType === "touch") timer = win.setTimeout(() => { if (pointer) start(source, handle, true); }, 300);
  }

  function move(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const distance = Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y);
    if (distance > 5) pointer.moved = true;
    if (!intent && event.pointerType !== "touch" && pointer.moved) {
      start(pointer.source, pointer.handle, true);
    } else if (!intent && distance > 8) {
      stop();
    }
    if (!intent) return;
    event.preventDefault();
    feedback?.move(event);
    showTarget(targetAt(event));
  }

  function up(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const source = pointer.moved ? intent : null, target = targetAt(event);
    suppress = Boolean(source);
    if (suppress) win.setTimeout(() => { suppress = false; }, 0);
    stop();
    deliver(source, target);
  }

  const over = event => {
    const target = targetAt(event);
    showTarget(target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const drop = event => {
    const target = targetAt(event);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const source = intent;
    stop();
    deliver(source, target);
  };
  const listeners = [
    [root, "pointerdown", down], [win, "pointermove", move], [win, "pointerup", up],
    [win, "pointercancel", () => { if (!native) stop(); }],
    [win, "keydown", event => { if (event.key === "Escape" && !native) stop(); }],
    [win, "blur", stop], [root, "dragstart", nativeStart], [root, "dragenter", over], [root, "dragover", over],
    [root, "dragleave", event => { if (event.relatedTarget && !root.contains(event.relatedTarget)) showTarget(null); }],
    [root, "drop", drop], [doc, "dragend", stop],
    [root, "click", event => { if (suppress) { event.preventDefault(); event.stopPropagation(); suppress = false; } }, true],
  ];
  for (const [node, type, handler, capture] of listeners) node.addEventListener(type, handler, capture || false);
  return {
    bindTaskHandle, beforePaint,
    get source() { return intent; },
    dispose() {
      beforePaint();
      for (const [node, type, handler, capture] of listeners) node.removeEventListener(type, handler, capture || false);
    },
  };
}
