"""Host-independent plugin placement, saved SQL modules and bounded queries."""

from __future__ import annotations

import copy
import json
import math
import sqlite3
import time
import uuid


class ConflictError(ValueError):
    pass


def ensure_storage(con):
    con.execute("CREATE TABLE IF NOT EXISTS workbench_plugin_layout (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, value TEXT NOT NULL)")
    con.execute("""CREATE TABLE IF NOT EXISTS workbench_plugin_config (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, module_id TEXT NOT NULL,
        name TEXT NOT NULL, sql TEXT NOT NULL, parameters TEXT NOT NULL DEFAULT '{}',
        settings TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1,
        contract_version TEXT NOT NULL DEFAULT '',
        deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    if "contract_version" not in {row["name"] for row in con.execute("PRAGMA table_info(workbench_plugin_config)")}:
        con.execute("ALTER TABLE workbench_plugin_config ADD COLUMN contract_version TEXT NOT NULL DEFAULT ''")


BSP_SCHEMA = "workbench.layout.bsp/v1"
BSP_MIN_RATIO = 0.04
BSP_MAX_RATIO = 0.96

# Product hooks.  The shared host knows no product plugin ids: a product
# registers the tree a fresh workspace starts with, and how leaves of retired
# plugins are rewritten when a persisted layout is read.
_DEFAULT_LAYOUT = {"tree": None}
_LEAF_MIGRATIONS = {}


def set_default_layout(tree):
    _DEFAULT_LAYOUT["tree"] = copy.deepcopy(tree)


def register_leaf_migration(plugin_id, build):
    """`build(leaf)` returns the node that replaces a leaf of `plugin_id`."""
    _LEAF_MIGRATIONS[plugin_id] = build


def bsp_leaf(plugin_id, instance_id=None):
    instance_id = instance_id or f"{plugin_id}#1"
    return {"kind": "leaf", "id": f"leaf-{instance_id}", "pluginId": plugin_id, "instanceId": instance_id}


def bsp_split(first, second, orientation="vertical", ratio=0.5):
    return {"kind": "split", "id": f"split-{first['id']}-{second['id']}", "orientation": orientation, "ratio": ratio, "first": first, "second": second}


def _tree_from_legacy_value(raw):
    """One-time migration input: the pre-BSP region envelope.

    It was either a bare `{top: [...], ...}` group map or `{groups, tree}`.
    A stored tree wins; otherwise placed plugins become a left-to-right row.
    """
    if not isinstance(raw, dict):
        return None
    if isinstance(raw.get("groups"), dict) and raw.get("tree") is not None:
        return raw["tree"]
    groups = raw.get("groups") if isinstance(raw.get("groups"), dict) else raw
    leaves, seen = [], set()
    for group in ("top", "upper", "bottom", "left", "right"):
        values = groups.get(group)
        for plugin_id in values if isinstance(values, list) else []:
            if plugin_id not in seen:
                seen.add(plugin_id)
                leaves.append(bsp_leaf(plugin_id))
    return _balanced(leaves)


def _balanced(leaves, orientation="vertical"):
    """Halve the list recursively, alternating split direction."""
    if not leaves:
        return None
    if len(leaves) == 1:
        return leaves[0]
    middle = (len(leaves) + 1) // 2
    other = "horizontal" if orientation == "vertical" else "vertical"
    return bsp_split(_balanced(leaves[:middle], other), _balanced(leaves[middle:], other), orientation, middle / len(leaves))


def _migrate_leaves(node):
    if not isinstance(node, dict):
        return node
    if node.get("kind") == "leaf":
        build = _LEAF_MIGRATIONS.get(node.get("pluginId"))
        return _migrate_leaves(build(node)) if build else node
    if node.get("kind") == "split":
        return {**node, "first": _migrate_leaves(node.get("first")), "second": _migrate_leaves(node.get("second"))}
    return node


def _prune_leaves(node, plugin_ids):
    """Drop leaves whose plugin is gone or disabled; a split with one child collapses."""
    if not isinstance(node, dict):
        return None
    if node.get("kind") == "leaf":
        return node if (node.get("pluginId") is None and node.get("instanceId") is None) or node.get("pluginId") in plugin_ids else None
    if node.get("kind") != "split":
        return node
    first = _prune_leaves(node.get("first"), plugin_ids)
    second = _prune_leaves(node.get("second"), plugin_ids)
    if first is None or second is None:
        return first or second
    return {**node, "first": first, "second": second}


def validate_bsp_tree(tree, plugin_ids):
    """Validate a persisted BSP tree at the host boundary."""
    errors, node_ids, instance_ids, leaves = [], set(), set(), []

    def visit(node):
        if not isinstance(node, dict):
            errors.append("BSP node must be an object")
            return
        node_id = node.get("id")
        if not isinstance(node_id, str) or not node_id or node_id in node_ids:
            errors.append(f"duplicate or missing node id: {node_id or '<empty>'}")
        node_ids.add(node_id)
        if node.get("kind") == "leaf":
            plugin_id, instance_id = node.get("pluginId"), node.get("instanceId")
            if plugin_id is None and instance_id is None:
                leaves.append(node)
                return
            if not isinstance(plugin_id, str) or plugin_id not in plugin_ids:
                errors.append(f"unknown plugin: {plugin_id}")
            if not isinstance(instance_id, str) or not instance_id or instance_id in instance_ids:
                errors.append(f"duplicate or missing instanceId: {instance_id or '<empty>'}")
            instance_ids.add(instance_id)
            leaves.append(node)
            return
        if node.get("kind") != "split":
            errors.append(f"invalid node kind: {node.get('kind')}")
            return
        if node.get("orientation") not in {"horizontal", "vertical"}:
            errors.append(f"invalid orientation: {node_id}")
        try:
            ratio = float(node.get("ratio"))
            if not BSP_MIN_RATIO <= ratio <= BSP_MAX_RATIO:
                errors.append(f"invalid ratio: {node_id}")
        except (TypeError, ValueError):
            errors.append(f"invalid ratio: {node_id}")
        visit(node.get("first"))
        visit(node.get("second"))

    if tree is not None:
        visit(tree)
    return {"valid": not errors, "errors": errors, "leaves": leaves}


def _enabled_ids(plugins):
    return {plugin["id"] for plugin in plugins if plugin.get("state", "enabled") == "enabled"}


def _write_layout(con, revision, tree, *, insert=False):
    value = json.dumps({"schema": BSP_SCHEMA, "tree": tree}, ensure_ascii=False)
    if insert:
        con.execute("INSERT INTO workbench_plugin_layout(id,revision,value) VALUES (1,?,?)", (revision, value))
    else:
        con.execute("UPDATE workbench_plugin_layout SET revision=?,value=? WHERE id=1", (revision, value))


def resolve_bsp_tree(raw, plugins):
    """Resolve a stored layout value into the tree to show (any host storage).

    `raw` is the stored value: None (nothing stored yet), the BSP envelope
    `{schema, tree}`, or a legacy region envelope.  Returns
    `(tree, rewrite, legacy)`; `rewrite` is true when the stored value has to
    be replaced (default layout, legacy envelope, retired, removed or
    disabled plugin leaves).
    """
    enabled = _enabled_ids(plugins)
    if raw is None:
        return _prune_leaves(_migrate_leaves(copy.deepcopy(_DEFAULT_LAYOUT["tree"])), enabled), True, False
    legacy = not (isinstance(raw, dict) and raw.get("schema") == BSP_SCHEMA and "groups" not in raw)
    stored = _tree_from_legacy_value(raw) if legacy else raw.get("tree")
    tree = _prune_leaves(_migrate_leaves(stored), enabled)
    return tree, legacy or tree != stored, legacy


def bsp_layout_state(con, plugins):
    """Read the persisted BSP tree; it is the only layout authority.

    Reading rewrites the row only when `resolve_bsp_tree` says so, and then
    bumps the revision once.
    """
    ensure_storage(con)
    row = con.execute("SELECT revision,value FROM workbench_plugin_layout WHERE id=1").fetchone()
    raw = None if row is None else (json.loads(row["value"]) if isinstance(row["value"], str) else row["value"])
    # Layout migration never changes installation/permission state.
    tree, rewrite, _legacy = resolve_bsp_tree(raw, plugins)
    if row is None:
        _write_layout(con, 0, tree, insert=True)
        return {"schema": BSP_SCHEMA, "revision": 0, "tree": tree}
    revision = row["revision"]
    if rewrite:
        revision += 1
        _write_layout(con, revision, tree)
    return {"schema": BSP_SCHEMA, "revision": revision, "tree": tree}


def check_bsp_tree(tree, plugins):
    """Raise ValueError unless `tree` only places enabled plugins."""
    checked = validate_bsp_tree(tree, _enabled_ids(plugins))
    if not checked["valid"]:
        raise ValueError("无效的 BSP 布局: " + "; ".join(checked["errors"]))


def apply_bsp_layout(con, plugins, payload):
    current = bsp_layout_state(con, plugins)
    if payload.get("revision") != current["revision"]:
        raise ConflictError("插件布局已被其他窗口修改，请刷新后重试")
    if payload.get("schema", BSP_SCHEMA) != BSP_SCHEMA:
        raise ValueError("不支持的 BSP 布局 schema")
    tree = payload.get("tree")
    check_bsp_tree(tree, plugins)
    revision = current["revision"] + 1
    _write_layout(con, revision, tree)
    return {"schema": BSP_SCHEMA, "revision": revision, "tree": tree}


class QueryLimitError(ValueError):
    """A bounded query could not finish; its partial result is not validated."""


def query_rows(con, sql, parameters=None, *, limit=200, seconds=2, byte_limit=1048576, resource_authorizer=None):
    if not isinstance(sql, str) or not sql.strip() or len(sql) > 100000:
        raise ValueError("请填写单条只读 SQL（最长 100000 字符）")
    if parameters is not None and not isinstance(parameters, dict):
        raise ValueError("参数必须是对象")
    allowed = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE}
    deadline = time.monotonic() + seconds
    def authorize(action, first, second, database, trigger):
        if action == sqlite3.SQLITE_FUNCTION and str(second or first).lower() in {"load_extension", "readfile", "writefile"}:
            return sqlite3.SQLITE_DENY
        if action not in allowed:
            return sqlite3.SQLITE_DENY
        if resource_authorizer is not None:
            return resource_authorizer(action, first, second, database, trigger)
        return sqlite3.SQLITE_OK
    original = con.execute("PRAGMA query_only").fetchone()[0]
    con.execute("PRAGMA query_only=ON")
    from access_guard import saved_query
    scope = saved_query(con)
    scope.__enter__()
    con.set_authorizer(authorize)
    con.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
    try:
        cursor = con.execute(sql, parameters or {})
        names = [column[0] for column in cursor.description or []]
        if not names or len(names) != len(set(names)):
            raise ValueError("SQL 必须返回名称不重复的列")
        rows = []
        size = 0
        for row in cursor:
            if len(rows) >= limit:
                return {"columns": names, "rows": rows, "truncated": True}
            item = dict(row)
            size += len(json.dumps(item, ensure_ascii=False, allow_nan=False).encode())
            if size > byte_limit or time.monotonic() > deadline:
                raise QueryLimitError("查询超出时间或结果大小限制，请缩小范围")
            rows.append(item)
        return {"columns": names, "rows": rows, "truncated": False}
    except sqlite3.Error as error:
        if getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_INTERRUPT:
            raise QueryLimitError("查询超时，请缩小范围") from error
        raise ValueError(f"SQL 校验失败或查询超时：{error}") from error
    finally:
        scope.__exit__(None, None, None)
        con.set_authorizer(None)
        con.set_progress_handler(None, 0)
        con.execute(f"PRAGMA query_only={int(original)}")


def validate_result(result, contract):
    if contract == "tree-nodes/v1":
        from tree_model import tree_result
        tree_result(result)
        return result
    required = {"review-cards/v1": {"card_id", "question", "answer"}, "tree-nodes/v1": {"node_id", "parent_id", "title"}}
    missing = required.get(contract, set()) - set(result["columns"])
    if missing:
        raise ValueError("缺少结果字段：" + ", ".join(sorted(missing)))
    if contract == "scalar-number/v1":
        if result["truncated"] or len(result["rows"]) != 1 or len(result["columns"]) != 1:
            raise ValueError("指标 SQL 必须返回一行一列数字")
        value = next(iter(result["rows"][0].values()))
        if type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError("指标结果必须是有限数字")
    return result


def seed_configs(con, plugin_id, module_id, defaults):
    ensure_storage(con)
    for item in defaults:
        con.execute("INSERT OR IGNORE INTO workbench_plugin_config (id,plugin_id,module_id,name,sql,parameters,settings,contract_version) VALUES (?,?,?,?,?,?,?,?)", (
            item["id"], plugin_id, module_id, item["name"], item["sql"], json.dumps(item.get("parameters", {})), json.dumps(item.get("settings", {})), item.get("contract_version", "")))
    from plugin_units import register_config
    for item in configs(con,plugin_id,module_id):
        register_config(con,item)


def config_dict(row):
    item = dict(row)
    for field in ("parameters", "settings"):
        item[field] = json.loads(item[field])
    return item


def configs(con, plugin_id, module_id):
    ensure_storage(con)
    return [config_dict(row) for row in con.execute("SELECT * FROM workbench_plugin_config WHERE plugin_id=? AND module_id=? AND deleted=0 ORDER BY name,id", (plugin_id, module_id))]


def save_config(con, plugin_id, module_id, payload):
    ensure_storage(con)
    key = payload.get("id") or uuid.uuid4().hex
    previous = con.execute("SELECT * FROM workbench_plugin_config WHERE id=?", (key,)).fetchone()
    if previous and (previous["plugin_id"] != plugin_id or previous["module_id"] != module_id):
        raise ValueError("配置不属于此插件模块")
    if previous and (previous["deleted"] or previous["revision"] != payload.get("revision")):
        raise ConflictError("配置已变更或删除，请重新载入")
    name = str(payload.get("name") or "").strip()
    if not name or len(name) > 150:
        raise ValueError("方案名称必填且不超过 150 字符")
    revision = previous["revision"] + 1 if previous else 1
    con.execute("""INSERT INTO workbench_plugin_config (id,plugin_id,module_id,name,sql,parameters,settings,revision,contract_version)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,sql=excluded.sql,
        parameters=excluded.parameters,settings=excluded.settings,revision=excluded.revision,contract_version=excluded.contract_version,updated_at=CURRENT_TIMESTAMP""", (
        key, plugin_id, module_id, name, payload["sql"], json.dumps(payload.get("parameters", {})), json.dumps(payload.get("settings", {})), revision, payload.get("contract_version", "")))
    result=config_dict(con.execute("SELECT * FROM workbench_plugin_config WHERE id=?", (key,)).fetchone())
    from plugin_units import register_config
    register_config(con,result)
    return result


def delete_config(con, plugin_id, module_id, payload):
    ensure_storage(con)
    cursor = con.execute("UPDATE workbench_plugin_config SET deleted=1,revision=revision+1 WHERE id=? AND plugin_id=? AND module_id=? AND revision=? AND deleted=0", (payload.get("id"), plugin_id, module_id, payload.get("revision")))
    if cursor.rowcount != 1:
        raise ConflictError("配置已变更或删除，请重新载入")
    from plugin_units import ensure_schema
    ensure_schema(con)
    for row in con.execute("SELECT id FROM wb_plugin_unit WHERE legacy_ref=? AND unit_type=?",(payload.get("id"),module_id+"-plan")).fetchall():
        # Removing a plan does not remove its active review sessions.
        con.execute("UPDATE wb_plugin_unit SET status='deleted',revision=revision+1 WHERE id=?",(row[0],))
        con.execute("DELETE FROM wb_unit_binding WHERE unit_id=?",(row[0],))
        con.execute("DELETE FROM wb_dependency_issue WHERE owner=?",(row[0],))
    return {"deleted": True}
