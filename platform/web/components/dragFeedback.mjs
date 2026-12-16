import { layoutRect, layoutScale } from "../viewportGeometry.mjs";

/** Shared visual only; gesture ownership and drop decisions stay with the caller. */
export function createDragFeedback({ source, content, className = "" }) {
  const doc = source.ownerDocument, view = doc.defaultView, element = doc.createElement("div");
  element.className = `wb-drag-feedback ${className}`;
  element.setAttribute("aria-hidden", "true"); element.append(...content); doc.body.append(element);
  const origin = layoutRect(source);
  const place=(x,y)=>{
    const scale=layoutScale(element),viewport=view.visualViewport;
    const left=(viewport?.offsetLeft||0)/scale,top=(viewport?.offsetTop||0)/scale;
    const right=left+(viewport?.width||view.innerWidth)/scale,bottom=top+(viewport?.height||view.innerHeight)/scale;
    element.style.left=`${Math.max(left,Math.min(x,right-element.offsetWidth-4))}px`;
    element.style.top=`${Math.max(top,Math.min(y,bottom-element.offsetHeight-4))}px`;
  };
  place(origin.left+origin.width/2,origin.top+origin.height/2);
  source.classList.add("is-drag-source");
  const reduced = () => view.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let ending = false;
  const entrance = !reduced() && element.animate?.([{ opacity:0, transform:"scale(.85)" }, { opacity:1, transform:"scale(1)" }], { duration:120, easing:"ease-out" });
  entrance?.finished.catch(() => {});
  return { element,
    move({ clientX, clientY }) { if (!ending) { const scale = layoutScale(element);place(clientX/scale+14,clientY/scale+14); } },
    dispose({ animate = true } = {}) {
      if (ending) return; ending = true; entrance?.cancel(); source.classList.remove("is-drag-source");
      if (!animate || reduced() || !element.animate) { element.remove(); return; }
      const target = source.isConnected ? layoutRect(source) : origin;
      const animation = element.animate([
        { left:element.style.left, top:element.style.top, opacity:1, transform:"scale(1)" },
        { left:`${target.left+target.width/2}px`, top:`${target.top+target.height/2}px`, opacity:0, transform:"scale(.65)" },
      ], { duration:160, easing:"cubic-bezier(.2,.8,.2,1)", fill:"forwards" });
      animation.finished.then(() => element.remove(), () => element.remove());
    },
  };
}
