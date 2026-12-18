import {actionButton} from '../button/index.mjs';

const kinds = {task:['任务','--accent'], pomodoro:['番茄','--danger'], stopwatch:['秒表','--success'],
  requirement:['需求','--warning'], node:['导图','--accent']};
export function badge(doc, label, tone='--accent', run) {
  const el = doc.createElement(run ? 'button' : 'span');
  el.className = 'pp-rel-badge';
  el.style.setProperty('--tone', 'var(' + tone + ')');
  el.textContent = label;
  if (run) { el.type = 'button'; el.addEventListener('click', run); }
  return el;
}
export function relationLoader(context, module) {
  return async keys => {
    const items = [];
    for (let start = 0; start < keys.length; start += 500) {
      const result = await context.request('/api/v2/references/summary',
        {plugin: context.pluginId, module, keys:keys.slice(start, start+500)});
      items.push(...result.items);
    }
    return items;
  };
}

export function createRelations(doc, {load, keys, redraw, initial, onToggle}) {
  const panel = doc.createElement('div');
  panel.className = 'pp-rel-filter';
  panel.hidden = true;
  const selected = new Set(initial?.kinds ?? Object.keys(kinds));
  let index = null, serial = 0, dialog;
  const button = actionButton(doc, {icon:'link',label:'显示联动',run: () => toggle(panel.hidden)});
  button.setAttribute('aria-pressed','false');
  function message(text) {
    const note = doc.createElement('span');
    note.textContent = text;
    panel.replaceChildren(note);
  }
  async function toggle(active) {
    const id = ++serial;
    panel.hidden = !active;
    button.setAttribute('aria-pressed',String(active));
    index = null;
    redraw();
    onToggle?.(active);
    if (!active) return;
    message('正在查找关联…');
    try {
      const items = await load(keys);
      if (id !== serial) return;
      const available = Object.keys(kinds).filter(kind => items.some(row => row.links.some(link=>link.kind===kind)));
      if (!available.length) { message('当前范围暂无已保存的关联'); return; }
      index = new Map(items.map(row => [String(row.key),row]));
      panel.replaceChildren();
      for (const kind of available) {
        const chip = badge(doc, ...kinds[kind], () => {
          if (selected.has(kind)) selected.delete(kind); else selected.add(kind);
          chip.setAttribute('aria-pressed',String(selected.has(kind)));
          redraw();
        });
        chip.setAttribute('aria-pressed',String(selected.has(kind)));
        panel.append(chip);
      }
      redraw();
    } catch (error) { if (id === serial) message(error.message); }
  }
  function list(id) {
    const totals = index?.get(String(id))?.totals || {};
    return [...selected].filter(kind => kinds[kind] && index?.get(String(id))?.links.some(link=>link.kind===kind)).map(kind => {
      const {count, seconds} = totals[kind] || {count:'不可用'};
      const duration = seconds < 60 ? seconds + '秒' : Math.floor(seconds / 60) + '分';
      return {kind, title: kinds[kind][0] + ' ' + count + (seconds ? ' · ' + duration : ''), tone:kinds[kind][1]};
    });
  }
  function details(node) {
    dialog?.remove();
    const box = dialog = doc.createElement('dialog');
    box.className = 'pp-rel-details';
    box.setAttribute('aria-label', '节点联动');
    const title = doc.createElement('header');
    title.append(node.title, actionButton(doc,{icon:'close',label:'关闭',run:()=>box.close()}));
    box.append(title);
    for (const item of list(node.id)) {
      const ul = doc.createElement('ul');
      for (const link of index.get(node.id).links.filter(row => row.kind === item.kind)) {
        const li = doc.createElement('li');
        li.textContent = [link.title || link.key, {deleted:'来源已删除',unavailable:'来源不可用'}[link.state],
          ({running:'进行中',paused:'已暂停',completed:'已完成',done:'已完成',abandoned:'已放弃',
            pending:'待处理',cancelled:'已取消',open:'待处理',DRAFT:'草案',OPEN:'待定',ACCEPTED:'已确认',
            IN_PROGRESS:'实施中',IMPLEMENTED:'待验证',VERIFIED:'已验证',BLOCKED:'阻塞',DEFERRED:'暂缓',
            RESOLVED:'已答',CLOSED:'已回收'}[link.status] || link.status), link.seconds != null ? link.seconds + ' 秒' : ''].filter(Boolean).join(' · ');
        ul.append(li);
      }
      box.append(badge(doc,item.title,item.tone),ul);
    }
    doc.body.append(box);
    box.addEventListener('close',()=>box.remove(),{once:true});
    box.showModal();
  }
  function decorate(element,node,geometry) {
    if (!index) return;
    const labels = list(node.id);
    if (!labels.length) { element.classList.add('pp-rel-quiet'); return; }
    const open = event => { event.preventDefault(); event.stopPropagation(); details(node); };
    const text = labels.map(item => item.title).join('，');
    if (!geometry) {
      const control = badge(doc, text, labels[0].tone, open);
      control.style.gridColumn = '2';
      control.style.justifySelf = 'start';
      control.style.whiteSpace = 'normal';
      element.append(control);
      return;
    }
    const ns = 'http://www.w3.org/2000/svg';
    const g = doc.createElementNS(ns,'g');
    g.setAttribute('class','wb-tree-node-control pp-rel-link');
    g.setAttribute('role','button');
    g.setAttribute('tabindex','0');
    g.setAttribute('aria-label','查看联动 ' + text);
    g.setAttribute('transform','translate(10,' + (geometry.height-28) + ')');
    g.addEventListener('click',open);
    g.addEventListener('keydown',event => { if (['Enter',' '].includes(event.key)) open(event); });
    const rect = doc.createElementNS(ns,'rect');
    rect.setAttribute('height','22'); rect.setAttribute('rx','10');
    rect.setAttribute('width',String(geometry.width - 20));
    rect.style.fill = 'color-mix(in srgb,var(' + labels[0].tone + ') 19%,var(--panel))';
    const label = doc.createElementNS(ns,'text');
    label.setAttribute('x','8'); label.setAttribute('y','16');
    label.textContent = text.length > 24 ? labels[0].title + ' 等 ' + labels.length + ' 类' : text;
    g.append(rect,label);
    element.append(g);
  }
  return {button,panel,decorate,
    // A background refresh must not close the details the user is reading.
    waitForClose:()=>dialog?.open ? new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true})) : null,
    has:id=>!!list(id).length,
    start:()=>{ if(initial?.active) void toggle(true); },
    state:()=>({active:!panel.hidden,kinds:[...selected]}),
    dispose(){ serial++; dialog?.close(); dialog?.remove(); }};
}
