/**
 * Gestures between platplus/2 panes (ADR 0016, redesign 2.3).
 *
 * An element stands for one row of a module:
 *
 *   data-pp-module="taskCard" data-pp-key="T42"
 *
 * Dragging such an element onto an element of another pane runs the interaction the user
 * confirmed between the two modules: the page only names both ends and the values the
 * target supplies under the pointer (`slot(name, resolver)`), and the host decides what
 * runs (POST /api/v2/gesture). Several registrations let the user choose; a registration
 * that prefills a form hands the prefill to the target pane (`onPrefill(module, handler)`).
 * Moving a row among rows of the same module inside one pane stays with the pane's own controls.
 */
import { beginTransferDrag } from './dragGesture.mjs';

export function createGestureLayer(document, { request, choose, onError = () => {}, onDone = () => {} }) {
  let registry = [];
  const panes = new Map();
  let source = null, marked = null;
  const abort = new (document.defaultView?.AbortController ?? AbortController)();

  const paneOf = element => {
    const root = element?.closest?.('[data-pp-pane]');
    return root ? panes.get(root) : undefined;
  };

  function identify(node) {
    const element = node?.closest?.('[data-pp-module]');
    const pane = paneOf(element);
    if (!pane) return null;
    const module = element.dataset.ppModule;
    return {pane, element, plugin: pane.pluginId, module, key: element.dataset.ppKey || null};
  }

  const matching = (from, to) => registry.filter(spec => ['drop', 'attach'].includes(spec.gesture) &&
    spec.source.plugin === from.plugin && spec.source.module === from.module &&
    spec.target.plugin === to.plugin && spec.target.module === to.module);

  function resolve(event) {
    if (!source?.element.isConnected) return {};
    const target = identify(event.target);
    // A drop onto the same row is a no-op. Same-module reordering (a different key)
    // and same-pane moves between modules are host gestures too; the registry decides
    // whether a matching interaction exists.
    if (!target || (target.pane === source.pane && target.module === source.module &&
                    target.key != null && target.key === source.key)) return {};
    const specs = matching(source, target);
    if (!specs.length) return {};
    const resolver = target.pane.resolvers.get(target.module);
    const values = resolver ? resolver(event, target.element) : {};
    if (values === null) return {};
    return { target, specs, values: values || {} };
  }

  const clearMark = () => { marked?.removeAttribute('data-interaction-drop'); marked = null; };
  const clear = () => { clearMark(); source = null; };
  const listen = (type, listener) => document.addEventListener(type, listener, { capture: true, signal: abort.signal });
  listen('dragend', clear);
  listen('dragleave', event => { if (!event.relatedTarget) clearMark(); });
  listen('dragover', event => {
    if (!source) return;
    const match = resolve(event);
    clearMark();
    if (!match.specs) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    marked = match.target.element;
    marked.setAttribute('data-interaction-drop', match.specs.length === 1 ? match.specs[0].label : '选择要做的事');
  });
  listen('drop', event => {
    if (!source) return;
    const match = resolve(event);
    const from = source;
    clear();
    if (!match.specs) return;
    event.preventDefault();
    event.stopPropagation();
    void run(from, match.target, match.values).catch(onError);
  });

  async function run(from, to, values, interaction) {
    const payload = {
      gesture: 'drop', requestId: crypto.randomUUID(), values,
      source: { plugin: from.plugin, module: from.module, key: from.key },
      target: { plugin: to.plugin, module: to.module, key: to.key },
      ...(interaction ? { interaction } : {}),
    };
    const result = await request('/api/v2/gesture', payload, { pane: from.pane });
    if (result.choices) {
      const chosen = await choose(result.choices, to.element);
      if (chosen) return run(from, to, values, chosen);
      return null;
    }
    if (result.board) {
      const handler = to.pane.prefill.get(to.module);
      if (!handler) {
        await request('/api/v2/board/drop', { board: result.board }, { pane: to.pane, quiet: true });
        throw new Error('目标窗格不能接收这次拖放');
      }
      await handler(result);
    }
    onDone({ source: from.pane, target: to.pane, result });
    return result;
  }

  return {
    /** Register a pane root for its declared modules. */
    attach(root, { pluginId, instanceId }) {
      const pane = { root, pluginId, instanceId, resolvers: new Map(), prefill: new Map() };
      root.dataset.ppPane = instanceId;
      panes.set(root, pane);
      // Components that do not run their own drag logic get the gesture for free:
      // any annotated module row with a registered drag interaction becomes a source.
      const autoStart = event => {
        if (source || event.defaultPrevented) return;
        const found = identify(event.target);
        if (!found || found.pane !== pane || !event.dataTransfer) return;
        if (!registry.some(spec => spec.source.plugin === found.plugin && spec.source.module === found.module)) return;
        source = found;
        beginTransferDrag(event, {type: 'platplus.module',
          payload: JSON.stringify({plugin: found.plugin, module: found.module, key: found.key}),
          label: found.element?.getAttribute?.('data-pp-label') || ''});
      };
      root.addEventListener('dragstart', autoStart, true);
      return {
        start(event, label) {
          if (source) return true;
          const found = identify(event.target);
          if (!found || !event.dataTransfer) return false;
          if (!registry.some(spec => spec.source.plugin === found.plugin && spec.source.module === found.module)) return false;
          source = found;
          beginTransferDrag(event, { type: 'platplus.module', payload: JSON.stringify({ plugin: found.plugin, module: found.module, key: found.key }), label });
          return true;
        },
        /** Run a module-to-module gesture for a component that keeps its own pointer preview. */
        async perform(sourceElement, targetElement, values = {}) {
          const from = identify(sourceElement);
          const to = identify(targetElement);
          if (!from || !to) return null;
          if (from.pane === to.pane && from.module === to.module && from.key != null && from.key === to.key) return null;
          if (!matching(from, to).length) return null;
          return run(from, to, values || {});
        },
        slot(name, resolver) {
          pane.resolvers.set(name, resolver);
          return () => { if (pane.resolvers.get(name) === resolver) pane.resolvers.delete(name); };
        },
        onPrefill(module, handler) {
          pane.prefill.set(module, handler);
          return () => { if (pane.prefill.get(module) === handler) pane.prefill.delete(module); };
        },
        dispose() { root.removeEventListener('dragstart', autoStart, true); panes.delete(root); delete root.dataset.ppPane;
          if (source?.pane === pane) clear(); },
      };
    },
    /**
     * What a help drop at `node` points at: the function a control runs (data-pp-op) or the
     * module of the row or slot under it, with the pane it is in; null outside platplus/2 panes.
     */
    helpTarget(node) {
      const pane = paneOf(node);
      if (!pane) return null;
      const control = node.closest?.('[data-pp-op]');
      const found = identify(node);
      const operation = control && pane.root.contains(control) ? control.dataset.ppOp : undefined;
      const moduleId = found?.pane === pane ? found.module : undefined;
      const targetId = operation || moduleId;
      return targetId ? {pluginId: pane.pluginId, instanceId: pane.instanceId, targetId, moduleId,
        element: operation ? control : found.element} : null;
    },
    /** Replace the effective registrations, e.g. after one was confirmed or disabled. */
    update(next) { clear(); registry = next.filter(spec => spec.effective); },
    dispose() { clear(); abort.abort(); panes.clear(); },
  };
}
