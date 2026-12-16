// Schedule plugin (study.schedule, phase one). Items follow iCalendar VTODO
// semantics; the server owns storage, recurrence expansion and review-block
// estimates. This module renders the panel, builds request bodies and offers
// the small "schedule this node" dialog used by the mind map. It never writes
// review logs or card schedules, and only uses theme tokens for colour.
import { TIME_CHANGED_EVENT, entityRefLabel, formatDuration, notifyTimeChanged, rememberEntityLabel, resolveEntityLabels, treeNodeRef } from "./studyEntityLinks.mjs?v=20261127-rel3";
import { createCalendar, localTime, calendarTime } from "./studyCalendar.mjs?v=20261129-zoom";
import { MAX_PLAN_MINUTES, checkDeadline, planMinutes } from "./studyPlanRules.mjs?v=20261210-plan1";
import { createTransferEnvelope, serializeTransfer } from "/platform/web/transferBus.mjs?v=20261026-gesture";
import { beginTransferDrag } from "/platform/web/dragGesture.mjs?v=20261026-gesture3";

const calendarEventId = item => `${item.item_id}|${item.occurrence_key || ""}`;
const endAfter = (start, minutes) => calendarTime(new Date(localTime(start).getTime() + minutes * 60000));
export function calendarEvents(items) {
  return items.flatMap(item => {
    if (isAllDay(item) || !item.start_at || !Number.isInteger(item.duration_min) || item.duration_min < 1) return [];
    try {
      return [{ id: calendarEventId(item), title: item.title, start: item.start_at, end: endAfter(item.start_at, item.duration_min), item,
        readOnly: item.status !== "needs_action" || Boolean(item.rrule || item.recurring) }];
    } catch { return []; }
  });
}
/** Draft for placing an unplanned task at a grid position (drop or tap). */
export function placementDraft(item, position) {
  if (!item || item.status !== "needs_action" || isRecurring(item)) throw new Error("任务不在当前范围或不能直接安排，请刷新后检查");
  const target = localTime(position.day);
  target.setMinutes(position.minute);
  const start = calendarTime(target);
  const duration = Number.isInteger(item.duration_min) && item.duration_min > 0 ? item.duration_min : 30;
  return { id: calendarEventId(item), title: item.title, item, start, end: endAfter(start, duration), convertTimed: true };
}
export function calendarUpdatePayload(event) {
  const item = event.item;
  if (!item || item.status !== "needs_action" || item.rrule || item.recurring) throw new Error("重复或已完成任务请使用编辑窗口");
  const duration = (localTime(event.end) - localTime(event.start)) / 60000;
  planMinutes(duration, "时长");
  return { op: "update", id: item.item_id, expected_updated_at: item.updated_at, start_at: event.start, duration_min: duration };
}

export const SCHEDULE_CHANGED_EVENT = "study:schedule-changed";
export const SCHEDULE_PATH = "/api/study/schedule";
export const scheduleItemRef = (id) => `schedule.item:${id}`;
const UPCOMING_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------- dates
const pad = (value) => String(value).padStart(2, "0");
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;
export function dateKey(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
export function parseLocal(value) {
  const match = DATE_PATTERN.exec(String(value ?? ""));
  return match ? new Date(+match[1], +match[2] - 1, +match[3], +(match[4] || 0), +(match[5] || 0)) : null;
}
const validDate = (value) => { const parsed = parseLocal(value); return Boolean(parsed) && dateKey(parsed) === String(value).slice(0, 10); };
export function addDays(key, days) { const date = parseLocal(key); date.setDate(date.getDate() + days); return dateKey(date); }
export function weekStartOf(key) { const date = parseLocal(key); date.setDate(date.getDate() - (date.getDay() + 6) % 7); return dateKey(date); }
const datePart = (value) => String(value ?? "").slice(0, 10);
const timePart = (value) => { const text = String(value ?? ""); return text.length >= 16 ? text.slice(11, 16) : ""; };
const shortDate = (key) => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
const isAllDay = (item) => !(item?.all_day === 0 || item?.all_day === false || item?.all_day === "0");

// ---------------------------------------------------------------- recurrence
export const WEEKDAYS = Object.freeze(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
const WEEKDAY_LABELS = Object.freeze({ MO: "一", TU: "二", WE: "三", TH: "四", FR: "五", SA: "六", SU: "日" });
const FREQUENCIES = new Set(["DAILY", "WEEKLY", "MONTHLY"]);
const WORKDAYS = "MO,TU,WE,TH,FR";
export function weekdayCode(key) { return WEEKDAYS[(parseLocal(key).getDay() + 6) % 7]; }
const integerIn = (value, min, max) => {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return number >= min && number <= max ? number : null;
};
const emptyRule = () => ({ freq: "", interval: 1, byday: [], bymonthday: null, end: "never", count: null, until: "" });

/** Parses the supported RFC 5545 subset; "" is "does not repeat", null is unsupported. */
export function parseRrule(text) {
  const source = String(text ?? "").trim().replace(/^RRULE:/i, "");
  const rule = emptyRule();
  if (!source) return rule;
  const seen = new Set();
  for (const part of source.split(";")) {
    const pieces = part.split("=");
    if (pieces.length !== 2 || !pieces[0] || !pieces[1]) return null;
    const name = pieces[0].toUpperCase(), value = pieces[1].toUpperCase();
    if (seen.has(name)) return null;
    seen.add(name);
    if (name === "FREQ") { if (!FREQUENCIES.has(value)) return null; rule.freq = value; }
    else if (name === "INTERVAL") { rule.interval = integerIn(value, 1, 365); if (rule.interval == null) return null; }
    else if (name === "BYDAY") {
      const days = value.split(",");
      if (days.some((day) => !WEEKDAYS.includes(day)) || new Set(days).size !== days.length) return null;
      rule.byday = WEEKDAYS.filter((day) => days.includes(day));
    } else if (name === "BYMONTHDAY") { rule.bymonthday = integerIn(value, 1, 31); if (rule.bymonthday == null) return null; }
    else if (name === "COUNT") { rule.count = integerIn(value, 1, 1000); if (rule.count == null) return null; rule.end = "count"; }
    else if (name === "UNTIL") {
      if (!/^\d{8}$/.test(value)) return null;
      const key = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
      if (!validDate(key)) return null;
      rule.until = key; rule.end = "until";
    } else return null;
  }
  if (!rule.freq || (seen.has("COUNT") && seen.has("UNTIL"))) return null;
  if ((rule.byday.length && rule.freq !== "WEEKLY") || (rule.bymonthday && rule.freq !== "MONTHLY")) return null;
  return rule;
}

export function buildRrule(rule) {
  if (!rule?.freq) return "";
  const parts = [`FREQ=${rule.freq}`];
  const interval = Number(rule.interval) || 1;
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (rule.freq === "WEEKLY" && rule.byday?.length) parts.push(`BYDAY=${WEEKDAYS.filter((day) => rule.byday.includes(day)).join(",")}`);
  if (rule.freq === "MONTHLY" && rule.bymonthday) parts.push(`BYMONTHDAY=${Number(rule.bymonthday)}`);
  if (rule.end === "count" && rule.count) parts.push(`COUNT=${Number(rule.count)}`);
  else if (rule.end === "until" && rule.until) parts.push(`UNTIL=${String(rule.until).replaceAll("-", "")}`);
  return parts.join(";");
}

export const QUICK_REPEATS = Object.freeze([["none", "不重复"], ["daily", "每天"], ["weekdays", "工作日"], ["weekly", "每周"], ["monthly", "每月"], ["custom", "自定义…"]]);
/** RRULE for a quick-create preset; weekly/monthly follow the chosen date. */
export function presetRrule(preset, date) {
  if (preset === "daily") return "FREQ=DAILY";
  if (preset === "weekdays") return `FREQ=WEEKLY;BYDAY=${WORKDAYS}`;
  if (preset === "weekly") return `FREQ=WEEKLY;BYDAY=${weekdayCode(date)}`;
  if (preset === "monthly") return `FREQ=MONTHLY;BYMONTHDAY=${Number(String(date).slice(8, 10))}`;
  return "";
}

export function describeRrule(text) {
  if (!String(text ?? "").trim()) return "";
  const rule = parseRrule(text);
  if (!rule) return "自定义重复";
  const every = (unit) => rule.interval > 1 ? `每 ${rule.interval} ${unit}` : null;
  let label;
  if (rule.freq === "DAILY") label = every("天") || "每天";
  else if (rule.freq === "WEEKLY") {
    if (rule.interval === 1 && rule.byday.join(",") === WORKDAYS) label = "工作日";
    else label = `${every("周") || "每周"}${rule.byday.map((day) => WEEKDAY_LABELS[day]).join("、")}`;
  } else label = `${every("个月") || "每月"}${rule.bymonthday ? ` ${rule.bymonthday} 日` : ""}`;
  if (rule.end === "count") label += `，共 ${rule.count} 次`;
  if (rule.end === "until") label += `，至 ${rule.until}`;
  return label;
}

// ---------------------------------------------------------------- request bodies
export const PRIORITIES = Object.freeze([[0, "无优先级"], [9, "低"], [5, "中"], [1, "高"]]);
const PRIORITY_RANK = { 1: 0, 5: 1, 9: 2, 0: 3 };
const PRIORITY_CLASS = { 1: "high", 5: "medium", 9: "low" };
const normalizePriority = (value) => [0, 1, 5, 9].includes(Number(value)) ? Number(value) : 0;
const cleanTitle = (value) => {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("请输入日程标题");
  if (text.length > 200) throw new Error("标题最多 200 字");
  return text;
};

export function quickCreatePayload({ title, date = "", time = "", duration = "", repeat = "none", priority = 0 } = {}) {
  const text = cleanTitle(title);
  if (repeat === "custom") throw new Error("自定义重复请在编辑窗口中设置");
  if (date && !validDate(date)) throw new Error("日期无效");
  if (repeat !== "none" && !date) throw new Error("重复的日程需要日期");
  if (time && !/^\d{2}:\d{2}$/.test(time)) throw new Error("时间无效");
  const timed = Boolean(date && time);
  const body = { op: "create", title: text, item_kind: "task", priority: normalizePriority(priority), all_day: timed ? 0 : 1,
    start_at: date ? (timed ? `${date}T${time}` : date) : null, rrule: presetRrule(repeat, date), repeat_from: "schedule" };
  if (timed && String(duration ?? "").trim()) {
    body.duration_min = planMinutes(String(duration).trim(), "时长");
  }
  return body;
}

export function isRecurring(item) {
  if (item?.recurring === true || item?.recurring === 1) return true;
  if (item?.recurring === false || item?.recurring === 0) return false;
  return Boolean(String(item?.rrule ?? "").trim());
}
const isDone = (item) => item?.status && item.status !== "needs_action";
/** id plus the occurrence key; recurring items always carry occurrence_key. */
export function occurrenceTarget(item) {
  const body = { id: item.item_id };
  if (isRecurring(item)) {
    if (!item.occurrence_key) throw new Error("重复日程缺少这一次的标识，请刷新后重试");
    body.occurrence_key = item.occurrence_key;
  }
  return body;
}
export const completePayload = (item) => ({ op: "complete", ...occurrenceTarget(item) });
/** Undoes complete/skip of this occurrence; a cancelled item or series is restored as a whole. */
export const reopenPayload = (item) => item.status === "cancelled" ? { op: "reopen", id: item.item_id } : { op: "reopen", ...occurrenceTarget(item) };
/** Cancels the whole item or series; one occurrence is skipped instead. */
export const cancelPayload = (item) => ({ op: "cancel", id: item.item_id });
export function skipPayload(item) {
  if (!isRecurring(item)) throw new Error("只有重复日程可以跳过这一次");
  return { op: "skip", ...occurrenceTarget(item) };
}
export const deletePayload = (item) => ({ op: "delete", id: item.item_id });

/**
 * Moves this occurrence (recurring) or the item itself to tomorrow, keeping the
 * time of day. For one-off items the server shifts the due time with the start,
 * moves the due time of a due-only item and dates an undated to-do.
 */
export function tomorrowPayload(item, todayKey) {
  const tomorrow = addDays(todayKey, 1);
  const time = isAllDay(item) ? "" : timePart(item.start_at || item.due_at);
  return { op: "move", ...occurrenceTarget(item), new_start_at: time ? `${tomorrow}T${time}` : tomorrow };
}
/** Reverts a tomorrowPayload move; moving back to the original time undoes it. */
export function moveBackPayload(item, moved, result) {
  const previous = item.start_at || item.due_at;
  if (previous) return { ...moved, new_start_at: previous };
  // An undated to-do had no time to move back to: clear the date again.
  const body = { op: "update", id: moved.id, start_at: null };
  if (result?.item?.updated_at) body.expected_updated_at = result.item.updated_at;
  return body;
}

export function schedulePomodoroPayload(item, plannedSeconds) {
  const refs = [scheduleItemRef(item.item_id)];
  if (item.scope_ref && !refs.includes(item.scope_ref)) refs.push(item.scope_ref);
  const payload = { action: "start", kind: "pomodoro", task_text: String(item.title || "").trim().slice(0, 500), project_id: null, subject_refs: refs };
  const planned = Math.round(Number(plannedSeconds) || 0);
  if (planned >= 60 && planned <= 43200) payload.planned_seconds = planned;
  return payload;
}

const scopeName = (item) => String(item?.scope_label || "").trim() || entityRefLabel(item?.scope_ref || "").replace(/^[^：]*：/, "");
/** Body for the mind map's "安排" action: study is a task, review a review block. */
export function nodeSchedulePayload({ configId, nodeId, title, date, kind = "study" }) {
  if (!validDate(date)) throw new Error("请选择日期");
  const name = String(title ?? "").trim() || String(nodeId);
  const review = kind === "review";
  return { op: "create", title: (review ? `复习：${name}` : name).slice(0, 200), item_kind: review ? "review_block" : "task", priority: 0, all_day: 1, start_at: date, rrule: "", repeat_from: "schedule", scope_ref: treeNodeRef(configId, nodeId) };
}

const ITEM_FIELDS = ["title", "note", "item_kind", "priority", "all_day", "start_at", "due_at", "duration_min", "estimate_min", "rrule", "repeat_from", "scope_ref"];
const optionalNumber = (value) => value == null || value === "" ? null : Number(value);
export function itemFields(item = {}) {
  return {
    title: String(item.title ?? ""), note: String(item.note ?? ""), item_kind: item.item_kind === "review_block" ? "review_block" : "task",
    priority: normalizePriority(item.priority), all_day: isAllDay(item) ? 1 : 0, start_at: item.start_at || null, due_at: item.due_at || null,
    duration_min: optionalNumber(item.duration_min), estimate_min: optionalNumber(item.estimate_min), rrule: String(item.rrule ?? ""),
    repeat_from: item.repeat_from === "completion" ? "completion" : "schedule", scope_ref: String(item.scope_ref ?? ""),
  };
}
/** Only changed fields are sent; null when nothing changed. */
export function updatePayload(original, next, { id, expectedUpdatedAt } = {}) {
  const changes = {};
  for (const key of ITEM_FIELDS) if ((original[key] ?? null) !== (next[key] ?? null)) changes[key] = next[key] ?? null;
  if (!Object.keys(changes).length) return null;
  return { op: "update", id, ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}), ...changes };
}
export function createPayload(fields) {
  const body = { op: "create" };
  for (const key of ITEM_FIELDS) if (fields[key] != null) body[key] = fields[key];
  return body;
}

// ---------------------------------------------------------------- views
const occKey = (item) => `${item?.item_id ?? ""}|${item?.occurrence_key ?? ""}|${item?.suggested ? item.scope_ref : ""}`;
export function compareOccurrences(a, b) {
  const done = Number(Boolean(isDone(a))) - Number(Boolean(isDone(b)));
  if (done) return done;
  const timedA = !isAllDay(a) && timePart(a.start_at), timedB = !isAllDay(b) && timePart(b.start_at);
  if (Boolean(timedA) !== Boolean(timedB)) return timedA ? 1 : -1;
  if (timedA && timedB && a.start_at !== b.start_at) return a.start_at < b.start_at ? -1 : 1;
  const rank = PRIORITY_RANK[normalizePriority(a.priority)] - PRIORITY_RANK[normalizePriority(b.priority)];
  if (rank) return rank;
  return String(a.title || "").localeCompare(String(b.title || ""), "zh");
}
const unique = (items) => { const seen = new Set(); return items.filter((item) => { const key = occKey(item); if (seen.has(key)) return false; seen.add(key); return true; }); };

/** Today page groups: overdue, today's items (all-day first, then by time) and review blocks. */
export function buildTodayView(payload = {}) {
  const blockList = (payload.review_blocks || []).filter((block) => !block.suggested);
  const blockKeys = new Set(blockList.map(occKey));
  const occurrences = payload.occurrences || [];
  const blocks = unique([...blockList, ...occurrences.filter((item) => item.item_kind === "review_block" && !blockKeys.has(occKey(item)))]).sort(compareOccurrences);
  const shown = new Set([...blocks.map(occKey)]);
  const items = unique(occurrences.filter((item) => item.item_kind !== "review_block")).sort(compareOccurrences);
  for (const item of items) shown.add(occKey(item));
  const overdue = unique(payload.overdue || []).filter((item) => !shown.has(occKey(item)))
    .sort((a, b) => String(a.start_at || a.due_at || "").localeCompare(String(b.start_at || b.due_at || "")));
  return { overdue, items, blocks };
}

/**
 * Seven Monday-first days; each day lists all-day items, then timed items.
 * Due-only items sit on their due day and undated to-dos on today.
 */
export function buildWeekView(payload = {}, weekStart, todayKey = "") {
  const days = Array.from({ length: 7 }, (_, index) => ({ date: addDays(weekStart, index), items: [] }));
  const byDate = new Map(days.map((day) => [day.date, day]));
  const blocks = (payload.review_blocks || []).filter((block) => !block.suggested);
  const blockKeys = new Set(blocks.map(occKey));
  for (const item of unique([...(payload.occurrences || []).filter((entry) => !blockKeys.has(occKey(entry))), ...blocks])) byDate.get(datePart(item.start_at || item.due_at) || todayKey)?.items.push(item);
  for (const day of days) day.items.sort(compareOccurrences);
  return days;
}

/** "active" while running, "upcoming" within 15 minutes of its start, else "". */
export function timingState(item, now) {
  if (isDone(item) || isAllDay(item) || !timePart(item?.start_at)) return "";
  const start = parseLocal(item.start_at).getTime(), at = now.getTime();
  const end = start + (Number(item.duration_min) || 0) * 60000;
  if (at >= start && at < end) return "active";
  if (start > at && start - at <= UPCOMING_MS) return "upcoming";
  return "";
}

function whenLabel(item, { withDate = false } = {}) {
  const date = datePart(item.start_at || item.due_at);
  const prefix = withDate && date ? `${shortDate(date)} ` : "";
  if (!item.start_at && item.due_at) return `${prefix}截止${timePart(item.due_at) ? ` ${timePart(item.due_at)}` : ""}`;
  if (!item.start_at) return "待办";
  const time = isAllDay(item) ? "" : timePart(item.start_at);
  if (!time) return `${prefix}全天`.trim();
  const minutes = Number(item.duration_min) || 0;
  if (!minutes) return `${prefix}${time}`;
  const end = new Date(parseLocal(item.start_at).getTime() + minutes * 60000);
  return `${prefix}${time}–${pad(end.getHours())}:${pad(end.getMinutes())}`;
}
const STATUS_LABELS = { completed: "已完成", skipped: "已跳过", cancelled: "已取消" };
const CONFLICT_MESSAGE = "日程已在别处修改，已重新载入，请再操作一次";

// ---------------------------------------------------------------- DOM helpers
function make(document, tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") node.type = "button";
  return node;
}
function field(document, labelText, control, className = "") {
  const label = make(document, "label", null, `study-schedule-field ${className}`.trim());
  label.append(make(document, "span", labelText), control);
  return label;
}
function input(document, type, attributes = {}) {
  const element = make(document, "input");
  element.type = type;
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}
function select(document, options, value) {
  const element = make(document, "select");
  for (const [optionValue, label] of options) { const option = make(document, "option", label); option.value = String(optionValue); element.append(option); }
  element.value = String(value);
  return element;
}
export function notifyScheduleChanged(document, detail = {}) {
  const View = document.defaultView;
  document.dispatchEvent(new View.CustomEvent(SCHEDULE_CHANGED_EVENT, { detail }));
}
function mountDialog(document, dialog, onClose) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    dialog.remove();
    try { onClose?.(); } catch { /* observers must not break the dialog */ }
  };
  dialog.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(); } });
  document.body.append(dialog);
  return { close, isClosed: () => closed };
}

// ---------------------------------------------------------------- editor dialog
const FREQ_OPTIONS = [["", "不重复"], ["DAILY", "每天"], ["WEEKLY", "每周"], ["MONTHLY", "每月"]];
const UNIT = { DAILY: "天", WEEKLY: "周", MONTHLY: "个月" };
const END_OPTIONS = [["never", "永不结束"], ["count", "重复指定次数"], ["until", "到某天为止"]];

/**
 * Full editor. `item` is an occurrence being edited (null for a new item);
 * `draft` pre-fills a new item. `submit(body)` performs the write and
 * resolves on success; `remove(body)` deletes the item.
 */
export function openScheduleEditor({ document, item = null, draft = {}, today, submit, remove, cancelItem, onClose }) {
  const editing = Boolean(item);
  const original = itemFields(editing ? item : { ...draft });
  const dialog = make(document, "section", null, "study-schedule-dialog study-schedule-editor");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", editing ? "编辑日程" : "新建日程");
  dialog.dataset.helpPlugin = "study.schedule";
  dialog.dataset.helpPage = "edit";
  const form = make(document, "form", null, "study-schedule-editor-form");
  const title = input(document, "text", { maxlength: "200", "aria-label": "标题" }); title.value = original.title; title.placeholder = "要做什么";
  const note = make(document, "textarea"); note.maxLength = 4000; note.rows = 3; note.value = original.note; note.setAttribute("aria-label", "备注");
  const kind = select(document, [["task", "学习任务"], ["review_block", "复习块"]], original.item_kind); kind.setAttribute("aria-label", "类型");
  const priority = select(document, PRIORITIES, original.priority); priority.setAttribute("aria-label", "优先级");
  const allDay = input(document, "checkbox", { "aria-label": "全天" }); allDay.checked = Boolean(original.all_day);
  const date = input(document, "date", { "aria-label": "日期" }); date.value = datePart(original.start_at);
  const time = input(document, "time", { "aria-label": "开始时间" }); time.value = original.all_day ? "" : timePart(original.start_at);
  const duration = input(document, "number", { min: "1", max: String(MAX_PLAN_MINUTES), inputmode: "numeric", "aria-label": "时长（分钟）" }); duration.value = original.duration_min ?? "";
  const dueDate = input(document, "date", { "aria-label": "截止日期" }); dueDate.value = datePart(original.due_at);
  const dueTime = input(document, "time", { "aria-label": "截止时间" }); dueTime.value = timePart(original.due_at);
  const estimate = input(document, "number", { min: "1", max: String(MAX_PLAN_MINUTES), inputmode: "numeric", "aria-label": "预计用时（分钟）" }); estimate.value = original.estimate_min ?? "";

  const parsed = parseRrule(original.rrule);
  const rule = parsed || emptyRule();
  const freq = select(document, parsed ? FREQ_OPTIONS : [["__raw", "保持当前规则"], ...FREQ_OPTIONS], parsed ? rule.freq : "__raw"); freq.setAttribute("aria-label", "重复频率");
  const interval = input(document, "number", { min: "1", max: "365", inputmode: "numeric", "aria-label": "重复间隔" }); interval.value = String(rule.interval || 1);
  const intervalUnit = make(document, "span", UNIT[rule.freq] || "天", "study-schedule-interval-unit");
  const intervalRow = make(document, "div", null, "study-schedule-inline");
  intervalRow.append(make(document, "span", "每"), interval, intervalUnit);
  const weekdays = make(document, "div", null, "study-schedule-weekdays");
  weekdays.setAttribute("role", "group"); weekdays.setAttribute("aria-label", "星期几");
  const selectedDays = new Set(rule.byday);
  for (const day of WEEKDAYS) {
    const button = make(document, "button", WEEKDAY_LABELS[day], "study-schedule-weekday");
    button.dataset.day = day;
    button.setAttribute("aria-label", `周${WEEKDAY_LABELS[day]}`);
    button.addEventListener("click", () => { if (selectedDays.has(day)) selectedDays.delete(day); else selectedDays.add(day); paintRule(); });
    weekdays.append(button);
  }
  const monthday = input(document, "number", { min: "1", max: "31", inputmode: "numeric", "aria-label": "每月几号" }); monthday.value = rule.bymonthday ?? "";
  const end = select(document, END_OPTIONS, rule.end); end.setAttribute("aria-label", "结束方式");
  const count = input(document, "number", { min: "1", max: "1000", inputmode: "numeric", "aria-label": "重复次数" }); count.value = rule.count ?? "";
  const until = input(document, "date", { "aria-label": "结束日期" }); until.value = rule.until || "";
  const fromCompletion = input(document, "checkbox", { "aria-label": "从完成时间顺延" }); fromCompletion.checked = original.repeat_from === "completion";
  const rawNote = make(document, "p", parsed ? "" : `当前规则“${original.rrule}”无法在这里编辑；选择新的频率会替换它。`, "study-schedule-hint");
  rawNote.hidden = Boolean(parsed);

  let scopeRef = original.scope_ref;
  const scopeLabel = make(document, "span", null, "study-schedule-scope");
  const clearScope = make(document, "button", "解除关联", "study-schedule-clear-scope");
  const scopeRow = make(document, "div", null, "study-schedule-scope-row");
  scopeRow.append(make(document, "span", "作用范围", "study-schedule-field-label"), scopeLabel, clearScope);
  const paintScope = () => {
    scopeLabel.textContent = scopeRef ? entityRefLabel(scopeRef, editing && scopeRef === item.scope_ref ? item.scope_label : draft.scope_label) : "未关联";
    clearScope.hidden = !scopeRef || kind.value === "review_block";
  };
  clearScope.addEventListener("click", () => { scopeRef = ""; paintScope(); });

  const status = make(document, "p", null, "study-schedule-dialog-status"); status.setAttribute("role", "status");
  const setStatus = (text, state = "") => { status.textContent = text; status.dataset.state = state; };
  const save = make(document, "button", "保存", "primary"); save.type = "submit";
  const cancel = make(document, "button", "关闭", "study-schedule-close");
  const del = make(document, "button", "删除", "danger study-schedule-delete");
  del.hidden = !editing || !remove;
  // Cancelling keeps the item (reopen restores it); deleting removes it.
  const stop = make(document, "button", editing && isRecurring(item) ? "取消整个系列" : "取消日程", "study-schedule-cancel-item");
  stop.hidden = !editing || !cancelItem || item.status === "cancelled" || (item.status === "completed" && !isRecurring(item));
  const actions = make(document, "div", null, "study-schedule-dialog-actions");
  actions.append(del, stop, cancel, save);

  const timing = make(document, "fieldset", null, "study-schedule-fieldset");
  timing.append(make(document, "legend", "时间"));
  const allDayLabel = make(document, "label", null, "study-schedule-check"); allDayLabel.append(allDay, make(document, "span", "全天"));
  const timeField = field(document, "开始时间", time), durationField = field(document, "时长（分钟）", duration), dueTimeField = field(document, "截止时间", dueTime);
  timing.append(allDayLabel, field(document, "日期", date), timeField, durationField, field(document, "截止日期", dueDate), dueTimeField, field(document, "预计用时（分钟）", estimate));
  const repeat = make(document, "fieldset", null, "study-schedule-fieldset study-schedule-repeat");
  repeat.dataset.helpAction = "schedule-repeat";
  repeat.append(make(document, "legend", "重复"));
  const intervalField = field(document, "间隔", intervalRow), weekdayField = field(document, "星期", weekdays), monthdayField = field(document, "每月几号", monthday);
  const endField = field(document, "结束", end), countField = field(document, "次数", count), untilField = field(document, "结束日期", until);
  const completionLabel = make(document, "label", null, "study-schedule-check"); completionLabel.append(fromCompletion, make(document, "span", "从完成时间顺延"));
  completionLabel.title = "开启后，完成这一次时，下一次从完成当天起按间隔重新计算";
  const seriesHint = make(document, "p", "修改时间或重复规则会作用于整个重复系列；只改这一次请在列表里用“明天”。", "study-schedule-hint");
  seriesHint.hidden = !(editing && isRecurring(item));
  repeat.append(field(document, "频率", freq), rawNote, intervalField, weekdayField, monthdayField, endField, countField, untilField, completionLabel, seriesHint);
  const header = make(document, "header", null, "study-schedule-dialog-header");
  header.append(make(document, "h3", editing ? "编辑日程" : "新建日程"));
  const kindRow = make(document, "div", null, "study-schedule-inline-fields");
  kindRow.append(field(document, "类型", kind), field(document, "优先级", priority));
  form.append(field(document, "标题", title), field(document, "备注", note), kindRow, timing, repeat, scopeRow, status, actions);
  dialog.append(header, form);

  function paintRule() {
    const value = freq.value;
    const repeating = value && value !== "__raw";
    intervalUnit.textContent = UNIT[value] || "天";
    intervalField.hidden = !repeating;
    weekdayField.hidden = value !== "WEEKLY";
    monthdayField.hidden = value !== "MONTHLY";
    endField.hidden = !repeating;
    countField.hidden = !repeating || end.value !== "count";
    untilField.hidden = !repeating || end.value !== "until";
    completionLabel.hidden = !value;
    rawNote.hidden = value !== "__raw";
    for (const button of weekdays.children) button.setAttribute("aria-pressed", String(selectedDays.has(button.dataset.day)));
  }
  const paintTiming = () => {
    // An all-day item may still have a timed deadline, so the deadline time stays.
    time.disabled = duration.disabled = allDay.checked;
    timeField.hidden = durationField.hidden = allDay.checked;
  };
  freq.addEventListener("change", () => {
    const anchor = date.value || today;
    if (freq.value === "WEEKLY" && !selectedDays.size && anchor) selectedDays.add(weekdayCode(anchor));
    if (freq.value === "MONTHLY" && !monthday.value && anchor) monthday.value = String(Number(anchor.slice(8, 10)));
    paintRule();
  });
  end.addEventListener("change", paintRule);
  allDay.addEventListener("change", paintTiming);
  kind.addEventListener("change", paintScope);

  const optionalMinutes = (element, label) => {
    if (element.disabled || !String(element.value).trim()) return null;
    return planMinutes(String(element.value).trim(), label);
  };
  const collect = () => {
    const text = cleanTitle(title.value);
    const whole = allDay.checked || !time.value;
    const day = date.value;
    if (day && !validDate(day)) throw new Error("日期无效");
    const start_at = day ? (whole ? day : `${day}T${time.value}`) : null;
    // A deadline without a time means the end of that day.
    const due_at = dueDate.value ? (dueTime.value ? `${dueDate.value}T${dueTime.value}` : dueDate.value) : null;
    checkDeadline(start_at, due_at);
    let rrule = "";
    if (freq.value === "__raw") rrule = original.rrule;
    else if (freq.value) {
      const every = integerIn(interval.value, 1, 365);
      if (every == null) throw new Error("重复间隔需为 1–365");
      const next = { freq: freq.value, interval: every, byday: [...selectedDays], bymonthday: null, end: end.value, count: null, until: "" };
      if (next.freq === "WEEKLY" && !next.byday.length) throw new Error("每周重复至少选择一天");
      if (next.freq === "MONTHLY") { next.bymonthday = integerIn(monthday.value, 1, 31); if (next.bymonthday == null) throw new Error("每月几号需为 1–31"); }
      if (next.end === "count") { next.count = integerIn(count.value, 1, 1000); if (next.count == null) throw new Error("重复次数需为 1–1000"); }
      if (next.end === "until") {
        if (!validDate(until.value)) throw new Error("请选择结束日期");
        if (day && until.value < day) throw new Error("结束日期不能早于开始日期");
        next.until = until.value;
      }
      rrule = buildRrule(next);
    }
    if (rrule && !day) throw new Error("重复的日程需要开始日期");
    if (kind.value === "review_block" && !scopeRef) throw new Error("复习块需要关联章节或卡片；请从思维导图“安排”或建议复习块创建");
    return {
      title: text, note: note.value, item_kind: kind.value, priority: normalizePriority(priority.value), all_day: whole ? 1 : 0, start_at, due_at,
      duration_min: whole ? null : optionalMinutes(duration, "时长"), estimate_min: optionalMinutes(estimate, "预计用时"), rrule,
      repeat_from: rrule && fromCompletion.checked ? "completion" : "schedule", scope_ref: scopeRef,
    };
  };
  let busy = false, armed = false;
  const run = async (work) => {
    if (busy) return;
    busy = true; save.disabled = del.disabled = stop.disabled = true; setStatus("正在保存…", "pending");
    try { await work(); handle.close(); }
    catch (error) { if (!handle.isClosed()) setStatus(error.message, "error"); }
    finally { busy = false; save.disabled = del.disabled = stop.disabled = false; }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    let fields;
    try { fields = collect(); } catch (error) { setStatus(error.message, "error"); return; }
    const body = editing ? updatePayload(original, fields, { id: item.item_id, expectedUpdatedAt: item.updated_at }) : createPayload(fields);
    if (!body) { handle.close(); return; }
    void run(() => submit(body));
  });
  del.addEventListener("click", () => {
    if (!armed) { armed = true; del.textContent = isRecurring(item) ? "确认删除整个系列" : "确认删除"; return; }
    void run(() => remove(deletePayload(item)));
  });
  stop.addEventListener("click", () => void run(() => cancelItem(cancelPayload(item))));
  cancel.addEventListener("click", () => handle.close());
  const handle = mountDialog(document, dialog, onClose);
  paintRule(); paintTiming(); paintScope();
  title.focus();
  return { element: dialog, close: handle.close };
}

// ---------------------------------------------------------------- mind map dialog
/** Small dialog for the mind map's "安排": pick a date and study/review. */
export function openNodeScheduleDialog({ document, postApi, configId, nodeId, title = "", today = dateKey(new Date()), onDone, onClose }) {
  const dialog = make(document, "section", null, "study-schedule-dialog study-schedule-node-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "安排到日程");
  const header = make(document, "header", null, "study-schedule-dialog-header");
  header.append(make(document, "h3", "安排到日程"), make(document, "p", `导图节点：${title || nodeId}`, "study-schedule-subject"));
  const form = make(document, "form", null, "study-schedule-node-form");
  const date = input(document, "date", { "aria-label": "日期" }); date.value = today;
  const quick = make(document, "div", null, "study-schedule-inline");
  for (const [label, offset] of [["今天", 0], ["明天", 1], ["后天", 2]]) {
    const button = make(document, "button", label, "study-schedule-date-chip");
    button.addEventListener("click", () => { date.value = addDays(today, offset); });
    quick.append(button);
  }
  let kind = "study";
  const kinds = make(document, "div", null, "study-schedule-segmented");
  kinds.setAttribute("role", "radiogroup"); kinds.setAttribute("aria-label", "类型");
  const kindButtons = [["study", "学习"], ["review", "复习"]].map(([value, label]) => {
    const button = make(document, "button", label, "study-schedule-segment");
    button.dataset.kind = value;
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => { kind = value; paint(); });
    kinds.append(button);
    return button;
  });
  const paint = () => { for (const button of kindButtons) button.setAttribute("aria-checked", String(button.dataset.kind === kind)); };
  const status = make(document, "p", null, "study-schedule-dialog-status"); status.setAttribute("role", "status");
  const cancel = make(document, "button", "取消");
  const submit = make(document, "button", "安排", "primary"); submit.type = "submit";
  const actions = make(document, "div", null, "study-schedule-dialog-actions"); actions.append(cancel, submit);
  form.append(field(document, "日期", date), quick, field(document, "类型", kinds), status, actions);
  dialog.append(header, form);
  let busy = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    let body;
    try { body = nodeSchedulePayload({ configId, nodeId, title, date: date.value, kind }); }
    catch (error) { status.textContent = error.message; status.dataset.state = "error"; return; }
    busy = true; submit.disabled = true; status.textContent = "正在保存…"; status.dataset.state = "pending";
    try {
      const result = await postApi(SCHEDULE_PATH, body);
      notifyScheduleChanged(document, { op: "create", item: result?.item || null, source: "study.node-tree" });
      handle.close();
      try { onDone?.({ item: result?.item || null, date: body.start_at, kind, body }); } catch { /* ignore observer errors */ }
    } catch (error) {
      if (!handle.isClosed()) { status.textContent = `保存失败：${error.message}`; status.dataset.state = "error"; }
    } finally { busy = false; submit.disabled = false; }
  });
  cancel.addEventListener("click", () => handle.close());
  const handle = mountDialog(document, dialog, onClose);
  paint();
  date.focus();
  return { element: dialog, close: handle.close };
}

// ---------------------------------------------------------------- panel
const readViewState = (window, key) => { try { return JSON.parse(window.localStorage.getItem(key) || "{}") || {}; } catch { return {}; } };

export async function renderSchedulePanel(panel, { api, postApi, presentationMode = "full", instanceId, transferBus, pluginId = "study.schedule", now = () => new Date() } = {}) {
  const document = panel.ownerDocument, window = document.defaultView;
  let mode = presentationMode === "compact" ? "compact" : "full";
  panel.classList.add("study-schedule-panel", `study-schedule-${mode}`);
  const paneId = instanceId || panel.closest?.("[data-instance-id]")?.dataset.instanceId || "default";
  const storageKey = `study.schedule.view:${paneId}`;
  const saved = readViewState(window, storageKey);
  let tab = saved.tab === "week" ? "week" : "today";
  let optionsOpen = Boolean(saved.options);
  let calendarMode = Boolean(saved.calendar), calendar = null, calendarDraft = null, calendarScroll = 8 * 60;
  let calendarStep = [5, 15, 30].includes(saved.step) ? saved.step : 15;
  const saveState = () => { try { window.localStorage.setItem(storageKey, JSON.stringify({ tab, options: optionsOpen, calendar: calendarMode, step: calendarStep })); } catch { /* storage is optional */ } };
  const today = () => dateKey(now());
  let currentDay = today();
  let weekStart = weekStartOf(currentDay);
  const source = `study.schedule#${paneId}`;
  const transferId = `${pluginId}::${paneId}`;
  let calendarTarget = null, unregisterTransfer = null, placingKey = "";
  const offerTask = (event, item) => {
    if (!transferBus) return;
    const envelope = createTransferEnvelope("workbench.row/ref", { name: "study_schedule_item", row: { id: item.item_id, occurrence_key: item.occurrence_key || "" } });
    beginTransferDrag(event, { payload: serializeTransfer(envelope), type: envelope.type, label: item.title || "日程任务" });
  };

  // Quick create
  const create = make(document, "section", null, "study-schedule-create");
  create.dataset.helpPage = "create";
  const quick = make(document, "form", null, "study-schedule-quick");
  quick.dataset.helpAction = "schedule-quick-create";
  const title = input(document, "text", { maxlength: "200", "aria-label": "日程标题" }); title.placeholder = "添加日程，回车保存";
  title.className = "study-schedule-quick-title";
  const add = make(document, "button", "添加", "primary study-schedule-add"); add.type = "submit";
  const more = make(document, "button", "选项", "study-schedule-more");
  const options = make(document, "div", null, "study-schedule-quick-options");
  const quickDate = input(document, "date", { "aria-label": "日期" }); quickDate.value = currentDay;
  const quickTime = input(document, "time", { "aria-label": "时间（可选）" });
  const quickDuration = input(document, "number", { min: "1", max: String(MAX_PLAN_MINUTES), inputmode: "numeric", "aria-label": "时长（分钟，可选）" }); quickDuration.placeholder = "分钟";
  const quickRepeat = select(document, QUICK_REPEATS, "none"); quickRepeat.setAttribute("aria-label", "重复");
  quickRepeat.dataset.helpAction = "schedule-repeat";
  const quickPriority = select(document, PRIORITIES, 0); quickPriority.setAttribute("aria-label", "优先级");
  options.append(field(document, "日期", quickDate), field(document, "时间", quickTime), field(document, "时长", quickDuration), field(document, "重复", quickRepeat), field(document, "优先级", quickPriority));
  const quickRow = make(document, "div", null, "study-schedule-quick-row");
  quickRow.append(title, more, add);
  quick.append(quickRow, options);
  create.append(quick);

  // Tabs
  const tabs = make(document, "div", null, "study-schedule-tabs");
  tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "日程视图");
  const todayTab = make(document, "button", "今天", "study-schedule-tab");
  const weekTab = make(document, "button", "本周", "study-schedule-tab");
  for (const [button, name] of [[todayTab, "today"], [weekTab, "week"]]) { button.setAttribute("role", "tab"); button.dataset.tab = name; tabs.append(button); }
  const calendarToggle = make(document, "button", "时间网格", "study-schedule-calendar-toggle");
  calendarToggle.setAttribute("aria-pressed", String(calendarMode));
  const calendarTools = make(document, "div", null, "study-schedule-calendar-tools");
  const stepSelect = select(document, [[5,"5 分钟"],[15,"15 分钟"],[30,"30 分钟"]], calendarStep);
  stepSelect.setAttribute("aria-label", "时间吸附");
  const stepField = field(document, "吸附", stepSelect); stepField.hidden = !calendarMode;
  calendarTools.append(calendarToggle, stepField);
  const todayPage = make(document, "section", null, "study-schedule-page study-schedule-today");
  todayPage.dataset.helpPage = "today"; todayPage.setAttribute("role", "tabpanel"); todayPage.setAttribute("aria-label", "今天");
  const weekPage = make(document, "section", null, "study-schedule-page study-schedule-week");
  weekPage.dataset.helpPage = "week"; weekPage.setAttribute("role", "tabpanel"); weekPage.setAttribute("aria-label", "本周");
  const statusBar = make(document, "div", null, "study-schedule-status");
  statusBar.setAttribute("role", "status");
  panel.replaceChildren(create, tabs, calendarTools, todayPage, weekPage, statusBar);

  let data = { today: null, week: null }, calendarData = { today: null, week: null };
  const quiet = (promise) => { promise?.catch?.(() => {}); };
  let loadToken = 0, busy = false, disposed = false, statusTimer = null, editor = null, expanded = "";
  const setStatus = (text = "", state = "", undo = null) => {
    if (disposed) return;
    if (statusTimer) { window.clearTimeout(statusTimer); statusTimer = null; }
    statusBar.replaceChildren();
    statusBar.dataset.state = state;
    if (!text) return;
    statusBar.append(make(document, "span", text, "study-schedule-status-text"));
    if (undo) {
      const button = make(document, "button", "撤销", "study-schedule-undo");
      button.addEventListener("click", () => { setStatus(); quiet(mutate(undo, "已撤销")); });
      statusBar.append(button);
    }
    if (state === "success") statusTimer = window.setTimeout(() => setStatus(), undo ? 8000 : 4000);
  };

  const rangeFor = (name) => name === "week" ? [weekStart, addDays(weekStart, 6)] : [currentDay, currentDay];
  const load = async (name = tab) => {
    const token = ++loadToken;
    const [from, to] = rangeFor(name);
    try {
      const payload = await api(`${SCHEDULE_PATH}?from=${from}&to=${to}`);
      // A plan lasts at most MAX_PLAN_MINUTES (seven days): include as many
      // earlier dates for blocks still running into the range, without adding
      // old rows to the ordinary task lists. The server ignores the view hint.
      const reach = Math.ceil(MAX_PLAN_MINUTES / 1440);
      const calendarPayload = calendarMode ? await api(`${SCHEDULE_PATH}?from=${addDays(from, -reach)}&to=${to}&calendar=1`) : null;
      if (disposed || token !== loadToken) return;
      data[name] = payload || {};
      calendarData[name] = calendarPayload;
      remember(data[name]);
      paint();
    } catch (error) {
      if (!disposed && token === loadToken) setStatus(`读取日程失败：${error.message}`, "error");
    }
  };
  // Names items for timer chips and resolves scope titles the server omitted.
  const remember = (payload) => {
    const all = [...(payload.occurrences || []), ...(payload.overdue || []), ...(payload.review_blocks || [])];
    for (const item of all) {
      if (item.item_id && item.title) rememberEntityLabel(scheduleItemRef(item.item_id), item.title);
      if (item.scope_ref && item.scope_label) rememberEntityLabel(item.scope_ref, item.scope_label);
    }
    const missing = all.filter((item) => item.scope_ref && !item.scope_label).map((item) => item.scope_ref);
    if (missing.length) void resolveEntityLabels(api, missing).then(() => { if (!disposed) paint(); });
  };
  const mutate = async (body, success, undoFor = null) => {
    if (disposed) throw new Error("日程窗格已关闭");
    if (busy) throw new Error("正在处理上一个操作，请稍候");
    busy = true;
    setStatus("正在保存…", "pending");
    try {
      const result = await postApi(SCHEDULE_PATH, body);
      if (disposed) return result;
      // Other schedule panes refresh; this pane reloads below.
      notifyScheduleChanged(document, { op: body.op, item: result?.item || null, source });
      setStatus(success, "success", undoFor ? undoFor(result) : null);
      busy = false;
      await load();
      return result;
    } catch (error) {
      if (error?.status === 409) {
        // Never overwrite: drop the stale editor and show the current data.
        editor?.close();
        setStatus(CONFLICT_MESSAGE, "error");
        busy = false;
        void load();
      } else setStatus(`保存失败：${error.message}`, "error");
      throw error;
    } finally { busy = false; }
  };

  const startPomodoro = async (item) => {
    if (busy) return;
    busy = true;
    try {
      let planned = null;
      try {
        // Same state read as the pomodoro panel: never replace an active timer.
        const state = await api("/api/study/time?kind=pomodoro");
        if (state?.current) { setStatus("已有进行中的番茄钟，请先完成或放弃", "error"); return; }
        planned = state?.preferences?.planned_seconds;
      } catch { /* the start request reports real problems */ }
      await postApi("/api/study/time", schedulePomodoroPayload(item, planned));
      notifyTimeChanged(document, "pomodoro");
      setStatus(`已开始番茄钟：${item.title}`, "success");
    } catch (error) { setStatus(`开始番茄钟失败：${error.message}`, "error"); }
    finally { busy = false; }
  };

  const openEditor = (item = null, draft = {}, { onSaved = null, onClosed = null } = {}) => {
    editor?.close();
    editor = openScheduleEditor({
      document, item, draft, today: currentDay,
      submit: async (body) => { await mutate(body, item ? "已保存" : `已添加：${body.title}`); onSaved?.(); },
      remove: async (body) => { await mutate(body, "已删除"); },
      cancelItem: async (body) => { await mutate(body, "已取消日程", () => ({ op: "reopen", id: body.id })); },
      onClose: () => { editor = null; onClosed?.(); },
    });
    return editor;
  };

  const actionButton = (text, label, handler, className = "") => {
    const button = make(document, "button", text, `study-schedule-action ${className}`.trim());
    button.setAttribute("aria-label", label);
    button.title = label;
    button.addEventListener("click", (event) => { event.stopPropagation(); handler(button); });
    return button;
  };
  const metaLine = (item, { block = false } = {}) => {
    const meta = make(document, "div", null, "study-schedule-meta");
    const push = (text, className) => { if (text) meta.append(make(document, "span", text, className)); };
    if (STATUS_LABELS[item.status]) push(STATUS_LABELS[item.status], "study-schedule-state");
    if (item.moved) push("已改期", "study-schedule-moved");
    if (item.priority && PRIORITY_CLASS[normalizePriority(item.priority)]) push(`${PRIORITIES.find(([value]) => value === normalizePriority(item.priority))[1]}优先`, `study-schedule-priority is-${PRIORITY_CLASS[normalizePriority(item.priority)]}`);
    if (block) push(`到期 ${Math.max(0, Number(item.due_cards) || 0)} 张 · 约 ${Math.max(0, Number(item.est_min) || 0)} 分钟`, "study-schedule-due");
    push(describeRrule(item.rrule) && `重复：${describeRrule(item.rrule)}`, "study-schedule-repeat-label");
    if (item.scope_ref) push(entityRefLabel(item.scope_ref, item.scope_label), "study-schedule-scope");
    if (Number(item.focus_seconds) > 0) push(`专注 ${formatDuration(item.focus_seconds)}`, "study-schedule-focus");
    return meta;
  };
  const row = (item, { overdue = false, block = false } = {}) => {
    const element = make(document, "li", null, "study-schedule-item");
    element.dataset.itemId = item.item_id || "";
    element.dataset.occurrenceKey = item.occurrence_key || "";
    if (item.scope_ref) element.dataset.scopeRef = item.scope_ref;
    const timing = timingState(item, now());
    element.classList.toggle("is-overdue", overdue);
    element.classList.toggle("is-upcoming", timing === "upcoming");
    element.classList.toggle("is-active", timing === "active");
    element.classList.toggle("is-done", Boolean(isDone(item)));
    element.classList.toggle("is-review-block", block || item.item_kind === "review_block");
    const key = occKey(item);
    element.classList.toggle("is-expanded", expanded === key);
    if (timing) element.append(make(document, "span", timing === "active" ? "进行中" : "即将开始", "study-schedule-badge"));
    const body = make(document, "div", null, "study-schedule-item-body");
    const heading = make(document, "div", null, "study-schedule-item-heading");
    heading.append(make(document, "span", whenLabel(item, { withDate: overdue }), "study-schedule-when"), make(document, "strong", item.title || scopeName(item), "study-schedule-title"));
    body.append(heading, metaLine(item, { block }));
    if (item.note) body.append(make(document, "p", item.note, "study-schedule-note"));
    body.addEventListener("click", () => { expanded = expanded === key ? "" : key; element.classList.toggle("is-expanded", expanded === key); });
    const actions = make(document, "div", null, "study-schedule-actions");
    const check = actionButton(isDone(item) ? "↺" : "✓", isDone(item) ? `撤销：${item.title}` : `完成：${item.title}`, () => {
      if (isDone(item)) quiet(mutate(reopenPayload(item), "已恢复为待办"));
      else quiet(mutate(completePayload(item), "已完成", () => reopenPayload(item)));
    }, "study-schedule-check-button");
    check.setAttribute("aria-pressed", String(Boolean(isDone(item))));
    if (!isDone(item)) {
      if (isRecurring(item)) actions.append(actionButton("跳过", `跳过这一次：${item.title}`, () => quiet(mutate(skipPayload(item), "已跳过这一次", () => reopenPayload(item)))));
      actions.append(actionButton("明天", `改到明天：${item.title}`, () => {
        const body = tomorrowPayload(item, currentDay);
        quiet(mutate(body, "已改到明天", (result) => moveBackPayload(item, body, result)));
      }));
      const pomodoro = actionButton("番茄钟", `开始番茄钟：${item.title}`, () => void startPomodoro(item));
      pomodoro.dataset.helpAction = "schedule-pomodoro";
      actions.append(pomodoro);
    }
    actions.append(actionButton("编辑", `编辑：${item.title}`, () => openEditor(item)));
    let armed = null;
    actions.append(actionButton("删除", `删除：${item.title}`, (button) => {
      if (!armed) {
        button.textContent = isRecurring(item) ? "删除系列？" : "确认删除";
        armed = window.setTimeout(() => { armed = null; button.textContent = "删除"; }, 4000);
        return;
      }
      window.clearTimeout(armed); armed = null;
      quiet(mutate(deletePayload(item), "已删除"));
    }, "danger-text"));
    element.append(check, body, actions);
    return element;
  };
  const group = (name, heading, items, render, empty = "") => {
    const section = make(document, "section", null, `study-schedule-group is-${name}`);
    const count = items.length ? ` ${items.length}` : "";
    section.append(make(document, "h4", `${heading}${count}`));
    if (!items.length) { section.append(make(document, "p", empty, "study-schedule-empty")); return section; }
    const list = make(document, "ul", null, "study-schedule-list");
    for (const item of items) list.append(render(item));
    section.append(list);
    return section;
  };

  const mountCalendar = (target, days, items) => {
    const scroll = calendarScroll;
    calendarTarget = null;
    calendar?.dispose(); calendar = null;
    target.querySelectorAll('.study-schedule-calendar-host').forEach(node => node.remove());
    const holder = make(document, "section", null, "study-schedule-calendar-host");
    holder.dataset.helpPage = "calendar";
    holder.append(make(document, "p", `拖把手移动，上下边缘调整时长；按 ${calendarStep} 分钟吸附。方向键预览，回车保存，Escape取消。`));
    const unplanned = items.filter(item => item.status === "needs_action" && !isRecurring(item) && (isAllDay(item) || !item.duration_min));
    if (!unplanned.some(item => occKey(item) === placingKey)) placingKey = "";
    holder.classList.toggle("is-placing", Boolean(placingKey));
    if (unplanned.length) {
      const pool = make(document, "div", null, "study-schedule-calendar-pool");
      pool.append(make(document, "span", "待安排 · 点选后点时间栏，或拖入"));
      for (const item of unplanned) {
        const key = occKey(item);
        const chip = make(document, "button", item.title || "未命名任务"); chip.type = "button";
        chip.draggable = Boolean(transferBus);
        chip.title = "点选后点时间栏安排；电脑上也可直接拖入时间栏";
        chip.setAttribute("aria-pressed", String(placingKey === key));
        chip.addEventListener("dragstart", e => offerTask(e, item));
        chip.addEventListener("click", () => {
          placingKey = placingKey === key ? "" : key;
          setStatus(placingKey ? `已选中「${item.title || "未命名任务"}」，点时间栏放置；再点一次取消` : "已取消选择");
          paint();
        });
        pool.append(chip);
      }
      holder.append(pool);
    }
    if (calendarDraft) {
      const draft = calendarDraft;
      const notice = make(document, "div", null, "study-schedule-calendar-draft");
      notice.append(make(document, "p", `未保存草稿：${draft.title}，${draft.start} 至 ${draft.end}`));
      const retry = make(document, "button", "将草稿应用到最新版本");
      retry.addEventListener("click", () => {
        const latest = items.find(v => v.item_id === draft.item.item_id && v.occurrence_key === draft.item.occurrence_key);
        if (!latest) { setStatus("任务已移出当前范围，请通过列表重新打开", "error"); return; }
        quiet(saveCalendar({ ...draft, item: latest }));
      });
      const discard = make(document, "button", "放弃草稿");
      discard.addEventListener("click", () => { calendarDraft = null; paint(); });
      notice.append(retry, discard); holder.append(notice);
    }
    target.prepend(holder);
    calendar = createCalendar(holder, { days, events: calendarEvents(items), onChange: saveCalendar, step: calendarStep,
      onDragPosition: transferBus ? position => { calendarTarget = position; } : null,
      onSlotTap: position => {
        const item = placingKey && unplanned.find(v => occKey(v) === placingKey);
        if (!item) return;
        placingKey = "";
        let draft;
        try { draft = placementDraft(item, position); } catch (error) { setStatus(error.message, "error"); paint(); return; }
        quiet(saveCalendar(draft));
      } });
    calendar.scrollTop = scroll;
    calendar.scrollToDay(currentDay);
  };
  const saveCalendar = async draft => {
    const body = calendarUpdatePayload(draft);
    if (draft.convertTimed) body.all_day = 0;
    if (busy || disposed) throw new Error("日程正在处理操作或已关闭");
    busy = true;
    try {
      await postApi(SCHEDULE_PATH, body);
      calendarDraft = null;
      notifyScheduleChanged(document, { op: "update", source });
      busy = false;
      await load();
      setStatus("已保存安排时间，截止时间保持原值", "success");
    } catch (error) {
      calendarDraft = { ...draft };
      busy = false;
      await load();
      setStatus(error?.status === 409 ? "任务已更新，调整草稿已保留，请核对后再应用" : `保存失败，草稿已保留：${error.message}`, "error");
      throw error;
    } finally { busy = false; }
  };
  unregisterTransfer = transferBus?.register(transferId, {
    offers: [{ type: "workbench.row/ref" }], accepts: [{ type: "workbench.row/ref" }],
  }, {
    "workbench.row/ref": async payload => {
      const position = calendarTarget; calendarTarget = null;
      try {
        if (!calendarMode || !position) throw new Error("请将日程任务拖入具体时间栏");
        if (payload?.name !== "study_schedule_item") throw new Error("日程只接收日程任务引用");
        const items = (calendarData[tab] || data[tab])?.occurrences || [];
        const item = items.find(v => v.item_id === payload.row?.id && (payload.row.occurrence_key == null || (v.occurrence_key || "") === payload.row.occurrence_key));
        await saveCalendar(placementDraft(item, position));
      } catch (error) { setStatus(error.message, "error"); throw error; }
    },
  });

  const paintToday = () => {
    const view = buildTodayView(data.today || {});
    const sections = [];
    if (view.overdue.length) sections.push(group("overdue", "逾期", view.overdue, (item) => row(item, { overdue: true })));
    sections.push(group("today", "今天", view.items, (item) => row(item), "今天还没有安排，在上方添加一项。"));
    if (view.blocks.length) {
      const blocks = group("blocks", "复习块", view.blocks, (item) => row(item, { block: true }));
      blocks.dataset.helpAction = "schedule-review-block";
      sections.push(blocks);
    }
    todayPage.replaceChildren(...sections);
    if (calendarMode) mountCalendar(todayPage, [currentDay], calendarData.today?.occurrences || data.today?.occurrences || []);
  };
  const weekNav = make(document, "div", null, "study-schedule-week-nav");
  const prevWeek = make(document, "button", "‹", "study-schedule-nav"); prevWeek.setAttribute("aria-label", "上一周");
  const nextWeek = make(document, "button", "›", "study-schedule-nav"); nextWeek.setAttribute("aria-label", "下一周");
  const rangeButton = make(document, "button", "", "study-schedule-range"); rangeButton.setAttribute("aria-label", "选择日期以切换周");
  const jump = input(document, "date", { "aria-label": "跳到日期所在周" }); jump.className = "study-schedule-jump";
  const thisWeek = make(document, "button", "回到本周", "study-schedule-this-week");
  weekNav.append(prevWeek, rangeButton, nextWeek, jump, thisWeek);
  const weekGrid = make(document, "div", null, "study-schedule-week-grid");
  weekPage.append(weekNav, weekGrid);
  const DAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const paintWeek = () => {
    rangeButton.textContent = `${shortDate(weekStart)} – ${shortDate(addDays(weekStart, 6))}`;
    jump.value = weekStart;
    thisWeek.disabled = weekStart === weekStartOf(currentDay);
    const days = buildWeekView(data.week || {}, weekStart, currentDay);
    weekGrid.replaceChildren(...days.map((day, index) => {
      const column = make(document, "section", null, "study-schedule-day");
      column.dataset.date = day.date;
      column.classList.toggle("is-today", day.date === currentDay);
      column.append(make(document, "h4", `${DAY_NAMES[index]} ${shortDate(day.date)}`));
      const list = make(document, "ul", null, "study-schedule-day-list");
      for (const item of day.items) {
        const entry = make(document, "li");
        const button = make(document, "button", null, "study-schedule-week-item");
        button.dataset.itemId = item.item_id || "";
        button.dataset.occurrenceKey = item.occurrence_key || "";
        button.classList.toggle("is-done", Boolean(isDone(item)));
        button.classList.toggle("is-review-block", item.item_kind === "review_block");
        const timing = timingState(item, now());
        button.classList.toggle("is-upcoming", timing === "upcoming");
        button.classList.toggle("is-active", timing === "active");
        const time = isAllDay(item) ? "" : timePart(item.start_at);
        if (time) button.append(make(document, "span", time, "study-schedule-when"));
        button.append(make(document, "span", item.title || scopeName(item), "study-schedule-title"));
        button.setAttribute("aria-label", `${DAY_NAMES[index]} ${time || "全天"} ${item.title || ""}，点击编辑`);
        button.addEventListener("click", () => openEditor(item));
        entry.append(button); list.append(entry);
      }
      if (!day.items.length) list.append(make(document, "li", "—", "study-schedule-empty"));
      column.append(list);
      return column;
    }));
    if (calendarMode) mountCalendar(weekPage, days.map(day => day.date), calendarData.week?.occurrences || data.week?.occurrences || []);
  };
  const setWeek = (key) => {
    if (calendar) calendarScroll = calendar.scrollTop;
    weekStart = weekStartOf(key); data.week = null; calendarData.week = null;
    paintWeek(); void load("week");
  };
  prevWeek.addEventListener("click", () => setWeek(addDays(weekStart, -7)));
  nextWeek.addEventListener("click", () => setWeek(addDays(weekStart, 7)));
  thisWeek.addEventListener("click", () => setWeek(currentDay));
  jump.addEventListener("change", () => { if (validDate(jump.value)) setWeek(jump.value); });
  rangeButton.addEventListener("click", () => { try { jump.showPicker?.(); } catch { /* not supported */ } jump.focus(); });

  const paintTabs = () => {
    for (const button of [todayTab, weekTab]) {
      const active = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(active));
      button.classList.toggle("active", active);
      button.tabIndex = active ? 0 : -1;
    }
    todayPage.hidden = tab !== "today";
    weekPage.hidden = tab !== "week";
  };
  const paint = () => {
    if (disposed) return;
    if (calendar) calendarScroll = calendar.scrollTop;
    const interruptedDraft = calendar?.getDraft();
    if (interruptedDraft) calendarDraft = interruptedDraft;
    if (!calendarMode) { calendar?.dispose(); calendar = null; }
    weekPage.querySelectorAll('.study-schedule-calendar-host').forEach(node => node.remove());
    paintTabs(); if (tab === "today") paintToday(); else paintWeek();
  };
  calendarToggle.addEventListener("click", () => {
    calendarMode = !calendarMode; calendarToggle.setAttribute("aria-pressed", String(calendarMode)); stepField.hidden = !calendarMode; saveState(); paint();
    if (calendarMode) void load();
  });
  stepSelect.addEventListener("change", () => { calendarStep = Number(stepSelect.value); saveState(); paint(); });
  const switchTab = (name) => { if (tab === name) return; tab = name; saveState(); paint(); void load(); };
  todayTab.addEventListener("click", () => switchTab("today"));
  weekTab.addEventListener("click", () => switchTab("week"));
  tabs.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    switchTab(tab === "today" ? "week" : "today");
    (tab === "today" ? todayTab : weekTab).focus();
  });

  const paintOptions = () => {
    more.hidden = mode !== "compact";
    more.setAttribute("aria-expanded", String(optionsOpen));
    options.hidden = mode === "compact" && !optionsOpen;
  };
  more.addEventListener("click", () => { optionsOpen = !optionsOpen; saveState(); paintOptions(); });
  const resetQuick = () => { title.value = ""; quickTime.value = ""; quickDuration.value = ""; quickRepeat.value = "none"; quickPriority.value = "0"; };
  const quickDraft = () => {
    const day = quickDate.value, time = day ? quickTime.value : "";
    return { title: title.value.trim(), priority: Number(quickPriority.value), all_day: time ? 0 : 1, start_at: day ? (time ? `${day}T${time}` : day) : null,
      duration_min: time && integerIn(quickDuration.value, 1, MAX_PLAN_MINUTES) || null, rrule: day ? `FREQ=WEEKLY;BYDAY=${weekdayCode(day)}` : "" };
  };
  // "自定义…" opens the full editor with the quick fields; the picker returns
  // to "不重复" whether the item was saved or the editor was cancelled.
  const openCustom = () => openEditor(null, quickDraft(), { onSaved: resetQuick, onClosed: () => { quickRepeat.value = "none"; } });
  quickRepeat.addEventListener("change", () => { if (quickRepeat.value === "custom") openCustom(); });
  quick.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (quickRepeat.value === "custom") { openCustom(); return; }
    let body;
    try { body = quickCreatePayload({ title: title.value, date: quickDate.value, time: quickTime.value, duration: quickDuration.value, repeat: quickRepeat.value, priority: quickPriority.value }); }
    catch (error) { setStatus(error.message, "error"); title.focus(); return; }
    try { await mutate(body, `已添加：${body.title}`); resetQuick(); title.focus(); }
    catch { /* reported in the status line */ }
  });

  const onScheduleChanged = (event) => { if (event.detail?.source !== source) void load(); };
  const onTimeChanged = () => { void load(); };
  const onVisibility = () => { if (document.visibilityState === "visible") void load(); };
  document.addEventListener(SCHEDULE_CHANGED_EVENT, onScheduleChanged);
  document.addEventListener(TIME_CHANGED_EVENT, onTimeChanged);
  document.addEventListener("visibilitychange", onVisibility);
  // Minute tick: repaint upcoming/active highlights; reload after midnight.
  const tick = window.setInterval(() => {
    if (disposed) return;
    const day = today();
    if (day !== currentDay) {
      const followWeek = weekStart === weekStartOf(currentDay);
      currentDay = day;
      if (quickDate.value < day) quickDate.value = day;
      if (followWeek) weekStart = weekStartOf(day);
      void load();
    } else if (!calendar?.isBusy()) paint();
  }, 60000);

  panel.refreshContext = () => load();
  panel.refresh = () => load();
  panel.updatePresentation = (next) => {
    panel.classList.remove(`study-schedule-${mode}`);
    mode = next?.presentationMode === "compact" ? "compact" : "full";
    panel.classList.add(`study-schedule-${mode}`);
    if (mode === "compact") calendar?.scrollToDay(currentDay);
    paintOptions();
  };
  panel.dispose = () => {
    disposed = true;
    unregisterTransfer?.(); calendarTarget = null;
    calendar?.dispose(); calendar = null;
    window.clearInterval(tick);
    if (statusTimer) window.clearTimeout(statusTimer);
    document.removeEventListener(SCHEDULE_CHANGED_EVENT, onScheduleChanged);
    document.removeEventListener(TIME_CHANGED_EVENT, onTimeChanged);
    document.removeEventListener("visibilitychange", onVisibility);
    editor?.close();
  };
  paintOptions();
  paint();
  await load();
}
