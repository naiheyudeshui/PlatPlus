import {actionButton} from './index.mjs';
export function mount(root,{doc,props,emit}) {
  root.append(actionButton(doc,{...props,run:()=>emit('click',props.label)}));
}
