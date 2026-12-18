import {createSearchBox} from './index.mjs';
import {choices} from '../exampleData.mjs';
export function mount(root,{doc,props,getOptions,items=choices,onSelect,emit}) {
  return createSearchBox({document:doc,...props,
    getOptions:getOptions ?? (value=>items.filter(row=>(row.label+row.description).includes(value.trim()))),
    onSelect:item=>{emit('select',item);onSelect?.(item);},
    onInput:value=>emit('input',value), onSubmit:value=>emit('submit',value)});
}
