"""study.pomodoro: countdown sessions and their projects.

The plugin knows nothing about tasks. A dragged task fills the start inputs and leaves a
reference on the session; writing the finished session into the task's execution record
is a chained call the host registers after timer.finish (ADR 0016, redesign 3.1 and 4.2).
"""
from __future__ import annotations

from datetime import datetime, timedelta

DEFAULT_SECONDS = 1500


def _now(ctx):
    return ctx.now.astimezone()


def _stamp(moment):
    return moment.isoformat(timespec="seconds")


def _parse(value):
    if not value:
        return None
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.astimezone()


def elapsed(row, now):
    total = int(row["elapsed_seconds"] or 0)
    resumed = _parse(row["last_resumed_at"])
    if row["status"] == "running" and resumed:
        total += max(0, int((now - resumed).total_seconds()))
    return total


def _present(row, now):
    item = dict(row)
    item["elapsed_seconds"] = elapsed(row, now)
    item["remaining_seconds"] = max(0, item["planned_seconds"] - item["elapsed_seconds"]) if item["planned_seconds"] else None
    item["abandoned"] = bool(item["abandoned"])
    return item


def reference_summary(row, now):
    """At the deadline a read-only preview caps time without closing the session."""
    seconds = elapsed(row, now)
    state = row["status"]
    if state == "running" and row["planned_seconds"] and seconds >= row["planned_seconds"]:
        state, seconds = "completed", row["planned_seconds"]
    return {"title": row["task_text"], "status": state, "seconds": seconds}


def _projects(ctx):
    return ctx.table("projects").rows(order="{status}, {name} COLLATE NOCASE")


def _summary(ctx, now):
    local = now
    today = local.date().isoformat()
    week_start = (local.date() - timedelta(days=6)).isoformat()
    closed = "{status} IN ('completed','abandoned')"
    sessions = ctx.table("sessions")
    done = sessions.rows(closed)
    day = lambda row: _parse(row["started_at"]).date().isoformat()
    todays = [row for row in done if day(row) == today]
    names = {row["id"]: row for row in _projects(ctx)}
    days = []
    for offset in range(6, -1, -1):
        key = (local.date() - timedelta(days=offset)).isoformat()
        days.append({"day": key, "seconds": sum(row["elapsed_seconds"] for row in done if day(row) == key)})

    def by_project(rows):
        totals = {}
        for row in rows:
            totals[row["project_id"] or ""] = totals.get(row["project_id"] or "", 0) + row["elapsed_seconds"]
        return [{"id": key, "label": names.get(key, {}).get("name", "无项目"), "color": names.get(key, {}).get("color", "#7f9f90"),
                 "seconds": seconds} for key, seconds in sorted(totals.items(), key=lambda item: -item[1])]

    hours = {}
    for row in todays:
        start = _parse(row["started_at"])
        cursor, end = start, start + timedelta(seconds=row["elapsed_seconds"])
        while cursor < end:
            boundary = cursor.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
            piece = min(end, boundary)
            hours[cursor.hour] = hours.get(cursor.hour, 0) + int((piece - cursor).total_seconds())
            cursor = piece
    return {"today": {"seconds": sum(row["elapsed_seconds"] for row in todays),
                      "completed": sum(row["status"] == "completed" for row in todays),
                      "abandoned": sum(row["status"] == "abandoned" for row in todays)},
            "days": days,
            "charts": {"days": days, "todayHours": [{"label": f"{h:02d}:00", "hour": h, "seconds": s} for h, s in sorted(hours.items())],
                       "todayProjects": by_project(todays), "weekProjects": by_project([r for r in done if day(r) >= week_start])}}


def state(ctx):
    now = _now(ctx)
    sessions = ctx.table("sessions")
    current = sessions.rows("{status} IN ('running','paused')", order="{started_at} DESC", limit=1)
    history = sessions.rows("{status} IN ('completed','abandoned')", order="{ended_at} DESC",
                            limit=max(1, min(ctx.args.get("history") or 8, 50)))
    latest = sessions.rows("{planned_seconds} IS NOT NULL", order="{started_at} DESC", limit=1)
    return {"schema": "study.pomodoro/v3", "server_now": _stamp(now),
            "current": _present(current[0], now) if current else None,
            "history": [_present(row, now) for row in history], "projects": _projects(ctx),
            "preferences": {"planned_seconds": latest[0]["planned_seconds"] if latest else DEFAULT_SECONDS},
            "summary": _summary(ctx, now)}


def _active_project(ctx, project_id):
    if project_id:
        row = ctx.table("projects").get(project_id)
        if row is None or row["status"] != "active":
            raise ValueError("所选项目不存在或已归档")
    return project_id or None


def start(ctx):
    """Start a countdown; values typed in the inputs win over the ones a dragged row filled in."""
    now = _now(ctx)
    subject = ctx.args.get("subject") or {}
    task = (ctx.args.get("task_text") or subject.get("title") or "").strip() or f"番茄钟 · {now:%m-%d %H:%M}"
    if len(task) > 500:
        raise ValueError("所做事宜不超过 500 字")
    planned = ctx.args.get("planned_seconds") or ((subject.get("duration_min") or 0) * 60) or DEFAULT_SECONDS
    if not 60 <= planned <= 43200:
        raise ValueError("番茄钟时长必须在 1 到 720 分钟之间")
    stamp = _stamp(now)
    row = ctx.table("sessions").insert({
        "id": ctx.new_id("time"), "task_text": task, "note_text": (ctx.args.get("note_text") or "").strip(),
        "project_id": _active_project(ctx, ctx.args.get("project_id")), "status": "running", "planned_seconds": planned,
        "started_at": stamp, "last_resumed_at": stamp, "created_at": now.strftime("%Y-%m-%d %H:%M:%S")})
    return {"session": _present(row, now)}


def pause(ctx):
    now, row = _now(ctx), ctx.this
    if row["status"] != "running":
        raise ValueError("当前计时未运行")
    return {"session": _present(ctx.table("sessions").update(row["id"], {
        "status": "paused", "elapsed_seconds": elapsed(row, now), "last_resumed_at": None}), now)}


def resume(ctx):
    now, row = _now(ctx), ctx.this
    if row["status"] != "paused":
        raise ValueError("当前计时未暂停")
    return {"session": _present(ctx.table("sessions").update(row["id"], {"status": "running", "last_resumed_at": _stamp(now)}), now)}


def finish(ctx):
    """Completed by the person, or by the clock at the moment the countdown reached zero."""
    now, row = _now(ctx), ctx.this
    if row["status"] not in ("running", "paused"):
        raise ValueError("这个番茄钟已经结束")
    due = ctx.args.get("due")
    ended = datetime.fromtimestamp(due).astimezone() if due else now
    spent = elapsed(row, ended)
    if row["planned_seconds"]:
        spent = min(spent, int(row["planned_seconds"]))
    return {"session": _present(ctx.table("sessions").update(row["id"], {
        "status": "completed", "elapsed_seconds": spent, "ended_at": _stamp(ended), "last_resumed_at": None}), now)}


def abandon(ctx):
    now, row = _now(ctx), ctx.this
    if row["status"] not in ("running", "paused"):
        raise ValueError("这个番茄钟已经结束")
    return {"session": _present(ctx.table("sessions").update(row["id"], {
        "status": "abandoned", "elapsed_seconds": elapsed(row, now), "ended_at": _stamp(now), "last_resumed_at": None,
        "abandoned": 1}), now)}


def edit(ctx):
    row = ctx.this
    if row["status"] in ("running", "paused"):
        raise ValueError("记录仍在运行")
    task, note = (ctx.args["task_text"] or "").strip(), (ctx.args.get("note_text") or "").strip()
    if not task or len(task) > 500 or len(note) > 4000:
        raise ValueError("事宜必填且不超过 500 字，备注不超过 4000 字")
    project = ctx.args.get("project_id") or None
    if project and ctx.table("projects").get(project) is None:
        raise ValueError("所选项目不存在")
    return {"session": _present(ctx.table("sessions").update(row["id"], {"task_text": task, "note_text": note, "project_id": project}),
                                _now(ctx))}


def save_project(ctx):
    name, color = (ctx.args["name"] or "").strip(), (ctx.args.get("color") or "#4f7cac").strip()
    if not name or len(name) > 100:
        raise ValueError("项目名称必填且不超过 100 字")
    stamp = _now(ctx).strftime("%Y-%m-%d %H:%M:%S")
    projects = ctx.table("projects")
    identifier = ctx.args.get("id")
    if identifier:
        if projects.get(identifier) is None:
            raise ValueError("项目不存在")
        projects.update(identifier, {"name": name, "color": color, "updated_at": stamp})
    else:
        identifier = ctx.new_id("project")
        projects.insert({"id": identifier, "name": name, "color": color, "created_at": stamp, "updated_at": stamp})
    return {"id": identifier, "projects": _projects(ctx)}


def archive_project(ctx):
    status = "archived" if ctx.args["archived"] else "active"
    ctx.table("projects").update(ctx.this["id"], {"status": status, "updated_at": _now(ctx).strftime("%Y-%m-%d %H:%M:%S")})
    return {"id": ctx.this["id"], "projects": _projects(ctx)}
