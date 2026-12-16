/** Replaceable status messages: successes expire, pending work and errors stay visible. */
export function createStatusFeedback(element) {
  const view=element.ownerDocument.defaultView;
  let timer,disposed=false;
  return {
    show(text,{error=false,transient=false}={}) {
      if(disposed)return;
      view.clearTimeout(timer);
      element.textContent=text;
      element.hidden=!text;
      element.dataset.state=error?'error':'';
      if(text&&transient)timer=view.setTimeout(()=>{element.textContent='';element.hidden=true;},3000);
    },
    dispose() {disposed=true;view.clearTimeout(timer);},
  };
}
