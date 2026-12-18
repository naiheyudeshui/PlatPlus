import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { safeHelpUrl } from "./helpCatalog.mjs";
import { renderManualPage } from "./manualReader.mjs";

const stylesheet = new URL("./help.css?v=20261030-system1", import.meta.url).href;

// Deliberately small Markdown reader: build DOM nodes, never evaluate HTML.
export function renderHelpMarkdown(container, source, { baseUrl = container.ownerDocument.location.href } = {}) {
  const document = container.ownerDocument;
  const inline = (parent, value) => {
    const pattern = /(!?\[([^\]]*)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*)/g;
    let previous = 0;
    for (const match of String(value).matchAll(pattern)) {
      parent.append(document.createTextNode(value.slice(previous, match.index)));
      if (match[2] !== undefined) {
        const url = safeHelpUrl(match[3], baseUrl);
        if (!url) parent.append(document.createTextNode(match[2]));
        else if (match[1].startsWith("!")) {
          const image = document.createElement("img"); image.src = url; image.alt = match[2]; image.loading = "lazy"; image.decoding = "async"; parent.append(image);
        } else {
          const link = document.createElement("a"); link.href = url; link.textContent = match[2]; link.target = "_blank"; link.rel = "noopener noreferrer"; parent.append(link);
        }
      } else {
        const element = document.createElement(match[4] !== undefined ? "code" : "strong"); element.textContent = match[4] ?? match[5]; parent.append(element);
      }
      previous = match.index + match[0].length;
    }
    parent.append(document.createTextNode(value.slice(previous)));
  };
  container.replaceChildren();
  let paragraph = [], list = null, code = null;
  const flush = () => { if (paragraph.length) { const element = document.createElement("p"); inline(element, paragraph.join(" ")); container.append(element); paragraph = []; } };
  for (const line of String(source || "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      flush(); list = null;
      if (code) code = null;
      else { const pre = document.createElement("pre"); code = document.createElement("code"); pre.append(code); container.append(pre); }
      continue;
    }
    if (code) { code.append(document.createTextNode(`${line}\n`)); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line), item = /^\s*(?:[-*]|\d+\.)\s+(.+)$/.exec(line), quote = /^>\s?(.*)$/.exec(line);
    if (heading || item || quote || !line.trim()) flush();
    if (heading) { list = null; const element = document.createElement(`h${Math.min(6, heading[1].length + 1)}`); inline(element, heading[2]); container.append(element); }
    else if (item) { if (!list) { list = document.createElement("ul"); container.append(list); } const element = document.createElement("li"); inline(element, item[1]); list.append(element); }
    else if (quote) { list = null; const element = document.createElement("blockquote"); inline(element, quote[1]); container.append(element); }
    else if (line.trim()) { list = null; paragraph.push(line); }
    else list = null;
  }
  flush();
}

export function renderHelpPanel(panel, context = {}) {
  const { helpCatalog, manualRegistry } = context;
  if (!helpCatalog?.snapshot || !helpCatalog?.resolve) throw new TypeError("Help panel requires helpCatalog");
  panel.dispose?.();
  const document = panel.ownerDocument, view = document.defaultView;
  if (!document.querySelector('link[data-wb-system-help-style]')) {
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = stylesheet; link.dataset.wbSystemHelpStyle = ""; document.head.append(link);
  }
  const make = (tag, className) => { const element = document.createElement(tag); if (className) element.className = className; return element; };
  const root = make("section", "wb-system-help"), bar = make("div", "wb-system-help-controls"), search = make("input"), back = make("button"), download = make("button"), body = make("div", "wb-system-help-body"), toc = make("nav", "wb-system-help-toc"), article = make("article", "wb-system-help-article"), status = make("p", "wb-system-help-status");
  root.dataset.helpPlugin = "official.system-help";
  search.type = "search"; back.type = download.type = "button"; status.setAttribute("role", "status");
  bar.append(search, back, download); body.append(toc, article); root.append(bar, status, body); panel.replaceChildren(root);
  const initial = context.helpContext || context.panelContext?.helpContext || context.getHelpContext?.() || { pluginId: "workbench" };
  let frozenContext = structuredClone(initial), selected = null, disposed = false, locale = "zh", snapshot, collapsed = new Set(), manualRequest = 0, searchRequest = 0;
  let manualController, searchController, searchTimer, currentManual = null, history = [], historyPosition = -1;
  const audience = make("select", "wb-manual-audience"); audience.setAttribute("aria-label", "阅读受众 / Audience");
  for (const [value, label] of [["all","全部读者 / All"],["user","用户 / User"],["administrator","管理员 / Administrator"],["developer","开发者 / Developer"]]) { const option = make("option"); option.value = value; option.textContent = label; audience.append(option); } bar.append(audience);
  const historyBar = make("div", "wb-manual-history"), previous = make("button"), next = make("button"), contents = make("button");
  for (const button of [previous, next, contents]) button.type = "button";
  previous.textContent = "←"; next.textContent = "→"; contents.textContent = "☰";
  previous.setAttribute("aria-label", "上一章 / Back"); next.setAttribute("aria-label", "下一章 / Forward"); contents.setAttribute("aria-label", "目录 / Contents");
  historyBar.append(previous, next, contents); bar.append(historyBar);
  contents.addEventListener("click", () => { const open = root.classList.toggle("wb-help-toc-open"); contents.setAttribute("aria-expanded", String(open)); });
  const requestLocale = () => currentLocale() === "en" ? "en" : "zh-CN";
  const currentLocale = () => String(context.getLocale?.() || (typeof context.locale === "function" ? context.locale() : context.locale) || document.documentElement.lang || "zh").startsWith("en") ? "en" : "zh";
  const select = (node, focus = false) => {
    manualController?.abort(); manualRequest++; currentManual = null;
    selected = node?.id || null; article.replaceChildren();
    for (const button of toc.querySelectorAll("[data-help-anchor]")) button.setAttribute("aria-current", String(button.dataset.helpAnchor === selected));
    if (!node) return;
    const heading = make("h2"); heading.textContent = node.title;
    const scope = make("p", "wb-system-help-scope"); scope.textContent = [node.pluginId, node.page, node.action].filter(Boolean).join(" / ");
    article.id = node.id; article.tabIndex = -1; article.append(heading, scope);
    if (node.hint) { const hint = make("p", "wb-system-help-hint"); hint.textContent = node.hint; article.append(hint); }
    const content = make("div", "wb-system-help-markdown"); renderHelpMarkdown(content, node.body); article.append(content);
    if (!manualRegistry || !node.manualRefs?.length) for (const manual of node.manuals) { const url = safeHelpUrl(manual.url, document.location.href); if (!url) continue; const link = make("a", "wb-system-help-manual"); link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = `${manual.title}（旧版网页 / Legacy web）`; article.append(link); }
    if (manualRegistry) {
      const link = make("button", "wb-system-help-manual"); link.type = "button"; link.textContent = locale === "en" ? "Read full manual here" : "在帮助窗格中阅读完整说明"; link.addEventListener("click", () => { if (node.manualRefs?.length) void openManual(node.manualRefs[0]); else document.dispatchEvent(new view.CustomEvent("workbench:manualopen", { cancelable: true, detail: { context: {pluginId:node.pluginId,page:node.page,action:node.action,topicId:node.topicId,targetId:node.targetId} } })); }); article.append(link);
    }
    if (focus) article.focus({ preventScroll: true });
    article.scrollTop = 0;
  };
  const searchManual = async (query) => {
    if (!manualRegistry || !query) return;
    const serial = ++searchRequest;
    searchController?.abort(); searchController = new AbortController();
    try {
      const results = await manualRegistry.search(query, { locale: requestLocale(), audience: audience.value, signal: searchController.signal });
      if (disposed || serial !== searchRequest || search.value.trim().toLocaleLowerCase() !== query.toLocaleLowerCase()) return;
      const heading = make("p", "wb-system-help-search-heading"); heading.textContent = locale === "en" ? "Manual text" : "说明书正文"; toc.append(heading);
      for (const result of results.slice(0, 50)) {
        const button = make("button", "wb-system-help-search-result"); button.type = "button";
        const source = make("small"); source.textContent = `${result.identity.documentId} · ${result.identity.version} · ${result.locale}`; button.append(source, make("br"));
        const text = `${result.title} — ${result.text.slice(0, 120)}`, at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
        if (at >= 0) { const mark = make("mark"); mark.textContent = text.slice(at,at+query.length); button.append(document.createTextNode(text.slice(0,at)), mark, document.createTextNode(text.slice(at+query.length))); } else button.append(document.createTextNode(text));
        button.addEventListener("click", async () => { await openManual(result.docRef); }); toc.append(button);
      }
      status.hidden = false; status.textContent = `${results.length} ${locale === "en" ? "full-text matches" : "个全文匹配"}`;
      if (results.failures?.length) { status.hidden = false; status.textContent = locale === "en" ? "Some manuals could not be searched. Retry your search." : "部分说明书未能检索，可重新搜索重试。"; }
    } catch (error) { if (!disposed && serial === searchRequest && error.name !== "AbortError") { status.hidden=false; status.textContent = locale === "en" ? "Manual search failed." : "说明书搜索失败。"; } }
  };
  const paintToc = () => {
    clearTimeout(searchTimer); searchController?.abort(); searchRequest++;
    toc.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase(), matches = (node) => [node.title, node.body, node.hint, node.pluginId, node.page, node.action, node.topicId, node.targetId].filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
    if (query) root.classList.add("wb-help-toc-open");
    const hasMatch = (node) => matches(node) || [...node.pages, ...node.actions].some(hasMatch);
    let count = 0;
    const add = (node, parent) => {
      if (query && !hasMatch(node)) return;
      count++;
      const children = [...node.pages, ...node.actions], row = make("div", "wb-system-help-toc-row"), entry = make("button");
      entry.type = "button"; entry.textContent = node.title; entry.dataset.helpAnchor = node.id; entry.setAttribute("aria-current", String(node.id === selected)); entry.addEventListener("click", () => select(node));
      if (children.length) {
        const details = make("details"), summary = make("summary"), nested = make("div", "wb-system-help-toc-children");
        details.open = !!query || !collapsed.has(node.id);
        details.addEventListener("toggle", () => { if (!query) { if (details.open) collapsed.delete(node.id); else collapsed.add(node.id); } });
        row.append(entry); summary.append(row); details.append(summary, nested); children.forEach((child) => add(child, nested)); parent.append(details);
      } else { row.append(entry); parent.append(row); }
    };
    snapshot.plugins.forEach((node) => add(node, toc));
    status.textContent = query ? `${count} ${locale === "en" ? "matching sections" : "个匹配章节"}` : ""; status.hidden = !query;
    if (query && !count) { const empty = make("p"); empty.textContent = locale === "en" ? "No matching help." : "没有匹配的帮助。"; toc.append(empty); }
    if (query) { status.hidden = false; status.textContent += locale === "en" ? " · Loading manual search…" : " · 正在检索说明书…"; searchTimer = setTimeout(() => void searchManual(query), 150); }
    else if (manualRegistry) {
      const serial = searchRequest;
      void manualRegistry.list().then(documents => {
        if (disposed || serial !== searchRequest) return;
        for (const { index } of documents) {
          const details = make("details"), label = make("summary"); label.textContent = `${index.documentId} · ${index.version}`; details.append(label);
          const actual = index.locales.find(item => item === requestLocale()) || index.defaultLocale;
          for (const page of index.pages.filter(item => item.locale === actual && (audience.value === "all" || item.audience === audience.value)).sort((a, b) => a.order - b.order)) { const button = make("button", "wb-system-help-search-result"); button.type = "button"; button.textContent = page.title; button.addEventListener("click", () => void openManual({ documentId: index.documentId, pageId: page.pageId })); details.append(button); }
          toc.prepend(details);
        }
      }).catch(() => {});
    }
  };
  const openManual = async (ref, remember = true) => {
    if (!manualRegistry || !ref) return;
    const started = performance.now();
    manualController?.abort(); const serial = ++manualRequest, controller = manualController = new AbortController();
    status.hidden = false; status.textContent = locale === "en" ? "Loading manual…" : "正在加载说明书…";
    try {
      const resolved = await manualRegistry.resolvePath(ref, { locale: requestLocale(), signal: controller.signal });
      const page = await manualRegistry.loadPage(resolved, { signal: controller.signal });
      if (disposed || serial !== manualRequest) return;
      currentManual = { ref, resolved }; if (remember) { history = history.slice(0, historyPosition + 1); history.push(structuredClone(ref)); historyPosition = history.length - 1; }
      previous.disabled = historyPosition <= 0; next.disabled = historyPosition >= history.length - 1;
      root.classList.remove("wb-help-toc-open");
      article.replaceChildren(); const heading = make("h2"); heading.textContent = page.title; article.append(heading);
      const scope = make("p", "wb-system-help-scope"); scope.textContent = `${resolved.identity.documentId} · ${resolved.identity.version} · ${resolved.actualLocale}${resolved.actualLocale !== requestLocale() ? "（语言回退 / language fallback）" : ""}${resolved.identity.source === "dependency-snapshot" ? " · 包内快照，适用于此版本 / Package snapshot for this version" : ""}`; article.append(scope);
      const crumbs = make("nav", "wb-manual-breadcrumbs"); crumbs.setAttribute("aria-label", "章节路径 / Breadcrumbs");
      const parents = [], seen = new Set(); let ancestor = resolved.page;
      while (ancestor && !seen.has(ancestor.pageId)) { seen.add(ancestor.pageId); parents.unshift(ancestor); ancestor = resolved.index.pages.find(item => item.pageId === ancestor.parentId && item.locale === resolved.actualLocale); }
      for (const item of parents) { const button = make("button"); button.type = "button"; button.textContent = item.title; button.addEventListener("click", () => void openManual({documentId:resolved.index.documentId,pageId:item.pageId})); crumbs.append(button); } article.append(crumbs);
      const actions = make("div", "wb-manual-history"), copy = make("button"), web = make("a"); copy.type = "button"; copy.textContent = "复制章节链接 / Copy link";
      copy.addEventListener("click", async () => { const url = new URL(document.location.href); const ref = {documentId:resolved.identity.documentId,pageId:resolved.page.pageId,...(resolved.anchor?{anchor:resolved.anchor}:{})}; url.searchParams.set("help",JSON.stringify(ref)); try { await view.navigator.clipboard.writeText(url.href); } catch { status.hidden=false; status.textContent=url.href; } });
      actions.append(copy); try { const url = safeHelpUrl(resolved.resourceUrl(resolved.page.htmlPath),document.location.href); if (url) { web.textContent = "在浏览器打开网页 / Open web manual"; web.href = url + (resolved.anchor ? `#${resolved.anchor}` : ""); web.target="_blank"; web.rel="noopener noreferrer"; actions.append(web); } } catch {} article.append(actions);
      const backButton = make("button", "wb-system-help-manual-back"); backButton.type = "button"; backButton.textContent = locale === "en" ? "Back to help topic" : "返回帮助提示"; backButton.addEventListener("click", () => select(snapshot.nodes.find(item => item.manualRefs?.some(candidate => candidate.documentId === ref.documentId && candidate.path === ref.path)) || helpCatalog.resolve(frozenContext, locale), true)); article.append(backButton);
      const content = make("div", "wb-system-help-manual-content"); renderManualPage(content, page, { resourceUrl: resolved.resourceUrl, onDocumentLink: target => void openManual({ ...target, documentId: target.documentId }) }); article.append(content);
      status.hidden = true;
      article.scrollTop = 0;
      if (ref.anchor) [...content.querySelectorAll("[data-manual-anchor]")].find(item => item.dataset.manualAnchor === ref.anchor)?.scrollIntoView?.({ block: "start" });
      context.diagnostics?.write({kind:"manual-render",method:resolved.identity.documentId,targetId:page.pageId,revision:resolved.identity.revision,durationMs:performance.now()-started},"debug");
    } catch (error) { if (!disposed && serial === manualRequest && error.name !== "AbortError") { currentManual = null; article.replaceChildren(); status.hidden = false; status.textContent = `${locale === "en" ? "Manual unavailable. Retry from contents." : "说明书不可用，请从目录重试。"} (${error.code || "MANUAL_UNAVAILABLE"})`; } }
  };
  const refresh = () => {
    if (disposed) return;
    locale = currentLocale(); snapshot = helpCatalog.snapshot(locale);
    root.setAttribute("aria-label", snapshot.title); toc.setAttribute("aria-label", locale === "en" ? "Help contents" : "帮助目录");
    search.placeholder = locale === "en" ? "Search component help" : "搜索组件帮助"; search.setAttribute("aria-label", search.placeholder);
    back.textContent = locale === "en" ? "Return to context" : "返回来源章节"; download.textContent = locale === "en" ? "Download Markdown" : "下载 Markdown";
    const node = snapshot.nodes.find((entry) => entry.id === selected) || helpCatalog.resolve(frozenContext, locale);
    if (currentManual) { const scroll = article.scrollTop; void openManual(currentManual.ref, false).then(() => { if (!disposed) article.scrollTop=scroll; }); } else select(node); paintToc();
  };
  const navigate = (value = {}) => {
    currentManual = null;
    if (value.docRef) { frozenContext = structuredClone(value.context || frozenContext); return openManual(value.docRef); }
    frozenContext = structuredClone(value); selected = helpCatalog.resolve(frozenContext, currentLocale())?.id || null;
    const node = helpCatalog.resolve(frozenContext, currentLocale());
    if (node) { collapsed.delete(node.id); collapsed.delete(helpCatalog.resolve({ pluginId: node.pluginId }, currentLocale())?.id); if (node.page) collapsed.delete(helpCatalog.resolve({ pluginId: node.pluginId, page: node.page }, currentLocale())?.id); }
    search.value = ""; refresh();
  };
  const onBack = () => {
    if (frozenContext.instanceId && ![...document.querySelectorAll("[data-instance-id]")].some(item => item.dataset.instanceId === frozenContext.instanceId && item.dataset.pluginId === frozenContext.pluginId)) { status.hidden=false; status.textContent="原实例已关闭；可继续阅读静态说明。 / Source instance closed; static documentation remains available."; return; }
    navigate(frozenContext);
  };
  const onDownload = async () => {
    if (typeof view.StudyNative?.downloadFile === "function") {
      const resolved=currentManual?.resolved,path=resolved?.page.readerPath.split("/reader/")[0]+"/llms-full.md";
      status.hidden=false;
      if (!resolved?.index.files[path]) { status.textContent="请先打开完整手册；当前原生环境不支持导出临时短帮助。 / Open a full manual before native export."; return; }
      try { view.StudyNative.downloadFile(resolved.resourceUrl(path),"workbench-manual.md","text/markdown"); status.textContent="已请求系统保存，请选择位置并等待完成。 / Choose a location in the system save dialog."; } catch { status.textContent="系统保存不可用，请在浏览器打开手册下载。 / Native save unavailable; use the web manual."; } return;
    }
    if (/\bwv\b/i.test(view.navigator?.userAgent || "") && typeof context.downloadMarkdown !== "function") { status.hidden=false; status.textContent="此 WebView 尚未提供文件保存接口，请在浏览器打开手册。 / File saving is unavailable in this WebView."; return; }
    let markdown; try { markdown = currentManual ? await manualRegistry.markdown(currentManual.resolved) : helpCatalog.toMarkdown(currentLocale()); } catch { status.hidden = false; status.textContent = "Markdown 不可用 / Markdown unavailable"; return; }
    if (typeof context.downloadMarkdown === "function") { context.downloadMarkdown(markdown, "workbench-manual.md"); return; }
    if (!view.URL?.createObjectURL) { status.hidden = false; status.textContent = locale === "en" ? "This browser cannot download files." : "此浏览器暂不支持文件下载。"; return; }
    const url = view.URL.createObjectURL(new view.Blob([markdown], { type: "text/markdown;charset=utf-8" })), link = make("a"); link.href = url; link.download = "workbench-manual.md"; document.body.append(link); link.click(); link.remove(); view.setTimeout(() => view.URL.revokeObjectURL(url), 0);
  };
  const helpSearch = bindSearchBox({
    input: search, onInput: paintToc,
    getResults: () => [...toc.querySelectorAll("button")].filter(button => button.getClientRects().length),
  });
  back.addEventListener("click", onBack); download.addEventListener("click", onDownload);
  audience.addEventListener("change", paintToc);
  previous.addEventListener("click", () => { if (historyPosition > 0) void openManual(history[--historyPosition], false); }); next.addEventListener("click", () => { if (historyPosition < history.length - 1) void openManual(history[++historyPosition], false); });
  const unsubscribe = helpCatalog.subscribe(refresh), onLanguage = () => refresh();
  const unsubscribeManuals = manualRegistry?.subscribe(() => { manualController?.abort(); manualRequest++; if (currentManual && !manualRegistry.isCurrent(currentManual.resolved)) { currentManual = null; article.replaceChildren(); status.hidden = false; status.textContent = "文档来源已改变或禁用，请从目录重新选择。 / Manual source changed or disabled."; } paintToc(); });
  document.addEventListener("workbench:languagechange", onLanguage); document.addEventListener("workbench:localechange", onLanguage);
  const observer = typeof view.MutationObserver === "function" ? new view.MutationObserver(onLanguage) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  panel.refresh = refresh; panel.navigate = navigate; panel.openManual = openManual;
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => context.diagnostics?.write({kind:"layout",source:"manual-reader",pluginId:"official.system-help",instanceId:context.instanceId,width:root.clientWidth,height:root.clientHeight,clientHeight:article.clientHeight,scrollHeight:article.scrollHeight,browserWidth:view.innerWidth,browserHeight:view.innerHeight},"debug")) : null;
  resizeObserver?.observe(root);
  panel.dispose = () => { if (disposed) return; context.onReadingState?.({source:structuredClone(frozenContext),selected,ref:currentManual?.ref,history:structuredClone(history),historyPosition,query:search.value,scroll:article.scrollTop,audience:audience.value,collapsed:[...collapsed]}); disposed = true; resizeObserver?.disconnect(); manualRequest++; searchRequest++; clearTimeout(searchTimer); manualController?.abort(); searchController?.abort(); unsubscribeManuals?.(); unsubscribe(); observer?.disconnect(); document.removeEventListener("workbench:languagechange", onLanguage); document.removeEventListener("workbench:localechange", onLanguage); helpSearch.dispose(); back.removeEventListener("click", onBack); download.removeEventListener("click", onDownload); root.remove(); };
  const saved = context.readingState; if (saved?.audience) audience.value = saved.audience;
  if (saved) { frozenContext=structuredClone(saved.source || initial); selected=saved.selected; collapsed=new Set(saved.collapsed || []); history=structuredClone(saved.history || []); historyPosition=saved.historyPosition ?? -1; refresh(); search.value=saved.query || ""; paintToc(); if (saved.ref) void openManual(saved.ref,false).then(() => { if (!disposed) article.scrollTop=saved.scroll || 0; }); }
  else navigate(frozenContext);
  return panel;
}
