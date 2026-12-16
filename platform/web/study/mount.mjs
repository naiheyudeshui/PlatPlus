/** Platform routes a study panel may still call directly: files, manuals, edit leases, change feed. */
const PLATFORM = /^\/api\/(platform\/|manuals\/|leases|changes|impact|metric|metrics|dashboard|object)/;
export const PASS = Symbol('pass');

/**
 * A platplus/2 study panel: `api` answers the panel's study-kb requests with the plugin's
 * own functions (context.call) and returns PASS for platform routes (ADR 0016).
 *
 * The study panels register handlers for what a drop did (`interactions.handle(name, fn)`,
 * e.g. the calendar keeps an undo entry for 'task.schedule'). `results` maps a function the
 * host ran for a gesture onto such a handler: `{[pluginFunction]: (value, handlers) => …}`;
 * a gesture whose results none of them takes just reloads the panel.
 */
export function mountStudyPanel(container, context, render, { api, extra = {}, results = {} } = {}) {
  const routed = async (path, payload) => {
    const answer = await api(path, payload);
    if (answer !== PASS) return answer;
    if (!PLATFORM.test(path)) throw new Error('这个窗格不再提供 ' + path.split('?')[0]);
    return context.request(path, payload);
  };
  const gestures = context.gestures;
  const handlers = new Map();
  const handle = (name, handler) => {
    handlers.set(name, handler);
    return () => { if (handlers.get(name) === handler) handlers.delete(name); };
  };
  const mounted = mountPanel(container, context, render, {
    api: routed,
    extra: {
      slot: gestures ? (name, resolver) => gestures.slot(name, resolver) : undefined,
      interactions: gestures && { start: gestures.start, handle,
        gesture: (sourceElement, targetElement, values) => gestures.perform(sourceElement, targetElement, values) },
      ...extra,
    },
  });
  const reload = mounted.dataChanged;
  mounted.dataChanged = (change = {}) => {
    const taken = (change.gesture?.results || []).filter(result => results[result.function]);
    if (!taken.length) return reload(change);
    Promise.all(taken.map(result => results[result.function](result.value, handlers)))
      .catch(error => { console.error(error); reload(change); });
  };
  return mounted;
}

function mountPanel(container, context, render, { api: send, extra }) {
  const panel = container.ownerDocument.createElement('div');
  panel.className = 'productivity-panel';
  container.append(panel);
  let disposed = false;
  let presentation = context.presentation;
  const api = async (...args) => {
    if (disposed && !(args[0] === '/api/plugin/config/lease' && args[1]?.release)) throw new Error('窗格已关闭');
    return send(...args);
  };
  const renderResult = render(panel, {
    api, postApi: api, instanceId: context.instanceId, presentationMode: presentation.mode,
    slot: context.slot, interactions: context.interactions, openTasks: context.openTasks,
    taskId: context.taskId, showHelp: context.showHelp,
    ...extra,
  });
  Promise.resolve(renderResult).then(() => {
    if (disposed) return;
    panel.updatePresentation?.({ presentationMode: presentation.mode });
  }).catch(error => {
    if (!disposed) {
      const message = panel.ownerDocument.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = error.message;
      panel.append(message);
    }
  });
  return {
    updatePresentation(next) {
      presentation = next;
      panel.updatePresentation?.({ presentationMode: next.mode });
    },
    // Another pane or caller changed data this panel shows (ADR 0014): reload it.
    dataChanged() {
      if (!disposed) Promise.resolve(panel.refresh ? panel.refresh() : panel.refreshContext?.()).catch(() => {});
    },
    dispose() {
      disposed = true;
      panel.dispose?.();
      panel.remove();
    },
  };
}

const FLAGS = new Set(['include_closed', 'archived', 'calendar', 'with_ancestors']);
const NUMBERS = new Set(['limit', 'offset', 'history']);

/** Query parameters of a study-kb read as function args: flags as booleans, counts as integers. */
export function numericParams(params, allowed) {
  const args = {};
  for (const [name, value] of params) {
    if (!allowed.includes(name)) continue;
    if (FLAGS.has(name)) args[name] = value === '1' || value === 'true';
    else if (NUMBERS.has(name)) args[name] = Number.parseInt(value, 10);
    else args[name] = value;
  }
  return args;
}

export const unsupported = () => PASS;
