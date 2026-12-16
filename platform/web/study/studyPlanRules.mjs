// Plan rules of study.tasks, mirrored from plugins/official/tasks/backend/tasks_plan.py so the
// editors can explain a rejection before sending. The server still decides; both copies
// are measured against tests/fixtures/plan-rules.json (ADR 0010).
export const MAX_PLAN_MINUTES = 7 * 24 * 60;
export const PLAN_FIELDS = Object.freeze(["start_at", "due_at", "duration_min"]);
const MOMENT = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** Minutes since the epoch for a local 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'; [minutes, allDay]. */
function local(value) {
  if (value === null || value === undefined || value === "") return null;
  const match = MOMENT.exec(String(value));
  if (!match) throw new Error("时间使用本地 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM");
  const [, y, m, d, h = "0", mi = "0"] = match;
  const at = new Date(Date.UTC(+y, +m - 1, +d, +h, +mi));
  if (at.getUTCMonth() !== +m - 1 || at.getUTCDate() !== +d || +h > 23 || +mi > 59) throw new Error("无效本地日期时间");
  return [at.getTime() / 60000, match[4] === undefined];
}

export function planMinutes(value, label = "时长") {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "string" ? Number(value.trim()) : value;
  if (!Number.isInteger(number) || number < 1 || number > MAX_PLAN_MINUTES) {
    throw new Error(`${label}须为 1–${MAX_PLAN_MINUTES} 分钟（最长七天）或留空`);
  }
  return number;
}

export function checkDeadline(startAt, dueAt) {
  const start = local(startAt), due = local(dueAt);
  if (!start || !due) return;
  const deadline = due[1] ? due[0] + 1440 : due[0];
  if (deadline <= start[0]) throw new Error("截止时间必须晚于开始时间");
}

/** The rules on a row as stored, when the write sets start_at, due_at or duration_min. */
export function checkPlan(row, changed = null) {
  if (changed && !PLAN_FIELDS.some(field => [...changed].includes(field))) return;
  planMinutes(row.duration_min);
  checkDeadline(row.start_at, row.due_at);
}
