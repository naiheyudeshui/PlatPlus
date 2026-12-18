import {renderObjectGrid} from '../tableSurface.mjs';
import {choices} from '../exampleData.mjs';
export function mount(root,{items=choices,emit}) {
  const filters = {};
  function draw(){
    renderObjectGrid(root,{object:{name:'项目'},filters,editLocked:true,
      result:{columns:['标题','位置'],rows:items.map(row=>({标题:row.label,位置:row.description}))},
      onSelectRow:row=>emit('select',row),onFilter:(key,value)=>{
        if(value) filters[key]=value; else delete filters[key];
        emit('filter',filters); draw();
      },onClearFilters:()=>{for(const k in filters) delete filters[k];draw();}});
    for (const control of root.querySelectorAll('.wb-grid-add,.wb-grid-lock')) control.hidden = true;
  }
  draw();
}
