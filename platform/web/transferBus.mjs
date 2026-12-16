export const TRANSFER_MIME = "application/x-workbench-transfer";
export const TRANSFER_SCHEMA = "workbench.transfer/v1";

const TRANSFER_TYPES = new Set(["workbench.table/ref", "workbench.row/ref", "study.time/span", "workbench.tree/subtree", "workbench.file/ref", "workbench.mermaid/source"]);

function fail(message) {
  throw new TypeError(message);
}

export function createTransferEnvelope(type, payload) {
  if (!TRANSFER_TYPES.has(type)) fail(`unsupported transfer type: ${type}`);
  const envelope = { schema: TRANSFER_SCHEMA, type, payload };
  assertTransferEnvelope(envelope);
  return envelope;
}

export function assertTransferEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("transfer envelope must be an object");
  if (value.schema !== TRANSFER_SCHEMA) fail("transfer envelope has an invalid schema");
  if (!TRANSFER_TYPES.has(value.type)) fail(`unsupported transfer type: ${value.type}`);
  if (!value.payload || typeof value.payload !== "object" || Array.isArray(value.payload)) fail("transfer payload must be an object");
  const payload = value.payload;
  if(value.type==='workbench.mermaid/source' && Object.keys(payload).some(key=>!['title','source','documentId'].includes(key)))fail('unexpected Mermaid transfer field');
  if(value.type==='workbench.mermaid/source' && (typeof payload.title!=='string'||!payload.title.trim()||payload.title.length>150||typeof payload.source!=='string'||!payload.source.trim()||payload.source.length>100000||(payload.documentId!==undefined&&(typeof payload.documentId!=='string'||!payload.documentId||payload.documentId.length>200))))fail('Mermaid transfer requires bounded title, source and optional documentId');
  if (value.type === 'workbench.tree/subtree' && (typeof payload.token !== 'string' || !/^[a-f0-9]{32}$/.test(payload.token) || typeof payload.title !== 'string' || !Number.isInteger(payload.count) || payload.count < 1 || payload.count > 5000)) fail('tree subtree requires a snapshot token, title and bounded node count');
  if (value.type === "workbench.table/ref") {
    if (!["common", "appearance", "base"].includes(payload.kind) || typeof payload.name !== "string" || !payload.name.trim()) {
      fail("workbench.table/ref payload requires kind and name");
    }
  }
  if (value.type === "workbench.row/ref") {
    if (typeof payload.name !== "string" || !payload.name.trim() || !payload.row || typeof payload.row !== "object" || Array.isArray(payload.row)) {
      fail("workbench.row/ref payload requires name and a row object");
    }
  }
  if (value.type === "study.time/span") {
    if (typeof payload.seconds !== "number" || !Number.isFinite(payload.seconds) || payload.seconds < 0
      || typeof payload.label !== "string" || !payload.label.trim()
      || typeof payload.sourceId !== "string" || !payload.sourceId.trim()) {
      fail("study.time/span payload requires non-negative seconds, label and sourceId");
    }
  }
  if (value.type === "workbench.file/ref") {
    const validId = typeof payload.assetId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.assetId);
    if (!validId || typeof payload.name !== "string" || !payload.name.trim() || payload.name.length > 255
      || typeof payload.mediaType !== "string" || !payload.mediaType.trim() || payload.mediaType.length > 255
      || !Number.isInteger(payload.bytes) || payload.bytes < 1
      || (payload.sha256 !== undefined && (typeof payload.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(payload.sha256)))) {
      fail("workbench.file/ref payload requires assetId, name, mediaType and positive bytes");
    }
  }
  return value;
}

export function serializeTransfer(value) {
  return JSON.stringify(assertTransferEnvelope(value));
}

export function parseTransfer(value) {
  let parsed;
  try { parsed = typeof value === "string" ? JSON.parse(value) : value; }
  catch { fail("transfer envelope is not valid JSON"); }
  return assertTransferEnvelope(parsed);
}

export function createTransferBus() {
  const registrations = new Map();
  const handlers = new Map();
  return {
    register(pluginId, declaration = {}, transferHandlers = {}) {
      if (!pluginId || typeof pluginId !== "string") fail("pluginId is required");
      const offers = new Set((declaration.offers || []).map((item) => typeof item === "string" ? item : item.type));
      const accepts = new Set((declaration.accepts || []).map((item) => typeof item === "string" ? item : item.type));
      for (const type of registrations.get(pluginId)?.accepts || []) handlers.delete(`${pluginId}:${type}`);
      const registration = { offers, accepts };
      registrations.set(pluginId, registration);
      for (const [type, handler] of Object.entries(transferHandlers)) {
        if (typeof handler !== "function") fail(`handler for ${type} must be a function`);
        handlers.set(`${pluginId}:${type}`, handler);
      }
      return () => {
        if (registrations.get(pluginId) !== registration) return;
        registrations.delete(pluginId);
        for (const type of accepts) handlers.delete(`${pluginId}:${type}`);
      };
    },
    canOffer(pluginId, type) { return registrations.get(pluginId)?.offers.has(type) === true; },
    canAccept(pluginId, type) { return registrations.get(pluginId)?.accepts.has(type) === true; },
    liveAcceptors(type) {
      const ids = [];
      for (const [pluginId, registration] of registrations) {
        if (!registration.accepts.has(type) || !handlers.has(`${pluginId}:${type}`)) continue;
        ids.push(pluginId);
      }
      return ids;
    },
    dispatch(sourcePluginId, targetPluginId, envelope) {
      const checked = assertTransferEnvelope(envelope);
      if (!this.canOffer(sourcePluginId, checked.type)) fail(`plugin ${sourcePluginId} does not offer ${checked.type}`);
      if (!this.canAccept(targetPluginId, checked.type)) fail(`plugin ${targetPluginId} does not accept ${checked.type}`);
      const handler = handlers.get(`${targetPluginId}:${checked.type}`);
      if (!handler) fail(`plugin ${targetPluginId} has no handler for ${checked.type}`);
      return handler(checked.payload, checked);
    },
    // A user drag ends on a pane: the envelope was produced by an offering
    // pane (see dragGesture.beginTransferDrag), so only acceptance is checked.
    deliver(targetPluginId, envelope, context) {
      const checked = assertTransferEnvelope(envelope);
      if (!this.canAccept(targetPluginId, checked.type)) fail(`plugin ${targetPluginId} does not accept ${checked.type}`);
      const handler = handlers.get(`${targetPluginId}:${checked.type}`);
      if (!handler) fail(`plugin ${targetPluginId} has no handler for ${checked.type}`);
      return handler(checked.payload, checked, context);
    },
    dispatchToAcceptors(sourcePluginId, envelope) {
      const checked = assertTransferEnvelope(envelope);
      if (!this.canOffer(sourcePluginId, checked.type)) fail(`plugin ${sourcePluginId} does not offer ${checked.type}`);
      const results = [];
      for (const [pluginId, registration] of registrations) {
        if (pluginId === sourcePluginId || !registration.accepts.has(checked.type)) continue;
        const handler = handlers.get(`${pluginId}:${checked.type}`);
        if (!handler) continue;
        results.push(handler(checked.payload, checked));
      }
      return results;
    },
  };
}
