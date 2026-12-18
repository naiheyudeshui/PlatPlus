import {buildArticlePrintDocument} from '../articlePrint.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root,{doc,props,emit}) {
  const article=doc.createElement('article');
  const p=doc.createElement('p');
  const frame=doc.createElement('iframe');
  frame.title='打印效果';
  frame.setAttribute('sandbox','');
  frame.style.cssText='background:white;width:100%;height:140px;border:1px solid var(--border)';
  function preview() {
    frame.srcdoc=buildArticlePrintDocument(article,{title:'验收笔记'});
  }
  p.contentEditable='true';
  p.setAttribute('aria-label','可修改的示例正文');
  p.textContent=props.text;
  article.append(p,actionButton(doc,{icon:'refresh',label:'更新预览',showLabel:true,
    run(){preview();emit('preview',p.textContent.length);}}));
  root.append(article,frame);
  preview();
}
