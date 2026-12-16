// SPDX-License-Identifier: GPL-3.0-or-later
import {createDocumentTab,createWorkspaceModeCapsule} from '/platform/web/components/documentWorkspace.mjs';
import {createUiIcon} from '/platform/web/icons.mjs';
import {confirmWorkbenchAction} from '/platform/web/components/dialogs.mjs';
import {createMermaidPreview} from './mermaidRenderer.mjs';
import {createMermaidCanvas} from './mermaidCanvas.mjs';
import {DIAGRAM_TEMPLATES,NODE_SHAPES,parseMermaidDocument,applyMermaidCommand,createMermaidHistory,DOCUMENT_LIMIT} from './mermaidDocument.mjs';
import {createMermaidStore} from './mermaidStore.mjs';
import {createDiagramThumbnail,createMermaidShapeIcon} from './mermaidPalette.mjs';
import {MERMAID_TRANSFER,mermaidSnapshot,bindMermaidDrag,bindMermaidDrop,registerMermaidReceiver} from './mermaidBridge.mjs';

const copy={
  zh:{title:'Mermaid 绘图',new:'新建图表',import:'导入 Mermaid',export:'导出源码',back:'返回图表',save:'保存',undo:'撤销',redo:'重做',add:'添加节点（也可拖入画布）',edit:'编辑所选内容',connect:'连接：先选起点，再点此按钮和终点',delete:'删除所选内容',layout:'自动整理',canvas:'画布',source:'源码',preview:'预览',fit:'适应画布',in:'放大',out:'缩小',empty:'创建一张图，或导入已有 Mermaid 文件',name:'图表名称',type:'图表类型',cancel:'取消',ok:'确定',label:'文字',shape:'形状',line:'线条',solid:'实线',dashed:'虚线',thick:'粗线',plain:'无箭头',saved:'已保存',draft:'未保存',discard:'放弃未保存的修改？',discardBody:'可以先取消并保存或导出源码。',discardYes:'放弃修改',init:'启用图表存储',initBody:'图表将存入当前资料库，并随资料库一起备份。',choose:'请先选择节点或连线',connectHint:'请点击连线的终点，也可以从节点右侧圆点拖出连线',readonly:'此图包含高级语法。请使用源码编辑和官方预览，原文会完整保留。',help:'拖动节点调整位置，从右侧圆点拖出连线；双击节点或连线可编辑文字。自由位置仅在本画布保留，官方预览会自动排版。',flowchart:'流程图',state:'状态图',sequence:'时序图',mindmap:'思维导图',class:'类图（源码）',er:'实体关系图（源码）',gantt:'甘特图（源码）',pie:'饼图（源码）',ready:'拖动节点，或从圆点连线',loading:'正在读取图表…'},
  en:{title:'Mermaid diagrams',new:'New diagram',import:'Import Mermaid',export:'Export source',back:'Back to diagrams',save:'Save',undo:'Undo',redo:'Redo',add:'Add node (or drag onto canvas)',edit:'Edit selection',connect:'Connect: select start, then click here and the target',delete:'Delete selection',layout:'Auto layout',canvas:'Canvas',source:'Source',preview:'Preview',fit:'Fit',in:'Zoom in',out:'Zoom out',empty:'Create a diagram or import a Mermaid file',name:'Diagram name',type:'Diagram type',cancel:'Cancel',ok:'Apply',label:'Text',shape:'Shape',line:'Line',solid:'Solid',dashed:'Dashed',thick:'Thick',plain:'No arrow',saved:'Saved',draft:'Unsaved',discard:'Discard unsaved changes?',discardBody:'Cancel to save or export your source first.',discardYes:'Discard',init:'Enable diagram storage',initBody:'Diagrams will be stored and backed up with the current library.',choose:'Select a node or connection first',connectHint:'Click the target, or drag from the circle on a node',readonly:'Advanced syntax: use source editing and official preview. Your entire source is preserved.',help:'Drag nodes to move. Drag from a node’s right circle to connect. Double-click nodes or edges to edit text. Free positions are retained in this canvas; official preview uses automatic layout.',flowchart:'Flowchart',state:'State diagram',sequence:'Sequence diagram',mindmap:'Mind map',class:'Class diagram (source)',er:'Entity relationships (source)',gantt:'Gantt (source)',pie:'Pie (source)',ready:'Drag a node, or connect using its circle',loading:'Loading diagrams…'}
};
const styles=new WeakSet();
Object.assign(copy.zh,{title:'图表画板',templates:'选择图表开始绘制',documents:'我的图表',visual:'拖拽绘制',codeMode:'源码编辑',shapes:'图形',renameHint:'点击图名重命名',participant:'参与者',stateNode:'状态',topic:'主题',empty:'还没有保存的图表。选择下方模板即可开始。'});
Object.assign(copy.en,{title:'Diagram studio',templates:'Choose a diagram to start',documents:'My diagrams',visual:'Visual editing',codeMode:'Source editing',shapes:'Shapes',renameHint:'Click the title to rename',participant:'Participant',stateNode:'State',topic:'Topic',empty:'No saved diagrams yet. Choose a template below to start.'});
Object.assign(copy.zh,{node:'新节点',shape_rect:'矩形',shape_round:'圆角矩形',shape_circle:'圆形',shape_diamond:'判断',shape_subroutine:'子流程',shape_stadium:'开始 / 结束',shape_cylinder:'数据库',shape_hexagon:'准备','shape_double-circle':'双圆'});
Object.assign(copy.en,{node:'New node',shape_rect:'Rectangle',shape_round:'Rounded rectangle',shape_circle:'Circle',shape_diamond:'Decision',shape_subroutine:'Subroutine',shape_stadium:'Start / finish',shape_cylinder:'Database',shape_hexagon:'Preparation','shape_double-circle':'Double circle'});
Object.assign(copy.zh,{drag:'拖出整张图表',copy:'复制图表',rename:'重命名',remove:'删除图表',removeBody:'删除此图表子模块。已经复制到知识正文中的图表不受影响。'});
Object.assign(copy.en,{drag:'Drag entire diagram',copy:'Copy diagram',rename:'Rename',remove:'Delete diagram',removeBody:'Delete this diagram module. Copies embedded in Markdown remain intact.'});
function install(doc){if(styles.has(doc))return;for(const path of ['./mermaidDesigner.css','/platform/web/pluginWorkspace.css']){const url=new URL(path,import.meta.url).href;if(![...doc.querySelectorAll('link[rel="stylesheet"]')].some(n=>n.href===url)){const link=doc.createElement('link');link.rel='stylesheet';link.href=url;doc.head.append(link);}}styles.add(doc);}
export function renderMermaidDesigner(panel,context={}) {
  panel.dispose?.();const doc=panel.ownerDocument,win=doc.defaultView;install(doc);
  const abort=new win.AbortController(),signal=abort.signal,store=context.mermaidStore||createMermaidStore();
  const t=key=>copy[String(typeof context.locale==='function'?context.locale():context.locale||doc.documentElement.lang).startsWith('en')?'en':'zh'][key]||key;
  const make=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
  const root=make('section',null,'wb-mermaid-designer');root.tabIndex=-1;root.dataset.mermaidDesigner='true';panel.replaceChildren(root);
  let lastTouchActivation=-Infinity;
  root.addEventListener('click',e=>{if(e.isTrusted&&win.performance.now()-lastTouchActivation<800){e.preventDefault();e.stopImmediatePropagation();}},{capture:true,signal});
  let disposed=false,documents=[],current=null,base=null,history=null,mode='canvas',selection=null,canvas=null,preview=null,sourceArea=null,status=null,tab=null,saveButton=null,busy=false,loadId=0,viewAbort=null,viewReleases=[];
  const newId=()=>win.crypto?.randomUUID?.()||`mmd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const controls=new Map();
  const note=value=>{if(!disposed&&status)status.textContent=String(value?.message||value);};
  // Android WebView can omit compatibility click after a cancelled SVG gesture.
  // Activate a stationary touch on pointer-up and suppress its later native click.
  function touchActivate(b){
    let start=null,lastTouch=-Infinity;
    b.addEventListener('pointerdown',e=>{start=e.pointerType==='touch'?{id:e.pointerId,x:e.clientX,y:e.clientY}:null;});
    b.addEventListener('pointermove',e=>{if(start&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>7)start=null;});
    b.addEventListener('pointercancel',()=>start=null);
    b.addEventListener('pointerup',e=>{const p=start;start=null;if(!p||p.id!==e.pointerId||b.disabled||Math.hypot(e.clientX-p.x,e.clientY-p.y)>7)return;e.preventDefault();lastTouch=lastTouchActivation=win.performance.now();b.click();});
    b.addEventListener('click',e=>{if(e.isTrusted&&win.performance.now()-lastTouch<800){e.preventDefault();e.stopImmediatePropagation();}},true);
    return b;
  }
  function button(key,icon,action){const b=touchActivate(make('button'));b.type='button';b.title=t(key);b.setAttribute('aria-label',t(key));b.dataset.action=key;b.append(createUiIcon(doc,icon));b.addEventListener('click',()=>Promise.resolve().then(action).catch(note));return b;}
  const dirty=()=>current&&(base?.title!==current.title||base?.source!==history.source);
  const confirm=opts=>confirmWorkbenchAction({document:doc,owner:root,signal,cancelLabel:t('cancel'),...opts});
  const allowLeave=async()=>!dirty()||await confirm({title:t('discard'),message:t('discardBody'),confirmLabel:t('discardYes'),danger:true});
  function cleanupView(){viewAbort?.abort();for(const release of viewReleases.splice(0))release();canvas?.dispose();canvas=null;preview?.dispose();preview=null;sourceArea=null;tab=null;controls.clear();}
  function sourceChanged(){
    if(disposed||!current)return;current.source=history.source;
    const model=parseMermaidDocument(history.source);root.dataset.visualEditable=String(model.editable);canvas?.setSource(history.source);preview?.setSource(history.source);
    for(const key of ['add','edit','connect','delete','layout'])if(controls.has(key))controls.get(key).disabled=!model.editable;
    if(controls.has('undo'))controls.get('undo').disabled=!history.canUndo;if(controls.has('redo'))controls.get('redo').disabled=!history.canRedo;
    if(saveButton)saveButton.disabled=busy;
    tab?.setTitle(current.title+(dirty()?' •':''));note(!model.editable?t('readonly'):dirty()?t('draft'):t('saved'));
  }
  function command(value){const next=applyMermaidCommand(history.source,{...(value.type==='add'?{label:t('node')}:{}),...value,positions:canvas?.getPositions()});history.commit(next);if(sourceArea)sourceArea.value=next;sourceChanged();}
  function bindAddDrag(b,values={}) {
    let start=null,suppress=false;
    b.addEventListener('pointerdown',e=>{if(e.button===0&&canvas){start={x:e.clientX,y:e.clientY,id:e.pointerId};suppress=false;e.preventDefault();}},{signal:viewAbort.signal});
    win.addEventListener('pointermove',e=>{if(start&&e.pointerId===start.id&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>5){canvas?.beginAdd(e,values);suppress=true;start=null;}},{signal:viewAbort.signal});
    b.addEventListener('click',e=>{if(suppress){e.preventDefault();e.stopImmediatePropagation();suppress=false;}},true);
    const end=()=>{start=null;};
    win.addEventListener('pointerup',end,{signal:viewAbort.signal});win.addEventListener('pointercancel',end,{signal:viewAbort.signal});
  }
  function fieldsDialog(title,fields){
    if(disposed)return Promise.resolve(null);
    const dialog=make('dialog',null,'wb-confirm-dialog wb-mermaid-dialog'),form=make('form'),heading=make('h3',title);form.append(heading);form.method='dialog';
    const inputs=new Map();for(const field of fields){const label=make('label',field.label),input=make(field.options?'select':'input');input.name=field.key;if(field.options)for(const[value,text]of field.options){const opt=make('option',text);opt.value=value;input.append(opt);}input.value=field.value||'';if(!field.options){input.maxLength=field.key==='title'?150:3000;input.required=field.key==='title';}label.append(input);form.append(label);inputs.set(field.key,input);}
    const footer=make('footer'),cancel=make('button',t('cancel')),ok=make('button',t('ok'));cancel.type='button';ok.type='submit';ok.className='primary';footer.append(cancel,ok);form.append(footer);dialog.append(form);doc.body.append(dialog);
    return new Promise(resolve=>{
      let done=false;const finish=result=>{if(done)return;done=true;signal.removeEventListener('abort',close);dialog.remove();resolve(result);};const close=()=>finish(null);
      signal.addEventListener('abort',close,{once:true});cancel.onclick=close;dialog.addEventListener('cancel',e=>{e.preventDefault();close();});dialog.addEventListener('close',close);
      form.addEventListener('submit',e=>{e.preventDefault();if(!form.reportValidity())return;finish(Object.fromEntries([...inputs].map(([k,v])=>[k,v.value])));});
      if(dialog.showModal)dialog.showModal();else dialog.setAttribute('open','');inputs.values().next().value?.focus();
    });
  }
  async function create(){
    if(!await allowLeave())return;
    const answer=await fieldsDialog(t('new'),[{key:'title',label:t('name'),value:''},{key:'kind',label:t('type'),value:'flowchart',options:Object.keys(DIAGRAM_TEMPLATES).map(k=>[k,t(k)])}]);
    if(!answer||disposed)return;open({id:win.crypto?.randomUUID?.()||`mmd-${Date.now()}-${Math.random().toString(36).slice(2)}`,title:answer.title.trim(),source:DIAGRAM_TEMPLATES[answer.kind]},null);
  }
  async function createFromTemplate(kind){
    if(!await allowLeave()||disposed)return;
    const title=t(kind).replace(/（源码）| \(source\)/g,'');
    let name=title,index=2;while(documents.some(d=>d.title===name))name=title+' '+index++;
    open({id:newId(),title:name,source:DIAGRAM_TEMPLATES[kind]},null);
  }
  async function renameCurrent(){
    if(busy||!current)return;const id=current.id;
    const answer=await fieldsDialog(t('rename'),[{key:'title',label:t('name'),value:current.title}]);
    if(answer&&!disposed&&current?.id===id&&answer.title.trim()){current.title=answer.title.trim();sourceChanged();}
  }
  const importInput=make('input');importInput.type='file';importInput.accept='.mmd,.mermaid,text/plain';importInput.hidden=true;root.append(importInput);
  async function importFile(){if(await allowLeave())importInput.click();}
  importInput.addEventListener('change',async()=>{try{const f=importInput.files?.[0];importInput.value='';if(!f)return;if(f.size>DOCUMENT_LIMIT*4)throw new Error('Mermaid file is too large');const source=await f.text();if(disposed)return;if(source.length>DOCUMENT_LIMIT)throw new Error('Mermaid source is too long');open({id:win.crypto?.randomUUID?.()||`mmd-${Date.now()}-${Math.random().toString(36).slice(2)}`,title:f.name.replace(/\.(mmd|mermaid)$/i,''),source},null);}catch(error){note(error);}},{signal});
  function exportFile(){const blob=new win.Blob([history.source],{type:'text/plain;charset=utf-8'}),url=win.URL.createObjectURL(blob),a=make('a');a.href=url;a.download=current.title.replace(/[<>:"/\\|?*]/g,'_')+'.mmd';doc.body.append(a);a.click();a.remove();setTimeout(()=>win.URL.revokeObjectURL(url),1000);}
  async function save(){
    if(busy||!current)return;busy=true;sourceChanged();
    try{if(!store.initialized){if(!await confirm({title:t('init'),message:t('initBody'),confirmLabel:t('ok'),danger:false}))return;if(disposed)return;await store.initialize();}
      if(disposed)return;const snapshot={...current,source:history.source},saved=await store.save(snapshot,base);if(disposed)return;base=saved;const i=documents.findIndex(d=>d.id===saved.id);if(i<0)documents.push(saved);else documents[i]=saved;
    }catch(error){note(error);return;}finally{busy=false;if(!disposed&&saveButton)saveButton.disabled=false;}
    sourceChanged();
  }
  async function edit(){
    if(!selection){note(t('choose'));return;}const m=parseMermaidDocument(history.source),target=(selection.edge?m.edges:m.nodes).find(n=>n.id===selection.id);if(!target){note(t('choose'));return;}
    const source=history.source,fields=[{key:'label',label:t('label'),value:target.label}];
    if(selection.edge&&m.kind!=='mindmap')fields.push({key:'style',label:t('line'),value:target.style,options:(m.kind==='sequence'?['solid','dashed']:['solid','dashed','thick','line']).map(k=>[k,t(k==='line'?'plain':k)])});
    else if(!selection.edge&&m.kind==='flowchart')fields.push({key:'shape',label:t('shape'),value:target.shape,options:Object.keys(NODE_SHAPES).map(k=>[k,t('shape_'+k)])});
    const selected={...selection},answer=await fieldsDialog(t('edit'),fields);if(!answer||disposed)return;if(source!==history.source){note('Document changed; please select again');return;}command({type:'edit',...selected,...answer});
  }
  function setMode(next){mode=next;drawEditor();}
  function drawEditor(){
    cleanupView();viewAbort=new win.AbortController();const viewSignal=viewAbort.signal;root.replaceChildren(importInput);root.dataset.view='document';
    const model=parseMermaidDocument(history.source);
    const top=make('div',null,'wb-mermaid-tabs');tab=createDocumentTab(doc,{title:current.title,icon:'diagram',draggable:false,onActivate:renameCurrent,onClose:back});top.append(tab.element);root.append(top);
    const tabSurface=tab.element.querySelector('.wb-document-tab-surface');tabSurface.title=t('renameHint');touchActivate(tabSurface);touchActivate(tab.element.querySelector('.wb-document-tab-close'));
    const kindLabel=make('span',t(model.kind),'wb-mermaid-kind');top.append(kindLabel);
    const dragButton=button('drag','diagram',()=>{});top.append(dragButton);viewReleases.push(bindMermaidDrag(dragButton,()=>({id:current.id,title:current.title,source:history.source})));
    const toolbar=make('div',null,'wb-mermaid-toolbar'),left=make('div',null,'wb-mermaid-tools-side'),middle=make('div',null,'wb-mermaid-tools-middle');
    saveButton=button('save','save',save);left.append(button('back','back',back),saveButton);
    const actions=[['new','plus',create],['import','import',importFile],['export','export',exportFile],['undo','undo',()=>{history.undo();if(sourceArea)sourceArea.value=history.source;sourceChanged();}],['redo','redo',()=>{history.redo();if(sourceArea)sourceArea.value=history.source;sourceChanged();}],['add','plus',()=>command({type:'add',label:t('node'),parent:!selection?.edge?selection?.id:null})],['edit','edit',edit],['connect','link',()=>{if(canvas?.connect())note(t('connectHint'));else note(t('choose'));}],['delete','delete',()=>{if(selection){command({type:'delete',...selection});selection=null;}else note(t('choose'));}],['layout','tree',()=>{command({type:'layout'});canvas?.fit();}]];
    for(const[key,icon,fn]of actions){const b=button(key,icon,fn);middle.append(b);controls.set(key,b);if(key==='add')bindAddDrag(b);}
    const capsule=createWorkspaceModeCapsule(doc,{label:t('title'),active:mode,items:['canvas','source','preview'].map(id=>({id,label:t(id),icon:id==='canvas'?'diagram':id==='source'?'code':'preview'})),onChange:setMode});
    capsule.element.querySelectorAll('button').forEach(touchActivate);
    toolbar.append(left,middle,capsule.element);root.append(toolbar);
    const body=make('div',null,'wb-mermaid-body');root.append(body);
    if(mode==='source'){sourceArea=make('textarea',null,'wb-mermaid-source');sourceArea.value=history.source;sourceArea.spellcheck=false;sourceArea.setAttribute('aria-label','Mermaid source');body.append(sourceArea);sourceArea.addEventListener('input',()=>{history.commit(sourceArea.value);sourceChanged();});}
    else if(mode==='preview'){const target=make('div',null,'wb-mermaid-preview');body.append(target);preview=(context.createMermaidPreview||createMermaidPreview)(target,{source:history.source,onError:note});}
    else if(!model.editable){const fallback=make('div',null,'wb-mermaid-fallback');fallback.append(make('p',t('readonly')));fallback.append(button('source','code',()=>setMode('source')),button('preview','preview',()=>setMode('preview')));body.append(fallback);}
    else{body.classList.add('wb-mermaid-drawing');
      const palette=make('aside',null,'wb-mermaid-palette');palette.setAttribute('aria-label',t('shapes'));palette.append(make('span',t('shapes'),'wb-mermaid-palette-heading'));
      const items=make('div',null,'wb-mermaid-shapes');palette.append(items);body.append(palette);
      const shapes=model.kind==='flowchart'?Object.keys(NODE_SHAPES):['round'];
      for(const shape of shapes){
        const label=model.kind==='flowchart'?t('shape_'+shape):t(model.kind==='sequence'?'participant':model.kind==='state'?'stateNode':'topic');
        const values={shape,label};const item=button('add','plus',()=>command({type:'add',...values,parent:!selection?.edge?selection?.id:null}));
        item.className='wb-mermaid-shape';delete item.dataset.action;item.dataset.shape=shape;item.title=label;item.setAttribute('aria-label',label);item.replaceChildren(createMermaidShapeIcon(doc,shape),make('span',label));items.append(item);bindAddDrag(item,values);
      }
      const surface=make('div',null,'wb-mermaid-surface');body.append(surface);canvas=createMermaidCanvas(surface,{source:history.source,onCommand:command,onSelect:value=>selection=value,onEdit:edit,onError:note});
      const zoom=make('div',null,'wb-mermaid-zoom');zoom.append(button('out','zoom-out',()=>canvas.zoom(1/1.2)),button('fit','expand',()=>canvas.fit()),button('in','zoom-in',()=>canvas.zoom(1.2)));body.append(zoom);
    }
    status=make('div',null,'wb-mermaid-status');status.setAttribute('role','status');root.append(status);sourceChanged();
  }
  function open(document,saved=document){if(disposed)return;current=structuredClone(document);base=saved?structuredClone(saved):null;history=createMermaidHistory(document.source);selection=null;mode=parseMermaidDocument(document.source).editable?'canvas':'source';drawEditor();}
  async function back(){if(busy||!await allowLeave()||disposed)return;current=null;base=null;history=null;await refresh();}
  function drawLibrary(){
    cleanupView();root.replaceChildren(importInput);root.dataset.view='library';
    const toolbar=make('header',null,'wb-mermaid-library-toolbar'),brand=make('div',null,'wb-mermaid-brand'),brandText=make('div');brandText.append(make('h3',t('title')),make('small','Mermaid'));brand.append(createDiagramThumbnail(doc,'flowchart'),brandText);
    const createButton=button('new','plus',create);createButton.classList.add('wb-mermaid-create');createButton.append(make('span',t('new')));toolbar.append(brand,createButton,button('import','import',importFile));root.append(toolbar);
    const scroll=make('div',null,'wb-mermaid-library-scroll');root.append(scroll);
    const list=make('div',null,'wb-mermaid-list');
    if(documents.length){scroll.append(make('h4',t('documents'),'wb-mermaid-section-title'),list);}
    else scroll.append(make('p',t('empty'),'wb-mermaid-empty'));
    for(const document of documents){
      const card=make('div',null,'wb-mermaid-card');card.dataset.documentId=document.id;card.setAttribute('role','group');
      card.addEventListener('click',event=>{if(event.target===card)open(document);});
      const choose=touchActivate(make('button',null,'wb-mermaid-unit-open'));choose.type='button';choose.append(createUiIcon(doc,'diagram'),make('strong',document.title));choose.addEventListener('click',()=>open(document));
      const actions=make('div',null,'wb-mermaid-unit-actions'),drag=button('drag','diagram',()=>{});actions.append(drag,button('copy','copy',()=>open({id:newId(),title:(document.title+(t('copy')==='Copy diagram'?' copy':' 副本')).slice(0,150),source:document.source},null)),button('rename','edit',async()=>{const answer=await fieldsDialog(t('rename'),[{key:'title',label:t('name'),value:document.title}]);if(!answer||disposed)return;await store.save({...document,title:answer.title.trim()},document);await refresh();}),button('remove','delete',async()=>{if(!await confirm({title:t('remove'),message:t('removeBody'),confirmLabel:t('remove'),danger:true})||disposed)return;await store.remove(document);await refresh();}));
      card.append(choose,actions);list.append(card);viewReleases.push(bindMermaidDrag(drag,document));
    }
    scroll.append(make('h4',t('templates'),'wb-mermaid-section-title'));
    const templates=make('div',null,'wb-mermaid-templates');scroll.append(templates);
    for(const kind of Object.keys(DIAGRAM_TEMPLATES)){
      const card=touchActivate(make('button',null,'wb-mermaid-template'));card.type='button';card.dataset.template=kind;card.setAttribute('aria-label',t(kind));
      const name=t(kind).replace(/（源码）| \(source\)/g,'');card.append(createDiagramThumbnail(doc,kind),make('strong',name),make('small',t(['flowchart','state','sequence','mindmap'].includes(kind)?'visual':'codeMode')));card.addEventListener('click',()=>createFromTemplate(kind).catch(note));templates.append(card);
    }
    status=make('div',null,'wb-mermaid-status');status.setAttribute('role','status');root.append(status);
  }
  async function refresh(){const id=++loadId;try{const docs=await store.load();if(disposed||id!==loadId)return;documents=docs;if(!current)drawLibrary();}catch(error){if(!disposed){if(!current)drawLibrary();note(error);}}}
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'){canvas?.cancel();return;}if(!current||e.target.closest('input,textarea,select,[contenteditable="true"]'))return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?history.redo():history.undo();sourceChanged();}
    else if(e.key==='Delete'&&selection){e.preventDefault();try{command({type:'delete',...selection});selection=null;}catch(error){note(error);}}
  },{signal});
  doc.addEventListener('workbench:languagechange',()=>{if(current)drawEditor();else drawLibrary();},{signal});
  doc.addEventListener('workbench:themechange',()=>{if(preview&&history)preview.setSource(history.source);},{signal});
  const receive=async payload=>{mermaidSnapshot(payload);if(busy||!await allowLeave()||disposed)return;open({id:newId(),title:payload.title.slice(0,150),source:payload.source},null);};
  const transferId=(context.pluginId||'official.mermaid-designer')+'::'+(context.instanceId||newId());
  const unregisterTransfer=context.transferBus?.register(transferId,{offers:[{type:MERMAID_TRANSFER}],accepts:[{type:MERMAID_TRANSFER}]},{[MERMAID_TRANSFER]:receive});
  const unregisterReceiver=registerMermaidReceiver(doc,transferId,{label:t('title')+' · '+(context.instanceId||transferId.slice(-6)),receive:payload=>context.transferBus?context.transferBus.deliver(transferId,mermaidSnapshot(payload)):receive(payload)});
  const releaseDrop=bindMermaidDrop(root,{receive,canReceive:()=>!disposed&&!busy,onError:note});
  const unregisterHelp=context.registerHelpTopics?.([{pluginId:'official.mermaid-designer',locales:{zh:{title:copy.zh.title,hint:copy.zh.help,body:copy.zh.help},en:{title:copy.en.title,hint:copy.en.help,body:copy.en.help}}}]);
  panel.refresh=refresh;panel.updatePresentation=()=>{};panel.dispose=()=>{if(disposed)return;disposed=true;++loadId;abort.abort();releaseDrop();unregisterTransfer?.();unregisterReceiver();cleanupView();if(typeof unregisterHelp==='function')unregisterHelp();root.remove();};
  drawLibrary();note(t('loading'));const ready=refresh();return {ready,dispose:panel.dispose,refresh,importDocument:receive,getDocument:()=>current?{...current,source:history.source}:null};
}
