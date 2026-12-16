"""study.tasks: categories and tags, and their user order."""
from __future__ import annotations

from tasks_common import Conflict, ordered_dictionary, stamp, text


def _save(ctx, table):
    values = {"name": text(ctx.args["name"], 100, True), "color": text(ctx.args.get("color") or "#4f7cac", 32, True)}
    identifier = ctx.args.get("id")
    rows = ctx.table(table)
    if identifier:
        if rows.get(identifier) is None:
            raise LookupError("类别或标签不存在")
        rows.update(identifier, {**values, "updated_at": stamp(ctx)})
    else:
        identifier = ctx.new_id("dict")
        rows.insert({"id": identifier, **values, "created_at": stamp(ctx), "updated_at": stamp(ctx)})
    return {"id": identifier}


def _archive(ctx, table):
    ctx.table(table).update(ctx.this["id"], {"status": "archived", "updated_at": stamp(ctx)})
    return {"id": ctx.this["id"]}


def _reorder(ctx, kind, table):
    order = [item["id"] for item in ordered_dictionary(ctx, kind, table) if item["status"] == "active"]
    identifier, before = ctx.this["id"], ctx.args.get("before_id")
    if identifier not in order or (before is not None and before not in order):
        raise Conflict("待排序类别或标签不存在或已归档")
    if before == identifier:
        return {"id": identifier}
    order.remove(identifier)
    order.insert(order.index(before) if before is not None else len(order), identifier)
    rows = ctx.table("dictionaryOrder")
    for index, item_id in enumerate(order):
        key = {"kind": kind, "item_id": item_id}
        if rows.get(key) is None:
            rows.insert({**key, "sort_order": index})
        else:
            rows.update(key, {"sort_order": index})
    return {"id": identifier}


def save_category(ctx):
    return _save(ctx, "categories")


def archive_category(ctx):
    return _archive(ctx, "categories")


def reorder_category(ctx):
    return _reorder(ctx, "category", "categories")


def save_tag(ctx):
    return _save(ctx, "tags")


def archive_tag(ctx):
    return _archive(ctx, "tags")


def reorder_tag(ctx):
    return _reorder(ctx, "tag", "tags")
