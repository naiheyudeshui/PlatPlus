import {confirmWorkbenchAction} from '../dialogs.mjs';
import {actionButton} from '../button/index.mjs';
export function mount(root,{doc,props,emit,signal}) {
  root.append(actionButton(doc,{label:props.title,run:async()=>{
    const result = await confirmWorkbenchAction({document:doc,owner:root,...props,signal,confirmLabel:'确认'});
    if(!signal.aborted) emit('confirm',result);
  }}));
}
