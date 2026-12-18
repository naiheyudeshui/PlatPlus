import {createDragFeedback} from '../dragFeedback.mjs';
import {actionButton} from '../button/index.mjs';
export function mount(root,{doc,props,emit}) {
  const source = actionButton(doc,{label:props.label});
  root.append(source);
  let ghost;
  source.style.touchAction = 'none';
  source.onpointerdown = event=>{
    source.setPointerCapture(event.pointerId);
    ghost = createDragFeedback({source,content:[doc.createTextNode(props.label)]});
    emit('start',props.label);
  };
  source.onpointermove = event=>ghost?.move(event);
  source.onlostpointercapture = ()=>{ghost?.dispose(); ghost=null; emit('end',props.label);};
  return {dispose:()=>ghost?.dispose({animate:false})};
}
