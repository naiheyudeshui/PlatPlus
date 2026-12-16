"""Scheduling rules for the task rows of study.tasks.

Every function of study.tasks that sets a plan calls these checks on the row as it
will be stored, and the `plan` check runs them after any write that changes the plan,
including writes through a plugin that shares the task table (calendar). The plugin
owns the rules; the platform only bounds what each call may touch (ADR 0010, 0016).
The web editor mirrors them in web/planRules.mjs, and
tests/fixtures/plan-rules.json holds the cases every copy is measured against.

- A planned length is 1 to 10080 minutes (seven days), so a plan may cross days.
- A deadline is strictly later than the start. A date-only deadline means the end of
  that day; a date-only start means its beginning.
- The deadline keeps its own form: an all-day item may have a timed deadline and a
  timed item a date-only one.

A write that does not set the start, deadline or length does not judge the plan again,
so renaming an item never fails because of its schedule.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

MAX_MINUTES = 7 * 24 * 60
PLAN_FIELDS = frozenset({"start_at", "due_at", "duration_min"})


def _local(value: Any) -> tuple[datetime, bool] | None:
    """A stored local moment: 'YYYY-MM-DD' (all day) or 'YYYY-MM-DDTHH:MM'."""
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) not in (10, 16):
        raise ValueError("时间使用本地 YYYY-MM-DD 或 YYYY-MM-DDTHH:MM")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        raise ValueError("无效本地日期时间") from None
    if parsed.tzinfo is not None or parsed.isoformat(timespec="minutes")[:len(value)] != value:
        raise ValueError("无效本地日期时间")
    return parsed, len(value) == 10


def minutes(value: Any, label: str) -> int | None:
    if value is None or value == "":
        return None
    if type(value) is not int or not 1 <= value <= MAX_MINUTES:
        raise ValueError(f"{label}须为 1–{MAX_MINUTES} 分钟（最长七天）或留空")
    return value


def check_deadline(start_at: Any, due_at: Any) -> None:
    start, due = _local(start_at), _local(due_at)
    if not start or not due:
        return
    deadline = due[0] + timedelta(days=1) if due[1] else due[0]
    if deadline <= start[0]:
        raise ValueError("截止时间必须晚于开始时间")


def check_plan(row: dict, changed: Any = None) -> None:
    """The rules on a row as stored (start_at, due_at, duration_min), when the write sets any of them."""
    if changed is not None and not PLAN_FIELDS & set(changed):
        return
    minutes(row.get("duration_min"), "时长")
    check_deadline(row.get("start_at"), row.get("due_at"))


def verdict(row: dict, changed: Any) -> str | None:
    """The platform's form of these rules (ADR 0011): None when the row passes, else the reason."""
    try:
        check_plan(row, changed)
    except ValueError as error:
        return str(error)
    return None
