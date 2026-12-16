// SPDX-License-Identifier: GPL-3.0-or-later
import { layoutRect, layoutScale } from "/platform/web/viewportGeometry.mjs";
import {parseMermaidDocument} from './mermaidDocument.mjs';
import {estimateNodeSize} from '/plugins/official.mermaid-designer/assets/mermaid-flow/geometry.mjs';

let canvasSequence=0;
const NS='http://www.w3.org/2000/svg';
/** A transient SVG view. Only pointer-up issues a source command. */
export function createMermaidCanvas(root,{source,onCommand,onSelect=()=>{},onEdit=()=>{},onError=()=>{}}) {
  const doc=root.ownerDocument,win=doc.defaultView,abort=new win.AbortController(),signal=abort.signal;
  let model,positions={},selected=null,drag=null,connecting=null,zoom=1,pan=[30,30],dead=false,first=true;
  const marker='wb-mermaid-arrow-'+(++canvasSequence);
  const svg=doc.createElementNS(NS,'svg');svg.classList.add('wb-mermaid-canvas');svg.setAttribute('aria-label','Mermaid canvas');svg.setAttribute('tabindex','0');root.append(svg);
  const el=(tag,attrs={},text)=>{const n=doc.createElementNS(NS,tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);if(text!=null)n.textContent=text;return n;};
  const point=e=>{const scale=layoutScale(svg), box=layoutRect(svg,scale);
    return [(e.clientX/scale-box.left-pan[0])/zoom,(e.clientY/scale-box.top-pan[1])/zoom];};
  function layout(){
    const result=Object.create(null),levels=new Map(),slots=new Map(),sizes=new Map(model.nodes.map(n=>[n.id,estimateNodeSize(n)]));
    // Finite breadth-first placement handles cycles without growing the canvas.
    const incoming=new Set(model.edges.filter(e=>e.from!==e.to).map(e=>e.to));
    const queue=model.nodes.filter(n=>!incoming.has(n.id)).map(n=>n.id);if(!queue.length&&model.nodes.length)queue.push(model.nodes[0].id);
    for(const id of queue)levels.set(id,0);
    for(let i=0;i<queue.length;i++)for(const e of model.edges.filter(e=>e.from===queue[i]))if(!levels.has(e.to)){levels.set(e.to,levels.get(e.from)+1);queue.push(e.to);}
    const stepX=Math.max(220,...[...sizes.values()].map(s=>s.w+70)),stepY=Math.max(140,...[...sizes.values()].map(s=>s.h+65));
    model.nodes.forEach((n,i)=>{
      const level=levels.get(n.id)??0,slot=slots.get(level)||0;slots.set(level,slot+1);
      let p=model.kind==='sequence'?[50+i*stepX,30]:model.kind==='mindmap'||['LR','RL'].includes(model.direction)?[level*stepX,slot*stepY]:[slot*stepX,level*stepY];
      if(model.direction==='RL')p[0]=-p[0];if(model.direction==='BT')p[1]=-p[1];
      result[n.id]={x:p[0],y:p[1],...sizes.get(n.id)};
      if(model.kind!=='sequence'&&model.positions[n.id]){result[n.id].x=model.positions[n.id][0];result[n.id].y=model.positions[n.id][1];}
    });return result;
  }
  function center(id){const p=positions[id];return [p.x+p.w/2,p.y+p.h/2];}
  function draw(){
    if(dead)return;svg.replaceChildren();const defs=el('defs'),m=el('marker',{id:marker,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:7,markerHeight:7,orient:'auto-start-reverse'});m.append(el('path',{d:'M0 0 10 5 0 10z',fill:'currentColor'}));defs.append(m);svg.append(defs);
    const g=el('g',{transform:`translate(${pan}) scale(${zoom})`});svg.append(g);
    if(model.kind==='sequence')for(const n of model.nodes){const[x,y]=center(n.id);g.append(el('line',{x1:x,y1:y,x2:x,y2:Math.max(420,160+model.edges.length*65),class:'wb-mermaid-lifeline'}));}
    model.edges.forEach((e,i)=>{
      if(!positions[e.from]||!positions[e.to])return;
      let [x1,y1]=center(e.from),[x2,y2]=center(e.to);
      if(model.kind==='sequence'){y1=y2=140+i*65;if(drag?.type==='message'&&drag.id===e.id)y1=y2=drag.current[1];}
      else if(e.from!==e.to){const a=positions[e.from],b=positions[e.to],dx=x2-x1,dy=y2-y1;const ra=Math.min(a.w/2/(Math.abs(dx)||.01),a.h/2/(Math.abs(dy)||.01)),rb=Math.min(b.w/2/(Math.abs(dx)||.01),b.h/2/(Math.abs(dy)||.01));x1+=dx*ra;y1+=dy*ra;x2-=dx*rb;y2-=dy*rb;}
      const d=e.from===e.to?`M${x1} ${y1} c90 -70 90 70 0 15`:`M${x1} ${y1} L${x2} ${y2}`;
      const edge=el('g',{'data-edge':e.id,class:'wb-mermaid-edge'+(selected?.edge&&selected.id===e.id?' is-selected':'')});
      edge.append(el('path',{d,class:'wb-mermaid-edge-hit'}));
      edge.append(el('path',{d,fill:'none',class:'wb-mermaid-edge-line','stroke-width':e.style==='thick'?4:2,...(e.style==='dashed'?{'stroke-dasharray':'6 5'}:{}),...(e.style==='line'||model.kind==='mindmap'?{}:{'marker-end':`url(#${marker})`})}));
      if(e.label){const text=el('text',{x:(x1+x2)/2,y:(y1+y2)/2-9,'text-anchor':'middle',class:'wb-mermaid-edge-label'},e.label);edge.append(text);}g.append(edge);
    });
    for(const n of model.nodes){
      const p=positions[n.id],gNode=el('g',{transform:`translate(${p.x} ${p.y})`,'data-node':n.id,class:'wb-mermaid-node'+(selected?.id===n.id&&!selected.edge?' is-selected':'')+(connecting===n.id?' is-connecting':'')});
      if(n.shape==='diamond')gNode.append(el('polygon',{points:`${p.w/2},0 ${p.w},${p.h/2} ${p.w/2},${p.h} 0,${p.h/2}`}));
      else if(['circle','double-circle','start','finish'].includes(n.shape)){gNode.append(el('ellipse',{cx:p.w/2,cy:p.h/2,rx:p.w/2,ry:p.h/2}));if(n.shape==='double-circle'||n.shape==='finish')gNode.append(el('ellipse',{cx:p.w/2,cy:p.h/2,rx:p.w/2-5,ry:p.h/2-5}));}
      else if(n.shape==='hexagon')gNode.append(el('polygon',{points:`20,0 ${p.w-20},0 ${p.w},${p.h/2} ${p.w-20},${p.h} 20,${p.h} 0,${p.h/2}`}));
      else{gNode.append(el('rect',{width:p.w,height:p.h,rx:n.shape==='stadium'?p.h/2:n.shape==='rect'||n.shape==='subroutine'?0:10}));if(n.shape==='subroutine')for(const x of[9,p.w-9])gNode.append(el('line',{x1:x,x2:x,y1:0,y2:p.h}));if(n.shape==='cylinder')gNode.append(el('ellipse',{cx:p.w/2,cy:10,rx:p.w/2,ry:10}));}
      const lines=n.label.split('\n'),text=el('text',{'text-anchor':'middle',x:p.w/2,y:p.h/2-(lines.length-1)*8+5});lines.forEach((line,i)=>text.append(el('tspan',{x:p.w/2,dy:i?16:0},line)));gNode.append(text);
      gNode.append(el('circle',{cx:p.w,cy:p.h/2,r:13,class:'wb-mermaid-port','data-port':n.id}));g.append(gNode);
    }
    if(drag?.type==='connect'){const[x,y]=center(drag.id);g.append(el('path',{d:`M${x} ${y} L${drag.current}`,class:'wb-mermaid-connection-preview',fill:'none'}));}
  }
  const command=c=>{try{onCommand(c);}catch(error){onError(error);}};
  function select(value){selected=value;onSelect(value);draw();}
  function down(e){
    if(e.button!==0||!model.editable)return;const node=e.target.closest('[data-node]'),edge=e.target.closest('[data-edge]'),port=e.target.closest('[data-port]');
    if(connecting&&node){command({type:'connect',from:connecting,to:node.dataset.node});connecting=null;draw();return;}
    const start=point(e);
    if(node){const id=node.dataset.node;select({id,edge:false});drag={type:port?'connect':'node',id,start,current:start,origin:{...positions[id]},pointer:e.pointerId};}
    else if(edge){select({id:edge.dataset.edge,edge:true});if(model.kind==='sequence')drag={type:'message',id:edge.dataset.edge,start,current:start,pointer:e.pointerId};}
    else{select(null);drag={type:'pan',start:[e.clientX,e.clientY],origin:[...pan],pointer:e.pointerId};}
    e.preventDefault();svg.focus({preventScroll:true});
  }
  const move=e=>{
    if(!drag||e.pointerId!==drag.pointer)return;drag.current=point(e);drag.moved ||= Math.hypot(e.clientX-(drag.screen?.[0]??e.clientX),e.clientY-(drag.screen?.[1]??e.clientY))>3;drag.screen??=[e.clientX,e.clientY];
    if(drag.type==='node'){const p=positions[drag.id];p.x=drag.origin.x+drag.current[0]-drag.start[0];p.y=drag.origin.y+drag.current[1]-drag.start[1];}
    if (drag.type==='pan') {
      const scale = layoutScale(svg);
      pan = [drag.origin[0]+(e.clientX-drag.start[0])/scale,drag.origin[1]+(e.clientY-drag.start[1])/scale];
    }
    draw();e.preventDefault();
  };
  const finish=e=>{
    if(!drag||e.pointerId!==drag.pointer)return;const d=drag;drag=null;
    if(e.type==='pointercancel'){positions=layout();if(d.type==='pan')pan=d.origin;draw();return;}
    const p=point(e);
    if(d.type==='node'&&Math.hypot(p[0]-d.start[0],p[1]-d.start[1])>2){const n=positions[d.id];command({type:'move',id:d.id,position:[n.x,n.y]});}
    else if(d.type==='connect'){const target=doc.elementFromPoint?.(e.clientX,e.clientY)?.closest('[data-node]');if(target&&svg.contains(target))command({type:'connect',from:d.id,to:target.dataset.node});}
    else if(d.type==='add'){const b=svg.getBoundingClientRect();if(e.clientX>=b.left&&e.clientX<=b.right&&e.clientY>=b.top&&e.clientY<=b.bottom)command({...d.options,type:'add',position:p,parent:!selected?.edge?selected?.id:null});}
    else if(d.type==='message'&&Math.abs(p[1]-d.start[1])>3)command({type:'reorder-edge',id:d.id,index:Math.round((p[1]-140)/65)});
    draw();
  };
  svg.addEventListener('pointerdown',down,{signal});win.addEventListener('pointermove',move,{signal,passive:false});win.addEventListener('pointerup',finish,{signal});win.addEventListener('pointercancel',finish,{signal});
  svg.addEventListener('dblclick',e=>{if(e.target.closest('[data-node],[data-edge]'))onEdit();},{signal});
  function fit(){const all=Object.values(positions);if(!all.length)return;const b=layoutRect(svg);if(!b.width||!b.height)return;const x=Math.min(...all.map(n=>n.x)),y=Math.min(...all.map(n=>n.y)),w=Math.max(...all.map(n=>n.x+n.w))-x,h=Math.max(...all.map(n=>n.y+n.h))-y+(model.kind==='sequence'?Math.max(300,model.edges.length*65+130):0);zoom=Math.max(.08,Math.min(1.2,(b.width-60)/w,(b.height-60)/h));pan=[(b.width-w*zoom)/2-x*zoom,(b.height-h*zoom)/2-y*zoom];draw();}
  const observer=win.ResizeObserver?new win.ResizeObserver(()=>{if(first){fit();first=false;}}):null;observer?.observe(root);
  const setSource=raw=>{model=parseMermaidDocument(raw);positions=layout();draw();};setSource(source);
  return {setSource,select,fit,getPositions:()=>Object.fromEntries(Object.entries(positions).map(([id,p])=>[id,[p.x,p.y]])),zoom(factor){const b=layoutRect(svg),z=Math.max(.08,Math.min(3,zoom*factor));pan=[b.width/2-(b.width/2-pan[0])*z/zoom,b.height/2-(b.height/2-pan[1])*z/zoom];zoom=z;draw();},
    connect(){if(selected&&!selected.edge){connecting=selected.id;draw();return true;}return false;},
    beginAdd(e,options={}){if(!model.editable)return;drag={type:'add',pointer:e.pointerId,current:point(e),options};},
    cancel(){drag=null;connecting=null;positions=layout();draw();},
    dispose(){dead=true;abort.abort();observer?.disconnect();svg.remove();}};
}
