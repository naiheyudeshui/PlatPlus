import { layoutRect } from "../viewportGeometry.mjs";

let nextId = 0;

/** Framework-free disclosure surface. Content stays mounted through both transitions. */
export function createExpandableToolbar({ document: doc, trigger, content, leadingContent, label = "操作", duration = 260, anchor = "start", animateHeight = true }) {
  const view = doc.defaultView, element = doc.createElement("div");
  element.className = "wb-expandable-toolbar";
  element.dataset.anchor = anchor;
  trigger.classList.add("wb-expandable-toolbar-trigger");
  content.classList.add("wb-expandable-toolbar-content");
  content.id ||= `wb-toolbar-${++nextId}`;
  content.setAttribute("role", "group"); content.setAttribute("aria-label", label);
  const panels = leadingContent ? [leadingContent, content] : [content];
  if (leadingContent) {
    leadingContent.classList.add("wb-expandable-toolbar-leading");
    leadingContent.id ||= `wb-toolbar-${++nextId}`;
    leadingContent.setAttribute("role", "group"); leadingContent.setAttribute("aria-label", label);
    element.append(leadingContent);
  }
  trigger.setAttribute("aria-controls", panels.map(panel => panel.id).join(" "));
  element.append(trigger, content);
  let expanded = false, disposed = false, generation = 0, animations = [], lockedStyle = null, surfaceStyle = null;
  const cancel = () => {
    for (const animation of animations.splice(0)) animation.cancel();
    if (lockedStyle) { for (const [panel, style] of lockedStyle) Object.assign(panel.style, style); lockedStyle = null; }
    if (surfaceStyle) { Object.assign(element.style, surfaceStyle); surfaceStyle = null; }
    delete element.dataset.animating;
  };
  const setExpanded = (next, { animate = true } = {}) => {
    if (disposed || next === expanded) return;
    const from = layoutRect(element), version = ++generation;
    cancel(); expanded = next;
    if (!next && panels.some(panel => panel.contains(doc.activeElement))) trigger.focus();
    trigger.setAttribute("aria-expanded", String(next)); trigger.setAttribute("aria-pressed", String(next));
    element.dataset.state = next ? "open" : "closed";
    element.classList.toggle("is-open", next);
    for (const panel of panels) panel.inert = !next;
    // Measure one complete open layout, not a new wrap at every animated width.
    for (const panel of panels) panel.hidden = false;
    const layouts = panels.map(panel => layoutRect(panel));
    for (const panel of panels) panel.hidden = !next;
    const to = layoutRect(element);
    const reduced = view.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!animate || reduced || !element.animate || !from.width || !to.width) return;
    // Measure the final natural layout, then animate from the visible size.
    // A new toggle starts from the current rectangle, cancelling stale finishes.
    lockedStyle = panels.map(panel => [panel, { width:panel.style.width, height:panel.style.height, flex:panel.style.flex }]);
    for (const [index, panel] of panels.entries()) {
      panel.hidden = false;
      const layout = layouts[index];
      Object.assign(panel.style, { width:`${layout.width}px`, height:`${layout.height}px`, flex:`0 0 ${layout.width}px` });
    }
    // Keep the final surface size even while closing content remains mounted.
    // Layout owns its position: animating a translation from the *closed*
    // rectangle while laying out open content made right-aligned cards jump.
    surfaceStyle = { width:element.style.width, height:element.style.height };
    Object.assign(element.style, { width:`${to.width}px`, height:`${to.height}px` });
    element.dataset.animating = next ? "opening" : "closing";
    const options = { duration, easing: "cubic-bezier(.2,.8,.2,1)" };
    const surface = element.animate([
      { width:`${from.width}px`, height:`${animateHeight ? from.height : to.height}px` },
      { width:`${to.width}px`, height:`${to.height}px` },
    ], options);
    animations = [surface];
    for (const panel of panels) {
      const shift = panel === leadingContent ? "translateX(8px)" : "translateX(-8px)";
      animations.push(panel.animate([{ opacity:next?0:1, transform:next?shift:"none" }, { opacity:next?1:0, transform:next?"none":shift }], options));
    }
    const items = panels.flatMap(panel => [...panel.children]);
    for (const [index, item] of items.entries()) {
      const delay = (next ? index : items.length-1-index) * Math.min(25, duration/Math.max(items.length+2,1));
      const animation = item.animate?.([
        { opacity:next?0:1, transform:next?"translateX(-12px)":"none" },
        { opacity:next?1:0, transform:next?"none":"translateX(-12px)" },
      ], { duration:Math.max(1,duration-delay), delay, fill:"both", easing:options.easing });
      if (animation) animations.push(animation);
    }
    for (const animation of animations) animation.finished.catch(() => {});
    surface.finished.then(() => {
      if (disposed || version !== generation) return;
      for (const panel of panels) panel.hidden = !expanded;
      cancel();
    }).catch(() => {});
  };
  const toggle = () => setExpanded(!expanded);
  const keydown = event => {
    if (event.key === "Escape" && expanded) { event.preventDefault(); event.stopPropagation(); setExpanded(false); trigger.focus(); }
  };
  trigger.addEventListener("click", toggle);
  element.addEventListener("keydown", keydown);
  for (const panel of panels) { panel.hidden = true; panel.inert = true; }
  element.dataset.state = "closed";
  trigger.setAttribute("aria-expanded", "false");
  return { element, content, setExpanded, get expanded() { return expanded; },
    dispose() { disposed = true; generation++; cancel(); trigger.removeEventListener("click", toggle); element.removeEventListener("keydown", keydown); },
  };
}
