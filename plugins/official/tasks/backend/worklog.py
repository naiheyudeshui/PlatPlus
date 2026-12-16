"""study.tasks: execution records. Filled by hand, or by a timer through a chained call (ADR 0016)."""
from __future__ import annotations

from tasks_common import get, moment, present, stamp, text


def listing(ctx):
    rows = ctx.table("worklog").rows("{task_id}=?", (ctx.this["id"],), order="{started_at} DESC, {id}")
    return {"item": present(ctx, ctx.this), "worklog": rows}


def _checked(values, item):
    start, end = moment(_minute(values.get("started_at"))), moment(_minute(values.get("ended_at")))
    seconds = values.get("seconds")
    if not start or not end or end < start or type(seconds) is not int or not 0 <= seconds <= (end - start).total_seconds() + 60:
        raise ValueError("执行区间和有效秒数不一致")
    if item["rrule"] and not values.get("occurrence_key"):
        raise ValueError("重复任务执行记录需要发生键")


def _minute(value):
    """Timers keep seconds and an offset; the record keeps the local minute, like a hand-filled one."""
    if isinstance(value, str) and len(value) > 16 and value[10] == "T":
        return value[:16]
    return value


def record(ctx):
    item = ctx.this
    work = {key: value for key, value in (ctx.args.get("work") or {}).items() if value is not None}
    source = ctx.args.get("source") or "manual"
    if source != "manual" and not work.get("session_id"):
        raise ValueError("计时写入的执行记录需要会话标识")
    if work.get("session_id") and ctx.table("worklog").rows("{session_id}=?", (work["session_id"],), limit=1):
        return {"worklog_id": None, "duplicate": True}
    work["started_at"], work["ended_at"] = _minute(work.get("started_at")), _minute(work.get("ended_at"))
    _checked(work, item)
    identifier = ctx.new_id("work")
    ctx.table("worklog").insert({"id": identifier, "task_id": item["id"], "source": source,
                                 "session_id": work.get("session_id"), "started_at": work["started_at"],
                                 "ended_at": work["ended_at"], "seconds": work["seconds"],
                                 "note": text(work.get("note") or "", 4000), "occurrence_key": work.get("occurrence_key") or "",
                                 "edited": int(source == "manual"), "created_at": stamp(ctx), "updated_at": stamp(ctx)})
    ctx.table("tasks").update(item["id"], {})
    return {"worklog_id": identifier}


def update(ctx):
    row = ctx.this
    item = get(ctx, row["task_id"])
    values = {**row, **{key: value for key, value in (ctx.args.get("values") or {}).items() if value is not None}}
    _checked(values, item)
    ctx.table("worklog").update(row["id"], {"started_at": values["started_at"], "ended_at": values["ended_at"],
                                            "seconds": values["seconds"], "note": text(values.get("note") or "", 4000),
                                            "edited": 1, "updated_at": stamp(ctx)})
    return {"worklog_id": row["id"]}


def delete(ctx):
    ctx.table("worklog").delete(ctx.this["id"])
    return {"deleted": ctx.this["id"]}
