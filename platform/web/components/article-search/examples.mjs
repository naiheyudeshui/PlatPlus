import {createArticleSearch} from '../articleTools.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root,{doc,props,emit,signal}) {
  const anchor=actionButton(doc,{icon:'search',label:'查找正文',showLabel:true,run:()=>emit('open',true)});
  const article=doc.createElement('article');
  article.textContent=props.text;
  article.style.cssText='padding:12px;max-height:150px;overflow:auto';
  root.append(anchor,article);
  return createArticleSearch({document:doc,anchor,signal,body:article,target:()=>article});
}
