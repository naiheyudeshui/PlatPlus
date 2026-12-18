"""REQ-APP-002: a local requirement tree with host-managed evidence references."""

from requirements_core import (NODE_ID, append_discussion, discussion_conclusion, discussion_rounds,
                               metadata_references, migrate_open_question, new_question, parse_metadata,
                               update_metadata)
from tree_operations import descendants, validate_move


QUESTION_PREFIX = {"OPEN": "[待定]", "RESOLVED": "[已答]", "CLOSED": "[已回收]"}


def _title(title):
    title = title.strip()
    if not title or len(title) > 500:
        raise ValueError("标题需要 1 至 500 个字符")
    return title


def _body(content, identifier, parent):
    if len(content) > 200000:
        raise ValueError("正文最多 200000 个字符")
    if identifier.startswith("Q-"):
        meta = parse_metadata(content)
        if not meta or meta["req_id"] != identifier or meta.get("node_type") != "QUESTION" or meta.get("parent") != parent:
            raise ValueError("问题正文的编号、类型和父需求需与记录一致")
        if meta.get("status") not in QUESTION_PREFIX:
            raise ValueError("问题阶段须为 OPEN、RESOLVED 或 CLOSED")
        discussion_rounds(content, meta)
    return content


def _question_title(title, content):
    for prefix in QUESTION_PREFIX.values():
        if title.startswith(prefix):
            title = title.removeprefix(prefix).lstrip()
            break
    return _title(f"{QUESTION_PREFIX[parse_metadata(content)['status']]} {_title(title)}")


def list_trees(ctx):
    return {"trees": ctx.table("trees").rows(order="({source_config_id} IS NULL), {title}, {id}")}


def create_tree(ctx):
    row = ctx.table("trees").insert({"id": ctx.new_id("reqtree"), "title": _title(ctx.args["title"])})
    return {"tree": row}


def list_nodes(ctx):
    rows = ctx.table("nodes").rows("{tree_id} = ?", (ctx.args["tree_id"],),
                                  order="({position} IS NULL), {position}, {req_id}")
    ordered = [_summary(row) for row in descendants(rows, key="req_id")]
    if len(ordered) != len(rows):
        raise ValueError('有需求无法从树根访问')
    return {"nodes": ordered}


def reference_summary(row, now):
    """Only disclose the identifier's own phase, never discussion or metadata."""
    summary = {"title": row["title"]}
    try:
        meta = parse_metadata(row["content_md"])
    except ValueError:
        return summary
    if meta and meta["req_id"] == row["req_id"] and isinstance(meta.get("status"), str):
        summary["status"] = meta["status"]
    return summary


def _summary(row):
    content = row["content_md"]
    try:
        meta = parse_metadata(content)
    except ValueError:
        if row["req_id"].startswith("Q-"):
            raise
        meta = None
    if meta and meta["req_id"] == row["req_id"] and isinstance(meta.get("status"), str):
        row = {**row, "status": meta["status"]}
    if row["req_id"].startswith("Q-"):
        if meta and meta.get("node_type") == "QUESTION" and meta.get("status") == "OPEN":
            content = migrate_open_question(content)
        rounds = discussion_rounds(content)
        if rounds:
            return {**row, "discussion": rounds, "questionStatus": meta.get("status"),
                    "discussionConclusion": discussion_conclusion(content)}
        if meta and meta.get('status') in QUESTION_PREFIX and meta.get('question'):
            return {**row, 'discussion': [{'number': 1, 'question': str(meta['question']),
                                           'reply': str(meta.get('answer') or ''), 'response': ''}],
                    'questionStatus': meta['status'], 'discussionConclusion': discussion_conclusion(content)
                    or str(meta.get('decision') or '')}
    return row


def create_node(ctx):
    """Create a requirement in the selected tree. Its stable req_id is the record key."""
    req_id, tree = ctx.args["req_id"], ctx.args["tree_id"]
    if len(req_id) > 80 or not NODE_ID.fullmatch(req_id):
        raise ValueError("编号格式例如 REQ-APP-001 或 Q-APP-001，最多 80 个字符")
    nodes = ctx.table("nodes")
    if nodes.get(req_id, raw=True) is not None:
        raise ValueError(f"需求编号 {req_id} 已存在")
    parent = ctx.args.get("parent_id")
    if ctx.table("trees").get(tree) is None:
        raise ValueError("需求树不存在")
    if parent:
        row = nodes.get(parent, raw=True)
        if row is None or row["tree_id"] != tree:
            raise ValueError("父需求必须在同一棵树中")
    content = ctx.args.get("content_md", "")
    title = _title(ctx.args["title"])
    if req_id.startswith("Q-"):
        if not parent:
            raise ValueError("请为讨论问题选择父需求")
        if not parse_metadata(content):
            content = new_question(req_id, parent, content)
    content = _body(content, req_id, parent)
    if req_id.startswith("Q-"):
        title = _question_title(title, content)
    row = nodes.insert({"req_id": req_id, "tree_id": tree, "parent_id": parent,
                        "title": title, "content_md": content})
    return {"node": _summary(row)}


def edit_node(ctx):
    """Save the title and Markdown after the host has checked the read revision."""
    identifier, parent = ctx.this["req_id"], ctx.this["parent_id"]
    body = _body(ctx.args["content_md"], identifier, parent)
    if identifier.startswith("Q-") and discussion_rounds(ctx.this["content_md"]) and not discussion_rounds(body):
        raise ValueError("请保留已有的讨论轮次格式")
    title = _question_title(ctx.args["title"].strip(), body) if identifier.startswith("Q-") else _title(ctx.args["title"])
    row = ctx.table("nodes").update(identifier, {"title": title, "content_md": body})
    return {"node": _summary(row)}


def move_node(ctx):
    """Place a requirement under another node in its current tree."""
    current = ctx.this
    identifier, tree = current["req_id"], current["tree_id"]
    parent = ctx.args.get("parent_id")
    if identifier.startswith("Q-") and not parent:
        raise ValueError("讨论问题需要保留父需求")
    if parent == current["parent_id"]:
        return {"node": _summary(current)}
    nodes = ctx.table("nodes")

    def parent_of(key):
        target = nodes.get(key, raw=True)
        if target is None or target["tree_id"] != tree:
            raise ValueError("父需求必须在同一棵树中")
        return target["parent_id"]

    validate_move(identifier, parent, parent_of, cycle_message="不能移动到自身或自己的后代下")
    content = current["content_md"]
    if parse_metadata(content):
        content = update_metadata(content, parent=parent)
    result = nodes.update(identifier, {"parent_id": parent, "position": None,
                                       "content_md": _body(content, identifier, parent)})
    return {"node": _summary(result)}


def delete_node(ctx):
    """Delete one unlinked leaf after the user explicitly confirms."""
    current = ctx.this
    identifier = current["req_id"]
    if ctx.args["confirm"] is not True:
        raise ValueError("请先确认删除这条需求")
    if identifier.startswith("Q-"):
        raise ValueError("需保留问题的讨论记录")
    nodes = ctx.table("nodes")
    if nodes.rows("{parent_id}=?", (identifier,), limit=1, raw=True):
        raise ValueError("请先移走该需求下的子节点")
    if current.get("evidence") not in (None, "", "[]"):
        raise ValueError("该需求还有来源关联，请先解除关联")
    for node in nodes.rows("{req_id}<>?", (identifier,), raw=True):
        if metadata_references(parse_metadata(node["content_md"]) or {}, identifier):
            raise ValueError(f"{node['req_id']} 仍引用 {identifier}")
    nodes.delete(identifier)
    return {"deleted": identifier}


def append_round(ctx):
    identifier = ctx.this["req_id"]
    content = migrate_open_question(ctx.this["content_md"])
    content = append_discussion(content, ctx.args["section"], ctx.args["text"], ctx.args["round"])
    values = {"content_md": _body(content, identifier, ctx.this["parent_id"])}
    if ctx.args["section"] == "conclusion":
        values["title"] = _question_title(ctx.this["title"], content)
    row = ctx.table("nodes").update(identifier, values)
    return {"node": _summary(row)}
