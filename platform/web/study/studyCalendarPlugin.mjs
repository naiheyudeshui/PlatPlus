import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { createUiIcon } from '/platform/web/icons.mjs';
import { chooseWorkbenchAction } from '/platform/web/components/actionMenu.mjs?v=20261130-feedback1';
import { createCalendar,calendarDay,calendarTime,localTime,snapMinute } from './studyCalendar.mjs?v=20261204-date83';
import { applyCategorySurface } from './studyTaskFacets.mjs?v=20261201-calendar-colors';
import { createStatusFeedback } from './studyUiFeedback.mjs';
import { TASKS_PATH,TASK_CHANGED,taskCommand,notifyTasks } from './studyTaskContracts.mjs?v=20261201-task-ui';
import { openTaskEditor } from './studyTaskEditor.mjs?v=20261201-task-ui';

const views=[['day','日'],['week','周'],['month','月']];
const calendarIcons={
  date:['M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Z','M7 2v4m10-4v4M3 9h18'],
  today:['M12 3v3m0 12v3M3 12h3m12 0h3','M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z','M12 10v4m-2-2h4'],
  day:['M5 3h14a2 2 0 0 1 2 2v16H3V5a2 2 0 0 1 2-2Z','M3 8h18m-11 5 2-1v6m-2 0h4'],
  week:['M3 4h18v16H3zM3 8h18M8 8v12m4-12v12m4-12v12'],
  month:['M3 4h18v16H3zM3 8h18m-18 4h18m-18 4h18M9 8v12m6-12v12'],
};
function calendarIcon(doc,name){
  const icon=createUiIcon(doc,'table');
  icon.dataset.uiIcon='calendar-'+name;
  icon.replaceChildren(...calendarIcons[name].map(shape=>{
    const path=doc.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',shape);return path;
  }));
  return icon;
}
const step=5;
const bufferDays=7;
function addDays(day, count) {
  const date=localTime(day);
  date.setDate(date.getDate()+count);
  return calendarDay(date);
}
function addMonths(day, count) {
  const date=localTime(day);
  date.setMonth(date.getMonth()+count,1);
  return calendarDay(date);
}

export function calendarRange(anchor,view){
  const date=localTime(anchor);let count=1;
  if(view==='week'){date.setDate(date.getDate()-(date.getDay()+6)%7);count=7;}
  if(view==='month'){
    date.setDate(1);date.setDate(1-(date.getDay()+6)%7);
    const last=localTime(anchor);last.setMonth(last.getMonth()+1,0);const span=Math.round((Date.UTC(last.getFullYear(),last.getMonth(),last.getDate())-Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()))/86400000)+1;
    count=Math.ceil(span/7)*7;
  }
  const days=[];for(let i=0;i<count;i++){days.push(calendarDay(date));date.setDate(date.getDate()+1);}return days;
}
export function taskTimeEvents(items){
  return items.flatMap(item=>{
    if(item.all_day||!item.start_at?.includes('T')||!item.duration_min)return [];
    const end=localTime(item.start_at);end.setMinutes(end.getMinutes()+item.duration_min);
    return [{id:`${item.id}|${item.occurrence_key||''}`,title:item.title,start:item.start_at,end:calendarTime(end),item,
      readOnly:!['needs_action','in_progress'].includes(item.status)||Boolean(item.rrule||item.recurring)}];
  });
}
// The calendar preloads days on both sides for scrolling. Suggestions should
// only cover dates actually shown, including timed blocks carried into today.
export function currentCalendarItems(items, anchor, view) {
  const days = calendarRange(anchor, view);
  const first = view === 'month' ? days[0] : anchor;
  const last = view === 'month' ? days.at(-1) : addDays(first, days.length - 1);
  return items.filter(item => {
    const day = item.start_at?.slice(0,10);
    if (!day || day > last) return false;
    if (day >= first) return true;
    if (view === 'month' || item.all_day || !item.duration_min || !item.start_at.includes('T')) return false;
    const end = localTime(item.start_at);
    end.setMinutes(end.getMinutes() + item.duration_min);
    return end > localTime(first);
  });
}
export function calendarPlacement(item,position){
  if(!['needs_action','in_progress'].includes(item.status)||item.rrule||item.recurring)throw new Error('已结束或重复任务请通过编辑器安排');
  if(position.allDay){
    const start=item.start_at?.includes('T')?position.day+'T'+item.start_at.slice(11):position.day;
    return {start_at:start,all_day:Number(!start.includes('T')),...(!start.includes('T')?{plan_end:null}:{} )};
  }
  const date=localTime(position.day);date.setMinutes(position.minute);
  return {start_at:calendarTime(date),all_day:0,duration_min:item.duration_min||item.est_min||30};
}

export async function renderCalendarPanel(panel,{api,postApi,instanceId='default',transferBus,slot,interactions,openTasks,now=()=>new Date()}={}){
  const doc=panel.ownerDocument,win=doc.defaultView;
  const make=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;if(tag==='button')n.type='button';return n;};
  const button=(label,fn)=>{const b=make('button',label);b.addEventListener('click',fn);return b;};
  const storage=`study-calendar:${instanceId}`;
  let selectedDay=calendarDay(now()),anchor=selectedDay,view='day',timeScale=1,overlapPositions={};
  try {
    const saved=JSON.parse(win.localStorage.getItem(storage)||'{}');
    if(saved.overlapPositions&&typeof saved.overlapPositions==='object'&&!Array.isArray(saved.overlapPositions))overlapPositions=Object.fromEntries(Object.entries(saved.overlapPositions).filter(([,value])=>Number.isFinite(value)));
    if(Number.isFinite(saved.timeScale))timeScale=Math.max(.02,saved.timeScale);
    const restoredView=saved.view==='five'?'week':saved.view;
    if(saved.anchor)localTime(saved.anchor);
    if(saved.selectedDay)localTime(saved.selectedDay);
    if(views.some(([mode])=>mode===restoredView))view=restoredView;
    selectedDay=saved.selectedDay||saved.anchor||selectedDay;
    anchor=saved.selectedDay&&saved.anchor&&saved.view!=='five'
      ? saved.anchor : view==='week'?calendarRange(selectedDay,'week')[0]:selectedDay;
  } catch {}
  let calendar=null,editor=null,menu=null,categories=[],position=null,scrollTop=480;
  let disposed=false,busy=false,token=0,draft=null,refreshQueued=false,monthTimer,monthObserver;
  let focusedTask=null, visibleEvents=[];
  const timeUndo=[];
  let focusNow=selectedDay===calendarDay(now());
  panel.classList.add('study-calendar-panel');panel.dataset.helpPage='calendar';
  const toolbar=make('header',null,'study-calendar-toolbar wb-plan-header-bar');
  const title=make('h3'),tools=make('div',null,'study-calendar-tools');
  const date=make('input');date.type='date';date.value=selectedDay;date.setAttribute('aria-label','日历日期');
  const dateControl=make('label',null,'study-calendar-date-control');
  dateControl.title='跳到日期';dateControl.append(calendarIcon(doc,'date'),date);
  const today=button(null,()=>navigate(calendarDay(now()),view,true));
  today.title='今天';today.setAttribute('aria-label','今天');today.append(calendarIcon(doc,'today'));
  const picker=make('div',null,'wb-workspace-mode-capsule study-calendar-view-picker');
  picker.setAttribute('role','group');picker.setAttribute('aria-label','日历视图');
  for(const [mode,label] of views){
    const control=button(null,()=>{if(view!==mode)navigate(selectedDay,mode);});
    control.dataset.calendarView=mode;
    control.title=label+'视图';
    control.append(calendarIcon(doc,mode),make('span',label));
    picker.append(control);
  }
  const tasks=button(null,()=>Promise.resolve().then(()=>openTasks?.()).catch(error=>message(error.message,true)));
  tasks.setAttribute('aria-label','打开任务');tasks.title='打开任务';tasks.append(createUiIcon(doc,'review'));
  tasks.disabled=!openTasks;
  const searchToggle=button(null,()=>toggleSearch(searchBox.hidden));
  searchToggle.title='搜索日程';searchToggle.setAttribute('aria-label','搜索日程');
  searchToggle.setAttribute('aria-expanded','false');searchToggle.append(createUiIcon(doc,'search'));
  tools.append(dateControl,today,tasks,searchToggle);toolbar.append(title,tools);
  const searchBox=make('section',null,'study-calendar-search');searchBox.hidden=true;
  const searchForm=make('form'),searchInput=make('input');
  searchInput.type='search';searchInput.maxLength=200;searchInput.placeholder='搜索日程';
  searchInput.setAttribute('aria-label','搜索日程名称');
  const searchSubmit=button(null,()=>{});searchSubmit.type='submit';searchSubmit.setAttribute('aria-label','查找日程');
  searchSubmit.append(createUiIcon(doc,'search'));searchForm.append(searchInput,searchSubmit);
  searchBox.append(searchForm);
  const draftBox=make('div',null,'study-calendar-draft'),content=make('section',null,'study-calendar-content'),status=make('p',null,'study-calendar-feedback');status.setAttribute('role','status');
  panel.replaceChildren(toolbar,searchBox,draftBox,content,status,picker);
  const feedback=createStatusFeedback(status);
  feedback.show('');
  const message=(text,error=false,transient=false)=>feedback.show(text,{error,transient});
  function toggleSearch(open){
    searchBox.hidden=!open;searchToggle.setAttribute('aria-expanded',String(open));
    searchToggle.replaceChildren(createUiIcon(doc,open?'close':'search'));
    if(open)searchInput.focus();else eventSearch.close();
  }
  const eventSearch = bindSearchBox({
    input: searchInput, debounceMs: 160, empty: '没有匹配的日程', limit: 100,
    onEscape() { toggleSearch(false); searchToggle.focus(); },
    async getOptions(query) {
      const items = query
        ? (await api(TASKS_PATH + '?' + new URLSearchParams({search:query,include_closed:'1',limit:'100'}))).items
        : currentCalendarItems(visibleEvents, anchor, view);
      return items.map(item => ({id:item.id, label:item.title, disabled:!item.start_at, event:item,
        description:item.start_at?.replace('T',' ') || '未安排'}));
    },
    onSelect({event:item}) {
      const day = item.start_at.slice(0,10);
      focusedTask=item.id; focusNow=false;
      if (item.start_at.includes('T')) { const at=localTime(item.start_at); scrollTop=Math.max(0,at.getHours()*60+at.getMinutes()-90); }
      toggleSearch(false);
      void navigate(day);
    },
  });
  searchForm.addEventListener('submit',event=>{
    event.preventDefault();
    if (doc.activeElement === searchInput) eventSearch.open();
    else searchInput.focus();
  });
  const saveState=()=>{
    date.value=selectedDay;
    title.textContent=selectedDay.slice(0,7).replace('-',' 年 ')+' 月';
    for (const control of picker.children) control.setAttribute('aria-pressed',String(control.dataset.calendarView===view));
    try{win.localStorage.setItem(storage,JSON.stringify({anchor,selectedDay,view,timeScale,overlapPositions}));}catch{}
  };
  function navigate(day, mode=view, jumpToClock=false) {
    selectedDay=day;
    anchor=mode==='week'?calendarRange(day,'week')[0]:day;
    view=mode;
    focusNow=jumpToClock;
    saveState();
    return load();
  }
  const idOf=item=>item.id||item.item_id;
  const getLatest=async id=>{const result=await api(`${TASKS_PATH}?id=${encodeURIComponent(id)}&include_closed=1`);const item=result.items[0];if(!item)throw new Error('任务不存在或已归档');return item;};
  async function save(item,values,{retainDraft=false,success=retainDraft?'已保存计划':'已保存任务'}={}){
    if(busy||disposed)throw new Error('正在保存或窗格已关闭');busy=true;message('正在保存计划…');
    try{const result=await postApi(TASKS_PATH,taskCommand('task.update',item,{values}));draft=null;notifyTasks(doc,{source:`calendar:${instanceId}`});await load();message(success,false,true);return result.item;}
    catch(error){
      if(retainDraft){draft={item,values};showDraft();}
      message(error.status===409&&retainDraft?'任务已更新，时间草稿已保留':error.message,true);
      throw error;
    }
    finally{busy=false;}
  }
  function showDraft(){draftBox.replaceChildren();if(!draft)return;draftBox.append(make('span',`未保存：${draft.item.title}`),button('核对后重新应用',()=>{const retained=draft;void getLatest(idOf(retained.item)).then(latest=>save(latest,retained.values,{retainDraft:true})).catch(e=>message(e.message,true));}),button('放弃',()=>{draft=null;showDraft();}));}
  async function showSettings(item, trigger) {
    if (disposed||busy) return;
    menu?.abort();
    const session=new win.AbortController();
    menu=session;
    const recurring=Boolean(item.rrule||item.recurring);
    const choice=await chooseWorkbenchAction({
      document:doc, anchor:trigger, signal:session.signal,
      items:[{id:'edit',label:'编辑任务',icon:createUiIcon(doc,'edit')},
        {id:'unschedule',label:recurring?'重复任务请调整系列规则':'移出日历',disabled:recurring,icon:createUiIcon(doc,'close')}],
    });
    if (menu!==session||!choice||disposed) return;
    const current=await getLatest(idOf(item));
    if (menu!==session||disposed) return;
    if (choice==='unschedule') {
      if (current.rrule) throw new Error('重复任务请调整系列规则');
      await save(current,{start_at:null,plan_end:null},{success:'已移出日历，任务仍在任务列表'});
    } else {
      editor?.close();
      editor=openTaskEditor(doc,{item:current,categories,onClose:()=>{editor=null;},onSave:values=>save(current,values)});
    }
  }

  function settingsButton(item, label, iconOnly=false) {
    const control=button(iconOnly?null:label,()=>void showSettings(item,control).catch(error=>message(error.message,true)));
    control.setAttribute('aria-label',iconOnly?`任务设置：${item.title}`:label);
    if(iconOnly) control.append(createUiIcon(doc,'settings'));
    control.title=iconOnly?'任务设置':label;
    if(!iconOnly){
      control.classList.add('study-calendar-task-chip');
      applyCategorySurface(control,categories.find(category=>category.id===item.category_id));
    }
    return control;
  }
  function allowDateDrop(node,day) {
    node.dataset.interactionDay=day;
    node.addEventListener('dragover',event=>{event.preventDefault();position={day,allDay:true};});
    node.addEventListener('dragleave',event=>{
      if(position?.day===day&&!node.contains(event.relatedTarget))position=null;
    });
  }
  function allDayRow(day,items) {
    const lane=make('div',null,'study-calendar-all-day-cell');
    lane.setAttribute('aria-label',`${day} 全天`);
    allowDateDrop(lane,day);
    const dayItems=items.filter(item=>(item.all_day||!item.duration_min)&&item.start_at?.slice(0,10)===day);
    if (!dayItems.length) lane.append(make('span','全天'));
    for(const item of dayItems) lane.append(settingsButton(item,`${item.all_day?'':item.start_at.slice(11)+' '}${item.title}`));
    return lane;
  }
  function clearContent() {
    if(calendar){scrollTop=calendar.scrollTop;calendar.dispose();calendar=null;}
    win.clearTimeout(monthTimer);monthObserver?.disconnect();monthObserver=null;
    position=null;content.replaceChildren();showDraft();
  }
  function paintMonths(months) {
    const renderedToken=token;
    const pager=make('div',null,'study-calendar-months');
    const today=calendarDay(now());
    pager.tabIndex=0;pager.setAttribute('aria-label','月份，左右滚动切换');
    for (const {month,days,items} of months) {
      const page=make('div',null,'study-calendar-month-page');
      page.append(make('h3',month.slice(0,7).replace('-',' 年 ')+' 月'));
      const grid=make('div',null,'study-calendar-month');
      for(const name of ['一','二','三','四','五','六','日']) grid.append(make('span',name,'study-calendar-weekday'));
      for (const day of days) {
        const cell=make('section',null,'study-calendar-month-day');
        cell.dataset.day=day;cell.classList.toggle('is-other-month',day.slice(0,7)!==month.slice(0,7));
        const label=button(String(Number(day.slice(-2))),()=>navigate(day,'day'));
        label.setAttribute('aria-label',day);
        if(day===today) label.setAttribute('aria-current','date');
        cell.append(label);allowDateDrop(cell,day);
        const matches=items.filter(item=>item.start_at?.slice(0,10)===day);
        for(const item of matches.slice(0,3)){
          const control=settingsButton(item,item.title);
          control.classList.toggle('is-search-target',item.id===focusedTask);cell.append(control);
        }
        if(matches.length>3) cell.append(button(`+${matches.length-3}`,()=>navigate(day,'day')));
        grid.append(cell);
      }
      page.append(grid);pager.append(page);
    }
    content.append(pager);
    const center=()=>{pager.scrollLeft=pager.clientWidth;};
    center();
    if(win.ResizeObserver) {monthObserver=new win.ResizeObserver(center);monthObserver.observe(pager);}
    pager.addEventListener('scroll',()=>{
      win.clearTimeout(monthTimer);
      monthTimer=win.setTimeout(()=>{
        if(disposed||busy||token!==renderedToken||!pager.isConnected||!pager.clientWidth) return;
        const index=Math.round(pager.scrollLeft/pager.clientWidth);
        if(index!==1&&months[index])navigate(months[index].month,'month');
      },150);
    },{passive:true});
    pager.addEventListener('keydown',event=>{
      if(event.target!==pager||!['ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();navigate(months[event.key==='ArrowLeft'?0:2].month,'month');
    });
  }
  function paintTimeline(days, visibleDays, items) {
    const renderedToken=token;
    calendar=createCalendar(content,{days,visibleDays,events:taskTimeEvents(items),step,showNow:true,now,fixedTimeAxis:true,pixelsPerMinute:timeScale,onScaleChange:value=>{timeScale=value;saveState();},overlapPositions,onLaneChange:positions=>{overlapPositions=positions;saveState();},
      decorateEvent:(card,event)=>applyCategorySurface(card,categories.find(category=>category.id===event.item.category_id)),
      dayHeader:day=>allDayRow(day,items),
      eventSettings:event=>{
        const control=settingsButton(event.item,event.title,true);control.className='study-calendar-event-settings';return control;
      },
      onDragPosition:transferBus?target=>{position=target;}:null,
      onVisibleDay:day=>{
        if (token!==renderedToken||day===anchor) return;
        anchor=day;selectedDay=day;saveState();
        const index=days.indexOf(day);
        if (!busy&&(index<=1||index>=days.length-visibleDays-1))void load();
      },
      onChange:async(event,context)=>{
        const values=context.mode==='move'?{start_at:event.start}:context.mode==='resize_start'?{start_at:event.start,plan_end:event.end}:{plan_end:event.end};
        const accepted=await save(event.item,values,{retainDraft:true});
        timeUndo.push({id:idOf(event.item),before:{start_at:event.item.start_at,plan_end:event.item.plan_end,duration_min:event.item.duration_min},after:accepted||{start_at:event.start,duration_min:(localTime(event.end)-localTime(event.start))/60000}});
        if(timeUndo.length>30)timeUndo.shift();
        panel.tabIndex=-1;panel.focus({preventScroll:true});
      }});
    calendar.scrollToDay(anchor);
    calendar.scrollTop=scrollTop;
    if(focusNow) {
      const clock=now(),today=calendarDay(clock);
      if(calendar.revealDay(today)) {anchor=today;saveState();}
      calendar.scrollToMinute(clock.getHours()*60+clock.getMinutes());
      focusNow=false;
    }
    for(const block of content.querySelectorAll('[data-event-id]')){
      if(block.dataset.eventId.startsWith(focusedTask+'|'))block.classList.add('is-search-target');
    }
  }
  const fetchDays=days=>api(`${TASKS_PATH}?from=${addDays(days[0],-7)}&to=${days.at(-1)}&calendar=1&include_closed=1&limit=200`);
  async function load(){
    const revision=++token;
    try{
      if (view==='month') {
        const months=await Promise.all([-1,0,1].map(async offset=>{
          const month=addMonths(anchor,offset),days=calendarRange(month,'month'),result=await fetchDays(days);
          return {month,days,items:result.calendar_items||result.items,categories:result.categories};
        }));
        if(disposed||revision!==token)return;
        categories=months[1].categories||[];visibleEvents=months[1].items;
        clearContent();paintMonths(months);
      } else {
        const visibleDays=calendarRange(anchor,view).length;
        const days=Array.from({length:visibleDays+2*bufferDays},(_,index)=>addDays(anchor,index-bufferDays));
        const result=await fetchDays(days);
        if(disposed||revision!==token)return;
        categories=result.categories||[];visibleEvents=result.calendar_items||result.items;
        clearContent();paintTimeline(days,visibleDays,result.calendar_items||result.items);
      }
    }catch(error){if(!disposed&&revision===token)message(error.message,true);}
  }
  const unregister=transferBus?.register(`study.calendar::${instanceId}`,{offers:[{type:'workbench.row/ref'}],accepts:[{type:'workbench.row/ref'}]}, {'workbench.row/ref':async payload=>{
    const target=position;position=null;if(payload?.name!=='study_schedule_item'||!target)throw new Error('请将任务拖到日历具体时间或日期');
    try{const item=await getLatest(payload.row?.id);await save(item,calendarPlacement(item,target),{retainDraft:true});}
    catch(error){message(error.message,true);throw error;}
  }});
  const onChange=event=>{if(event.detail?.source!==`calendar:${instanceId}`&&!busy&&!refreshQueued){refreshQueued=true;queueMicrotask(()=>{refreshQueued=false;if(!disposed)void load();});}};doc.addEventListener(TASK_CHANGED,onChange);doc.addEventListener('study:schedule-changed',onChange);
  const undoTime=async event=>{
    if(!(event.ctrlKey||event.metaKey)||event.shiftKey||event.altKey||event.key.toLowerCase()!=='z'||!panel.contains(doc.activeElement)||event.target.closest?.('input,textarea,select,[contenteditable]'))return;
    if(calendar?.isBusy()||busy||!timeUndo.length)return;
    event.preventDefault();event.stopPropagation();
    const entry=timeUndo.at(-1);
    busy=true;
    let latest;
    try{
      latest=await getLatest(entry.id);
      if(latest.start_at!==entry.after.start_at||latest.duration_min!==entry.after.duration_min||('plan_end' in entry.after&&latest.plan_end!==entry.after.plan_end))throw new Error('任务时间已在其他地方更新，未覆盖；请先核对当前时间');
    }catch(error){message(error.message,true);busy=false;return;}
    busy=false;
    try{await save(latest,entry.before,{success:'已撤销时间调整'});timeUndo.pop();
      const prior=timeUndo.at(-1);
      if(prior?.id===entry.id)prior.after={...entry.before};
      panel.focus({preventScroll:true});
    }catch{}
  };
  doc.addEventListener('keydown',undoTime);
  date.addEventListener('change',()=>{if(date.value)navigate(date.value);});
  // The whole calendar is the time slot; the day and minute come from the pointer position.
  if(slot) panel.dataset.ppModule='timeGrid';
  const releaseSlot=slot?.('timeGrid',event=>{
    const dateCell=event.target.closest?.('[data-interaction-day]');
    if(dateCell) return {day:dateCell.dataset.interactionDay,minute:0,allDay:true};
    const body=event.target.closest?.('.study-calendar-day-body');
    if(!body) return null;
    const rect=body.getBoundingClientRect();
    if(!rect.height||event.clientY<rect.top||event.clientY>rect.bottom) return null;
    return {day:body.dataset.day,minute:snapMinute((event.clientY-rect.top)*1440/rect.height,step),allDay:false};
  });
  const releaseSchedule=interactions?.handle('task.schedule',async ({item,before})=>{
    timeUndo.push({id:item.id,before,after:item});
    if(timeUndo.length>30)timeUndo.shift();
    notifyTasks(doc,{source:`calendar:${instanceId}`});
    await load();message('已保存计划',false,true);
  });
  panel.refresh=()=>load();panel.refreshContext=()=>{};panel.updatePresentation=()=>{};
  panel.dispose=()=>{disposed=true;token++;eventSearch.dispose();feedback.dispose();editor?.close();menu?.abort();clearContent();unregister?.();releaseSlot?.();releaseSchedule?.();doc.removeEventListener('keydown',undoTime);doc.removeEventListener(TASK_CHANGED,onChange);doc.removeEventListener('study:schedule-changed',onChange);};
  saveState();
  await load();
}
