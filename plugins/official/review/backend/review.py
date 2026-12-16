"""study.review: cards, their FSRS schedule, review records and scopes.

A review record is written only by review.rate, that is when a person rated a card.
"""
from __future__ import annotations

from datetime import datetime

from review_fsrs import FsrsState, new_card_state, review


def _cards(ctx):
    return "{item_type}='card' AND {status}='active'"


def due(ctx):
    now = ctx.args.get("now") or ctx.now.replace(microsecond=0).isoformat(sep=" ")
    limit = max(1, min(ctx.args.get("limit") or 50, 500))
    rows = ctx.sql("SELECT c.{cards.id} AS id, c.{cards.title} AS title, c.{cards.content_md} AS content_md, c.{cards.hint} AS hint, "
                   "s.{schedule.due_at} AS due_at, s.{schedule.reps} AS reps FROM {cards} c JOIN {schedule} s "
                   "ON s.{schedule.item_id}=c.{cards.id} WHERE c.{cards.item_type}='card' AND c.{cards.status}='active' "
                   "AND s.{schedule.due_at}<=? ORDER BY s.{schedule.due_at}, c.{cards.id} LIMIT ?", (now, limit))
    return {"schema": "study.review/v1", "now": now, "cards": rows}


def rate(ctx):
    card = ctx.this
    if card["item_type"] != "card":
        raise ValueError("只能给卡片评分")
    schedule = ctx.table("schedule")
    row = schedule.get(card["id"])
    stamp = ctx.now.replace(microsecond=0).isoformat(sep=" ")
    before = FsrsState.from_json(row["state_json"]) if row else new_card_state(due_at=stamp)
    if row:
        before.stability, before.difficulty = float(row["stability"]), float(row["difficulty"])
        before.reps, before.lapses, before.due_at = int(row["reps"]), int(row["lapses"]), row["due_at"]
    after = review(before, ctx.args["rating"], reviewed_at=stamp)
    values = {"due_at": after.due_at, "stability": after.stability, "difficulty": after.difficulty, "reps": after.reps,
              "lapses": after.lapses, "state_json": after.to_json(), "updated_at": stamp}
    if row:
        schedule.update(card["id"], values)
    else:
        schedule.insert({"item_id": card["id"], **values})
    log_id = ctx.new_id("rev")
    ctx.table("log").insert({"id": log_id, "item_id": card["id"], "rating": ctx.args["rating"], "reviewed_at": stamp,
                             "elapsed_ms": ctx.args.get("elapsed_ms"), "before_state_json": before.to_json(),
                             "after_state_json": after.to_json()})
    return {"card": card["id"], "due_at": after.due_at, "reps": after.reps, "log": log_id}


def create(ctx):
    title = (ctx.args["title"] or "").strip()
    if not title or len(title) > 500:
        raise ValueError("正面必填且不超过 500 字符")
    identifier = ctx.new_id("card")
    stamp = ctx.now.replace(microsecond=0).isoformat(sep=" ")
    ctx.table("cards").insert({"id": identifier, "parent_id": ctx.args.get("parent_id"), "title": title,
                               "content_md": ctx.args.get("content_md") or "", "hint": ctx.args.get("hint") or "",
                               "item_type": "card", "card_type": "basic", "legacy_card_id": identifier, "created_at": stamp})
    ctx.table("schedule").insert({"item_id": identifier, "due_at": stamp, "state_json": new_card_state(due_at=stamp).to_json(),
                                  "updated_at": stamp})
    return {"id": identifier}


def edit(ctx):
    values = {key: ctx.args[key] for key in ("title", "content_md", "hint") if ctx.args.get(key) is not None}
    if "title" in values and not values["title"].strip():
        raise ValueError("正面必填")
    return {"card": ctx.table("cards").update(ctx.this["id"], values)}


def save_scope(ctx):
    label = (ctx.args["label"] or "").strip()
    if not label:
        raise ValueError("请填写范围名称")
    identifier = ctx.new_id("scope")
    ctx.table("scopes").insert({"id": identifier, "anchor_item_id": ctx.args["anchor_item_id"], "label": label,
                                "created_at": ctx.now.strftime("%Y-%m-%d %H:%M:%S")})
    return {"id": identifier}


def due_readable(row, changed):
    """A due time the review list can order: 'YYYY-MM-DD HH:MM:SS' (or ISO with T)."""
    try:
        datetime.fromisoformat(str(row.get("due_at")))
    except ValueError:
        return "复习时间无法识别"
    return None
