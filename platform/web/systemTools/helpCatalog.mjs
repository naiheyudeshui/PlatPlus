// Presentation-only help index. Registration never grants plugin capabilities.
const language = (locale) => String(locale || "zh").startsWith("en") ? "en" : "zh";
const text = (value, locale, fallback = "") => typeof value === "string" ? value : value?.[locale] || value?.zh || value?.en || fallback;
const scopeKey = ({ pluginId, page, action }) => JSON.stringify([pluginId, page || "", action || ""]);
export const helpAnchor = ({ pluginId = "workbench", page, action } = {}) => `help-${[pluginId, page, action].map((part) => encodeURIComponent(part || "").replace(/-/g, "%2D")).join("--")}`;

export function safeHelpUrl(value, baseUrl = globalThis.location?.href || "http://localhost/") {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    const base = new URL(baseUrl), url = new URL(value, base);
    return ["http:", "https:"].includes(url.protocol) && url.origin === base.origin ? url.href : null;
  } catch { return null; }
}

export function createHelpCatalog({ topics = [], plugins = [], baseUrl = globalThis.location?.href || "http://localhost/" } = {}) {
  let hostTopics = [], installed = [], disposed = false;
  const packages = new Map(), listeners = new Set();
  const notify = () => { if (!disposed) for (const listener of [...listeners]) listener(); };
  const copyTopics = (value) => {
    if (!Array.isArray(value) || value.length > 10000 || value.some((topic) => !topic || typeof topic.pluginId !== "string" || !topic.pluginId || !topic.locales)) throw new TypeError("Invalid help catalog topics");
    return structuredClone(value);
  };
  const setTopics = (value) => { hostTopics = copyTopics(value); notify(); };
  const setPlugins = (value) => {
    if (!Array.isArray(value)) throw new TypeError("Invalid help catalog plugins");
    installed = structuredClone(value); notify();
  };
  setTopics(topics); setPlugins(plugins);
  const snapshot = (requestedLocale = "zh") => {
    const locale = language(requestedLocale), en = locale === "en", index = new Map();
    const makeNode = (scope, title, kind) => ({ id: helpAnchor(scope), ...scope, title, kind, body: "", hint: "", missing: true, manuals: [], manualRefs: [], pages: [], actions: [] });
    const ensurePlugin = (pluginId, title) => {
      const key = scopeKey({ pluginId });
      if (!index.has(key)) index.set(key, makeNode({ pluginId }, title || pluginId, "plugin"));
      return index.get(key);
    };
    const workbench = ensurePlugin("workbench", en ? "Workbench" : "工作台");
    for (const plugin of installed) {
      const id = plugin.id || plugin.pluginId || plugin.applicationId;
      if (typeof id !== "string" || !id) continue;
      ensurePlugin(id, text(plugin.name || plugin.title || plugin.label || plugin.displayName || plugin.contributes?.launcher?.label || plugin.contributes?.presentations?.find(item => item.default)?.label, locale, id));
    }
    const add = (topic) => {
      const scope = { pluginId: topic.pluginId, ...(topic.page ? { page: topic.page } : {}), ...(topic.action ? { action: topic.action } : {}) };
      const plugin = ensurePlugin(scope.pluginId);
      if (scope.action && !scope.page) scope.page = "controls";
      let parent = plugin;
      if (scope.page) {
        const pageScope = { pluginId: scope.pluginId, page: scope.page }, pageKey = scopeKey(pageScope);
        if (!index.has(pageKey)) { const page = makeNode(pageScope, scope.page, "page"); index.set(pageKey, page); plugin.pages.push(page); }
        parent = index.get(pageKey);
      }
      const actualKey = scopeKey(scope);
      if (!index.has(actualKey)) { const node = makeNode(scope, scope.action || scope.page || scope.pluginId, scope.action ? "action" : scope.page ? "page" : "plugin"); index.set(actualKey, node); if (scope.action) parent.actions.push(node); }
      const node = index.get(actualKey), localized = topic.locales?.[locale] || topic.locales?.zh || topic.locales?.en || {};
      Object.assign(node, { title: String(localized.title || node.title), body: String(localized.body || ""), hint: String(localized.hint || ""), missing: !localized.body, topicId: topic.topicId, targetId: topic.targetId });
      const manual = safeHelpUrl(topic.documentUrl, baseUrl);
      if (manual && !node.manuals.some((item) => item.url === manual)) node.manuals.push({ url: manual, title: en ? "Read illustrated manual" : "阅读图文说明书" });
      if (topic.manualRef && !node.manualRefs.some((item) => JSON.stringify(item) === JSON.stringify(topic.manualRef))) node.manualRefs.push(structuredClone(topic.manualRef));
    };
    hostTopics.forEach(add);
    // Static bilingual dictionaries remain accurate while a mounted instance's
    // async locale update is still loading its new dictionary.
    for (const entry of [...packages.values()].sort((a, b) => Number(a.identity.workspaceId === "catalog") - Number(b.identity.workspaceId === "catalog"))) for (const topic of entry.topics) {
      const translate = (key) => { try { return String(entry.translate(key, locale) ?? key); } catch { return key; } };
      let documentUrl;
      if (topic.docRef && entry.resourceUrl) {
        try {
          const resolved = safeHelpUrl(entry.resourceUrl(topic.docRef.path), baseUrl);
          if (resolved) { const url = new URL(resolved); if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(topic.docRef.anchor || "")) url.hash = topic.docRef.anchor; documentUrl = url.href; }
        } catch { /* A missing optional manual does not hide the text topic. */ }
      }
      add({ pluginId: entry.identity.pluginId, page: topic.page || "targets", action: topic.action || topic.target || topic.id, targetId: topic.target, topicId: topic.id, documentUrl,
        manualRef: topic.docRef && entry.identity.documentId ? { documentId: entry.identity.documentId, path: topic.docRef.path, ...(topic.docRef.anchor ? { anchor: topic.docRef.anchor } : {}) } : null,
        locales: { [locale]: { title: translate(topic.titleKey), hint: "", body: translate(topic.bodyKey) } } });
    }
    for (const node of index.values()) if (node.missing) node.body = en ? "No help text has been supplied for this component yet." : "此组件尚未提供帮助正文。";
    const pluginNodes = [...index.values()].filter((node) => node.kind === "plugin");
    pluginNodes.sort((a, b) => a === workbench ? -1 : b === workbench ? 1 : a.title.localeCompare(b.title, locale));
    return { locale, title: en ? "Workbench manual" : "工作台说明书", plugins: pluginNodes, nodes: [...index.values()] };
  };
  const resolve = (context = {}, locale = "zh") => {
    const data = snapshot(locale), pluginId = context.pluginId || "workbench";
    const specific = data.nodes.find((node) => node.pluginId === pluginId && ((context.topicId && node.topicId === context.topicId) || (context.targetId && node.targetId === context.targetId)));
    if (specific) return specific;
    for (const scope of [{ pluginId, page: context.page, action: context.action }, { pluginId, page: context.page }, { pluginId }, { pluginId: "workbench" }]) {
      const match = data.nodes.find((node) => scopeKey(node) === scopeKey(scope));
      if (match) return match;
    }
    return data.plugins[0] || null;
  };
  const toMarkdown = (locale = "zh") => {
    const data = snapshot(locale), clean = (value) => String(value).replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/(!?\[[^\]]*\])\(([^)]*)\)/g, (all, label, url) => safeHelpUrl(url, baseUrl) ? all : label.replace(/^!/, ""));
    const heading = (node, depth) => `${"#".repeat(Math.min(6, depth))} ${clean(node.title).replace(/\n/g, " ")}`;
    const section = (node, depth) => {
      const lines = [`<a id="${node.id}"></a>`, heading(node, depth), ""];
      if (node.hint) lines.push(`> ${clean(node.hint)}`, "");
      lines.push(clean(node.body) || (locale === "en" ? "No details are available." : "暂无详细说明。"), "");
      for (const manual of node.manuals) lines.push(`- [${clean(manual.title)}](${manual.url})`);
      if (node.manuals.length) lines.push("");
      for (const child of [...node.pages, ...node.actions]) lines.push(...section(child, depth + 1));
      return lines;
    };
    const toc = data.plugins.map((plugin) => `- [${clean(plugin.title)}](#${plugin.id})`);
    return [`# ${data.title}`, "", locale === "en" ? "This manual is generated from the installed host and plugin help catalog." : "本说明书由当前工作台和已安装插件的帮助目录生成。", "", "## Contents", "", ...toc, "", ...data.plugins.flatMap((plugin) => section(plugin, 2))].join("\n");
  };
  return { setTopics, setPlugins, snapshot, resolve, toMarkdown,
    registerPackage(identity, value, translate = (key) => key, { resourceUrl } = {}) {
      const topicList = Array.isArray(value) ? value : value?.topics;
      if (!identity?.pluginId || !Array.isArray(topicList) || topicList.length > 1000 || topicList.some((topic) => !topic || typeof topic.id !== "string" || typeof topic.titleKey !== "string" || typeof topic.bodyKey !== "string")) throw new TypeError("Invalid package help topics");
      const key = JSON.stringify([identity.workspaceId || "", identity.pluginId, identity.instanceId || ""]), entry = { identity: structuredClone(identity), topics: structuredClone(topicList), translate, resourceUrl };
      packages.set(key, entry); notify();
      return { dispose() { if (packages.get(key) === entry) { packages.delete(key); notify(); } } };
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { disposed = true; listeners.clear(); packages.clear(); hostTopics = []; installed = []; },
  };
}
