"""Helpers shared by the study.tasks functions. Everything goes through the host's Context."""
from __future__ import annotations

import math
from datetime import datetime, timedelta

import tasks_plan as plan_rules
import tasks_rrule as rr

STATUSES = ("needs_action", "in_progress", "completed", "cancelled")
EDITABLE = {"title", "note", "item_kind", "importance", "priority", "category_id", "all_day",
            "start_at", "duration_min", "plan_end", "due_at", "rrule", "repeat_from", "scope_ref"}
SCOPE_KINDS = ("knowledge.node", "knowledge.card", "tree.node", "mindmap.node")


class Conflict(ValueError):
    """The row changed or moved since the caller looked at it."""


def stamp(ctx) -> str:
    return ctx.now.strftime("%Y-%m-%d %H:%M:%S")


def text(value, limit=200, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError("文本为空、类型错误或超出长度限制")
    return value.strip() if required else value


def moment(value):
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) not in (10, 16):
        raise ValueError("时间使用本地YYYY-MM-DD或YYYY-MM-DDTHH:MM")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        raise ValueError("无效本地日期时间") from None
    if parsed.tzinfo is not None or parsed.isoformat(timespec="minutes")[:len(value)] != value:
        raise ValueError("无效本地日期时间")
    return parsed


def get(ctx, task_id):
    row = ctx.table("tasks").get(task_id)
    if row is None:
        raise LookupError("任务不存在或已删除")
    return row


def save(ctx, item, changes):
    """Write the changed fields; the host stamps updated_at."""
    if all(item.get(key) == value for key, value in changes.items()):
        return item
    return ctx.table("tasks").update(item["id"], changes)


def touch(ctx, item):
    return ctx.table("tasks").update(item["id"], {})


def subtree(ctx, task_id):
    return [row["id"] for row in ctx.sql(
        "WITH RECURSIVE nodes(id) AS (SELECT ? UNION SELECT t.{tasks.id} FROM {tasks} t JOIN nodes n ON t.{tasks.parent_id}=n.id) "
        "SELECT id FROM nodes", (task_id,))]


def active_category(ctx, category_id):
    row = ctx.table("categories").get(category_id)
    if row is None or row["status"] != "active":
        raise ValueError("类别不存在或已归档")


def validate(ctx, changes, original=None):
    """The checks the old task service made before a write, on the row as it will be stored."""
    if set(changes) - EDITABLE:
        raise ValueError("不支持的任务字段：" + ",".join(sorted(set(changes) - EDITABLE)))
    result = dict(changes)
    if "title" in result:
        result["title"] = text(result["title"], 200, True)
    if "note" in result:
        result["note"] = text(result["note"] or "", 4000)
    for axis in ("importance", "priority"):
        if axis in result and (type(result[axis]) not in (int, float) or not math.isfinite(result[axis]) or not 0 <= result[axis] <= 1):
            raise ValueError("重要性和优先级必须在0到1之间")
    if "duration_min" in result:
        plan_rules.minutes(result["duration_min"], "预计用时")
    for name in ("start_at", "plan_end", "due_at"):
        if name in result:
            moment(result[name])
            result[name] = result[name] or None
    if "all_day" in result:
        if type(result["all_day"]) not in (int, bool) or result["all_day"] not in (0, 1):
            raise ValueError("全天标记必须为0或1")
        result["all_day"] = int(result["all_day"])
    if "item_kind" in result and result["item_kind"] not in ("task", "review_block"):
        raise ValueError("无效任务类型")
    if "repeat_from" in result and result["repeat_from"] not in ("schedule", "completion"):
        raise ValueError("无效重复基准")
    if "rrule" in result:
        rule = rr.parse(result["rrule"] or "")
        result["rrule"] = rule.text() if rule else ""
    if "scope_ref" in result:
        result["scope_ref"] = result["scope_ref"] or ""
    if result.get("category_id") is not None:
        active_category(ctx, result["category_id"])
    merged = {**(original or {}), **result}
    if merged.get("rrule") and not merged.get("start_at"):
        raise ValueError("重复任务需要开始日期")
    if merged.get("scope_ref") and merged["scope_ref"].partition(":")[0] not in SCOPE_KINDS:
        raise ValueError("无效资料范围")
    if merged.get("item_kind") == "review_block" and not merged.get("scope_ref"):
        raise ValueError("复习任务必须关联资料范围")
    if "start_at" in result and result["start_at"]:
        result["all_day"] = int("T" not in result["start_at"])
    # Both columns present expresses a resize from the start, even with the end unchanged.
    if "start_at" in result and "plan_end" in result and result["plan_end"] and "duration_min" not in result:
        if not result["start_at"] or "T" not in result["start_at"]:
            raise ValueError("调整结束需要定时开始")
        result["duration_min"] = round((moment(result["plan_end"]) - moment(result["start_at"])).total_seconds() / 60)
        if not 1 <= result["duration_min"] <= plan_rules.MAX_MINUTES:
            raise ValueError("结束必须晚于开始且不超过七天")
    plan_rules.check_plan({**(original or {}), **result}, result)
    return result


def blocked(ctx, task_id):
    rows = ctx.sql("SELECT t.{tasks.status} AS status, t.{tasks.completed_at} AS completed_at, d.{dependencies.lag_min} AS lag "
                   "FROM {dependencies} d JOIN {tasks} t ON t.{tasks.id}=d.{dependencies.predecessor_id} "
                   "WHERE d.{dependencies.successor_id}=?", (task_id,))
    for row in rows:
        if row["status"] != "completed" or not row["completed_at"]:
            return True
        if datetime.fromisoformat(row["completed_at"]) + timedelta(minutes=row["lag"] or 0) > ctx.now:
            return True
    return False


def present(ctx, item):
    result = {**item, "item_id": item["id"], "recurring": bool(item.get("rrule"))}
    result["tags"] = ctx.sql(
        "SELECT d.{tags.id} AS id, d.{tags.name} AS name, d.{tags.color} AS color, d.{tags.status} AS status, "
        "d.{tags.sort_order} AS sort_order FROM {taskTags} l JOIN {tags} d ON d.{tags.id}=l.{taskTags.tag_id} "
        "WHERE l.{taskTags.task_id}=? ORDER BY d.{tags.sort_order}, d.{tags.name}", (item["id"],))
    counts = ctx.sql("SELECT count(*) AS total, count(CASE WHEN {tasks.archived_at} IS NULL THEN 1 END) AS active "
                     "FROM {tasks} WHERE {tasks.parent_id}=?", (item["id"],))[0]
    result["child_count"] = counts["active"]
    result["total_child_count"] = counts["total"]
    result["blocked"] = blocked(ctx, item["id"])
    result["dependencies"] = ctx.sql(
        "SELECT {dependencies.predecessor_id} AS predecessor_id, {dependencies.successor_id} AS successor_id, "
        "{dependencies.kind} AS kind, {dependencies.lag_min} AS lag_min FROM {dependencies} "
        "WHERE {dependencies.predecessor_id}=? OR {dependencies.successor_id}=?", (item["id"], item["id"]))
    result["quadrant"] = [int((item.get("importance") or 0) >= .5), int((item.get("priority") or 0) >= .5)]
    return result


def ordered_dictionary(ctx, kind, table):
    return ctx.sql(
        f"SELECT d.* FROM {{{table}}} d LEFT JOIN {{dictionaryOrder}} o ON o.{{dictionaryOrder.kind}}=? "
        f"AND o.{{dictionaryOrder.item_id}}=d.{{{table}.id}} "
        f"ORDER BY d.{{{table}.status}}, coalesce(o.{{dictionaryOrder.sort_order}},1000000000), d.{{{table}.name}} COLLATE NOCASE",
        (kind,))
