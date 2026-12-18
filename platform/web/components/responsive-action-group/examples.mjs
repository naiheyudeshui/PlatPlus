import {createResponsiveActionGroup} from '../responsiveActionGroup.mjs';
import {createToolbar} from '../toolbar/index.mjs';
import {actionButton} from '../button/index.mjs';

export function mount(root,{doc,props,emit}) {
  const frame = doc.createElement('div');
  frame.style.container = 'wb-tree-tools / inline-size';
  const message = doc.createElement('p');
  message.setAttribute('role','status');
  message.textContent = '试试调整预览宽度，再执行同一个操作。';
  const actions = [['copy','复制','copy'],['edit','编辑','edit'],['export','导出','export']]
    .map(([id,label,icon])=>({id,label,button:actionButton(doc,{label,icon,run(){
      message.textContent = '已选择「' + label + '」。示例仅记录操作。';
      emit('action',id);
    }})}));
  const group = createResponsiveActionGroup({document:doc,label:props.label,
    trigger:actionButton(doc,{label:props.label,icon:'settings'}),actions,
    onError:error=>{message.textContent = error.message;}});
  frame.append(createToolbar(doc,{center:[group.element]}));
  root.append(frame,message);
  return group;
}
