/** Serial snapshots: retries reuse the same request, typing never mutates it. */
import {createRequestId} from './studyRequestId.mjs';
export function createEditorAutosave({view,capture,commit,accept,onError=()=>{},ready=()=>true,interval=30000}) {
  let disposed=false,pending=null,inFlight=null,last=JSON.stringify(capture());
  const flush=({force=false}={})=>{
    if(disposed)return Promise.resolve();
    if(inFlight)return inFlight;
    if(!force&&!ready())return Promise.resolve();
    const current=capture();
    if(!pending&&JSON.stringify(current)===last)return Promise.resolve();
    pending ||= {snapshot:current,id:createRequestId()};
    const attempt=pending;
    inFlight=Promise.resolve().then(()=>commit(attempt.snapshot,attempt.id)).then(result=>{
      if(!disposed){accept(result,attempt.snapshot,attempt.id);last=JSON.stringify(attempt.snapshot);pending=null;}
    }).catch(error=>{if(!disposed)onError(error);throw error;}).finally(()=>{inFlight=null;});
    return inFlight;
  };
  const timer=view.setInterval(()=>{void flush().catch(()=>{});},interval);
  return {flush,get busy(){return Boolean(inFlight);},get pending(){return Boolean(pending);},dispose(){disposed=true;view.clearInterval(timer);}};
}
