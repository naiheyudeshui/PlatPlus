import {chooseWorkbenchAction} from '../actionMenu.mjs';
import {actionButton} from '../button/index.mjs';
export function mount(root,{doc,props,emit,signal,items}) {
  root.append(actionButton(doc,{label:props.label,icon:'settings',showLabel:true,run:async anchor=>{
    const result = await chooseWorkbenchAction({document:doc,anchor,signal,
      items:items??[{id:'edit',label:'编辑'},{id:'export',label:'导出'},{id:'remove',label:'删除',danger:true}]});
    if(result) emit('action',result);
  }}));
}
