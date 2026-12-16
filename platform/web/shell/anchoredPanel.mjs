import { layoutRect, layoutScale, layoutViewport } from "../viewportGeometry.mjs";

/** Place a host popup beside its dock and keep it inside the visible viewport. */
export function positionAnchoredPanel(panel, anchor, { width = 600 } = {}) {
  panel.style.position = 'fixed'; panel.style.zIndex = '250';
  const bounds = layoutViewport(panel);
  const rect = layoutRect(anchor, layoutScale(panel));
  const edge = anchor.closest('[data-dock-edge]')?.dataset.dockEdge || 'top';
  const actualWidth = Math.max(1, Math.min(width, bounds.width - 16));
  const available = edge === 'bottom' ? rect.top - bounds.y - 14 : edge === 'top' ? bounds.y + bounds.height - rect.bottom - 14 : bounds.height - 16;
  panel.style.width = `${actualWidth}px`;
  panel.style.maxHeight = `${Math.max(1, available)}px`;
  const height = Math.min(panel.scrollHeight || layoutRect(panel).height || 320, Math.max(1, available));
  let left = edge === 'left' ? rect.right + 6 : edge === 'right' ? rect.left - actualWidth - 6 : rect.left;
  let top = edge === 'bottom' ? rect.top - height - 6 : edge === 'top' ? rect.bottom + 6 : rect.top;
  left = Math.max(bounds.x + 8, Math.min(left, bounds.x + bounds.width - actualWidth - 8));
  top = Math.max(bounds.y + 8, Math.min(top, bounds.y + bounds.height - height - 8));
  panel.style.left = `${left}px`; panel.style.top = `${top}px`;
  panel.dataset.placement = edge === 'bottom' ? 'above' : edge === 'top' ? 'below' : edge;
}
