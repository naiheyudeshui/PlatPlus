"""study.tasks: single occurrences of repeating tasks (finish, skip, reopen, move) and the calendar expansion."""
from __future__ import annotations

from datetime import date, datetime

import tasks_rrule as rr
from tasks_common import get, present, save, stamp


def _due_offset(item):
    if not item["start_at"] or not item["due_at"]:
        return None
    start, _ = rr.parse_moment(item["start_at"])
    due, all_day = rr.parse_moment(item["due_at"])
    return due - start, all_day


def shift(item, start):
    """due_at of an occurrence starting at start (keeps the item's start-to-due gap)."""
    offset = _due_offset(item)
    if offset is None or not start:
        return item["due_at"]
    moment, _ = rr.parse_moment(start)
    return rr.format_moment(moment + offset[0], offset[1])


def _day(value):
    return rr.parse_moment(value)[0].date() if value else None


def _rule(item):
    try:
        return rr.parse(item["rrule"])
    except rr.RRuleError:
        return None


def _local(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def expand(item, rows, low, high, today):
    """Occurrence states of one item displayed in [low, high] (inclusive dates)."""
    rule = _rule(item)
    found = []

    def emit(key, start, status, *, moved=False, done_at=None):
        found.append({"occurrence_key": key, "start_at": start, "due_at": shift(item, start),
                      "status": status, "moved": moved, "completed_at": done_at})

    if rule is None or not item["start_at"]:
        anchor = item["start_at"] or item["due_at"]
        if anchor:
            if low <= _day(anchor) <= high:
                emit(item["start_at"] or "", item["start_at"], item["status"], done_at=item["completed_at"])
        elif low <= today <= high and (item["status"] == "needs_action" or (
                item["status"] == "completed" and (_local(item["completed_at"]) or datetime.min).date() == today)):
            emit("", None, item["status"], done_at=item["completed_at"])
        return found

    def row_status(row):
        if row and row["status"] in ("completed", "skipped"):
            return row["status"]
        return item["status"]

    if item["repeat_from"] == "completion":
        if item["status"] != "completed" and low <= _day(item["start_at"]) <= high:
            emit(item["start_at"], item["start_at"], item["status"])
        for key, row in rows.items():
            if row["status"] in ("completed", "skipped") and (key != item["start_at"] or item["status"] == "completed"):
                shown = row["moved_to"] or key
                if low <= _day(shown) <= high:
                    emit(key, shown, row["status"], moved=bool(row["moved_to"]), done_at=row["done_at"])
        return found

    for key in rr.expand(rule, item["start_at"], low, high):
        row = rows.get(key)
        if row and row["moved_to"]:
            continue
        emit(key, key, row_status(row), done_at=row["done_at"] if row else None)
    for key, row in rows.items():
        if row["moved_to"] and low <= _day(row["moved_to"]) <= high and rr.occurs_at(rule, item["start_at"], key):
            emit(key, row["moved_to"], row_status(row), moved=True, done_at=row["done_at"])
    return found


def calendar(ctx, low, high, today):
    """Every task shown on the days [low, high]: one entry per occurrence, recurring ones expanded."""
    items = ctx.table("tasks").rows("{archived_at} IS NULL", order="{created_at}, {id}")
    recurring = {item["id"] for item in items if item["rrule"]}
    rows = {key: {} for key in recurring}
    for row in ctx.table("occurrences").rows("({original_at}>=? OR {moved_to}>=?)", (str(low), str(low))):
        if row["item_id"] in rows:
            rows[row["item_id"]][row["original_at"]] = row
    result = []
    for item in items:
        for occurrence in expand(item, rows.get(item["id"], {}), low, high, today):
            status = occurrence["status"] if occurrence["status"] != "needs_action" else item["status"]
            result.append({**item, "item_id": item["id"], "start_at": occurrence["start_at"], "due_at": occurrence["due_at"],
                           "status": status, "occurrence_key": occurrence["occurrence_key"],
                           "moved": occurrence["moved"], "recurring": bool(item["rrule"])})
    return result


def _rows(ctx, item_id):
    return {row["original_at"]: row for row in ctx.table("occurrences").rows("{item_id}=?", (item_id,), order="{original_at}")}


def _key(ctx, item, required=True):
    key = ctx.args.get("occurrence_key")
    if key in (None, "") and item["rrule"] and required:
        raise ValueError("重复项必须带 occurrence_key（这一次的原始开始时间）")
    return key or None


def _valid_key(item, rule, rows, key):
    if key not in rows and not rr.occurs_at(rule, item["start_at"], key):
        raise ValueError(f"occurrence_key 不是该重复项的某一次：{key}")


def _put(ctx, item_id, key, values):
    table = ctx.table("occurrences")
    if table.get({"item_id": item_id, "original_at": key}) is None:
        table.insert({"item_id": item_id, "original_at": key, **values})
    else:
        table.update({"item_id": item_id, "original_at": key}, values)


def finish(ctx):
    """Complete or skip: a one-off task completes; a repeating one records this occurrence."""
    item, status = ctx.this, ctx.args["status"]
    if item["status"] == "cancelled":
        raise ValueError("已取消的任务不能完成或跳过，请先恢复")
    rule = _rule(item)
    if rule is None:
        if status == "skipped":
            raise ValueError("只有重复项可以跳过这一次；不重复的项请完成或取消")
        if item["status"] != "completed":
            item = save(ctx, item, {"status": "completed", "completed_at": stamp(ctx)})
        return {"item": present(ctx, item)}
    key = _key(ctx, item)
    if item["status"] == "completed":
        raise ValueError("该重复项已经结束，没有待完成的一次")
    rows = _rows(ctx, item["id"])
    if item["repeat_from"] == "completion":
        if key != item["start_at"]:
            raise ValueError(f"从完成时间顺延的重复项只能处理当前这一次：{item['start_at']}")
        _put(ctx, item["id"], key, {"status": status, "moved_to": None, "done_at": stamp(ctx)})
        used = sum(1 for row in rows.values() if row["status"] in ("completed", "skipped") and row["original_at"] != key) + 1
        upcoming = None if rule.count is not None and used >= rule.count else rr.next_after_completion(rule, key, ctx.now.date())
        if upcoming is None:
            return {"item": present(ctx, save(ctx, item, {"status": "completed", "completed_at": stamp(ctx)}))}
        return {"item": present(ctx, save(ctx, item, {"start_at": upcoming, "due_at": shift(item, upcoming)}))}
    _valid_key(item, rule, rows, key)
    row = rows.get(key)
    if not (row and row["status"] == status):
        _put(ctx, item["id"], key, {"status": status, "done_at": stamp(ctx)})
        item = ctx.table("tasks").update(item["id"], {})
    return {"item": present(ctx, item)}


def reopen(ctx):
    item = ctx.this
    rule = _rule(item)
    key = _key(ctx, item, required=False)
    if rule is None or key is None:
        if item["status"] == "cancelled" or (rule is None and item["status"] == "completed"):
            return {"item": present(ctx, save(ctx, item, {"status": "needs_action", "completed_at": None}))}
        if rule is not None:
            raise ValueError("重复项撤销完成或跳过需要 occurrence_key")
        raise ValueError("该任务没有完成或取消，无需撤销")
    if item["status"] == "cancelled":
        raise ValueError("该重复项已取消，请先不带 occurrence_key 恢复")
    rows = _rows(ctx, item["id"])
    row = rows.get(key)
    if not row or row["status"] not in ("completed", "skipped"):
        raise ValueError("这一次没有完成或跳过，无需撤销")
    table = ctx.table("occurrences")
    if item["repeat_from"] == "completion":
        latest = max(original for original, entry in rows.items() if entry["status"] in ("completed", "skipped"))
        if key != latest:
            raise ValueError(f"只能撤销最近一次完成或跳过：{latest}")
        if rr.parse_moment(key)[1] != bool(item["all_day"]):
            raise ValueError("该次的时间格式与当前全天设置不符，不能撤销")
        table.delete({"item_id": item["id"], "original_at": key})
        return {"item": present(ctx, save(ctx, item, {"start_at": key, "due_at": shift(item, key), "status": "needs_action",
                                                      "completed_at": None}))}
    if row["moved_to"]:
        table.update({"item_id": item["id"], "original_at": key}, {"status": "moved", "done_at": None})
    else:
        table.delete({"item_id": item["id"], "original_at": key})
    return {"item": present(ctx, ctx.table("tasks").update(item["id"], {}))}


def move(ctx):
    """Move one occurrence of a repeating task (the calendar moves one-off tasks through the shared row)."""
    item, key, new_start = ctx.this, ctx.args["occurrence_key"], ctx.args["start_at"]
    _, all_day = rr.parse_moment(new_start, label="start_at ")
    if all_day != bool(item["all_day"]):
        raise ValueError("新的开始必须与该项的全天/定时格式一致")
    if item["status"] != "needs_action":
        raise ValueError("已完成或已取消的任务不能改期，请先恢复")
    rule = _rule(item)
    if rule is None:
        raise ValueError("只有重复项按单次改期")
    if item["repeat_from"] == "completion":
        if key != item["start_at"]:
            raise ValueError(f"从完成时间顺延的重复项只能改期当前这一次：{item['start_at']}")
        return {"item": present(ctx, save(ctx, item, {"start_at": new_start, "due_at": shift(item, new_start)}))}
    rows = _rows(ctx, item["id"])
    _valid_key(item, rule, rows, key)
    row = rows.get(key)
    if row and row["status"] in ("completed", "skipped"):
        raise ValueError("这一次已完成或跳过，不能改期，请先撤销")
    if new_start == key:
        ctx.table("occurrences").delete({"item_id": item["id"], "original_at": key})
    else:
        _put(ctx, item["id"], key, {"status": "moved", "moved_to": new_start, "done_at": None})
    return {"item": present(ctx, ctx.table("tasks").update(item["id"], {}))}


