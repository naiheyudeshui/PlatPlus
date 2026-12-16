/** Closing a note requires an explicit choice; Escape always keeps editing. */
export function chooseEditorExit({document:doc,owner}) {
  if(!owner.isConnected)return Promise.resolve('continue');
  const dialog=doc.createElement('dialog');dialog.className='wb-confirm-dialog';
  const form=doc.createElement('form');form.method='dialog';
  dialog.setAttribute('aria-label','返回前保存修改');
  const heading=doc.createElement('h3');heading.textContent='返回前保存修改？';
  const message=doc.createElement('p');message.textContent='保存并返回会先确认全部修改已保存。放弃修改只丢弃尚未保存的内容，已自动保存的内容会保留。';
  const footer=doc.createElement('footer');
  const previous=doc.activeElement;
  return new Promise(resolve=>{
    let finished=false,observer;
    const finish=value=>{
      if(finished)return;finished=true;observer?.disconnect();dialog.remove();
      if(previous?.isConnected)previous.focus?.({preventScroll:true});resolve(value);
    };
    for(const [value,label,style] of [['continue','继续编辑',''],['discard','放弃修改','danger'],['save','保存并返回','primary']]){
      const b=doc.createElement('button');b.type='button';b.textContent=label;b.className=style;
      b.addEventListener('click',()=>finish(value));footer.append(b);
    }
    form.append(heading,message,footer);dialog.append(form);doc.body.append(dialog);
    form.addEventListener('submit',e=>{e.preventDefault();finish('continue');});
    dialog.addEventListener('cancel',e=>{e.preventDefault();finish('continue');});
    dialog.addEventListener('close',()=>finish('continue'));
    if(doc.defaultView.MutationObserver){observer=new doc.defaultView.MutationObserver(()=>{if(!owner.isConnected)finish('continue');});observer.observe(doc.body,{childList:true,subtree:true});}
    if(dialog.showModal)dialog.showModal();else dialog.setAttribute('open','');
    footer.firstElementChild.focus();
  });
}
