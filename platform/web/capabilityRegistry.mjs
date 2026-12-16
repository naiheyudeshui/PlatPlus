// Versioned host services. Service availability and permission grants are separate.
import { assertInlineSchema, validateInlineSchema } from "./schemaValidation.mjs";
const idPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const clone = (value) => value === undefined ? undefined : structuredClone(value);

export function parseVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value || "");
  if (!match) throw new TypeError(`Invalid semantic version: ${value}`);
  if (match[4]?.split(".").some((part) => !part || (/^\d+$/.test(part) && part.length > 1 && part.startsWith("0")))) throw new TypeError(`Invalid semantic version: ${value}`);
  return { numbers: match.slice(1, 4).map(Number), prerelease: match[4] || "" };
}
const compare = (left, right) => {
  for (let index = 0; index < 3; index++) if (left.numbers[index] !== right.numbers[index]) return Math.sign(left.numbers[index] - right.numbers[index]);
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  const a = left.prerelease.split("."), b = right.prerelease.split(".");
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (a[index] === b[index]) continue;
    if (a[index] === undefined) return -1;
    if (b[index] === undefined) return 1;
    const numericA = /^\d+$/.test(a[index]), numericB = /^\d+$/.test(b[index]);
    if (numericA && numericB) return Math.sign(Number(a[index]) - Number(b[index]));
    if (numericA !== numericB) return numericA ? -1 : 1;
    return a[index] < b[index] ? -1 : 1;
  }
  return 0;
};

export function satisfiesVersion(version, range) {
  const actual = parseVersion(version);
  if (typeof range !== "string" || !range.trim()) throw new TypeError("A semantic version range is required");
  return range.split("||").some((part) => {
    const terms = part.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/);
    if (actual.prerelease && !terms.some((term) => term.includes("-"))) return false;
    return terms.every((term) => {
      if (term === "*") return !actual.prerelease;
      const match = /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(term);
      if (!match) throw new TypeError(`Unsupported semantic version range: ${range}`);
      const requested = parseVersion(match[2]);
      const difference = compare(actual, requested);
      switch (match[1] || "=") {
        case "=": return difference === 0;
        case ">=": return difference >= 0;
        case "<=": return difference <= 0;
        case ">": return difference > 0;
        case "<": return difference < 0;
        case "~": return difference >= 0 && actual.numbers[0] === requested.numbers[0] && actual.numbers[1] === requested.numbers[1];
        case "^": {
          const boundary = requested.numbers.findIndex((number) => number !== 0);
          const fixed = boundary === -1 ? 2 : boundary;
          return difference >= 0 && actual.numbers.slice(0, fixed + 1).every((number, index) => number === requested.numbers[index]);
        }
        default: return false;
      }
    });
  });
}

// Only a small data expression is accepted; expressions never contain JS source.
export function matchesContext(condition, context = {}, depth = 0) {
  if (condition === undefined) return true;
  if (depth > 32) throw new TypeError("Context condition is too deep");
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) throw new TypeError("Invalid context condition");
  const fields = Object.keys(condition);
  if (fields.length !== 1) throw new TypeError("One condition operator is required");
  const [operator] = fields, value = condition[operator];
  if (operator === "all" || operator === "any") {
    if (!Array.isArray(value) || value.length > 32) throw new TypeError("Invalid condition list");
    const results = value.map((item) => matchesContext(item, context, depth + 1));
    return operator === "all" ? results.every(Boolean) : results.some(Boolean);
  }
  if (operator === "not") return !matchesContext(value, context, depth + 1);
  if (operator === "equals") {
    if (!value || typeof value.key !== "string" || !["locale", "theme", "presentation", "pageId", "selection"].includes(value.key)) throw new TypeError("Unknown context key");
    return context[value.key] === value.value;
  }
  throw new TypeError(`Unknown context operator: ${operator}`);
}

export function createCapabilityRegistry({ validate = validateInlineSchema, log = () => {} } = {}) {
  const services = new Map();
  const register = (descriptor, implementation) => {
    if (!descriptor || !idPattern.test(descriptor.id) || !implementation || !Object.keys(descriptor.methods || {}).length || !["none", "own-instance", "bound-inputs", "administrator"].includes(descriptor.permissionPolicy) || !["host", "workspace", "instance"].includes(descriptor.lifecycle)) throw new TypeError("Invalid service descriptor");
    parseVersion(descriptor.version);
    if (services.has(descriptor.id)) throw new Error(`Service already registered: ${descriptor.id}`);
    for (const [method, definition] of Object.entries(descriptor.methods || {})) {
      if (!idPattern.test(method) || !definition || typeof implementation[method] !== "function") throw new TypeError(`Invalid service method: ${method}`);
      if (validate === validateInlineSchema) { assertInlineSchema(definition.requestSchema); assertInlineSchema(definition.resultSchema); }
    }
    const entry = { descriptor: clone(descriptor), implementation };
    services.set(descriptor.id, entry);
    return { dispose() { if (services.get(descriptor.id) === entry) services.delete(descriptor.id); } };
  };
  const describe = () => Object.fromEntries([...services].map(([id, entry]) => [id, clone(entry.descriptor)]));
  const negotiate = (manifest) => {
    const available = {}, unsupported = {}, missing = [];
    for (const kind of ["requires", "optional"]) {
      for (const [id, range] of Object.entries(manifest.capabilities?.[kind] || {})) {
        const descriptor = services.get(id)?.descriptor;
        const compatible = descriptor && satisfiesVersion(descriptor.version, range);
        if (compatible) available[id] = descriptor.version;
        else if (kind === "requires") missing.push(id);
        else unsupported[id] = descriptor ? "incompatible-version" : "unavailable";
      }
    }
    return { ok: missing.length === 0, available, unsupported, missing };
  };
  const bind = (manifest, identity, { permissions = [], signal, getContext = () => ({}), timeoutMs = 5000 } = {}) => {
    const grants = new Set(permissions);
    const principal = Object.freeze(clone(identity));
    const declared = { ...manifest.capabilities?.optional, ...manifest.capabilities?.requires };
    return { negotiate: () => negotiate(manifest), async invoke(id, method, payload = {}, options = {}) {
      const requestId = globalThis.crypto?.randomUUID?.() || `request-${Date.now()}-${Math.random()}`;
      const started = performance.now();
      let status = "error", failure, timer, abortListener, outerAbort;
      const controller = new AbortController();
      const result = (value) => ({ requestId, status, ...(value !== undefined ? { value } : {}), ...(failure ? { error: failure } : {}) });
      try {
        const entry = services.get(id);
        if (!declared[id] || !entry || !satisfiesVersion(entry.descriptor.version, declared[id]) || !entry.descriptor.methods?.[method]) {
          status = "unsupported"; return result();
        }
        if (signal?.aborted || options.signal?.aborted) { status = "cancelled"; return result(); }
        const definition = entry.descriptor.methods[method];
        if (definition.permission && !grants.has(definition.permission)) throw Object.assign(new Error("Permission denied"), { code: "permission-denied" });
        if (!validate(definition.requestSchema, payload)) throw Object.assign(new Error("Invalid request"), { code: "invalid-request" });
        const aborted = new Promise((_, reject) => {
          abortListener = () => reject(Object.assign(new Error("Request cancelled"), { code: "cancelled" }));
          controller.signal.addEventListener("abort", abortListener, { once: true });
        });
        outerAbort = () => controller.abort();
        signal?.addEventListener("abort", outerAbort, { once: true });
        options.signal?.addEventListener("abort", outerAbort, { once: true });
        const deadline = Math.max(1, Math.min(options.timeoutMs || definition.timeoutMs || timeoutMs, 30000));
        const timedOut = new Promise((_, reject) => { timer = setTimeout(() => {
          reject(Object.assign(new Error("Request timed out"), { code: "timeout" }));
          controller.abort();
        }, deadline); });
        const value = await Promise.race([
          Promise.resolve().then(() => entry.implementation[method](clone(payload), Object.freeze({ ...clone(getContext()), ...principal, requestId, signal: controller.signal }))),
          aborted, timedOut,
        ]);
        if (!validate(definition.resultSchema, value)) throw Object.assign(new Error("Invalid service result"), { code: "invalid-result" });
        status = "ok"; return result(value);
      } catch (error) {
        status = error.code === "cancelled" ? "cancelled" : "error";
        failure = { code: error.code || "service-failed", message: String(error.message || error), retryable: error.code === "timeout" };
        return result();
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", abortListener);
        signal?.removeEventListener("abort", outerAbort);
        options.signal?.removeEventListener("abort", outerAbort);
        try { log({ ...principal, requestId, capability: id, method, status, durationMs: performance.now() - started, ...(failure ? { code: failure.code } : {}) }); } catch { /* Logging must not change a service result. */ }
      }
    } };
  };
  return { register, describe, negotiate, bind };
}
