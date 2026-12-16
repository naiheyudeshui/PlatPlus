import { confirmWorkbenchAction } from "./dialogs.mjs";
import { getWorkbenchLanguage, t } from "../workbenchPlatform.mjs";
import { createUiIcon } from "../icons.mjs";
import { createRequestId } from "../requestId.mjs";

const DIALOGS = `
<dialog class="view-dialog compact-dialog wb-metric-dialog">
  <form method="dialog">
    <header><h2 data-title>设置指标</h2><button type="button" class="symbol-button" data-close aria-label="关闭">×</button></header>
    <p class="action-hint" role="status" data-message></p>
    <label>指标来源<select name="source"></select></label>
    <label>显示名称<input name="label" required maxlength="48"></label>
    <section data-custom-fields>
      <label>指标标识<input name="id" pattern="[a-z][a-z0-9_]{0,31}" placeholder="due_cards"></label>
      <label>只读 SQL<textarea name="sql" rows="5" placeholder="SELECT COUNT(*) FROM ..."></textarea></label>
      <label>格式<select name="format"><option value="number">数值</option><option value="currency">金额（元）</option></select></label>
    </section>
    <footer><button value="cancel">取消</button><button type="button" class="danger" data-delete>删除指标</button><button value="save_builtin">保存至内置</button><button class="primary" value="submit">新增指标</button></footer>
  </form>
</dialog>
<dialog class="view-dialog compact-dialog wb-builtin-metric-dialog">
  <form method="dialog">
    <header><h2 data-title>设置内置指标</h2><button type="button" class="symbol-button" data-close aria-label="关闭">×</button></header>
    <p class="action-hint" role="status" data-message></p>
    <label>内置指标<select name="source"></select></label>
    <label>显示名称<input name="label" required maxlength="48"></label>
    <label>只读 SQL<textarea name="sql" rows="6" required placeholder="SELECT COUNT(*) FROM ..."></textarea></label>
    <button type="button" data-preview>校验 SQL 并预览数值</button>
    <label>格式<select name="format"><option value="number">数值</option><option value="currency">金额（元）</option></select></label>
    <label class="visibility-toggle"><input name="enabled" type="checkbox"><span class="visibility-icon" aria-hidden="true">◉</span><span>显示在指标栏</span></label>
    <footer><button value="cancel">取消</button><button type="button" class="danger" data-delete>删除 / 恢复默认</button><button class="primary" value="submit">保存内置指标</button></footer>
  </form>
</dialog>`;

const COPY = {
  zh: {
    title: "指标", group: "指标列表", settings: "指标设置", done: "完成设置",
    edit: (label) => `设置指标：${label}`, remove: (label) => `删除指标：${label}`, restore: (label) => `恢复默认并隐藏：${label}`,
    actions: (label) => `${label}操作`, empty: "还没有显示的指标",
  },
  en: {
    title: "Metrics", group: "Metric list", settings: "Metric settings", done: "Finish settings",
    edit: (label) => `Configure metric: ${label}`, remove: (label) => `Delete metric: ${label}`, restore: (label) => `Restore default and hide: ${label}`,
    actions: (label) => `${label} actions`, empty: "No metrics shown yet",
  },
};
const copy = () => COPY[getWorkbenchLanguage() === "en" ? "en" : "zh"];

const HELP = (pluginId) => [
  { pluginId, locales: {
    zh: { title: "指标栏", hint: "平时只显示数值和名称；点右上角齿轮进入设置。", body: "指标栏跟随窗格大小自动排版：很矮时变成一行可横向滑动的数值条，窄竖条时是单列列表，中等宽度两列卡片，宽窗格三到四列卡片。数值字号随卡片大小缩放，名称过长时截断，悬停可看全名。设置状态按窗格保存。" },
    en: { title: "Metrics", hint: "Normally only values and names are shown; use the gear to enter settings.", body: "Metrics reflow with the pane: a single scrolling value strip when short, a one-column list in a narrow strip, two-column cards at medium width and three to four columns when wide. Values scale with the card and long names are truncated with the full name on hover. Settings mode is saved per pane." },
  } },
  { pluginId, action: "metrics-settings", locales: {
    zh: { title: "指标设置", hint: "进入设置后，每张指标卡片出现设置和删除按钮，末尾只有一张“新增指标”。", body: "齿轮切换设置模式，再点一次或按 Esc 退出，恢复干净视图。卡片上的设置按钮：内置指标打开内置定义（名称、只读 SQL、格式、是否显示），自定义指标打开自身配置；删除按钮删除自定义指标，系统内置指标则恢复默认并从指标栏隐藏，执行前都会确认。“新增指标”可重新显示隐藏的内置指标或添加自定义 SQL 指标。指标只读查询，不修改业务数据。" },
    en: { title: "Metric settings", hint: "In settings each card shows configure and delete buttons, plus one Add metric card at the end.", body: "The gear toggles settings mode; press it again or Esc to return to the clean view. Configure opens the built-in definition (name, read-only SQL, format, visibility) or the custom metric's own settings. Delete removes custom metrics and restores-and-hides system metrics, always after confirmation. Add metric re-shows a hidden built-in or adds a custom SQL metric. Metrics only read data." },
  } },
];

const make = (tag, text, className, doc = globalThis.document) => {
  const element = doc.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  if (tag === "button") element.type = "button";
  return element;
};

const iconButton = (doc, icon, label, className = "") => {
  const button = make("button", null, `wb-unified-action ${className}`.trim(), doc);
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(createUiIcon(doc, icon));
  return button;
};

function dashboardFrom(payload) {
  return {
    metricsVisible: payload.metrics_visible,
    inspectorVisible: payload.inspector_visible,
    enabledMetrics: payload.enabled_metrics || [],
    customMetrics: payload.custom_metrics || [],
    metricLabels: payload.metric_labels || {},
    builtinMetricSql: payload.builtin_metric_sql || {},
    pluginOrder: payload.plugin_order || [],
  };
}

function dashboardPayload(dashboard) {
  return {
    metrics_visible: dashboard.metricsVisible,
    inspector_visible: dashboard.inspectorVisible,
    enabled_metrics: dashboard.enabledMetrics,
    custom_metrics: dashboard.customMetrics,
    metric_labels: dashboard.metricLabels,
    builtin_metric_sql: dashboard.builtinMetricSql,
    plugin_order: dashboard.pluginOrder,
  };
}

/**
 * Layout tier for a metrics pane of `width`×`height` px showing `count` cards.
 * The bounds are the CSS px of the manifest's views (the original 72×30 px cells
 * converted per docs/pane-sizing.md), so the host's view and this panel agree:
 *   ticker  rows <= 3  (< 120px tall)   one horizontally scrolling value strip
 *   list    cols <= 3  (< 288px wide)   single-column rows: name | value
 *   medium  cols 4–7   (288–575px)      two-column cards
 *   wide    cols 8–11 → 3 columns, cols >= 12 (>= 864px) → 4 columns
 * Grid columns never exceed the card count so a few metrics fill the width.
 * `short` (rows <= 6, < 210px) tightens headers and card heights.
 */
export function metricsLayout({ width, height, count = 1 } = {}) {
  const w = Math.max(1, Number(width) || 0), h = Math.max(1, Number(height) || 0);
  const short = h < 210;
  if (h < 120) return { layout: "ticker", tier: "ticker", columns: 0, short: true };
  if (w < 288) return { layout: "list", tier: "list", columns: 1, short };
  const max = w >= 864 ? 4 : w >= 576 ? 3 : 2;
  return { layout: "grid", tier: max === 2 ? "medium" : "wide", columns: Math.max(1, Math.min(max, count)), short };
}

// Presentation modes declared in manifests; used only until the panel has a size.
const MODE_LAYOUT = { ticker: "ticker", strip: "ticker", list: "list", grid: "grid", wide: "grid" };

/**
 * Metrics panel shared by workbench products.  Values come from /api/metrics,
 * definitions from /api/metric-definitions; `builtinMetrics` ({title, label,
 * sql}) is the product's fallback before the server has any definitions.
 * Normal view shows only values and names; the header gear toggles a settings
 * mode (saved per pane) in which each card shows configure/delete actions and
 * a single “Add metric” card ends the grid.  Layout follows the pane size, see
 * metricsLayout().
 */
export async function renderMetricsPanel(panel, { api, postApi, presentationMode = "grid", builtinMetrics = [], pluginId = "", instanceId = "", pixels = null, registerHelpTopics } = {}) {
  const doc = panel.ownerDocument;
  const el = (tag, text, className) => make(tag, text, className, doc);
  const view = doc.defaultView;
  const paneId = instanceId || panel.closest?.("[data-instance-id]")?.dataset.instanceId || "default";
  const helpPlugin = pluginId || panel.closest?.("[data-help-plugin]")?.dataset.helpPlugin || "";
  const storageKey = `wb.metrics.settings:${helpPlugin || "metrics"}:${paneId}`;
  let managing = false;
  try { managing = view.localStorage.getItem(storageKey) === "1"; } catch { managing = false; }
  const state = { definitions: [], dashboard: null, values: {} };
  // The host passes the pane size it measured; the observer refines it.
  let size = pixels?.width && pixels?.height ? { width: pixels.width, height: pixels.height } : null;
  let layout = null, disposed = false;

  panel.classList.add("wb-metrics-panel");
  panel.dataset.presentation = presentationMode;
  const header = el("header", null, "wb-metrics-header");
  const title = el("h3", copy().title, "wb-metrics-title");
  title.id = `wb-metrics-title-${paneId}`.replace(/[^\w-]/g, "_");
  const tools = el("div", null, "wb-metrics-tools");
  const toggle = iconButton(doc, "settings", managing ? copy().done : copy().settings, "wb-metrics-settings-toggle");
  toggle.setAttribute("aria-pressed", String(managing));
  toggle.dataset.helpAction = "metrics-settings";
  tools.append(toggle);
  header.append(title, tools);
  const grid = el("div", null, "wb-metrics-grid");
  grid.id = `${title.id}-grid`;
  grid.setAttribute("role", "group");
  toggle.setAttribute("aria-controls", grid.id);
  panel.replaceChildren(header, grid);

  const applyLayout = () => {
    const count = Math.max(1, itemCount());
    layout = size && size.width && size.height
      ? metricsLayout({ ...size, count })
      : (() => { const name = MODE_LAYOUT[presentationMode] || "grid"; return { layout: name, tier: name === "grid" ? "medium" : name, columns: name === "grid" ? Math.min(2, count) : name === "list" ? 1 : 0, short: name === "ticker" }; })();
    for (const name of ["ticker", "list", "grid"]) panel.classList.toggle(`is-layout-${name}`, layout.layout === name);
    panel.classList.toggle("is-short", layout.short);
    panel.dataset.layout = layout.layout;
    panel.dataset.tier = layout.tier;
    panel.style.setProperty("--metric-columns", String(layout.columns || 1));
  };
  panel.updatePresentation = (next = {}) => {
    presentationMode = next.presentationMode || presentationMode;
    panel.dataset.presentation = presentationMode;
    if (next.pixels?.width && next.pixels?.height) size = { width: next.pixels.width, height: next.pixels.height };
    applyLayout();
  };
  // The host only reports presentation changes; columns and font tiers also
  // change inside one presentation, so the panel observes its own box.
  const observer = typeof view.ResizeObserver === "function" ? new view.ResizeObserver((entries) => {
    const entry = entries.at(-1);
    const box = entry?.borderBoxSize?.[0];
    const next = box ? { width: box.inlineSize, height: box.blockSize } : entry?.contentRect ? { width: entry.contentRect.width, height: entry.contentRect.height } : null;
    if (!next?.width || !next?.height || disposed) return;
    if (size && size.width === next.width && size.height === next.height) return;
    size = next;
    applyLayout();
  }) : null;
  observer?.observe(panel);

  const definitions = () => (state.definitions.length
    ? state.definitions.map((metric) => ({ title: metric.id, label: metric.label, sql: metric.sql, format: metric.format || "number", system: Boolean(metric.system) }))
    : builtinMetrics.map((metric) => ({ ...metric, format: metric.format || "number" })));
  const byTitle = (title) => definitions().find((metric) => metric.title === title) || null;

  const dialogs = doc.createElement("div");
  dialogs.innerHTML = DIALOGS;
  const [customDialog, builtinDialog] = dialogs.querySelectorAll("dialog");
  doc.body.append(customDialog, builtinDialog);
  let editing = null;

  const items = () => {
    const { dashboard, values } = state;
    if (!dashboard) return [];
    const enabled = new Set(dashboard.enabledMetrics);
    return [
      ...definitions().filter((metric) => enabled.has(metric.title)).map((metric) => ({ ...metric, label: dashboard.metricLabels[metric.title] || metric.label, value: values[metric.title] ?? 0, builtin: true })),
      ...dashboard.customMetrics.filter((metric) => metric.enabled).map((metric) => ({ title: metric.id, label: metric.label, value: values[`custom_${metric.id}`] ?? 0, format: metric.format, custom: true })),
    ];
  };
  const itemCount = () => items().length + (managing ? 1 : 0);

  const load = async () => {
    const [definitionsPayload, dashboard, values] = await Promise.all([api("/api/metric-definitions"), api("/api/dashboard"), api("/api/metrics")]);
    state.definitions = definitionsPayload.definitions || [];
    state.dashboard = dashboardFrom(dashboard);
    state.values = values || {};
    render();
  };

  const persist = async () => {
    state.dashboard = dashboardFrom(await postApi("/api/dashboard", dashboardPayload(state.dashboard)));
    state.values = await api("/api/metrics");
    render();
  };

  const card = (metric) => {
    const text = copy();
    const article = el("article", null, "wb-metric-card");
    article.dataset.metricId = metric.title;
    article.dataset.metricKind = metric.custom ? "custom" : "builtin";
    const value = el("span", String(metric.value), "wb-metric-value");
    const label = el("small", metric.label, "wb-metric-label");
    label.title = metric.label;
    article.title = `${metric.label}：${metric.value}`;
    article.append(value, label);
    if (managing) {
      const actions = el("div", null, "wb-unified-action-bar wb-metric-card-actions");
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", text.actions(metric.label));
      const edit = iconButton(doc, "settings", text.edit(metric.label));
      edit.dataset.metricAction = "edit";
      edit.dataset.helpAction = "metrics-settings";
      edit.addEventListener("click", () => metric.builtin ? openBuiltin(metric.title) : openCustom(metric));
      const system = Boolean(metric.builtin && byTitle(metric.title)?.system);
      const remove = iconButton(doc, "delete", system ? text.restore(metric.label) : text.remove(metric.label), "is-danger");
      remove.dataset.metricAction = "delete";
      remove.dataset.helpAction = "metrics-settings";
      remove.addEventListener("click", () => { void deleteMetric(metric); });
      actions.append(edit, remove);
      article.append(actions);
    }
    return article;
  };

  const render = () => {
    if (disposed) return;
    const text = copy();
    title.textContent = text.title;
    grid.setAttribute("aria-label", text.group);
    const toggleLabel = managing ? text.done : text.settings;
    toggle.setAttribute("aria-label", toggleLabel);
    toggle.title = toggleLabel;
    toggle.setAttribute("aria-pressed", String(managing));
    toggle.classList.toggle("is-active", managing);
    panel.classList.toggle("is-managing", managing);
    // Re-rendering replaces the cards; keep keyboard focus on the same action.
    const active = doc.activeElement;
    const focusKey = grid.contains(active) ? [active.dataset.metricAction, active.closest("[data-metric-id]")?.dataset.metricId || ""] : null;
    const list = items();
    grid.replaceChildren(...list.map(card));
    if (!list.length && !managing) grid.append(el("p", text.empty, "wb-metrics-empty"));
    if (managing) {
      const add = el("button", null, "wb-metric-card wb-metric-add-card");
      add.dataset.metricAction = "add";
      add.dataset.helpAction = "metrics-settings";
      add.setAttribute("aria-label", t("metric.add"));
      add.append(createUiIcon(doc, "plus"), el("span", t("metric.add")));
      add.addEventListener("click", () => openCustom());
      grid.append(add);
    }
    if (focusKey) {
      const target = [...grid.querySelectorAll("[data-metric-action]")].find((element) => element.dataset.metricAction === focusKey[0] && (element.closest("[data-metric-id]")?.dataset.metricId || "") === focusKey[1]);
      (target || toggle).focus();
    }
    applyLayout();
  };

  const setManaging = (next) => {
    managing = Boolean(next);
    try { view.localStorage.setItem(storageKey, managing ? "1" : "0"); } catch { /* storage is optional */ }
    render();
  };
  toggle.addEventListener("click", () => setManaging(!managing));
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !managing || customDialog.open || builtinDialog.open) return;
    event.preventDefault();
    setManaging(false);
    toggle.focus();
  });

  const deleteMetric = async (metric) => {
    const system = Boolean(metric.builtin && byTitle(metric.title)?.system);
    const accepted = await confirmWorkbenchAction({
      title: `${system ? "恢复" : "删除"}指标“${metric.label}”？`,
      message: system ? "系统自带指标不会从程序中移除；此操作会清除自定义名称和 SQL、恢复默认定义，并从当前指标栏隐藏。" : "此操作会删除指标定义并从指标栏移除，不会修改 SQL 查询过的业务数据。",
      confirmLabel: system ? "恢复默认并隐藏" : "删除指标",
    });
    if (!accepted) return;
    if (metric.custom) {
      state.dashboard.customMetrics = state.dashboard.customMetrics.filter((item) => item.id !== metric.title);
      await persist();
    } else {
      const result = await postApi("/api/metric-definition/delete", { id: metric.title });
      state.definitions = result.definitions || state.definitions;
      state.dashboard = dashboardFrom(result.dashboard);
      state.values = await api("/api/metrics");
      render();
    }
    customDialog.close();
    builtinDialog.close();
  };

  // Custom / enable-a-builtin dialog.
  const customForm = customDialog.querySelector("form");
  const customMessage = customDialog.querySelector("[data-message]");
  const syncCustomFields = () => {
    const custom = customForm.elements.source.value === "custom";
    customDialog.querySelector("[data-custom-fields]").hidden = !custom;
    customForm.elements.id.required = custom;
    customForm.elements.sql.required = custom;
    if (!custom) {
      const metric = byTitle(customForm.elements.source.value);
      if (metric && !customForm.elements.label.value) customForm.elements.label.value = state.dashboard.metricLabels[metric.title] || metric.label;
    }
  };
  const openCustom = (metric = null) => {
    editing = metric;
    customForm.reset();
    const source = customForm.elements.source;
    source.replaceChildren();
    if (metric?.custom) {
      source.append(new view.Option("自定义 SQL 指标", "custom"));
      source.value = "custom";
      source.disabled = true;
      customForm.elements.label.value = metric.label;
      customForm.elements.id.value = metric.title;
      customForm.elements.id.readOnly = true;
      const saved = state.dashboard.customMetrics.find((item) => item.id === metric.title);
      customForm.elements.sql.value = saved?.sql || "";
      customForm.elements.format.value = saved?.format || "number";
    } else {
      definitions().filter((item) => !state.dashboard.enabledMetrics.includes(item.title)).forEach((item) => source.append(new view.Option(item.label, item.title)));
      source.append(new view.Option("自定义 SQL 指标", "custom"));
      source.disabled = false;
      customForm.elements.id.readOnly = false;
    }
    customDialog.querySelector("[data-title]").textContent = metric ? `设置指标：${metric.label}` : "新增指标";
    customDialog.querySelector("[data-delete]").hidden = !metric;
    customMessage.textContent = "";
    syncCustomFields();
    customDialog.showModal();
  };
  customForm.elements.source.addEventListener("change", () => { customForm.elements.label.value = ""; syncCustomFields(); });
  async function previewMetric(sql) {
    const preview = await postApi("/api/metric/preview", { sql });
    if (!preview.approvalRequired) return preview;
    const accepted = await confirmWorkbenchAction({
      document: doc, owner: panel, title: "申请指标读取权限",
      message: `这条查询需要读取 ${preview.reads.join("、")}。提交后，在「插件管理 → 指标栏 → 数据与连接 → 授权」批准即可继续。`,
      confirmLabel: "提交申请", danger: false,
    });
    if (accepted) {
      await postApi("/api/metric/access/request", { sql, requestId: createRequestId() });
      throw new Error("已提交读取申请。批准后重新打开这项设置即可保存。");
    }
    throw new Error("查询需要读取权限。");
  }

  customDialog.querySelector("[data-close]").addEventListener("click", () => customDialog.close());
  customDialog.querySelector("[data-delete]").addEventListener("click", () => { if (editing) void deleteMetric(editing); });
  customForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") { customDialog.close(); return; }
    const save = event.submitter;
    try {
      save.disabled = true;
      const source = customForm.elements.source.value;
      const custom = source === "custom";
      const known = byTitle(source);
      const item = custom
        ? { id: customForm.elements.id.value.trim(), label: customForm.elements.label.value.trim(), sql: customForm.elements.sql.value.trim(), format: customForm.elements.format.value }
        : { id: source, label: customForm.elements.label.value.trim() || known?.label, sql: known?.sql, format: known?.format || "number" };
      if (!item.id || !item.label || !item.sql) throw new Error("指标需要标识、名称和只读 SQL。");
      if (event.submitter?.value === "save_builtin") {
        customMessage.textContent = "正在保存至内置指标...";
        if (custom) await previewMetric(item.sql);
        const saved = await postApi("/api/metric-definition", item);
        state.definitions = saved.definitions || state.definitions;
        state.dashboard.metricLabels = { ...state.dashboard.metricLabels, [item.id]: item.label };
        state.dashboard.builtinMetricSql = { ...state.dashboard.builtinMetricSql, [item.id]: item.sql };
        await persist();
        customMessage.textContent = "已保存至内置，可在该指标卡片的设置按钮中继续修改。";
        return;
      }
      customMessage.textContent = "正在校验并新增指标...";
      if (custom) {
        if (byTitle(item.id) && !editing?.custom) throw new Error("该标识已是内置指标，请换一个标识或直接从内置指标中选择。");
        if (state.dashboard.customMetrics.some((existing) => existing.id === item.id && existing.id !== editing?.title)) throw new Error("指标标识已存在，请使用另一个标识。");
        await previewMetric(item.sql);
        const next = { ...item, enabled: true };
        state.dashboard.customMetrics = editing?.custom
          ? state.dashboard.customMetrics.map((existing) => existing.id === editing.title ? next : existing)
          : [...state.dashboard.customMetrics, next];
      } else {
        state.dashboard.enabledMetrics = [...new Set([...state.dashboard.enabledMetrics, source])];
        state.dashboard.metricLabels = { ...state.dashboard.metricLabels, [source]: item.label };
      }
      await persist();
      customMessage.textContent = "保存成功。";
      setTimeout(() => { if (customDialog.open) customDialog.close(); }, 450);
    } catch (error) {
      customMessage.textContent = `保存失败：${error.message}`;
    } finally {
      save.disabled = false;
    }
  });

  // Built-in definition dialog, opened from the card's own configure button.
  const builtinForm = builtinDialog.querySelector("form");
  const builtinMessage = builtinDialog.querySelector("[data-message]");
  const loadBuiltin = (title) => {
    const metric = byTitle(title) || definitions()[0];
    if (!metric) return;
    builtinForm.elements.source.value = metric.title;
    builtinForm.elements.label.value = state.dashboard.metricLabels[metric.title] || metric.label;
    builtinForm.elements.sql.value = state.dashboard.builtinMetricSql[metric.title] || metric.sql;
    builtinForm.elements.format.value = metric.format || "number";
    builtinForm.elements.enabled.checked = state.dashboard.enabledMetrics.includes(metric.title);
    builtinDialog.querySelector("[data-title]").textContent = `设置内置指标：${builtinForm.elements.label.value}`;
  };
  const openBuiltin = (title) => {
    const source = builtinForm.elements.source;
    source.replaceChildren(...definitions().map((metric) => new view.Option(metric.label, metric.title)));
    // The card decides which built-in is edited; the select only names it.
    source.disabled = true;
    loadBuiltin(title);
    builtinMessage.textContent = "这里编辑的是内置定义，和当前是否展示相互独立。";
    builtinDialog.showModal();
  };
  builtinDialog.querySelector("[data-close]").addEventListener("click", () => builtinDialog.close());
  builtinDialog.querySelector("[data-delete]").addEventListener("click", () => {
    const metric = byTitle(builtinForm.elements.source.value);
    if (metric) void deleteMetric({ ...metric, label: builtinForm.elements.label.value || metric.label, builtin: true });
  });
  builtinDialog.querySelector("[data-preview]").addEventListener("click", async () => {
    try {
      builtinMessage.textContent = "正在校验 SQL...";
      const result = await previewMetric(builtinForm.elements.sql.value.trim());
      builtinMessage.textContent = `校验通过，当前数值：${result.value}`;
    } catch (error) {
      builtinMessage.textContent = `校验失败：${error.message}`;
    }
  });
  builtinForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") { builtinDialog.close(); return; }
    const source = builtinForm.elements.source.value;
    const label = builtinForm.elements.label.value.trim();
    const sql = builtinForm.elements.sql.value.trim();
    const save = builtinForm.querySelector("button.primary");
    try {
      save.disabled = true;
      builtinMessage.textContent = "正在校验并保存内置指标...";
      const preview = await previewMetric(sql);
      const saved = await postApi("/api/metric-definition", { id: source, label, sql, format: builtinForm.elements.format.value });
      state.definitions = saved.definitions || state.definitions;
      state.dashboard.metricLabels = { ...state.dashboard.metricLabels, [source]: label };
      state.dashboard.builtinMetricSql = { ...state.dashboard.builtinMetricSql, [source]: sql };
      state.dashboard.enabledMetrics = builtinForm.elements.enabled.checked
        ? [...new Set([...state.dashboard.enabledMetrics, source])]
        : state.dashboard.enabledMetrics.filter((id) => id !== source);
      await persist();
      builtinMessage.textContent = `保存成功，当前数值：${preview.value}`;
      setTimeout(() => { if (builtinDialog.open) builtinDialog.close(); }, 500);
    } catch (error) {
      builtinMessage.textContent = `保存失败：${error.message}`;
    } finally {
      save.disabled = false;
    }
  });

  let releaseHelp = null;
  if (helpPlugin && typeof registerHelpTopics === "function") {
    try { releaseHelp = registerHelpTopics(HELP(helpPlugin)); } catch (error) { console.warn("metrics help unavailable", error); }
  }
  const onLanguage = () => { if (panel.isConnected && state.dashboard) render(); };
  doc.addEventListener("workbench:languagechange", onLanguage);
  panel.dispose = () => {
    disposed = true;
    observer?.disconnect();
    doc.removeEventListener("workbench:languagechange", onLanguage);
    releaseHelp?.();
    customDialog.remove();
    builtinDialog.remove();
  };
  panel.refresh = load;
  applyLayout();
  await load();
}
