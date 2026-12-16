"""study.tasks: task functions. `this` is the task row; args are plain values (ADR 0016)."""
from __future__ import annotations

import json
import math
from datetime import date, timedelta

from tasks_common import (STATUSES, Conflict, blocked, get, ordered_dictionary, present, save, stamp, subtree, text,
                          touch, validate)
import occurrences as occurrence_rules


# ------------------------------------------------------------------ reads

def listing(ctx):
    a = {key: value for key, value in ctx.args.items() if value is not None}
    today = date.fromisoformat(a["today"]) if a.get("today") else ctx.now.date()
    clauses = ["{archived_at} IS NOT NULL" if a.get("archived") else "{archived_at} IS NULL"]
    params = []
    if a.get("status"):
        if a["status"] not in STATUSES:
            raise ValueError("无效状态")
        clauses.append("{status}=?")
        params.append(a["status"])
    elif not a.get("include_closed") and not a.get("archived"):
        clauses.append("{status} IN ('needs_action','in_progress')")
    for field in ("category_id", "parent_id"):
        if field in a:
            if a[field] == "":
                clauses.append("{" + field + "} IS NULL")
            else:
                clauses.append("{" + field + "}=?")
                params.append(a[field])
    if a.get("tag_id"):
        clauses.append("EXISTS(SELECT 1 FROM {taskTags} WHERE {taskTags.task_id}={id} AND {taskTags.tag_id}=?)")
        params.append(a["tag_id"])
    if a.get("quadrant"):
        if a["quadrant"] not in ("00", "01", "10", "11"):
            raise ValueError("无效象限")
        clauses += ["({importance}>=0.5)=?", "({priority}>=0.5)=?"]
        params += [int(a["quadrant"][0]), int(a["quadrant"][1])]
    if a.get("search"):
        clauses.append("instr(lower({title}),lower(?))>0")
        params.append(text(a["search"], 200))
    group = a.get("time")
    if group == "unscheduled":
        clauses.append("{start_at} IS NULL")
    elif group == "overdue":
        clauses.append("date(coalesce({due_at},{plan_end},{start_at}))<?")
        params.append(str(today))
    elif group in ("today", "week"):
        low = today if group == "today" else today - timedelta(days=today.weekday())
        high = low + timedelta(days=1 if group == "today" else 7)
        clauses.append("{start_at}<? AND ({plan_end}>? OR ({plan_end} IS NULL AND {start_at}>=?))")
        params += [str(high), str(low) + "T00:00", str(low)]
    elif group:
        raise ValueError("无效时间组")
    low = high = None
    if a.get("from") or a.get("to"):
        if not (a.get("from") and a.get("to")):
            raise ValueError("查询范围需要 from 和 to")
        low, high = date.fromisoformat(a["from"]), date.fromisoformat(a["to"])
        if not 0 <= (high - low).days <= 61:
            raise ValueError("查询范围需为1到62天")
        if not a.get("calendar"):
            clauses.append("{start_at}<? AND ({plan_end}>? OR ({plan_end} IS NULL AND {start_at}>=?))")
            params += [str(high + timedelta(days=1)), str(low) + "T00:00", str(low)]
    limit, offset = a.get("limit", 100), a.get("offset", 0)
    if not 1 <= limit <= 200 or offset < 0:
        raise ValueError("无效分页")
    tasks = ctx.table("tasks")
    where = " AND ".join(clauses)
    matching = tasks.rows(where, params, order="{sort_order}, {created_at}, {id}")
    total = len(matching)
    items = [present(ctx, row) for row in matching[offset:offset + limit]]
    counts = {}
    for row in tasks.rows("{archived_at} IS NULL"):
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    result = {"schema": "study.tasks/v2", "items": items, "total": total, "offset": offset, "limit": limit,
              "categories": ordered_dictionary(ctx, "category", "categories"),
              "tags": ordered_dictionary(ctx, "tag", "tags"), "counts": counts, "today": str(today)}
    if a.get("with_ancestors"):
        matched = {item["id"] for item in items}
        ancestors, seen = [], set()
        frontier = [item["parent_id"] for item in items if item["parent_id"]]
        while frontier:
            key = frontier.pop()
            if key in seen or key in matched:
                continue
            seen.add(key)
            row = tasks.get(key)
            if row is None:
                continue
            ancestors.append({field: row[field] for field in ("id", "title", "parent_id", "sort_order", "created_at",
                                                               "archived_at", "rrule")})
            if row["parent_id"]:
                frontier.append(row["parent_id"])
        result["ancestors"] = ancestors
    if a.get("calendar") and low and high:
        result["calendar_items"] = occurrence_rules.calendar(ctx, low, high, today)
    return result


def detail(ctx):
    return {"item": present(ctx, ctx.this)}


# ------------------------------------------------------------------ writes

def _parent(ctx, task_id, parent_id):
    if parent_id is not None:
        parent = get(ctx, parent_id)
        if parent["archived_at"] or parent["rrule"]:
            raise ValueError("归档或重复任务不能作为父任务")
        if task_id and parent_id in subtree(ctx, task_id):
            raise ValueError("父子关系不能形成环")


def _open(ctx):
    item = ctx.this
    if item["archived_at"]:
        raise ValueError("任务已归档，请先恢复")
    return item


def create(ctx):
    """新增一条任务（REQ-DEV-001）。

    输入为 ctx.args["values"] 和可选的 parent_id。标题必填，去掉首尾空白后保存。
    将任务写到 Context 绑定的 tasks 表，排在同级任务之后，返回包含 item 的字典。
    标题、类别、时间或父任务不符合规则时，调用失败。
    """
    fields = {key: value for key, value in (ctx.args.get("values") or {}).items() if value is not None or key in ("category_id",)}
    parent_id = ctx.args.get("parent_id")
    _parent(ctx, None, parent_id)
    if parent_id and fields.get("rrule"):
        raise ValueError("重复任务不能成为子任务")
    values = validate(ctx, fields)
    if "title" not in values:
        raise ValueError("请填写任务标题")
    siblings = ctx.table("tasks").rows("{parent_id} IS ?", (parent_id,))
    values.update(id=ctx.new_id("sch"), parent_id=parent_id,
                  sort_order=max([row["sort_order"] for row in siblings], default=-1) + 1, created_at=stamp(ctx))
    ctx.table("tasks").insert(values)
    return {"item": present(ctx, get(ctx, values["id"]))}


def update(ctx):
    item = _open(ctx)
    changes = {key: value for key, value in (ctx.args.get("values") or {}).items()}
    values = validate(ctx, changes, item)
    if not values:
        raise ValueError("没有修改字段")
    if item["rrule"] and {"start_at", "duration_min", "plan_end"} & values.keys():
        raise ValueError("重复任务请使用单次或系列编辑")
    return {"item": present(ctx, save(ctx, item, values))}


def set_quadrant(ctx):
    item = _open(ctx)
    changes = {key: ctx.args[key] for key in ("importance", "priority") if ctx.args.get(key) is not None}
    return {"item": present(ctx, save(ctx, item, validate(ctx, changes, item)))}


def assign_category(ctx):
    item = _open(ctx)
    values = validate(ctx, {"category_id": ctx.args.get("category_id")}, item)
    return {"item": present(ctx, save(ctx, item, values))}


def validate_status(ctx, item, state):
    if state not in STATUSES:
        raise ValueError("无效任务状态")
    if state == item["status"]:
        return
    if item["status"] in ("completed", "cancelled") and state != "needs_action":
        raise ValueError("请先恢复到待完成")
    if state in ("in_progress", "completed") and blocked(ctx, item["id"]):
        raise ValueError("前继任务尚未完成或等待间隔未到")
    if state == "completed" and ctx.table("tasks").rows(
            "{parent_id}=? AND {archived_at} IS NULL AND {status} NOT IN ('completed','cancelled')", (item["id"],), limit=1):
        raise ValueError("仍有未完成子任务")


def set_status(ctx):
    item = _open(ctx)
    state = ctx.args["status"]
    if item["rrule"]:
        raise ValueError("重复任务请使用单次状态操作")
    validate_status(ctx, item, state)
    if state != item["status"]:
        item = save(ctx, item, {"status": state, "completed_at": stamp(ctx) if state == "completed" else None})
    return {"item": present(ctx, item)}


def _place(ctx, item, parent_id, anchor_id, placement):
    """Order against all siblings, including filtered-out tasks."""
    siblings = ctx.table("tasks").rows("{parent_id} IS ? AND {id}<>?", (parent_id, item["id"]),
                                       order="{sort_order}, {created_at}, {id}")
    index = len(siblings)
    if anchor_id is not None:
        index = next((i for i, row in enumerate(siblings) if row["id"] == anchor_id), -1)
        if index < 0 or siblings[index]["archived_at"]:
            raise Conflict("目标任务已移动或归档，请重新选择")
        if placement == "after":
            index += 1
    siblings.insert(index, item)
    for rank, sibling in enumerate(siblings):
        save(ctx, sibling, {"parent_id": parent_id, "sort_order": rank})
    return get(ctx, item["id"])


def _dependency_across(ctx, task_id, parent_id):
    return ctx.sql(
        "WITH RECURSIVE branch(id) AS (SELECT ? UNION SELECT t.{tasks.id} FROM {tasks} t JOIN branch b ON t.{tasks.parent_id}=b.id), "
        "ancestors(id) AS (SELECT ? UNION SELECT t.{tasks.parent_id} FROM {tasks} t JOIN ancestors a ON t.{tasks.id}=a.id) "
        "SELECT 1 AS hit FROM {dependencies} WHERE ({dependencies.predecessor_id} IN branch AND {dependencies.successor_id} IN ancestors) "
        "OR ({dependencies.predecessor_id} IN ancestors AND {dependencies.successor_id} IN branch) LIMIT 1", (task_id, parent_id))


def _move(ctx, item, parent, anchor, placement, rank=None):
    if item["rrule"] and parent != item["parent_id"]:
        raise ValueError("重复任务不参与组合")
    _parent(ctx, item["id"], parent)
    if parent is not None and parent != item["parent_id"] and _dependency_across(ctx, item["id"], parent):
        raise ValueError("移动后父子任务之间会存在前后继关系，请先处理依赖")
    if anchor is not None or (parent != item["parent_id"] and rank is None):
        return _place(ctx, item, parent, anchor, placement)
    rank = item["sort_order"] if rank is None else rank
    if type(rank) not in (int, float) or not math.isfinite(rank):
        raise ValueError("无效排序")
    return save(ctx, item, {"parent_id": parent, "sort_order": rank})


def reparent(ctx):
    item = _open(ctx)
    return {"item": present(ctx, _move(ctx, item, ctx.args.get("parent_id"), None, None, ctx.args.get("sort_order")))}


def reorder(ctx):
    """Dropped on another task: above or below it, or inside it as its last child."""
    item = _open(ctx)
    anchor, placement = ctx.args["anchor_id"], ctx.args["placement"]
    if anchor == item["id"]:
        raise ValueError("请指定其他任务及其上方或下方")
    if placement == "inside":
        return {"item": present(ctx, _move(ctx, item, anchor, None, None))}
    target = get(ctx, anchor)
    return {"item": present(ctx, _move(ctx, item, target["parent_id"], anchor, placement))}


def _each_in_subtree(ctx, item, archived_at):
    for key in subtree(ctx, item["id"]):
        save(ctx, get(ctx, key), {"archived_at": archived_at})
    return get(ctx, item["id"])


def archive(ctx):
    return {"item": present(ctx, _each_in_subtree(ctx, _open(ctx), stamp(ctx)))}


def restore(ctx):
    return {"item": present(ctx, _each_in_subtree(ctx, ctx.this, None))}


def delete(ctx):
    item = _open(ctx)
    if item["rrule"]:
        raise ValueError("重复任务请使用系列删除")
    mode = ctx.args.get("mode") or "promote"
    keys = subtree(ctx, item["id"]) if mode == "subtree" else [item["id"]]
    if ctx.sql("SELECT 1 AS hit FROM {worklog} WHERE {worklog.task_id} IN (SELECT value FROM json_each(?)) LIMIT 1",
               (json.dumps(keys),)):
        raise ValueError("已有执行记录，请归档任务")
    tasks = ctx.table("tasks")
    if mode == "promote":
        siblings = tasks.rows("{parent_id} IS ?", (item["parent_id"],), order="{sort_order}, {created_at}, {id}")
        children = tasks.rows("{parent_id}=?", (item["id"],), order="{sort_order}, {created_at}, {id}")
        promoted = []
        for sibling in siblings:
            promoted.extend(children if sibling["id"] == item["id"] else [sibling])
        for rank, child in enumerate(promoted):
            save(ctx, child, {"parent_id": item["parent_id"], "sort_order": rank})
    for key in reversed(keys):
        for row in ctx.table("occurrences").rows("{item_id}=?", (key,)):
            ctx.table("occurrences").delete({"item_id": key, "original_at": row["original_at"]})
        tasks.delete(key)
    return {"deleted": keys}


def _active_tag(ctx, tag_id):
    tag = ctx.table("tags").get(tag_id)
    if tag is None or tag["status"] != "active":
        raise ValueError("标签不存在或已归档")


def add_tag(ctx):
    item = _open(ctx)
    tag = ctx.args["tag_id"]
    _active_tag(ctx, tag)
    if ctx.table("taskTags").get({"task_id": item["id"], "tag_id": tag}) is None:
        ctx.table("taskTags").insert({"task_id": item["id"], "tag_id": tag})
        item = touch(ctx, item)
    return {"item": present(ctx, item)}


def remove_tag(ctx):
    item = _open(ctx)
    if ctx.table("taskTags").delete({"task_id": item["id"], "tag_id": ctx.args["tag_id"]}):
        item = touch(ctx, item)
    return {"item": present(ctx, item)}


def add_dependency(ctx):
    item = _open(ctx)
    other = get(ctx, ctx.args["successor_id"])
    if item["rrule"] or other["rrule"] or item["id"] == other["id"] or other["id"] in subtree(ctx, item["id"]) \
            or item["id"] in subtree(ctx, other["id"]):
        raise ValueError("重复任务、自身或祖先后代不能建立依赖")
    loop = ctx.sql("WITH RECURSIVE reachable(id) AS (SELECT ? UNION SELECT d.{dependencies.successor_id} FROM {dependencies} d "
                   "JOIN reachable r ON d.{dependencies.predecessor_id}=r.id) SELECT 1 AS hit FROM reachable WHERE id=?",
                   (other["id"], item["id"]))
    if loop:
        raise ValueError("依赖关系不能形成环")
    lag = ctx.args.get("lag_min") or 0
    if lag < 0:
        raise ValueError("等待分钟必须非负整数")
    ctx.table("dependencies").insert({"predecessor_id": item["id"], "successor_id": other["id"], "lag_min": lag,
                                      "created_at": stamp(ctx)})
    touch(ctx, other)
    return {"item": present(ctx, touch(ctx, item))}


def remove_dependency(ctx):
    item = _open(ctx)
    other = get(ctx, ctx.args["successor_id"])
    if ctx.table("dependencies").delete({"predecessor_id": item["id"], "successor_id": other["id"]}):
        touch(ctx, other)
        item = touch(ctx, item)
    return {"item": present(ctx, item)}
