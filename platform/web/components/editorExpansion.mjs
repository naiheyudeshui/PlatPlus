import {createUiIcon} from '../icons.mjs?v=20261204-radial89';

const styled=new WeakSet();
function styles(doc){if(styled.has(doc))return;const link=doc.createElement('link');link.rel='stylesheet';link.href='/platform/web/components/editorExpansion.css?v=20261208-feedback';doc.head.append(link);styled.add(doc);}

/** Move the same editor between its inline position and an editing page.
 * Persistence, validation and draft ownership remain with the caller. */
export function createEditorExpansion({element,input,trigger,title='编辑内容',owner=element,canExpand=()=>true}){
  const doc=element.ownerDocument;styles(doc);let dialog=null,placeholder=null,disposed=false;
  const focus=()=>{input?.focus({preventScroll:true});};
  const collapse=()=>{
    if(!dialog)return;
    const start=input?.selectionStart,end=input?.selectionEnd,scroll=input?.scrollTop;
    placeholder?.replaceWith(element);placeholder=null;
    dialog.close?.();dialog.remove();dialog=null;
    trigger?.setAttribute('aria-expanded','false');focus();
    if(typeof start==='number')try{input.setSelectionRange(start,end);}catch{}
    if(input)input.scrollTop=scroll;
  };
  const expand=()=>{
    if(disposed||dialog||!canExpand())return;
    const start=input?.selectionStart,end=input?.selectionEnd,scroll=input?.scrollTop;
    placeholder=doc.createComment('inline editor');element.before(placeholder);
    dialog=doc.createElement('dialog');dialog.className='wb-editor-page';dialog.setAttribute('aria-label',title);
    const header=doc.createElement('header'),back=doc.createElement('button'),heading=doc.createElement('h2');
    back.type='button';back.title='返回小区域';back.setAttribute('aria-label','返回小区域');back.append(createUiIcon(doc,'back'));back.onclick=collapse;heading.textContent=title;
    header.append(back,heading);dialog.append(header,element);doc.body.append(dialog);
    dialog.addEventListener('cancel',e=>{e.preventDefault();e.stopPropagation();collapse();});
    dialog.showModal?.();if(!dialog.open)dialog.setAttribute('open','');
    trigger?.setAttribute('aria-expanded','true');focus();
    if(typeof start==='number')try{input.setSelectionRange(start,end);}catch{}
    if(input)input.scrollTop=scroll;
  };
  const toggle=()=>dialog?collapse():expand();
  trigger?.setAttribute('aria-expanded','false');trigger?.addEventListener('click',toggle);
  const observer=new doc.defaultView.MutationObserver(()=>{if(dialog&&!owner.isConnected)dispose();});
  observer.observe(doc.body,{childList:true,subtree:true});
  const dispose=()=>{if(disposed)return;disposed=true;observer.disconnect();collapse();trigger?.removeEventListener('click',toggle);};
  return{expand,collapse,toggle,dispose,get expanded(){return Boolean(dialog);}};
}

export function enhanceExpandableTextarea(input,{title=input.getAttribute('aria-label')||'编辑内容'}={}){
  const doc=input.ownerDocument,owner=input.parentElement;styles(doc);
  const shell=doc.createElement('div');shell.className='wb-expandable-textarea';
  input.before(shell);shell.append(input);
  const button=doc.createElement('button');button.type='button';button.className='wb-editor-expand';button.title='放大编辑';button.setAttribute('aria-label','放大编辑');button.append(createUiIcon(doc,'expand-edit'));shell.append(button);
  return createEditorExpansion({element:shell,input,trigger:button,title,owner});
}
