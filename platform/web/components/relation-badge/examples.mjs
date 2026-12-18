import {badge} from './index.mjs';
export function mount(root,{doc,props,emit}) {
  root.append(badge(doc,props.label+' '+props.count,'--'+props.tone,()=>emit('inspect',props.label)));
}
