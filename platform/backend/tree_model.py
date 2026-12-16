"""Normalize tabular adjacency data and validate a bounded tree or forest."""

import math


class TreeValidationError(ValueError):
    """Stable machine code without changing existing human-readable diagnostics."""
    def __init__(self, message, code, path="/rows"):
        super().__init__(message)
        self.code, self.path = code, path


def tree_result(result, settings=None):
    if result.get("truncated") or len(result["rows"]) > 5000:
        raise ValueError("树查询超过 5000 个节点，请缩小 SQL 范围；不允许截断校验")
    settings = settings or {}
    if not isinstance(settings, dict):
        raise ValueError("树设置必须是对象")
    mapping = settings.get("tree", {})
    if not isinstance(mapping, dict):
        raise ValueError("tree 字段映射必须是对象")
    fields = {"id": mapping.get("id", "node_id"), "parent": mapping.get("parent", "parent_id"), "title": mapping.get("title", "title")}
    columns = result["columns"]
    for role, column in fields.items():
        if not isinstance(column, str) or column not in columns:
            raise TreeValidationError(f"树映射 {role} 缺少结果字段：{column}", "TREE_FIELD_MISSING", "/mapping/" + role)
    if len(set(fields.values())) != 3:
        raise ValueError("节点、父节点和标题必须映射到不同列")
    details = mapping.get("details")
    if details is None:
        content_column = next((column for column in ("content_md", "answer_md", "back") if column in columns), None)
        details = [{"column": content_column, "label": "节点内容", "format": "markdown"}] if content_column else []
    if not isinstance(details, list) or len(details) > 16:
        raise ValueError("详情模块必须是数组且最多 16 个")
    normalized_details = []
    for detail in details:
        if not isinstance(detail, dict) or detail.get("column") not in columns:
            raise ValueError("详情模块必须指定存在的结果列")
        style = detail.get("format", "markdown")
        if style not in {"markdown", "text"}:
            raise ValueError("详情格式只支持 markdown 或 text")
        normalized_details.append({"column": detail["column"], "label": str(detail.get("label") or detail["column"]), "format": style})
    policy = mapping.get("orphans", "error")
    if policy not in {"error", "root"}:
        raise ValueError("孤立父节点策略必须是 error 或 root")

    def identifier(value, *, parent=False):
        if value is None or value == "":
            if parent:
                return None
            raise TreeValidationError("树节点 ID 不能为空", "TREE_ID_EMPTY")
        if isinstance(value, bool) or not isinstance(value, (str, int, float)):
            raise TreeValidationError("树节点 ID 必须为文本或有限数字", "TREE_ID_INVALID")
        if isinstance(value, float):
            if not math.isfinite(value):
                raise TreeValidationError("树节点 ID 必须为有限数字", "TREE_ID_INVALID")
            if value.is_integer():
                value = int(value)
        key = str(value)
        if not key.strip():
            raise TreeValidationError("树节点 ID 不能为空白", "TREE_ID_EMPTY")
        return key

    nodes = {}
    for source in result["rows"]:
        key = identifier(source[fields["id"]])
        if key in nodes:
            raise TreeValidationError(f"树节点 ID 重复或存在多个父节点：{key}", "TREE_ID_DUPLICATE")
        title = source[fields["title"]]
        if not isinstance(title, str) or not title.strip():
            raise TreeValidationError(f"树节点标题必须是非空文本：{key}", "TREE_TITLE_INVALID")
        nodes[key] = {**source, "id": key, "node_id": key, "parent_id": identifier(source[fields["parent"]], parent=True), "title": title, "data": source, "children": []}
    warnings = []
    for node in nodes.values():
        parent = node["parent_id"]
        if parent is not None and parent not in nodes:
            if policy == "error":
                raise TreeValidationError(f"节点 {node['id']} 的父节点 {parent} 不在结果中；调整查询或明确选择提升为根", "TREE_PARENT_MISSING")
            warnings.append(f"节点 {node['id']} 的父节点 {parent} 缺失，已提升为根")
            node["parent_id"] = None
    depths = {}
    for key in nodes:
        chain, visited = [], set()
        current = key
        while current is not None and current not in depths:
            if current in visited:
                raise TreeValidationError(f"树节点存在循环：{current}", "TREE_CYCLE")
            visited.add(current)
            chain.append(current)
            if len(chain) > 256:
                raise TreeValidationError("树深度超过 256 层，请选择更小的范围", "TREE_DEPTH_EXCEEDED")
            current = nodes[current]["parent_id"]
        depth = depths.get(current, 0)
        for current in reversed(chain):
            depth += 1
            if depth > 256:
                raise TreeValidationError("树深度超过 256 层，请选择更小的范围", "TREE_DEPTH_EXCEEDED")
            depths[current] = depth
    roots = []
    for node in nodes.values():
        parent = node["parent_id"]
        (roots if parent is None else nodes[parent]["children"]).append(node)
    rows = [{**node["data"], "node_id": node["id"], "parent_id": node["parent_id"], "title": node["title"], **{f"detail_{index + 1}": node["data"].get(detail["column"]) for index, detail in enumerate(normalized_details)}} for node in nodes.values()]
    return {"columns": list(dict.fromkeys(["node_id", "parent_id", "title", *columns, *[f"detail_{index + 1}" for index in range(len(normalized_details))]])), "rows": rows, "roots": roots, "node_count": len(nodes), "detail_fields": normalized_details, "truncated": False, "validation": {"valid": True, "kind": "empty" if not roots else "tree" if len(roots) == 1 else "forest", "root_count": len(roots), "max_depth": max(depths.values(), default=0), "warnings": warnings}}
