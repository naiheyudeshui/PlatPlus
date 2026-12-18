import {createLibrary} from './index.mjs';
import {choices} from '../exampleData.mjs';
import {actionButton} from '../button/index.mjs';
export function mount(root,{doc,props,items=choices,emit}) {
  const area = doc.createElement('section');
  area.className = 'study-tree-workspace';
  root.append(area);
  const library = createLibrary(area,{title:props.title,storageKey:null,
    actions:[actionButton(doc,{label:'新建',icon:'plus',run:()=>emit('create')})],
    buttons:row=>[actionButton(doc,{label:'导出',icon:'export',run:()=>emit('export',row.id)})],
    onOpen:id=>emit('open',id)});
  library.update(items.map(item=>({id:item.id,name:item.label})));
  return library;
}
