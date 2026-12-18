import {createExpandableToolbar} from '../expandableToolbar.mjs';
import {actionButton} from '../button/index.mjs';
export function mount(root,{doc,emit}) {
  const content = doc.createElement('div');
  const trigger = actionButton(doc,{label:'设置',icon:'settings'});
  content.append(actionButton(doc,{label:'复制',icon:'copy',run:()=>emit('copy')}));
  return createExpandableToolbar({document:doc,trigger,content});
}
