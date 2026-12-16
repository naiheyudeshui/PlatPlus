// Client coordinates are measured after CSS zoom; style lengths are before it.
export function layoutScale(element) {
  const scale = Number(element?.currentCSSZoom || element?.ownerDocument?.documentElement?.style.zoom);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

export function layoutRect(element, scale = layoutScale(element)) {
  const rect = element.getBoundingClientRect();
  if (scale === 1) return rect;
  const { left, top, right, bottom, width, height } = rect;
  return { left: left / scale, top: top / scale, right: right / scale,
    bottom: bottom / scale, width: width / scale, height: height / scale };
}

export function layoutViewport(element) {
  const view = element.ownerDocument.defaultView, viewport = view.visualViewport;
  const scale = layoutScale(element);
  return { x: (viewport?.offsetLeft || 0) / scale, y: (viewport?.offsetTop || 0) / scale,
    width: (viewport?.width || view.innerWidth) / scale, height: (viewport?.height || view.innerHeight) / scale };
}
