// Read-only diagram inspection. Never writes diagram or document state.
const styled = new WeakSet();
let serial = 0;
export function openMermaidViewer(figure) {
  const doc = figure.ownerDocument, win = doc.defaultView, original = figure.querySelector('.study-mermaid-svg');
  if (!original) return () => {};
  if (!styled.has(doc)) {
    const link = doc.createElement('link'); link.rel = 'stylesheet';
    link.href = new URL('./mermaidViewer.css', import.meta.url).href; doc.head.append(link); styled.add(doc);
  }
  const focused = doc.activeElement, dialog = doc.createElement('dialog'); dialog.className = 'wb-diagram-viewer';
  dialog.setAttribute('aria-label', '图表放大查看');
  const toolbar = doc.createElement('header'), viewport = doc.createElement('div'); viewport.className = 'wb-diagram-viewport';
  viewport.tabIndex = 0; viewport.setAttribute('aria-label', '拖动平移，滚轮或双指缩放');
  const svg = original.cloneNode(true), box = (svg.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
  const width = box.length === 4 && box[2] > 0 ? box[2] : original.getBoundingClientRect().width || 800;
  const height = box.length === 4 && box[3] > 0 ? box[3] : original.getBoundingClientRect().height || 600;
  // Mermaid styles and markers reference SVG IDs. Remap the snapshot together
  // with those references, preserving its styling without duplicate live IDs.
  const prefix = `diagram-view-${++serial}-`, ids = new Map();
  for (const element of [svg, ...svg.querySelectorAll('[id]')]) {
    if (element.id) { ids.set(element.id, prefix + element.id); element.id = prefix + element.id; }
  }
  const rewrite = value => {
    for (const [oldId, newId] of [...ids].sort((a, b) => b[0].length - a[0].length)) value = value.split('#' + oldId).join('#' + newId);
    return value;
  };
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const attribute of [...element.attributes]) if (attribute.name !== 'id') element.setAttribute(attribute.name, rewrite(attribute.value));
    if (element.tagName.toLowerCase() === 'style') element.textContent = rewrite(element.textContent);
  }
  svg.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;max-width:none;max-height:none;transform-origin:0 0;pointer-events:none`;
  viewport.append(svg); dialog.append(toolbar, viewport); doc.body.append(dialog);
  let x = 0, y = 0, scale = 1, closed = false, fitFrame;
  const pointers = new Map(), draw = () => { svg.style.transform = `translate(${x}px,${y}px) scale(${scale})`; };
  const fit = () => {
    const rect = viewport.getBoundingClientRect();
    scale = Math.max(.005, Math.min((rect.width - 32) / width, (rect.height - 32) / height, 1));
    x = (rect.width - width * scale) / 2; y = (rect.height - height * scale) / 2; draw();
  };
  const zoom = (factor, cx = viewport.clientWidth / 2, cy = viewport.clientHeight / 2) => {
    const next = Math.min(12, Math.max(.005, scale * factor)), ratio = next / scale;
    x = cx - (cx - x) * ratio; y = cy - (cy - y) * ratio; scale = next; draw();
  };
  const close = () => {
    if (closed) return; closed = true; win.cancelAnimationFrame(fitFrame); resize?.disconnect();
    pointers.clear(); dialog.remove(); if (focused?.isConnected) focused.focus({ preventScroll: true });
  };
  const button = (label, action) => { const b = doc.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = action; toolbar.append(b); return b; };
  button('缩小', () => zoom(1 / 1.25)); button('放大', () => zoom(1.25)); button('适应窗口', fit);
  button('原始大小', () => { scale = 1; x = (viewport.clientWidth - width) / 2; y = (viewport.clientHeight - height) / 2; draw(); });
  const exit = button('关闭', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); }); dialog.addEventListener('close', close);
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } });
  const local = event => { const rect = viewport.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
  const pair = () => { const [a, b] = [...pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) }; };
  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); viewport.focus(); pointers.set(event.pointerId, local(event));
    viewport.setPointerCapture?.(event.pointerId);
  });
  viewport.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return; event.preventDefault(); event.stopPropagation();
    const old = pointers.get(event.pointerId), before = pointers.size === 2 ? pair() : null, point = local(event);
    pointers.set(event.pointerId, point);
    if (before) { const after = pair(); zoom(after.distance / (before.distance || 1), before.x, before.y); x += after.x - before.x; y += after.y - before.y; }
    else { x += point.x - old.x; y += point.y - old.y; } draw();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) viewport.addEventListener(type, event => { pointers.delete(event.pointerId); event.stopPropagation(); });
  viewport.addEventListener('wheel', event => { event.preventDefault(); event.stopPropagation(); const point = local(event); zoom(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .005), point.x, point.y); }, { passive: false });
  viewport.addEventListener('keydown', event => {
    const delta = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] }[event.key];
    if (delta) { event.preventDefault(); event.stopPropagation(); x += delta[0]; y += delta[1]; draw(); }
    else if (['+', '=', '-'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); zoom(event.key === '-' ? 1 / 1.25 : 1.25); }
    else if (event.key === '0') { event.preventDefault(); fit(); }
  });
  const resize = win.ResizeObserver ? new win.ResizeObserver(() => { if (!closed) fit(); }) : null;
  resize?.observe(viewport);
  dialog.showModal?.(); if (!dialog.open) dialog.setAttribute('open', '');
  fit(); fitFrame = win.requestAnimationFrame(fit); exit.focus();
  return close;
}
