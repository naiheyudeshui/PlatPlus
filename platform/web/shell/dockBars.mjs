import { layoutRect } from '../viewportGeometry.mjs';
import { gridMetrics } from '../layoutGeometry.mjs';
import { createUiIcon } from '../icons.mjs';
import { positionAnchoredPanel } from './anchoredPanel.mjs';
import { createDragFeedback } from '../components/dragFeedback.mjs';
import { createLayoutReflow } from '../layoutMotion.mjs';
import { allocateDockWidths } from './dockAllocation.mjs';
import { appendDragGrip } from '../components/dragGrip.mjs';
import { installScrollEdges } from './scrollEdges.mjs';

const EDGES = ['top', 'right', 'bottom', 'left'];
const GROUPS = ['apps', 'pages', 'system'];
export function nearestDockEdge(rect,x,y,previous){
  if(x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)return null;
  const distances={top:y-rect.top,right:rect.right-x,bottom:rect.bottom-y,left:x-rect.left};
  const edge=EDGES.reduce((best,current)=>distances[current]<distances[best]?current:best);
  return previous&&distances[previous]<=distances[edge]+8?previous:edge;
}
export function dockMetrics(width, height, previous = 'landscape') {
  const metrics = gridMetrics(width, height);
  // Keep the last orientation in the same square deadband used by plugin panes.
  return { ...metrics, orientation: metrics.orientation === 'square' ? previous : metrics.orientation };
}

/** Observe the shell border box, never the workspace reduced by our own docks. */
export function installDockBars({ workspace, toolbar, pageTools, systemTools, onError = console.error }) {
  const doc = toolbar.ownerDocument, win = doc.defaultView;
  const shell = workspace.container.closest('.app-shell'), topbar = toolbar.closest('.topbar');
  if (!shell || !topbar) return { dispose() {} };
  const mount = topbar.querySelector('[data-application-launcher]');
  if (!mount) return { dispose() {} };
  const topbarWasHidden = topbar.hidden;
  const link = doc.querySelector('[data-workbench-dock-style]') ? null : doc.createElement('link');
  if (link) {
    link.rel = 'stylesheet';
    link.href = new URL('./dockBars.css?v=20261215-system-tools', import.meta.url).href;
    doc.head.append(link);
  }
  const key = `${workspace.pageTemplateStorageKey || 'workbench'}:dock-bars`, releases = [], originals = [];
  const hadMountClass=mount.classList.contains('wb-launcher-mount');mount.classList.add('wb-launcher-mount');releases.push(()=>{if(!hadMountClass)mount.classList.remove('wb-launcher-mount')});
  let alignments = {}, orders = {}, preferences = {}, orientation = 'landscape', drag = null, disposed = false, menu = null, suppressed = null, ghost = null;
  const t = (zh,en) => doc.documentElement.lang.startsWith('en') ? en : zh;
  const labels = () => ({ apps:t('应用与车间','Apps and workshops'), pages:t('页面组合与复用','Page layouts'), system:t('系统工具','System tools') });
  const edges = () => ({top:t('顶部','Top'),right:t('右侧','Right'),bottom:t('底部','Bottom'),left:t('左侧','Left')});
  const status = doc.createElement('span'); status.className = 'wb-dock-status'; status.setAttribute('role','status'); shell.append(status);
  const read = source => {
    if (!source) return {};
    const value = JSON.parse(source);
    if (value?.schema !== 'workbench.docks/v1' || !value.positions || Object.keys(value.positions).some(k=>!['portrait','landscape'].includes(k))) throw Error('Invalid dock preferences');
    for (const positions of Object.values(value.positions)) if (!positions || Object.entries(positions).some(([id,edge])=>!GROUPS.includes(id)||!EDGES.includes(edge))) throw Error('Invalid dock positions');
    for (const map of Object.values(value.alignments || {})) if (!map || Object.entries(map).some(([id,a])=>!GROUPS.includes(id)||!['start','end'].includes(a))) throw Error('Invalid dock alignment');
    for (const order of Object.values(value.orders || {})) if (!Array.isArray(order)||new Set(order).size!==order.length||order.some(id=>!GROUPS.includes(id))) throw Error('Invalid dock order');
    alignments=value.alignments||{};orders=value.orders||{};
    return value.positions;
  };
  let writable = true;
  try { preferences = read(win.localStorage.getItem(key)); } catch (error) { writable = false; onError(error); }
  const lanes = Object.fromEntries(EDGES.map(edge => {
    const lane = doc.createElement('div'); lane.className = `wb-dock-lane wb-dock-${edge}`; lane.dataset.dockLane = edge; shell.append(lane); return [edge,lane];
  }));
  const groups = {}, triggers = {}, handles = {}, scrollEdges = [];
  const cssLength = (element, key) => parseFloat(win.getComputedStyle(element)[key]) || 0;
  const sideSpace = (element, sides) => sides.reduce((total, side) => total +
    cssLength(element, 'padding' + side) + cssLength(element, 'border' + side + 'Width'), 0);
  const stripSize = (strip, items, size, gap) => {
    if (!strip || !items.length) return 0;
    return items.reduce((total, item) => total + layoutRect(item)[size], 0) +
      cssLength(strip, gap) * (items.length - 1);
  };
  const allocate = () => {
    const strips = {
      apps: mount.querySelector('.wb-launcher-pins'),
      pages: pageTools?.querySelector('.wb-page-pins'),
      system: toolbar,
    };
    for (const edge of EDGES) {
      const lane = lanes[edge], vertical = edge === 'left' || edge === 'right';
      const size = vertical ? 'height' : 'width', gap = vertical ? 'rowGap' : 'columnGap';
      const sides = vertical ? ['Top', 'Bottom'] : ['Left', 'Right'];
      const ids = GROUPS.filter(id => groups[id]?.dataset.dockEdge === edge);
      if (!ids.length) continue;
      const items = ids.map(id => {
        const group = groups[id], strip = strips[id], trigger = triggers[id];
        const controls = [...(strip?.children || [])]
          .flatMap(item => win.getComputedStyle(item).display === 'contents' ? [...item.children] : [item])
          .filter(item => !item.hidden && win.getComputedStyle(item).display !== 'none');
        const triggerSize = (trigger ? layoutRect(trigger)[size] : 40) || 40;
        const stripGap = controls.length ? cssLength(id === 'system' ? group : trigger?.parentElement || group, gap) : 0;
        // Round up after measuring fractional widths at the active page zoom.
        const preferred = Math.ceil(sideSpace(group, sides) + triggerSize + stripGap + stripSize(strip, controls, size, gap)) + 1;
        return { id, preferred, min:Math.min(preferred, vertical ? id === 'apps' ? 96 : 48 : id === 'apps' ? 102 : 98), fixed:id === 'system' };
      });
      const available = Math.max(1, Math.floor(layoutRect(lane)[size] - sideSpace(lane, sides)));
      const allocation = allocateDockWidths(available, items, cssLength(lane, gap));
      for (const {id, preferred} of items) {
        const group = groups[id];
        group.style.setProperty('--wb-dock-' + size, `${allocation.widths[id]}px`);
        group.style.removeProperty(vertical ? '--wb-dock-width' : '--wb-dock-height');
        if (id === 'system') group.toggleAttribute('data-wrap-tools', !vertical && available < preferred);
      }
    }
    for(const edges of scrollEdges)edges.update();
  };
  let releaseTools;
  const closeMenu = () => {
    const previous = menu;
    menu = null;
    const release = releaseTools;
    releaseTools = undefined;
    release?.();
    previous?.remove();
    triggers.system?.setAttribute('aria-expanded', 'false');
    for (const handle of Object.values(handles)) handle.setAttribute('aria-expanded', 'false');
  };
  const render = () => {
    for (const id of GROUPS) {
      const group = groups[id];
      const edge = (drag?.active && drag.id===id && drag.edge) || preferences[orientation]?.[id] || (id === 'apps' && orientation === 'portrait' ? 'bottom' : 'top');
      group.dataset.dockEdge = edge;
      group.dataset.dockAlign = drag?.active&&drag.id===id ? drag.align||'start' : alignments[orientation]?.[id]||'start';
      if (group.parentElement !== lanes[edge]) lanes[edge].append(group);
      group.setAttribute('aria-label', labels()[id]);
      const trigger = triggers[id];
      if (trigger) {
        trigger.title = labels()[id];
        if (id === 'system') trigger.setAttribute('aria-label',labels()[id]);
      }
      handles[id].title=t('按住点阵拖动，预览后松手停靠；点击选择位置：','Drag the dotted grip to preview docking; click for positions: ')+labels()[id];
      handles[id].setAttribute('aria-label',handles[id].title);
    }
    const order=drag?.active&&drag.order||orders[orientation]||GROUPS;
    for(const edge of EDGES){
      const ids=GROUPS.filter(id=>groups[id].dataset.dockEdge===edge).sort((a,b)=>(groups[a].dataset.dockAlign==='end')-(groups[b].dataset.dockAlign==='end') || order.indexOf(a)-order.indexOf(b));
      lanes[edge].dataset.aligned=String(ids.some(id=>groups[id].dataset.dockAlign==='end'));
      for(const [i,id] of ids.entries()){const group=groups[id];group.style.order=String(i);group.dataset.dockPush=String(group.dataset.dockAlign==='end'&&(i===0||groups[ids[i-1]].dataset.dockAlign!=='end'));lanes[edge].append(group);}
    }
    shell.dataset.dockOrientation = orientation;
    allocate();
    doc.dispatchEvent(new win.CustomEvent('workbench:dockchange'));
  };
  const setPosition = (id, edge, align = "start", order) => {
    if(!GROUPS.includes(id)||!(EDGES.includes(edge)||edge==="auto")||!["start","end"].includes(align))throw Error("Invalid dock target");
    alignments[orientation] ||= {};alignments[orientation][id]=align;if(order)orders[orientation]=order;
    const next = structuredClone(preferences);
    if (edge === 'auto') { if(next[orientation]) delete next[orientation][id]; }
    else { next[orientation] ||= {}; next[orientation][id] = edge; }
    preferences = next; render(); closeMenu();
    try { if(!writable) throw Error('Original dock preferences need recovery'); win.localStorage.setItem(key, JSON.stringify({schema:'workbench.docks/v1',positions:preferences,alignments,orders})); status.textContent = ''; }
    catch(error) { status.textContent = t('停靠位置本次有效，未能保存。','Position applies this session; could not save.'); onError(error); }
  };
  const listen = (target,name,fn,options) => { target.addEventListener(name,fn,options); releases.push(()=>target.removeEventListener(name,fn,options)); };
  const openMenu = id => {
    closeMenu(); menu = doc.createElement('section'); menu.className = 'wb-dock-position-menu'; menu.setAttribute('role','dialog'); menu.setAttribute('aria-label',labels()[id]);
    menu.classList.add('wb-dock-position-grid');
    const cells={top:{start:[2,1],end:[3,1]},right:{start:[4,2],end:[4,3]},bottom:{start:[2,4],end:[3,4]},left:{start:[1,2],end:[1,3]}};
    for(const option of [...EDGES.flatMap(edge=>['start','end'].map(align=>({edge,align}))),{edge:'auto',align:'start'}]) {
      const {edge,align}=option,button=doc.createElement('button');button.type='button';
      const label=edge==='auto'?t('自动跟随页面形态','Follow page shape'):edges()[edge]+' · '+(['top','bottom'].includes(edge)?(align==='start'?t('靠左','Left'):t('靠右','Right')):(align==='start'?t('靠上','Top'):t('靠下','Bottom')));
      button.title=label;button.setAttribute('aria-label',label);button.dataset.dockChoice=edge==='auto'?'auto':edge+'-'+align;
      button.setAttribute('aria-pressed',String(edge==='auto'?!preferences[orientation]?.[id]:groups[id].dataset.dockEdge===edge&&groups[id].dataset.dockAlign===align));
      const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 32 32');svg.setAttribute('aria-hidden','true');
      const rect=(x,y,width,height,cls)=>{const node=doc.createElementNS(svg.namespaceURI,'rect');for(const[k,v]of Object.entries({x,y,width,height,rx:2}))node.setAttribute(k,String(v));node.setAttribute('class',cls);svg.append(node)};
      rect(3,3,26,26,'wb-dock-choice-screen');
      if(edge==='auto') { button.style.gridArea='2 / 2 / 4 / 4';button.append(createUiIcon(doc,'layouts')); }
      else {
        const [column,row]=cells[edge][align];button.style.gridColumn=String(column);button.style.gridRow=String(row);
        if(edge==='top'||edge==='bottom')rect(align==='start'?6:16,edge==='top'?6:22,10,4,'wb-dock-choice-mark');
        else rect(edge==='left'?6:22,align==='start'?6:16,4,10,'wb-dock-choice-mark');
        button.append(svg);
      }
      button.addEventListener('click',()=>{setPosition(id,edge,align);handles[id]?.focus()});menu.append(button);
    }
    doc.body.append(menu);handles[id].setAttribute('aria-expanded','true'); positionAnchoredPanel(menu,groups[id],{width:220}); menu.firstElementChild.focus();
  };
  const positionTools = () => {
    if (menu?.classList.contains('wb-system-tool-picker')) positionAnchoredPanel(menu, groups.system, {width: 280});
  };
  const openTools = () => {
    const wasOpen = menu?.classList.contains('wb-system-tool-picker');
    closeMenu();
    if (wasOpen || !systemTools) return;
    const title = t('系统工具', 'System tools');
    menu = doc.createElement('section');
    menu.className = 'wb-dock-position-menu wb-system-tool-picker';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', title);
    doc.body.append(menu);
    releaseTools = systemTools.open(menu, {
      title, close: ({restoreFocus = true} = {}) => {
        closeMenu();
        if (restoreFocus) triggers.system.focus();
      },
    });
    triggers.system.setAttribute('aria-expanded', 'true');
    positionTools();
    menu.querySelector('button')?.focus({preventScroll: true});
  };
  const sources = { apps:mount, pages:pageTools, system:toolbar };
  for(const id of GROUPS) {
    const group = groups[id] = doc.createElement('section'); group.className='wb-dock-group';group.dataset.dockGroup=id;group.style.order=String(GROUPS.indexOf(id));
    const handle=handles[id]=doc.createElement('button');handle.type='button';handle.className='wb-dock-grip';handle.dataset.dockHandle=id;handle.setAttribute('aria-haspopup','dialog');
    appendDragGrip(handle);handle.setAttribute('aria-expanded','false');group.append(handle);
    let trigger;
    if (id === 'system') {
      trigger=doc.createElement('button');trigger.type='button';trigger.className='wb-system-tools-button icon-button';trigger.append(createUiIcon(doc,'toolbox'));trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-expanded','false');group.append(trigger);
    } else trigger=(id === 'apps' ? mount : pageTools)?.querySelector(id === 'apps' ? '.app-launcher-button' : '.wb-page-templates-button');
    const source=sources[id]; if(source){ originals.push({source,parent:source.parentNode,next:source.nextSibling});group.append(source); }
    lanes.top.append(group);
    triggers[id]=trigger;
    if(trigger){const previous=trigger.getAttribute('data-dock-trigger');trigger.dataset.dockTrigger=id;releases.push(()=>{if(previous===null)trigger.removeAttribute('data-dock-trigger');else trigger.setAttribute('data-dock-trigger',previous)});if(id==='system')listen(trigger,'click',openTools);}
    const targets=[handle];
    for(const target of targets) {
      const attributes=Object.fromEntries(['title','aria-description'].map(name=>[name,target.getAttribute(name)]));
      releases.push(()=>{for(const [name,value] of Object.entries(attributes))if(value===null)target.removeAttribute(name);else target.setAttribute(name,value)});
      const oldTouchAction=target.style.touchAction;releases.push(()=>{target.style.touchAction=oldTouchAction});
      target.style.touchAction='none';
      listen(target,'pointerdown',event=>{
        if(event.button!==0 || drag) return;
        // A fresh press is intentional, unlike the trailing click from a drop.
        suppressed=null;
        drag={id,target,pointerId:event.pointerId,x:event.clientX,y:event.clientY,active:false,edge:null};target.setPointerCapture?.(event.pointerId);
      });
      listen(target,'click',event=>{
        if(suppressed===target){event.preventDefault();event.stopImmediatePropagation();suppressed=null;return;}
        event.preventDefault();openMenu(id);
      },true);
      listen(target,'contextmenu',event=>{event.preventDefault();if(!drag?.active)openMenu(id)});
    }
  }
  for(const [id,element] of [['apps',mount.querySelector('.wb-launcher-pins')],['pages',pageTools?.querySelector('.wb-page-pins')]]){
    if(!element)continue;const edges=installScrollEdges(element,{axis:()=>['left','right'].includes(groups[id].dataset.dockEdge)?'y':'x'});scrollEdges.push(edges);releases.push(()=>edges.dispose());
  }
  const reflow=createLayoutReflow({container:shell,content:shell.querySelector('.wb-workbench')||workspace.container,peers:Object.values(groups)});
  const cancel = () => {
    ghost?.dispose({animate:false});ghost=null;
    if(drag?.active){suppressed=drag.target;win.setTimeout(()=>{suppressed=null},500);}
    if(drag?.target.hasPointerCapture?.(drag.pointerId))drag.target.releasePointerCapture(drag.pointerId);
    const active=drag?.active;drag=null;shell.classList.remove('is-docking');for(const group of Object.values(groups))group.classList.remove('is-docking');delete shell.dataset.dockTarget;status.textContent='';if(active)reflow.change(render);
  };
  listen(doc,'pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    if(!drag.active){if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5)return;drag.active=true;closeMenu();doc.dispatchEvent(new win.CustomEvent('workbench:dockdragstart'));shell.classList.add('is-docking');groups[drag.id].classList.add('is-docking');ghost=createDragFeedback({source:drag.target,content:[createUiIcon(doc,{apps:'app',pages:'layouts',system:'toolbox'}[drag.id]),doc.createTextNode(labels()[drag.id])]});status.textContent=t('松手确认停靠；Esc 取消并恢复','Release to dock; Escape restores the layout');}
    event.preventDefault();ghost?.move(event);const edge=nearestDockEdge(shell.getBoundingClientRect(),event.clientX,event.clientY,drag.edge);
    const rect=shell.getBoundingClientRect(),horizontal=['top','bottom'].includes(edge),coordinate=horizontal?event.clientX:event.clientY;
    const align=coordinate<(horizontal?rect.left+rect.width/2:rect.top+rect.height/2)?'start':'end';
    const peers=[...lanes[edge]?.children||[]].filter(g=>g!==groups[drag.id]&&g.dataset.dockAlign===align);
    const target=peers.find(g=>{const r=g.getBoundingClientRect();return coordinate<(horizontal?r.left+r.width/2:r.top+r.height/2)});
    const order=(orders[orientation]||GROUPS).filter(id=>id!==drag.id),index=target?order.indexOf(target.dataset.dockGroup):peers.length?order.indexOf(peers.at(-1).dataset.dockGroup)+1:order.length;order.splice(index,0,drag.id);
    if(drag.edge!==edge||drag.align!==align||JSON.stringify(drag.order)!==JSON.stringify(order)){drag.edge=edge;drag.align=align;drag.order=order;reflow.change(render);try{drag.target.setPointerCapture?.(drag.pointerId)}catch{}}
    if(drag.edge)shell.dataset.dockTarget=drag.edge;else delete shell.dataset.dockTarget;
  },{passive:false});
  listen(doc,'pointerup',event=>{if(!drag||drag.pointerId!==event.pointerId)return;const value=drag;if(value.active&&value.edge){value.active=false;suppressed=value.target;win.setTimeout(()=>{suppressed=null},500);cancel();reflow.change(()=>setPosition(value.id,value.edge,value.align,value.order));}else cancel();});
  listen(doc,'pointercancel',cancel);listen(win,'blur',cancel);
  listen(doc,'keydown',event=>{if(event.key==='Escape'){const toolsOpen=menu?.classList.contains('wb-system-tool-picker');cancel();closeMenu();if(toolsOpen)triggers.system.focus();}const trigger=event.target.closest?.('[data-dock-handle]');if(trigger&&event.shiftKey&&event.key==='F10'){event.preventDefault();openMenu(trigger.dataset.dockHandle)}if(event.altKey&&trigger){const edge={ArrowUp:'top',ArrowRight:'right',ArrowDown:'bottom',ArrowLeft:'left'}[event.key];if(edge){event.preventDefault();setPosition(trigger.dataset.dockHandle,edge);}}});
  listen(doc,'pointerdown',event=>{if(menu&&!menu.contains(event.target)&&!event.target.closest('[data-dock-handle],[data-dock-trigger=system]'))closeMenu();});
  let shellSize = null;
  const measure = () => {
    if(disposed)return; const rect=shell.getBoundingClientRect();if(!rect.width||!rect.height)return;
    if(shellSize&&(Math.abs(rect.width-shellSize.width)>.5||Math.abs(rect.height-shellSize.height)>.5)){cancel();reflow.finish();}
    shellSize={width:rect.width,height:rect.height};
    const metrics=dockMetrics(rect.width,rect.height,orientation);shell.dockMetrics=metrics;
    if(metrics.orientation!==orientation){cancel();closeMenu();orientation=metrics.orientation;render();}else { allocate(); positionTools(); }
  };
  const observer=win.ResizeObserver?new win.ResizeObserver(measure):null;observer?.observe(shell,{box:'border-box'});
  if (link) listen(link,'load',measure);
  let allocationFrame=null;
  const allocationObserver=win.MutationObserver?new win.MutationObserver(()=>{if(allocationFrame!==null)return;allocationFrame=win.requestAnimationFrame(()=>{allocationFrame=null;if(!disposed)allocate()})}):null;
  allocationObserver?.observe(mount,{childList:true,subtree:true});allocationObserver?.observe(toolbar,{childList:true,subtree:true});if(pageTools)allocationObserver?.observe(pageTools,{childList:true,subtree:true});
  releases.push(()=>{allocationObserver?.disconnect();if(allocationFrame!==null)win.cancelAnimationFrame(allocationFrame)});
  listen(win,'resize',()=>{cancel();reflow.finish();measure()});listen(doc,'workbench:languagechange',()=>{cancel();closeMenu();render()});
  listen(win,'storage',event=>{if(event.key!==key)return;try{const next=read(event.newValue);cancel();reflow.finish();preferences=next;writable=true;render()}catch(error){onError(error)}});
  shell.classList.add('wb-docked-shell');topbar.hidden=true;render();measure();
  return { setPosition, measure, dispose(){if(disposed)return;disposed=true;cancel();reflow.dispose();closeMenu();observer?.disconnect();releases.reverse().forEach(fn=>fn());for(const {source,parent,next} of originals.reverse())parent.insertBefore(source,next?.parentNode===parent?next:null);Object.values(lanes).forEach(l=>l.remove());status.remove();link?.remove();topbar.hidden=topbarWasHidden;shell.classList.remove('wb-docked-shell');delete shell.dataset.dockOrientation;delete shell.dockMetrics;} };
}
