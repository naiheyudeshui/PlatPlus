"""Metric definitions and dashboard preferences backed by the plugin's settings table."""
import json
import re

from modules import labels

DEFINITIONS_KEY = "workbench.metric_definitions.v1"
DASHBOARD_KEY = "workbench.dashboard.v1"
METRIC_ID = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
FORMATS = {"number", "currency"}

SYSTEM_SQL = {
    "due_cards": "SELECT COUNT(*) FROM v_study_due_cards",
    "active_cards": "SELECT COUNT(*) FROM study_knowledge_item WHERE item_type = 'card' AND status = 'active'",
    "study_nodes": "SELECT COUNT(*) FROM study_knowledge_item WHERE item_type <> 'card' AND status = 'active'",
    "review_today": ("SELECT COUNT(*) FROM study_knowledge_review_log "
                     "WHERE date(reviewed_at) = date('now', 'localtime')"),
}
SYSTEM = {metric_id: {"id": metric_id, "label": label, "sql": SYSTEM_SQL[metric_id], "format": "number", "system": True}
          for metric_id, label in {"due_cards": "今日到期", "active_cards": "活跃卡片",
                                   "study_nodes": "章节节点", "review_today": "今日复习"}.items()}
DEFAULT_DASHBOARD = {"metrics_visible": True, "inspector_visible": True, "enabled_metrics": list(SYSTEM_SQL),
                     "metric_labels": {}, "builtin_metric_sql": {}, "plugin_order": []}


def _setting(ctx, key, default):
    row = ctx.table("settings").get(key)
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (TypeError, ValueError):
        return default


def _store(ctx, key, value):
    settings = ctx.table("settings")
    encoded = json.dumps(value, ensure_ascii=False)
    if settings.get(key):
        settings.update(key, {"value": encoded})
    else:
        settings.insert({"key": key, "value": encoded})


def _statement(sql):
    candidate = str(sql or "").strip()
    if candidate.endswith(";"):
        candidate = candidate[:-1].strip()
    if not candidate:
        raise ValueError("指标 SQL 不能为空")
    return candidate


def _wrapped(sql):
    return f"SELECT * FROM ({_statement(sql)}) LIMIT 2"


def scalar(ctx, sql, *, module=None, builtin=False):
    """Value of a one-row, one-column read-only query (0 when it returns no row)."""
    result = ctx.query(_wrapped(sql), module=module, builtin=builtin)
    if len(result["columns"]) != 1:
        raise ValueError("指标 SQL 必须只返回一列")
    if len(result["rows"]) > 1:
        raise ValueError("指标 SQL 必须只返回一行")
    value = next(iter(result["rows"][0].values())) if result["rows"] else 0
    if value is not None and not isinstance(value, (int, float)):
        raise ValueError("指标 SQL 必须返回数值")
    return value if value is not None else 0


def _validate(ctx, item, *, existing_id=None, previous_sql=None):
    if not isinstance(item, dict) or set(item) - {"id", "label", "sql", "format", "system"}:
        raise ValueError("指标定义含有不支持的字段")
    metric_id = str(item.get("id") or "").strip()
    label = str(item.get("label") or "").strip()
    display = str(item.get("format") or "number")
    if not METRIC_ID.fullmatch(metric_id) or not label or len(label) > 48 or display not in FORMATS:
        raise ValueError("指标标识、名称或格式无效")
    if existing_id and metric_id != existing_id:
        raise ValueError("编辑时不能修改指标标识")
    statement = _statement(item.get("sql"))
    if statement != previous_sql:
        scalar(ctx, statement)
    return {"id": metric_id, "label": label, "sql": statement, "format": display, "system": bool(item.get("system", False))}


def _catalog(ctx):
    standards = ctx.builtin_queries()
    catalog = {metric_id: {**definition, "sql": standards.get(f"metric.{metric_id}", {}).get("displaySql", definition["sql"])}
               for metric_id, definition in SYSTEM.items()}
    dashboard = _setting(ctx, DASHBOARD_KEY, {})
    for metric_id, sql in (dashboard.get("builtin_metric_sql") or {}).items():
        if metric_id in catalog:
            catalog[metric_id]["sql"] = sql
    for metric_id, label in (dashboard.get("metric_labels") or {}).items():
        if metric_id in catalog:
            catalog[metric_id]["label"] = label
    stored = _setting(ctx, DEFINITIONS_KEY, [])
    for raw in stored if isinstance(stored, list) else []:
        if not isinstance(raw, dict):
            continue
        metric_id = str(raw.get("id") or "").strip()
        if not METRIC_ID.fullmatch(metric_id) or not str(raw.get("label") or "").strip():
            continue
        # A stored definition is shown even when its SQL now fails; the value reports the error.
        catalog[metric_id] = {"id": metric_id, "label": str(raw["label"]).strip(), "sql": _statement(raw.get("sql") or "SELECT 0"),
                              "format": raw.get("format") if raw.get("format") in FORMATS else "number",
                              "system": bool(catalog.get(metric_id, {}).get("system", False))}
    return catalog


def _sorted(catalog):
    return sorted(catalog.values(), key=lambda item: (not item.get("system"), item["id"]))


def definitions(ctx):
    return {"schema": "rsim.3dstudio.metric-definitions/v1", "definitions": _sorted(_catalog(ctx))}


def dashboard(ctx):
    value = _setting(ctx, DASHBOARD_KEY, {})
    return {"schema": "rsim.3dstudio.dashboard/v1", **DEFAULT_DASHBOARD, **value, "custom_metrics": value.get("custom_metrics", [])}


def values(ctx):
    """Current values of the shown metrics; a failing query reports its error instead of a value."""
    board = _setting(ctx, DASHBOARD_KEY, {})
    catalog = _catalog(ctx)
    enabled = board.get("enabled_metrics", DEFAULT_DASHBOARD["enabled_metrics"])
    payload, errors = {"schema": "rsim.study.metrics/v1"}, {}
    wanted = [(catalog[str(metric_id)]["id"], catalog[str(metric_id)]["sql"])
              for metric_id in (enabled if isinstance(enabled, list) else DEFAULT_DASHBOARD["enabled_metrics"])
              if str(metric_id) in catalog]
    wanted += [(f"custom_{metric['id']}", metric["sql"]) for metric in board.get("custom_metrics", []) if metric.get("enabled")]
    for key, sql in wanted:
        name = key.replace("custom_", "custom.", 1) if key.startswith("custom_") else "metric." + key
        try:
            payload[key] = scalar(ctx, sql, module=name, builtin=key in SYSTEM)
        except ValueError as error:
            payload[key], errors[key] = "—", str(error)
    if errors:
        payload["errors"] = errors
    return payload


def preview(ctx):
    """Measure first. A query with new reads returns scope without a result."""
    statement = _statement(ctx.args["sql"])
    scope, approved = ctx.query_scope(_wrapped(statement))
    result = {"schema": "rsim.3dstudio.metric-preview/v1", "reads": labels(scope["reads"])}
    if approved:
        result["value"] = scalar(ctx, statement)
    else:
        result["approvalRequired"] = True
    return result


def _wanted(ctx):
    """Module name -> (label, sql) for every metric the panel can show."""
    wanted = {f"metric.{item['id']}": (item["label"], item["sql"]) for item in _catalog(ctx).values()}
    for item in _setting(ctx, DASHBOARD_KEY, {}).get("custom_metrics", []):
        if isinstance(item, dict) and METRIC_ID.fullmatch(str(item.get("id") or "")) and item.get("sql"):
            wanted[f"custom.{item['id']}"] = (str(item.get("label") or item["id"]), _statement(item["sql"]))
    return wanted


def _sync_caller(ctx):
    known = {item["name"]: item for item in ctx.registered_queries()}
    standards = ctx.builtin_queries()
    wanted = _wanted(ctx)
    for name, (label, sql) in wanted.items():
        statement = _wrapped(sql)
        if known.get(name, {}).get("sql") == statement:
            ctx.relabel_query(name, label)
        elif standards.get(name, {}).get("sql") == statement:
            ctx.restore_builtin_query(name, label, statement)
        else:
            ctx.register_query(name, label, statement)
    for name in known.keys() - wanted.keys():
        ctx.remove_query(name)


def save_definition(ctx):
    payload = {key: value for key, value in ctx.args.items() if value is not None}
    catalog = _catalog(ctx)
    metric_id = str((payload or {}).get("id") or "").strip()
    system = catalog.get(metric_id, {}).get("system", False)
    previous = catalog.get(metric_id)
    validated = _validate(ctx, {**payload, "system": system}, existing_id=metric_id if previous else None,
                          previous_sql=(previous or {}).get("sql"))
    stored = [item for item in _setting(ctx, DEFINITIONS_KEY, []) if isinstance(item, dict) and item.get("id") != validated["id"]]
    stored.append(validated)
    stored.sort(key=lambda item: str(item.get("id") or ""))
    _store(ctx, DEFINITIONS_KEY, stored)
    _sync_caller(ctx)
    refreshed = _catalog(ctx)
    return {"schema": "rsim.3dstudio.metric-definition/v1", "definition": refreshed[validated["id"]],
            "definitions": _sorted(refreshed)}


def delete_definition(ctx):
    metric_id = ctx.args["id"].strip()
    catalog = _catalog(ctx)
    if metric_id not in catalog:
        raise ValueError("指标定义不存在")
    _store(ctx, DEFINITIONS_KEY, [item for item in _setting(ctx, DEFINITIONS_KEY, [])
                                  if isinstance(item, dict) and item.get("id") != metric_id])
    board = _setting(ctx, DASHBOARD_KEY, {})
    board["enabled_metrics"] = [item for item in board.get("enabled_metrics", DEFAULT_DASHBOARD["enabled_metrics"]) if item != metric_id]
    board["custom_metrics"] = [item for item in board.get("custom_metrics", []) if item.get("id") != metric_id]
    for field in ("metric_labels", "builtin_metric_sql"):
        board[field] = {key: value for key, value in (board.get(field) or {}).items() if key != metric_id}
    _store(ctx, DASHBOARD_KEY, board)
    _sync_caller(ctx)
    system = bool(catalog[metric_id].get("system", False))
    return {"schema": "rsim.3dstudio.metric-definition-delete/v1", "deleted": not system, "reset": system,
            "definitions": _sorted(_catalog(ctx)),
            "dashboard": {"schema": "rsim.3dstudio.dashboard/v1", **DEFAULT_DASHBOARD, **board,
                          "custom_metrics": board.get("custom_metrics", [])}}


def _custom(ctx, config, previous):
    if not isinstance(config, list) or len(config) > 12:
        raise ValueError("自定义指标最多 12 个")
    result, ids = [], set()
    for item in config:
        if not isinstance(item, dict) or set(item) - {"id", "label", "sql", "format", "enabled"}:
            raise ValueError("自定义指标含有不支持的字段")
        checked = _validate(ctx, {key: item.get(key) for key in ("id", "label", "sql", "format")},
                            previous_sql=previous.get(str(item.get("id")), {}).get("sql"))
        if checked["id"] in ids:
            raise ValueError("自定义指标标识重复")
        ids.add(checked["id"])
        result.append({**{key: checked[key] for key in ("id", "label", "sql", "format")}, "enabled": bool(item.get("enabled", True))})
    return result


def save_dashboard(ctx):
    payload = json.loads(ctx.args["settings"])
    allowed = {"metrics_visible", "inspector_visible", "enabled_metrics", "custom_metrics", "metric_labels",
               "builtin_metric_sql", "plugin_order"}
    if not isinstance(payload, dict) or set(payload) - allowed:
        raise ValueError("指标栏设置含有不支持的字段")
    current = _setting(ctx, DASHBOARD_KEY, {})
    catalog = _catalog(ctx)
    enabled = payload.get("enabled_metrics", current.get("enabled_metrics", DEFAULT_DASHBOARD["enabled_metrics"]))
    if not isinstance(enabled, list) or not set(enabled) <= set(catalog):
        raise ValueError("指标栏包含未知指标")
    labels = payload.get("metric_labels", current.get("metric_labels", {}))
    if not isinstance(labels, dict) or not set(labels) <= set(catalog) or any(
            not isinstance(value, str) or not value.strip() or len(value) > 48 for value in labels.values()):
        raise ValueError("指标名称无效")
    builtin = payload.get("builtin_metric_sql", current.get("builtin_metric_sql", {}))
    if not isinstance(builtin, dict) or not set(builtin) <= set(catalog):
        raise ValueError("内置指标 SQL 指向未知指标")
    builtin = {key: _validate(ctx, {**catalog[key], "sql": sql}, previous_sql=catalog[key]["sql"])["sql"]
               for key, sql in builtin.items()}
    order = payload.get("plugin_order", current.get("plugin_order", []))
    if not isinstance(order, list) or len(order) != len(set(order)) or any(not isinstance(item, str) or not item for item in order):
        raise ValueError("插件顺序必须是不重复的文字列表")
    previous_custom = {item["id"]: item for item in current.get("custom_metrics", [])
                       if isinstance(item, dict) and isinstance(item.get("id"), str)}
    saved = {"metrics_visible": bool(payload.get("metrics_visible", True)),
             "inspector_visible": bool(payload.get("inspector_visible", True)),
             "enabled_metrics": enabled,
             "custom_metrics": _custom(ctx, payload.get("custom_metrics", current.get("custom_metrics", [])), previous_custom),
             "metric_labels": {key: value.strip() for key, value in labels.items()},
             "builtin_metric_sql": builtin, "plugin_order": order}
    _store(ctx, DASHBOARD_KEY, saved)
    _sync_caller(ctx)
    return {"schema": "rsim.3dstudio.dashboard/v1", **saved}
