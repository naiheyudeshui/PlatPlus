import {createWorkspaceModeCapsule} from '../documentWorkspace.mjs';
export function mount(root,{doc,props,emit,items}) {
  const mode = createWorkspaceModeCapsule(doc,{active:props.active,items:items??[
    {id:'graph',icon:'tree',label:'树图'}, {id:'outline',icon:'review',label:'大纲'}
  ],onChange:id=>{mode.setActive(id);emit('change',id);}});
  return mode;
}
