import { TASK_QUADRANTS, TASK_QUADRANT_ORDER, taskQuadrant } from './studyTaskContracts.mjs?v=20261201-task-ui';

function createQuadrantPicker(document, initial) {
  const board = document.createElement('div');
  board.className = 'study-task-quadrant-picker';
  board.setAttribute('role', 'group');
  board.setAttribute('aria-label', '重要性与优先级');
  const dot = document.createElement('span');
  dot.className = 'study-task-quadrant-dot';
  dot.setAttribute('aria-hidden', 'true');
  let chosen = initial, drag = null;
  function paint(preview = chosen) {
    for (const button of board.children) {
      button.setAttribute('aria-pressed', String(button.dataset.taskQuadrant === chosen));
      if (button.dataset.taskQuadrant === preview) button.append(dot);
    }
  }
  for (const key of TASK_QUADRANT_ORDER) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.taskQuadrant = key;
    button.textContent = TASK_QUADRANTS[key];
    button.addEventListener('click', () => { chosen = key; paint(); });
    board.append(button);
  }
  const atPoint = event => {
    const target = document.elementFromPoint?.(event.clientX, event.clientY)?.closest('[data-task-quadrant]');
    return board.contains(target) ? target.dataset.taskQuadrant : null;
  };
  board.addEventListener('pointerdown', event => {
    if (event.target !== dot || event.button !== 0 || drag !== null) return;
    event.preventDefault();
    drag = event.pointerId;
    board.setPointerCapture?.(drag);
  });
  board.addEventListener('pointermove', event => {
    if (event.pointerId === drag) paint(atPoint(event) || chosen);
  });
  const finish = event => {
    if (event.pointerId !== drag) return;
    if (event.type === 'pointerup') chosen = atPoint(event) || chosen;
    drag = null;
    paint();
  };
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) board.addEventListener(event, finish);
  paint();
  return { board, get value() { return chosen; } };
}

export function openTaskEditor(document, { item=null, initialValues={}, parentId=null, categories=[], onSave, onClose=()=>{} } = {}) {
  const dialog=document.createElement('dialog'); dialog.className='study-task-editor study-task-edit-dialog';
  dialog.dataset.helpPlugin='study.schedule';dialog.dataset.helpPage='edit';
  const form=document.createElement('form'), fields={};
  const heading=document.createElement('h3');heading.textContent=item?'编辑任务':parentId?'新增子任务':'新增任务';
  dialog.setAttribute('aria-label',heading.textContent);
  const columns=document.createElement('div');columns.className='study-task-editor-columns';
  const details=document.createElement('section'), plan=document.createElement('section');
  details.className='study-task-editor-fields';plan.className='study-task-editor-fields study-task-editor-plan';
  columns.append(details,plan);form.append(heading,columns);
  const add=(section,name,label,type,value)=>{
    const row=document.createElement('label'), text=document.createElement('span');text.textContent=label;
    const input=document.createElement(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;
    input.setAttribute('aria-label',label);input.value=value??'';
    row.append(text,input);section.append(row);fields[name]=input;return input;
  };
  add(details,'title','标题','text',item?.title ?? initialValues.title).maxLength=200;fields.title.required=true;
  add(details,'note','说明与完成标准','textarea',item?.note).maxLength=4000;
  const category=document.createElement('select');category.setAttribute('aria-label','类别');
  for(const entry of [{id:'',name:'未分类'},...categories.filter(c=>c.status==='active'||c.id===item?.category_id)]){
    const option=document.createElement('option');option.value=entry.id;option.textContent=entry.name;category.append(option);
  }
  category.value=item?.category_id||'';const categoryLabel=document.createElement('label');categoryLabel.append('类别',category);details.append(categoryLabel);
  const initial = taskQuadrant(item);
  const quadrant = createQuadrantPicker(document, initial);
  details.append(quadrant.board);

  const modes=document.createElement('div');modes.className='wb-workspace-mode-capsule study-task-time-mode';
  modes.setAttribute('role','group');modes.setAttribute('aria-label','安排方式');
  plan.append(modes);
  let allDay=Boolean(item?.all_day??true);
  const start=add(plan,'start_at','预计开始',allDay?'date':'datetime-local',item?.start_at);
  const duration=add(plan,'duration_min','预计用时（分钟）','number',item?.duration_min);duration.min=1;duration.max=10080;
  const end=add(plan,'plan_end','预计结束','datetime-local',item?.plan_end);
  const deadline=add(plan,'due_at','截止日期','date',item?.due_at?.slice(0,10));
  let deadlineEdited=false;deadline.addEventListener('change',()=>{deadlineEdited=true;});
  let startClock = item?.start_at?.split('T')[1] || '09:00';
  function timing() {
    const value=start.value;
    if (value.includes('T')) startClock = value.split('T')[1];
    start.type=allDay?'date':'datetime-local';
    start.value=allDay?value.slice(0,10):value.length===10?`${value}T${startClock}`:value;
    end.disabled=allDay;end.parentElement.hidden=allDay;
    for (const button of modes.children) button.setAttribute('aria-pressed',String((button.dataset.timeMode==='day')===allDay));
  }
  for (const [mode,label] of [['day','全天'],['timed','定时']]) {
    const button=document.createElement('button');button.type='button';button.dataset.timeMode=mode;button.textContent=label;
    button.addEventListener('click',()=>{allDay=mode==='day';timing();projectEnd();});
    modes.append(button);
  }
  timing();
  const projectEnd=()=>{if(start.value.includes('T')&&duration.value){const d=new Date(start.value);d.setMinutes(d.getMinutes()+Number(duration.value));const pad=v=>String(v).padStart(2,'0');end.value=`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;}};
  start.addEventListener('change',projectEnd);duration.addEventListener('input',projectEnd);
  end.addEventListener('change',()=>{if(end.value&&start.value.includes('T'))duration.value=String(Math.round((new Date(end.value)-new Date(start.value))/60000));});
  if(item?.start_at){const clear=document.createElement('button');clear.type='button';clear.textContent='取消时间安排';clear.onclick=()=>{start.value='';end.value='';};plan.append(clear);}
  const status=document.createElement('p');status.setAttribute('role','status');
  const actions=document.createElement('footer'),save=document.createElement('button'),cancel=document.createElement('button');
  save.type='submit';save.className='primary';save.textContent='保存';cancel.type='button';cancel.textContent='取消';actions.append(cancel,save);form.append(status,actions);dialog.append(form);document.body.append(dialog);
  let closed=false;
  const close=()=>{if(closed)return;closed=true;dialog.close?.();dialog.remove();onClose();};
  cancel.onclick=close;dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();save.disabled=true;status.textContent='';
    try {
      const values={title:fields.title.value.trim(),note:fields.note.value,all_day:Number(allDay),start_at:start.value||null,duration_min:duration.value?Number(duration.value):null,plan_end:allDay?null:end.value||null,category_id:category.value||null};
      if(!item||deadlineEdited)values.due_at=deadline.value||null;
      for (const [index, axis] of ['importance','priority'].entries()) {
        if (!item || quadrant.value[index] !== initial[index]) values[axis]=Number(quadrant.value[index]);
      }
      const changes=item?Object.fromEntries(Object.entries(values).filter(([key,value])=>value!==(item[key]??null))):values;
      if(Object.keys(changes).length)await onSave(changes,{parentId});close();
    }catch(error){status.textContent=error.message;save.disabled=false;}
  });
  dialog.showModal?.();fields.title.focus();return {close};
}
