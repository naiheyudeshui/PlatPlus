import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { openTaskEditor } from '../platform/web/study/studyTaskEditor.mjs';

const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const base={id:'a',title:'Read',note:'',status:'needs_action',importance:.2,priority:.8,category_id:null,parent_id:null,sort_order:0,all_day:1,start_at:null,plan_end:null,duration_min:null,due_at:null,tags:[],updated_at:'v1',created_at:'2026-11-29',rrule:''};

export async function loadUI(file,html='<main></main>'){
  const dom=new JSDOM(html,{url:'http://localhost'}),document=dom.window.document;
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
  const context=vm.createContext({document,window:dom.window,console,URLSearchParams,queueMicrotask,setTimeout,clearTimeout,crypto:globalThis.crypto});
  const cache=new Map();
  const get=async name=>{
    name=name.split('?')[0];if(cache.has(name))return cache.get(name);
    let source;
    if(name==='/platform/web/treeWorkspace.mjs')source='export function createTreeWorkspace(host,options){host.dataset.roots=JSON.stringify(options.roots);host.treeOptions=options;return{dispose(){}}}';
    else if(name==='studyMarkdown.mjs')source='export const renderMarkdown=()=>"";';
    else source=await readFile(new URL(name.startsWith('/')?'../platform/web/'+name.slice('/platform/web/'.length):'../platform/web/study/'+name,import.meta.url),'utf8');
    const module=new vm.SourceTextModule(source,{context,identifier:name});cache.set(name,module);
    await module.link(specifier=>{
      if (!specifier.startsWith('.')) return get(specifier);
      const resolved = new URL(specifier, 'http://local/'+name.replace(/^\//,'')).pathname;
      return get(resolved.startsWith('/platform/web/')?resolved:resolved.slice(1));
    });
    return module;
  };
  const module=await get(file);await module.evaluate();return{dom,document,panel:document.querySelector('main'),api:module.namespace};
}

test('editor preserves timed deadline and continuous axes on an unrelated edit',async()=>{
  const dom=new JSDOM('<body></body>');let saved;
  const editor=openTaskEditor(dom.window.document,{item:{...base,due_at:'2026-12-02T18:45'},onSave:async values=>{saved=values;}});
  const form=dom.window.document.querySelector('form');form.querySelector('[aria-label="标题"]').value='Renamed';
  form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));await settle();
  assert.equal(saved.title,'Renamed');for(const field of ['due_at','importance','priority'])assert.equal(field in saved,false,field);
  editor.close();dom.window.close();
});

test('editor clears an arrangement without clearing duration or deadline',async()=>{
  const dom=new JSDOM('<body></body>');let saved;
  openTaskEditor(dom.window.document,{item:{...base,all_day:0,start_at:'2026-11-29T10:00',plan_end:'2026-11-29T11:00',duration_min:60,due_at:'2026-12-02T18:45'},onSave:async values=>{saved=values;}});
  [...dom.window.document.querySelectorAll('button')].find(b=>b.textContent==='取消时间安排').click();
  dom.window.document.querySelector('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await settle();
  assert.equal(saved.start_at,null);assert.equal(saved.plan_end,null);assert.equal('duration_min' in saved,false);assert.equal('due_at' in saved,false);dom.window.close();
});

test('selecting a quadrant changes only the axis that crossed its threshold',async()=>{
  const dom=new JSDOM('<body></body>');let saved;
  openTaskEditor(dom.window.document,{item:base,onSave:async values=>{saved=values;}});
  const form=dom.window.document.querySelector('form');
  assert.equal(form.querySelector('[data-task-quadrant="01"]').getAttribute('aria-pressed'),'true');
  form.querySelector('[data-task-quadrant="11"]').click();
  form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await settle();
  assert.deepEqual(saved,{importance:1});
  dom.window.close();
});

async function dragFixture(){
  const ui=await loadUI('studyTaskDrag.mjs','<main><button data-task-source=\'{"kind":"task","id":"a"}\' draggable="true">Task</button><button data-task-source=\'{"kind":"facet","facet":{"op":"importance.set","value":1}}\'>Property</button><article data-task-target="a"></article><div data-facet-target=\'{"op":"category.set","value":"work"}\'></div></main>');
  const {dom,panel:root}=ui,calls=[];let offers=0;
  const drag=ui.api.installTaskDrag(root,{apply:(...args)=>calls.push(structuredClone(args)),offerTask:()=>offers++,status:()=>{}});
  const dispose=()=>drag.dispose();
  const send=(node,type,extra={})=>{const event=new dom.window.Event(type,{bubbles:true,cancelable:true});Object.assign(event,{pointerId:1,pointerType:'mouse',button:0,clientX:10,clientY:10,dataTransfer:{},...extra});node.dispatchEvent(event);return event;};
  return{dom,root,calls,send,dispose,offers:()=>offers};
}
test('native task drag survives browser pointercancel and assigns exactly once',async()=>{
  const s=await dragFixture(),source=s.root.querySelector('[draggable]'),target=s.root.querySelector('[data-facet-target]');
  s.send(source,'dragstart');s.send(source,'pointercancel');assert.equal(s.send(target,'dragover').defaultPrevented,true);
  s.send(target,'drop');s.send(target,'drop');await settle();assert.equal(s.offers(),1);assert.deepEqual(s.calls,[['a',{op:'category.set',value:'work'}]]);s.dispose();s.dom.window.close();
});
for(const cancellation of ['Escape','pointercancel','dispose'])test(`property drag ${cancellation} writes nothing`,async()=>{
  const s=await dragFixture();s.send(s.root.querySelectorAll('button')[1],'pointerdown');s.send(s.dom.window,'pointermove',{clientX:40});
  if(cancellation==='Escape')s.dom.window.dispatchEvent(new s.dom.window.KeyboardEvent('keydown',{key:'Escape'}));else if(cancellation==='dispose')s.dispose();else s.send(s.dom.window,'pointercancel');
  s.send(s.root.querySelector('article'),'pointerup',{clientX:40});await settle();assert.equal(s.calls.length,0);s.dispose();s.dom.window.close();
});
test('touch movement before long press scrolls without assignment',async()=>{
  const s=await dragFixture();s.send(s.root.querySelectorAll('button')[1],'pointerdown',{pointerType:'touch'});s.send(s.dom.window,'pointermove',{pointerType:'touch',clientX:30});s.send(s.root.querySelector('article'),'pointerup',{pointerType:'touch',clientX:30});await settle();assert.equal(s.calls.length,0);s.dispose();s.dom.window.close();
});
test('touch property drag activates after the hold and commits on release',async()=>{
  const s=await dragFixture();let activate;
  s.dom.window.setTimeout=fn=>{activate=fn;return 1;};s.dom.window.clearTimeout=()=>{};
  const source=s.root.querySelectorAll('button')[1],target=s.root.querySelector('article');s.send(source,'pointerdown',{pointerType:'touch'});
  assert.equal(s.root.classList.contains('is-task-dragging'),false);activate();assert.equal(s.root.classList.contains('is-task-dragging'),true);
  s.send(s.dom.window,'pointermove',{pointerType:'touch',clientX:40});s.send(target,'pointerup',{pointerType:'touch',clientX:40});await settle();
  assert.deepEqual(s.calls,[['a',{op:'importance.set',value:1}]]);s.dispose();s.dom.window.close();
});

async function workspace(options={}){
  const ui=await loadUI('studyTaskWorkspace.mjs');let rows=structuredClone(options.items||[base]),reads=0;const posts=[];
  const api=async path=>{reads++;const p=new URL('http://local'+path).searchParams;return{items:rows.filter(i=>!p.get('status')||i.status===p.get('status')),categories:[{id:'work',name:'工作',status:'active'}],tags:[],counts:{needs_action:rows.length},total:rows.length,today:'2026-11-29'};};
  const postApi=async(path,body)=>{posts.push(body);if(options.fail)throw Object.assign(new Error('conflict'),{status:409});const item=rows.find(i=>i.id===body.id);if(body.op==='quadrant.set')Object.assign(item,{importance:body.importance,priority:body.priority});if(body.op==='task.set_status')item.status=body.status;return{item:{...item,updated_at:'v2'}};};
  await ui.api.renderTaskWorkspace(ui.panel,{api,postApi,instanceId:'one',transferBus:{}});
  return{...ui,posts,reads:()=>reads};
}
test('quadrant handle assigns both axes and has no group settings',async()=>{
  const ui=await workspace();
  assert.equal(ui.panel.querySelector('[aria-label="四象限设置"]'),null);
  ui.panel.querySelector('[aria-label="选择或拖动属性：重要 · 低优先"]').click();ui.panel.querySelector('[data-task-id="a"] .study-task-drag-handle').click();await settle();
  assert.equal(ui.posts.length,1);assert.equal(ui.posts[0].op,'quadrant.set');assert.equal(ui.posts[0].importance,1);assert.equal(ui.posts[0].priority,0);assert.equal(ui.panel.querySelector('[data-task-id="a"] .is-quadrant').textContent,'Ⅱ');assert.equal(ui.panel.querySelector('[data-task-id="a"] .is-quadrant').getAttribute('aria-label'),'重要 · 低优先');ui.panel.dispose();ui.dom.window.close();
});
test('child list collapses and shared tree receives the same identities',async()=>{
  const ui=await workspace({items:[base,{...base,id:'b',title:'Child',parent_id:'a'}]});
  assert.equal(ui.panel.querySelector('[data-task-id="a"] > .study-task-children > [data-task-id="b"]')?.dataset.taskId,'b');ui.panel.querySelector('[aria-label="展开子任务：Read"]').click();assert.equal(ui.panel.querySelectorAll('[data-task-id]').length,1);
  const select=ui.panel.querySelector('[aria-label="任务视图"]');select.value='tree';select.dispatchEvent(new ui.dom.window.Event('change'));
  const host=ui.panel.querySelector('.study-task-tree'),roots=JSON.parse(host.dataset.roots);assert.equal(roots[0].id,'a');assert.equal(roots[0].children[0].id,'b');
  host.treeOptions.onEdit('sibling',roots[0].children[0]);assert.equal(ui.document.querySelector('dialog h3').textContent,'新增子任务');
  const form=ui.document.querySelector('dialog form');form.querySelector('[aria-label="标题"]').value='Sibling';form.dispatchEvent(new ui.dom.window.Event('submit',{cancelable:true}));await settle();
  assert.equal(ui.posts[0].op,'task.create_child');assert.equal(ui.posts[0].parent_id,'a');ui.panel.dispose();ui.dom.window.close();
});
test('conflicts preserve an operation draft; cancellation performs no extra write',async()=>{
  const ui=await workspace({fail:true});ui.panel.querySelector('[aria-label="选择或拖动属性：重要 · 高优先"]').click();ui.panel.querySelector('[data-task-id="a"] .study-task-drag-handle').click();await settle();
  assert.match(ui.panel.querySelector('[role="status"]').textContent,/草稿已保留/);await ui.panel.refresh();assert.ok(ui.panel.querySelector('.study-task-draft'));assert.equal(ui.posts.length,1);ui.panel.dispose();ui.dom.window.close();
});
test('native and compatibility change events coalesce; disposal releases listeners',async()=>{
  const ui=await workspace(),before=ui.reads();for(const type of ['study:tasks-changed','study:schedule-changed'])ui.document.dispatchEvent(new ui.dom.window.CustomEvent(type,{detail:{source:'another'}}));await settle();assert.equal(ui.reads(),before+1);ui.panel.dispose();ui.document.dispatchEvent(new ui.dom.window.CustomEvent('study:tasks-changed'));await settle();assert.equal(ui.reads(),before+1);ui.dom.window.close();
});

test('overview groups include all statuses and preserve membership in multiple tags',async()=>{
  const ui=await loadUI('studyTaskWorkspace.mjs'),reads=[];
  const tags=[{id:'review',name:'复盘',status:'active'},{id:'later',name:'稍后',status:'active'}];
  const tasks=[{...base,tags}, {...base,id:'b',status:'completed',tags:[]}];
  const api=async path=>{
    reads.push(new URL('http://local'+path).searchParams);
    return {items:tasks,categories:[],tags,counts:{},total:2,today:'2026-11-29'};
  };
  await ui.api.renderTaskWorkspace(ui.panel,{api});
  ui.panel.querySelector('[data-task-overview="status"]').click();await settle();
  assert.equal(reads.at(-1).get('include_closed'),'1');
  assert.equal(reads.at(-1).has('status'),false);
  assert.equal(ui.panel.querySelectorAll('.study-task-group').length,4);
  ui.panel.querySelector('[data-task-overview="tag"]').click();await settle();
  const groups=Array.from(ui.panel.querySelectorAll('.study-task-group'),group=>Array.from(group.querySelectorAll('[data-task-id]'),row=>row.dataset.taskId));
  assert.deepEqual(groups,[['b'],['a'],['a']]);
  ui.panel.dispose();ui.dom.window.close();
});

test('delete offers three actions and shows the recursive option only for parents',async()=>{
  const ui=await workspace({items:[base,{...base,id:'b',title:'Parent',total_child_count:1}]});
  for (const [id,hasChildren] of [['a',false],['b',true]]) {
    const card=ui.panel.querySelector(`[data-task-id="${id}"]`);
    card.querySelector('[aria-label^="任务设置"]').click();
    card.querySelector('[aria-label="删除或归档"]').click();
    const dialog=ui.document.querySelector('.study-task-remove-dialog');
    assert.deepEqual(Array.from(dialog.querySelectorAll('button'),button=>button.getAttribute('aria-label')),['删除','归档','取消']);
    assert.equal(Boolean(dialog.querySelector('input[type="checkbox"]')),hasChildren);
    dialog.querySelector('[aria-label="归档"]').focus();
    assert.match(dialog.querySelector('.study-task-remove-hint').textContent,/保留执行历史/);
    dialog.querySelector('[aria-label="取消"]').click();
  }
  assert.equal(ui.posts.length,0);
  ui.panel.dispose();ui.dom.window.close();
});

test('calendar day, week and month cover their boundaries',async()=>{
  const ui=await loadUI('studyCalendarPlugin.mjs');
  assert.deepEqual(Array.from(ui.api.calendarRange('2026-11-27','day')),['2026-11-27']);
  assert.equal(ui.api.calendarRange('2026-11-29','week')[0],'2026-11-23');
  const month=Array.from(ui.api.calendarRange('2028-02-15','month'));assert.ok(month.includes('2028-02-29'));assert.equal(month.length%7,0);ui.dom.window.close();
});
test('calendar suggestions exclude preloaded neighbors and include overnight events on the displayed day',async()=>{
  const {api,dom}=await loadUI('studyCalendarPlugin.mjs');
  const events = [
    {start_at:'2026-12-01T23:00',duration_min:60},
    {start_at:'2026-12-01T23:00',duration_min:61},
    {start_at:'2026-12-02',all_day:1},
    {start_at:'2026-12-03',all_day:1},
    {start_at:'2026-12-09',all_day:1},
    {start_at:null},
  ];
  assert.deepEqual(api.currentCalendarItems(events,'2026-12-02','day'),events.slice(1,3));
  assert.deepEqual(api.currentCalendarItems(events,'2026-12-02','week'),events.slice(1,4));
  dom.window.close();
});
test('calendar migrates five-day preferences and keeps the selected date through week, reload and day view',async()=>{
  const {api,panel,dom}=await loadUI('studyCalendarPlugin.mjs');
  const storage='study-calendar:date-selection';
  const date=()=>panel.querySelector('[aria-label="日历日期"]');
  const timeline=()=>panel.querySelector('.study-calendar-grid');
  const switchTo=mode=>panel.querySelector(`[data-calendar-view="${mode}"]`).click();
  const options={api:async()=>({items:[]}),instanceId:'date-selection',now:()=>new Date(2026,11,1)};
  dom.window.localStorage.setItem(storage,JSON.stringify({anchor:'2026-12-02',selectedDay:'2026-12-02',view:'five'}));
  try {
    await api.renderCalendarPanel(panel,options);
    const state=()=>JSON.parse(dom.window.localStorage.getItem(storage));
    assert.deepEqual(state(),{anchor:'2026-11-30',selectedDay:'2026-12-02',view:'week',timeScale:1,overlapPositions:{}});
    assert.equal(date().value,'2026-12-02');
    assert.deepEqual([...panel.querySelectorAll('[data-calendar-view]')].map(button=>[
      button.textContent,button.querySelector('svg')?.dataset.uiIcon,button.getAttribute('aria-pressed'),
    ]),[['日','calendar-day','false'],['周','calendar-week','true'],['月','calendar-month','false']]);
    switchTo('day');await settle();
    assert.equal(timeline().style.getPropertyValue('--calendar-visible-days'),'1');
    assert.equal(state().anchor,'2026-12-02');

    date().value='2026-12-09';
    date().dispatchEvent(new dom.window.Event('change'));await settle();
    switchTo('week');await settle();
    assert.deepEqual(state(),{anchor:'2026-12-07',selectedDay:'2026-12-09',view:'week',timeScale:1,overlapPositions:{}});
    panel.dispose();
    await api.renderCalendarPanel(panel,options);
    assert.equal(date().value,'2026-12-09');
    switchTo('day');await settle();
    assert.deepEqual(state(),{anchor:'2026-12-09',selectedDay:'2026-12-09',view:'day',timeScale:1,overlapPositions:{}});
  } finally { panel.dispose();dom.window.close(); }
});
test('calendar placement rolls day-end forward and preserves a timed task on date movement',async()=>{
  const ui=await loadUI('studyCalendarPlugin.mjs');
  const values=ui.api.calendarPlacement(base,{day:'2026-11-29',minute:1440});assert.equal(values.start_at,'2026-11-30T00:00');assert.equal(values.duration_min,30);assert.equal('due_at' in values,false);
  assert.equal(ui.api.calendarPlacement({...base,start_at:'2026-11-29T13:00'},{day:'2026-12-01',allDay:true}).start_at,'2026-12-01T13:00');
  assert.throws(()=>ui.api.calendarPlacement({...base,rrule:'FREQ=DAILY'},{day:'2026-12-01',minute:0}),/重复/);ui.dom.window.close();
});
test('calendar ref receive resolves server version, saves one window and unregisters on dispose',async()=>{
  const ui=await loadUI('studyCalendarPlugin.mjs');const posts=[],handlers=new Map();let released=0;
  const latest={...base,title:'Authoritative title',duration_min:45,updated_at:'v3'};
  const api=async path=>({items:path.includes('id=')?[latest]:[],calendar_items:[],total:0});
  await ui.api.renderCalendarPanel(ui.panel,{api,postApi:async(path,body)=>{posts.push(body);return{item:latest};},instanceId:'c1',now:()=>new Date(2026,10,29),transferBus:{register:(id,decl,actions)=>{handlers.set(id,actions);return()=>{released++;handlers.delete(id);};}}});
  const receive=handlers.get('study.calendar::c1')['workbench.row/ref'];await assert.rejects(receive({name:'unrelated',row:{id:'a'}}));assert.equal(posts.length,0);
  const body=ui.panel.querySelector('.study-calendar-day-body[data-day="2026-11-29"]');body.getBoundingClientRect=()=>({left:0,right:500,top:0,bottom:1440});
  const over=new ui.dom.window.Event('dragover',{bubbles:true,cancelable:true});Object.assign(over,{clientX:50,clientY:608});body.dispatchEvent(over);
  await receive({name:'study_schedule_item',row:{id:'a',updated_at:'stale'}});assert.equal(posts.length,1);assert.equal(posts[0].expected_updated_at,'v3');assert.equal(posts[0].values.duration_min,45);assert.equal(posts[0].values.start_at,'2026-11-29T10:10');assert.equal('due_at' in posts[0].values,false);assert.equal(posts[0].op,'task.update');
  ui.panel.dispose();assert.equal(released,1);ui.dom.window.close();
});

test('calendar Ctrl+Z restores saved time and duration, preserves text undo and refuses external time changes',async()=>{
  const ui=await loadUI('studyCalendarPlugin.mjs'),win=ui.dom.window,posts=[];
  let item={...base,all_day:0,start_at:'2026-11-29T09:00',plan_end:null,duration_min:60};
  const api=async()=>({items:[{...item}],calendar_items:[{...item}],categories:[],total:1});
  const postApi=async(path,body)=>{
    posts.push(body);assert.equal(body.expected_updated_at,item.updated_at);
    item={...item,...body.values,updated_at:'v'+(posts.length+1)};
    if(body.values.plan_end)item.duration_min=(new Date(item.plan_end)-new Date(item.start_at))/60000;
    return {item:{...item}};
  };
  const key=(target,key,extras={})=>target.dispatchEvent(new win.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extras}));
  try{
    await ui.api.renderCalendarPanel(ui.panel,{api,postApi,instanceId:'undo',now:()=>new Date(2026,10,29)});
    const resize=async()=>{key(ui.panel.querySelector('.is-resize_end'),'ArrowDown');key(win,'Enter');await settle();};
    await resize();assert.equal(item.duration_min,65);assert.equal(posts.length,1);
    const input=ui.document.createElement('input');ui.panel.append(input);input.focus();
    assert.equal(key(input,'z',{ctrlKey:true}),true);await settle();assert.equal(posts.length,1);
    ui.panel.focus();key(ui.panel,'z',{ctrlKey:true});await settle();
    assert.equal(item.start_at,'2026-11-29T09:00');assert.equal(item.duration_min,60);assert.equal(item.plan_end,null);
    assert.equal(posts.length,2);
    await resize();assert.equal(item.duration_min,65);
    item={...item,start_at:'2026-11-30T14:00',updated_at:'external'};
    ui.panel.focus();key(ui.panel,'z',{metaKey:true});await settle();
    assert.equal(posts.length,3);assert.equal(item.start_at,'2026-11-30T14:00');
    assert.match(ui.panel.textContent,/其他地方更新/);
  }finally{ui.panel.dispose();ui.dom.window.close();}
});

test('two task instances keep their filter and view preferences independently',async()=>{
  const ui=await loadUI('studyTaskWorkspace.mjs','<main></main><aside></aside>'),other=ui.document.querySelector('aside');
  const api=async()=>({items:[base],categories:[],tags:[],counts:{needs_action:1},total:1});
  await ui.api.renderTaskWorkspace(ui.panel,{api,postApi:async()=>{},instanceId:'left'});
  await ui.api.renderTaskWorkspace(other,{api,postApi:async()=>{},instanceId:'right'});
  const selector=ui.panel.querySelector('[aria-label="任务视图"]');selector.value='quadrants';selector.dispatchEvent(new ui.dom.window.Event('change'));
  assert.equal(other.querySelector('[aria-label="任务视图"]').value,'list');
  assert.equal(JSON.parse(ui.dom.window.localStorage.getItem('study-task-view:left')).view,'quadrants');assert.equal(ui.dom.window.localStorage.getItem('study-task-view:right'),null);
  ui.panel.dispose();await other.refresh();assert.ok(other.querySelector('[data-task-id="a"]'));other.dispose();ui.dom.window.close();
});

test('recurring task completion addresses an occurrence without setting the series state',async()=>{
  const ui=await loadUI('studyTaskWorkspace.mjs'),posts=[];
  const series={...base,rrule:'FREQ=DAILY',start_at:'2026-11-29'};
  const api=async path=>path.startsWith('/api/study/schedule')?{occurrences:[{...series,item_id:'a',occurrence_key:'2026-11-29',status:posts.length?'completed':'needs_action'}]}:{items:[series],categories:[],tags:[],counts:{needs_action:1},total:1,today:'2026-11-29'};
  await ui.api.renderTaskWorkspace(ui.panel,{api,postApi:async(path,body)=>{posts.push({path,body});return{};}});
  assert.equal(ui.panel.querySelector('select[aria-label="状态：Read"]'),null);
  ui.panel.querySelector('.study-task-completion').click();await settle();
  assert.equal(posts.length,0,'Checking a recurring task first selects an occurrence instead of completing the series');
  [...ui.document.querySelector('dialog').querySelectorAll('button')].find(b=>b.textContent==='完成本次').click();await settle();
  assert.equal(posts.length,1);assert.equal(posts[0].path,'/api/study/schedule');assert.equal(posts[0].body.op,'complete');assert.equal(posts[0].body.occurrence_key,'2026-11-29');assert.equal(posts[0].body.expected_updated_at,'v1');
  assert.match(ui.document.querySelector('dialog').textContent,/已完成/);ui.panel.dispose();assert.equal(ui.document.querySelector('dialog'),null);ui.dom.window.close();
});
