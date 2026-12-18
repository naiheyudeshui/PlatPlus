import { createTreeWorkspace } from '/platform/web/treeWorkspace.mjs';
import { createSearchBox } from '/platform/web/components/search-box/index.mjs';
import { renderMarkdown } from '/platform/web/study/studyMarkdown.mjs?v=20261127-rel3';

export function openManual(document, manual, target, requestedLocale, request, navigate) {
  const dialog = document.createElement('dialog');
  dialog.className = 'demo-help-dialog official-help';
  const header = document.createElement('h2');
  header.textContent = '操作帮助';
  dialog.setAttribute('aria-label', header.textContent);
  const directory = document.createElement('section');
  const proof = document.createElement('small');
  proof.textContent = target.instanceId || '';
  const content = document.createElement('div');
  const showBook = navigate && (params => { dialog.close(); navigate(params); });
  const {show, dispose} = createChapter(content, {pluginId: target.pluginId, requestedLocale, request, navigate: showBook});
  const full = document.createElement('button');
  full.type = 'button';
  full.textContent = '在完整手册中查看';
  full.hidden = !navigate || !manual.documentId;
  const fallback = document.createElement('p');
  fallback.textContent = '此控件暂无单独说明';
  fallback.hidden = !manual.fallback;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '关闭帮助';
  close.addEventListener('click', () => dialog.close());
  const nodes = new Map(manual.chapters.map(page => [page.id, { ...page, details:[], children:[] }]));
  const roots = [];
  let currentPage = nodes.get(manual.pageId), anchor = manual.anchor;
  full.addEventListener('click', () => showBook?.(new URLSearchParams({document: manual.documentId, page: currentPage.id,
    ...(anchor ? {anchor} : {})})));
  for (const page of nodes.values()) {
    const parent = nodes.get(page.parent_id);
    if (parent) parent.children.push(page);
    else roots.push(page);
  }
  const bindings = document.createElement('details');
  bindings.hidden = !manual.bindings?.length;
  const summary = document.createElement('summary');
  summary.textContent = '当前实例的数据绑定';
  bindings.append(summary);
  for (const binding of manual.bindings || []) {
    const label = document.createElement('p');
    label.textContent = binding.inputId + ' · ' + (binding.source || '尚未绑定') +
      ' · ' + ({operation:'经业务操作写入',none:'只读',records:'通用记录操作'})[binding.write];
    bindings.append(label);
    const fields = document.createElement('small');
    fields.textContent = Object.entries(binding.mapping || {})
      .map(([name,column])=>name===column?name:name+' → '+column).join('、');
    bindings.append(fields);
  }
  dialog.append(header, close, full, proof, fallback, directory, content, bindings);
  document.body.append(dialog);
  const tree = createTreeWorkspace(directory, { roots, initialMode:'outline', showRefresh:false });
  directory.addEventListener('click', event => {
    const page = nodes.get(event.target.closest?.('[data-node-id]')?.dataset.nodeId);
    if (!page) return;
    currentPage = page;
    anchor = null;
    show(page);
  });
  dialog.addEventListener('close', () => { tree.dispose(); dispose(); dialog.remove(); }, {once:true});
  dialog.showModal();
  show(currentPage, anchor);
}

export function createChapter(container, {pluginId, requestedLocale, request, navigate}) {
  const document = container.ownerDocument;
  const body = document.createElement('article');
  const workspace = document.createElement('section');
  const saved = document.createElement('div');
  container.append(body, workspace);
  const scrollTo = anchor => body.querySelector('#' + CSS.escape(anchor))?.scrollIntoView({block:'nearest'});
  container.addEventListener('click', follow);
  function follow(event) {
    const link = event.target.closest?.('a[href^="/help?"],a[href^="#"]');
    if (!link) return;
    event.preventDefault();
    const url = new URL(link.href);
    if (link.getAttribute('href').startsWith('#')) {
      if (url.hash) scrollTo(decodeURIComponent(url.hash.slice(1)));
    } else if (navigate) {
      if (url.hash && !url.searchParams.has('anchor')) url.searchParams.set('anchor', decodeURIComponent(url.hash.slice(1)));
      navigate(url.searchParams);
    }
  }
  function show(page, anchor) {
    renderMarkdown(page.body_md, body);
    for (const heading of body.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const tail = heading.lastChild;
      const match = tail?.nodeType === 3 && tail.data.match(/ \{#([A-Za-z][A-Za-z0-9_-]*)\}\s*$/);
      if (match) { heading.id = match[1]; tail.data = tail.data.slice(0, match.index); }
    }
    if (page.locale !== requestedLocale) {
      const fallback = document.createElement('small');
      fallback.textContent = '当前正文语言 ' + page.locale;
      body.prepend(fallback);
    }
    workspace.replaceChildren();
    const heading = document.createElement('h3');
    heading.textContent = '工作区补充说明';
    renderMarkdown(page.workspaceBody || '',saved);
    const edit = document.createElement('button');
    edit.type='button'; edit.textContent='编辑补充说明';
    workspace.append(heading,saved,edit);
    edit.addEventListener('click',()=>{
      edit.disabled=true;
      const field=document.createElement('textarea');
      field.setAttribute('aria-label','工作区 Markdown');
      field.value=page.workspaceBody || '';
      const submit=document.createElement('button');
      submit.type='button'; submit.textContent='保存补充说明';
      const feedback=document.createElement('span');
      feedback.setAttribute('role','status');
      submit.onclick=async ()=>{
        submit.disabled=true;
        try {
          const result=await request('/api/manuals/workspace',{requestId:crypto.randomUUID(),pluginId,
            pageId:page.id,locale:requestedLocale,expectedRevision:page.workspaceRevision || 0,body_md:field.value});
          page.workspaceBody=result.body_md;page.workspaceRevision=result.revision;
          if(workspace.contains(submit)) show(page);
        } catch(error) { feedback.textContent=error.message;submit.disabled=false; }
      };
      workspace.append(field,submit,feedback);
      field.focus();
    });
    if (anchor) scrollTo(anchor);
  }
  return {show, dispose() {
    container.removeEventListener('click', follow);
    renderMarkdown('', body);
    renderMarkdown('', saved);
    body.remove(); workspace.remove();
  }};
}

export function mountHandbook(root, {request, state = {}, selectControl} = {}) {
  const document = root.ownerDocument;
  const book = document.createElement('section');
  book.className = 'wb-handbook';
  book.setAttribute('aria-label', '完整帮助手册');
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', '手册目录');
  const reading = document.createElement('div');
  reading.className = 'wb-handbook-reading';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const content = document.createElement('div');
  reading.append(status, content);
  book.append(nav, reading);
  root.append(book);

  const groups = [['平台使用', 'platform'], ['插件开发', 'developer'], ['当前应用', 'product'], ['插件手册', 'plugin']];
  const buttons = new Map();
  const lifetime = new AbortController();
  let documents = [], chapter, pageRequest, catalogRequest;
  const showStatus = (text = '') => { status.textContent = text; status.hidden = !text; };
  const keyOf = (id, page) => JSON.stringify([id, page]);
  const locale = () => document.documentElement.lang;
  const search = createSearchBox({
    document, placeholder: '查找手册章节',
    getOptions(keyword) {
      const query = keyword.toLocaleLowerCase();
      return documents.flatMap(entry => entry.chapters
        .filter(page => [entry.title, page.title, page.id].some(text => text.toLocaleLowerCase().includes(query)))
        .map(page => ({
          id: keyOf(entry.id, page.id), label: page.title, description: entry.title,
          document: entry.id, page: page.id,
        })));
    },
    onSelect(item) {
      void navigate(new URLSearchParams({document: item.document, page: item.page}));
      buttons.get(item.id)?.scrollIntoView?.({block:'nearest'});
    },
  });

  async function navigate(params) {
    const id = params.get('document');
    const entry = documents.find(item => item.id === id);
    if (!entry) { showStatus('当前工作区无法打开这份手册。'); return; }
    const pageId = params.get('page') || entry.pageId;
    pageRequest?.abort();
    const {signal} = pageRequest = new AbortController();
    params.set('locale', locale());
    showStatus('正在读取手册…');
    try {
      const manual = await request('/api/manuals/page?' + params, undefined, {signal});
      if (signal.aborted) return;
      chapter?.dispose();
      chapter = createChapter(content, {pluginId: manual.owner, requestedLocale: locale(), request, navigate});
      state.selection = {document: id, page: manual.pageId, ...(manual.anchor ? {anchor: manual.anchor} : {})};
      nav.querySelector('[aria-current]')?.removeAttribute('aria-current');
      buttons.get(keyOf(id, pageId))?.setAttribute('aria-current', 'page');
      reading.scrollTop = 0;
      showStatus();
      chapter.show(manual.chapters.find(item => item.id === manual.pageId), manual.anchor);
    } catch (error) {
      if (!signal.aborted) showStatus(error.message);
    }
  }

  function renderDirectory() {
    search.close();
    nav.replaceChildren(search.element);
    buttons.clear();
    if (selectControl) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = '选择界面控件'; button.onclick = selectControl;
      nav.append(button);
    }
    for (const [title, group] of groups) {
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = title;
      section.append(heading);
      for (const entry of documents) {
        const type = entry.id.split(':', 1)[0];
        if (type !== (group === 'developer' ? 'platform' : group)) continue;
        const pages = entry.chapters.filter(page => type !== 'platform' ||
          (page.audience === 'developer') === (group === 'developer'));
        const list = document.createElement('ul');
        const append = (parent, branches) => {
          for (const page of branches) {
            const row = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button'; button.textContent = page.title;
            button.onclick = () => navigate(new URLSearchParams({document: entry.id, page: page.id}));
            buttons.set(keyOf(entry.id, page.id), button);
            row.append(button);
            const children = pages.filter(item => item.parent_id === page.id);
            if (children.length) {
              const nested = document.createElement('ul');
              append(nested, children);
              row.append(nested);
            }
            parent.append(row);
          }
        };
        append(list, pages.filter(page => !pages.some(item => item.id === page.parent_id)));
        if (list.childNodes.length) section.append(list);
      }
      nav.append(section);
    }
  }

  async function refresh() {
    catalogRequest?.abort();
    pageRequest?.abort();
    const {signal} = catalogRequest = new AbortController();
    try {
      const result = await request('/api/manuals/catalog?' + new URLSearchParams({locale:locale()}), undefined, {signal});
      if (signal.aborted) return;
      documents = result.documents;
      renderDirectory();
      const selected = documents.find(entry => entry.id === state.selection?.document &&
        (!state.selection.page || entry.chapters.some(page => page.id === state.selection.page)));
      const start = selected || documents.find(entry => entry.id === 'platform:platplus') || documents[0];
      if (start) await navigate(new URLSearchParams(selected ? state.selection : {document:start.id}));
      else { chapter?.dispose(); chapter = undefined; showStatus('当前工作区暂无手册。'); }
    } catch (error) {
      if (!signal.aborted) showStatus(error.message);
    }
  }
  for (const event of ['workbench:languagechange', 'workbench:pluginschange']) {
    document.addEventListener(event, refresh, {signal:lifetime.signal});
  }
  showStatus('正在读取手册目录…');
  refresh();
  return {updatePresentation() {}, dispose() {
    lifetime.abort(); search.dispose(); catalogRequest?.abort(); pageRequest?.abort(); chapter?.dispose(); book.remove();
  }};
}

export function openHandbook(document, {request, selectControl, selection}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'wb-handbook-dialog';
  dialog.setAttribute('aria-label', '完整帮助手册');
  const close = document.createElement('button');
  close.type = 'button'; close.textContent = '关闭帮助'; close.onclick = () => dialog.close();
  dialog.append(close);
  document.body.append(dialog);
  const mounted = mountHandbook(dialog, {request, state: {selection},
    selectControl: selectControl && (() => { dialog.close(); selectControl(); })});
  dialog.addEventListener('close', () => { mounted.dispose(); dialog.remove(); }, {once:true});
  dialog.showModal();
}
