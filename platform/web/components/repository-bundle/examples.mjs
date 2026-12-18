import {mountRepositoryBundlePanel} from '../repositoryBundlePanel.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root,{doc,emit}) {
  const pane=doc.createElement('div');
  const local={title:'搜索框',tree_id:'demo',content_md:'列出候选标题。'};
  const incoming={...local,content_md:'同时列出候选标题和位置。'};
  const key='REQ-LAB-001';
  const fill=actionButton(doc,{icon:'import',label:'填入示例文件',showLabel:true,run(){
    const input=pane.querySelector('input[type=file]');
    const data=new doc.defaultView.DataTransfer();
    data.items.add(new doc.defaultView.File([JSON.stringify(incoming)],'demo.json',{type:'application/json'}));
    input.files=data.files;
    input.dispatchEvent(new doc.defaultView.Event('change'));
  }});
  root.append(fill,pane);
  const instance=mountRepositoryBundlePanel(pane,{async request(path,{bundle,choices}) {
    if (JSON.stringify(bundle)!==JSON.stringify(incoming)) throw new Error('试用时请点“填入示例文件”。');
    const choice=choices.nodes[key], applied=path.endsWith('/import');
    emit(applied?'import':'preview',choice||'待选择');
    return {counts:{insert:0,unchanged:Number(choice==='local'),references:0}, configuration:{}, applied,
      nodeConflicts:applied?[]:[{key,local,incoming,choice}], replacementCount:Number(choice==='incoming'),
      conflicts:choice?[]:[{key,unit:'需求',reason:'正文不同'}],previewToken:choice?'demo':null};
  }},{scope:'study.requirements'});
  return instance;
}
