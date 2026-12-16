"""study.calendar: events on days and times. Bound to the task table, its events are the tasks themselves."""
from __future__ import annotations

from datetime import date, datetime, timedelta

MAX_MINUTES = 7 * 24 * 60
DEFAULT_MINUTES = 30


def _moment(value, label):
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) not in (10, 16):
        raise ValueError(f"{label}使用 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        raise ValueError(f"无效的{label}") from None
    if parsed.isoformat(timespec="minutes")[:len(value)] != value:
        raise ValueError(f"无效的{label}")
    return parsed


def _plan(start_at, duration_min):
    """start, length and end of one event, consistent with each other."""
    # A given length is checked whatever the start (the task plan rules, tests/fixtures/plan-rules.json).
    if duration_min is not None and not 1 <= duration_min <= MAX_MINUTES:
        raise ValueError("时长须为 1–10080 分钟")
    if start_at and "T" in start_at:
        minutes = duration_min or DEFAULT_MINUTES
        end = _moment(start_at, "开始") + timedelta(minutes=minutes)
        return {"start_at": start_at, "duration_min": minutes, "plan_end": end.isoformat(timespec="minutes"), "all_day": 0}
    return {"start_at": start_at or None, "duration_min": duration_min, "plan_end": None, "all_day": 1}


def _write(ctx, values):
    event = ctx.this
    changed = {key: value for key, value in values.items() if event.get(key) != value}
    return ctx.table("events").update(event["id"], changed) if changed else event


def listing(ctx):
    """Events on the days [from, to]; with `search`, up to 100 events whose title contains it, any day."""
    if ctx.args.get("search"):
        phrase = ctx.args["search"].strip()[:200]
        events = ctx.table("events").rows("{archived_at} IS NULL AND instr(lower({title}),lower(?))>0", (phrase,),
                                          order="{start_at} IS NULL, {start_at}, {id}", limit=101)
        return {"schema": "study.calendar/v2", "events": events[:100], "total": len(events), "unscheduled": []}
    if not ctx.args.get("from") or not ctx.args.get("to"):
        raise ValueError("查询范围需要 from 和 to")
    low, high = date.fromisoformat(ctx.args["from"]), date.fromisoformat(ctx.args["to"])
    if not 0 <= (high - low).days <= 61:
        raise ValueError("查询范围需为1到62天")
    events = ctx.table("events").rows(
        "{archived_at} IS NULL AND {start_at} IS NOT NULL AND {start_at}<? AND (coalesce({plan_end},{start_at})>=?)",
        (str(high + timedelta(days=1)), str(low)), order="{start_at}, {id}")
    unscheduled = ctx.table("events").rows("{archived_at} IS NULL AND {start_at} IS NULL", order="{updated_at} DESC", limit=50)
    return {"schema": "study.calendar/v2", "from": str(low), "to": str(high), "events": events, "unscheduled": unscheduled}


def detail(ctx):
    return {"event": ctx.this}


def create(ctx):
    title = (ctx.args["title"] or "").strip()
    if not title or len(title) > 200:
        raise ValueError("请填写 1–200 字的标题")
    _moment(ctx.args.get("start_at"), "开始")
    values = {"id": ctx.new_id("evt"), "title": title, "created_at": ctx.now.strftime("%Y-%m-%d %H:%M:%S"),
              **_plan(ctx.args.get("start_at"), ctx.args.get("duration_min"))}
    if values["duration_min"] is None:
        values.pop("duration_min")
    ctx.table("events").insert(values)
    return {"id": values["id"]}


def edit(ctx):
    event = ctx.this
    values = {}
    if ctx.args.get("title") is not None:
        title = ctx.args["title"].strip()
        if not title or len(title) > 200:
            raise ValueError("请填写 1–200 字的标题")
        values["title"] = title
    start_at = ctx.args.get("start_at", event["start_at"]) if "start_at" in ctx.args else event["start_at"]
    _moment(start_at, "开始")
    duration = ctx.args.get("duration_min") or event["duration_min"]
    if "start_at" in ctx.args or ctx.args.get("duration_min") is not None:
        values.update(_plan(start_at, duration))
    return {"id": _write(ctx, values)["id"]}


def place(ctx):
    """A drop on the time grid: an all-day cell keeps the time of day, a timed cell keeps the length."""
    event = ctx.this
    day, minute, all_day = date.fromisoformat(ctx.args["day"]), ctx.args["minute"], ctx.args["allDay"]
    if not 0 <= minute <= 1440:
        raise ValueError("无效日历落点")
    if all_day:
        start = event.get("start_at") or ""
        start_at = day.isoformat() + start[10:] if "T" in start else day.isoformat()
        values = _plan(start_at, event.get("duration_min"))
        if values["all_day"]:
            values.pop("duration_min")
    else:
        begin = datetime.combine(day, datetime.min.time()) + timedelta(minutes=minute)
        values = _plan(begin.isoformat(timespec="minutes"), event.get("duration_min") or DEFAULT_MINUTES)
    before = {field: event.get(field) for field in ("start_at", "plan_end", "duration_min", "all_day")}
    return {"id": _write(ctx, values)["id"], "before": before}


def resize(ctx):
    """A stretch along the time axis: new start and end, the length follows."""
    start, end = _moment(ctx.args["start_at"], "开始"), _moment(ctx.args["plan_end"], "结束")
    if len(ctx.args["start_at"]) != 16 or len(ctx.args["plan_end"]) != 16:
        raise ValueError("只能拉伸定时事件")
    minutes = round((end - start).total_seconds() / 60)
    if not 1 <= minutes <= MAX_MINUTES:
        raise ValueError("结束必须晚于开始且不超过七天")
    return {"id": _write(ctx, {"start_at": ctx.args["start_at"], "duration_min": minutes,
                               "plan_end": ctx.args["plan_end"], "all_day": 0})["id"]}


def unschedule(ctx):
    return {"id": _write(ctx, {"start_at": None, "plan_end": None, "all_day": 1})["id"]}


def delete(ctx):
    ctx.table("events").delete(ctx.this["id"])
    return {"deleted": ctx.this["id"]}
