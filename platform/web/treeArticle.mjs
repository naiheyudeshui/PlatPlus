/** Portable article download; native and browser use the same authorized URL. */
import { manualDigest } from './systemTools/manualDigest.mjs';
import { createDocumentTab, createWorkspaceModeCapsule } from './components/documentWorkspace.mjs';
import { createUiIcon } from './icons.mjs';
import { chooseWorkbenchAction } from './components/actionMenu.mjs';
import { printArticle } from './components/articlePrint.mjs';
import { chooseArticleHeadingStyles, headingStylesFor, createArticleSearch } from './components/articleTools.mjs';

const TOC_DEPTHS = [['0', '不加入目录'], ['1', '一级目录'], ['2', '二级目录'], ['3', '三级目录'], ['all', '全部层级目录']];

export function createTreeArticleActions({ document = globalThis.document, fetcher = globalThis.fetch?.bind(globalThis), renderMarkdown } = {}) {
  const controller = new AbortController();
  let pending = null;
  let activeClose = null;
  let previewGeneration = 0;
  async function requestPreview(config, selection, { content = false, fingerprint = "", format = null } = {}) {
    if (!config?.id) throw new Error('请先打开一个已保存的树图');
    const params = new URLSearchParams({ plugin_id: config.plugin_id, module_id: config.module_id,
      config_id: config.id, revision: config.revision });
    if (typeof selection === 'string') params.set('node_id', selection);
    else {
      params.set('scope', 'tree');
      for (const [key, values] of [['root_ids', selection?.rootIds], ['node_ids', selection?.nodeIds], ['exclude_ids', selection?.excludeIds]]) {
        if (values !== undefined) params.set(key, JSON.stringify(values));
      }
      if (selection?.orderIds && selection?.sourceNodes) {
        // Compact ranks keep a 5000-node ordering below the HTTP URL limit.
        // Include parent relations in the digest so a stale tree fails clearly.
        const nodes = [...selection.sourceNodes].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
        const ranks = new Map(nodes.map(([id], i) => [id, i]));
        if (selection.orderIds.some(id => !ranks.has(id))) throw new Error('当前树图范围已变化，请刷新后重试');
        params.set('node_order', JSON.stringify(selection.orderIds.map(id => ranks.get(id))));
        params.set('order_hash', await manualDigest(new TextEncoder().encode(JSON.stringify(nodes))));
        params.delete('node_ids'); params.delete('exclude_ids');
      }
    }
    if (content) params.set('content', '1');
    if (fingerprint) params.set('fingerprint', fingerprint);
    if (format) {
      params.set('numbering', format.numbering || 'mixed'); params.set('toc_depth', format.toc_depth);
      params.set('heading_styles', JSON.stringify(headingStylesFor(format)));
    }
    if (params.toString().length > 60000) throw new Error('当前筛选范围过大，请缩小范围后再导出');
    const base = '/api/platform/files/tree-article/';
    const response = await fetcher(base + 'preview?' + params, { credentials: 'same-origin', redirect: 'error', signal: controller.signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
    if (controller.signal.aborted) return;
    if (!result.filename || !result.nodeCount) throw new Error('文章导出返回了无效结果');
    return { result, params, base };
  }
  function download(preview) {
    if (!preview || controller.signal.aborted) return false;
    const result = preview.result;
    const params = new URLSearchParams(preview.params);
    params.delete('content');
    if (result.fingerprint) params.set('fingerprint', result.fingerprint);
    const url = new URL(preview.base + 'export?' + params, document.location.href);
    const win = document.defaultView;
    if (typeof win.StudyNative?.downloadFile === 'function') {
      win.StudyNative.downloadFile(url.href, result.filename + '.zip', 'application/zip');
    } else {
      const link = document.createElement('a');
      link.href = url.href; link.download = result.filename + '.zip'; link.hidden = true;
      document.body.append(link); link.click(); link.remove();
    }
    return true;
  }
  function articleContent(result) {
    const body = document.createElement('div'); body.className = 'wb-tree-article-preview-body';
    const rendered = document.createElement('article'); rendered.className = 'study-md';
    const source = document.createElement('pre'); source.className = 'wb-tree-article-source'; source.textContent = result.markdown;
    const renderForPreview = () => {
      if (typeof renderMarkdown === 'function') renderMarkdown(result.markdown, rendered, { assetUrls: result.assets || {} });
      else rendered.textContent = result.markdown;
      rendered.hidden = false; source.hidden = true;
    };
    body.append(rendered, source); renderForPreview();
    return { body, rendered, source, renderForPreview,
      setResult(next) { result = next; source.textContent = result.markdown; renderForPreview(); },
    };
  }
  function showInlinePreview(config, selection, preview, container) {
    let result = preview.result;
    let format = {numbering:'mixed',toc_depth:'0',...result.format};
    format.heading_styles=headingStylesFor(format);
    let finished = false, working = false, menuOpen = false, mode = 'render', resolve;
    const completion = new Promise(done => { resolve = done; });
    const pageController = new AbortController();
    const content = articleContent(result);
    const previousFocus = document.activeElement;
    const previous = [...container.children].map(element => ({ element, hidden: element.hidden }));
    const page = document.createElement('section');
    page.className = 'wb-tree-article-page';
    page.setAttribute('aria-label', `Markdown 文章：${result.title}`);
    const header = document.createElement('header'); header.className = 'wb-tree-header wb-tree-article-page-header';
    const tab = createDocumentTab(document, { title: result.title, label: 'Markdown 文章', icon: 'file', draggable: false, onClose: () => close(false) });
    const meta = document.createElement('p'); meta.className = 'wb-tree-article-page-meta'; meta.textContent = `${result.nodeCount} 个节点 · ${result.assetCount || 0} 个附件`;
    const toolbar = document.createElement('div'); toolbar.className = 'wb-tree-toolbar wb-tree-article-toolbar';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'wb-tree-icon-button'; back.setAttribute('aria-label', '返回树图'); back.title = '返回树图'; back.append(createUiIcon(document, 'back'));
    const iconButton = (label, icon) => {
      const button = document.createElement('button'); button.type='button'; button.className='wb-tree-icon-button';
      button.setAttribute('aria-label',label); button.title=label; button.append(createUiIcon(document,icon)); return button;
    };
    const tocButton=iconButton('目录','contents'),numberingButton=iconButton('标题格式','numbering'),searchButton=iconButton('搜索文章','search'),exportButton=iconButton('导出文章','export');
    tocButton.setAttribute('aria-haspopup','menu');numberingButton.setAttribute('aria-haspopup','dialog');exportButton.setAttribute('aria-haspopup','menu');searchButton.setAttribute('aria-expanded','false');
    const actions = document.createElement('div'); actions.className = 'wb-tree-toolbar-scroll';
    actions.append(tocButton,numberingButton,searchButton,exportButton);
    let search;
    const modes = createWorkspaceModeCapsule(document, { label: '文章查看模式', active: 'render', items: [
      { id: 'render', label: '阅读预览', icon: 'preview' }, { id: 'source', label: 'Markdown 源码', icon: 'code' },
    ], onChange: id => {
      mode = id;
      content.rendered.hidden = id !== 'render'; content.source.hidden = id !== 'source';
      modes.setActive(id);
      search?.refresh();
    } });
    toolbar.append(back, actions, modes.element); header.append(tab.element, toolbar); page.append(header);
    previous.forEach(({ element }) => { element.hidden = true; });
    content.body.prepend(meta);
    page.append(content.body); container.append(page);
    search=createArticleSearch({document,anchor:searchButton,body:content.body,target:()=>mode==='render'?content.rendered:content.source,signal:pageController.signal});
    const setStatus = (text, error = false) => { meta.textContent=text; meta.setAttribute('role',error?'alert':'status'); };
    const sync = () => {
      for (const button of [tocButton,numberingButton,exportButton]) button.disabled=working || menuOpen;
      page.setAttribute('aria-busy',String(working));
      tocButton.setAttribute('aria-pressed',String(format.toc_depth !== '0'));
      tocButton.title='目录：'+(TOC_DEPTHS.find(([id])=>id===format.toc_depth)?.[1] || format.toc_depth);
      numberingButton.title='标题格式：分别设置 H1–H6';
    };
    const close = downloaded => {
      if (finished) return; finished = true; controller.signal.removeEventListener('abort', abort);
      if (activeClose === close) activeClose = null;
      search.dispose();pageController.abort();
      page.remove(); previous.forEach(({ element, hidden }) => { if (element.isConnected) element.hidden = hidden; });
      tab.dispose(); if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
      resolve({ ...result, downloaded });
    };
    const abort = () => close(false);
    activeClose = close;
    controller.signal.addEventListener('abort', abort, { once: true });
    back.addEventListener('click', () => close(false));
    const applyFormat = async nextFormat => {
      if(finished)return;search.close();
      working=true;sync();setStatus('正在更新文章…');
      try {
        const next=await requestPreview(config,selection,{content:true,format:nextFormat});
        if(finished || !next)return;
        if(typeof next.result.markdown!=='string'||!next.result.fingerprint)throw new Error('文章预览内容无效');
        content.setResult(next.result);preview=next;result=next.result;format={...nextFormat,...next.result.format};
        format.heading_styles=headingStylesFor(format);
        content.rendered.hidden=mode!=='render';content.source.hidden=mode!=='source';
        content.body.scrollTop=0;setStatus(`${result.nodeCount} 个节点 · ${result.assetCount || 0} 个附件`);
      }catch(error){if(!finished)setStatus(`更新失败：${error.message}`,true);}
      finally{working=false;if(!finished)sync();}
    };
    const changeFormat = async (button, key, values) => {
      if (finished || working || menuOpen) return;
      menuOpen=true; sync(); let choice;
      try { choice = await chooseWorkbenchAction({ document, anchor:button, signal:pageController.signal,
        items:values.map(([id,label])=>({id,label,icon:id===format[key]?createUiIcon(document,'check'):null})),
      }); } finally {menuOpen=false;if(!finished)sync();}
      if (finished || choice == null || choice === format[key]) return;
      await applyFormat({...format,[key]:choice});
    };
    tocButton.addEventListener('click',()=>void changeFormat(tocButton,'toc_depth',TOC_DEPTHS));
    numberingButton.addEventListener('click',async()=>{
      if(finished||working||menuOpen)return;search.close();menuOpen=true;sync();let styles;
      try{styles=await chooseArticleHeadingStyles({document,anchor:numberingButton,styles:format.heading_styles,signal:pageController.signal});}
      finally{menuOpen=false;if(!finished)sync();}
      if(styles&&!finished&&JSON.stringify(styles)!==JSON.stringify(format.heading_styles))await applyFormat({...format,heading_styles:styles});
    });
    content.rendered.addEventListener('click',event=>{
      const link=event.target.closest('a[href^="#wb-article-section-"]');if(!link)return;
      event.preventDefault();const id=link.getAttribute('href').slice(1);
      const anchor=[...content.rendered.querySelectorAll('[id]')].find(node=>node.id===id);
      if(anchor)content.body.scrollTop+=anchor.getBoundingClientRect().top-content.body.getBoundingClientRect().top;
    });
    exportButton.addEventListener('click',async()=>{
      if(working||menuOpen||finished)return;search.close();menuOpen=true;sync();let choice;
      try {
        choice=await chooseWorkbenchAction({document,anchor:exportButton,signal:pageController.signal,items:[
          {id:'markdown',label:'Markdown（ZIP，含附件）',icon:createUiIcon(document,'code')},
          {id:'pdf',label:'PDF',icon:createUiIcon(document,'print')},
        ]});
      }finally{menuOpen=false;if(!finished)sync();}
      if(!choice||finished)return;working=true;sync();setStatus(choice==='pdf'?'正在准备 PDF…':'正在准备 Markdown…');
      try {
        await requestPreview(config,selection,{fingerprint:result.fingerprint,format});
        if(finished || controller.signal.aborted)return;
        if(choice==='pdf'){
          await printArticle(content.rendered,{title:result.title,signal:pageController.signal});
          if(!finished)setStatus('已请求打印预览，请选择“另存为 PDF”');
        }else{download(preview);setStatus(document.defaultView.StudyNative?'已打开保存选择，请选择文件位置':'ZIP 下载已启动');}
      }catch(error){if(!finished)setStatus(`导出失败：${error.message}`,true);}
      finally{working=false;if(!finished)sync();}
    });
    sync();
    tab.element.focus?.();
    return completion;
  }
  function showPreview(config, selection, preview, { container = null } = {}) {
    if (!preview || controller.signal.aborted) return { downloaded: false };
    const result = preview.result;
    if (typeof result.markdown !== 'string' || !result.fingerprint) throw new Error('文章预览内容无效，请重试');
    if (container) return showInlinePreview(config, selection, preview, container);
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'wb-tree-article-preview';
    dialog.setAttribute('aria-label', `Markdown 文章预览：${result.title}`);
    const header = document.createElement('header');
    const title = document.createElement('h3'); title.textContent = `Markdown 文章预览 · ${result.title}`;
    const meta = document.createElement('p'); meta.textContent = `${result.nodeCount} 个节点 · ${result.assetCount} 个附件`;
    header.append(title, meta);
    const tabs = document.createElement('div'); tabs.className = 'wb-tree-article-preview-tabs';
    const renderedTab = document.createElement('button'); renderedTab.type = 'button'; renderedTab.textContent = '阅读预览';
    const sourceTab = document.createElement('button'); sourceTab.type = 'button'; sourceTab.textContent = 'Markdown 源码';
    const { body, rendered, source, renderForPreview } = articleContent(result);
    const renderTabState = () => { renderedTab.setAttribute('aria-pressed', 'true'); sourceTab.setAttribute('aria-pressed', 'false'); };
    renderedTab.addEventListener('click', () => { renderForPreview(); renderTabState(); });
    sourceTab.addEventListener('click', () => { rendered.hidden = true; source.hidden = false; renderedTab.setAttribute('aria-pressed', 'false'); sourceTab.setAttribute('aria-pressed', 'true'); });
    tabs.append(renderedTab, sourceTab); body.append(rendered, source);
    const actions = document.createElement('footer');
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '返回树图';
    const save = document.createElement('button'); save.type = 'button'; save.className = 'primary'; save.textContent = '下载 ZIP';
    renderForPreview();
    actions.append(cancel, save); dialog.append(header, tabs, body, actions); document.body.append(dialog);
    return new Promise(resolve => {
      let finished = false;
      const close = downloaded => {
        if (finished) return;
        finished = true; controller.signal.removeEventListener('abort', abort);
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        dialog.remove();
        if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
        resolve({ ...result, downloaded });
      };
      const abort = () => close(false);
      controller.signal.addEventListener('abort', abort, { once: true });
      cancel.addEventListener('click', () => close(false));
      save.addEventListener('click', async () => {
        if (save.disabled || finished) return;
        save.disabled = true;
        try {
          await requestPreview(config, selection, { fingerprint: result.fingerprint });
          if (!finished && !controller.signal.aborted) close(download(preview));
        } catch (error) { if (!finished) { meta.textContent = `下载失败：${error.message}`; meta.setAttribute('role', 'alert'); } }
        finally { if (!finished) save.disabled = false; }
      });
      dialog.addEventListener('cancel', event => { event.preventDefault(); close(false); });
      dialog.addEventListener('close', () => close(false));
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
      cancel.focus();
    });
  }
  async function start(config, selection) {
    const preview = await requestPreview(config, selection);
    if (download(preview)) return preview.result;
  }
  return {
    exportNode(config, nodeId) {
      if (!nodeId) return Promise.reject(new Error('请先选择一个已保存树图的节点'));
      if (!pending) pending = start(config, nodeId).finally(() => { pending = null; });
      return pending;
    },
    exportTree(config, selection) {
      if (!pending) pending = start(config, selection).finally(() => { pending = null; });
      return pending;
    },
    previewTree(config, selection, options = {}) {
      if (!pending) {
        const generation=previewGeneration;
        pending = requestPreview(config, selection, { content: true }).then(preview => generation===previewGeneration
          ? showPreview(config, selection, preview, options) : {downloaded:false}).finally(() => { pending = null; });
      }
      return pending;
    },
    closePreview() { ++previewGeneration; activeClose?.(false); },
    dispose() { controller.abort(); activeClose?.(false); },
  };
}
