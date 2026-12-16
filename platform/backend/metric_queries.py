"""Host policy for the workbench's built-in and previously saved study metrics."""

import json

import modules
import plugin_access
from access_guard import AccessDenied
from manifest_v2 import quote
from plugin_host import digest

PLUGIN = "study.metrics"
DEFAULTS = {
    "due_cards": ("今日到期", "SELECT COUNT(*) FROM v_study_due_cards"),
    "active_cards": ("活跃卡片", "SELECT COUNT(*) FROM study_knowledge_item WHERE item_type = 'card' AND status = 'active'"),
    "study_nodes": ("章节节点", "SELECT COUNT(*) FROM study_knowledge_item WHERE item_type <> 'card' AND status = 'active'"),
    "review_today": ("今日复习", "SELECT COUNT(*) FROM study_knowledge_review_log WHERE date(reviewed_at) = date('now', 'localtime')"),
}


def statement(sql):
    candidate = str(sql or "").strip()
    if candidate.endswith(";"):
        candidate = candidate[:-1].strip()
    if not candidate:
        raise ValueError("指标 SQL 不能为空")
    return candidate


def wrapped(sql):
    return f"SELECT * FROM ({statement(sql)}) LIMIT 2"


def builtins(host, con):
    """Build the fixed templates from current owner bindings, including remapped fields."""
    review = host.bindings(con, "study.review")
    nodes = host.bindings(con, "study.mindmap").get("nodes") or review.get("cards")
    cards, schedule, log = (review.get(name) for name in ("cards", "schedule", "log"))
    configured = {}

    def name(binding, field=None):
        return quote(binding["table"] if field is None else binding["mapping"].get(field, field))

    if cards:
        configured["active_cards"] = (f"SELECT COUNT(*) FROM {name(cards)} WHERE "
                                      f"{name(cards, 'item_type')} = 'card' AND {name(cards, 'status')} = 'active'")
        if schedule:
            configured["due_cards"] = (f"SELECT COUNT(*) FROM {name(schedule)} s JOIN {name(cards)} c "
                f"ON c.{name(cards, 'id')} = s.{name(schedule, 'item_id')} WHERE c.{name(cards, 'item_type')} = 'card' "
                f"AND c.{name(cards, 'status')} = 'active' AND s.{name(schedule, 'due_at')} <= datetime('now', 'localtime')")
    if nodes:
        configured["study_nodes"] = (f"SELECT COUNT(*) FROM {name(nodes)} WHERE "
                                     f"{name(nodes, 'item_type')} <> 'card' AND {name(nodes, 'status')} = 'active'")
    if log:
        configured["review_today"] = (f"SELECT COUNT(*) FROM {name(log)} "
                                      f"WHERE date({name(log, 'reviewed_at')}) = date('now', 'localtime')")
    return {f"metric.{key}": {"sql": wrapped(configured.get(key, fallback)), "displaySql": configured.get(key, fallback),
                              "label": label} for key, (label, fallback) in DEFAULTS.items()}


def request(host, payload):
    if not isinstance(payload.get("sql"), str):
        raise ValueError("请填写指标 SQL")
    with host.transaction() as con:
        plugin = host.plugin(con, PLUGIN)
        scope = plugin_access.query_scope(con, wrapped(payload.get("sql")))
        signature = digest(plugin.manifest)
        if (any(item["sql"] == scope["sql"] for item in builtins(host, con).values())
                or plugin_access.query_approved(con, plugin, signature, scope)):
            return {"state": "approved", "reads": modules.labels(scope["reads"])}
        encoded = json.dumps(scope, ensure_ascii=False, sort_keys=True)
        previous = con.execute("""SELECT * FROM platplus_plugin_access
            WHERE plugin_id=? AND manifest_hash=? AND kind='capability' AND state='pending' AND scope_json=?""",
                               (PLUGIN, signature, encoded)).fetchone()
        if previous is not None:
            return plugin_access.describe(previous)
        record = plugin_access.submit(con, plugin, signature, "capability", scope, "运行指标查询",
                                      PLUGIN, payload.get("requestId"))
        host.bump_registry(con)
        return record


def sync(host, con, *, migrate=False):
    """Register recognized built-ins and adopt legacy SQL without reading row data."""
    if PLUGIN not in host.installed(con):
        return
    plugin = host.plugin(con, PLUGIN)
    standards = builtins(host, con)
    settings = host.bindings(con, PLUGIN)["settings"]
    table = quote(settings["table"])
    key, value = (quote(settings["mapping"][field]) for field in ("key", "value"))
    stored = {}
    for setting, encoded in con.execute(f"SELECT {key},{value} FROM {table}"):
        try:
            stored[setting] = json.loads(encoded)
        except (TypeError, ValueError):
            continue
    board = stored.get("workbench.dashboard.v1")
    board = board if isinstance(board, dict) else {}
    definitions = stored.get("workbench.metric_definitions.v1")
    definitions = definitions if isinstance(definitions, list) else []
    overrides = board.get("builtin_metric_sql") or {}
    labels = board.get("metric_labels") or {}
    legacy = {f"metric.{item['id']}": (item.get("label", item["id"]), item.get("sql"))
              for item in definitions if isinstance(item, dict) and isinstance(item.get("id"), str)}
    legacy.update({f"metric.{metric}": (labels.get(metric, metric), sql)
                   for metric, sql in overrides.items()
                   if f"metric.{metric}" not in legacy})
    legacy.update({f"custom.{item['id']}": (item.get("label", item["id"]), item.get("sql"))
                   for item in board.get("custom_metrics") or []
                   if isinstance(item, dict) and isinstance(item.get("id"), str)})
    for name, query in standards.items():
        if name in legacy:
            continue
        current = modules.entry(con, PLUGIN, "query", name)
        try:
            scope = plugin_access.query_scope(con, query["sql"])
        except (AccessDenied, ValueError):
            continue
        if current is None or current["sqlHash"] != modules.sha(query["sql"]) or current["status"] != "active":
            modules.register(con, PLUGIN, "query", name, label=query["label"], sql=query["sql"],
                             reads=set(map(tuple, scope["reads"])), origin={"kind": "plugin", "id": PLUGIN})
    if not migrate:
        for name, (_, sql) in legacy.items():
            try:
                plugin_access.query_scope(con, wrapped(sql))
            except (AccessDenied, ValueError):
                modules.unregister(con, PLUGIN, "query", name)
        return
    for name, (label, sql) in legacy.items():
        if not modules.NAME.fullmatch(name):
            continue
        try:
            scope = plugin_access.query_scope(con, wrapped(sql))
        except (AccessDenied, ValueError):
            continue
        previous = modules.entry(con, PLUGIN, "query", name)
        reads = set(map(tuple, scope["reads"]))
        if previous and (previous["sqlHash"] != modules.sha(scope["sql"]) or not reads <= previous["reads"]):
            continue
        grant = plugin_access.query_grant(scope)
        request_id = "workbench:metrics:" + grant["sqlHash"]
        signature = digest(plugin.manifest)
        if plugin_access.find(con, request_id) is None and grant["reads"]:
            plugin_access.submit(con, plugin, signature, "capability", scope,
                                 "保留升级前已保存指标的读取范围", "workbench", request_id)
            plugin_access.decide(con, plugin_access.find(con, request_id), "approved", "workbench", grant)
        if previous is None:
            modules.register(con, PLUGIN, "query", name, label=str(label), sql=scope["sql"], reads=reads,
                             origin={"kind": "import", "id": None})
