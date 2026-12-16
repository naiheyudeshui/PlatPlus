import { cellText, renderCellMarkdown, tableIcon } from "./cellContent.mjs?v=20261204-radial89";
import { createRequestId } from "./requestId.mjs";
import { createEditorExpansion } from './components/editorExpansion.mjs?v=20261204-radial89';

/** Explicit commit is opt-in; other inline editor consumers retain blur-save. */
export function editCellExplicit(cell, { value="", editor="textarea", options=[], save, onError, onSaved, renderMarkdown, column="", maxLength } = {}) {
  const doc=cell.ownerDocument, original=String(value ?? ""), originalNodes=[...cell.childNodes];
  const make=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
  const shell=make("div",null,"wb-cell-editor"),input=make(editor==="select"?"select":editor==="textarea"?"textarea":"input"),bar=make("div",null,"wb-cell-editor-actions"),status=make("p","","wb-cell-editor-status");
  if(input.tagName==="INPUT"){input.type=editor==="number"?"number":"text";if(editor==="number")input.step="any";}
  if(input.tagName==="TEXTAREA"){input.rows=4;input.wrap="soft";}
  for(const item of options){const option=typeof item==="object"?item:{value:item,label:item},n=make("option",String(option.label ?? option.value));n.value=String(option.value);input.append(n);}
  if(maxLength)input.maxLength=maxLength;
  input.value=original;input.className="cell-editor";input.setAttribute("aria-label",column||cellText("单元格内容","Cell content",doc));
  const button=(zh,en,action)=>{const b=make("button",cellText(zh,en,doc));b.type="button";b.dataset.cellAction=action;return b;};
  const cancel=button("取消","Cancel","cancel"),commit=button("保存","Save","save"),expand=button("放大编辑","Expand editor","expand"),preview=button("预览","Preview","preview");
  expand.replaceChildren(tableIcon(doc,"expand-edit"));expand.classList.add("wb-cell-icon");expand.setAttribute("aria-label",cellText("放大编辑","Expand editor",doc));expand.title=expand.getAttribute("aria-label");
  commit.className="primary";status.setAttribute("role","status");status.hidden=true;
  const rendered=make("article",null,"wb-cell-preview");rendered.hidden=true;
  bar.append(preview,cancel,commit,expand);shell.append(input,rendered,status,bar);cell.replaceChildren(shell);cell.classList.add("cell-editing");
  let finished=false,saving=false,selection=null,previewing=false,confirming=false,pendingId=null,pendingValue=null;
  const expansion=createEditorExpansion({element:shell,input,trigger:expand,title:column||cellText('编辑内容','Edit content',doc),owner:cell,canExpand:()=>!saving&&!finished});
  const message=(text)=>{status.textContent=text;status.hidden=!text;};
  const restoreFocus=()=>{input.focus();if(selection&&input.setSelectionRange)try{input.setSelectionRange(...selection);}catch{};};
  const finish=(saved=false)=>{finished=true;expansion.dispose();cell.classList.remove("cell-editing","cell-saving");cell.replaceChildren(...originalNodes);delete cell.wbCellEditor;if(saved)cell.dispatchEvent(new doc.defaultView.CustomEvent("workbench:celleditsaved",{bubbles:true}));};
  const cancelEdit=()=>{
    if(saving||finished)return;
    if(input.value!==original&&!confirming){confirming=true;message(cellText("有未保存修改。再次点击取消可放弃，或继续编辑。","Unsaved changes. Cancel again to discard, or continue editing.",doc));cancel.textContent=cellText("放弃修改","Discard changes",doc);cancel.focus();return;}
    finish();
  };
  const doSave=async()=>{
    if(finished||saving)return false;
    if(input.value===original){finish();return true;}
    if(!input.checkValidity()){input.reportValidity();return false;}
    const next=input.value;
    // Reuse the same key when a timeout leaves the write result unknown.
    if(pendingValue!==next){pendingValue=next;pendingId=createRequestId(doc.defaultView.crypto);}
    saving=true;cell.classList.add("cell-saving");for(const b of [commit,cancel,expand,preview])b.disabled=true;input.disabled=true;message("");
    try{await save?.(next,pendingId);finish(true);try{await onSaved?.();}catch(error){onError?.(error);}return true;}
    catch(error){message(error.message);onError?.(error);return false;}
    finally{saving=false;cell.classList.remove("cell-saving");for(const b of [commit,cancel,expand,preview])b.disabled=false;input.disabled=false;if(!finished)input.focus();}
  };
  input.addEventListener("input",()=>{confirming=false;cancel.textContent=cellText("取消","Cancel",doc);if(previewing)renderCellMarkdown(input.value,rendered,renderMarkdown);});
  shell.addEventListener("click",e=>e.stopPropagation());shell.addEventListener("dblclick",e=>e.stopPropagation());
  shell.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();if(expansion.expanded)expansion.collapse();else cancelEdit();}if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();void doSave();}});
  preview.onclick=()=>{previewing=!previewing;rendered.hidden=!previewing;input.hidden=previewing;if(previewing)renderCellMarkdown(input.value,rendered,renderMarkdown);preview.textContent=previewing?cellText("继续编辑","Continue editing",doc):cellText("预览","Preview",doc);};
  cancel.onclick=cancelEdit;commit.onclick=()=>void doSave();
  const controller={input,commit:doSave,cancel:cancelEdit,get active(){return !finished;},get dirty(){return !finished&&input.value!==original;},get saving(){return saving;},focus:restoreFocus,dispose:()=>{if(!finished)finish();}};
  cell.wbCellEditor=controller;restoreFocus();return controller;
}
