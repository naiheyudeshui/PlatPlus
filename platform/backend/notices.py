"""Warnings and errors a call sends back to the workbench, in one format (ADR 0015).

Rules stay in each plugin's backend. What they conclude travels to the page the same way
for every plugin: a call collects notices while it runs, the server returns them in the
X-PlatPlus-Notices header next to the normal result, and the workbench shows them with
the plugin that raised them. Failed checks (ADR 0011) become notices automatically; a
plugin backend may add its own with report().

A notice: {"plugin", "level": "info" | "warning" | "error", "message", "target"?}, where
target names what it is about ({"table", "key", "check"} or {"operation"}).
"""
from contextlib import contextmanager
from contextvars import ContextVar
import json

LEVELS = ("info", "warning", "error")
LIMIT = 20
NOTICES = ContextVar("platplus_notices", default=None)


@contextmanager
def collecting():
    """Collect the notices of one request; yields the list the server sends back."""
    items = []
    token = NOTICES.set(items)
    try:
        yield items
    finally:
        NOTICES.reset(token)


def report(plugin, level, message, *, target=None):
    """Add a notice to the current request; outside a request it is dropped."""
    if level not in LEVELS:
        raise ValueError("提示级别必须是 info、warning 或 error")
    items = NOTICES.get()
    if items is None or len(items) >= LIMIT:
        return
    notice = {"plugin": str(plugin), "level": level, "message": str(message)[:500]}
    if target:
        notice["target"] = target
    if notice not in items:
        items.append(notice)


def from_verdicts(verdicts):
    for verdict in verdicts:
        if not verdict["ok"]:
            report(verdict["plugin"], "warning", verdict["message"],
                   target={"table": verdict["table"], "key": verdict["key"], "check": verdict["check"]})


def header(items):
    """ASCII-safe header value (JSON with escapes), or None when there is nothing to send."""
    return json.dumps(items[:LIMIT], ensure_ascii=True, separators=(",", ":")) if items else None


def error_body(error, status):
    """The JSON body of a failed call: detail plus a code and, for a lock, who holds it."""
    from leases import LeaseConflict
    from access_guard import AccessDenied
    code = ("lock" if isinstance(error, LeaseConflict) else "denied" if isinstance(error, AccessDenied)
            else "conflict" if status == 409 else "not-found" if status == 404 else "invalid")
    body = {"detail": str(error), "code": code}
    if isinstance(error, LeaseConflict):
        body["lock"] = error.lease
    return body
