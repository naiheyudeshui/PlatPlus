import {createChoiceDropdown} from './index.mjs';
import {choices} from '../exampleData.mjs';
export function mount(root,{doc,props,emit,items=choices,onSelect}) {
  return createChoiceDropdown({document:doc,...props,options:items.map(row=>({value:row.id,label:row.label})),
    onChange:value=>{emit('change',value);onSelect?.(items.find(row=>row.id===value));}});
}
