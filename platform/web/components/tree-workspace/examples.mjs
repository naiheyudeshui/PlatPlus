import {createTreeWorkspace} from '../../treeWorkspace.mjs';
import {choices} from '../exampleData.mjs';
export function mount(root,{doc,props,emit,roots,example,loadRelations,initialMode,externalSearch,externalMode,actionsHost}) {
  const surface = doc.createElement('div');
  surface.style.cssText='height:100%;min-height:310px;display:grid;grid-template-rows:minmax(0,1fr)';
  root.append(surface);
  const data = choices.map(row=>({id:row.id,title:row.label,data:{},children:[]}));
  data[0].children = data.slice(1);
  return createTreeWorkspace(surface,{roots:roots??[data[0]],initialMode:initialMode??props.mode,externalSearch,externalMode,actionsHost,showRefresh:false,
    onOpenNode:node=>emit('open',node.id),
    loadRelations:loadRelations??(example ? async()=>[
      {key:'requirements',totals:{task:{count:1}},links:[{kind:'task',title:'编写需求文档'}]},
      {key:'code',totals:{pomodoro:{count:1,seconds:1500}},links:[{kind:'pomodoro',title:'代码审查',seconds:1500}]}
    ] : undefined)});
}
