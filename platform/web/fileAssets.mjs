// User files belong to the connected library, not to a plugin installation ZIP.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function assetId(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw new TypeError("Invalid asset ID");
  return value.toLowerCase();
}
export function assetUri(id) { return `wb-asset://${assetId(id)}`; }
export function assetContentUrl(id) { return `/api/platform/files/${assetId(id)}/content`; }
export function parseAssetUri(value) {
  if (typeof value !== "string" || !value.startsWith("wb-asset://")) return null;
  try { return assetId(value.slice(11)); } catch { return null; }
}

export function createFileAssets({ fetcher = globalThis.fetch?.bind(globalThis), base = "/api/platform/files", timeoutMs = 120000, pane } = {}) {
  if (typeof fetcher !== "function") throw new TypeError("File service requires fetch");
  if (!/^\/[a-zA-Z0-9/_-]+$/.test(base)) throw new TypeError("File service must use a same-origin path");
  async function request(path, { signal, responseType = "json", ...options } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("File request timed out")), timeoutMs);
    try {
      let headers = options.headers;
      if (pane?.pluginId && pane?.instanceId) {
        headers = new Headers(headers);
        headers.set("X-PlatPlus-Plugin", pane.pluginId);
        headers.set("X-PlatPlus-Instance", pane.instanceId);
      }
      const response = await fetcher(base + path, { ...options, headers, credentials: "same-origin", redirect: "error", signal: controller.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(data.detail || (typeof data.error === "string" ? data.error : data.error?.message || data.error?.code) || `HTTP ${response.status}`), { status: response.status, code: data.error?.code || data.code });
      }
      if (responseType === "blob") return await response.blob();
      if (responseType === "bytes") return await response.arrayBuffer();
      return await response.json();
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }
  const post = (path, data = {}, options = {}) => request(path, { ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const newId = () => {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(n => n.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const bundleExportUrl = ({ scope = "library", key, adapter, id, pluginId, copyName } = {}) => {
    if (!["library", "theme", "plugin", "unit"].includes(scope)) throw new TypeError("Invalid bundle scope");
    const params = new URLSearchParams({ scope });
    for (const [name, value] of Object.entries({ key, adapter, id, pluginId, copyName })) if (value != null) params.set(name, String(value));
    return base + "/bundles/export?" + params;
  };
  return Object.freeze({
    status: options => request("/status", options),
    initialize: options => post("/initialize", {}, options),
    metadata: (id, options) => request(`/${assetId(id)}`, options),
    usage: (id, options) => request(`/${assetId(id)}/usage`, options),
    auditReferences: options => request("/references/preview", options),
    rebuildReferences: (token, { requestId = newId(), ...options } = {}) => post("/references/rebuild", { token, requestId }, options),
    previewWorkspaceMigration: (configId, options) => post("/workspace-migration/preview", { configId }, options),
    migrateWorkspace: (configId, token, { requestId = newId(), ...options } = {}) => post("/workspace-migration/adopt", { configId, token, requestId }, options),
    contentUrl: id => `${base}/${assetId(id)}/content`,
    readContent: (id, options) => request(`/${assetId(id)}/content`, { ...options, responseType: "bytes" }),
    async upload(file, { requestId = newId(), signal } = {}) {
      if (!file || typeof file.size !== "number" || !file.size || file.size > 256 * 1024 * 1024) throw new Error("Choose a non-empty file up to 256 MiB");
      return request("/upload", { method: "POST", body: file, signal, headers: {
        "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name || "attachment"),
        "X-File-Type": file.type || "application/octet-stream", "X-Request-Id": requestId,
      } });
    },
    getSetting: (key, options) => request(`/settings/${encodeURIComponent(key)}`, options),
    saveSetting: (key, value, expectedRevision, { assetIds, requestId, ...options } = {}) => post(`/settings/${encodeURIComponent(key)}`, { value, expectedRevision, ...(assetIds ? { assetIds } : {}), ...(requestId ? { requestId } : {}) }, options),
    releasePin: (id, options) => post(`/${assetId(id)}/release-pin`, {}, options),
    bundleExportUrl,
    previewBundle(options = {}) {
      const url = bundleExportUrl(options).replace("/bundles/export?", "/bundles/preview?");
      return request(url.slice(base.length));
    },
    exportBundle({ scope = "library", key, adapter, id, pluginId, copyName, ...options } = {}) {
      return request(bundleExportUrl({ scope, key, adapter, id, pluginId, copyName }).slice(base.length), { ...options, responseType: "blob" });
    },
    importBundle(file, { requestId = newId(), replace = false, expectedScope, expectedAdapter, signal } = {}) {
      const params = new URLSearchParams({ requestId }); if (replace) params.set("replace", "1");
      if (expectedScope) params.set("scope", expectedScope);
      if (expectedAdapter) params.set("adapter", expectedAdapter);
      return request(`/bundles/import?${params}`, { method: "POST", headers: { "Content-Type": "application/zip" }, body: file, signal });
    },
  });
}

export function downloadFile(blob, filename, document = globalThis.document) {
  const win = document.defaultView, url = win.URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = filename; link.hidden = true; document.body.append(link); link.click(); link.remove();
  // Keep the object alive until the browser has started its download.
  win.setTimeout(() => win.URL.revokeObjectURL(url), 1000);
}
