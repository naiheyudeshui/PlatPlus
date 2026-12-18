"""study.stopwatch: a tree of spans, the total at the root and its segments below.

A task dropped on the total or on one segment is referenced by that span alone (exclusive
along parent_id). When a span closes, the chained call registered after span.close writes
the execution record of the task that span references (ADR 0016, redesign 6.4).
"""
from __future__ import annotations

from datetime import datetime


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
    return {**row, "elapsed_seconds": elapsed(row, now)}


def reference_summary(row, now):
    """Only the attached total or individual segment contributes elapsed time."""
    title = f"秒表 · 第 {row['seq']} 段" if row["seq"] else "秒表 · 总计时"
    return {"title": title, "status": row["status"], "seconds": elapsed(row, now)}


def _segments(ctx, root_id):
    return ctx.table("spans").rows("{parent_id}=?", (root_id,), order="{seq}")


def _open_segment(ctx, root_id):
    rows = ctx.table("spans").rows("{parent_id}=? AND {status}<>'done'", (root_id,), order="{seq} DESC", limit=1)
    return rows[0] if rows else None


def _tree(ctx, root, now):
    return {**_present(root, now), "segments": [_present(row, now) for row in _segments(ctx, root["id"])]}


def _root(ctx):
    root = ctx.this
    if root["parent_id"] is not None:
        raise ValueError("请在总计时上操作")
    if root["status"] == "done":
        raise ValueError("这次计时已经结束")
    return root


def state(ctx):
    now = _now(ctx)
    spans = ctx.table("spans")
    current = spans.rows("{parent_id} IS NULL AND {status}<>'done'", order="{started_at} DESC", limit=1)
    history = spans.rows("{parent_id} IS NULL AND {status}='done'", order="{ended_at} DESC",
                         limit=max(1, min(ctx.args.get("history") or 8, 50)))
    return {"schema": "study.stopwatch/v3", "server_now": _stamp(now),
            "current": _tree(ctx, current[0], now) if current else None,
            "history": [_tree(ctx, row, now) for row in history]}


def _span(ctx, parent_id, seq, now):
    stamp = _stamp(now)
    return ctx.table("spans").insert({"id": ctx.new_id("span"), "parent_id": parent_id, "seq": seq, "status": "running",
                                      "started_at": stamp, "last_resumed_at": stamp,
                                      "created_at": now.strftime("%Y-%m-%d %H:%M:%S")})


def start(ctx):
    """A new total and its first segment, both running."""
    now = _now(ctx)
    root = _span(ctx, None, 0, now)
    _span(ctx, root["id"], 1, now)
    return {"current": _tree(ctx, root, now)}


def pause(ctx):
    now, root = _now(ctx), _root(ctx)
    if root["status"] != "running":
        raise ValueError("秒表当前未运行")
    spans = ctx.table("spans")
    segment = _open_segment(ctx, root["id"])
    if segment is not None:
        spans.update(segment["id"], {"status": "paused", "elapsed_seconds": elapsed(segment, now), "last_resumed_at": None})
    root = spans.update(root["id"], {"status": "paused", "elapsed_seconds": elapsed(root, now), "last_resumed_at": None})
    return {"current": _tree(ctx, root, now)}


def resume(ctx):
    now, root = _now(ctx), _root(ctx)
    if root["status"] != "paused":
        raise ValueError("秒表当前未暂停")
    spans = ctx.table("spans")
    segment = _open_segment(ctx, root["id"])
    if segment is not None:
        spans.update(segment["id"], {"status": "running", "last_resumed_at": _stamp(now)})
    root = spans.update(root["id"], {"status": "running", "last_resumed_at": _stamp(now)})
    return {"current": _tree(ctx, root, now)}


def lap(ctx):
    """Close the running segment and open the next one."""
    now, root = _now(ctx), _root(ctx)
    if root["status"] != "running":
        raise ValueError("秒表运行时才能计次")
    segment = _open_segment(ctx, root["id"])
    if segment is not None:
        ctx.call("span.close", this=segment["id"])
    seq = max([row["seq"] for row in _segments(ctx, root["id"])], default=0) + 1
    _span(ctx, root["id"], seq, now)
    return {"current": _tree(ctx, ctx.table("spans").get(root["id"]), now)}


def finish(ctx):
    """Close the open segment, then the total."""
    now, root = _now(ctx), _root(ctx)
    segment = _open_segment(ctx, root["id"])
    if segment is not None:
        ctx.call("span.close", this=segment["id"])
    ctx.call("span.close", this=root["id"])
    return {"finished": _tree(ctx, ctx.table("spans").get(root["id"]), now)}


def reset(ctx):
    """Throw the running total and its segments away; nothing is recorded."""
    root = _root(ctx)
    ctx.table("spans").delete(root["id"])
    return {"deleted": root["id"]}


def close(ctx):
    now, span = _now(ctx), ctx.this
    if span["status"] == "done":
        return {"span": span}
    return {"span": _present(ctx.table("spans").update(span["id"], {
        "status": "done", "elapsed_seconds": elapsed(span, now), "ended_at": _stamp(now), "last_resumed_at": None}), now)}
