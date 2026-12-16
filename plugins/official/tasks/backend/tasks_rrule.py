"""Recurrence rules for study schedule items: a small RFC 5545 RRULE subset.

Supported (anything else is rejected with "暂不支持的重复规则")::

    FREQ=DAILY|WEEKLY|MONTHLY        required
    INTERVAL=n                       1-365, default 1
    BYDAY=MO,TU,...                  WEEKLY only, plain weekday codes
    BYMONTHDAY=d                     MONTHLY only, 1-31; months without day d are skipped
    COUNT=n | UNTIL=YYYYMMDD         at most one; COUNT 1-1000, UNTIL inclusive

Moments are device-local and timezone-free: all-day values are
``YYYY-MM-DD`` and timed values ``YYYY-MM-DDTHH:MM``.  Occurrences are the
dates matching the rule on or after DTSTART (a DTSTART that does not match
the rule is not itself an occurrence, as in dateutil).  Weeks start on
Monday.  Expansion only walks the requested range (COUNT rules count from
DTSTART) and never yields more than ``MAX_EXPANSION`` occurrences.

No third-party dependency: the phone runtime has no dateutil.
"""

from __future__ import annotations

import calendar
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

UNSUPPORTED = "暂不支持的重复规则"
WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
FREQS = ("DAILY", "WEEKLY", "MONTHLY")
MAX_INTERVAL = 365
MAX_COUNT = 1000
MAX_EXPANSION = 1000
# Periods walked before giving up on a rule that never matches (e.g. day 31
# every 12 months starting in February).  Bounds every loop.
MAX_PERIODS = 20000

_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_DATETIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")


class RRuleError(ValueError):
    """Invalid or unsupported recurrence rule (message is user-facing)."""


@dataclass(frozen=True)
class Rule:
    freq: str
    interval: int = 1
    byday: tuple[int, ...] = ()        # sorted weekday numbers, Monday = 0
    bymonthday: int | None = None
    count: int | None = None
    until: date | None = None

    def text(self) -> str:
        parts = [f"FREQ={self.freq}"]
        if self.interval != 1:
            parts.append(f"INTERVAL={self.interval}")
        if self.byday:
            parts.append("BYDAY=" + ",".join(WEEKDAYS[day] for day in self.byday))
        if self.bymonthday is not None:
            parts.append(f"BYMONTHDAY={self.bymonthday}")
        if self.count is not None:
            parts.append(f"COUNT={self.count}")
        if self.until is not None:
            parts.append("UNTIL=" + self.until.strftime("%Y%m%d"))
        return ";".join(parts)


# ---------------------------------------------------------------- moments

def parse_moment(value: object, *, label: str = "时间") -> tuple[datetime, bool]:
    """Parse a local moment; returns (datetime, all_day)."""
    if isinstance(value, str):
        if _DATE.fullmatch(value):
            try:
                return datetime.strptime(value, "%Y-%m-%d"), True
            except ValueError:
                pass
        elif _DATETIME.fullmatch(value):
            try:
                return datetime.strptime(value, "%Y-%m-%dT%H:%M"), False
            except ValueError:
                pass
    raise RRuleError(f"{label}格式应为 YYYY-MM-DD（全天）或 YYYY-MM-DDTHH:MM（本地时间，不带时区）：{value!r}")


def format_moment(value: datetime, all_day: bool) -> str:
    return value.strftime("%Y-%m-%d" if all_day else "%Y-%m-%dT%H:%M")


def parse_day(value: object, *, label: str = "日期") -> date:
    if isinstance(value, str) and _DATE.fullmatch(value):
        try:
            return datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError:
            pass
    raise RRuleError(f"{label}格式应为 YYYY-MM-DD：{value!r}")


# ------------------------------------------------------------------ rules

def _integer(name: str, raw: str, low: int, high: int) -> int:
    if not re.fullmatch(r"\d{1,6}", raw) or not low <= int(raw) <= high:
        raise RRuleError(f"重复规则 {name} 必须是 {low}–{high} 的整数：{raw}")
    return int(raw)


def parse(text: object) -> Rule | None:
    """Parse and validate a rule; '' means "does not repeat" and returns None."""
    if text is None:
        return None
    if not isinstance(text, str):
        raise RRuleError("重复规则必须是文本")
    source = text.strip()
    if source.upper().startswith("RRULE:"):
        source = source[6:]
    if not source:
        return None
    if len(source) > 200:
        raise RRuleError("重复规则过长")
    fields: dict[str, str] = {}
    for part in source.upper().split(";"):
        if not part:
            continue
        name, separator, value = part.partition("=")
        name, value = name.strip(), value.strip()
        if not separator or not name or not value:
            raise RRuleError(f"重复规则格式应为 NAME=VALUE，用分号分隔：{part}")
        if name in fields:
            raise RRuleError(f"重复规则中 {name} 重复出现")
        fields[name] = value
    unknown = [name for name in fields if name not in ("FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "COUNT", "UNTIL")]
    if unknown:
        raise RRuleError(f"{UNSUPPORTED}：{unknown[0]}（只支持 FREQ、INTERVAL、BYDAY、BYMONTHDAY、COUNT、UNTIL）")
    freq = fields.get("FREQ")
    if freq is None:
        raise RRuleError("重复规则缺少 FREQ")
    if freq not in FREQS:
        raise RRuleError(f"{UNSUPPORTED}：FREQ={freq}（只支持 DAILY、WEEKLY、MONTHLY）")
    interval = _integer("INTERVAL", fields["INTERVAL"], 1, MAX_INTERVAL) if "INTERVAL" in fields else 1
    byday: tuple[int, ...] = ()
    if "BYDAY" in fields:
        if freq != "WEEKLY":
            raise RRuleError(f"{UNSUPPORTED}：BYDAY 只能用于 FREQ=WEEKLY")
        days = []
        for code in fields["BYDAY"].split(","):
            code = code.strip()
            if code not in WEEKDAYS:
                raise RRuleError(f"{UNSUPPORTED}：BYDAY={fields['BYDAY']}（只支持 MO、TU、WE、TH、FR、SA、SU，不带序号）")
            days.append(WEEKDAYS.index(code))
        if len(set(days)) != len(days):
            raise RRuleError("重复规则 BYDAY 中有重复的星期")
        byday = tuple(sorted(days))
    bymonthday = None
    if "BYMONTHDAY" in fields:
        if freq != "MONTHLY":
            raise RRuleError(f"{UNSUPPORTED}：BYMONTHDAY 只能用于 FREQ=MONTHLY")
        if not re.fullmatch(r"\d{1,2}", fields["BYMONTHDAY"]):
            raise RRuleError(f"{UNSUPPORTED}：BYMONTHDAY={fields['BYMONTHDAY']}（只支持单个 1–31 的日期）")
        bymonthday = _integer("BYMONTHDAY", fields["BYMONTHDAY"], 1, 31)
    if "COUNT" in fields and "UNTIL" in fields:
        raise RRuleError("重复规则的 COUNT 和 UNTIL 只能二选一")
    count = _integer("COUNT", fields["COUNT"], 1, MAX_COUNT) if "COUNT" in fields else None
    until = None
    if "UNTIL" in fields:
        raw = fields["UNTIL"]
        try:
            if not re.fullmatch(r"\d{8}", raw):
                raise ValueError
            until = datetime.strptime(raw, "%Y%m%d").date()
        except ValueError:
            raise RRuleError(f"{UNSUPPORTED}：UNTIL={raw}（只支持 YYYYMMDD 日期）") from None
    return Rule(freq=freq, interval=interval, byday=byday, bymonthday=bymonthday, count=count, until=until)


def normalize(text: object) -> str:
    """Canonical text of a rule ('' for no repetition)."""
    rule = parse(text)
    return rule.text() if rule else ""


# -------------------------------------------------------------- expansion

def _month_index(day: date) -> int:
    return day.year * 12 + day.month - 1


def _month_day(index: int, day: int) -> date | None:
    year, month = divmod(index, 12)
    month += 1
    if year < 1 or year > 9999 or day > calendar.monthrange(year, month)[1]:
        return None
    return date(year, month, day)


def _period_dates(rule: Rule, start: date, period: int) -> list[date]:
    """Candidate dates of the period-th period after DTSTART's period."""
    if rule.freq == "DAILY":
        return [start + timedelta(days=period * rule.interval)]
    if rule.freq == "WEEKLY":
        monday = start - timedelta(days=start.weekday()) + timedelta(weeks=period * rule.interval)
        return [monday + timedelta(days=day) for day in (rule.byday or (start.weekday(),))]
    found = _month_day(_month_index(start) + period * rule.interval, rule.bymonthday or start.day)
    return [found] if found else []


def _period_start(rule: Rule, start: date, period: int) -> date:
    if rule.freq == "DAILY":
        return start + timedelta(days=period * rule.interval)
    if rule.freq == "WEEKLY":
        return start - timedelta(days=start.weekday()) + timedelta(weeks=period * rule.interval)
    return _month_day(_month_index(start) + period * rule.interval, 1) or date.max


def _first_period(rule: Rule, start: date, low: date) -> int:
    """Index of the first period that can contain dates >= low (no COUNT)."""
    if low <= start:
        return 0
    if rule.freq == "DAILY":
        return -(-(low - start).days // rule.interval)
    if rule.freq == "WEEKLY":
        monday = start - timedelta(days=start.weekday())
        return (low - monday).days // (7 * rule.interval)
    return (_month_index(low) - _month_index(start)) // rule.interval


def iterate(rule: Rule, dtstart: str, *, low: date | None = None, high: date | None = None):
    """Yield occurrence moments (same format as dtstart) in [low, high] ascending."""
    start_moment, all_day = parse_moment(dtstart, label="开始时间")
    start = start_moment.date()
    clock = start_moment.time() if not all_day else time()
    low = low or start
    period = 0 if rule.count is not None else _first_period(rule, start, low)
    produced = 0
    for _ in range(MAX_PERIODS):
        try:
            if high is not None and _period_start(rule, start, period) > high:
                return
            candidates = _period_dates(rule, start, period)
        except OverflowError:
            return
        for day in candidates:
            if day < start:
                continue
            if rule.until is not None and day > rule.until:
                return
            produced += 1
            if rule.count is not None and produced > rule.count:
                return
            if high is not None and day > high:
                return
            if day >= low:
                yield format_moment(datetime.combine(day, clock), all_day)
        period += 1


def expand(rule: Rule | None, dtstart: str, low: date, high: date, *, limit: int = MAX_EXPANSION) -> list[str]:
    """Occurrences in [low, high] (inclusive dates), at most ``limit``."""
    if rule is None:
        moment, _ = parse_moment(dtstart, label="开始时间")
        return [dtstart] if low <= moment.date() <= high else []
    result = []
    for moment in iterate(rule, dtstart, low=low, high=high):
        result.append(moment)
        if len(result) >= limit:
            break
    return result


def first_occurrence(rule: Rule, dtstart: str) -> str | None:
    return next(iterate(rule, dtstart), None)


def occurs_at(rule: Rule, dtstart: str, key: str) -> bool:
    """Whether key (same format as dtstart) is one of the rule's occurrences."""
    try:
        moment, all_day = parse_moment(key, label="occurrence_key")
    except RRuleError:
        return False
    if all_day != parse_moment(dtstart, label="开始时间")[1]:
        return False
    return key in expand(rule, dtstart, moment.date(), moment.date())


def next_after_completion(rule: Rule, dtstart: str, completed_on: date) -> str | None:
    """Next start for repeat_from=completion: the completion date plus one interval.

    DAILY adds INTERVAL days; WEEKLY adds INTERVAL weeks (with BYDAY: the
    first listed weekday of that week);
    MONTHLY adds INTERVAL months on BYMONTHDAY (or DTSTART's day), moving to
    the next month that has that day.  The time of day is kept.  The result
    is always after the current start; None once UNTIL has passed.  COUNT is
    tracked by the caller (completed and skipped occurrences).
    """
    start_moment, all_day = parse_moment(dtstart, label="开始时间")
    current = start_moment.date()
    anchor = completed_on
    for _ in range(2):
        if rule.freq == "DAILY":
            found = anchor + timedelta(days=rule.interval)
        elif rule.freq == "WEEKLY":
            found = anchor + timedelta(weeks=rule.interval)
            if rule.byday:
                monday = found - timedelta(days=found.weekday())
                found = monday + timedelta(days=rule.byday[0])
        else:
            wanted = rule.bymonthday or current.day
            index = _month_index(anchor) + rule.interval
            found = None
            for offset in range(48):
                found = _month_day(index + offset, wanted)
                if found:
                    break
            if found is None:
                return None
        if found > current:
            break
        anchor = current  # completed early: count the interval from the scheduled start
    if rule.until is not None and found > rule.until:
        return None
    return format_moment(datetime.combine(found, start_moment.time()), all_day)
