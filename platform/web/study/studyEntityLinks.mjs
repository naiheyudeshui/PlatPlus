import { bindSearchBox } from '/platform/web/components/search-box/index.mjs';
// Entity references, derived insights and their visual mapping (platypus plan,
// phase one). The data layer only supplies semantic levels; this module maps
// them to CSS classes whose colours live in styles.css theme tokens.
// No host imports: both the mind map and the timers share this module.

export const LOCATE_EVENT = "study:entity-locate";
export const TIME_CHANGED_EVENT = "study:time-changed";

const EMPHASIS_CLASSES = Object.freeze({ due: "study-emphasis-due", weak: "study-emphasis-weak", ok: "study-emphasis-ok" });
export const EMPHASIS_CLASS_LIST = Object.freeze(Object.values(EMPHASIS_CLASSES));
const EMPHASIS_LABELS = Object.freeze({ due: "有到期卡片", weak: "有薄弱卡片", ok: "复习正常" });
const KIND_LABELS = Object.freeze({ "knowledge.node": "知识点", "knowledge.card": "卡片", "tree.node": "导图节点", "time.session": "计时" });
const REF_PATTERN = /^(knowledge\.node|knowledge\.card|tree\.node|time\.session):(\S{1,400})$/;

/** Maps an Insight.emphasis level to its CSS class; `none`/unknown map to "". */
export function emphasisClass(emphasis) {
  return Object.prototype.hasOwnProperty.call(EMPHASIS_CLASSES, emphasis) ? EMPHASIS_CLASSES[emphasis] : "";
}

export function emphasisLabel(emphasis) { return EMPHASIS_LABELS[emphasis] || ""; }

export function treeNodeRef(configId, nodeId) { return `tree.node:${configId}/${nodeId}`; }

export function parseEntityRef(ref) {
  const match = REF_PATTERN.exec(String(ref ?? "").trim());
  if (!match) return null;
  const [, kind, id] = match;
  const result = { kind, id, ref: `${kind}:${id}` };
  if (kind === "tree.node" || kind === "time.session") {
    const slash = id.indexOf("/");
    if (slash <= 0 || slash === id.length - 1) return null;
    const [head, tail] = [id.slice(0, slash), id.slice(slash + 1)];
    if (kind === "tree.node") Object.assign(result, { configId: head, nodeId: tail });
    else Object.assign(result, { timerKind: head, sessionId: tail });
  }
  return result;
}

// Titles known to this page (nodes of an opened mind map, looked-up cards and
// knowledge nodes). Stored refs are not revalidated by the server, so a ref
// whose target is known to be gone is labelled as stale.
const labels = new Map();
const staleRefs = new Set();
const treeNodes = new Map();
const attempted = new Set();
const pendingLabels = new Map();
export function rememberEntityLabel(ref, label) {
  const text = String(label ?? "").trim();
  if (!ref || !text) return;
  if (labels.size > 20000) labels.clear();
  labels.set(String(ref), text);
}

/** Records the complete node set of a loaded mind map (titles and liveness). */
export function rememberTreeNodes(configId, rows) {
  if (!configId) return;
  const ids = new Set();
  for (const row of rows || []) {
    const id = String(row?.node_id ?? row?.id ?? "");
    if (!id) continue;
    ids.add(id);
    rememberEntityLabel(treeNodeRef(configId, id), row.title);
  }
  if (treeNodes.size > 200 && !treeNodes.has(String(configId))) treeNodes.clear();
  treeNodes.set(String(configId), ids);
}

export function isStaleRef(ref) {
  const parsed = parseEntityRef(ref);
  if (!parsed) return false;
  if (staleRefs.has(parsed.ref)) return true;
  if (parsed.kind !== "tree.node") return false;
  const ids = treeNodes.get(parsed.configId);
  return Boolean(ids && !ids.has(parsed.nodeId));
}

export function entityRefLabel(ref, explicit = "") {
  const parsed = parseEntityRef(ref);
  const kind = parsed ? KIND_LABELS[parsed.kind] : "关联";
  const stale = isStaleRef(ref);
  const title = stale ? "" : String(explicit || labels.get(String(ref)) || "").trim();
  if (title) return `${kind}：${title.length > 40 ? `${title.slice(0, 39)}…` : title}`;
  if (!parsed) return String(ref || "");
  const tail = String(parsed.nodeId || parsed.sessionId || parsed.id).replace(/^(node|card):/, "");
  return `${kind} ${tail.length > 14 ? `…${tail.slice(-12)}` : tail}${stale ? "（已失效）" : ""}`;
}

/**
 * Looks up titles of knowledge nodes/cards through the existing detail reads.
 * Tree nodes are named from loaded mind maps only (there is no per-node read).
 * Resolves after all lookups settle and never rejects.
 */
export async function resolveEntityLabels(api, refs) {
  const jobs = [];
  for (const ref of new Set(refs || [])) {
    const parsed = parseEntityRef(ref);
    if (!parsed || !["knowledge.node", "knowledge.card"].includes(parsed.kind)) continue;
    if (pendingLabels.has(parsed.ref)) { jobs.push(pendingLabels.get(parsed.ref)); continue; }
    if (labels.has(parsed.ref) || staleRefs.has(parsed.ref) || attempted.has(parsed.ref)) continue;
    const card = parsed.kind === "knowledge.card";
    const id = parsed.id.replace(card ? /^card:/ : /^node:/, "");
    attempted.add(parsed.ref);
    const job = Promise.resolve()
      .then(() => api(`/api/study/${card ? "card" : "node"}/${encodeURIComponent(id)}`))
      .then((payload) => { rememberEntityLabel(parsed.ref, card ? payload?.card?.front : payload?.node?.title); },
        (error) => {
          if (error?.status === 400 || error?.status === 404) staleRefs.add(parsed.ref);
          else attempted.delete(parsed.ref); // transient failure: retry on a later render
        })
      .finally(() => pendingLabels.delete(parsed.ref));
    pendingLabels.set(parsed.ref, job);
    jobs.push(job);
  }
  await Promise.all(jobs);
}

const count = (value) => Math.max(0, Math.round(Number(value) || 0));

export function formatDuration(seconds) {
  const total = count(seconds);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60), hours = Math.floor(minutes / 60);
  if (hours) return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分钟` : `${hours} 小时`;
  return `${minutes} 分钟`;
}

/** True when an insight carries anything worth showing to the learner. */
export function hasInsightData(insight) {
  if (!insight || typeof insight !== "object" || insight.exists === false) return false;
  return count(insight.focus_seconds) > 0 || count(insight.review_ms) > 0 || count(insight.reviews) > 0 || count(insight.cards) > 0;
}

const percent = (value) => value == null || !Number.isFinite(Number(value)) ? "—" : `${Math.round(Number(value) * 100)}%`;

export function insightStats(insight) {
  return [
    ["focus", "专注投入", formatDuration(insight.focus_seconds)],
    ["review_ms", "复习用时", formatDuration(count(insight.review_ms) / 1000)],
    ["reviews", "复习次数", `${count(insight.reviews)} 次`],
    ["cards", "关联卡片", `${count(insight.cards)} 张`],
    ["due", "已到期", `${count(insight.due)} 张`],
    ["weak", "薄弱", `${count(insight.weak)} 张`],
    ["retrievability", "平均可提取性", percent(insight.retrievability)],
  ];
}

/** One-line summary for compact surfaces; "" when there is no data. */
export function insightSummaryText(insight) {
  if (!hasInsightData(insight)) return "";
  const parts = [];
  if (count(insight.focus_seconds)) parts.push(`专注 ${formatDuration(insight.focus_seconds)}`);
  if (count(insight.reviews)) parts.push(`复习 ${count(insight.reviews)} 次`);
  if (count(insight.cards)) parts.push(`卡片 ${count(insight.cards)}`);
  if (count(insight.due)) parts.push(`到期 ${count(insight.due)}`);
  if (count(insight.weak)) parts.push(`薄弱 ${count(insight.weak)}`);
  return parts.join(" · ");
}

function make(document, tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") node.type = "button";
  return node;
}

/** Detail block for a node's time/review summary, or null without data. */
export function renderInsightSummary(document, insight) {
  if (!hasInsightData(insight)) return null;
  const section = make(document, "section", null, "wb-tree-detail-module study-node-insight");
  const level = emphasisClass(insight.emphasis);
  if (level) section.classList.add(level);
  const heading = make(document, "h4", "学习与复习");
  const label = emphasisLabel(insight.emphasis);
  if (label) heading.append(make(document, "span", label, "study-node-insight-level"));
  const list = make(document, "dl", null, "study-node-insight-stats");
  for (const [key, term, value] of insightStats(insight)) {
    const item = make(document, "div"); item.dataset.stat = key;
    item.append(make(document, "dt", term), make(document, "dd", value));
    list.append(item);
  }
  section.append(heading, list);
  if (insight.last_activity_at) section.append(make(document, "p", `最近活动：${String(insight.last_activity_at).replace("T", " ").slice(0, 16)}`, "study-node-insight-note"));
  return section;
}

/** Applies emphasis classes to rendered graph nodes and outline titles. */
export function applyEmphasisClasses(root, insights, enabled) {
  if (!root) return;
  for (const element of root.querySelectorAll(".wb-tree-graph-node[data-node-id], .wb-tree-outline-title[data-node-id]")) {
    const next = enabled && insights ? emphasisClass(insights[element.dataset.nodeId]?.emphasis) : "";
    for (const name of EMPHASIS_CLASS_LIST) if (name !== next && element.classList.contains(name)) element.classList.remove(name);
    if (next && !element.classList.contains(next)) element.classList.add(next);
  }
}

export function nodePomodoroStartPayload({ configId, nodeId, title, plannedSeconds }) {
  const payload = { action: "start", kind: "pomodoro", task_text: String(title || "").trim().slice(0, 500), project_id: null, subject_refs: [treeNodeRef(configId, nodeId)] };
  const planned = Math.round(Number(plannedSeconds) || 0);
  if (planned >= 60 && planned <= 43200) payload.planned_seconds = planned;
  return payload;
}

/** Asks an open mind map to reveal a reference; returns whether one accepted. */
export function requestEntityLocate(document, ref) {
  const View = document.defaultView;
  // A pane already showing the target claims it; otherwise the first pane able
  // to open the target registers a fallback and is used.
  const detail = { ref, handled: false, fallbacks: [] };
  document.dispatchEvent(new View.CustomEvent(LOCATE_EVENT, { detail }));
  if (!detail.handled && detail.fallbacks.length) { detail.handled = true; detail.fallbacks[0](); }
  return detail.handled;
}

export function notifyTimeChanged(document, kind) {
  const View = document.defaultView;
  document.dispatchEvent(new View.CustomEvent(TIME_CHANGED_EVENT, { detail: { kind } }));
}

// Candidate search reuses the generic object read (`/api/object?q=`) over the
// knowledge view. Entity ids are study_knowledge_item ids ("node:…"/"card:…"),
// which the view exposes as node_id.
const KNOWLEDGE_OBJECT = "v_study_knowledge_nodes";
const REVIEW_TARGET_KINDS = new Set(["knowledge.card", "knowledge.node"]);
export async function searchLinkCandidates(api, keyword) {
  const text = String(keyword ?? "").trim();
  if (!text) return [];
  const direct = parseEntityRef(text);
  if (direct) {
    if (!REVIEW_TARGET_KINDS.has(direct.kind)) throw new Error("导图节点只能关联卡片或知识点（knowledge.card:… / knowledge.node:…）");
    return [{ ref: direct.ref, kind: direct.kind, title: labels.get(direct.ref) || "直接引用", direct: true }];
  }
  const query = new URLSearchParams({ name: KNOWLEDGE_OBJECT, q: text, limit: "20", offset: "0", fields: "node_id,title,source_type", max_bytes: "65536" });
  const result = await api(`/api/object?${query}`);
  const seen = new Set();
  const candidates = [];
  for (const row of result?.rows || []) {
    const card = row.source_type === "card";
    const id = String(row.node_id ?? "").trim();
    if (!id) continue;
    const ref = `${card ? "knowledge.card" : "knowledge.node"}:${id}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    rememberEntityLabel(ref, row.title);
    candidates.push({ ref, kind: card ? "knowledge.card" : "knowledge.node", title: String(row.title || id) });
  }
  return candidates;
}

/**
 * Selector for `reviews` links of one source entity. It lists, creates and
 * deletes links only; it never writes review logs or schedules.
 */
export function openEntityLinkDialog({ document, api, postApi, sourceRef, title = "", onChanged = () => {}, onClose = () => {} }) {
  const dialog = make(document, "section", null, "study-link-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "关联复习卡片或知识点");
  dialog.dataset.sourceRef = sourceRef;
  const header = make(document, "header", null, "study-link-dialog-header");
  header.append(make(document, "h3", "关联复习卡片/知识点"), make(document, "p", title ? `导图节点：${title}` : sourceRef, "study-link-subject"));
  const linkedHeading = make(document, "h4", "已关联");
  const linked = make(document, "ul", null, "study-link-list");
  const form = make(document, "form", null, "study-link-search");
  const input = make(document, "input");
  input.type = "search"; input.maxLength = 400;
  input.placeholder = "搜索卡片或知识点，或粘贴 knowledge.card:… 引用";
  input.setAttribute("aria-label", "搜索卡片或知识点");
  const submit = make(document, "button", "搜索"); submit.type = "submit";
  form.append(input, submit);
  const results = make(document, "ul", null, "study-link-results");
  const status = make(document, "p", null, "study-link-status");
  status.setAttribute("role", "status");
  const footer = make(document, "div", null, "study-link-dialog-actions");
  const done = make(document, "button", "完成", "primary");
  footer.append(done);
  dialog.append(header, linkedHeading, linked, form, results, status, footer);
  let links = [], candidates = [], busy = false, closed = false;
  const setStatus = (text, state = "") => { status.textContent = text; status.dataset.state = state; };
  const linkedTargets = () => new Set(links.map((link) => link.target_ref));
  const paintLinks = () => {
    linked.replaceChildren();
    if (!links.length) { linked.append(make(document, "li", "还没有关联", "study-link-empty")); return; }
    for (const link of links) {
      const item = make(document, "li", null, "study-link-item");
      item.dataset.linkId = link.id;
      const remove = make(document, "button", "移除", "study-link-remove");
      remove.setAttribute("aria-label", `移除关联 ${entityRefLabel(link.target_ref, link.target_label)}`);
      remove.addEventListener("click", () => void mutate({ op: "delete", id: link.id }, "已移除关联"));
      item.append(make(document, "span", entityRefLabel(link.target_ref, link.target_label), "study-link-label"), remove);
      linked.append(item);
    }
  };
  const paintCandidates = () => {
    results.replaceChildren();
    const existing = linkedTargets();
    for (const candidate of candidates) {
      const item = make(document, "li", null, "study-link-candidate");
      item.dataset.ref = candidate.ref;
      const badge = make(document, "span", KIND_LABELS[candidate.kind] || "引用", "study-link-kind");
      const name = make(document, "span", candidate.direct ? candidate.ref : candidate.title, "study-link-label");
      const add = make(document, "button", existing.has(candidate.ref) ? "已关联" : "关联", "study-link-add");
      add.disabled = existing.has(candidate.ref);
      add.addEventListener("click", () => void mutate({ op: "create", source_ref: sourceRef, target_ref: candidate.ref, relation: "reviews" }, "已关联"));
      item.append(badge, name, add);
      results.append(item);
    }
  };
  const loadLinks = async () => {
    const payload = await api(`/api/study/links?ref=${encodeURIComponent(sourceRef)}`);
    // Refs come back canonical; keep this node's outgoing reviews links.
    links = (payload?.links || []).filter((link) => link.relation === "reviews" && parseEntityRef(link.source_ref)?.kind === "tree.node");
    if (closed) return;
    paintLinks(); paintCandidates();
    void resolveEntityLabels(api, links.map((link) => link.target_ref)).then(() => { if (!closed) paintLinks(); });
  };
  const mutate = async (body, success) => {
    if (busy || closed) return;
    busy = true; setStatus("正在保存…", "pending");
    try {
      const result = await postApi("/api/study/links", body);
      if (closed) return;
      const canonical = result?.link?.target_ref;
      if (canonical && body.target_ref && canonical !== body.target_ref) {
        candidates = candidates.map((candidate) => candidate.ref === body.target_ref ? { ...candidate, ref: canonical } : candidate);
        // Library items carry legacy ids, so the canonical ref usually differs
        // from the searched item id: keep the title found by the search.
        if (labels.has(body.target_ref) && !labels.has(canonical)) rememberEntityLabel(canonical, labels.get(body.target_ref));
      }
      await loadLinks();
      setStatus(result?.created === false ? "此前已关联，未重复创建" : success, "success");
      try { onChanged(); } catch { /* observers must not break the selector */ }
    } catch (error) { if (!closed) setStatus(`保存失败：${error.message}`, "error"); }
    finally { busy = false; }
  };
  const linkSearch = bindSearchBox({
    input, debounceMs: 180, fill: true, empty: "请输入关键词或粘贴引用",
    async getOptions(query) {
      return (await searchLinkCandidates(api, query)).map(candidate => ({
        id: candidate.ref, label: candidate.direct ? candidate.ref : candidate.title,
        description: candidate.ref, candidate,
      }));
    },
    // Picking an entry is a preview. The user still needs to click 关联 to save it.
    onSelect(item) { candidates = [item.candidate]; paintCandidates(); setStatus(""); },
  });
  form.addEventListener("submit", async (event) => {
    linkSearch.close();
    event.preventDefault();
    if (busy) return;
    const keyword = input.value.trim();
    if (!keyword) { setStatus("请输入关键词或粘贴引用", "error"); return; }
    busy = true; setStatus("正在搜索…", "pending");
    try {
      candidates = await searchLinkCandidates(api, keyword);
      if (closed) return;
      paintCandidates();
      setStatus(candidates.length ? `找到 ${candidates.length} 项` : "没有匹配的卡片或知识点");
    } catch (error) {
      if (!closed) setStatus(`搜索不可用：${error.message}。可直接粘贴 knowledge.card:<id> 或 knowledge.node:<id>`, "error");
    } finally { busy = false; }
  });
  const close = () => {
    if (closed) return;
    closed = true;
    linkSearch.dispose();
    dialog.remove();
    try { onClose(); } catch { /* ignore */ }
  };
  done.addEventListener("click", close);
  dialog.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(); } });
  document.body.append(dialog);
  paintLinks();
  input.focus();
  const ready = loadLinks().catch((error) => { if (!closed) setStatus(`读取关联失败：${error.message}`, "error"); });
  return { element: dialog, close, ready };
}
