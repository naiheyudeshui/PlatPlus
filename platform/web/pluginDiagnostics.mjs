const levels = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, off: 5 };
const allowedFields = new Set(["sessionId", "traceId", "requestId", "workspaceId", "pluginId", "instanceId", "capability", "method", "status", "durationMs", "code", "kind", "phase", "targetId", "revision", "bindingRevision", "datasetRevision", "errors", "width", "height", "browserWidth", "browserHeight", "scrollHeight", "clientHeight", "presentation", "source"]);
export function createDiagnostics({ level = "info", maxEntries = 2000, maxBytes = 2 * 1024 * 1024, sessionId = globalThis.crypto?.randomUUID?.() || String(Date.now()), traceEnabled = false } = {}) {
  if (!(level in levels) || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("Invalid diagnostics limits/level");
  const entries = []; let bytes = 0;
  return { sessionId, setLevel(value) { if (!(value in levels)) throw new TypeError("Unknown log level"); level = value; },
    write(event, severity = "info") {
      if (!(severity in levels) || severity === "off" || levels[severity] < levels[level] || (severity === "trace" && !traceEnabled)) return;
      const entry = { time: new Date().toISOString(), level: severity, sessionId };
      for (const [key, value] of Object.entries(event || {})) if (key !== "sessionId" && allowedFields.has(key) && ["string", "number", "boolean"].includes(typeof value)) entry[key] = typeof value === "string" ? value.slice(0, 500) : value;
      const size = new TextEncoder().encode(JSON.stringify(entry)).length;
      if (size > maxBytes) return;
      entries.push({ entry, size }); bytes += size;
      while (entries.length > maxEntries || bytes > maxBytes) bytes -= entries.shift().size;
    },
    entries: () => entries.map(({ entry }) => ({ ...entry })),
    ndjson: () => entries.map(({ entry }) => JSON.stringify(entry)).join("\n") + (entries.length ? "\n" : ""),
    csv() {
      const columns = ["time", "pluginId", "instanceId", "source", "width", "height", "browserWidth", "browserHeight", "clientHeight", "scrollHeight", "presentation", "durationMs"];
      const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
      return [columns.join(","), ...entries.filter(({ entry }) => entry.kind === "layout").map(({ entry }) => columns.map((name) => quote(entry[name])).join(","))].join("\r\n");
    },
    describe: () => ({ level, sessionId, entries: entries.length, bytes, persisted: false, storage: "memory", traceEnabled }),
    clear() { entries.length = 0; bytes = 0; },
  };
}
