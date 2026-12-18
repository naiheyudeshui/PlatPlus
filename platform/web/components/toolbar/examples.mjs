import {createToolbar} from './index.mjs';
import {actionButton} from '../button/index.mjs';
import {mount as switcher} from '../mode-capsule/examples.mjs';
export function mount(root,options) {
  const {doc,slots,emit,example} = options;
  const action = (label,icon)=>actionButton(doc,{label,icon,run:()=>emit('action',label)});
  const controls = example && !Object.keys(slots).length ? {
    left:[action('返回','back')], center:[action('新增','plus'),action('编辑','edit'),action('查找','search')],
    right:[switcher(root,{...options,props:{active:'graph'}}).element]
  } : slots;
  root.append(createToolbar(doc,controls));
}
