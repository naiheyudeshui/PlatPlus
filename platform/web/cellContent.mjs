import { renderHelpMarkdown } from "./systemTools/helpPanel.mjs";
import { createUiIcon } from "./icons.mjs?v=20261204-radial89";

export const cellText = (zh, en, doc = document) => doc.documentElement.lang.startsWith("en") ? en : zh;
export function notifyTableHelp(element, zh, en, action = "edit") {
  const doc=element.ownerDocument, instance=element.closest('[data-instance-id]');
  doc.dispatchEvent(new doc.defaultView.CustomEvent("workbench:help", {detail:{title:cellText("表格","Table",doc),body:cellText(zh,en,doc),context:{pluginId:instance?.dataset.pluginId || "workbench",instanceId:instance?.dataset.instanceId,page:"grid",action}}}));
}
export function cellValueText(value) {
  if (value === null) return "NULL";
  if (value === undefined) return "undefined";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}
export function tableIcon(doc, kind) {
  return createUiIcon(doc, kind);
}
export function renderCellMarkdown(value, target, renderMarkdown) {
  if (typeof value === "string") {
    if (renderMarkdown) renderMarkdown(value, target);
    else {
      // Shared fallback adds GFM tables to the safe DOM-only help reader.
      target.replaceChildren();
      const lines=value.split(/\r?\n/),doc=target.ownerDocument;
      let pending=[],fenced=false;
      const flush=()=>{if(!pending.length)return;const block=doc.createElement('div');renderHelpMarkdown(block,pending.join('\n'));target.append(...block.childNodes);pending=[];};
      const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
      for(let index=0;index<lines.length;index++){
        const line=lines[index];if(/^\s*```/.test(line))fenced=!fenced;
        if(!fenced&&line.includes('|')&&/^\s*\|?\s*:?-{3,}:?\s*\|(?:\s*:?-{3,}:?\s*\|?)+\s*$/.test(lines[index+1]||'')){
          flush();const table=doc.createElement('table'),head=doc.createElement('thead'),body=doc.createElement('tbody');
          const row=(source,tag)=>{const tr=doc.createElement('tr');for(const text of cells(source)){const td=doc.createElement(tag);renderHelpMarkdown(td,text);tr.append(td);}return tr;};
          head.append(row(line,'th'));index++;
          while(index+1<lines.length&&lines[index+1].trim()&&lines[index+1].includes('|'))body.append(row(lines[++index],'td'));
          table.append(head,body);target.append(table);
        }else pending.push(line);
      }
      flush();
    }
  } else target.textContent = cellValueText(value);
}
export function showCellPreview(cell, value, { column = "", renderMarkdown } = {}) {
  const doc=cell.ownerDocument, focus=doc.activeElement;
  const make=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
  const dialog=make("dialog",null,"wb-cell-dialog"),header=make("header"),title=make("h2",column),actions=make("div",null,"wb-cell-dialog-actions"),toggle=make("button",cellText("原文","Source",doc)),close=make("button",null,"wb-cell-icon"),body=make("article",null,"wb-cell-preview");
  dialog.setAttribute("aria-label",column || cellText("单元格预览","Cell preview",doc));
  for(const b of [toggle,close])b.type="button";
  close.setAttribute("aria-label",cellText("关闭","Close",doc));close.append(tableIcon(doc,"close"));
  let source=false;
  const paint=()=>{body.replaceChildren();body.classList.toggle("is-source",source);if(source)body.textContent=cellValueText(value);else renderCellMarkdown(value,body,renderMarkdown);toggle.textContent=source?cellText("预览","Preview",doc):cellText("原文","Source",doc);};
  const dismiss=()=>{dialog.close();dialog.remove();delete cell.wbCellPreview;if(focus?.isConnected)focus.focus();else if(cell.isConnected)cell.focus();};
  toggle.onclick=()=>{source=!source;paint();};close.onclick=dismiss;
  dialog.addEventListener("cancel",e=>{e.preventDefault();dismiss();});
  actions.append(toggle,close);header.append(title,actions);dialog.append(header,body);doc.body.append(dialog);paint();dialog.showModal();close.focus();
  cell.wbCellPreview={dialog,dismiss};return cell.wbCellPreview;
}
