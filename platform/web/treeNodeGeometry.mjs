// Measure the same title, Markdown and source text for preview and editing.
export function measureNodeDraft(doc,draft,width,renderMarkdown){
 const probe=doc.createElement('div');probe.className='study-tree-workspace';
 probe.style.cssText=`position:fixed;left:-100000px;top:0;width:${width}px;visibility:hidden;pointer-events:none;`;
 const title=doc.createElement('textarea'),source=doc.createElement('textarea'),body=doc.createElement('div');
 title.value=draft.title;source.value=draft.content_md;
 const base='display:block;box-sizing:border-box;min-height:0;height:0;border:0;resize:none;overflow:hidden;';
 title.style.cssText=base+`width:${width-84}px;padding:12px 14px;font:16px/22px sans-serif;`;
 source.style.cssText=base+`width:${width-8}px;padding:0 0 36px;font:13px/19.5px sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;`;
 body.className='wb-tree-inline-content';body.style.cssText='height:auto;max-height:none;overflow:visible;padding:4px 4px 40px;';
 if(renderMarkdown)renderMarkdown(draft.content_md,body);else body.textContent=draft.content_md;
 probe.append(title,source,body);doc.body.append(probe);
 const result={title:Math.max(64,title.scrollHeight+1),body:Math.max(64,source.scrollHeight+9,body.scrollHeight+1)};
 probe.remove();return result;
}
