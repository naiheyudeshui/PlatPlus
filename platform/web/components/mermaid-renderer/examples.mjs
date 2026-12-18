import {createMermaidPreview} from '../mermaidRenderer.mjs';
export function mount(root,{props,emit}) {
  return createMermaidPreview(root,{source:props.source,onError:error=>emit('error',String(error))});
}
