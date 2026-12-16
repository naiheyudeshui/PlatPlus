/** Clipboard is shared by same-origin browser windows; surfaces stay document-local. */
const states = new WeakMap();
const clipboardKey = 'workbench.tree-clipboard/v1';
const maxAge = 86400000;
function decode(raw) {
  try {
    const item = JSON.parse(raw);
    return item?.schema === clipboardKey && Number.isFinite(item.at) && Date.now()-item.at < maxAge ? item.value : null;
  } catch { return null; }
}
function state(doc) {
  if (!states.has(doc)) {
    const current = { clipboard:null, listeners:new Set(), surfaces:new Map() };
    states.set(doc, current);
    try { current.clipboard = decode(doc.defaultView?.localStorage.getItem(clipboardKey)); } catch {}
    doc.defaultView?.addEventListener('storage', event => {
      if (event.key !== clipboardKey && event.key !== null) return;
      current.clipboard = decode(event.newValue);
      for (const notify of current.listeners) notify(current.clipboard);
    });
  }
  return states.get(doc);
}
export function treeClipboard(doc) {
  const current = state(doc);
  return {
    get value() { return current.clipboard; },
    set(value) {
      current.clipboard = value;
      try { doc.defaultView?.localStorage.setItem(clipboardKey, JSON.stringify({ schema:clipboardKey, at:Date.now(), value })); } catch {}
      for (const notify of current.listeners) notify(value);
    },
    subscribe(notify) { current.listeners.add(notify); return () => current.listeners.delete(notify); },
  };
}
export function registerTreeSurface(element, handlers) {
  const surfaces = state(element.ownerDocument).surfaces;
  surfaces.set(element, handlers);
  return () => { surfaces.delete(element); element.classList.remove('is-tree-copy-target','is-tree-copy-rejected'); };
}
export function treeSurfaceAt(doc, x, y, source) {
  const surfaces = state(doc).surfaces;
  for (const hit of doc.elementsFromPoint?.(x,y) || [doc.elementFromPoint?.(x,y)].filter(Boolean)) {
    const element = hit.closest?.('.wb-tree-browser');
    if (element && element !== source && surfaces.has(element)) return { element, ...surfaces.get(element) };
    if (element === source) return null;
  }
  return null;
}
