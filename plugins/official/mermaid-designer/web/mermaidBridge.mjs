// Shared source-snapshot transport. No business document is saved by this module.
import {createTransferEnvelope,parseTransfer,serializeTransfer,TRANSFER_MIME} from '/platform/web/transferBus.mjs';
import {beginTransferDrag,endDrag} from '/platform/web/dragGesture.mjs';
import {bindTouchDrag} from '/platform/web/touchDrag.mjs';
import {createDragFeedback} from '/platform/web/components/dragFeedback.mjs';
import {createUiIcon} from '/platform/web/icons.mjs';
import {createMermaidStore} from './mermaidStore.mjs';
import {openMermaidViewer} from '/platform/web/components/mermaidViewer.mjs';

export const MERMAID_TRANSFER='workbench.mermaid/source';
const receivers=new WeakMap(),styled=new WeakSet();
function style(doc){if(styled.has(doc))return;const link=doc.createElement('link');link.rel='stylesheet';link.href=new URL('./mermaidBridge.css',import.meta.url).href;doc.head.append(link);styled.add(doc);}
const en=doc=>doc.documentElement.lang.startsWith('en');
export function mermaidSnapshot(value){return createTransferEnvelope(MERMAID_TRANSFER,{title:String(value.title||'Mermaid').slice(0,150),source:String(value.source||''),...(value.id||value.documentId?{documentId:String(value.id||value.documentId)}:{})});}
export function mermaidFence(source){
  source=String(source);const longest=Math.max(2,...[...source.matchAll(/`+/g)].map(m=>m[0].length));const fence='`'.repeat(longest+1);return '\n\n'+fence+'mermaid\n'+source.replace(/\n?$/,'\n')+fence+'\n';
}
export function bindMermaidDrag(handle,getDocument){
  const doc=handle.ownerDocument;style(doc);let active=false,ghost=null;
  const start=event=>{try{const value=typeof getDocument==='function'?getDocument():getDocument;if(!value)throw new Error('No diagram');const envelope=mermaidSnapshot(value);active=true;beginTransferDrag(event,{payload:serializeTransfer(envelope),type:MERMAID_TRANSFER,label:envelope.payload.title});if(event.wbTouchDrag)ghost=createDragFeedback({source:handle,content:[doc.createTextNode(envelope.payload.title)]});}catch{event.preventDefault();}};
  const finish=()=>{ghost?.dispose();ghost=null;if(active)endDrag();active=false;};handle.draggable=true;handle.dataset.mermaidDrag='true';handle.addEventListener('dragstart',start);handle.addEventListener('dragend',finish);
  const release=bindTouchDrag(handle,{startOnMove:true,onStart:start,onMove:touch=>ghost?.move(touch),onEnd:finish});
  return()=>{release();finish();handle.removeEventListener('dragstart',start);handle.removeEventListener('dragend',finish);delete handle.dataset.mermaidDrag;};
}
export function bindMermaidDrop(target,{receive,canReceive=()=>true,onError=()=>{}}){
  const doc=target.ownerDocument;style(doc);
  const parse=event=>{try{const v=parseTransfer(event.dataTransfer?.getData(TRANSFER_MIME));return v.type===MERMAID_TRANSFER?v:null;}catch{return null;}};
  const over=event=>{if(!canReceive())return;const envelope=parse(event);if(!envelope&&!doc.documentElement.dataset.wbTransferType?.includes(MERMAID_TRANSFER))return;event.preventDefault();event.stopPropagation();target.classList.add('is-mermaid-drop');if(event.dataTransfer)event.dataTransfer.dropEffect='copy';};
  const leave=event=>{if(!target.contains(event.relatedTarget))target.classList.remove('is-mermaid-drop');};
  const drop=event=>{target.classList.remove('is-mermaid-drop');const envelope=parse(event);if(!envelope||!canReceive())return;event.preventDefault();event.stopPropagation();Promise.resolve().then(()=>receive(envelope.payload,envelope,event)).catch(onError);};
  target.addEventListener('dragover',over);target.addEventListener('dragleave',leave);target.addEventListener('drop',drop);
  const clear=()=>target.classList.remove('is-mermaid-drop');doc.addEventListener('dragend',clear);doc.addEventListener('pointercancel',clear);
  return()=>{clear();doc.removeEventListener('dragend',clear);doc.removeEventListener('pointercancel',clear);target.removeEventListener('dragover',over);target.removeEventListener('dragleave',leave);target.removeEventListener('drop',drop);};
}
export function registerMermaidReceiver(doc,id,{label,receive}){let map=receivers.get(doc);if(!map){map=new Map();receivers.set(doc,map);}const entry={id,label,receive};map.set(id,entry);return()=>{if(map.get(id)===entry)map.delete(id);};}

function choose(doc,{title,items,empty,owner,signal}){
  if(signal?.aborted)return Promise.resolve(null);style(doc);
  const dialog=doc.createElement('dialog');dialog.className='wb-confirm-dialog wb-mermaid-picker';const heading=doc.createElement('h3');heading.textContent=title;const list=doc.createElement('div');list.className='wb-mermaid-picker-list';
  const cancel=doc.createElement('button');cancel.type='button';cancel.textContent=en(doc)?'Cancel':'取消';dialog.append(heading,list,cancel);doc.body.append(dialog);
  return new Promise(resolve=>{let done=false,observer=null;const finish=value=>{if(done)return;done=true;signal?.removeEventListener('abort',abort);observer?.disconnect();dialog.remove();resolve(value);};const abort=()=>finish(null);
    if(!items.length){const p=doc.createElement('p');p.textContent=empty;list.append(p);}
    for(const item of items){const b=doc.createElement('button');b.type='button';b.textContent=item.title||item.label||item.id;b.addEventListener('click',()=>finish(item));list.append(b);}
    cancel.onclick=abort;dialog.addEventListener('cancel',e=>{e.preventDefault();abort();});dialog.addEventListener('close',abort);signal?.addEventListener('abort',abort,{once:true});
    if(owner&&doc.defaultView.MutationObserver){observer=new doc.defaultView.MutationObserver(()=>{if(!owner.isConnected)abort();});observer.observe(doc.body,{subtree:true,childList:true});}
    dialog.showModal?.();if(!dialog.open)dialog.setAttribute('open','');cancel.focus();
  });
}
export async function chooseMermaidDocument({document:doc,owner,signal,store=createMermaidStore()}){const documents=await store.load();if(signal?.aborted||owner&&!owner.isConnected)return null;return choose(doc,{owner,signal,title:en(doc)?'Insert existing diagram':'插入已有图表',items:documents,empty:en(doc)?'Save a diagram in Mermaid diagrams first.':'请先在 Mermaid 绘图中创建并保存一张图。'});}
export async function sendMermaidToDesigner(doc,value,owner){
  const all=[...(receivers.get(doc)?.values()||[])];const chosen=all.length===1?all[0]:await choose(doc,{title:en(doc)?'Choose a diagram pane':'选择绘图窗格',items:all,owner,empty:en(doc)?'Open Mermaid diagrams from All apps, then drag your diagram into it.':'请先从全部应用打开 Mermaid 绘图，再将图表拖入。'});
  if(chosen)await chosen.receive(mermaidSnapshot(value).payload);
}
export function attachMermaidFigureActions(figure,source,{title='Mermaid',onError=()=>{}}={}){
  const doc=figure.ownerDocument;style(doc);const actions=doc.createElement('div');actions.className='wb-mermaid-figure-actions';
  let closeViewer=null;
  const inspect=doc.createElement('button');inspect.type='button';inspect.textContent=en(doc)?'Enlarge':'放大查看';inspect.setAttribute('aria-label',inspect.textContent);
  inspect.onclick=event=>{event.stopPropagation();closeViewer?.();closeViewer=openMermaidViewer(figure);};actions.append(inspect);
  const drag=doc.createElement('button'),send=doc.createElement('button');drag.type=send.type='button';drag.setAttribute('aria-label',en(doc)?'Drag diagram':'拖出图表');drag.title=en(doc)?'Copy this diagram to another module':'拖到其他模块，复制整张图';drag.append(createUiIcon(doc,'flowchart'));send.title=en(doc)?'Edit a copy in Mermaid diagrams':'复制到 Mermaid 绘图中编辑';send.setAttribute('aria-label',send.title);send.append(createUiIcon(doc,'edit'));actions.append(drag,send);figure.prepend(actions);
  const value={title,source};const release=bindMermaidDrag(drag,value);send.addEventListener('click',e=>{e.stopPropagation();void sendMermaidToDesigner(doc,value,figure).catch(onError);});
  let seen=figure.isConnected,dead=false;const cleanup=()=>{if(dead)return;dead=true;observer?.disconnect();closeViewer?.();release();actions.remove();};
  const observer=doc.defaultView.MutationObserver?new doc.defaultView.MutationObserver(()=>{if(seen&&!figure.isConnected)cleanup();seen ||=figure.isConnected;}):null;observer?.observe(doc.body,{childList:true,subtree:true});return cleanup;
}
