import { chooseWorkbenchAction } from './actionMenu.mjs?v=20261105-toolbar4';

/** One set of actions, inline in a wide pane and in an anchored menu when compact. */
export function createResponsiveActionGroup({ document: doc = globalThis.document, label, trigger, actions, onError = () => {} }) {
  const element = doc.createElement('div'); element.className = 'wb-responsive-action-group';
  element.setAttribute('role', 'group'); element.setAttribute('aria-label', label);
  const inline = doc.createElement('div'); inline.className = 'wb-responsive-action-inline';
  for (const action of actions) inline.append(action.button);
  trigger.classList.add('wb-responsive-action-trigger');
  trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
  element.append(inline, trigger);
  let lifetime = null, disposed = false;
  const closeMenu = () => lifetime?.abort();
  const sync = () => { trigger.disabled = actions.every(action => action.button.disabled); };
  trigger.addEventListener('click', async () => {
    if (disposed || trigger.disabled) return;
    if (lifetime) { closeMenu(); return; }
    const current = new AbortController(); lifetime = current;
    trigger.setAttribute('aria-expanded', 'true');
    try {
      const id = await chooseWorkbenchAction({ document: doc, anchor: trigger, signal: current.signal,
        items: actions.map(action => ({ id: action.id, label: action.label, icon: action.button.querySelector('svg'), disabled: action.button.disabled })) });
      if (!disposed && id) {
        const action = actions.find(action => action.id === id);
        if (action && !action.button.disabled) action.button.click();
      }
    } catch (error) { if (!disposed) onError(error); }
    finally { if (lifetime === current) { lifetime = null; trigger.setAttribute('aria-expanded', 'false'); sync(); } }
  });
  const Observer = doc.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(() => { if (lifetime && !trigger.getClientRects().length) closeMenu(); }) : null;
  observer?.observe(element);
  sync();
  return { element, sync, closeMenu, dispose() { disposed = true; closeMenu(); observer?.disconnect(); } };
}
