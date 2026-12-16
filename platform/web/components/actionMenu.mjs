import { layoutScale } from "../viewportGeometry.mjs";

/** Small anchored choice menu, matching the host language menu. */
/** Non-modal anchored form surface, with the same dismissal rules as menus. */
export function openWorkbenchPanel({document:doc=globalThis.document,anchor,label,signal,className='',interactWithin=null}={}) {
  const element=doc.createElement('section');element.className=`language-menu wb-action-panel ${className}`;
  element.setAttribute('role','dialog');element.setAttribute('aria-label',label);
  let finished=false, observer, resolve;
  const closed=new Promise(done=>{resolve=done;});
  const previous=doc.activeElement;
  const position=()=>{
    const zoom=layoutScale(element);
    const rect=anchor?.getBoundingClientRect()||{left:16,bottom:80},bounds=element.getBoundingClientRect();
    Object.assign(element.style,{position:'fixed',right:'auto',left:Math.max(8,Math.min(rect.left/zoom,(doc.defaultView.innerWidth-bounds.width)/zoom-8))+'px',top:Math.max(8,Math.min((rect.bottom+6)/zoom,(doc.defaultView.innerHeight-bounds.height)/zoom-8))+'px',zIndex:'1500'});
  };
  const close=value=>{
    if(finished)return;finished=true;doc.removeEventListener('pointerdown',outside,true);doc.removeEventListener('keydown',keydown,true);
    doc.removeEventListener('scroll',position,true);doc.defaultView.removeEventListener('resize',position);signal?.removeEventListener('abort',cancel);observer?.disconnect();element.remove();
    if(previous?.isConnected)previous.focus?.({preventScroll:true});resolve(value??null);
  };
  const cancel=()=>close(null),outside=event=>{if(!element.contains(event.target)&&!anchor?.contains(event.target)&&!interactWithin?.contains(event.target))cancel();};
  const keydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancel();}};
  if(signal?.aborted){close(null);return{element,close,closed,position};}
  doc.body.append(element);
  doc.addEventListener('pointerdown',outside,true);doc.addEventListener('keydown',keydown,true);doc.addEventListener('scroll',position,true);doc.defaultView.addEventListener('resize',position);signal?.addEventListener('abort',cancel,{once:true});
  if(anchor&&doc.defaultView.MutationObserver){observer=new doc.defaultView.MutationObserver(()=>{if(!anchor.isConnected)cancel();});observer.observe(doc.body,{childList:true,subtree:true});}
  position();return{element,close,closed,position};
}

export function chooseWorkbenchAction({ document: doc = globalThis.document, anchor, items, signal }) {
  if (signal?.aborted) return Promise.resolve(null);
  const menu = doc.createElement('div'); menu.className = 'language-menu wb-action-menu'; menu.setAttribute('role', 'menu');
  const previous = doc.activeElement;
  return new Promise(resolve => {
    let finished = false, observer;
    const close = value => {
      if (finished) return; finished = true;
      doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', keydown, true);
      doc.defaultView.removeEventListener('resize', position); doc.removeEventListener('scroll', position, true); signal?.removeEventListener('abort', cancel); observer?.disconnect(); menu.remove();
      if (previous?.isConnected) previous.focus?.({ preventScroll: true }); resolve(value);
    };
    const cancel = () => close(null), outside = event => { if (!menu.contains(event.target)) cancel(); };
    const position = () => {
      const rect = anchor?.getBoundingClientRect() || { left: 16, bottom: 80 };
      const bounds = menu.getBoundingClientRect(), zoom = layoutScale(menu);
      Object.assign(menu.style, { position: 'fixed', right: 'auto', left: Math.max(8, Math.min(rect.left / zoom, (doc.defaultView.innerWidth - bounds.width) / zoom - 8))+'px', top: Math.max(8, Math.min(rect.bottom / zoom + 6, (doc.defaultView.innerHeight - bounds.height) / zoom - 8))+'px', zIndex: '1500' });
    };
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
        const index = buttons.indexOf(doc.activeElement), next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1 : (index+(event.key === 'ArrowDown' ? 1 : -1)+buttons.length)%buttons.length;
        buttons[next]?.focus();
      }
    };
    for (const item of items) {
      const button = doc.createElement('button'); button.type = 'button'; button.setAttribute('aria-label', item.label); button.setAttribute('role', 'menuitem'); button.dataset.menuAction = item.id;
      button.disabled = Boolean(item.disabled);
      if (item.icon) { const icon = item.icon.cloneNode(true); icon.setAttribute('aria-hidden', 'true'); button.append(icon); }
      const label = doc.createElement('span'); label.textContent = item.label; button.append(label);
      if (item.danger) button.classList.add('is-danger'); button.addEventListener('click', () => { if (!button.disabled) close(item.id); }); menu.append(button);
    }
    doc.body.append(menu);
    position();
    doc.addEventListener('pointerdown', outside, true); doc.addEventListener('keydown', keydown, true); doc.defaultView.addEventListener('resize', position); doc.addEventListener('scroll', position, true); signal?.addEventListener('abort', cancel, { once: true });
    if (anchor && doc.defaultView.MutationObserver) { observer = new doc.defaultView.MutationObserver(() => { if (!anchor.isConnected) cancel(); }); observer.observe(doc.body, { childList: true, subtree: true }); }
    const initial = menu.querySelector('button:not(:disabled)');
    if (initial) initial.focus(); else { menu.tabIndex = -1; menu.focus(); }
  });
}
