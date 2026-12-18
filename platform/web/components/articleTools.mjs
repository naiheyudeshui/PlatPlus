import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
import { openWorkbenchPanel } from './actionMenu.mjs';
import { createUiIcon } from '../icons.mjs';

const STYLES=[['none','不编号'],['decimal','数字'],['chinese','中文数字'],['chinese-upper','中文大写'],['roman','罗马数字'],['chapter','中文章节']];
export function headingStylesFor(format={}) {
  if(format.heading_styles)return [...format.heading_styles];
  return format.numbering && format.numbering!=='mixed' ? ['none',...Array(5).fill(format.numbering)] : ['none','chapter',...Array(4).fill('decimal')];
}
export function headingStyleExample(style,level) {
  const depth=Math.max(1,level-1);
  const digit={decimal:'1',chinese:'一','chinese-upper':'壹',roman:'I'}[style];
  return style==='none'?'标题':style==='chapter'?'第一章 标题':Array(depth).fill(digit).join('.')+' 标题';
}
export async function chooseArticleHeadingStyles({document,anchor,styles,signal}) {
  const panel=openWorkbenchPanel({document,anchor,label:'标题格式',signal,className:'wb-article-heading-panel'});
  const title=document.createElement('strong');title.textContent='标题格式';panel.element.append(title);
  const draft=[...styles];
  for(let index=0;index<6;index++) {
    const row=document.createElement('label');row.className='wb-article-heading-row';
    const name=document.createElement('span');name.textContent=`H${index+1} · ${index===0?'文章标题':['一','二','三','四','五'][index-1]+'级章节'}`;
    const select=document.createElement('select');select.setAttribute('aria-label',`H${index+1} 标题格式`);
    const example=document.createElement('small');example.dataset.headingExample=String(index+1);
    for(const [value,label] of STYLES){const option=document.createElement('option');option.value=value;option.textContent=`${label} · ${headingStyleExample(value,index+1)}`;select.append(option);}
    select.value=draft[index];example.textContent=headingStyleExample(select.value,index+1);
    select.addEventListener('change',()=>{draft[index]=select.value;example.textContent=headingStyleExample(select.value,index+1);});
    row.append(name,select,example);panel.element.append(row);
  }
  const footer=document.createElement('footer');
  for(const [label,value]of [['取消',null],['应用',draft]]){const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset.headingAction=label==='应用'?'apply':'cancel';if(value)button.className='primary';button.addEventListener('click',()=>panel.close(value));footer.append(button);}
  panel.element.append(footer);panel.position();panel.element.querySelector('select')?.focus({preventScroll:true});return panel.closed;
}

/** Search plain text nodes in the current article surface; never rewrite Markdown. */
export function createArticleSearch({document,anchor,body,target,signal}) {
  let panel=null,query='',matches=[],current=-1;
  const clear=()=>{
    for(const mark of matches)if(mark.isConnected){const parent=mark.parentNode;mark.replaceWith(document.createTextNode(mark.textContent));parent.normalize();}
    matches=[];current=-1;
  };
  const status=()=>{if(panel)panel.element.querySelector('[role=status]').textContent=matches.length?`${current+1} / ${matches.length}${matches.length===1000?'+':''}`:query?'没有找到':'输入要查找的文字';};
  const move=step=>{
    if(!matches.length)return;matches[current]?.classList.remove('is-current');current=(current+step+matches.length)%matches.length;
    const mark=matches[current];mark.classList.add('is-current');body.scrollTop+=mark.getBoundingClientRect().top-body.getBoundingClientRect().top-24;status();
  };
  const refresh=()=>{
    clear();const root=target();if(!query||!root){status();return;}
    const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
    const walker=document.createTreeWalker(root,document.defaultView.NodeFilter.SHOW_TEXT,{acceptNode:node=>node.parentElement.closest('svg,button,script,style,[hidden]')?2:1});
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){
      if(matches.length>=1000)break;
      const text=node.textContent,fragment=document.createDocumentFragment();let cursor=0;pattern.lastIndex=0;
      for(const match of text.matchAll(pattern)){
        if(matches.length>=1000)break;
        fragment.append(document.createTextNode(text.slice(cursor,match.index)));const mark=document.createElement('mark');mark.dataset.articleSearch='';mark.textContent=match[0];fragment.append(mark);matches.push(mark);cursor=match.index+match[0].length;
      }
      if(cursor){fragment.append(document.createTextNode(text.slice(cursor)));node.replaceWith(fragment);}
    }
    move(1);status();
  };
  const close=()=>panel?.close();
  const toggle=()=>{
    if(panel){close();return;}
    panel=openWorkbenchPanel({document,anchor,label:'搜索文章',signal,className:'wb-article-search-panel',interactWithin:anchor.closest('.wb-tree-article-page')});const active=panel;
    const input=document.createElement('input');input.type='search';input.placeholder='搜索文章';input.setAttribute('aria-label','搜索文章内容');input.value=query;
    const count=document.createElement('output');count.setAttribute('role','status');
    const controls=document.createElement('div');controls.className='wb-article-search-controls';
    for(const [label,icon,handler]of [['上一处','collapse',()=>move(-1)],['下一处','next',()=>move(1)],['关闭搜索','close',close]]){
      const button=document.createElement('button');button.type='button';button.setAttribute('aria-label',label);button.title=label;button.append(createUiIcon(document,icon));button.addEventListener('click',handler);controls.append(button);
    }
    const articleSearch = bindSearchBox({
      input, onInput(value) { query=value; refresh(); },
      onSubmit(value, event) { move(event.shiftKey ? -1 : 1); },
    });
    active.element.append(input,count,controls);active.position();anchor.setAttribute('aria-expanded','true');refresh();input.focus({preventScroll:true});
    active.closed.then(()=>{articleSearch.dispose();if(panel===active){panel=null;clear();anchor.setAttribute('aria-expanded','false');}});
  };
  anchor.addEventListener('click',toggle);signal?.addEventListener('abort',clear,{once:true});
  return{refresh:()=>{if(panel)refresh();},close,dispose(){close();clear();anchor.removeEventListener('click',toggle);signal?.removeEventListener('abort',clear);}};
}
