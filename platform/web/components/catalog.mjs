/** Generated metadata and executable examples share one public, data-only registry. */
import {componentCatalog, factories} from './catalog.generated.mjs';
export {componentCatalog};

export function mountComponent(id, root, options = {}) {
  const item = componentCatalog.find(entry => entry.id === id);
  if (!item?.demo || typeof factories[id] !== 'function') throw new Error('组件尚未接入：' + id);
  const defaults = Object.fromEntries(Object.entries(item.properties ?? {}).map(([key, field]) => [key, field.default]));
  const owner = new root.ownerDocument.defaultView.AbortController();
  const handle = factories[id](root, {doc:root.ownerDocument, slots:{}, emit(){}, ...options,
    props:{...defaults,...options.props}, signal:owner.signal});
  if (handle?.element && !handle.element.parentNode) root.append(handle.element);
  return {setMode:handle?.setMode, reveal:handle?.reveal, dispose() {
    if (owner.signal.aborted) return;
    owner.abort();
    handle?.dispose?.();
    root.replaceChildren();
  }};
}
export function mountExample(id, root, options={}) {
  return mountComponent(id,root,{...options,example:true});
}
