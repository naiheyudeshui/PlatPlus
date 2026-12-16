import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { localTime, daySegments, placeSegments, dragDraft, snapMinute, createCalendar } from '../platform/web/study/studyCalendar.mjs';

const event = (id = 'a', start = '2026-11-27T09:00', end = '2026-11-27T10:00') => ({ id, title: '<script>text</script>', start, end });
test('reject impossible dates and invalid local hours', () => {
  for (const value of ['2026-02-30', '2026-11-27T25:00', 'invalid']) assert.throws(() => localTime(value));
});
test('snap and clamp using supported steps', () => {
  assert.equal(snapMinute(68), 75); assert.equal(snapMinute(-20), 0); assert.equal(snapMinute(1500), 1440);
  assert.throws(() => snapMinute(10, 7)); assert.throws(() => snapMinute(NaN));
});
test('cross midnight slicing uses half open intervals', () => {
  const e = event('a', '2026-11-27T23:30', '2026-11-28T00:30');
  assert.equal(daySegments([e], '2026-11-27')[0].endMinute, 1440);
  assert.equal(daySegments([e], '2026-11-28')[0].startMinute, 0);
  assert.equal(daySegments([event('b','2026-11-27T23:00','2026-11-28T00:00')], '2026-11-28').length, 0);
});
test('reject duplicate IDs and empty intervals', () => {
  assert.throws(() => daySegments([event(), event()], '2026-11-27'));
  assert.throws(() => daySegments([event('a','2026-11-27T10:00','2026-11-27T09:00')], '2026-11-27'));
});
test('overlapping events share group columns, adjacent ones reuse lanes', () => {
  const placed = placeSegments(daySegments([event(), event('b','2026-11-27T09:30','2026-11-27T11:00'), event('c','2026-11-27T11:00','2026-11-27T12:00')], '2026-11-27'));
  assert.deepEqual(placed.map(e => [e.column,e.columns]), [[0,2],[1,2],[0,1]]);
});
test('connected overlapping chain has consistent widths', () => {
  const placed = placeSegments(daySegments([event(), event('b','2026-11-27T09:30','2026-11-27T11:00'), event('c','2026-11-27T10:30','2026-11-27T12:00')], '2026-11-27'));
  assert.deepEqual(placed.map(e => e.columns), [2,2,2]);
});
test('overlap lanes follow pointer preference rather than start time and preserve collision separation',()=>{
 const segments=daySegments([event('a','2026-11-27T09:00','2026-11-27T11:00'),event('b','2026-11-27T09:15','2026-11-27T10:00'),event('c','2026-11-27T09:30','2026-11-27T10:30')],'2026-11-27');
 assert.equal(placeSegments(segments,{activeId:'a',activeRatio:.95}).find(s=>s.event.id==='a').column,2);
 const left=placeSegments(segments,{preferredPositions:{a:.95},activeId:'a',activeRatio:.1});assert.equal(left.find(s=>s.event.id==='a').column,0);assert.equal(new Set(left.map(s=>s.column)).size,3);
 const restored=placeSegments(segments,{preferredPositions:{a:.95}});assert.equal(restored.find(s=>s.event.id==='a').column,2);
});
test('move preserves duration and never mutates source', () => {
  const e = Object.freeze(event());
  const draft = dragDraft(e,{mode:'move',day:'2026-11-28',minute:600});
  assert.equal(draft.start,'2026-11-28T10:00'); assert.equal(draft.end,'2026-11-28T11:00'); assert.equal(e.start,'2026-11-27T09:00');
});
test('both resize modes preserve opposite edge', () => {
  assert.equal(dragDraft(event(),{mode:'resize_start',day:'2026-11-27',minute:510}).end,'2026-11-27T10:00');
  assert.equal(dragDraft(event(),{mode:'resize_end',day:'2026-11-27',minute:660}).start,'2026-11-27T09:00');
  assert.throws(() => dragDraft(event(),{mode:'resize_end',day:'2026-11-27',minute:540}));
});
function setup(onChange) {
  const dom = new JSDOM('<main></main>'); const host = dom.window.document.querySelector('main');
  const widget = createCalendar(host,{days:['2026-11-27'],events:[event()],onChange});
  const bounds = () => host.querySelectorAll('.study-calendar-day-body').forEach(node => node.getBoundingClientRect=()=>({left:0,right:500,top:0,bottom:1440}));
  const send = (target,type,x=100,y=540,id=1) => {
    bounds(); const e = new dom.window.Event(type,{bubbles:true,cancelable:true}); Object.assign(e,{clientX:x,clientY:y,pointerId:id,button:0}); target.dispatchEvent(e);
  };
  return {dom,host,widget,send,win:dom.window};
}
const settled = () => new Promise(resolve => setImmediate(resolve));
test('time scale is clamped, changes geometry and never commits event data',()=>{
 const dom=new JSDOM('<main></main>'),host=dom.window.document.querySelector('main');let writes=0,scale;
 const widget=createCalendar(host,{days:['2026-12-03'],events:[event('a','2026-12-03T09:00','2026-12-03T10:00')],fixedTimeAxis:true,onScaleChange:v=>scale=v,onChange:()=>writes++});
 try{assert.equal(host.querySelector('[aria-label="时间比例尺"]').type,'range');widget.setScale(1.5);assert.equal(scale,1.5);assert.equal(host.querySelector('.study-calendar-event').style.top,'810px');widget.setScale(9);assert.equal(widget.scale,1.8);widget.setScale(.01);assert.equal(widget.scale,.3);assert.equal(writes,0);}finally{widget.dispose();dom.window.close();}
});
test('time scaling is ignored during an event drag',()=>{
 const s=setup(()=>{});try{s.send(s.host.querySelector('.is-move'),'pointerdown');assert.equal(s.widget.setScale(1.5),false);assert.equal(s.widget.scale,1);}finally{s.widget.dispose();s.dom.window.close();}
});
test('current date and time appear only in the corresponding timeline column', () => {
  const dom = new JSDOM('<main></main>');
  const { document } = dom.window;
  const widget = createCalendar(document.querySelector('main'), {
    days:['2026-11-26','2026-11-27','2026-11-28'], visibleDays:1, showNow:true,
    now:()=>new Date(2026,10,27,11,39), onVisibleDay:()=>{},
  });
  try {
    const columns=document.querySelectorAll('.study-calendar-day');
    assert.equal(columns[1].querySelector('h4').getAttribute('aria-current'),'date');
    assert.equal(document.querySelectorAll('.study-calendar-now').length,1);
    assert.equal(columns[1].querySelector('time').textContent,'11:39');
    assert.equal(columns[1].querySelector('.study-calendar-now').style.top,'699px');
    assert.equal(document.querySelector('.study-calendar-grid').style.getPropertyValue('--calendar-visible-days'),'1');
  } finally { widget.dispose();dom.window.close(); }
});

test('fixed timeline has a single time axis outside horizontally scrolling dates', () => {
  const dom=new JSDOM('<main></main>'),host=dom.window.document.querySelector('main');
  const widget=createCalendar(host,{days:['2026-11-27','2026-11-28'],visibleDays:1,fixedTimeAxis:true,events:[event()]});
  try{
    assert.equal(host.querySelectorAll('.study-calendar-time-axis .study-calendar-tick').length,24);
    assert.equal(host.querySelectorAll('.study-calendar-day-body .study-calendar-tick').length,0);
    assert.ok(!host.querySelector('.study-calendar-grid').contains(host.querySelector('.study-calendar-time-axis')));
  }finally{widget.dispose();dom.window.close();}
});

test('DOM move submits exactly once on release, safely renders title', async () => {
  const calls=[]; const s=setup((...args)=>calls.push(args));
  assert.equal(s.host.querySelector('script'),null);
  s.send(s.host.querySelector('.is-move'),'pointerdown');
  s.send(s.win,'pointermove',100,600); assert.equal(calls.length,0);
  s.send(s.win,'pointerup',100,600); s.send(s.win,'pointerup',100,600); await settled();
  assert.equal(calls.length,1); assert.equal(calls[0][0].start,'2026-11-27T10:00'); s.widget.dispose();
});
for (const mode of ['resize_start','resize_end']) test(`DOM ${mode} commits changed edge`, async () => {
  const calls=[];const s=setup(v=>calls.push(v));
  s.send(s.host.querySelector(`.is-${mode}`),'pointerdown'); s.send(s.win,'pointermove',100,mode==='resize_start'?510:660);
  s.send(s.win,'pointerup'); await settled(); assert.equal(calls.length,1);
  assert.equal(calls[0][mode==='resize_start'?'end':'start'], mode==='resize_start'?'2026-11-27T10:00':'2026-11-27T09:00');s.widget.dispose();
});
for(const cancel of ['Escape','pointercancel','dispose']) test(`${cancel} cancels without submission`, async()=>{
  let calls=0;const s=setup(()=>calls++);s.send(s.host.querySelector('.is-move'),'pointerdown');s.send(s.win,'pointermove',100,600);
  if(cancel==='Escape') s.win.dispatchEvent(new s.win.KeyboardEvent('keydown',{key:'Escape'}));
  else if(cancel==='dispose') s.widget.dispose(); else s.send(s.win,'pointercancel');
  s.send(s.win,'pointerup');await settled();assert.equal(calls,0);s.widget.dispose();
});
test('invalid last position does not submit an earlier valid draft', async()=>{
  let calls=0;const s=setup(()=>calls++);s.send(s.host.querySelector('.is-resize_end'),'pointerdown');
  s.send(s.win,'pointermove',100,660);s.send(s.win,'pointermove',100,500);s.send(s.win,'pointerup');await settled();assert.equal(calls,0);s.widget.dispose();
});
test('failed save leaves original event position', async()=>{
  const s=setup(()=>Promise.reject(new Error('conflict')));s.send(s.host.querySelector('.is-move'),'pointerdown');s.send(s.win,'pointermove',100,600);s.send(s.win,'pointerup');await settled();
  assert.equal(s.host.querySelector('.study-calendar-event').style.top,'540px');assert.equal(s.host.querySelector('[role=status]').textContent,'conflict');s.widget.dispose();
});
test('no persistence handler means read only handles',()=>{
  const s=setup();assert.ok([...s.host.querySelectorAll('button')].every(b=>b.disabled));s.widget.dispose();
});
test('multiple instances and unrelated pointer IDs stay isolated',async()=>{
  let a=0,b=0;const s=setup(()=>a++);const second=s.dom.window.document.createElement('div');s.host.after(second);
  const w=createCalendar(second,{days:['2026-11-27'],events:[event('b')],onChange:()=>b++});
  s.send(s.host.querySelector('.is-move'),'pointerdown');s.send(s.win,'pointermove',100,600,2);s.send(s.win,'pointerup',100,600,2);assert.equal(a,0);
  s.send(s.win,'pointermove',100,600);s.send(s.win,'pointerup');await settled();assert.equal(a,1);assert.equal(b,0);w.dispose();s.widget.dispose();
});

test('keyboard preview supports repeated arrows and commits once with Enter',async()=>{
  const calls=[];const s=setup(v=>calls.push(v));
  const handle=s.host.querySelector('.is-move');handle.focus();
  handle.dispatchEvent(new s.win.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
  assert.equal(calls.length,0);
  assert.equal(s.host.querySelector('.study-calendar-event').style.top,'555px');
  s.host.querySelector('.study-calendar').dispatchEvent(new s.win.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  s.host.querySelector('.study-calendar').dispatchEvent(new s.win.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await settled();assert.equal(calls.length,1);assert.equal(calls[0].start,'2026-11-27T09:30');s.widget.dispose();
});
test('read-only event cannot begin an edit even with a handler',()=>{
  const s=setup(()=>assert.fail('must not commit'));s.widget.update([{...event(),readOnly:true}]);
  assert.ok([...s.host.querySelectorAll('button')].every(b=>b.disabled));s.widget.dispose();
});

test('edge scrolling advances the grid during drag and is cancelled on disposal',()=>{
  const s=setup(()=>assert.fail('preview only'));
  const frames=new Map();let seq=0,cancelled=null;
  s.win.requestAnimationFrame=callback=>{frames.set(++seq,callback);return seq};
  s.win.cancelAnimationFrame=id=>{cancelled=id;frames.delete(id)};
  const grid=s.host.querySelector('.study-calendar-grid');
  grid.getBoundingClientRect=()=>({left:0,right:500,top:0,bottom:300,height:300});
  s.send(s.host.querySelector('.is-move'),'pointerdown',100,250);
  s.host.querySelector('.study-calendar-day-body').getBoundingClientRect=()=>({left:0,right:500,top:-grid.scrollTop,bottom:1440-grid.scrollTop});
  s.send(s.win,'pointermove',100,280);
  frames.get(1)();
  assert.equal(grid.scrollTop,9);
  assert.ok(s.widget.getDraft());
  s.widget.dispose();assert.equal(cancelled,2);
});

test('tapping an empty slot reports a snapped position; taps on events do not', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="host"></div>');
  const { createCalendar } = await import('../platform/web/study/studyCalendar.mjs');
  const host = dom.window.document.querySelector('#host'), taps = [];
  const cal = createCalendar(host, { days: ['2026-11-26'], events: [{ id: 'e1', title: 'E', start: '2026-11-26T09:00', end: '2026-11-26T10:00' }], onChange: async () => {}, onSlotTap: (p) => taps.push(p) });
  const body = host.querySelector('.study-calendar-day-body');
  body.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 1440 });
  body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 50, clientY: 13 * 60 + 10 }));
  host.querySelector('.study-calendar-event').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 50, clientY: 9 * 60 + 20 }));
  assert.deepEqual(taps, [{ day: '2026-11-26', minute: 13 * 60 + 15 }]);
  cal.dispose(); dom.window.close();
});
