import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { createTreeWorkspace } from '/platform/web/treeWorkspace.mjs?v=20261127-rel3';
import { createTransferEnvelope,serializeTransfer } from '/platform/web/transferBus.mjs?v=20261026-gesture';
import { beginTransferDrag } from '/platform/web/dragGesture.mjs?v=20261026-gesture3';
import { renderMarkdown } from './studyMarkdown.mjs?v=20261127-rel3';
import { createUiIcon } from '/platform/web/icons.mjs?v=20261201-task-ui';
import { createExpandableToolbar } from '/platform/web/components/expandableToolbar.mjs?v=20261118-card-actions2';
import { TASKS_PATH,TASK_CHANGED,TASK_STATES,TASK_QUADRANTS,TASK_QUADRANT_ORDER,taskCommand,taskQuadrant,notifyTasks } from './studyTaskContracts.mjs?v=20261201-task-ui';
import { openTaskEditor } from './studyTaskEditor.mjs?v=20261201-task-ui';
import { installTaskDrag } from './studyTaskDrag.mjs?v=20261204-radial89';
import { calendarDay,localTime } from './studyCalendar.mjs?v=20261203-drag77';
import { createSortableList } from '/platform/web/components/sortableList.mjs?v=20261201-sort-entry';
import { createFacetMark,createFacetRow,openDictionaryEditor,applyCategorySurface } from './studyTaskFacets.mjs?v=20261201-calendar-colors';

const TIME_LABELS = { today: '今天', week: '本周', overdue: '逾期', unscheduled: '未安排' };
const GROUP_LABELS = {status:'基础',time:'时间',category:'类别',tag:'标签',quadrant:'四象限'};
const quadrantMarks = {
  '11':['Ⅰ','#ff5366'], '10':['Ⅱ','#ffb800'],
  '01':['Ⅲ','#4b6fff'], '00':['Ⅳ','#00c9a1'],
};

function timeGroup(item, today, tomorrow, weekStart, nextWeek) {
  const start = item.start_at?.slice(0, 10);
  const end = item.plan_end;
  const deadline = (item.due_at || end || start)?.slice(0, 10);
  if (deadline && deadline < today) return 'overdue';
  if (!start) return 'unscheduled';
  const overlaps = (from, until) => start < until && (end ? end > from + 'T00:00' : start >= from);
  if (overlaps(today, tomorrow)) return 'today';
  return overlaps(weekStart, nextWeek) ? 'week' : 'later';
}

export async function renderTaskWorkspace(panel,{api,postApi,instanceId='default',transferBus,interactions,taskId,showHelp}={}) {
  const doc=panel.ownerDocument,win=doc.defaultView;
  const make=(tag,text,cls)=>{const node=doc.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;if(tag==='button')node.type='button';return node;};
  const button=(label,action,cls='')=>{const node=make('button',label,cls);node.addEventListener('click',action);return node;};
  const iconButton = (icon, label, action, className = '', withLabel = false) => {
    const control = button(null, action || (() => {}), `study-task-icon ${className}`);
    control.title = label;
    control.setAttribute('aria-label', label);
    control.append(createUiIcon(doc, icon));
    if (withLabel) control.append(doc.createTextNode(label));
    return control;
  };
  const disclosures = [];
  const sorters=[];
  const releaseDisclosures = () => {disclosures.splice(0).forEach(disclosure => disclosure.dispose());sorters.splice(0).forEach(sorter=>sorter.dispose());};
  function disclosure(label, actions, persistent = false) {
    const trigger = iconButton('settings', label);
    const surface = createExpandableToolbar({ document: doc, trigger, content: actions, label, anchor: 'end', duration: 0 });
    surface.element.classList.add('study-task-settings');
    if (!persistent) disclosures.push(surface);
    actions.addEventListener('click', event => {
      if (event.target.closest('button')) surface.setExpanded(false, { animate: false });
    });
    return surface;
  }
  const key=`study-task-view:${instanceId}`;
  let filter={status:'needs_action'},view='list',facetOrders={};
  try{const saved=JSON.parse(win.localStorage.getItem(key)||'{}');if(saved.filter)filter=saved.filter;if(saved.facetOrders)facetOrders=saved.facetOrders;if(['list','tree','quadrants'].includes(saved.view))view=saved.view;}catch{}
  let data={items:[],categories:[],tags:[],counts:{}},disposed=false,token=0,busy=false,editor=null,dictionaryEditor=null,tree=null,selectedTask=null,selectedFacet=null,draft=null,refreshQueued=false;
  const collapsed=new Set();
  const dialogs=new Set();
  const showDialog=dialog=>{dialogs.add(dialog);doc.body.append(dialog);dialog.showModal?.();};
  const source=`task:${instanceId}`;
  panel.classList.add('study-task-workspace');panel.dataset.helpPage='tasks';
  const nav=make('nav',null,'study-task-nav wb-sidebar');nav.setAttribute('aria-label','任务栏目');
  const navBar=make('div',null,'study-task-drawer-bar'),navSections=make('div',null,'study-task-nav-sections');
  nav.append(navBar,navSections);
  const body=make('section',null,'study-task-body');
  const toolbar=make('header',null,'study-task-toolbar wb-plan-header-bar');
  const heading=make('h3','待完成');
  const navToggle=iconButton('sidebar-left','打开任务栏目',()=>setNavOpen(!panel.classList.contains('is-nav-open')),'study-task-nav-toggle');
  const isDrawer = () => win.getComputedStyle(panel).getPropertyValue('--study-task-drawer').trim()==='1';
  let drawer;
  let wideOpen=true;
  const setNavOpen = open => {
    if (navToggle.getAttribute('aria-expanded')===String(open)) return;
    const restoreFocus = navToggle === doc.activeElement || (!open && nav.contains(doc.activeElement));
    panel.classList.toggle('is-nav-open', open);
    nav.hidden = !open;
    navToggle.setAttribute('aria-expanded', String(open));
    navToggle.title = open ? '关闭任务栏目' : '打开任务栏目';
    navToggle.setAttribute('aria-label',navToggle.title);
    navBar.hidden = !open;
    if (open) navBar.append(navToggle);
    else titleBar.prepend(navToggle);
    if (!drawer) wideOpen=open;
    if (restoreFocus) navToggle.focus({preventScroll:true});
  };
  const entry = make('form',null,'study-task-entry');
  const quickTitle = make('input');
  quickTitle.placeholder='新增任务';quickTitle.setAttribute('aria-label','新增任务标题');quickTitle.maxLength=200;
  const search = make('input');
  search.type='search';search.placeholder='搜索任务';search.setAttribute('aria-label','搜索任务');search.maxLength=200;search.hidden=true;
  const searchToggle = iconButton('search','打开任务搜索',()=>showSearch(search.hidden));
  searchToggle.setAttribute('aria-expanded','false');
  const submit = iconButton('plus','新增任务');
  entry.append(quickTitle,search,submit);
  if(showHelp) entry.append(iconButton('help','新增任务帮助',()=>showHelp('task.create')));
  submit.type='submit';
  let searchQuery='';
  function showSearch(open) {
    quickTitle.hidden=open;search.hidden=!open;
    searchToggle.setAttribute('aria-expanded',String(open));
    searchToggle.setAttribute('aria-label',open?'关闭任务搜索':'打开任务搜索');
    searchToggle.title=searchToggle.getAttribute('aria-label');
    searchToggle.replaceChildren(createUiIcon(doc,open?'close':'search'));
    submit.setAttribute('aria-label',open?'查询任务':'新增任务');
    submit.title=submit.getAttribute('aria-label');
    submit.replaceChildren(createUiIcon(doc,open?'search':'plus'));
    if (open) search.focus();
    else {
      taskSearch.setValue('');
      if (searchQuery) { searchQuery='';void load(); }
      quickTitle.focus();
    }
  }
  entry.addEventListener('submit', event => {
    event.preventDefault();
    if (!search.hidden) {
      taskSearch.close();searchQuery=search.value.trim();void load();return;
    }
    const title=quickTitle.value.trim();
    if (!title) { edit();return; }
    const values={title};
    if (filter.category_id) values.category_id=filter.category_id;
    quiet(perform('task.create', null, { values }).then(result => {
      if (!result) return;
      quickTitle.value='';
      if (!itemById(result.item.id)) changeFilter({status:'needs_action'});
    }));
  });
  const taskSearch = bindSearchBox({
    input: search, fill: true, debounceMs: 160, onEscape: () => showSearch(false),
    async getOptions(query) {
      // Keep the current category, status, tag and archive restrictions.
      const items = query ? (await api(taskListPath(query, 20))).items : data.items;
      return items.map(item => ({
        id: item.id, label: item.title,
        description: [filterName(), item.start_at?.replace('T',' '), item.id].filter(Boolean).join(' · '),
      }));
    },
    onSelect(item) { searchQuery = item.label; void load(); },
  });
  search.addEventListener('search',()=>{if(!search.value && searchQuery){searchQuery='';void load();}});
  const viewSelect=make('select');viewSelect.setAttribute('aria-label','任务视图');
  for(const [value,label]of [['list','任务列表'],['tree','分解树'],['quadrants','四象限']]){const o=make('option',label);o.value=value;viewSelect.append(o);}viewSelect.value=view;
  const includeClosed=make('input');includeClosed.type='checkbox';includeClosed.setAttribute('aria-label','包含完成和取消');
  const closedLabel=make('label','包含完成和取消');closedLabel.prepend(includeClosed);
  const toolbarOptions=make('div',null,'study-task-settings-actions');
  const viewLabel=make('label','视图');viewLabel.append(viewSelect);
  toolbarOptions.append(viewLabel,closedLabel);
  const toolbarSettings=disclosure('任务视图设置',toolbarOptions,true);
  const titleBar=make('div',null,'study-task-toolbar-title');
  const tools=make('div',null,'study-task-toolbar-tools wb-plan-header-tools');
  tools.append(searchToggle,toolbarSettings.element);titleBar.append(heading,tools);
  toolbar.append(titleBar,entry);
  const content=make('section',null,'study-task-content'),status=make('div',null,'study-task-status');status.setAttribute('role','status');
  content.dataset.taskListDrop='';
  const rootDrop=make('div','移到顶层','study-task-root-drop');
  rootDrop.dataset.taskRootDrop='';
  body.append(toolbar,rootDrop,content,status);panel.replaceChildren(nav,body);
  const syncNav = () => {
    const next=isDrawer();
    if (next===drawer) return;
    drawer=next;
    setNavOpen(!drawer&&wideOpen);
  };
  syncNav();
  const navObserver=win.ResizeObserver?new win.ResizeObserver(syncNav):null;
  navObserver?.observe(panel);
  let statusTimer;
  const message=(text,error=false,{transient=false}={})=>{
    win.clearTimeout(statusTimer);
    status.replaceChildren(make('span',text));status.dataset.state=error?'error':'';
    if(transient)statusTimer=win.setTimeout(()=>status.replaceChildren(),3000);
  };
  const saveState=()=>{try{win.localStorage.setItem(key,JSON.stringify({filter,view,facetOrders}));}catch{}};
  const itemById=id=>data.items.find(item=>item.id===id);
  const hierarchyItem = id => itemById(id) || data.ancestors?.find(item => item.id === id);
  const filterName=()=>GROUP_LABELS[filter.group]||(filter.archived?'归档任务':filter.status?TASK_STATES.find(x=>x[0]===filter.status)?.[1]:filter.time?TIME_LABELS[filter.time]:filter.category_id!==undefined?data.categories.find(c=>c.id===filter.category_id)?.name||'未分类':filter.tag_id?data.tags.find(t=>t.id===filter.tag_id)?.name||'标签':filter.quadrant?TASK_QUADRANTS[filter.quadrant]:'全部任务');
  const changeFilter=next=>{filter=next;selectedTask=null;selectedFacet=null;if(drawer)setNavOpen(false);saveState();void load();};
  if (taskId) {
    filter={id:taskId};
    includeClosed.checked=true;
    view='list';
    viewSelect.value=view;
  }
  const perform=async(op,item,extra={},inverse=null)=>{
    if(busy||disposed)return;
    const command=taskCommand(op,item,extra);busy=true;message('正在保存…');
    try{
      const result=await postApi(TASKS_PATH,command);draft=null;
      notifyTasks(doc,{source,op,id:result.item?.id||item?.id});
      await load();
      const absent=item&&!itemById(item.id);
      message(absent?'已保存，任务已移出当前筛选':'已保存',false,{transient:true});
      if(inverse&&result.item){status.append(iconButton('undo','撤销',()=>quiet(perform(inverse.op,result.item,inverse.extra)), '', true));}
      return result;
    }catch(error){draft={op,id:item?.id,extra};await load();message(error.status===409?'任务已更新，操作草稿已保留，请刷新核对后再应用':error.message,true);throw error;}
    finally{busy=false;}
  };
  const quiet=promise=>promise?.catch?.(()=>{});
  function edit(item=null,parentId=null){
    if (item?.archived_at) return;
    editor?.close();editor=openTaskEditor(doc,{item,parentId,categories:data.categories,onClose:()=>{editor=null;},onSave:async values=>{
      const result=await perform(item?'task.update':parentId?'task.create_child':'task.create',item,{values,...(parentId?{parent_id:parentId}:{})});
      if(!result)throw new Error('另一项操作正在保存，请稍后重试');
    }});
  }
  async function editSeries(item){
    const {openScheduleEditor}=await import('./studySchedule.mjs?v=20261210-plan1');
    if(disposed)return;
    editor?.close();
    const legacy={...item,item_id:item.id,estimate_min:item.duration_min,priority:item.priority===1?1:item.priority>=.4?5:item.priority>0?9:0};
    editor=openScheduleEditor({document:doc,item:legacy,today:data.today,onClose:()=>{editor=null;},submit:async body=>{
      await postApi('/api/study/schedule',body);notifyTasks(doc,{source});await load();
    },remove:async body=>{await postApi('/api/study/schedule',body);notifyTasks(doc,{source});await load();}});
  }
  async function occurrences(item){
    const dialog=make('dialog',null,'study-task-editor'),day=make('input'),list=make('section'),feedback=make('p');
    day.type='date';day.value=data.today;day.setAttribute('aria-label','单次日期');feedback.setAttribute('role','status');
    let revision=0,pending=false;
    const close=()=>{revision++;dialog.remove();};
    const reload=async()=>{
      const current=++revision;feedback.textContent='正在读取…';
      try{
        const result=await api(`/api/study/schedule?from=${day.value}&to=${day.value}`);if(current!==revision||!dialog.isConnected)return;
        list.replaceChildren();const rows=result.occurrences.filter(row=>row.item_id===item.id);
        for(const row of rows){
          const entry=make('article');entry.append(make('p',`${row.start_at?.replace('T',' ')} · ${{needs_action:'待完成',completed:'已完成',skipped:'已跳过',cancelled:'已取消'}[row.status]||row.status}`));
          for(const [label,op]of row.status==='needs_action'?[['完成本次','complete'],['跳过本次','skip']]:['completed','skipped'].includes(row.status)?[['恢复本次','reopen']]:[]){
            entry.append(button(label,async()=>{if(pending)return;pending=true;feedback.textContent='正在保存…';try{
              await postApi('/api/study/schedule',{op,id:item.id,occurrence_key:row.occurrence_key,expected_updated_at:row.updated_at});notifyTasks(doc,{source});await load();await reload();
            }catch(error){feedback.textContent=error.status===409?'该系列已更新，请重新选择日期核对':error.message;}finally{pending=false;}}));
          }list.append(entry);
        }
        feedback.textContent=rows.length?'':'这一天没有该任务的安排，可更换日期。';
      }catch(error){if(current===revision)feedback.textContent=error.message;}
    };
    day.addEventListener('change',()=>{if(day.value)void reload();});dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
    dialog.append(make('h3',`每次安排 · ${item.title}`),day,list,feedback,button('关闭',close));showDialog(dialog);await reload();
  }
  async function facetApply(id,facet){
    const item=itemById(id);if(!item)throw new Error('任务不在当前范围，请刷新');
    const op=facet.op;
    const extra=op==='quadrant.set'?{importance:facet.importance,priority:facet.priority}:op.startsWith('tag.')?{tag_id:facet.value}:op==='task.set_status'?{status:facet.value}:{value:facet.value};
    const inverse=op==='category.set'?{op,extra:{value:item.category_id}}:op==='importance.set'?{op,extra:{value:item.importance}}:op==='priority.set'?{op,extra:{value:item.priority}}:op==='quadrant.set'?{op,extra:{importance:item.importance,priority:item.priority}}:op==='tag.add'&&!item.tags.some(t=>t.id===facet.value)?{op:'tag.remove',extra:{tag_id:facet.value}}:null;
    await perform(op,item,extra,inverse);selectedTask=null;selectedFacet=null;
  }
  const handle = (sourceData, label) => {
    const grip = button(null, () => {
      if (sourceData.kind === 'task') {
        if (selectedFacet) quiet(facetApply(sourceData.id, selectedFacet));
        else { selectedTask = sourceData.id; message('已选任务，可点属性左侧的把手应用。'); }
      } else if (selectedTask) quiet(facetApply(selectedTask, sourceData.facet));
      else { selectedFacet = sourceData.facet; message('已选属性，请点任务把手应用。'); }
    }, 'study-task-drag-handle wb-plan-card-handle');
    const dots = make('span');dots.setAttribute('aria-hidden','true');
    for (let n=0;n<6;n++) dots.append(make('i'));
    grip.append(dots);
    grip.dataset.taskSource = JSON.stringify(sourceData);
    grip.setAttribute('aria-label',label);
    grip.title = label;
    grip.draggable = true;
    drag.bindTaskHandle(grip);
    return grip;
  };
  const facet = (label, next, icon, assignment, count, options={}) => {
    const { row, choice } = createFacetRow(doc,{
      label,icon,detail:count,select:()=>changeFilter(next),...options,
      grip:assignment&&handle({kind:'facet',facet:assignment},`选择或拖动属性：${label}`),
    });
    if (assignment) row.dataset.facetTarget = JSON.stringify(assignment);
    if (assignment?.op === 'category.set') {
      // A category row is a categories record and the slot that receives task.assignCategory;
      // the host derives categoryId from the record key (empty key = no category).
      row.dataset.ppModule='categoryChip';
      row.dataset.ppKey=assignment.value;
    }
    const active = JSON.stringify(filter) === JSON.stringify(next);
    choice.classList.toggle('active',active);
    choice.setAttribute('aria-current',String(active));
    return row;
  };
  const newDictionary=(kind,entry=null)=>{
    const write=async (action, values)=>{
      if (!(await perform(`${kind}.${action}`,null,values))) throw new Error('正在保存，请稍后重试');
    };
    dictionaryEditor?.close();
    dictionaryEditor=openDictionaryEditor(doc,{kind,entry,onSave:values=>write('save',values),
      onStatus:entry?()=>write('archive',{id:entry.id}):null,onClose:()=>{dictionaryEditor=null;}});
  };
  const closedGroups = new Set();
  function paintNav() {
    const focusedGroup = navSections.contains(doc.activeElement) ? doc.activeElement.dataset.taskOverview : null;
    navSections.replaceChildren();
    const group = ({ id, title, icon, style, rows, create }) => {
      const section = make('section',null,`pane study-facet-section study-task-nav-section ${style}`);
      section.classList.toggle('section-collapsed',closedGroups.has(id));
      section.classList.toggle('section-active',filter.group===id||rows.some(row=>row.querySelector('[aria-current="true"]')));
      const header = make('header',null,'pane-title');
      const toggle = iconButton(icon,`展开或收起${title}`,()=>{
        const closed=section.classList.toggle('section-collapsed');
        closed?closedGroups.add(id):closedGroups.delete(id);
        toggle.setAttribute('aria-expanded',String(!closed));
      },'section-toggle');
      toggle.setAttribute('aria-expanded',String(!closedGroups.has(id)));
      const label=make('h2');
      const overview=button(title,()=>changeFilter({group:id}),'study-task-group-title');
      overview.dataset.taskOverview=id;
      overview.setAttribute('aria-label',`${title}总览`);
      if (filter.group===id) overview.setAttribute('aria-current','true');
      label.append(overview);
      header.append(toggle,label);
      if (create) header.append(iconButton('plus',`新增${title}`,create));
      const list = make('div',null,'nav-list');
      const rowId=row=>row.querySelector('[data-task-source]')?.dataset.taskSource;
      const sortableRows=()=>[...list.children].filter(row=>rowId(row));
      const saved=Array.isArray(facetOrders[id])?facetOrders[id]:[];
      const rank=row=>{const index=saved.indexOf(rowId(row));return index<0?saved.length:index;};
      if(id==='category'&&saved.length){
        const unclassified=rows.shift(),position=saved.indexOf(rowId(unclassified));
        rows.splice(Math.max(0,Math.min(position,rows.length)),0,unclassified);
      }else if(id!=='tag'&&id!=='category')rows.sort((a,b)=>rank(a)-rank(b));
      list.append(...rows);
      sorters.push(createSortableList({container:list,axis:'vertical',getItems:sortableRows,getId:rowId,
        getDragId:()=>{
          const source=drag.source;
          if(source?.kind!=='facet')return null;
          const value=JSON.stringify(source);
          return sortableRows().some(row=>rowId(row)===value)?value:null;
        },
        onCommit:async ({id:sourceId,beforeId,order})=>{
          if(id==='category'||id==='tag'){
            const source=JSON.parse(sourceId);
            const before=order.slice(order.indexOf(sourceId)+1).map(value=>JSON.parse(value).facet.value).find(Boolean);
            if(id==='category'){facetOrders[id]=order;saveState();}
            if(source.facet.value)await perform(`${id}.reorder`,null,{id:source.facet.value,before_id:before??null});
            else paint();
          }else{facetOrders[id]=order;saveState();paint();}
        },onError:error=>message(error.message,true)}));
      section.append(header,list);
      navSections.append(section);
    };
    const dictionaryFacet = (kind,entry) => {
      const category=kind==='category',label=category?'类别':'标签';
      return facet(entry.name,{[category?'category_id':'tag_id']:entry.id},category?'category-dot':'tag',
        {op:category?'category.set':'tag.add',value:entry.id},null,
        {color:entry.color,manage:{label:`管理${label}：${entry.name}`,open:()=>newDictionary(kind,entry)}});
    };
    const statuses = ['contents','stopwatch','check','close'];
    group({id:'status',title:'基础',icon:'contents',style:'favorite-pane',rows:TASK_STATES.map(([value,label],i)=>
      facet(label,{status:value},statuses[i],{op:'task.set_status',value},data.counts[value]||0))});
    group({id:'time',title:'时间',icon:'stopwatch',style:'derived-pane',rows:Object.entries(TIME_LABELS).map(([value,label])=>
      facet(label,{time:value},'stopwatch'))});
    group({id:'category',title:'类别',icon:'catalog',style:'source-pane',create:()=>newDictionary('category'),
      rows:[facet('未分类',{category_id:''},'category-dot',{op:'category.set',value:null},null,{color:null}),
        ...data.categories.filter(c=>c.status==='active').map(c=>dictionaryFacet('category',c))]});
    group({id:'tag',title:'标签',icon:'tag',style:'derived-pane',create:()=>newDictionary('tag'),
      rows:data.tags.filter(t=>t.status==='active').map(t=>dictionaryFacet('tag',t))});
    const quadrants = TASK_QUADRANT_ORDER.map(q=>{
      const importance=Number(q[0]),priority=Number(q[1]);
      const [icon,color]=quadrantMarks[q];
      return facet(TASK_QUADRANTS[q],{quadrant:q},icon,{op:'quadrant.set',importance,priority},null,{color});
    });
    group({id:'quadrant',title:'四象限',icon:'layouts',style:'favorite-pane',rows:quadrants});
    navSections.append(iconButton('package','归档任务',()=>changeFilter({archived:'1'}),'study-task-archive',true));
    if (focusedGroup) navSections.querySelector(`[data-task-overview="${focusedGroup}"]`)?.focus({preventScroll:true});
  }
  async function moveParent(item){
    const dialog=make('dialog',null,'study-task-editor'),form=make('form'),select=make('select'),error=make('p');error.setAttribute('role','status');select.setAttribute('aria-label','父任务');
    const root=make('option','作为顶层任务');root.value='';select.append(root);
    try{
      let candidates=[],offset=0,result;
      do{result=await api(`${TASKS_PATH}?include_closed=1&limit=200&offset=${offset}`);candidates.push(...result.items);offset+=result.items.length;}while(offset<result.total&&result.items.length);
      const excluded=new Set([item.id]);let changed=true;while(changed){changed=false;for(const row of candidates)if(excluded.has(row.parent_id)&&!excluded.has(row.id)){excluded.add(row.id);changed=true;}}
      for(const candidate of candidates.filter(c=>!excluded.has(c.id)&&!c.rrule)){const option=make('option',candidate.title);option.value=candidate.id;select.append(option);}select.value=item.parent_id||'';
    }catch(e){message(e.message,true);return;}
    if(disposed)return;
    const save=make('button','移动');save.type='submit';form.append(make('h3','更改父任务'),select,error,save,button('取消',()=>dialog.remove()));dialog.append(form);showDialog(dialog);
    form.addEventListener('submit',async event=>{event.preventDefault();try{await perform('task.reparent',item,{parent_id:select.value||null});dialog.remove();}catch(e){error.textContent=e.message;}});
  }
  function canMove(id, targetId, placement) {
    const item = itemById(id), target = hierarchyItem(targetId);
    if (filter.group || view !== 'list' || busy || !item || item.archived_at || id === targetId) return false;
    if(item.rrule&&(!['before','after'].includes(placement)||target?.parent_id!==item.parent_id))return false;
    if (placement === 'root') return Boolean(item.parent_id);
    if (!target || target.archived_at || (placement === 'inside' && (target.rrule || item.parent_id === targetId))) return false;
    for (let ancestor = target; ancestor; ancestor = hierarchyItem(ancestor.parent_id)) {
      if (ancestor.id === id) return false;
    }
    return true;
  }

  async function moveTask(id, targetId, placement) {
    if (!canMove(id,targetId,placement)) return;
    // The module interaction is the same whether the preview is drawn by this
    // component or by the browser: the host resolves taskCard -> taskCard.
    if (targetId && interactions?.gesture) {
      try {
        const result = await interactions.gesture(itemRow(id), itemRow(targetId), {placement});
        if (result) { await load(); return; }
      } catch (error) { message(error.message, true); return; }
    }
    const item = itemById(id), target = hierarchyItem(targetId);
    const parentId = placement === 'inside' ? targetId : placement === 'root' ? null : target.parent_id;
    const relative = placement === 'before' || placement === 'after';
    if (parentId) collapsed.delete(parentId);
    await perform(relative?'task.reorder':'task.reparent',item,{parent_id:parentId,...(relative?{anchor_id:targetId,placement}:{})});
  }

  function taskOptions(item) {
    const actions = make('div',null,'study-task-settings-actions');
    const option = (icon,label,action) => actions.append(iconButton(icon,label,action,'',true));
    if (item.archived_at) {
      option('undo','恢复归档',()=>quiet(perform('task.restore',item)));
      return actions;
    }
    option('edit','编辑任务',()=>edit(item));
    if (item.rrule) {
      option('stopwatch','每次安排',()=>quiet(occurrences(item)));
      option('settings','重复规则',()=>quiet(editSeries(item).catch(error=>message(error.message,true))));
    } else {
      const state = make('select');
      state.setAttribute('aria-label',`状态：${item.title}`);
      for (const [value,label] of TASK_STATES) {
        const choice = make('option',label);choice.value=value;state.append(choice);
      }
      state.value=item.status;
      state.onchange=()=>quiet(facetApply(item.id,{op:'task.set_status',value:state.value}));
      const stateLabel = make('label','状态');
      stateLabel.append(state);
      actions.append(stateLabel);
      option('plus','新增子任务',()=>edit(null,item.id));
      option('tree','移动父级',()=>quiet(moveParent(item)));
      option('delete','删除或归档',()=>removeTask(item));
    }
    for (const tag of item.tags||[]) {
      option('close',`移除标签：${tag.name}`,()=>quiet(perform('tag.remove',item,{tag_id:tag.id})));
    }
    return actions;
  }

  function removeTask(item) {
    const dialog=make('dialog',null,'study-task-editor study-task-remove-dialog');
    dialog.setAttribute('aria-label','删除或归档任务');
    const hasChildren=(item.total_child_count??item.child_count??0)>0 || data.items.some(child=>child.parent_id===item.id);
    const subtree=make('input');subtree.type='checkbox';
    const options=make('div',null,'study-task-remove-actions');
    const hint=make('p',null,'study-task-remove-hint');hint.setAttribute('aria-live','polite');
    const error=make('p',null,'study-task-remove-error');error.setAttribute('role','alert');
    const close=()=>{dialogs.delete(dialog);dialog.close?.();dialog.remove();};
    const removeHint=()=>subtree.checked?'永久删除任务及其全部子任务。':hasChildren?'永久删除此任务，子任务移到上一级。':'永久删除此任务。';
    async function save(op, extra={}) {
      if (busy) return;
      error.textContent='';
      for (const button of options.children) button.disabled=true;
      subtree.disabled=true;
      try { if (await perform(op,item,extra)) close(); }
      catch (problem) { error.textContent=problem.message; }
      finally {
        for (const button of options.children) button.disabled=false;
        subtree.disabled=false;
      }
    }
    for (const [icon,label,describe,action] of [
      ['delete','删除',removeHint,()=>void save('task.delete',{mode:subtree.checked?'subtree':'promote'})],
      ['package','归档',()=>hasChildren?'归档此任务和子任务，保留执行历史。':'归档此任务，保留执行历史。',()=>void save('task.archive')],
      ['close','取消',()=> '关闭弹窗。',close],
    ]) {
      const control=iconButton(icon,label,action,icon==='delete'?'is-danger':'');
      const showHint=()=>{hint.textContent=describe();};
      control.addEventListener('pointerenter',showHint);
      control.addEventListener('focus',showHint);
      control.addEventListener('pointerleave',()=>{if (doc.activeElement!==control) hint.textContent=removeHint();});
      options.append(control);
    }
    dialog.append(make('h3',item.title), options, hint);
    if (hasChildren) {
      const scope=make('label','连同子任务删除');
      scope.prepend(subtree);dialog.append(scope);
      subtree.addEventListener('change',()=>{hint.textContent=removeHint();});
    }
    dialog.append(error);
    dialog.addEventListener('cancel',event=>{event.preventDefault();if (!busy) close();});
    showDialog(dialog);
    options.lastElementChild.focus();
  }

  function renderRow(item, children = new Map()) {
    const contextOnly = !itemById(item.id);
    const row = make('article',null,'study-task-row');
    row.classList.toggle('is-context', contextOnly);
    row.classList.toggle('is-archived', Boolean(item.archived_at));
    row.dataset.taskTarget=item.id;
    row.dataset.taskId=item.id;
    // Each row shows one tasks record; the host registers it and numbers repeated copies.
    row.dataset.ppModule='taskCard';
    row.dataset.ppKey=item.id;
    const main = make('div',null,'study-task-row-main');
    if(!contextOnly&&!item.archived_at){
      const complete=make('input',null,'study-task-completion');complete.type='checkbox';complete.checked=item.status==='completed';complete.setAttribute('aria-label',`完成任务：${item.title}`);
      complete.addEventListener('change',async()=>{const before=item.status==='completed',next=complete.checked;complete.disabled=true;try{if(item.rrule){complete.checked=before;await occurrences(item);return;}const result=await perform('task.set_status',item,{status:next?'completed':'needs_action'},{op:'task.set_status',extra:{status:item.status}});if(!result)complete.checked=before;}catch{complete.checked=before;}finally{complete.disabled=false;}});
      main.append(complete);
    }
    const summary = make('div',null,'study-task-summary');
    const title = contextOnly || item.archived_at ? make('span',item.title,'study-task-title')
      : button(item.title,()=>edit(item),'study-task-title');
    summary.append(title);
    const meta = make('div',null,'study-task-row-meta');
    const category = data.categories.find(c=>c.id===item.category_id);
    applyCategorySurface(row,category);
    const badge = (text, kind='', entry) => {
      const mark=make('span',null,`study-task-badge ${kind}`);
      if(entry){
        const color=/^#[0-9a-f]{6}$/i.test(entry.color)?entry.color:'#4f7cac';
        mark.style.setProperty('--study-facet-color',color);
        mark.append(createFacetMark(doc,kind==='is-tag'?'tag':'category-dot',color));
      }
      mark.append(doc.createTextNode(text));meta.append(mark);
    };
    if (category) {
      badge(category.name,'is-category',category);
    }
    for (const tag of item.tags||[]) badge(tag.name,'is-tag',tag);
    if (item.status && item.status!=='needs_action') badge(TASK_STATES.find(([s])=>s===item.status)?.[1],'is-state');
    const quadrant=taskQuadrant(item),quadrantMark=make('span',null,'study-task-badge is-quadrant');quadrantMark.title=TASK_QUADRANTS[quadrant];quadrantMark.setAttribute('aria-label',TASK_QUADRANTS[quadrant]);quadrantMark.append(createFacetMark(doc,...quadrantMarks[quadrant]));meta.append(quadrantMark);
    if (item.blocked) badge('等待前继任务');
    if (item.start_at) badge(item.start_at.replace('T',' ')+(item.plan_end?` → ${item.plan_end.slice(11)}`:''));
    if (item.duration_min) badge(`预计 ${item.duration_min} 分钟`);
    if (item.actual_seconds) badge(`实际 ${Math.round(item.actual_seconds/60)} 分钟`);
    if (meta.childElementCount) summary.append(meta);
    main.append(summary);
    const nested = children.get(item.id)||[];
    if (nested.length) {
      const toggle=iconButton(collapsed.has(item.id)?'next':'collapse',`展开子任务：${item.title}`,()=>{
        collapsed.has(item.id)?collapsed.delete(item.id):collapsed.add(item.id);
        paint();
        itemRow(item.id)?.querySelector('.study-task-children-toggle')?.focus();
      },'study-task-children-toggle');
      toggle.append(make('span',nested.length));
      toggle.setAttribute('aria-expanded',String(!collapsed.has(item.id)));
      main.append(toggle);
    }
    if (!contextOnly){
      const actions=make('div',null,'study-task-row-actions');
      if(!item.archived_at)actions.append(handle({kind:'task',id:item.id},`选择或拖动任务：${item.title}`));
      actions.append(disclosure(`任务设置：${item.title}`,taskOptions(item)).element);main.append(actions);
    }
    row.append(main);
    if (nested.length && !collapsed.has(item.id)) {
      const group = make('section', null, 'study-task-children');
      group.setAttribute('aria-label',`${item.title}的子任务`);
      group.append(...nested.map(child=>renderRow(child,children)));
      row.append(group);
    }
    return row;
  }

  function itemRow(id) {
    return [...content.querySelectorAll('[data-task-id]')].find(row => row.dataset.taskId === id);
  }
  function paintBoard() {
    const board=make('div',null,'study-task-board');
    board.append(make('div','优先级：高 → 低','study-task-board-priority'),
      make('div','重要性：高 → 低','study-task-board-importance'));
    for (const q of TASK_QUADRANT_ORDER) {
      const lane=make('section',null,'study-task-quadrant');
      lane.dataset.taskQuadrantLane=q;
      lane.dataset.facetTarget=JSON.stringify({op:'quadrant.set',importance:Number(q[0]),priority:Number(q[1])});
      const items=data.items.filter(item=>taskQuadrant(item)===q);
      const title=make('h3');
      title.append(createFacetMark(doc,...quadrantMarks[q]),doc.createTextNode(TASK_QUADRANTS[q]));
      lane.append(title);
      if (items.length) lane.append(...items.map(item=>renderRow(item)));
      else lane.append(make('p','暂无任务','study-task-empty'));
      board.append(lane);
    }
    content.append(board);
  }
  function paintGroups(group) {
    let groups;
    if (group==='status') groups=TASK_STATES.map(([key,label])=>[label,data.items.filter(item=>item.status===key)]);
    if (group==='category') {
      const categories=data.categories.filter(category=>category.status==='active'||data.items.some(item=>item.category_id===category.id));
      const categoryIds=new Set(categories.map(category=>category.id));
      groups=[['未分类',data.items.filter(item=>!categoryIds.has(item.category_id))],
        ...categories.map(category=>[category.name,data.items.filter(item=>item.category_id===category.id)])];
    }
    if (group==='tag') {
      const tags=data.tags.filter(tag=>tag.status==='active'||data.items.some(item=>item.tags?.some(assigned=>assigned.id===tag.id)));
      groups=[['无标签',data.items.filter(item=>!item.tags?.length)],
        ...tags.map(tag=>[tag.name,data.items.filter(item=>item.tags?.some(assigned=>assigned.id===tag.id))])];
    }
    if (group==='time') {
      const today=data.today||calendarDay(new Date()),tomorrow=localTime(today),weekStart=localTime(today);
      tomorrow.setDate(tomorrow.getDate()+1);
      weekStart.setDate(weekStart.getDate()-(weekStart.getDay()+6)%7);
      const nextWeek=new Date(weekStart);nextWeek.setDate(nextWeek.getDate()+7);
      const keys=['overdue','today','week','later','unscheduled'];
      const byTime=new Map(keys.map(key=>[key,[]]));
      const dates=[today,calendarDay(tomorrow),calendarDay(weekStart),calendarDay(nextWeek)];
      for (const item of data.items) byTime.get(timeGroup(item,...dates)).push(item);
      groups=keys.map(key=>[TIME_LABELS[key]||'以后',byTime.get(key)]);
    }
    for (const [label,items] of groups||[]) {
      const section=make('section',null,'study-task-group');
      const title=make('h3',label);title.append(make('small',items.length));
      section.append(title);
      if (items.length) section.append(...items.map(item=>renderRow(item)));
      else section.append(make('p','暂无任务','study-task-empty'));
      content.append(section);
    }
  }
  function paint(){
    drag.beforePaint();releaseDisclosures();tree?.dispose();tree=null;paintNav();heading.textContent=filterName()||'任务';content.replaceChildren();
    closedLabel.hidden=filter.group==='status';
    if(draft){const notice=make('div',null,'study-task-draft');notice.append(make('span','有未保存的操作草稿'),button('刷新并核对',()=>void load()),button('重新应用',()=>{const item=itemById(draft.id);if(draft.id&&!item){message('任务已移出范围，请先重新定位',true);return;}quiet(perform(draft.op,item,draft.extra));}),button('放弃',()=>{draft=null;paint();}));content.append(notice);}
    if(filter.group==='quadrant'||(!filter.group&&view==='quadrants')) paintBoard();
    else if(filter.group) paintGroups(filter.group);
    else if(!data.items.length){content.append(make('p','当前范围没有任务，可新增任务或切换栏目。','study-task-empty'));return;}
    else if(view==='tree'){
      const host=make('div',null,'study-task-tree');content.append(host);
      const nodes=new Map(data.items.map(i=>[i.id,{id:i.id,title:i.title,parent_id:i.parent_id,children:[],details:[]}]))
      const roots=[];for(const node of nodes.values()){const parent=nodes.get(node.parent_id);if(parent)parent.children.push(node);else roots.push(node);}
      tree=createTreeWorkspace(host,{roots,title:'任务分解',initialMode:'graph',renderMarkdown,showRefresh:false,onEdit:(operation,node)=>edit(operation==='content'?itemById(node.id):null,operation==='child'?node.id:operation==='sibling'?node.parent_id||null:null),onMove:async(id,parent)=>{const item=itemById(id);await perform('task.reparent',item,{parent_id:parent});},onBack:()=>{view='list';viewSelect.value=view;saveState();paint();}});
    }else {
      const rows = [...data.items, ...(data.ancestors||[]).filter(item=>!itemById(item.id))];
      rows.sort((a,b)=>a.sort_order-b.sort_order||a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
      const ids=new Set(rows.map(i=>i.id)),children=new Map();
      for(const item of rows){const key=ids.has(item.parent_id)?item.parent_id:null;const list=children.get(key)||[];list.push(item);children.set(key,list);}
      content.append(...(children.get(null)||[]).map(item=>renderRow(item,children)));
    }
    if(data.total>data.items.length){content.append(button(`加载更多（${data.items.length}/${data.total}）`,()=>void load(true)));}
  }
  function taskListPath(query, limit, offset = 0) {
    const {group, ...criteria} = filter;
    const params = new URLSearchParams({...criteria, limit, offset});
    if (!group) params.set('with_ancestors','1');
    if (query) params.set('search', query);
    if (includeClosed.checked || group === 'status') params.set('include_closed','1');
    return TASKS_PATH + '?' + params;
  }
  async function load(more=false){
    const revision=++token;
    try {
      const result=await api(taskListPath(searchQuery,100,more ? data.items.length : 0));
      if(disposed||revision!==token)return;
      const ancestors=more?[...(data.ancestors||[]),...(result.ancestors||[])]:result.ancestors||[];
      data={...result,items:more?[...data.items,...result.items]:result.items,
        ancestors:[...new Map(ancestors.map(item=>[item.id,item])).values()]};
      paint();
    } catch(error) { if(!disposed&&revision===token)message(error.message,true); }
  }
  includeClosed.addEventListener('change',()=>void load());viewSelect.addEventListener('change',()=>{view=viewSelect.value;if(filter.group)changeFilter({});else{saveState();paint();}});
  const drag = installTaskDrag(panel,{
    apply:facetApply,status:message,moveTask,canMove,quadOf:id=>taskQuadrant(itemById(id)),
    offerTask:(event,id)=>{
      const item=itemById(id);
      if (!item) return;
      if (interactions?.start(event,item.title)) return;
      if (!transferBus) { event.dataTransfer.setData('text/plain',item.title);return; }
      beginTransferDrag(event,{
        payload:serializeTransfer(createTransferEnvelope('workbench.row/ref',{
          name:'study_schedule_item',row:{id:item.id,occurrence_key:item.occurrence_key||''},
        })),
        type:'workbench.row/ref',label:item.title,
      });
    },
  });
  const closeMenus = event => {
    if (!panel.contains(event.target) || !event.target.closest?.('.study-task-settings')) {
      for (const surface of [toolbarSettings,...disclosures]) surface.setExpanded(false,{animate:false});
    }
    if (drawer&&(!panel.contains(event.target)||!event.target.closest?.('.study-task-nav, .study-task-nav-toggle, .study-task-drag-handle'))&&!event.target.closest?.('.study-dictionary-editor')) setNavOpen(false);
  };
  doc.addEventListener('pointerdown',closeMenus);
  const closeDrawer = event => {
    if (event.key === 'Escape' && drawer && panel.classList.contains('is-nav-open')) {
      setNavOpen(false);navToggle.focus();
    }
  };
  panel.addEventListener('keydown',closeDrawer);
  const onChange=event=>{if(event.detail?.source!==source&&!busy&&!refreshQueued){refreshQueued=true;queueMicrotask(()=>{refreshQueued=false;if(!disposed)void load();});}};
  doc.addEventListener(TASK_CHANGED,onChange);doc.addEventListener('study:schedule-changed',onChange);
  panel.refresh=()=>load();panel.refreshContext=()=>{};
  const releaseCategory=interactions?.handle('task.assignCategory', async ()=>{
    notifyTasks(doc,{source,op:'category.set'});await load();message('已更新任务类别');
  });
  submit.dataset.ppOp='task.create';
  panel.updatePresentation=()=>{};
  panel.dispose=()=>{taskSearch.dispose();win.clearTimeout(statusTimer);disposed=true;token++;releaseCategory?.();navObserver?.disconnect();tree?.dispose();editor?.close();dictionaryEditor?.close();for(const dialog of dialogs)dialog.remove();dialogs.clear();drag.dispose();toolbarSettings.dispose();releaseDisclosures();panel.removeEventListener('keydown',closeDrawer);doc.removeEventListener('pointerdown',closeMenus);doc.removeEventListener(TASK_CHANGED,onChange);doc.removeEventListener('study:schedule-changed',onChange);};
  await load();
}
