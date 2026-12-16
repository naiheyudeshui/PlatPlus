// Calendar view primitives. No API, database, or browser storage access.
import { createStatusFeedback } from './studyUiFeedback.mjs';
const STEPS = new Set([5, 15, 30]);
const pad = (n) => String(n).padStart(2, "0");
export const calendarDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const calendarTime = (d) => `${calendarDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export function localTime(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!m) throw new Error("需要明确的本地日期和时间");
  const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  if (calendarDay(d) !== value.slice(0, 10) || (m[4] && calendarTime(d) !== value)) throw new Error("日期或时间不存在");
  return d;
}
export function nextDay(day) { const d = localTime(day); d.setDate(d.getDate() + 1); return calendarDay(d); }
const stepOf = (step) => { if (!STEPS.has(step)) throw new Error("吸附单位应为5、15或30分钟"); return step; };
export function snapMinute(value, step = 15) {
  stepOf(step);
  if (!Number.isFinite(value)) throw new Error("无效位置");
  return Math.max(0, Math.min(1440, Math.round(value / step) * step));
}
const minuteOf = (d) => d.getHours() * 60 + d.getMinutes();
export function validateEvent(event) {
  if (!event || typeof event.id !== "string" || !event.id.trim()) throw new Error("时间块缺少ID");
  if (!String(event.start).includes("T") || !String(event.end).includes("T")) throw new Error("定时事件必须有开始和结束时间");
  const start = localTime(event.start), end = localTime(event.end);
  if (end <= start) throw new Error("结束必须晚于开始");
  if (end - start > 8 * 86400000) throw new Error("时间块过长");
  return { start, end };
}
export function daySegments(events, day) {
  const low = localTime(day), high = localTime(nextDay(day));
  const ids = new Set();
  return events.flatMap((event) => {
    if (ids.has(event.id)) throw new Error("时间块ID重复");
    ids.add(event.id);
    const { start, end } = validateEvent(event);
    if (start >= high || end <= low) return [];
    return [{ event, startMinute: start < low ? 0 : minuteOf(start), endMinute: end >= high ? 1440 : minuteOf(end),
      continuesBefore: start < low, continuesAfter: end > high }];
  });
}
export function placeSegments(segments, {preferredPositions={},activeId,activeRatio}={}) {
  const sorted = segments.map((s) => ({ ...s })).sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute || a.event.id.localeCompare(b.event.id));
  let group = [], groupEnd = -1, ends = [];
  const finish = () => {
    const order=Array.from({length:ends.length},(_,i)=>i);
    const preferences=preferredPositions instanceof Map?[...preferredPositions]:Object.entries(preferredPositions);
    if(activeId&&Number.isFinite(activeRatio))preferences.push([activeId,activeRatio]);
    for(const [id,ratio] of preferences){
      const segment=group.find(s=>s.event.id===id);if(!segment||!Number.isFinite(ratio))continue;
      const desired=Math.max(0,Math.min(order.length-1,Math.round(ratio*order.length)-1)),other=order.indexOf(desired),column=segment.column;
      [order[column],order[other]]=[order[other],order[column]];
    }
    for (const s of group) {s.columns = ends.length;s.column=order[s.column];} group = []; ends = [];
  };
  for (const segment of sorted) {
    if (segment.startMinute >= groupEnd) { finish(); groupEnd = -1; }
    let column = ends.findIndex((end) => end <= segment.startMinute);
    if (column < 0) column = ends.length;
    ends[column] = segment.endMinute;
    segment.column = column;
    group.push(segment); groupEnd = Math.max(groupEnd, segment.endMinute);
  }
  finish();
  return sorted;
}
export function dragDraft(event, { mode, day, minute, step = 15 }) {
  const { start, end } = validateEvent(event);
  stepOf(step);
  const targetDay = localTime(day), snapped = snapMinute(minute, step);
  if (snapped === 1440) targetDay.setDate(targetDay.getDate() + 1);
  const key = calendarDay(targetDay);
  const target = localTime(`${key}T${pad(Math.floor((snapped % 1440) / 60))}:${pad(snapped % 60)}`);
  let a = start, b = end;
  if (mode === "move") { a = target; b = new Date(target.getTime() + (end - start)); }
  else if (mode === "resize_start") a = target;
  else if (mode === "resize_end") b = target;
  else throw new Error("未知拖动方式");
  if (b - a < step * 60000) throw new Error("时长不能小于一个吸附单位");
  return { ...event, start: calendarTime(a), end: calendarTime(b) };
}

/** Caller owns persistence. onChange receives a proposal and may reject it. */
export function createCalendar(container, {
  days, visibleDays = days?.length, events = [], onChange = null, onDragPosition = null, onSlotTap = null,
  dayHeader, eventSettings, decorateEvent, onVisibleDay, onScaleChange, overlapPositions={},onLaneChange, fixedTimeAxis = false, showNow = false, now = () => new Date(), step = 15, pixelsPerMinute = 1,
} = {}) {
  if (!Array.isArray(days) || ![1, 5, 7].includes(visibleDays) || days.length < visibleDays || new Set(days).size !== days.length) {
    throw new Error("时间网格每屏支持 1、5 或 7 天");
  }
  days.forEach(localTime); stepOf(step);
  if (!Number.isFinite(pixelsPerMinute) || pixelsPerMinute <= 0) throw new Error("无效缩放");
  const doc = container.ownerDocument, win = doc.defaultView;
  const lanePreferences=new Map(Object.entries(overlapPositions).filter(([,value])=>Number.isFinite(value)));
  let disposed = false, active = null, pending = false, data = events.map((e) => ({ ...e })), pointer = null, frame = null,selectedEventId=null,suppressClickUntil=0;
  const root = doc.createElement("section"); root.className = "study-calendar";
  root.classList.toggle("is-week", visibleDays > 1);
  root.style.setProperty("--calendar-hour-height", `${60 * pixelsPerMinute}px`);
  const status = doc.createElement("p"); status.className = "study-calendar-status"; status.setAttribute("role", "status");
  const feedback = createStatusFeedback(status);
  feedback.show('');
  const grid = doc.createElement("div"); grid.className = "study-calendar-grid";
  grid.classList.toggle("is-scrollable-timeline", Boolean(onVisibleDay));
  if (onVisibleDay) { grid.tabIndex = 0; grid.setAttribute("aria-label", "时间网格，左右滚动切换日期"); }
  grid.style.setProperty("--calendar-days", days.length);
  grid.style.setProperty("--calendar-visible-days", visibleDays);
  let axis,axisTrack,scaleInput,fitButton,fitted=false;
  if(fixedTimeAxis){
    root.classList.add('has-fixed-time-axis');
    const timeline=doc.createElement('div');timeline.className='study-calendar-timeline';
    axis=doc.createElement('div');axis.className='study-calendar-time-axis';axis.setAttribute('aria-label','时间轴');
    axisTrack=doc.createElement('div');axisTrack.className='study-calendar-time-track';
    axisTrack.style.height=`${1440*pixelsPerMinute}px`;
    for(let hour=0;hour<24;hour++){
      const tick=doc.createElement('span');tick.className='study-calendar-tick';
      tick.textContent=`${pad(hour)}:00`;tick.style.top=`${hour*60*pixelsPerMinute}px`;axisTrack.append(tick);
    }
    const zoom=doc.createElement('label');zoom.className='study-calendar-zoom';zoom.title='时间比例尺；也可在时间轴上滚动或在空白网格双指缩放';
    scaleInput=doc.createElement('input');scaleInput.type='range';scaleInput.min='30';scaleInput.max='180';scaleInput.step='any';scaleInput.value=String(pixelsPerMinute*100);scaleInput.setAttribute('aria-label','时间比例尺');
    fitButton=doc.createElement('button');fitButton.type='button';fitButton.className='study-calendar-fit-day';fitButton.title='适应全天';fitButton.setAttribute('aria-label','适应全天');
    const icon=doc.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.innerHTML='<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M8 12h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    fitButton.append(icon);zoom.append(scaleInput,fitButton);
    axis.append(axisTrack);timeline.append(axis,zoom,grid);root.append(status,timeline);
  }else root.append(status,grid);
  container.append(root);
  let visibleDay = days[0], scrollTimer, userScrolling = false, retainedScrollTop = 0;
  const listen = (target, type, fn) => { target.addEventListener(type, fn); return () => target.removeEventListener(type, fn); };
  const cancelFrame = () => { if (frame !== null) win.cancelAnimationFrame?.(frame); frame = null; pointer = null; };
  const stop = () => { cancelFrame(); grid.classList.remove("is-adjusting"); if (active) { active = null; feedback.show("已取消调整", {transient:true}); paint(); } };
  const NUDGE = { ArrowUp: -step, ArrowDown: step, ArrowLeft: -1440, ArrowRight: 1440 };
  // One keyboard step from `base`; shared by the handle that starts keyboard
  // mode and the window listener that continues it.
  const nudge = (base, mode, key) => {
    const anchor = localTime(mode === "resize_end" ? base.end : base.start);
    anchor.setMinutes(anchor.getMinutes() + NUDGE[key]);
    return dragDraft(base, { mode, day: calendarDay(anchor), minute: minuteOf(anchor), step });
  };
  const point = (e) => {
    for (const column of grid.querySelectorAll(".study-calendar-day-body")) {
      const r = column.getBoundingClientRect();
      const header = column.previousElementSibling?.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= Math.max(r.top, header?.bottom || r.top) && e.clientY <= r.bottom)
        return { day: column.dataset.day, minute: (e.clientY - r.top) * 1440 / (r.bottom - r.top) };
    }
    return null;
  };
  function begin(e, event, mode) {
    if (event.readOnly || typeof onChange !== "function" || pending || active || (e.button != null && e.button !== 0)) return;
    e.preventDefault(); e.stopPropagation();
    const position = point(e);
    const pointerTime = position ? localTime(`${position.day}T00:00`).getTime() + position.minute * 60000 : null;
    active = { pointerId: e.pointerId, original: { ...event }, draft: { ...event }, mode, changed: false, valid: true,
      startX:e.clientX,startY:e.clientY,started:false,
      offset: mode === "move" && pointerTime !== null ? pointerTime - localTime(event.start).getTime() : 0 };
    const card=e.target.closest?.('.study-calendar-event'),bounds=card?.getBoundingClientRect();
    active.originCard=card;active.originBody=card?.parentElement;
    card?.classList.add('is-dragging');
    // Capture on a stable ancestor; the touched card also stays connected
    // throughout preview so Android never loses its implicit touch target.
    grid.setPointerCapture?.(e.pointerId);
    active.grabFromRight=bounds?bounds.right-e.clientX:16;
    active.gripWidth=e.target.closest?.('button')?.offsetWidth||32;
    const body=e.target.closest?.('.study-calendar-day-body'),bodyBounds=body?.getBoundingClientRect();
    if(bounds&&bodyBounds?.width){active.initialRatio=active.columnRatio=(bounds.right-bodyBounds.left)/bodyBounds.width;active.pointerDay=body.dataset.day;}
    pointer = { clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId };
    grid.classList.add("is-adjusting");
    if (win.requestAnimationFrame) frame = win.requestAnimationFrame(autoScroll);
    feedback.show("拖动调整时间，按Escape取消");
  }
  function updatePointer(e) {
    if (!active || active.keyboard || e.pointerId !== active.pointerId) return;
    pointer = { clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId };
    if(!active.started){
      if(Math.hypot(e.clientX-active.startX,e.clientY-active.startY)<5)return;
      active.started=true;
    }
    let position = point(e); if (!position) { active.valid = false; return; }
    try {
      if (active.mode === "move" && active.offset) {
        const target = new Date(localTime(`${position.day}T00:00`).getTime() + position.minute * 60000 - active.offset);
        position = { day: calendarDay(target), minute: minuteOf(target) };
      }
      active.draft = dragDraft(active.original, { mode: active.mode, ...position, step });
      if(active.mode==='move'){
        const bodies=[...grid.querySelectorAll('.study-calendar-day-body')],body=bodies.find(n=>{const r=n.getBoundingClientRect();return e.clientX>=r.left&&e.clientX<r.right;});
        if(body){const r=body.getBoundingClientRect();active.pointerDay=body.dataset.day;active.columnRatio=Math.max(0,Math.min(1,(e.clientX+active.grabFromRight-r.left)/r.width));active.initialRatio??=active.columnRatio;}
      }
      active.valid = true;
      active.changed = active.draft.start !== active.original.start || active.draft.end !== active.original.end || Math.abs((active.columnRatio||0)-(active.initialRatio||0))>.01;
      feedback.show(`${active.draft.start} 至 ${active.draft.end}`); paint();
    } catch (error) { active.valid = false; feedback.show(error.message, {error:true}); }
  }
  function autoScroll() {
    frame = null;
    if (disposed || !active || active.keyboard || !pointer) return;
    const bounds = grid.getBoundingClientRect();
    const { clientX, clientY } = pointer;
    if (active.started && bounds.height > 0 && clientX >= bounds.left && clientX <= bounds.right && clientY >= bounds.top && clientY <= bounds.bottom) {
      const before = grid.scrollTop, left = grid.scrollLeft;
      if (clientY < bounds.top + 48 && clientY<active.startY-8) grid.scrollTop -= 9;
      else if (clientY > bounds.bottom - 36 && clientY>active.startY+8) grid.scrollTop += 9;
      if (onVisibleDay) {
        // A right-aligned grip starts in the edge zone. Only deliberate
        // outward movement may arm date scrolling, never a press or vertical drag.
        const direction=clientX<bounds.left+28&&clientX<active.startX-12?-1:clientX>bounds.right-28&&clientX>active.startX+12?1:0;
        if(direction!==active.edgeDirection){active.edgeDirection=direction;active.edgeSince=Date.now();}
        if(direction&&Date.now()-active.edgeSince>350)grid.scrollLeft+=direction*9;
      }
      if (grid.scrollTop !== before || grid.scrollLeft !== left) updatePointer(pointer);
    }
    frame = win.requestAnimationFrame(autoScroll);
  }
  function paintNow() {
    const clock = now(), today = calendarDay(clock);
    for (const column of grid.children) {
      const current = column.dataset.calendarDate === today;
      const heading = column.querySelector("h4");
      if (current) heading.setAttribute("aria-current", "date");
      else heading.removeAttribute("aria-current");
      const body = column.querySelector(".study-calendar-day-body");
      let line = body.querySelector(".study-calendar-now");
      if (!current) { line?.remove(); continue; }
      if (!line) {
        line = doc.createElement("div"); line.className = "study-calendar-now";
        line.append(doc.createElement("time")); body.append(line);
      }
      line.style.top = `${minuteOf(clock) * pixelsPerMinute}px`;
      const label = calendarTime(clock).slice(11);
      line.firstElementChild.textContent = label;
      line.firstElementChild.dateTime = label;
      line.firstElementChild.setAttribute("aria-label", `当前时间 ${label}`);
    }
  }
  function scrollToDay(day) {
    const index = days.indexOf(day);
    if (index < 0 || !grid.children[index]) return;
    visibleDay = day;
    userScrolling = false;
    win.clearTimeout(scrollTimer);
    grid.scrollLeft = grid.children[index].offsetLeft - grid.children[0].offsetLeft;
  }
  function reportVisibleDay() {
    if (!onVisibleDay || active || disposed || !grid.clientWidth || !userScrolling) return;
    userScrolling = false;
    const offset = grid.children[0].offsetLeft;
    const index = days.findIndex((_, index) => grid.children[index].offsetLeft - offset + grid.children[index].offsetWidth / 2 >= grid.scrollLeft);
    const day = days[index < 0 ? days.length - 1 : index];
    if (day === visibleDay) return;
    visibleDay = day;
    onVisibleDay(day);
  }
  const scrolled = () => {
    if (userScrolling) retainedScrollTop = grid.scrollTop;
    if(axisTrack) {
      const header=grid.querySelector('.study-calendar-column-header')||grid.querySelector('h4');
      const height=header?.offsetHeight||0;
      axis.style.setProperty('--calendar-axis-header',`${height}px`);
      axisTrack.style.transform=`translateY(${height-grid.scrollTop}px)`;
    }
    win.clearTimeout(scrollTimer);
    scrollTimer = win.setTimeout(reportVisibleDay, 110);
  };
  function paint() {
    if (disposed) return;
    const scrollLeft = grid.scrollLeft, scrollTop = grid.scrollTop;
    const shown = data.map((e) => active?.draft.id === e.id ? active.draft : e);
    const boundsByDay=new Map([...grid.querySelectorAll('.study-calendar-day-body')].map(body=>{const r=body.getBoundingClientRect();return[body.dataset.day,{left:r.left,width:r.width,cssWidth:body.offsetWidth}];}));
    const columns = days.map((day, dayIndex) => {
      const column = doc.createElement("section"); column.className = "study-calendar-day";
      column.dataset.calendarDate = day;
      const heading = doc.createElement("h4");
      heading.textContent = `${day.slice(5).replace("-", "/")} ${new Intl.DateTimeFormat("zh-CN", { weekday: "short" }).format(localTime(day))}`;
      heading.setAttribute("aria-label", day);
      const body = doc.createElement("div"); body.className = "study-calendar-day-body"; body.dataset.day = day;
      body.style.height = `${1440 * pixelsPerMinute}px`;
      if (onDragPosition) {
        body.addEventListener("dragover", e => {
          if (pending) return;
          const position = point(e); if (!position) return;
          e.preventDefault(); onDragPosition({ ...position, minute: snapMinute(position.minute, step) });
        });
        body.addEventListener("dragleave", e => { if (!body.contains(e.relatedTarget)) onDragPosition(null); });
      }
      if (onSlotTap) {
        // Tap-to-place: touch screens cannot start an HTML drag between panes.
        body.addEventListener("click", e => {
          if (active || pending || e.target.closest?.(".study-calendar-event")) return;
          const position = point(e); if (!position) return;
          onSlotTap({ ...position, minute: snapMinute(position.minute, step) });
        });
      }
      for (let hour = 0; !fixedTimeAxis && hour < 24 && (dayIndex === 0 || onVisibleDay); hour++) {
        const tick = doc.createElement("span"); tick.className = "study-calendar-tick";
        tick.textContent = `${pad(hour)}:00`; tick.style.top = `${hour * 60 * pixelsPerMinute}px`; body.append(tick);
      }
      for (const segment of placeSegments(daySegments(shown, day),{preferredPositions:lanePreferences,activeId:active?.mode==='move'?active.draft.id:null,activeRatio:active?.columnRatio})) {
        const { event, startMinute, endMinute, column: lane, columns: lanes } = segment;
        const card = doc.createElement("article"); card.className = "study-calendar-event"; card.dataset.eventId = event.id;
        card.dataset.ppModule = 'eventBlock';
        card.dataset.ppKey = event.id;
        if (event.updated_at) card.dataset.ppVersion = event.updated_at;
        decorateEvent?.(card, event);
        const gutter = fixedTimeAxis ? 5 : dayIndex === 0 || onVisibleDay ? 38 : 5;
        Object.assign(card.style, { top: `${startMinute * pixelsPerMinute}px`, height: `${(endMinute - startMinute) * pixelsPerMinute}px`, left: `calc(${gutter}px + (100% - ${gutter}px) * ${lane / lanes})`, width: `calc((100% - ${gutter}px) / ${lanes})` });
        const bounds=boundsByDay.get(day);
        if(active?.mode==='move'&&!active.keyboard&&event.id===active.draft.id&&day===active.pointerDay&&bounds?.width){
          const inset=gutter/(bounds.cssWidth||bounds.width),width=(1-inset)/lanes;
          const previewWidth=Math.min(width,Math.max(.03,active.columnRatio-inset));
          const left=Math.max(inset,Math.min(1-previewWidth,active.columnRatio-previewWidth));
          card.style.left=`${left*100}%`;card.style.width=`${previewWidth*100}%`;card.style.zIndex='6';
        }
        const pixelHeight=(endMinute-startMinute)*pixelsPerMinute;
        card.style.setProperty('--calendar-event-height',`${pixelHeight}px`);
        card.classList.toggle("is-short", pixelHeight < 60);
        card.classList.toggle("is-tiny", pixelHeight < 24);
        card.classList.toggle("is-line", pixelHeight < 9);
        card.classList.toggle('is-selected',event.id===selectedEventId);card.tabIndex=0;
        card.addEventListener('click',e=>{if(e.target.closest('button'))return;selectedEventId=event.id;root.querySelectorAll('.study-calendar-event').forEach(n=>n.classList.toggle('is-selected',n.dataset.eventId===selectedEventId));card.focus({preventScroll:true});});
        card.addEventListener('pointerdown',e=>{
          if(!['touch','pen'].includes(e.pointerType)||e.target.closest('button')||selectedEventId!==event.id)return;
          begin(e,event,'move');
        });
        card.classList.toggle('is-dragging',Boolean(active&&!active.keyboard&&event.id===active.draft.id));
        if (eventSettings) card.classList.toggle("has-settings", true);
        card.classList.toggle("is-readonly", Boolean(event.readOnly));
        card.title = `${event.title || "未命名任务"} · ${event.start} — ${event.end}`;
        card.setAttribute('aria-label',card.title);
        const label = doc.createElement("span"); label.className = "study-calendar-event-title"; label.textContent = event.title || "未命名任务";
        const timing = doc.createElement("span"); timing.className = "study-calendar-event-time"; timing.textContent = `${event.start.slice(11)} – ${event.end.slice(11)}`;
        card.append(label, timing);
        const handles = [["move", "移动时间块"]];
        if (!segment.continuesBefore) handles.push(["resize_start", "调整开始时间"]);
        if (!segment.continuesAfter) handles.push(["resize_end", "调整结束时间"]);
        for (const [mode, text] of handles) {
          const handle = doc.createElement("button"); handle.type = "button"; handle.className = `study-calendar-handle is-${mode}`;
          if(mode==='move'&&active?.mode==='move'&&event.id===active.draft.id&&day===active.pointerDay){handle.style.width=`${active.gripWidth}px`;handle.style.zIndex='2';}
          handle.textContent = mode === "move" ? "⠿" : ""; handle.setAttribute("aria-label", `${text} ${event.title || ""}`);
          handle.disabled = event.readOnly || typeof onChange !== "function";
          handle.addEventListener("pointerdown", (e) => begin(e, event, mode)); card.append(handle);
          handle.addEventListener("keydown", async e => {
            if (handle.disabled || pending || active || !(e.key in NUDGE)) return;
            e.preventDefault();
            e.stopPropagation();
            try {
              const proposal = nudge(event, mode, e.key);
              active = { original: { ...event }, draft: proposal, mode, changed: true, valid: true, keyboard: true };
              feedback.show(`${proposal.start} 至 ${proposal.end}，回车保存，Escape取消`);
              paint(); root.focus();
            } catch (error) { feedback.show(error.message, {error:true}); }
          });
        }
        if (eventSettings) card.append(eventSettings(event));
        body.append(card);
      }
      if (dayHeader) {
        const header = doc.createElement("header"); header.className = "study-calendar-column-header";
        header.append(heading, dayHeader(day)); column.append(header, body);
      } else column.append(heading, body);
      return column;
    });
    if(active?.originCard?.isConnected&&!active.keyboard){
      // Preserve the original touch target and its ancestors across every
      // preview frame, including crossing into another date column.
      for(let i=0;i<columns.length;i++){
        const oldBody=grid.children[i].querySelector('.study-calendar-day-body');
        const freshBody=columns[i].querySelector('.study-calendar-day-body');
        const held=oldBody===active.originBody?active.originCard:null;
        let heldShown=false;
        for(const child of [...oldBody.children])if(child!==held)child.remove();
        for(const child of [...freshBody.children]){
          if(held&&child.dataset.eventId===held.dataset.eventId){
            heldShown=true;
            held.style.cssText=child.style.cssText;held.className=child.className;
            held.title=child.title;
            held.querySelector('.study-calendar-event-time').textContent=child.querySelector('.study-calendar-event-time').textContent;
            const grip=held.querySelector('.is-move'),freshGrip=child.querySelector('.is-move');
            grip.style.cssText=freshGrip.style.cssText;
          }else oldBody.append(child);
        }
        if(held&&!heldShown)held.style.visibility='hidden';
      }
    }else if(grid.children.length===columns.length){
      // Keep scroll-snap targets alive. Replacing the day columns lets some
      // browsers snap back to the first buffered day after releasing a handle.
      columns.forEach((column,index)=>grid.children[index].replaceChildren(...column.childNodes));
      grid.scrollLeft=scrollLeft;grid.scrollTop=scrollTop;
    }else grid.replaceChildren(...columns);
    if (showNow) paintNow();
    if(axisTrack)scrolled();
  }
  // Window listeners survive moving across event DOM nodes during repaint.
  const commit = async gesture => {
    pending = true; feedback.show("正在保存…");
    const before=[...lanePreferences];
    if(gesture.mode==='move'&&Number.isFinite(gesture.columnRatio)){lanePreferences.delete(gesture.draft.id);lanePreferences.set(gesture.draft.id,gesture.columnRatio);onLaneChange?.(Object.fromEntries(lanePreferences));}
    try {
      if(gesture.draft.start!==gesture.original.start||gesture.draft.end!==gesture.original.end)await onChange({ ...gesture.draft }, { mode: gesture.mode, previous: { ...gesture.original } });
      if (!disposed) { data = data.map(v => v.id === gesture.draft.id ? { ...gesture.draft } : v); feedback.show("已保存", {transient:true}); }
    } catch (error) {lanePreferences.clear();before.forEach(([id,value])=>lanePreferences.set(id,value));onLaneChange?.(Object.fromEntries(lanePreferences)); if (!disposed) feedback.show(error.message || "保存失败", {error:true}); }
    finally { pending = false; paint(); }
  };
  root.tabIndex = -1;
  // Pointer capture retargets the generated click to the grid. It belongs to
  // the completed gesture, not a new blank-area deselection or slot placement.
  const gestureClick=e=>{if(e.detail&&Date.now()<suppressClickUntil){e.preventDefault();e.stopImmediatePropagation();}};
  grid.addEventListener('click',gestureClick,true);
  const cleanup = [
    ()=>grid.removeEventListener('click',gestureClick,true),
    listen(grid,'click',e=>{if(e.target.closest('.study-calendar-event'))return;selectedEventId=null;root.querySelectorAll('.is-selected').forEach(n=>n.classList.remove('is-selected'));if(doc.activeElement?.closest?.('.study-calendar-event'))doc.activeElement.blur();}),
    listen(win, "pointermove", updatePointer),
    listen(win, "pointerup", async (e) => {
      if (!active || active.keyboard || e.pointerId !== active.pointerId) return;
      suppressClickUntil=Date.now()+100;
      const gesture = active; active = null;
      cancelFrame();
      grid.classList.remove("is-adjusting");
      if (!gesture.changed || !gesture.valid) { paint(); return; }
      await commit(gesture);
    }),
    listen(win, "pointercancel", (e) => { if (active?.pointerId === e.pointerId) stop(); }),
    listen(win, "keydown", e => {
      if (e.key === "Escape") stop();
      else if(active&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.target.closest?.('input,textarea,[contenteditable]')){e.preventDefault();stop();}
      else if (active?.keyboard && root.contains(doc.activeElement) && e.key === "Enter") { e.preventDefault(); const gesture = active; active = null; void commit(gesture); }
      else if (active?.keyboard && root.contains(doc.activeElement) && e.key in NUDGE) {
        e.preventDefault();
        try { active.draft = nudge(active.draft, active.mode, e.key); feedback.show(`${active.draft.start} 至 ${active.draft.end}，回车保存，Escape取消`); paint(); root.focus(); }
        catch (error) { feedback.show(error.message, {error:true}); }
      }
    }),
    listen(win, "blur", stop),
  ];
  function minimumScale() {
    const header=grid.querySelector('.study-calendar-column-header')||grid.querySelector('h4');
    return grid.clientHeight>0?Math.max(.02,(grid.clientHeight-(header?.offsetHeight||0))/1440):.3;
  }
  function updateZoomControl() {
    if(!scaleInput)return;
    const min=minimumScale();scaleInput.min=String(min*100);scaleInput.max=String(Math.max(1.8,min)*100);scaleInput.value=String(pixelsPerMinute*100);
    scaleInput.setAttribute('aria-valuetext',`${Math.round(pixelsPerMinute*100)}%${fitted?'，适应全天':''}`);
    scaleInput.parentElement.title=`时间比例尺 ${Math.round(pixelsPerMinute*100)}%；最小值适应全天`;
  }
  function setScale(value, clientY = grid.getBoundingClientRect().top + grid.clientHeight / 2) {
    if (disposed || active || pending) {if(!disposed)updateZoomControl();return false;}
    const min=minimumScale(),next = Math.min(Math.max(1.8,min), Math.max(min, Number(value)));
    fitted=Number.isFinite(next)&&Math.abs(next-min)<.00001;
    updateZoomControl();
    if (!Number.isFinite(next) || next === pixelsPerMinute) return false;
    const header=grid.querySelector('.study-calendar-column-header')||grid.querySelector('h4');
    const offset=clientY-grid.getBoundingClientRect().top-(header?.offsetHeight||0);
    const minute=(grid.scrollTop+offset)/pixelsPerMinute;
    pixelsPerMinute=next;root.style.setProperty('--calendar-hour-height',`${60*next}px`);
    if(axisTrack){axisTrack.style.height=`${1440*next}px`;[...axisTrack.children].forEach((tick,hour)=>tick.style.top=`${hour*60*next}px`);}
    // Touch targets must survive every pinch frame. Rebuilding the day DOM
    // disconnects the original touch target and stops real multi-frame gestures.
    for(const body of grid.querySelectorAll('.study-calendar-day-body')){
      body.style.height=`${1440*next}px`;
      [...body.querySelectorAll('.study-calendar-tick')].forEach((tick,hour)=>tick.style.top=`${hour*60*next}px`);
      const segments=daySegments(data,body.dataset.day);
      for(const card of body.querySelectorAll('.study-calendar-event')){
        const segment=segments.find(s=>s.event.id===card.dataset.eventId);if(!segment)continue;
        const height=(segment.endMinute-segment.startMinute)*next;
        card.style.top=`${segment.startMinute*next}px`;card.style.height=`${height}px`;card.style.setProperty('--calendar-event-height',`${height}px`);
        card.classList.toggle('is-short',height<60);card.classList.toggle('is-tiny',height<24);card.classList.toggle('is-line',height<9);
      }
    }
    if(showNow)paintNow();scrollToDay(visibleDay);grid.scrollTop=Math.max(0,minute*next-offset);retainedScrollTop=grid.scrollTop;scrolled();
    updateZoomControl();
    onScaleChange?.(next);return true;
  }
  if(scaleInput){
    cleanup.push(listen(fitButton,'click',()=>{if(active||pending)return;setScale(minimumScale());grid.scrollTop=retainedScrollTop=0;scrolled();}));
    if(win.ResizeObserver){const observer=new win.ResizeObserver(()=>{updateZoomControl();if(fitted||pixelsPerMinute<minimumScale())setScale(minimumScale());});observer.observe(grid);cleanup.push(()=>observer.disconnect());}
    cleanup.push(listen(scaleInput,'input',()=>setScale(Number(scaleInput.value)/100)));
    const wheel=e=>{if(active||pending)return;e.preventDefault();setScale(pixelsPerMinute*Math.exp(-e.deltaY*.002));};
    axis.addEventListener('wheel',wheel,{passive:false});cleanup.push(()=>axis.removeEventListener('wheel',wheel));
    let pinch=null,restoreAfterPinch=false;
    const startPinch=e=>{if(e.touches.length!==2||pending)return;if(active){if(active.keyboard)return;restoreAfterPinch=true;active=null;cancelFrame();grid.classList.remove('is-adjusting');feedback.show('');}const [a,b]=e.touches;pinch={distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),scale:pixelsPerMinute,centerY:(a.clientY+b.clientY)/2};e.preventDefault();e.stopPropagation();};
    const movePinch=e=>{if(!pinch||e.touches.length!==2)return;e.preventDefault();e.stopPropagation();const [a,b]=e.touches,center=(a.clientY+b.clientY)/2;let ratio=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/Math.max(1,pinch.distance);if(Math.abs(ratio-1)<.035&&Math.abs(center-pinch.centerY)>6)ratio=Math.exp((pinch.centerY-center)/240);setScale(pinch.scale*ratio,center);};
    const endPinch=e=>{pinch=null;if(!e.touches?.length&&restoreAfterPinch){restoreAfterPinch=false;paint();}};
    grid.addEventListener('touchstart',startPinch,{passive:false,capture:true});grid.addEventListener('touchmove',movePinch,{passive:false,capture:true});
    cleanup.push(()=>grid.removeEventListener('touchstart',startPinch,true),()=>grid.removeEventListener('touchmove',movePinch,true),listen(grid,'touchend',endPinch),listen(grid,'touchcancel',endPinch));
  }
  if (onVisibleDay || fixedTimeAxis) {
    cleanup.push(listen(grid, "scroll", scrolled), () => win.clearTimeout(scrollTimer));
  }
  if (onVisibleDay) {
    // Layout changes and scroll snap also emit scroll events. Only user input
    // may change the selected date; the resize observer restores that date.
    for (const type of ['wheel','pointerdown','touchstart']) {
      cleanup.push(listen(grid, type, () => { userScrolling = true; }));
    }
    cleanup.push(listen(grid, "keydown", event => {
      if (event.target !== grid || active || !["ArrowLeft","ArrowRight"].includes(event.key)) return;
      const day = days[days.indexOf(visibleDay) + (event.key === "ArrowRight" ? 1 : -1)];
      if (!day) return;
      event.preventDefault();
      scrollToDay(day);
      onVisibleDay(day);
    }));
    if (win.ResizeObserver) {
      let width = -1;
      const observer = new win.ResizeObserver(() => {
        if (!grid.clientWidth || grid.clientWidth === width) return;
        width = grid.clientWidth;
        if (!active) scrollToDay(visibleDay);
      });
      observer.observe(grid);
      cleanup.push(() => observer.disconnect());
    }
    // The workspace moves the existing panel into a rebuilt BSP leaf. A DOM
    // detach resets scroll offsets even when its final dimensions are unchanged,
    // so ResizeObserver alone cannot recover the selected day.
    if (win.MutationObserver && win.requestAnimationFrame) {
      let restoreFrame;
      const observer = new win.MutationObserver(records => {
        if (!records.some(record => [...record.addedNodes].some(node => node === root || node.contains?.(root)))) return;
        win.cancelAnimationFrame(restoreFrame);
        restoreFrame = win.requestAnimationFrame(() => {
          if (disposed || active || !root.isConnected || !grid.clientWidth) return;
          scrollToDay(visibleDay);
          grid.scrollTop = retainedScrollTop;
          scrolled();
        });
      });
      observer.observe(doc, {childList:true,subtree:true});
      cleanup.push(() => { observer.disconnect(); win.cancelAnimationFrame(restoreFrame); });
    }
  }
  if (showNow) {
    const timer = win.setInterval(paintNow, 30_000);
    cleanup.push(() => win.clearInterval(timer));
  }
  try { paint(); updateZoomControl(); } catch (error) { cleanup.forEach((fn) => fn()); root.remove(); throw error; }
  return {
    setScale,
    get scale() { return pixelsPerMinute; },
    scrollToDay,
    revealDay(day) {
      const index=days.indexOf(day);
      if (index<0) return false;
      const column=grid.children[index], left=column.offsetLeft-grid.children[0].offsetLeft;
      if (left>=grid.scrollLeft-1&&left+column.offsetWidth<=grid.scrollLeft+grid.clientWidth+1) return false;
      scrollToDay(day);return true;
    },
    scrollToMinute(minute) { retainedScrollTop = Math.max(0, minute * pixelsPerMinute - grid.clientHeight * .32); grid.scrollTop = retainedScrollTop; },
    getDraft() { return active?.changed && active.valid ? { ...active.draft } : null; },
    isBusy() { return Boolean(active || pending); },
    get scrollTop() { return grid.scrollTop; },
    set scrollTop(value) { retainedScrollTop = value; grid.scrollTop = value; },
    update(events) { if (disposed || active || pending) throw new Error("日历忙碌或已关闭"); days.forEach((day) => daySegments(events, day)); data = events.map((e) => ({ ...e })); paint(); },
    dispose() { disposed = true; feedback.dispose(); active = null; cancelFrame(); cleanup.forEach((fn) => fn()); root.remove(); },
  };
}
