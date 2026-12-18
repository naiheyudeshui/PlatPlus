import { layoutRect, layoutViewport } from '../viewportGeometry.mjs';

let serial = 0;

/** Keep a transient list clear of pane clipping, including zoomed and modal views. */
export function createChoicePopup(anchor, onDismiss) {
  const doc = anchor.ownerDocument, view = doc.defaultView;
  const menu = doc.createElement('div');
  menu.className = 'wb-choice-popup';
  menu.id = 'wb-choices-' + ++serial;
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  anchor.setAttribute('aria-expanded', 'false');
  let events, observer, resize;
  function position() {
    if (!anchor.isConnected || anchor.closest('[hidden]')) return onDismiss();
    const rect = layoutRect(anchor), viewport = layoutViewport(menu);
    const below = viewport.y + viewport.height - rect.bottom - 12, above = rect.top - viewport.y - 12;
    const upwards = below < 180 && above > below;
    const width = Math.min(Math.max(224, rect.width), viewport.width - 16);
    const left = Math.max(viewport.x + 8, Math.min(rect.left, viewport.x + viewport.width - width - 8));
    menu.style.width = width + 'px';
    menu.style.maxHeight = Math.max(36, Math.min(320, upwards ? above : below)) + 'px';
    menu.style.left = left + 'px';
    menu.style.top = (upwards ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px';
  }
  function show() {
    if (!menu.hidden) { position(); return; }
    // Floating menus leave the clipped pane. Keep any locally previewed theme.
    const theme = anchor.closest('[data-palette]');
    if (theme && view.getComputedStyle) {
      const computed = view.getComputedStyle(anchor);
      for (const key of ['--text','--text-muted','--panel','--panel-raised','--border-strong',
        '--accent-soft','--shadow','--control-radius','--focus']) {
        menu.style.setProperty(key, computed.getPropertyValue(key));
      }
    }
    (anchor.closest('dialog[open]') || doc.body).append(menu);
    menu.hidden = false;
    anchor.setAttribute('aria-controls', menu.id);
    anchor.setAttribute('aria-expanded', 'true');
    events = new view.AbortController();
    const signal = events.signal;
    const outside = event => {
      if (!anchor.contains(event.target) && !menu.contains(event.target)) onDismiss();
    };
    doc.addEventListener('pointerdown', outside, {capture: true, signal});
    doc.addEventListener('focusin', outside, {capture: true, signal});
    doc.addEventListener('scroll', event => { if (!menu.contains(event.target)) position(); }, {capture: true, signal});
    view.addEventListener('resize', position, {signal});
    view.visualViewport?.addEventListener('resize', position, {signal});
    view.visualViewport?.addEventListener('scroll', position, {signal});
    observer = new view.MutationObserver(() => {
      if (!anchor.isConnected || anchor.closest('[hidden]')) onDismiss();
    });
    observer.observe(doc.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['hidden']});
    if (view.ResizeObserver) {
      resize = new view.ResizeObserver(position);
      resize.observe(anchor);
      resize.observe(menu);
    }
    position();
  }
  function hide() {
    events?.abort();
    observer?.disconnect();
    resize?.disconnect();
    menu.hidden = true;
    menu.remove();
    anchor.removeAttribute('aria-controls');
    anchor.setAttribute('aria-expanded', 'false');
  }
  return { menu, show, hide, dispose: hide };
}

export function installStyles(doc, name) {
  if (doc.head.querySelector('link[data-wb-control="' + name + '"]')) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/platform/web/components/' + name + '/style.css';
  link.dataset.wbControl = name;
  doc.head.append(link);
}
