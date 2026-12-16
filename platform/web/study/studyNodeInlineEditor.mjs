import {createUiIcon} from '/platform/web/icons.mjs?v=20261204-radial89';
import {createRequestId} from './studyRequestId.mjs';
import {measureNodeDraft} from '/platform/web/treeNodeGeometry.mjs?v=20261204-radial89';

// One title/body draft. Leaving the node commits it; failures retain both fields.
export function editNodeInline(body,{title='',content='',isNew=false,field='body',renderMarkdown,save,onSaved,onExpand,onCancel}){
 const doc=body.ownerDocument,original=[...body.childNodes],foreign=body.closest('foreignObject'),group=body.closest('.wb-tree-graph-node');
 body.classList.add('is-node-editing');
 const shell=doc.createElement('div');shell.className='study-node-inline-editor';
 const headingHost=doc.createElement('div');headingHost.className='study-node-inline-heading wb-tree-inline-editor-header';headingHost.setAttribute('xmlns','http://www.w3.org/1999/xhtml');
 const heading=doc.createElement('textarea');heading.value=title;heading.rows=2;heading.maxLength=500;heading.setAttribute('aria-label','节点标题');heading.className='study-node-inline-title';
 const headingPreview=doc.createElement('div');headingPreview.className='study-node-inline-title-preview';headingPreview.tabIndex=0;headingPreview.setAttribute('role','button');headingPreview.setAttribute('aria-label','编辑标题');headingHost.append(heading,headingPreview);
 const area=doc.createElement('textarea');area.value=content;area.maxLength=200000;area.setAttribute('aria-label','节点正文');area.className='study-node-inline-body';
 const preview=doc.createElement('div');preview.className='study-node-inline-preview';
 const expand=doc.createElement('button');expand.type='button';expand.className='wb-editor-expand';expand.title='进入完整编辑页';expand.setAttribute('aria-label',expand.title);expand.append(createUiIcon(doc,'expand-edit'));
 const status=doc.createElement('p');status.setAttribute('role','status');status.hidden=true;
 shell.append(area,preview,expand,status);body.replaceChildren(shell);
 const headerLayer=doc.createElementNS('http://www.w3.org/2000/svg','foreignObject');headerLayer.setAttribute('x','0');headerLayer.setAttribute('y','0');
 const control=group?.querySelector('.wb-tree-content-control'),width=Number(control?.getAttribute('transform')?.match(/translate\(([^,]+)/)?.[1])||Number(foreign?.getAttribute('width'))-80;
 headerLayer.setAttribute('width',String(width));headerLayer.setAttribute('height',foreign?.getAttribute('y')||'64');headerLayer.append(headingHost);foreign?.parentElement.append(headerLayer);
 if(group?.querySelector('.wb-tree-node-title'))group.querySelector('.wb-tree-node-title').style.visibility='hidden';
 let active=true,saving=false,pending=null,last={title,content_md:content},result;
 const win=doc.defaultView,canvas=body.closest('.wb-tree-canvas');let actionFrame,resizeObserver,transformObserver;
 const placeAction=()=>{
  if(!active)return;const r=shell.getBoundingClientRect(),clip=canvas?.getBoundingClientRect();if(!r.width||!r.height)return;
  const scaleY=r.height/shell.offsetHeight||1,scaleX=r.width/shell.offsetWidth||1;
  const viewport=win.visualViewport,bottom=Math.min(r.bottom,clip?.bottom??Infinity,viewport?viewport.offsetTop+viewport.height:win.innerHeight),right=Math.min(r.right,clip?.right??Infinity,viewport?viewport.offsetLeft+viewport.width:win.innerWidth);
  expand.style.bottom=`${Math.max(4,(r.bottom-bottom)/scaleY+4)}px`;expand.style.right=`${Math.max(4,(r.right-right)/scaleX+4)}px`;
 };
 const scheduleAction=()=>{win.cancelAnimationFrame(actionFrame);actionFrame=win.requestAnimationFrame(placeAction);};
 const snapshot=()=>({title:heading.value.trim(),content_md:area.value});
 const grow=()=>{if(!active)return;const draft=snapshot();body.resizeNodeDraft?.(draft,width=>measureNodeDraft(doc,draft,width,renderMarkdown));scheduleAction();};
 heading.addEventListener('input',grow);area.addEventListener('input',grow);
 const same=(a,b)=>a.title===b.title&&a.content_md===b.content_md;
 const message=text=>{status.textContent=text;status.hidden=!text;};
 const finish=()=>{if(!active)return;active=false;win.cancelAnimationFrame(actionFrame);resizeObserver?.disconnect();transformObserver?.disconnect();win.removeEventListener('resize',scheduleAction);win.visualViewport?.removeEventListener('resize',scheduleAction);win.visualViewport?.removeEventListener('scroll',scheduleAction);doc.removeEventListener('scroll',scheduleAction,true);doc.removeEventListener('pointerdown',outside,true);headingHost.closest('foreignObject')?.remove();const label=body.closest('.wb-tree-graph-node')?.querySelector('.wb-tree-node-title');if(label)label.style.visibility='';body.classList.remove('is-node-editing');body.replaceChildren(...original);delete body.wbCellEditor;};
 const setField=next=>{
  field=next;heading.hidden=field!=='title';headingPreview.hidden=field==='title';area.hidden=field!=='body';preview.hidden=field==='body';headingPreview.textContent=heading.value;
  if(renderMarkdown)renderMarkdown(area.value,preview);else preview.textContent=area.value;
  (field==='title'?heading:area).focus({preventScroll:true});
  scheduleAction();
 };
 const commit=async()=>{
  if(!active||saving)return false;
  if(!snapshot().title){message('请填写节点标题');setField('title');return false;}
  saving=true;expand.disabled=true;
  try{
   do{
    const next=snapshot();
    if(!pending&&!isNew&&same(next,last))break;
    pending ||= {value:next,id:createRequestId()};message('正在保存…');
    result=await save(pending.value,pending.id);last=pending.value;pending=null;isNew=false;
   }while(!same(snapshot(),last));
   finish();if(result)await onSaved(result);else onCancel?.();return true;
  }catch(error){message(`保存未确认，草稿保留：${error.message}`);return false;}
  finally{saving=false;expand.disabled=false;}
 };
 const enlarge=()=>{if(!active||saving)return;if(pending){message('请先点击节点外重试未确认的保存，再放大编辑');return;}const draft=snapshot();finish();onExpand(draft);};
 const outside=e=>{const node=body.closest('.wb-tree-graph-node')||body,action=e.target.closest?.('[data-node-full-edit]');if(action&&action.dataset.nodeFullEdit===node.dataset.nodeId)return;if(!node.contains(e.target))void commit();};
 doc.addEventListener('pointerdown',outside,true);
 const keydown=e=>{e.stopPropagation();if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();void commit();}if(e.key==='Escape'&&!saving&&!pending){e.preventDefault();finish();onCancel?.();}};
 for(const host of [shell,headingHost]){host.addEventListener('click',e=>e.stopPropagation());host.addEventListener('dblclick',e=>e.stopPropagation());host.addEventListener('keydown',keydown);}
 headingPreview.onclick=()=>setField('title');preview.addEventListener('click',e=>{if(e.target.closest('a,button'))return;setField('body');});
 expand.onclick=enlarge;
 const controller={commit,expand:enlarge,setField,titleElement:headingHost,focus:()=>setField(field),dispose:finish,get active(){return active;},get dirty(){return isNew||!same(snapshot(),last);}};
 win.addEventListener('resize',scheduleAction);win.visualViewport?.addEventListener('resize',scheduleAction);win.visualViewport?.addEventListener('scroll',scheduleAction);doc.addEventListener('scroll',scheduleAction,true);
 if(win.ResizeObserver){resizeObserver=new win.ResizeObserver(scheduleAction);resizeObserver.observe(shell);if(canvas)resizeObserver.observe(canvas);}
 if(win.MutationObserver&&body.closest('svg')){transformObserver=new win.MutationObserver(scheduleAction);transformObserver.observe(body.closest('svg'),{attributes:true,attributeFilter:['style']});}
 body.wbCellEditor=controller;setField(isNew?'title':field);if(isNew)heading.select();return controller;
}
