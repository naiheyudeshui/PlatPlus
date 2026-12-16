import { createLifecycleTrace } from "./lifecycleTrace.mjs";

const phases = new Set(["discovered", "registered", "mounted", "active", "suspended", "disposing", "disposed", "error"]);

export function createWorkbenchComponent({ id, version, owner = {}, document: doc = globalThis.document, mount, refresh, resize, dispose, trace = createLifecycleTrace() } = {}) {
  if (!id || !version || typeof mount !== "function") throw new TypeError("A component id, version and mount function are required");
  let state = "registered", root = null, disposed = false, mounted = false;
  const emit = (phase, extra = {}) => {
    if (!phases.has(phase)) throw new TypeError(`Unknown component phase: ${phase}`);
    state = phase;
    trace.record({ event: "component.lifecycle", componentId: id, version, owner: { ...owner }, phase, ...extra });
  };
  emit("registered");
  const handle = {
    id, version, owner,
    get state() { return state; },
    get root() { return root; },
    get trace() { return trace.snapshot(); },
    async mount(target) {
      if (disposed) throw new DOMException("Component is disposed", "AbortError");
      if (mounted) return handle;
      if (!target || typeof target.append !== "function") throw new TypeError("A mount target is required");
      root = target;
      try {
        await mount({ root, document: doc, signal: owner.signal, services: owner.services || {} });
        mounted = true; emit("mounted"); emit("active");
      } catch (error) { emit("error", { code: error.code || "mount-failed", message: String(error.message || error) }); throw error; }
      return handle;
    },
    refresh(context = {}) {
      if (disposed || !mounted || typeof refresh !== "function") return;
      refresh(context); emit("active", { reason: "refresh" });
    },
    resize(context = {}) {
      if (disposed || !mounted || typeof resize !== "function") return;
      resize(context); emit("active", { reason: "resize", width: context.width, height: context.height });
    },
    suspend() { if (!disposed && mounted) emit("suspended"); },
    async dispose() {
      if (disposed) return;
      disposed = true; emit("disposing");
      try { await dispose?.({ root, document: doc }); }
      finally { root?.replaceChildren?.(); root = null; mounted = false; emit("disposed"); }
    },
  };
  return handle;
}
