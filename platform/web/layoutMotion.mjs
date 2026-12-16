import { layoutRect } from "./viewportGeometry.mjs";

// One geometry animator for plugin panes and host layout previews. Aspect
// changes animate real boxes so ResizeObserver and container queries participate.
const lerp=(a,b,t)=>Object.fromEntries(['left','top','width','height','opacity'].map(k=>[k,a[k]+(b[k]-a[k])*t]));
const styles=r=>({left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`,opacity:String(r.opacity)});
const proportional=(a,b)=>Math.abs(a.width*b.height-a.height*b.width)<=Math.max(1,a.width*b.height,a.height*b.width)*1e-6;
const transform=(layout,r)=>`translate3d(${r.left-layout.left}px,${r.top-layout.top}px,0) scale(${r.width/layout.width})`;
export function visualLayoutBox(item){if(!item.animation)return item.to;return lerp(item.from,item.to,Math.min(1,Math.max(0,Number(item.animation.currentTime||0)/(item.duration||1))));}
export function moveLayoutBox(item,to,ms){
  if(item.to&&['left','top','width','height','opacity'].every(k=>Math.abs(item.to[k]-to[k])<.001))return false;
  const from=visualLayoutBox(item);item.animation?.cancel();item.animation=null;item.from=from;item.to=to;item.duration=ms;let frames;
  if(proportional(from,to)&&((from.width>0&&from.height>0)||(to.width>0&&to.height>0))){const layout=to.width>0&&to.height>0?to:from;Object.assign(item.el.style,styles(layout),{transform:transform(layout,to),opacity:String(to.opacity)});frames=[{transform:transform(layout,from),opacity:from.opacity},{transform:transform(layout,to),opacity:to.opacity}];}
  else{Object.assign(item.el.style,styles(to),{transform:'none'});frames=[styles(from),styles(to)];}
  if(ms&&item.el.animate){const animation=item.el.animate(frames,{duration:ms,easing:'linear'});item.animation=animation;animation.finished.then(()=>{if(item.animation===animation)item.animation=null},()=>{});}return true;
}

/** Reflow a host grid using its own live content, preserving every plugin DOM. */
export function createLayoutReflow({container,content,peers}){
 const win=container.ownerDocument.defaultView;let item=null,saved=null,timer=null,animations=[];
 const finish=()=>{win.clearTimeout(timer);timer=null;item?.animation?.cancel();item=null;for(const a of animations)a.cancel();animations=[];if(saved!==null){if(saved.present)content.setAttribute('style',saved.value);else content.removeAttribute('style');saved=null;}};
 const change=mutation=>{
  const before=layoutRect(content),old=new Map(peers.map(el=>[el,layoutRect(el)]));finish();mutation();
  const target=layoutRect(content),root=layoutRect(container),ms=win.matchMedia?.('(prefers-reduced-motion: reduce)').matches?0:160;
  if(!ms||!content.animate||!before.width||!before.height||!target.width||!target.height)return;
  saved={present:content.hasAttribute('style'),value:content.getAttribute('style')};
  const relative=r=>({left:r.left-root.left-container.clientLeft,top:r.top-root.top-container.clientTop,width:r.width,height:r.height,opacity:1});
  Object.assign(content.style,{position:'absolute',gridArea:'auto',margin:'0',right:'auto',bottom:'auto',boxSizing:'border-box'});
  item={el:content,from:relative(before),to:relative(before)};moveLayoutBox(item,relative(target),ms);
  for(const el of peers){const from=old.get(el),to=layoutRect(el);if(from&&el.animate){const a=el.animate([{translate:`${from.left-to.left}px ${from.top-to.top}px`},{translate:'0px 0px'}],{duration:ms,easing:'linear'});a.finished.catch(()=>{});animations.push(a);}}
  timer=win.setTimeout(finish,ms+20);
 };
 return{change,finish,dispose:finish};
}
