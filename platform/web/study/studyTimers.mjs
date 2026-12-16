import { attachInlineCellEditor } from "/platform/web/inlineCellEditor.mjs";
import { createPluginIcon, createUiIcon } from "/platform/web/icons.mjs";
import { TIME_CHANGED_EVENT, entityRefLabel, isStaleRef, parseEntityRef, requestEntityLocate, resolveEntityLabels } from "./studyEntityLinks.mjs?v=20261127-rel3";
import { TASKS_PATH,TASK_CHANGED,notifyTasks } from './studyTaskContracts.mjs?v=20261129-task3';
import { createFacetRow, openDictionaryEditor } from './studyTaskFacets.mjs?v=20261201-task-left';

function make(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  if (tag === "button") element.type = "button";
  return element;
}

// A small, accessible picker used where the native select popup is difficult
// to style consistently across desktop browsers and mobile WebViews.
function makeChoiceDropdown({ label, className = "" } = {}) {
  const root = make("div", null, `study-time-choice ${className}`.trim());
  const trigger = make("button", "", "study-time-choice-trigger");
  trigger.setAttribute("type", "button");
  trigger.setAttribute("aria-label", label || "选择");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const menu = make("div", null, "study-time-choice-menu");
  menu.hidden = true;
  menu.setAttribute("role", "listbox");
  root.append(trigger, menu);
  let options = [];
  let selected = "";
  let disabled = false;
  const close = () => {
    menu.hidden = true;
    root.append(menu);
    trigger.setAttribute("aria-expanded", "false");
  };
  const open = () => {
    if (disabled) return;
    // A body-level overlay escapes BSP pane clipping. Only the overlay uses
    // viewport bounds; the timer's presentation remains pane-selected.
    const view = root.ownerDocument.defaultView;
    const scale = Number(trigger.currentCSSZoom || root.ownerDocument.documentElement.style.zoom) || 1;
    const rect = trigger.getBoundingClientRect();
    const bounds = { top: rect.top / scale, bottom: rect.bottom / scale,
      left: rect.left / scale, width: rect.width / scale };
    const viewportHeight = (view.visualViewport?.height || view.innerHeight) / scale;
    const viewportWidth = (view.visualViewport?.width || view.innerWidth) / scale;
    const below = viewportHeight - bounds.bottom - 10;
    const above = bounds.top - 10;
    const upwards = below < 140 && above > below;
    Object.assign(menu.style, {
      position: "fixed", margin: "0", top: upwards ? "auto" : `${bounds.bottom + 5}px`,
      bottom: upwards ? `${viewportHeight - bounds.top + 5}px` : "auto",
      left: `${Math.max(5, Math.min(bounds.left, viewportWidth - bounds.width - 5))}px`,
      width: `${Math.min(bounds.width, viewportWidth - 10)}px`,
      maxHeight: `${Math.max(36, Math.min(320, upwards ? above : below))}px`,
      overflowY: "auto",
    });
    root.ownerDocument.body.append(menu);
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
  };
  const render = () => {
    const current = options.find((item) => item.value === selected) || options[0] || { value: "", label: "" };
    if (!options.some((item) => item.value === selected)) selected = current.value;
    trigger.textContent = current.label;
    menu.replaceChildren();
    for (const item of options) {
      const option = make("button", item.label, "study-time-choice-option");
      option.setAttribute("type", "button");
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(item.value === selected));
      option.classList.toggle("active", item.value === selected);
      option.addEventListener("click", () => {
        selected = item.value;
        render();
        close();
        root.dispatchEvent(new root.ownerDocument.defaultView.Event("change", { bubbles: true }));
      });
      menu.append(option);
    }
  };
  trigger.addEventListener("click", () => {
    if (disabled) return;
    if (menu.hidden) open(); else close();
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    if (event.key === "ArrowDown") {
      event.preventDefault(); open();
      menu.querySelector('[aria-selected="true"]')?.focus();
    }
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); close(); trigger.focus(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = [...menu.querySelectorAll('[role="option"]')];
      const index = items.indexOf(document.activeElement);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  });
  root._outsideHandler = (event) => { if (!root.contains(event.target) && !menu.contains(event.target)) close(); };
  document.addEventListener("click", root._outsideHandler);
  window.addEventListener("resize", close);
  const onScroll = (event) => { if (!menu.contains(event.target)) close(); };
  document.addEventListener("scroll", onScroll, true);
  root.setOptions = (next) => { options = Array.isArray(next) ? next : []; render(); };
  root.setDisabled = (next) => { disabled = Boolean(next); trigger.disabled = disabled; root.classList.toggle("is-disabled", disabled); if (disabled) close(); };
  root.dispose = () => { close(); menu.remove(); document.removeEventListener("click", root._outsideHandler); document.removeEventListener("scroll", onScroll, true); window.removeEventListener("resize", close); };
  Object.defineProperty(root, "value", { get: () => selected, set: (next) => { selected = next == null ? "" : String(next); render(); } });
  root.setOptions([]);
  return root;
}

function secondsLabel(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const tail = seconds % 60;
  return hours ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(tail).padStart(2, "0")}` : `${String(minutes).padStart(2, "0")}:${String(tail).padStart(2, "0")}`;
}

// Chips for the entities a session is about (`subject_refs`). Mind map nodes
// are buttons that ask an open mind map pane to reveal the node. Stored refs
// are plain strings that may point at deleted targets: titles are looked up
// (or taken from loaded mind maps) and missing targets are marked stale.
function renderSubjectChips(container, item, onMessage, api = null, openTasks = null) {
  const refs = Array.isArray(item?.subject_refs) ? item.subject_refs.filter((ref) => typeof ref === "string" && ref) : [];
  const named = new Map((Array.isArray(item?.subjects) ? item.subjects : []).map((subject) => [subject?.ref, subject?.label]));
  container.replaceChildren();
  if (!refs.length) return false;
  container.append(make("span", "关联", "study-time-subjects-label"));
  for (const ref of refs) {
    if (ref.startsWith('schedule.item:') && openTasks) {
      const chip = make('button',named.get(ref)?`任务：${named.get(ref)}`:'定位关联任务','study-time-subject');
      chip.dataset.ref=ref;
      chip.addEventListener('click',()=>openTasks(ref.slice('schedule.item:'.length)));
      container.append(chip);
      continue;
    }
    const label = entityRefLabel(ref, named.get(ref));
    const stale = isStaleRef(ref);
    if (parseEntityRef(ref)?.kind !== "tree.node" || stale) {
      const chip = make("span", label, `study-time-subject${stale ? " is-stale" : ""}`); chip.title = ref; chip.dataset.ref = ref; container.append(chip); continue;
    }
    const chip = make("button", label, "study-time-subject");
    chip.title = `在思维导图中定位：${ref}`;
    chip.dataset.ref = ref;
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!requestEntityLocate(container.ownerDocument, ref)) onMessage("请先在其他窗格打开思维导图，再点击定位该节点。");
    });
    container.append(chip);
  }
  if (api) void resolveEntityLabels(api, refs).then(() => { if (container.isConnected) renderSubjectChips(container, item, onMessage, null, openTasks); });
  return true;
}

// Stopwatch tiers. The pane picks one through plugin.json presentations
// (cols = floor(width / 72), rows = floor(height / 30)):
//   mini      rows <= 4 (height < 150px) or cols <= 3 (width < 288px)
//   compact   rows 5-8  (height 150-269px)
//   standard  rows >= 9 and cols 4-11 (width 288-863px)
//   wide      rows >= 9 and cols >= 12 (width >= 864px)
// Every tier shares one DOM and one payload. A tier change only swaps the
// class and repaints the lap area from data already loaded, so a running
// stopwatch keeps running and nothing is requested from the server.
const STOPWATCH_TIERS = new Set(["mini", "compact", "standard", "wide"]);
const STOPWATCH_LEGACY_TIERS = { micro: "mini", strip: "compact", phone: "standard", full: "wide" };
const STOPWATCH_COMPACT_LAPS = 3;
const STOPWATCH_FLASH_MS = 2600;
const STOPWATCH_RESET_CONFIRM_MS = 4000;

export function stopwatchTier(mode) {
  const tier = STOPWATCH_LEGACY_TIERS[mode] || mode;
  return STOPWATCH_TIERS.has(tier) ? tier : "standard";
}

/** Count, average, fastest and slowest split; extremes only when they differ. */
export function stopwatchLapStats(laps) {
  const splits = (Array.isArray(laps) ? laps : []).map((item) => Math.max(0, Number(item?.split_seconds) || 0));
  if (!splits.length) return { count: 0, average: null, fastest: null, slowest: null, ranked: false };
  const fastest = Math.min(...splits);
  const slowest = Math.max(...splits);
  return { count: splits.length, average: splits.reduce((sum, value) => sum + value, 0) / splits.length, fastest, slowest, ranked: splits.length > 1 && fastest !== slowest };
}

async function renderStopwatchPanel(panel, { api, postApi, mode }) {
  let tier = stopwatchTier(mode);
  panel.classList.add("study-stopwatch-panel", `study-stopwatch-${tier}`);
  panel.dataset.stopwatchTier = tier;
  const face = make("section", null, "study-stopwatch-face");
  const status = make("span", "秒表", "study-stopwatch-state");
  const readout = make("div", null, "study-stopwatch-readout");
  const clock = make("strong", "00:00", "study-stopwatch-clock");
  const badge = make("span", null, "study-stopwatch-badge"); badge.hidden = true;
  readout.append(clock, badge);
  // Lap feedback that stays visible even when no lap list fits (mini tier).
  const flash = make("p", null, "study-stopwatch-flash"); flash.hidden = true;
  flash.setAttribute("role", "status"); flash.setAttribute("aria-live", "polite");
  const actions = make("div", null, "study-stopwatch-actions");
  const secondary = make("button", "计次", "study-stopwatch-secondary");
  const primary = make("button", "开始", "primary study-stopwatch-primary");
  const message = make("p", null, "study-time-message");
  actions.append(secondary, primary);
  face.append(status, readout, flash, actions, message);
  const side = make("section", null, "study-stopwatch-side");
  const stats = make("div", null, "study-stopwatch-stats"); stats.hidden = true;
  const statValues = {};
  for (const [key, label] of [["count", "计次"], ["average", "平均单圈"], ["fastest", "最快"], ["slowest", "最慢"], ["current", "当前一圈"]]) {
    const card = make("article", null, `study-stopwatch-stat is-${key}`);
    statValues[key] = make("strong", "—");
    card.append(make("span", label), statValues[key]);
    stats.append(card);
  }
  const laps = make("section", null, "study-stopwatch-laps");
  laps.setAttribute("aria-label", "计次记录");
  side.append(stats, laps);
  panel.replaceChildren(face, side);
  let payload = null; let syncing = false; let interval = null; let snapshotTick = 0;
  let freshLap = null; let flashTimer = null; let resetArmed = null;
  const monotonicNow = () => window.performance?.now?.() ?? Date.now();
  const accept = (next) => { payload = next; snapshotTick = monotonicNow(); };
  const lapList = () => [...(payload?.laps || [])].sort((left, right) => Number(right.lap_number) - Number(left.lap_number));
  const elapsed = () => {
    const current = payload?.current;
    if (!current) return 0;
    return Number(current.elapsed_seconds || 0) + (current.status === "running" ? Math.max(0, Math.floor((monotonicNow() - snapshotTick) / 1000)) : 0);
  };
  const currentLapSeconds = () => Math.max(0, elapsed() - Number(lapList()[0]?.total_seconds || 0));
  const disarmReset = () => {
    if (resetArmed) window.clearTimeout(resetArmed);
    resetArmed = null;
    secondary.classList.remove("is-confirming");
  };
  const hideFlash = () => {
    if (flashTimer) window.clearTimeout(flashTimer);
    flashTimer = null; freshLap = null; flash.hidden = true; flash.textContent = "";
    laps.querySelectorAll(".is-new").forEach((row) => row.classList.remove("is-new"));
  };
  const paintLaps = () => {
    const items = lapList();
    const summary = stopwatchLapStats(items);
    badge.hidden = !summary.count;
    badge.textContent = summary.count ? String(summary.count) : "";
    badge.setAttribute("aria-label", `已计次 ${summary.count} 次`);
    stats.hidden = tier !== "wide";
    statValues.count.textContent = String(summary.count);
    for (const key of ["average", "fastest", "slowest"]) statValues[key].textContent = summary[key] == null ? "—" : secondsLabel(Math.round(summary[key]));
    statValues.current.textContent = payload?.current ? secondsLabel(currentLapSeconds()) : "—";
    laps.replaceChildren();
    const shown = tier === "mini" ? [] : tier === "compact" ? items.slice(0, STOPWATCH_COMPACT_LAPS) : items;
    laps.hidden = !shown.length;
    if (!shown.length) return;
    const list = tier === "standard" || tier === "wide";
    if (list) {
      const head = make("header", null, "study-stopwatch-laps-head");
      head.append(make("b", "计次"), make("span", "单圈"), make("small", "累计"));
      laps.append(head);
    }
    for (const item of shown) {
      const split = Math.max(0, Number(item.split_seconds) || 0);
      const fastest = summary.ranked && split === summary.fastest;
      const slowest = summary.ranked && split === summary.slowest;
      const card = make("article", null, "study-stopwatch-lap");
      card.classList.toggle("is-fastest", fastest);
      card.classList.toggle("is-slowest", slowest);
      card.classList.toggle("is-new", Number(item.lap_number) === freshLap);
      card.dataset.lap = String(item.lap_number);
      card.setAttribute("aria-label", `计次 ${item.lap_number}，本次 ${secondsLabel(split)}，累计 ${secondsLabel(item.total_seconds)}${fastest ? "，最快" : slowest ? "，最慢" : ""}`);
      const time = make("span", secondsLabel(split));
      if (list && (fastest || slowest)) time.append(make("em", fastest ? "最快" : "最慢"));
      card.append(make("b", `#${item.lap_number}`), time, make("small", list ? secondsLabel(item.total_seconds) : `累计 ${secondsLabel(item.total_seconds)}`));
      laps.append(card);
    }
  };
  const paint = () => {
    const current = payload?.current;
    clock.textContent = secondsLabel(elapsed());
    if (current?.status !== "paused" && resetArmed) disarmReset();
    if (!current) { status.textContent = "秒表"; primary.textContent = "开始"; secondary.textContent = "计次"; secondary.disabled = true; }
    else if (current.status === "running") { status.textContent = "计时中"; primary.textContent = "暂停"; secondary.textContent = "计次"; secondary.disabled = false; }
    else { status.textContent = "已暂停"; primary.textContent = "继续"; secondary.textContent = resetArmed ? "确认重置" : "重置"; secondary.disabled = false; }
    secondary.title = secondary.textContent === "确认重置" ? "再点一次清除本次秒表和全部计次" : secondary.textContent;
    if (tier === "wide") statValues.current.textContent = current ? secondsLabel(currentLapSeconds()) : "—";
  };
  const refresh = () => { paint(); paintLaps(); };
  const showLapFeedback = () => {
    const newest = lapList()[0];
    if (!newest) return;
    if (flashTimer) window.clearTimeout(flashTimer);
    freshLap = Number(newest.lap_number);
    flash.textContent = `第 ${newest.lap_number} 次 ${secondsLabel(newest.split_seconds)}`;
    flash.hidden = false;
    paintLaps();
    laps.scrollTop = 0;
    flashTimer = window.setTimeout(hideFlash, STOPWATCH_FLASH_MS);
  };
  const sync = async () => { syncing = true; try { accept(await api("/api/study/time?kind=stopwatch")); refresh(); } finally { syncing = false; } };
  const act = async (action) => {
    if (syncing) return; syncing = true; message.textContent = "";
    try {
      accept(await postApi("/api/study/time", { kind: "stopwatch", action }));
      if (action === "reset") hideFlash();
      refresh();
      if (action === "lap") showLapFeedback();
    } catch (error) { message.textContent = error.message; } finally { syncing = false; }
  };
  primary.addEventListener("click", () => { disarmReset(); void act(!payload?.current ? "start" : payload.current.status === "running" ? "pause" : "resume"); });
  // Reset deletes the session and its laps and cannot be undone, so it needs
  // a second tap within four seconds (the same pattern as schedule delete).
  secondary.addEventListener("click", () => {
    if (payload?.current?.status !== "paused") { void act("lap"); return; }
    if (!resetArmed) {
      resetArmed = window.setTimeout(() => { resetArmed = null; secondary.classList.remove("is-confirming"); paint(); }, STOPWATCH_RESET_CONFIRM_MS);
      secondary.classList.add("is-confirming");
      paint();
      return;
    }
    disarmReset();
    void act("reset");
  });
  const onVisibilityChange = () => { if (document.visibilityState === "visible") void sync(); };
  document.addEventListener("visibilitychange", onVisibilityChange);
  // Another pane (for example a mind map node action) started or changed it.
  const onTimeChanged = (event) => { if (!event.detail?.kind || event.detail.kind === "stopwatch") void sync().catch((error) => { message.textContent = error.message; }); };
  document.addEventListener(TIME_CHANGED_EVENT, onTimeChanged);
  interval = window.setInterval(paint, 1000);
  panel.updatePresentation = (next) => {
    const nextTier = stopwatchTier(next?.presentationMode);
    if (nextTier === tier) return;
    panel.classList.remove(`study-stopwatch-${tier}`);
    tier = nextTier;
    panel.classList.add(`study-stopwatch-${tier}`);
    panel.dataset.stopwatchTier = tier;
    refresh();
  };
  panel.refreshContext = () => { void sync(); };
  panel.dispose = () => {
    if (interval) window.clearInterval(interval);
    disarmReset();
    if (flashTimer) window.clearTimeout(flashTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    document.removeEventListener(TIME_CHANGED_EVENT, onTimeChanged);
  };
  await sync();
}

export async function renderTimerPanel(panel, { api, postApi, kind, mode = "compact", instanceId='default', transferBus, slot, interactions, openTasks }) {
  if (kind === "stopwatch") return renderStopwatchPanel(panel, { api, postApi, mode });
  const pomodoro = kind === "pomodoro";
  let detailed = mode === "full" || mode === "phone";
  panel.classList.add("study-time-panel", `study-time-${kind}`, `study-time-${mode}`);
  const controller = make("section", null, "study-time-controller");
  const icon = make("span", null, "study-time-icon");
  // Plugin assets are served by convention under /plugins/<id>/assets/.
  const assets = "/plugins/study.pomodoro/assets/";
  icon.append(createPluginIcon(panel.ownerDocument, pomodoro
    ? {src: assets + "icon.svg", mode: "layered", accentSrc: assets + "icon-accent.svg", tintAccent: true}
    : {src: assets + "icon.svg", mode: "template", accentSrc: null}));
  const task = make("input"); task.maxLength = 500; task.placeholder = "所做事宜"; task.className = "study-time-field"; task.setAttribute("aria-label", "所做事宜");
  const project = makeChoiceDropdown({ label: "计时类别", className: "study-time-project-picker" });
  const clock = make("input"); clock.type = "text"; clock.inputMode = "numeric"; clock.value = pomodoro ? "25" : "00:00"; clock.className = "study-time-clock"; clock.setAttribute("aria-label", pomodoro ? "番茄钟分钟数" : "计时时间");
  const state = make("span", "准备开始", "study-time-state");
  const progress = make("i"); const progressTrack = make("span", null, "study-time-progress"); progressTrack.append(progress);
  const actions = make("div", null, "study-time-actions");
  const start = make("button", "开始", "primary");
  const pause = make("button", "暂停");
  const finish = make("button", "完成");
  const abandon = make("button", "放弃", "study-time-abandon");
  actions.append(start, pause, finish, abandon);
  const message = make("span", null, "study-time-message");
  const subjects = make("div", null, "study-time-subjects"); subjects.hidden = true;
  subjects.setAttribute("aria-label", "当前计时关联对象");
  controller.append(icon, task, project, clock, state, progressTrack, actions, message, subjects);
  const dashboard = make("section", null, "study-time-dashboard");
  panel.replaceChildren(controller, ...(detailed ? [dashboard] : []));
  let payload = null; let interval = null; let syncing = false; let dictionaryEditor = null; let snapshotTick = 0; let chartMode = "days"; let durationEdited = false; let preparedTask = null;
  const clearPrepared=make('button','清除准备');clearPrepared.hidden=true;actions.append(clearPrepared);
  clearPrepared.addEventListener('click',()=>{if(payload?.current)return;preparedTask=null;clearPrepared.hidden=true;task.value='';clock.value='25';durationEdited=true;message.textContent='已清除准备';});
  const monotonicNow = () => window.performance?.now?.() ?? Date.now();
  const acceptPayload = (next) => { payload = next; snapshotTick = monotonicNow(); if (pomodoro && !next?.current && !durationEdited) clock.value = String(Math.round(Number(next?.preferences?.planned_seconds || 1500) / 60)); };
  const idleMinutes = () => Math.max(1, Math.min(720, Number.parseInt(clock.value, 10) || Math.round(Number(payload?.preferences?.planned_seconds || 1500) / 60)));
  const renderProjects = () => {
    const selected = payload?.current?.project_id || ((payload?.projects||[]).some(item=>item.status==='active'&&item.id===project.value)?project.value:'');
    const options = [{ label: "未分类", value: "" }];
    for (const item of payload?.projects || []) if (item.status === "active" || item.id === selected) options.push({ label: item.name, value: item.id });
    project.setOptions(options);
    project.value = selected || "";
  };
  function editCategory(entry) {
    const write=async (action,values)=>{
      await postApi('/api/study/time/project',{action,...values});
      notifyTasks(document,{source:`pomodoro-project:${instanceId}`,op:`category.${action}`});
      await sync();
    };
    dictionaryEditor?.close();
    dictionaryEditor=openDictionaryEditor(document,{kind:'category',entry,
      onSave:values=>write('save',values),
      onStatus:entry?()=>write(entry.status==='archived'?'restore':'archive',{id:entry.id}):null,
      onClose:()=>{dictionaryEditor=null;},
    });
  }
  const renderDashboard = () => {
    if (!detailed) return;
    const summary = payload?.summary || { today: {}, days: [], projects: [] };
    const cards = make("div", null, "study-time-summary");
    for (const [label, value] of [["今日专注", secondsLabel(summary.today.seconds)], ["已完成", summary.today.completed || 0], ["已放弃", summary.today.abandoned || 0]]) {
      const card = make("article"); card.append(make("span", label), make("strong", String(value))); cards.append(card);
    }
    const chart = make("section", null, "study-time-chart");
    const chartHeader = make("header", null, "study-time-chart-header");
    const chartOptions = [["days", "最近七日总时长"], ["todayHours", "今日时间分布"], ["todayProjects", "今日分类总时长"], ["weekProjects", "七日分类总时长"]];
    const chartPicker = make("div", null, "study-time-chart-picker");
    const chartTrigger = make("button", chartOptions.find(([value]) => value === chartMode)?.[1] || "最近七日总时长", "study-time-chart-trigger");
    chartTrigger.setAttribute("aria-label", "选择统计图表"); chartTrigger.setAttribute("aria-haspopup", "menu"); chartTrigger.setAttribute("aria-expanded", "false");
    const chartMenu = make("div", null, "study-time-chart-menu"); chartMenu.hidden = true; chartMenu.setAttribute("role", "menu");
    for (const [value, label] of chartOptions) {
      const option = make("button", label); option.setAttribute("role", "menuitemradio"); option.setAttribute("aria-checked", String(value === chartMode)); option.classList.toggle("active", value === chartMode);
      option.addEventListener("click", () => { chartMode = value; renderDashboard(); }); chartMenu.append(option);
    }
    chartTrigger.addEventListener("click", () => { chartMenu.hidden = !chartMenu.hidden; chartTrigger.setAttribute("aria-expanded", String(!chartMenu.hidden)); });
    chartPicker.append(chartTrigger, chartMenu); chartHeader.append(chartPicker); chart.append(chartHeader);
    const bars = make("div", null, "study-time-bars");
    const chartItems = summary.charts?.[chartMode] || (chartMode === "days" ? summary.days : []) || [];
    const maximum = Math.max(1, ...chartItems.map((item) => Number(item.seconds || 0)));
    for (const item of chartItems) {
      const label = item.label || String(item.day || "").slice(5);
      const bar = make("span"); bar.title = `${label} · ${secondsLabel(item.seconds)}`; bar.style.setProperty("--bar", `${Math.max(3, Number(item.seconds || 0) / maximum * 100)}%`);
      if (item.color) bar.style.setProperty("--bar-color", item.color);
      bar.append(make("b", secondsLabel(item.seconds), "study-time-bar-value"), make("i"), make("small", label)); bars.append(bar);
    }
    if (!chartItems.length) bars.append(make("p", "暂无统计数据", "study-time-chart-empty"));
    chart.append(bars);
    const projects = make("section", null, "pane source-pane study-facet-section study-time-projects");
    const categoriesHeader=make('header',null,'pane-title');
    const newCategory=make('button',null,'study-facet-add');
    newCategory.setAttribute('aria-label','新增类别');
    newCategory.title='新增类别';
    newCategory.append(createUiIcon(document,'plus'));
    newCategory.addEventListener('click',()=>editCategory());
    const categoryIcon=createUiIcon(document,'catalog');
    categoriesHeader.append(categoryIcon,make('h2','类别'),newCategory);
    const projectSeconds = new Map((summary.projects || []).map((item) => [item.id, item.seconds]));
    const list = make("div", null, "nav-list study-time-project-list");
    for (const item of payload?.projects || []) {
      if(item.status!=='active')continue;
      const label=item.name;
      const {row}=createFacetRow(document,{label,icon:'category-dot',color:item.color,
        detail:secondsLabel(projectSeconds.get(item.id)||0),
        manage:{label:`管理类别：${item.name}`,open:()=>editCategory(item)}});
      list.append(row);
    }
    projects.append(categoriesHeader,list);
    const history = make("section", null, "study-time-history"); history.append(make("h3", "最近记录"));
    const historyWrap = make("div", null, "study-time-history-table-wrap");
    const historyTable = make("table", null, "study-time-history-table");
    const head = make("thead"); const headingRow = make("tr");
    for (const label of ["事宜", "类别", "备注与反思", "状态", "时长", "开始时间"]) headingRow.append(make("th", label));
    head.append(headingRow);
    const body = make("tbody");
    const projectOptions = [{ value: "", label: "未分类" }, ...(payload?.projects || []).map((projectItem) => ({ value: projectItem.id, label: projectItem.name + (projectItem.status === "archived" ? "（已归档）" : "") }))];
    for (const item of payload?.history || []) {
      const row = make("tr", null, "study-time-history-row");
      const saveField = async (field, nextValue) => {
        const next = { task_text: item.task_text || "", project_id: item.project_id || null, note_text: item.note_text || "", [field]: field === "project_id" ? nextValue || null : nextValue };
        acceptPayload(await postApi("/api/study/time", { action: "update", kind, id: item.id, ...next }));
        refresh();
      };
      const taskCell = make("td", item.task_text || "—", "study-time-history-task");
      attachInlineCellEditor(taskCell, () => ({ value: item.task_text || "", editor: "text", maxLength: 500, save: (value) => saveField("task_text", value), onError: (error) => { message.textContent = error.message; } }), { event: "click" });
      const projectCell = make("td", item.project_name || "未分类", "study-time-history-project");
      attachInlineCellEditor(projectCell, () => ({ value: item.project_id || "", editor: "select", options: projectOptions, format: (value) => projectOptions.find((option) => option.value === value)?.label || "未分类", save: (value) => saveField("project_id", value), onError: (error) => { message.textContent = error.message; } }), { event: "click" });
      const noteCell = make("td", item.note_text || "—", "study-time-history-note");
      attachInlineCellEditor(noteCell, () => ({ value: item.note_text || "", editor: "textarea", rows: 3, maxLength: 4000, save: (value) => saveField("note_text", value), onError: (error) => { message.textContent = error.message; } }), { event: "click" });
      row.append(taskCell, projectCell, noteCell, make("td", item.status === "completed" ? "完成" : "放弃"), make("td", secondsLabel(item.elapsed_seconds)), make("td", String(item.started_at || "").replace("T", " ")));
      body.append(row);
      const subjectChips = make("div", null, "study-time-subjects");
      if (renderSubjectChips(subjectChips, item, (text) => { message.textContent = text; }, api, openTasks)) {
        const subjectCell = make("td"); subjectCell.colSpan = 6; subjectCell.append(subjectChips);
        const subjectRow = make("tr", null, "study-time-history-subjects"); subjectRow.append(subjectCell); body.append(subjectRow);
      }
    }
    historyTable.append(head, body); historyWrap.append(historyTable);
    if (body.childElementCount) history.append(historyWrap); else history.append(make("p", "暂无最近记录", "study-time-chart-empty"));
    dashboard.replaceChildren(cards, chart, projects, history);
  };
  const elapsed = () => {
    const current = payload?.current;
    if (!current) return 0;
    let result = Number(current.elapsed_seconds || 0);
    if (current.status === "running") result += Math.max(0, Math.floor((monotonicNow() - snapshotTick) / 1000));
    return result;
  };
  let motionFrame, clockMotion, lastMotion;
  const animatePresentation = () => {
    if (!window.requestAnimationFrame || !clock.animate) return;
    window.cancelAnimationFrame(motionFrame);
    motionFrame = window.requestAnimationFrame(() => {
      const pane = panel.getBoundingClientRect();
      const key = `${Boolean(payload?.current)}:${mode}:${Math.round(pane.width)}:${Math.round(pane.height)}`;
      if (key === lastMotion?.key) return;
      clockMotion?.cancel();
      const box = clock.getBoundingClientRect(), previous = lastMotion;
      lastMotion = {key,box};
      if (!previous || !box.width || !box.height || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const from = previous.box;
      clockMotion = clock.animate([
        {transform:`translate(${from.left-box.left}px,${from.top-box.top}px) scale(${from.width/box.width},${from.height/box.height})`,opacity:.65},
        {transform:'none',opacity:1},
      ],{duration:240,easing:'cubic-bezier(.2,.7,.2,1)'});
    });
  };
  const sizeObserver = window.ResizeObserver ? new window.ResizeObserver(animatePresentation) : null;
  sizeObserver?.observe(panel);
  const paint = () => {
    const current = payload?.current;
    controller.classList.toggle('is-session-active', Boolean(current));
    animatePresentation();
    if (!current) {
      if (pomodoro && !preparedTask && document.activeElement !== clock) clock.value = String(idleMinutes());
      else if (!pomodoro) clock.value = "00:00";
      state.textContent = preparedTask?'任务已准备，等待开始':"准备开始"; task.disabled = false; project.setDisabled(false); clock.disabled = !pomodoro; start.textContent = "开始"; start.disabled = Boolean(preparedTask&&(!Number.isInteger(Number(clock.value))||Number(clock.value)<1||Number(clock.value)>720)); start.hidden = false; pause.hidden = finish.hidden = abandon.hidden = true; clearPrepared.hidden=!preparedTask; progress.style.width = "0%"; renderProjects(); return;
    }
    const used = elapsed(); const planned = Number(current.planned_seconds || 0);
    const shown = pomodoro ? Math.max(0, planned - used) : used;
    clock.value = secondsLabel(shown); clock.style.setProperty('--timer-digits',clock.value.length);
    state.textContent = current.status === "paused" ? "已暂停" : "进行中";
    task.value = current.task_text; task.disabled = true; project.setDisabled(true); clock.disabled = true; renderProjects();
    clearPrepared.hidden=true;
    start.textContent = "继续"; start.disabled = false; start.hidden = current.status === "running";
    pause.hidden = current.status !== "running"; finish.hidden = abandon.hidden = false;
    progress.style.width = pomodoro && planned ? `${Math.min(100, used / planned * 100)}%` : "100%";
    // Persist natural completion explicitly.  The server also reconciles an
    // expired running session, but this covers a normal foreground countdown
    // immediately and avoids leaving the last task as `running` when the page
    // is closed right after zero.
    if (pomodoro && planned > 0 && shown === 0 && current.status === "running" && !syncing) void act("complete","elapsed");
  };
  const paintSubjects = () => { subjects.hidden = !renderSubjectChips(subjects, payload?.current, (text) => { message.textContent = text; }, api, openTasks); };
  const refresh = () => { paint(); paintSubjects(); renderDashboard(); };
  const sync = async () => { syncing = true; message.textContent = ""; try { acceptPayload(await api(`/api/study/time?kind=${kind}`)); refresh(); } finally { syncing = false; } };
  // Another pane (for example a mind map node action) started or changed a timer.
  const onTimeChanged = (event) => { if (!event.detail?.kind || event.detail.kind === kind) void sync().catch((error) => { message.textContent = error.message; }); };
  document.addEventListener(TIME_CHANGED_EVENT, onTimeChanged);
  const onTaskChanged=event=>{if(event.detail?.source!==`pomodoro-project:${instanceId}`&&event.detail?.op?.startsWith('category.'))void sync().catch(error=>{message.textContent=error.message;});};
  document.addEventListener(TASK_CHANGED,onTaskChanged);
  const act = async (action,completionReason='manual') => {
    if (syncing) return; syncing = true; message.textContent = "";
    try {
      const body={ action, kind, task_text: task.value, project_id: project.value || null, planned_seconds: pomodoro ? idleMinutes() * 60 : null,
        ...(interactions?{requestId:crypto.randomUUID()}:{}) };
      if(action!=='start'&&payload?.current?.id)body.expected_session_id=payload.current.id;
      if(action==='complete')body.completion_reason=completionReason;
      if(action==='start'&&preparedTask){
        if(!Number.isInteger(Number(clock.value))||Number(clock.value)<1||Number(clock.value)>720)throw new Error('请将本次时长调整为1到720分钟');
        const latest=(await api(`${TASKS_PATH}?id=${encodeURIComponent(preparedTask.id)}&include_closed=1`)).items[0];
        if(!latest||!['needs_action','in_progress'].includes(latest.status)||latest.blocked)throw new Error('任务已结束、已归档或等待前继，请重新核对');
        body.subject_refs=[`schedule.item:${latest.id}`,...(latest.scope_ref?[latest.scope_ref]:[])];
      }
      acceptPayload(await postApi("/api/study/time", body));
      if(action==='start')preparedTask=null;
      refresh();
    } catch (error) {
      // 归零 complete 与服务端自动结账竞态时，拉一次状态即可恢复空闲界面，避免红字卡死。
      if (action === "complete" && /没有进行中的计时/.test(error.message || "")) {
        try { acceptPayload(await api(`/api/study/time?kind=${kind}`)); refresh(); }
        catch { message.textContent = error.message; }
      } else message.textContent = error.message;
    } finally { syncing = false; }
  };
  start.addEventListener("click", () => void act(payload?.current?.status === "paused" ? "resume" : "start"));
  pause.addEventListener("click", () => void act("pause"));
  finish.addEventListener("click", () => void act("complete"));
  abandon.addEventListener("click", () => void act("abandon"));
  clock.addEventListener("input", () => { if (!payload?.current && pomodoro) {durationEdited = true;if(preparedTask)paint();} });
  clock.addEventListener("blur", () => { if (!payload?.current && pomodoro && !preparedTask) clock.value = String(idleMinutes()); });
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") void sync();
    else paint();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  interval = window.setInterval(paint, 1000);
  panel.refreshContext = () => { void sync(); };
  panel.updatePresentation = (next) => {
    panel.classList.remove(`study-time-${mode}`);
    mode = next.presentationMode;
    panel.classList.add(`study-time-${mode}`);
    detailed = mode === "full" || mode === "phone";
    animatePresentation();
    if (detailed) {
      panel.append(dashboard);
      if (!dashboard.childElementCount) renderDashboard();
    } else dashboard.remove();
  };
  const prepare=async (item, resolved=false)=>{
    if(!payload)await sync();
    if(payload?.current)throw new Error('已有运行或暂停的计时，请先处理当前会话');
    const latest=resolved?item:(await api(`${TASKS_PATH}?id=${encodeURIComponent(item.id||item.item_id)}&include_closed=1`)).items[0];
    if(!latest||!['needs_action','in_progress'].includes(latest.status))throw new Error('任务不存在、已完成或已取消');
    preparedTask=latest;durationEdited=true;task.value=latest.title;clock.value=String(latest.duration_min||25);
    if(payload.projects?.some(p=>p.id===latest.category_id))project.value=latest.category_id;else project.value='';
    paint();message.textContent=Number(clock.value)>720?'任务预估超出单次720分钟，请调整本次时长后开始':'已准备任务，请点击开始；尚未记录执行时间';
  };
  const unregisterTransfer=transferBus?.register(`study.pomodoro::${instanceId}`,{accepts:[{type:'workbench.row/ref'}]}, {'workbench.row/ref':async payload=>{
    if(payload?.name!=='study_schedule_item')throw new Error('番茄钟只接收任务引用');
    try{await prepare({id:payload.row?.id});}catch(error){message.textContent=error.message;throw error;}
  }});
  // Inside a pane the timer is the prepare slot; it needs no parameters besides the task.
  if(slot) panel.dataset.ppModule='timer';
  const releasePrepare=interactions?.handle('timer.prepare',result=>prepare(result.item,true));
  panel.dispose = () => {
    sizeObserver?.disconnect();
    window.cancelAnimationFrame?.(motionFrame);
    clockMotion?.cancel();
    if (interval) window.clearInterval(interval);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    document.removeEventListener(TIME_CHANGED_EVENT, onTimeChanged);
    dictionaryEditor?.close();
    project.dispose();
    document.removeEventListener(TASK_CHANGED,onTaskChanged);
    unregisterTransfer?.();
    releasePrepare?.();
  };
  await sync();
}
