// SPDX-License-Identifier: GPL-3.0-or-later
/** Source-first Mermaid editing. Unsupported grammar is never rewritten. */
export const DIAGRAM_TEMPLATES = Object.freeze({
  flowchart: 'flowchart TD\n  n1["开始"]\n  n2{"是否完成"}\n  n3("结束")\n  n1 --> n2\n  n2 -->|是| n3\n',
  state: 'stateDiagram-v2\n  state "待机" as n1\n  state "运行" as n2\n  n1 --> n2 : 启动\n  n2 --> n1 : 停止\n',
  sequence: 'sequenceDiagram\n  participant n1 as 用户\n  participant n2 as 系统\n  n1->>n2: 发送请求\n  n2-->>n1: 返回结果\n',
  mindmap: 'mindmap\n  n1((学习计划))\n    n2[章节树图]\n    n3[卡片复习]\n',
  class: 'classDiagram\n  class Vehicle {\n    +String name\n    +start()\n  }\n  Vehicle <|-- Car\n',
  er: 'erDiagram\n  USER ||--o{ NOTE : owns\n  USER {\n    int id PK\n    string name\n  }\n  NOTE {\n    int id PK\n    string title\n  }\n',
  gantt: 'gantt\n  title 计划\n  dateFormat YYYY-MM-DD\n  section 开发\n  设计 :a1, 2026-11-01, 3d\n  验证 :after a1, 2d\n',
  pie: 'pie title 分类\n  "完成" : 60\n  "待办" : 40\n',
});
export const DOCUMENT_LIMIT = 100000;
const ID = '[A-Za-z_][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*';
const RESERVED = new Set(['end','subgraph','graph','flowchart','state','participant','actor','direction']);
const copy = value => structuredClone(value);
export const NODE_SHAPES = Object.freeze({rect:['[',']'],round:['(',')'],circle:['((', '))'],diamond:['{','}'],subroutine:['[[',']]'],stadium:['([','])'],cylinder:['[(',')]'],hexagon:['{{','}}'],'double-circle':['(((',')))']});
export function encodeLabel(value) {
  return String(value).replace(/[&<>"#|\r\n]/g, ch => ch==='\n' ? '<br/>' : ch==='\r' ? '' : `#${ch.charCodeAt(0)};`);
}
function decodeLabel(value) {
  return String(value).replace(/^"([\s\S]*)"$/, '$1').replace(/<br\s*\/?\s*>/gi,'\n').replace(/#quot;/g,'"').replace(/#(\d+);/g, (_,n)=>String.fromCharCode(Number(n)));
}
function nodeToken(raw) {
  const text=raw.trimStart(), match=new RegExp(`^(${ID})`).exec(text);
  if(!match || RESERVED.has(match[1])) return null;
  const id=match[1]; let used=id.length;
  const space=/^\s*/.exec(text.slice(used))[0]; used+=space.length;
  const shapes=Object.entries(NODE_SHAPES).map(([kind,[open,close]])=>[open,close,kind]).sort((a,b)=>b[0].length-a[0].length);
  const shape=shapes.find(([open])=>text.slice(used).startsWith(open));
  if(!shape) return {node:{id,label:id,shape:'rect'},used:used-space.length,explicit:false};
  const [open,close,kind]=shape; let quoted=false,end=-1;
  for(let i=used+open.length;i<text.length;i++){
    if(text[i]==='"')quoted=!quoted;
    if(!quoted&&text.slice(i).startsWith(close)){end=i;break;}
  }
  if(end<0)return null;
  const label=text.slice(used+open.length,end);
  if(/[\[\]{}]/.test(label.replace(/^"[\s\S]*"$/,'')))return null;
  if(/<\/?(?!br\s*\/?\s*>)[A-Za-z]/i.test(label))return null;
  return {node:{id,label:decodeLabel(label),shape:kind},used:end+close.length,explicit:true};
}

export function parseMermaidDocument(raw) {
  const source=String(raw??'');
  const model={source,kind:'unknown',direction:'TD',nodes:[],edges:[],comments:[],positions:Object.create(null),issues:[],editable:false};
  if(source.length>DOCUMENT_LIMIT){model.issues.push('源码超过可视编辑长度限制');return model;}
  const lines=source.replace(/\r\n/g,'\n').split('\n'), statements=[];
  for(let i=0;i<lines.length;i++){
    const text=lines[i].trim(); if(!text)continue;
    if(text.startsWith('%% wb-layout:v1 ')){
      try {
        const layout=JSON.parse(text.slice(16));
        for(const [id,point] of Object.entries(layout))if(new RegExp(`^${ID}$`).test(id)&&Array.isArray(point)&&point.length===2&&point.every(n=>Number.isFinite(n)&&Math.abs(n)<=100000))model.positions[id]=point;
      }catch{model.issues.push(`第 ${i+1} 行：画布位置记录损坏`);} continue;
    }
    if(text.startsWith('%%')&&!text.startsWith('%%{')){model.comments.push(lines[i]);continue;}
    statements.push({text:text.replace(/;\s*$/,''),indent:lines[i].match(/^\s*/)[0].replace(/\t/g,'  ').length,line:i+1});
  }
  const first=statements.shift()?.text||'';
  const flow=/^(flowchart|graph)\s+(TD|TB|LR|RL|BT)$/.exec(first);
  model.kind=flow?'flowchart':first==='stateDiagram-v2'?'state':first==='sequenceDiagram'?'sequence':first==='mindmap'?'mindmap':'unknown';
  if(flow)model.direction=flow[2];
  if(model.kind==='unknown'){model.issues.push('此语法保留完整源码，请使用源码与预览模式');return model;}
  const nodes=new Map(), issue=(line)=>model.issues.push(`第 ${line} 行包含暂不支持可视编辑的语法`);
  const ensure=(node,explicit=true)=>{if(explicit||!nodes.has(node.id))nodes.set(node.id,{...nodes.get(node.id),...node});};
  const edge=(from,to,label='',style='solid')=>model.edges.push({id:`edge${model.edges.length+1}`,from,to,label,style});
  let stack=[];
  for(const {text,indent,line} of statements){
    if(model.kind==='flowchart'){
      let rest=text,token=nodeToken(rest); if(!token){issue(line);continue;}
      ensure(token.node,token.explicit); rest=rest.trimStart().slice(token.used).trimStart(); let from=token.node.id;
      while(rest){
        const link=/^(-->|-\.->|==>|---)\s*(?:\|([^|]*)\|\s*)?/.exec(rest);
        if(!link){issue(line);break;}
        rest=rest.slice(link[0].length); token=nodeToken(rest);
        if(!token){issue(line);break;}
        ensure(token.node,token.explicit);
        edge(from,token.node.id,decodeLabel(link[2]||''),link[1]==='-.->'?'dashed':link[1]==='==>'?'thick':link[1]==='---'?'line':'solid');
        from=token.node.id;rest=rest.trimStart().slice(token.used).trimStart();
      }
    }else if(model.kind==='sequence'){
      const participant=new RegExp(`^(participant|actor)\\s+(${ID})(?:\\s+as\\s+(.+))?$`).exec(text);
      if(participant){ensure({id:participant[2],label:decodeLabel(participant[3]||participant[2]),shape:participant[1]});continue;}
      const message=new RegExp(`^(${ID})\\s*(-->>|->>)\\s*(${ID})\\s*:\\s*(.*)$`).exec(text);
      if(!message){issue(line);continue;}
      ensure({id:message[1],label:message[1],shape:'participant'},false);ensure({id:message[3],label:message[3],shape:'participant'},false);
      edge(message[1],message[3],decodeLabel(message[4]),message[2]==='-->>'?'dashed':'solid');
    }else if(model.kind==='state'){
      const state=new RegExp(`^state\\s+"([^"\\n]*)"\\s+as\\s+(${ID})$`).exec(text);
      if(state){ensure({id:state[2],label:decodeLabel(state[1]),shape:'round'});continue;}
      const transition=new RegExp(`^(${ID}|\\[\\*\\])\\s*-->\\s*(${ID}|\\[\\*\\])(?:\\s*:\\s*(.*))?$`).exec(text);
      if(!transition){issue(line);continue;}
      const from=transition[1]==='[*]'?'__start':transition[1],to=transition[2]==='[*]'?'__finish':transition[2];
      ensure({id:from,label:from==='__start'?'开始':from,shape:from==='__start'?'start':'round'},false);
      ensure({id:to,label:to==='__finish'?'结束':to,shape:to==='__finish'?'finish':'round'},false);
      edge(from,to,decodeLabel(transition[3]||''));
    }else{
      if(/::|^%%|^direction\b/.test(text)){issue(line);continue;}
      let token=nodeToken(text);
      if(!token||token.used!==text.length){
        if(/[\[\](){}<>]/.test(text)){issue(line);continue;}
        token={node:{id:`m${nodes.size+1}`,label:decodeLabel(text),shape:'rect'},used:text.length};
      }
      if(nodes.has(token.node.id)){issue(line);continue;}
      while(stack.length&&stack.at(-1).indent>=indent)stack.pop();
      if(!stack.length&&nodes.size){issue(line);continue;}
      const parent=stack.at(-1)?.id||null;ensure({...token.node,parent});if(parent)edge(parent,token.node.id);
      stack.push({id:token.node.id,indent});
    }
  }
  model.nodes=[...nodes.values()];
  if(model.nodes.length>200||model.edges.length>400)model.issues.push('图表超过可视编辑的 200 节点/400 连线限制');
  model.editable=model.issues.length===0;
  return model;
}

export function serializeMermaidDocument(model) {
  if(!model.editable)throw new Error('复杂源码不能进行有损的可视转换');
  const label=node=>`"${encodeLabel(node.label)}"`, lines=[...model.comments];
  if(Object.keys(model.positions).length)lines.push('%% wb-layout:v1 '+JSON.stringify(model.positions));
  if(model.kind==='flowchart'){
    lines.push('flowchart '+model.direction);
    for(const n of model.nodes){const pair=NODE_SHAPES[n.shape]||NODE_SHAPES.rect;lines.push(`  ${n.id}${pair[0]}${label(n)}${pair[1]}`);}
    for(const e of model.edges){const op=e.style==='dashed'?'-.->':e.style==='thick'?'==>':e.style==='line'?'---':'-->';lines.push(`  ${e.from} ${op}${e.label?'|'+encodeLabel(e.label)+'|':''} ${e.to}`);}
  }else if(model.kind==='sequence'){
    lines.push('sequenceDiagram');for(const n of model.nodes)lines.push(`  ${n.shape==='actor'?'actor':'participant'} ${n.id} as ${encodeLabel(n.label)}`);
    for(const e of model.edges)lines.push(`  ${e.from}${e.style==='dashed'?'-->>':'->>'}${e.to}: ${encodeLabel(e.label)}`);
  }else if(model.kind==='state'){
    lines.push('stateDiagram-v2');for(const n of model.nodes)if(!['start','finish'].includes(n.shape))lines.push(`  state ${label(n)} as ${n.id}`);
    for(const e of model.edges)lines.push(`  ${e.from==='__start'?'[*]':e.from} --> ${e.to==='__finish'?'[*]':e.to}${e.label?' : '+encodeLabel(e.label):''}`);
  }else if(model.kind==='mindmap'){
    lines.push('mindmap');const visited=new Set();
    const visit=(n,depth)=>{if(visited.has(n.id))throw new Error('思维导图不能形成环');visited.add(n.id);const pair=NODE_SHAPES[n.shape]||NODE_SHAPES.rect;lines.push('  '.repeat(depth)+n.id+pair[0]+label(n)+pair[1]);for(const child of model.nodes.filter(x=>x.parent===n.id))visit(child,depth+1);};
    for(const n of model.nodes.filter(x=>!x.parent))visit(n,1);
  }else throw new Error('当前图类只能编辑源码');
  return lines.join('\n')+'\n';
}

/** Atomic source command: rejection leaves the original string untouched. */
export function applyMermaidCommand(source, command) {
  const m=parseMermaidDocument(source);if(!m.editable)throw new Error(m.issues[0]);
  if(m.kind!=='sequence'&&command.type!=='layout'&&command.positions)for(const n of m.nodes){const p=command.positions[n.id];if(Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))m.positions[n.id]=p.map(v=>Math.round(Math.max(-100000,Math.min(100000,v))));}
  const find=id=>{const n=m.nodes.find(n=>n.id===id);if(!n)throw new Error('节点不存在');return n;};
  const id=command.id;
  if(command.type==='add'){
    if(m.nodes.length>=200)throw new Error('最多 200 个节点');
    let k=1;while(m.nodes.some(n=>n.id===`n${k}`))k++;
    const node={id:`n${k}`,label:command.label||'新节点',shape:command.shape||'rect'};
    if(m.kind==='mindmap'){node.parent=command.parent||m.nodes.find(n=>!n.parent)?.id||null;if(node.parent)find(node.parent);}
    m.nodes.push(node);if(command.position)m.positions[node.id]=command.position;
    if(node.parent)m.edges.push({id:'new',from:node.parent,to:node.id,label:'',style:'solid'});
  }else if(command.type==='move'){
    const node=find(id), point=command.position;
    if(!Array.isArray(point)||point.length!==2||!point.every(Number.isFinite))throw new Error('位置无效');
    if(m.kind==='sequence'){
      const order=m.nodes.filter(n=>n.id!==id);order.splice(Math.max(0,Math.min(order.length,Math.round((point[0]-50)/220))),0,node);m.nodes=order;
    }else m.positions[id]=point.map(n=>Math.round(Math.max(-100000,Math.min(100000,n))));
  }else if(command.type==='connect'){
    const from=find(command.from),to=find(command.to);
    if(m.kind==='mindmap'){
      if(from.id===to.id||!to.parent)throw new Error('不能把根节点挂到子节点，也不能连接自身');
      let p=from;while(p){if(p.id===to.id)throw new Error('不能形成循环父子关系');p=m.nodes.find(n=>n.id===p.parent);}
      to.parent=from.id;
    }else{
      if(m.edges.length>=400)throw new Error('最多 400 条连线');
      m.edges.push({id:'new',from:from.id,to:to.id,label:command.label||'',style:command.style||'solid'});
    }
  }else if(command.type==='edit'){
    const target=command.edge?m.edges.find(e=>e.id===id):find(id);if(!target)throw new Error('连线不存在');
    target.label=String(command.label??target.label);if(command.shape)target.shape=command.shape;if(command.style)target.style=command.style;
  }else if(command.type==='delete'){
    if(command.edge)m.edges=m.edges.filter(e=>e.id!==id);
    else{
      const remove=new Set([find(id).id]);
      if(m.kind==='mindmap'){for(let i=0;i<m.nodes.length;i++)for(const n of m.nodes)if(remove.has(n.parent))remove.add(n.id);}
      m.nodes=m.nodes.filter(n=>!remove.has(n.id));m.edges=m.edges.filter(e=>!remove.has(e.from)&&!remove.has(e.to));for(const key of remove)delete m.positions[key];
    }
  }else if(command.type==='direction'){
    if(!['TD','TB','LR','RL','BT'].includes(command.direction))throw new Error('方向无效');m.direction=command.direction;
  }
  else if(command.type==='layout')m.positions=Object.create(null);
  else if(command.type==='reorder-edge'){
    const index=m.edges.findIndex(e=>e.id===id);if(index<0)throw new Error('消息不存在');
    const [item]=m.edges.splice(index,1);m.edges.splice(Math.max(0,Math.min(m.edges.length,command.index)),0,item);
  }else throw new Error('不支持的绘图操作');
  return serializeMermaidDocument(m);
}

/** A history stores source text only, so code and canvas share undo/redo. */
export function createMermaidHistory(initial='') {
  let states=[String(initial)],index=0;
  return {get source(){return states[index];},get canUndo(){return index>0;},get canRedo(){return index<states.length-1;},
    commit(next){next=String(next);if(next===states[index])return;states=states.slice(0,index+1);states.push(next);if(states.length>80)states.shift();index=states.length-1;},
    undo(){if(index>0)index--;return states[index];},redo(){if(index<states.length-1)index++;return states[index];},
    reset(next){states=[String(next)];index=0;},snapshot(){return copy({states,index});}};
}
