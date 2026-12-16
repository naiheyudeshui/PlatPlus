"""Triggers users and agents add through the official trigger panel (ADR 0013).

The trigger panel is the one tool allowed to change the schema of business tables, and
only by adding or removing triggers. Every trigger, whatever its source, is listed in the
module registry under official.sqlite-triggers with its origin: a plugin declaration,
the platform's write record, a user on the workbench page, or an agent through the API.

A user trigger is measured before it is created (modules.measure_trigger) and installed
through the schema ledger with that measured access, so the access guard holds it to
exactly what was previewed. Its body is framed: changes it makes are recorded with its
name, so the history of a cell shows which trigger made them.

Rules:
- the trigger's table and every table it writes are business tables; platform storage,
  SQLite's own tables and views are refused;
- names starting with pp_, platplus_ or sqlite_ are reserved for compiled triggers;
- no TEMP triggers, no RAISE(IGNORE) (it would skip the pop of the frame), no unsafe functions;
- creating needs the scope hash of the preview, so the caller saw the tables it writes
  and the plugins that own them; a changed schema or SQL needs a new preview;
- only triggers added by users or agents can be removed here; compiled ones follow
  their declarations.
"""
import hashlib
import json

import modules
import schema_ledger

OWNER = "platform.user-triggers"
REGISTRY = "official.sqlite-triggers"
RESERVED = ("pp_", "platplus_", "sqlite_")


def _owners(tables, written):
    by_table = {}
    for (plugin_id, entity), table in tables.items():
        by_table.setdefault(table, []).append(f"{plugin_id}:{entity}")
    return [{"table": table, "entities": sorted(by_table.get(table, []))} for table in sorted({t for t, _ in written})]


def preview(con, tables, sql):
    """Measured scope of a CREATE TRIGGER statement, checked against the rules above."""
    if not isinstance(sql, str) or not sql.strip() or len(sql) > 20000:
        raise ValueError("请填写一条 CREATE TRIGGER 语句（最长 20000 字符）")
    sql = sql.strip()
    measured = modules.measure_trigger(con, sql)
    name, table = measured["name"], measured["table"]
    if name.lower().startswith(RESERVED):
        raise ValueError("以 pp_、platplus_ 或 sqlite_ 开头的名称留给平台编译的触发器")
    if not modules._business(con, table):
        raise ValueError(f"触发器只能建在业务表上：{table} 是平台表、视图或不存在")
    for target, _ in measured["writes"]:
        if not modules._business(con, target):
            raise ValueError(f"触发器不能写入 {target}：只能写业务表，平台记录和系统表不可写")
    existing = con.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?", (name,)).fetchone()
    scope = {"sql": " ".join(sql.split()), "reads": modules.pairs(measured["reads"]),
             "writes": modules.pairs(measured["writes"])}
    return {"name": name, "table": table, "timing": measured["timing"], "event": measured["event"],
            "reads": modules.labels(measured["reads"]), "writes": modules.labels(measured["writes"]),
            "owners": _owners(tables, measured["writes"] | {(table, "")}), "exists": bool(existing),
            "scopeHash": hashlib.sha256(json.dumps(scope, sort_keys=True).encode()).hexdigest(),
            "_measured": measured, "_sql": sql}


def public(result):
    return {key: value for key, value in result.items() if not key.startswith("_")}


def _removable(con, name):
    item = modules.entry(con, REGISTRY, "trigger", name)
    row = con.execute("SELECT owner_plugin FROM platplus_schema_object WHERE name=? AND type='trigger'", (name,)).fetchone()
    if not item or item["status"] != "active" or item["origin"]["kind"] not in ("user", "agent") or not row or row[0] != OWNER:
        raise ValueError(f"{name} 不是用户或智能体添加的触发器；插件编译的触发器随插件声明变化")
    return item


def create(con, tables, sql, scope_hash, *, origin, request_id, replace=False):
    """Install a previewed trigger; with replace, an existing user trigger of the same name is swapped."""
    checked = preview(con, tables, sql)
    if checked["scopeHash"] != scope_hash:
        raise ValueError("触发器或表结构已变化，请重新预览后再创建")
    name, measured = checked["name"], checked["_measured"]
    if checked["exists"]:
        if not replace:
            raise ValueError(f"触发器 {name} 已存在")
        _removable(con, name)
    framed = modules.framed(checked["_sql"], name)
    access = {"reads": modules.pairs(measured["reads"]), "writes": modules.pairs(measured["writes"]),
              "sources": [f"{origin['kind']}:{request_id}"]}
    con.execute("SAVEPOINT platplus_user_trigger")
    try:
        before = schema_ledger.snapshot(con)
        con.execute(f'DROP TRIGGER IF EXISTS "{name}"')
        con.execute(framed)
        change = schema_ledger._record(
            con, OWNER, "1", "trigger", name, before, schema_ledger.snapshot(con), result="applied",
            content_hash=schema_ledger.sha(framed), actor=origin["kind"], request_id=request_id,
            meta={name: {"declarationHash": scope_hash, "access": access}})
        modules.register(con, REGISTRY, "trigger", name, label=f"{checked['timing']} {checked['event']} {checked['table']}",
                         sql=checked["_sql"], reads=measured["reads"], writes=measured["writes"], origin=origin,
                         request_id=request_id)
        con.execute("RELEASE platplus_user_trigger")
    except BaseException:
        con.execute("ROLLBACK TO platplus_user_trigger")
        con.execute("RELEASE platplus_user_trigger")
        raise
    return {**public(checked), "changeId": change["id"]}


def delete(con, name, *, origin, request_id):
    _removable(con, name)
    before = schema_ledger.snapshot(con)
    con.execute(f'DROP TRIGGER IF EXISTS "{name}"')
    change = schema_ledger._record(con, OWNER, "1", "drop", name, before, schema_ledger.snapshot(con),
                                   result="applied", actor=origin["kind"], request_id=request_id)
    modules.unregister(con, REGISTRY, "trigger", name, request_id=request_id)
    return {"deleted": name, "changeId": change["id"]}


def sync(con, sources):
    """List compiled and audit triggers in the registry with the plugin they came from.

    `sources` maps compiled trigger names to (plugin, declarations). User triggers are
    registered when they are created and are left alone here.
    """
    import provenance
    modules.ensure_storage(con)
    recorded = {name: (owner, json.loads(access) if access else None) for name, owner, access in con.execute(
        "SELECT name,owner_plugin,access_json FROM platplus_schema_object WHERE type='trigger'")}
    present = {}
    for name, sql in con.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger'"):
        owner, access = recorded.get(name, (None, None))
        if owner == OWNER:
            continue
        if owner == provenance.AUDIT_OWNER:
            origin = {"kind": "platform", "id": owner}
        elif name in sources:
            origin = {"kind": "plugin", "id": sources[name][0]}
        else:
            continue  # observed or unrecorded triggers are reported by the panel, not registered
        reads = {tuple(item) for item in (access or {}).get("reads", [])}
        writes = {tuple(item) for item in (access or {}).get("writes", [])}
        label = "、".join(sources[name][1]) if name in sources else "平台写入记录"
        modules.register(con, REGISTRY, "trigger", name, label=label, sql=sql, reads=reads, writes=writes, origin=origin)
        present[name] = origin
    for item in modules.entries(con, plugin_id=REGISTRY, kind="trigger"):
        if item["origin"]["kind"] in ("plugin", "platform") and item["name"] not in present:
            modules.unregister(con, REGISTRY, "trigger", item["name"])
    return present
