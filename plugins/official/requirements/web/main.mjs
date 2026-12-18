/** REQ-APP-002: edit local requirements and display the host's evidence references. */
import {renderMarkdown} from '/platform/web/study/studyMarkdown.mjs';
import {createTreeWorkspace} from '/platform/web/treeWorkspace.mjs';
import {treeExchange,treeRows,toneNode} from '/platform/web/components/treeControls.mjs';
import {createLibrary} from '/platform/web/components/plan-library/index.mjs';
import {actionButton} from '/platform/web/components/button/index.mjs';
import {createToolbar} from '/platform/web/components/toolbar/index.mjs';
import {relationLoader} from '/platform/web/components/relation-badge/index.mjs';
import {confirmWorkbenchAction} from '/platform/web/components/dialogs.mjs';
import {createSearchBox} from '/platform/web/components/search-box/index.mjs';
const stages = new Map([
  ['OPEN', ['待定', 'var(--warning)']],
  ['DRAFT', ['草案', 'var(--view-accent)']],
  ['ACCEPTED', ['已确认', 'var(--accent)']],
  ['IN_PROGRESS', ['实施中', 'var(--accent)']],
  ['IMPLEMENTED', ['待验证', 'var(--warning)']],
  ['VERIFIED', ['已验证', 'var(--success)']],
  ['BLOCKED', ['阻塞', 'var(--danger)']],
  ['DEFERRED', ['暂缓', 'var(--text-muted)']],
  ['RESOLVED', ['已答', 'var(--success)']],
  ['SUMMARY', ['已总结', 'var(--text-muted)']],
  ['CLOSED', ['已回收', 'var(--text-muted)']],
]);
function stageFor(node) {
  if (node.req_id.startsWith('DISCUSS-') && (node.status === 'CLOSED' || node.title.startsWith('[已总结]'))) return 'SUMMARY';
  if (stages.has(node.status)) return node.status;
  const prefix = /^\[([^\]]+)\]/.exec(node.title)?.[1];
  if (prefix === 'DRAFT') return 'DRAFT';
  return [...stages].find(([, [label]]) => label === prefix)?.[0];
}

function requirementTitle(node) {
  const prefix = /^\[[^\]]+\]\s*/.exec(node.title);
  const bare = prefix ? node.title.slice(prefix[0].length) : node.title;
  const stage = stages.get(stageFor(node));
  const title = stage ? `[${stage[0]}] ${bare}` : node.title;
  return bare.startsWith(`${node.req_id} `) ? title : `${node.req_id} ${title}`;
}

export function mount(container, context) {
  const doc = container.ownerDocument;
  const abort = new AbortController();
  const state = context.state || {};
  const build = (tag, text) => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    return element;
  };
  const label = (text, control) => {
    const item = build('label', text + ' ');
    item.append(control);
    return item;
  };
  const listen = (element, event, handle) => element.addEventListener(event, handle, { signal: abort.signal });
  const page = build('section');
  page.className = 'pp-requirements study-tree-workspace is-browsing-tree';
  const stylesheet = build('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('./style.css', import.meta.url);
  page.append(stylesheet);

  const home = build('section');
  const viewer = build('section');
  const detail = build('section');
  const status = build('p');
  const exchange = treeExchange(page, context, '需求');
  home.className = 'pp-req-home';
  viewer.className = 'study-tree-viewer pp-requirements-tree';
  viewer.setAttribute('aria-label','需求节点');
  detail.className = 'pp-req-detail';
  status.className = 'study-tree-status';
  status.setAttribute('role','status');
  page.append(home,viewer,detail,status);
  container.replaceChildren(page);

  let session, tree, nodes = [], generation = 0, mode, editing, dirty = false, saving = false;
  let noticeTimer, picker, returnFocus, refreshPending=false;
  const btn = (label,icon,run)=>actionButton(doc,{label,icon,run});
  const say = (text='',kind='')=>{
    clearTimeout(noticeTimer);
    status.textContent=text;
    status.dataset.state=kind;
    if (text && !kind) noticeTimer=setTimeout(()=>say(),3200);
  };
  const run = async action=>{
    try { await action(); }
    catch (error) { if(!abort.signal.aborted) say(error.message,'error'); }
  };
  const library = createLibrary(home,{
    title:'需求管理', storageKey:'platplus.requirements.order',onError:e=>say(e.message,'error'),
    actions:[btn('新建需求树','plus',()=>showForm('tree')),exchange.importButton()],
    buttons:row=>[exchange.exportButton('导出需求树',{tree:row.id},say)],
    onOpen:id=>{state.treeId=id; state.showLibrary=false; run(refresh);}
  });
  function view(active) {
    for(const panel of [home,viewer,detail]) panel.hidden=active!==panel;
    if (active !== detail) {
      picker?.dispose(); picker=null;
      mode=null; editing=null; dirty=false;
      detail.replaceChildren();
    }
    say();
  }
  function back() {
    if(saving) return;
    const leave = () => {
      if (refreshPending) {
        refreshPending=false;
        const returnTo = mode==='read' ? null : editing;
        view(tree && !state.showLibrary ? viewer : home);
        if (returnTo && !state.showLibrary) showForm('read',returnTo);
        run(refresh);
        return;
      }
      if (mode==='edit' || mode==='move' || (mode==='create' && editing)) {
        showForm('read',editing);
        return;
      }
      view(tree && !state.showLibrary ? viewer : home);
      if(returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
    };
    if(!dirty) return leave();
    void confirmWorkbenchAction({document:doc,owner:page,title:'放弃未保存的修改？',
      message:'返回后，这份草稿会丢失。',confirmLabel:'放弃修改',signal:abort.signal}).then(ok=>{if(ok) leave();});
  }
  function treeHome() {
    state.showLibrary=true;
    view(home);
    session?.dispose(); session=null;
    viewer.replaceChildren();
  }
  function parentChoices(exclude) {
    const skipped = new Set(exclude ? [exclude] : []);
    const list = [];
    // requirement.list returns parents before children.
    for(const node of nodes) {
      if(skipped.has(node.parent_id)) skipped.add(node.req_id);
      else if(!skipped.has(node.req_id)) list.push({id:node.req_id,label:node.req_id,description:node.title});
    }
    return [{id:'',label:'根级',description:tree.title},...list];
  }
  function parentPicker(name, current='', exclude) {
    const options=parentChoices(exclude);
    picker=createSearchBox({document:doc,placeholder:'根级',ariaLabel:name,fill:true,
      getOptions:q=>options.filter(item=>(item.label+item.description).toLowerCase().includes(q.toLowerCase())),
      onSelect:()=>{dirty=true;}});
    picker.setValue(current);
    return label(name,picker.element);
  }
  function parentId() {
    const value = picker.input.value.trim();
    if (value && value!=='根级' && !nodes.some(row=>row.req_id===value)) throw new Error('请从候选列表选择需求编号');
    return value==='根级' ? '' : value;
  }
  function save(button, fn, text) {
    if (saving) return;
    saving=true;
    button.disabled=true;
    run(async()=>{
      const result=await fn();
      dirty=false; refreshPending=false;
      if(result.tree) { state.treeId=result.tree.id; state.showLibrary=false; }
      const key=result.node?.req_id;
      const previous=mode;
      mode=null;
      await refresh(key);
      if(key) showForm('read',nodes.find(row=>row.req_id===key) || result.node);
      if(previous==='read' && key) detail.querySelector('article')?.scrollTo(0,detail.querySelector('article').scrollHeight);
      say(text);
    }).finally(()=>{saving=false;button.disabled=false;});
  }
  function submit(form,name,fn,text) {
    const button=build('button',name);
    button.className='primary';
    form.append(button);
    form.onsubmit=e=>{e.preventDefault(); save(button,fn,text);};
  }
  function field(tag,max,value='') {
    const input=build(tag);
    input.maxLength=max;
    input.value=value;
    input.required=true;
    return input;
  }
  function writeForm(content,node) {
    const form=build('form');
    const title=field('input',500,mode==='edit'?node.title:'');
    if(mode==='tree') {
      form.append(label('树名称',title));
      submit(form,'创建需求树',()=>context.call('tree.create',{args:{title:title.value}}),'已创建需求树');
    } else if(mode==='move') {
      form.append(parentPicker('移动到',node.parent_id??'',node.req_id));
      submit(form,'移动需求',()=>{
        const id=parentId();
        if(id===(node.parent_id??'')) throw new Error('请选择另一个父需求');
        return context.call('requirement.move',{this:node.req_id,expected:node.revision,args:id?{parent_id:id}:{}});
      },'位置已更新');
    } else {
      const id=field('input',80);
      id.placeholder='REQ-APP-001 或 Q-APP-001';
      if(mode==='create') form.append(label('需求编号',id),parentPicker('父需求',node?.req_id));
      const body=field('textarea',200000,mode==='edit'?node.content_md:'');
      body.required=false;
      body.rows=12;
      form.append(label('需求标题',title),label('正文 Markdown',body));
      submit(form,'保存需求',()=>{
        const args={title:title.value,content_md:body.value};
        if(mode==='edit') return context.call('requirement.edit',{this:node.req_id,expected:node.revision,args});
        const parent=parentId();
        return context.call('requirement.create',{args:{...args,req_id:id.value.trim(),tree_id:tree.id,
          ...(parent?{parent_id:parent}:{})}});
      },'需求已保存');
    }
    content.append(form);
    form.querySelector('input')?.focus();
  }
  function renderDiscussion(content,node) {
    const discussion=build('section');
    discussion.setAttribute('aria-label','讨论记录');
    discussion.className='pp-rounds';
    const rounds=node.discussion;
    content.append(discussion);
    for (const round of rounds) {
      const block=build('section');
      block.append(build('h3','第 '+round.number+' 轮'));
      for (const [heading,value] of [['本轮问题',round.question],['用户回复',round.reply],['Agent 回复',round.response]]) {
        if(!value) continue;
        const detail=build('div');
        renderMarkdown(value,detail);
        block.append(build('h4',heading),detail);
      }
      discussion.append(block);
    }
    if (node.discussionConclusion) {
      const outcome=build('div');
      renderMarkdown(node.discussionConclusion,outcome);
      discussion.append(build('h3','结论'),outcome);
    }
    if(node.questionStatus==='OPEN') {
      const latest=rounds.at(-1);
      const choices=latest.response ? [['next','开启下一轮'],['conclusion','记录已确认结论']]
        : latest.reply ? [['response','记录 Agent 回复']] : [['reply','回复或追问']];
      const form=build('form'), select=build('select'), text=field('textarea',200000);
      for(const [value,name] of choices) {const opt=build('option',name);opt.value=value;select.append(opt);}
      text.rows=4;
      form.append(label('讨论操作',select),label('本轮内容',text));
      submit(form,'保存本轮内容',()=>context.call('discussion.append',{this:node.req_id,expected:node.revision,
        args:{round:latest.number,section:select.value,text:text.value}}),'讨论已保存');
      discussion.append(form);
    }
  }
  function evidenceList(node) {
    const evidence = JSON.parse(node.evidence || '[]');
    if (!evidence.length) return null;
    const sources = build('ul');
    sources.className = 'pp-requirement-evidence';
    sources.setAttribute('aria-label', `${node.req_id} 的来源`);
    for (const ref of evidence) {
      const suffix = { deleted: '（来源已删除）', unavailable: '（来源暂不可用）' }[ref.state] || '';
      const source = build('li', `${ref.title || ref.key}${suffix}`);
      source.title = `${ref.plugin}:${ref.key}`;
      sources.append(source);
    }
    return sources;
  }

  function showForm(next,node=null) {
    if(!detail.hidden && dirty && next!=='read') { say('请先保存本轮内容或返回。','error');return; }
    if(detail.hidden) returnFocus=doc.activeElement;
    picker?.dispose(); picker=null;
    view(detail);
    editing=node; mode=next; dirty=false;
    const content=build('article');
    const controls=[];
    const backButton=btn('返回','back',back);
    const heading={tree:'新建需求树',create:'新建需求',edit:'编辑需求',move:'移动需求',intro:tree?.title};
    if(mode==='read') {
      const stage=stages.get(stageFor(node));
      const tag=build('span',node.req_id+' · '+(stage?.[0]||'未标注状态'));
      tag.className='pp-rel-badge';
      if(stage) tag.style.setProperty('--tone',stage[1]);
      const headingText=node.title.replace(/^\[[^\]]+\]\s*/,'').replace(new RegExp('^'+node.req_id+'\\s*'),'');
      content.append(tag,build('h2',headingText||node.req_id));
      const evidence=evidenceList(node);
      if(evidence) content.append(build('h3','关联来源'),evidence);
      const hasDiscussion=!!node.discussion?.length;
      if(!hasDiscussion) controls.push(btn('编辑需求','edit',()=>showForm('edit',node)));
      controls.push(btn('新增子需求','plus',()=>showForm('create',node)),
        btn('移动需求','next',()=>showForm('move',node)),
        exchange.exportButton('导出所选节点',{tree:tree.id,node:node.req_id},say));
      if(!node.req_id.startsWith('Q-')) {
        const remove=btn('删除需求','delete',async button=>{
          if(dirty || saving) return;
          const ok=await confirmWorkbenchAction({document:doc,owner:page,title:'删除需求',
            message:node.req_id+' · '+node.title,signal:abort.signal});
          if(ok) save(button,()=>context.call('requirement.delete',{this:node.req_id,expected:node.revision,args:{confirm:true}}),'需求已删除');
        });
        remove.disabled=!!evidence || nodes.some(child=>child.parent_id===node.req_id);
        if(remove.disabled) remove.title='请先处理子需求和关联来源';
        controls.push(remove);
      }
      if(hasDiscussion) renderDiscussion(content,node);
      else {
        const md=build('div');
        const text=node.content_md.replace(/^\s*\x60\x60\x60(?:yaml|yml)\s*\n[\s\S]*?\n\x60\x60\x60\s*/i,'');
        const first=text.match(/^# (.+)(?:\n|$)/);
        const heading=first?.[1].trim().replace(/（(?:待定|已总结|已回收|已答)）$/,'');
        const duplicate=first && [node.title,headingText,node.req_id+' '+headingText].includes(heading);
        renderMarkdown((duplicate?text.slice(first[0].length):text).trim() || '暂无正文',md);
        content.append(md);
      }
      const raw=build('details');
      raw.append(build('summary','查看正文 Markdown'),build('pre',node.content_md));
      content.append(raw);
    } else content.append(build('h2',heading[mode]));
    detail.replaceChildren(createToolbar(doc,{label:'需求操作',left:[backButton],center:controls}),content);
    if(mode==='intro') {
      const md=build('div');
      renderMarkdown(tree.content_md,md);
      content.append(md);
    } else if(mode!=='read') writeForm(content,node);
    if(mode==='read'||mode==='intro') backButton.focus({preventScroll:true});
  }
  function draw(previous, key) {
    session?.dispose();
    const {roots}=treeRows(nodes,row=>({id:row.req_id,parent_id:row.parent_id,title:requirementTitle(row)}));
    const toolbarActions=[btn('新建需求','plus',()=>showForm('create'))];
    if(tree.content_md) toolbarActions.push(btn('需求树说明','help',()=>showForm('intro')));
    const folded=new Set(previous?.collapsed || (nodes.length>16?nodes.map(n=>n.parent_id).filter(Boolean):[]));
    if(key) {
      const byKey=new Map(nodes.map(n=>[n.req_id,n]));
      let current=byKey.get(key);
      while(current?.parent_id){folded.delete(current.parent_id);current=byKey.get(current.parent_id);}
    }
    session=createTreeWorkspace(viewer,{
      roots,title:tree.title,renderMarkdown,minScale:0.92,searchText:row=>row.data.content_md,showRefresh:false,toolbarActions,
      initialMode:previous?.mode || (container.clientWidth<540?'outline':'graph'),initialRoot:previous?.root,
      initialState:{...previous,collapsed:[...folded],selectedId:key??previous?.selectedId},
      loadRelations:relationLoader(context,'requirement'),
      onOpenNode:row=>showForm('read',row.data),onBack:treeHome,
      decorateNode(el,{data:node}) {
        el.dataset.ppModule='requirement';
        el.dataset.ppKey=node.req_id;
        const stage=stageFor(node);
        if(stage) {el.dataset.requirementStatus=stage;toneNode(el,stages.get(stage)[1]);}
      },
      renderOutlineDetail:row=>evidenceList(row.data)
    });
  }
  async function refresh(key) {
    const token=++generation;
    if (dirty || (mode && mode!=='read')) {
      refreshPending=true;
      if(dirty) say('数据已有更新。已保留草稿，保存时将检查版本。','error');
      return;
    }
    const {trees}=await context.call('tree.list',{write:false});
    if(abort.signal.aborted || token!==generation) return;
    const active=trees.find(t=>t.id===state.treeId) || (trees.length===1?trees[0]:null);
    const result=active ? await context.call('requirement.list',{args:{tree_id:active.id},write:false}) : {nodes:[]};
    const pending=session?.waitForDetails();
    if(pending) await pending;
    if(abort.signal.aborted || token!==generation) return;
    library.update(trees.map(t=>({...t,name:t.title})),active?.id);
    if(dirty || (mode && mode!=='read')) {
      refreshPending=true;
      if(dirty) say('数据已有更新。已保留草稿，保存时将检查版本。','error');
      return;
    }
    const previous=tree?.id===active?.id?session?.getState():null;
    tree=active;
    nodes=result.nodes;
    if(!tree || state.showLibrary) {const explicit=state.showLibrary;treeHome();state.showLibrary=explicit;return;}
    state.treeId=tree.id;
    const current=mode==='read'?nodes.find(row=>row.req_id===editing?.req_id):null;
    if(!current) view(viewer);
    draw(previous,key);
    if(current && (current.revision!==editing?.revision || current.evidence!==editing?.evidence)) showForm('read',current);
  }
  listen(detail,'input',()=>{dirty=true;});
  listen(detail,'keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented) back();});
  view(home);
  run(refresh);
  return {dataChanged(){return run(refresh);},dispose(){
    abort.abort(); clearTimeout(noticeTimer); session?.dispose(); library.dispose(); exchange.dispose(); picker?.dispose();
  }};
}
