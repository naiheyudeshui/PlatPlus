/** Print only a rendered article, using native PDF printing or a browser frame. */
export const ARTICLE_PRINT_CSS = `
@page { size:A4; margin:18mm 16mm; }
html,body { margin:0; padding:0; background:#fff; color:#111; }
body { font:11pt/1.65 "Noto Sans CJK SC","Microsoft YaHei",sans-serif; overflow-wrap:anywhere; }
h1,h2,h3,h4,h5,h6 { line-height:1.35; break-after:avoid-page; margin:1.2em 0 .55em; }
h1 { font-size:22pt; } h2 { font-size:17pt; } h3 { font-size:14pt; }
p,li { orphans:3; widows:3; } a { color:#164b83; text-decoration:none; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; padding:8pt; border:1px solid #ddd; font-size:9pt; }
code { font-family:ui-monospace,monospace; } blockquote { margin-inline:0; padding-left:10pt; border-left:3pt solid #ddd; }
table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:9pt; }
thead { display:table-header-group; } th,td { border:1px solid #aaa; padding:5pt; overflow-wrap:anywhere; }
img,svg { max-width:100% !important; height:auto; break-inside:avoid; }
svg { max-height:245mm; } figure { margin:12pt 0; } figcaption { font-size:9pt; color:#444; }
.study-table-scroll { overflow:visible; } [hidden] { display:none !important; }
@media print { body { print-color-adjust:exact; -webkit-print-color-adjust:exact; } }
`;

/** Input is the host's sanitized Markdown surface; remove interactive chrome. */
export function buildArticlePrintDocument(article, { title = '文章' } = {}) {
  const document = article.ownerDocument;
  const output = document.implementation.createHTMLDocument(String(title));
  const charset = output.createElement('meta'); charset.setAttribute('charset','utf-8'); output.head.prepend(charset);
  const policy = output.createElement('meta'); policy.httpEquiv='Content-Security-Policy';
  policy.content="default-src 'none'; img-src http: https: data: blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
  const style = output.createElement('style'); style.textContent=ARTICLE_PRINT_CSS; output.head.append(policy,style);
  const clone = article.cloneNode(true); clone.hidden=false; clone.removeAttribute('style');
  clone.querySelectorAll('mark[data-article-search]').forEach(mark=>mark.replaceWith(document.createTextNode(mark.textContent)));
  clone.querySelectorAll('script,iframe,object,embed,link,base,meta,form,button,input,textarea,select,.study-diagram details,.wb-visually-hidden,[data-print-hidden]').forEach(node=>node.remove());
  clone.querySelectorAll('style').forEach(node=>{if(node.namespaceURI!=='http://www.w3.org/2000/svg')node.remove();});
  for (const node of [clone,...clone.querySelectorAll('*')]) {
    for (const attribute of [...node.attributes]) {
      if (/^on/i.test(attribute.name) || ['srcdoc','contenteditable','autofocus'].includes(attribute.name)) node.removeAttribute(attribute.name);
    }
    for (const attribute of ['href','src','xlink:href']) {
      const value=node.getAttribute(attribute); if (!value || value.startsWith('#')) continue;
      try {
        const url=new URL(value,document.baseURI);
        if (['http:','https:','blob:'].includes(url.protocol) || (attribute==='src' && /^data:image\//i.test(value))) node.setAttribute(attribute,url.href);
        else node.removeAttribute(attribute);
      } catch { node.removeAttribute(attribute); }
    }
  }
  output.body.append(output.importNode(clone,true));
  return '<!doctype html>\n'+output.documentElement.outerHTML;
}

async function readyForPrint(article, signal) {
  signal?.throwIfAborted();
  let timer, abort;
  const limit=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('图片或字体仍未加载完成，请稍后重试')),15000);
    abort=()=>reject(new DOMException('Aborted','AbortError'));
    signal?.addEventListener('abort',abort,{once:true});
  });
  try {
    await Promise.race([Promise.all([
      article.ownerDocument.fonts?.ready,
      ...[...article.querySelectorAll('img')].map(image=>image.decode ? image.decode().catch(()=>{throw new Error('文章图片加载失败，请确认图片可访问后重试');}) : Promise.resolve()),
    ]),limit]);
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  signal?.throwIfAborted();
}

async function settleDiagrams(article, signal) {
  if (!article.querySelector('[data-diagram="mermaid"]')) return;
  // The full local renderer upgrades SVG asynchronously. Wait for its DOM to
  // settle, keeping the visible SVG/source fallback if that renderer is offline.
  await new Promise(resolve=>{
    let quiet;
    const observer=new article.ownerDocument.defaultView.MutationObserver(()=>{clearTimeout(quiet);quiet=setTimeout(done,600);});
    const done=()=>{clearTimeout(quiet);clearTimeout(limit);observer.disconnect();signal?.removeEventListener('abort',done);resolve();};
    const limit=setTimeout(done,10000);
    observer.observe(article,{subtree:true,childList:true,attributes:true});
    quiet=setTimeout(done,600);signal?.addEventListener('abort',done,{once:true});
  });
  signal?.throwIfAborted();
}

export async function printArticle(article, { title = '文章', signal } = {}) {
  await settleDiagrams(article,signal);
  await readyForPrint(article,signal);
  const document=article.ownerDocument, win=document.defaultView;
  const html=buildArticlePrintDocument(article,{title});
  if (typeof win.StudyNative?.printHtml === 'function') {
    win.StudyNative.printHtml(html,title); return { native:true };
  }
  if (win.StudyNative) throw new Error('当前应用版本尚不支持 PDF，请安装新版学习库');
  const frame=document.createElement('iframe');frame.title='文章打印预览';frame.setAttribute('aria-hidden','true');
  Object.assign(frame.style,{position:'fixed',width:'1px',height:'1px',left:'-10000px',top:'0',border:'0'});
  let timeout;
  const remove=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',remove);frame.remove();};
  signal?.addEventListener('abort',remove,{once:true});
  try {
    await new Promise((resolve,reject)=>{
      frame.onload=resolve;frame.onerror=()=>reject(new Error('无法打开 PDF 打印文档'));
      frame.srcdoc=html;document.body.append(frame);
      timeout=setTimeout(()=>reject(new Error('PDF 打印文档加载超时')),15000);
    });
    clearTimeout(timeout); await readyForPrint(frame.contentDocument.body,signal);
    frame.contentWindow.addEventListener('afterprint',remove,{once:true});
    timeout=setTimeout(remove,600000);
    frame.contentWindow.focus();frame.contentWindow.print();return { native:false };
  } catch (error) {remove();throw error;}
}
