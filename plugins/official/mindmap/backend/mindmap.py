"""study.mindmap: knowledge nodes as a tree. Cards in the same table belong to study.review and are not shown here."""
from __future__ import annotations

from tree_operations import descendants, validate_move

NODES = "{item_type}<>'card' AND {status}='active'"


def _stamp(ctx):
    return ctx.now.strftime("%Y-%m-%d %H:%M:%S")


def _node(ctx, key):
    row = ctx.table("nodes").get(key)
    if row is None or row["item_type"] == "card" or row["status"] != "active":
        raise LookupError("节点不存在、已停用或是卡片")
    return row


def _siblings(ctx, parent_id, without=None):
    return ctx.table("nodes").rows("{parent_id} IS ? AND {status}='active' AND {id} IS NOT ?", (parent_id, without),
                                   order="{sort_order}, {title}, {id}")


def _renumber(ctx, ordered):
    for position, row in enumerate(ordered, start=1):
        if row["sort_order"] != position:
            ctx.table("nodes").update(row["id"], {"sort_order": position})


def listing(ctx):
    """Active nodes in display order, optionally limited to one branch."""
    rows = ctx.table("nodes").rows(NODES, order="{sort_order}, {title}, {id}")
    root = ctx.args.get("root_id")
    if root:
        keep = {root}
        keep.update(row["id"] for row in descendants(rows, parent_id=root))
        rows = [row for row in rows if row["id"] in keep]
    return {"schema": "study.mindmap/v3", "nodes": rows}


def create(ctx):
    title = (ctx.args["title"] or "").strip()
    if not title or len(title) > 500:
        raise ValueError("标题必填且不超过 500 字符")
    after = ctx.args.get("after_id")
    parent = ctx.args.get("parent_id")
    if after:
        parent = _node(ctx, after)["parent_id"]
    elif parent:
        _node(ctx, parent)
    siblings = _siblings(ctx, parent)
    identifier = ctx.new_id("node")
    row = ctx.table("nodes").insert({"id": identifier, "parent_id": parent, "title": title,
                                     "content_md": ctx.args.get("content_md") or "",
                                     "sort_order": (max([r["sort_order"] for r in siblings], default=0) + 1),
                                     "created_at": _stamp(ctx)})
    if after:
        index = next(i for i, r in enumerate(siblings) if r["id"] == after) + 1
        siblings.insert(index, row)
        _renumber(ctx, siblings)
    return {"node": ctx.table("nodes").get(identifier)}


def edit(ctx):
    node = ctx.this
    values = {}
    if ctx.args.get("title") is not None:
        title = ctx.args["title"].strip()
        if not title or len(title) > 500:
            raise ValueError("标题必填且不超过 500 字符")
        values["title"] = title
    if ctx.args.get("content_md") is not None:
        values["content_md"] = ctx.args["content_md"]
    if not values:
        raise ValueError("没有修改")
    return {"node": ctx.table("nodes").update(node["id"], values)}


def move(ctx):
    """Dropped on another node: before or after it, or inside it as the last child; on the canvas: to the root."""
    node, zone, anchor = ctx.this, ctx.args["zone"], ctx.args.get("anchor_id")
    if node["item_type"] == "card":
        raise ValueError("卡片请在复习里整理")
    if zone == "root":
        parent, before = None, None
    else:
        if not anchor or anchor == node["id"]:
            raise ValueError("移动操作必须指定不同的目标节点")
        target = _node(ctx, anchor)
        parent, before = (target["id"], None) if zone == "inside" else (target["parent_id"], target)
    nodes = ctx.table("nodes")

    def parent_of(key):
        row = nodes.get(key)
        if row is None:
            raise ValueError("目标节点的上级不存在")
        return row["parent_id"]

    validate_move(node["id"], parent, parent_of, cycle_message="不能将节点移动到自身或其后代下")
    siblings = _siblings(ctx, parent, node["id"])
    index = len(siblings)
    if before is not None:
        index = next(i for i, r in enumerate(siblings) if r["id"] == before["id"]) + (1 if zone == "after" else 0)
    if parent != node["parent_id"]:
        node = ctx.table("nodes").update(node["id"], {"parent_id": parent, "sort_order": 0})
    siblings.insert(index, node)
    _renumber(ctx, siblings)
    return {"node": ctx.table("nodes").get(node["id"])}


def delete(ctx):
    """Delete one node (its children move up) or the whole branch. Cards under it keep the branch."""
    node, mode = ctx.this, ctx.args["mode"]
    nodes = ctx.table("nodes")
    if mode == "recursive":
        keys, frontier = [node["id"]], [node["id"]]
        seen = {node["id"]}
        while frontier:
            for child in nodes.rows("{parent_id}=?", (frontier.pop(),)):
                if child["item_type"] == "card":
                    raise ValueError("分支下还有卡片，请先在复习里移走或删除")
                if child["id"] in seen:
                    raise ValueError("父子关系存在循环，无法删除分支")
                seen.add(child["id"])
                keys.append(child["id"])
                frontier.append(child["id"])
        for key in reversed(keys):
            nodes.delete(key)
        return {"deleted": keys}
    for child in nodes.rows("{parent_id}=?", (node["id"],)):
        nodes.update(child["id"], {"parent_id": node["parent_id"]})
    nodes.delete(node["id"])
    return {"deleted": [node["id"]]}
