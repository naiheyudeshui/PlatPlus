/** Scroll-aware alpha fades and light cues, without an opaque wallpaper cover. */
export function installScrollEdges(element, { axis = () => 'x' } = {}) {
  const doc=element.ownerDocument,win=doc.defaultView,parent=element.parentNode;
  const wrapper=doc.createElement('div');wrapper.className='wb-dock-scroll';
  parent.insertBefore(wrapper,element);wrapper.append(element);
  const hadClass=element.classList.contains('wb-dock-scroll-content');element.classList.add('wb-dock-scroll-content');
  let disposed=false,frame=null;
  const paint=()=>{
    frame=null;if(disposed)return;
    const vertical=axis()==='y';wrapper.dataset.scrollAxis=vertical?'y':'x';wrapper.hidden=!element.children.length;
    // Fractional browser zoom can leave a one-pixel range even when all items fit.
    const range=Math.max(0,vertical?element.scrollHeight-element.clientHeight:element.scrollWidth-element.clientWidth);
    wrapper.toggleAttribute('data-scroll-fits', range <= 1);
    // Reserve native horizontal scrollbar space below a fixed button row.
    const css=win.getComputedStyle(element),border=(parseFloat(css.borderTopWidth)||0)+(parseFloat(css.borderBottomWidth)||0);
    element.style.setProperty('--wb-scrollbar-block',`${vertical?0:Math.max(0,element.offsetHeight-element.clientHeight-border)}px`);
    const position=Math.max(0,Math.min(range,vertical?element.scrollTop:Math.abs(element.scrollLeft)));
    // Scaled WebViews can leave a subpixel remainder at the physical end.
    const start=range>1&&position>1?Math.min(1,position/18):0,end=range>1&&range-position>1?Math.min(1,(range-position)/18):0;
    wrapper.style.setProperty('--wb-edge-start',String(start));wrapper.style.setProperty('--wb-edge-end',String(end));
    element.style.setProperty('--wb-fade-start',`${start*18}px`);element.style.setProperty('--wb-fade-end',`${end*18}px`);
  };
  const update=()=>{if(disposed||frame!==null)return;if(win.requestAnimationFrame)frame=win.requestAnimationFrame(paint);else paint();};
  element.addEventListener('scroll',update,{passive:true});
  const resize=win.ResizeObserver?new win.ResizeObserver(update):null;resize?.observe(element);
  const mutation=win.MutationObserver?new win.MutationObserver(update):null;mutation?.observe(element,{childList:true,subtree:true});
  update();
  return{update,dispose(){disposed=true;if(frame!==null)win.cancelAnimationFrame?.(frame);resize?.disconnect();mutation?.disconnect();element.removeEventListener('scroll',update);element.style.removeProperty('--wb-scrollbar-block');element.style.removeProperty('--wb-fade-start');element.style.removeProperty('--wb-fade-end');if(!hadClass)element.classList.remove('wb-dock-scroll-content');wrapper.replaceWith(element);}};
}
