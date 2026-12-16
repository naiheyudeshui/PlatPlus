"""Audited schema changes: every migration, bootstrap step and compiled trigger leaves a ledger row.

Migrations run statement by statement inside a SAVEPOINT; the schema is snapshotted
before and after, the difference is stored with hashes, and the change is rolled back
if it creates a trigger (triggers come only from declarations). Bootstrap steps that
manage their own transaction are observed the same way without the savepoint.
Startup compares sqlite_master with the recorded objects and reports drift.
"""
import hashlib
import json
import re
import sqlite3

LEDGER_TABLES = ("platplus_schema_change", "platplus_schema_object")
TRIGGER_STATEMENT = re.compile(r"^\s*(?:--[^\n]*\n\s*)*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b", re.IGNORECASE)


class SchemaDrift(ValueError):
    """The database differs from what the ledger recorded; nothing is overwritten."""


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def normalized(sql):
    return " ".join((sql or "").split())


def ensure_ledger(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_schema_change (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL, plugin_version TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('baseline','migration','step','trigger','drop')),
        object TEXT NOT NULL, content_hash TEXT,
        schema_before TEXT NOT NULL, schema_after TEXT NOT NULL, changes_json TEXT NOT NULL,
        result TEXT NOT NULL CHECK(result IN ('applied','observed')),
        actor TEXT NOT NULL DEFAULT 'platform', request_id TEXT,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_schema_object (
        name TEXT PRIMARY KEY, type TEXT NOT NULL, table_name TEXT,
        owner_plugin TEXT NOT NULL, sql_hash TEXT NOT NULL, declared INTEGER NOT NULL,
        declaration_hash TEXT, access_json TEXT, change_id INTEGER NOT NULL)""")


def snapshot(con):
    rows = con.execute("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    return {name: (kind, table, sha(normalized(sql))) for kind, name, table, sql in rows if name not in LEDGER_TABLES}


def schema_hash(state):
    return sha(json.dumps(sorted(state.items())))


def diff(before, after):
    changes = []
    for name in sorted(set(before) | set(after)):
        if name not in after:
            changes.append({"op": "drop", "type": before[name][0], "name": name})
        elif name not in before:
            changes.append({"op": "create", "type": after[name][0], "name": name, "table": after[name][1]})
        elif before[name] != after[name]:
            changes.append({"op": "alter", "type": after[name][0], "name": name, "table": after[name][1]})
    return changes


def _record(con, plugin_id, version, kind, obj, before, after, *, result, content_hash=None, declared=False,
            meta=None, request_id=None, actor="platform"):
    changes = diff(before, after)
    cursor = con.execute("""INSERT INTO platplus_schema_change
        (plugin_id,plugin_version,kind,object,content_hash,schema_before,schema_after,changes_json,result,actor,request_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)""", (plugin_id, version, kind, obj, content_hash, schema_hash(before),
                                            schema_hash(after), json.dumps(changes, ensure_ascii=False), result, actor,
                                            request_id))
    change_id = cursor.lastrowid
    for change in changes:
        if change["op"] == "drop":
            con.execute("DELETE FROM platplus_schema_object WHERE name=?", (change["name"],))
            continue
        object_meta = (meta or {}).get(change["name"], {})
        con.execute("""INSERT INTO platplus_schema_object
            (name,type,table_name,owner_plugin,sql_hash,declared,declaration_hash,access_json,change_id)
            VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET type=excluded.type,
            table_name=excluded.table_name, owner_plugin=excluded.owner_plugin, sql_hash=excluded.sql_hash,
            declared=excluded.declared, declaration_hash=excluded.declaration_hash,
            access_json=excluded.access_json, change_id=excluded.change_id""",
                    (change["name"], change["type"], change.get("table"), plugin_id, after[change["name"]][2],
                     int(bool(object_meta) or declared), object_meta.get("declarationHash"),
                     json.dumps(object_meta.get("access")) if object_meta.get("access") else None, change_id))
    return {"id": change_id, "changes": changes}


def baseline(con):
    """Adopt objects that existed before the ledger, so later drift checks have a reference."""
    ensure_ledger(con)
    if con.execute("SELECT 1 FROM platplus_schema_change LIMIT 1").fetchone():
        return None
    state = snapshot(con)
    if not state:
        return None
    return _record(con, "unknown", "0", "baseline", "existing-schema", {}, state, result="observed")


def statements(text):
    buffer = ""
    for line in text.splitlines(True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            if buffer.strip():
                yield buffer.strip()
            buffer = ""
    if buffer.strip():
        raise ValueError("迁移文件末尾有不完整的 SQL 语句")


def apply_migration(con, plugin_id, version, name, text):
    """Run one SQL migration inside a SAVEPOINT. Re-running unchanged content is a no-op."""
    ensure_ledger(con)
    content_hash = sha(text)
    previous = con.execute("""SELECT content_hash FROM platplus_schema_change
        WHERE plugin_id=? AND kind='migration' AND object=? ORDER BY id DESC LIMIT 1""", (plugin_id, name)).fetchone()
    if previous:
        if previous[0] != content_hash:
            raise SchemaDrift(f"迁移 {plugin_id}/{name} 已执行过，之后内容又被修改；请新增迁移文件")
        return None
    parts = list(statements(text))
    if any(TRIGGER_STATEMENT.match(part) for part in parts):
        raise ValueError(f"迁移 {plugin_id}/{name} 不能创建触发器；触发器写在清单的 guards 或带 on 的操作里")
    con.execute("SAVEPOINT platplus_migration")
    try:
        before = snapshot(con)
        for part in parts:
            con.execute(part)
        after = snapshot(con)
        created = [change for change in diff(before, after) if change["type"] == "trigger"]
        if created:
            raise ValueError(f"迁移 {plugin_id}/{name} 产生了触发器 {created[0]['name']}")
        result = _record(con, plugin_id, version, "migration", name, before, after,
                         result="applied", content_hash=content_hash, declared=True)
        con.execute("RELEASE platplus_migration")
        return result
    except BaseException:
        con.execute("ROLLBACK TO platplus_migration")
        con.execute("RELEASE platplus_migration")
        raise


def observe(con, plugin_id, version, name, step):
    """Run a bootstrap step that manages its own transaction and record what it changed.

    The step cannot be rolled back by the ledger, but its effect is still recorded and
    any trigger it creates is marked undeclared for the access guard.
    """
    ensure_ledger(con)
    if con.in_transaction:
        con.commit()
    before = snapshot(con)
    value = step(con)
    if con.in_transaction:
        con.commit()
    after = snapshot(con)
    if before != after:
        _record(con, plugin_id, version, "step", name, before, after, result="observed")
        con.commit()
    return value


def install_triggers(con, plugin_id, version, compiled, *, actor="platform", request_id=None):
    """Create, replace or drop this plugin's compiled triggers; each change is one audited savepoint.

    Passing an empty list removes every trigger the ledger compiled for the plugin, which is
    how uninstalling a plugin unmounts its guards without touching anyone else's (ADR 0016).
    """
    ensure_ledger(con)
    recorded = {row[0]: row for row in con.execute(
        "SELECT name,sql_hash,declaration_hash,declared FROM platplus_schema_object WHERE type='trigger' AND owner_plugin=?",
        (plugin_id,))}
    actual = {name: sha(normalized(sql)) for name, sql in con.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger'")}
    applied = []
    wanted = {item["name"] for item in compiled}
    for item in compiled:
        current = actual.get(item["name"])
        known = recorded.get(item["name"])
        if current and known and current != known[1]:
            raise SchemaDrift(f"触发器 {item['name']} 在账本之外被修改，未自动覆盖")
        if current and not known:
            raise SchemaDrift(f"触发器 {item['name']} 不是由账本创建的，未自动覆盖")
        if current == sha(normalized(item["sql"])) and known and known[2] == item["declarationHash"]:
            continue
        con.execute("SAVEPOINT platplus_trigger")
        try:
            before = snapshot(con)
            for legacy in item["replaces"]:
                con.execute(f'DROP TRIGGER IF EXISTS "{legacy}"')
            con.execute(f'DROP TRIGGER IF EXISTS "{item["name"]}"')
            con.execute(item["sql"])
            after = snapshot(con)
            meta = {item["name"]: {"declarationHash": item["declarationHash"],
                                   "access": {"reads": item["reads"], "writes": item["writes"], "sources": item["sources"]}}}
            applied.append(_record(con, plugin_id, version, "trigger", item["name"], before, after,
                                   result="applied", content_hash=sha(item["sql"]), meta=meta,
                                   actor=actor, request_id=request_id))
            con.execute("RELEASE platplus_trigger")
        except BaseException:
            con.execute("ROLLBACK TO platplus_trigger")
            con.execute("RELEASE platplus_trigger")
            raise
    for name, row in recorded.items():
        if name in wanted or not row[3]:
            continue
        before = snapshot(con)
        con.execute(f'DROP TRIGGER IF EXISTS "{name}"')
        applied.append(_record(con, plugin_id, version, "drop", name, before, snapshot(con), result="applied",
                               actor=actor, request_id=request_id))
    return applied


def trigger_registry(con):
    """Compiled triggers known to the ledger: name -> {owner, reads, writes} as (table, column) sets."""
    registry = {}
    for name, owner, access in con.execute(
            "SELECT name,owner_plugin,access_json FROM platplus_schema_object WHERE type='trigger' AND declared=1 AND access_json IS NOT NULL"):
        data = json.loads(access)
        registry[name] = {"owner": owner, "reads": {tuple(item) for item in data["reads"]},
                          "writes": {tuple(item) for item in data["writes"]}}
    return registry


def drift(con):
    """Objects missing, changed or created outside the ledger since it was started."""
    ensure_ledger(con)
    recorded = {name: (kind, sql_hash, declared) for name, kind, sql_hash, declared in
                con.execute("SELECT name,type,sql_hash,declared FROM platplus_schema_object")}
    actual = snapshot(con)
    report = {"missing": [], "changed": [], "unrecorded": [], "undeclaredTriggers": []}
    for name, (kind, sql_hash, declared) in recorded.items():
        if name not in actual:
            report["missing"].append(name)
        elif actual[name][2] != sql_hash:
            report["changed"].append(name)
        elif kind == "trigger" and not declared:
            report["undeclaredTriggers"].append(name)
    report["unrecorded"] = sorted(name for name in actual if name not in recorded)
    return report


def changes(con, limit=200):
    ensure_ledger(con)
    columns = ("id", "pluginId", "pluginVersion", "kind", "object", "contentHash", "schemaBefore", "schemaAfter",
               "changes", "result", "actor", "requestId", "appliedAt")
    rows = con.execute("""SELECT id,plugin_id,plugin_version,kind,object,content_hash,schema_before,schema_after,
        changes_json,result,actor,request_id,applied_at FROM platplus_schema_change ORDER BY id DESC LIMIT ?""", (limit,))
    return [{**dict(zip(columns, row)), "changes": json.loads(row[8])} for row in rows]


def triggers(con, sources):
    """Every trigger in the database with where it came from (official trigger panel).

    `sources` maps compiled trigger names to (plugin, declarations). A trigger the ledger
    does not know, or knows only as observed, was not compiled from any declaration.
    """
    ensure_ledger(con)
    recorded = {name: (owner, declared) for name, owner, declared in con.execute(
        "SELECT name,owner_plugin,declared FROM platplus_schema_object WHERE type='trigger'")}
    result = []
    for name, table, sql in con.execute("SELECT name,tbl_name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name"):
        timing = re.search(r"\b(BEFORE|AFTER|INSTEAD\s+OF)\b", sql or "", re.I)
        event = re.search(r"\b(INSERT|UPDATE|DELETE)\b", sql or "", re.I)
        owner, declared = recorded.get(name, (None, False))
        plugin, declarations = sources.get(name, (owner, []))
        kind = ("audit" if owner == "platform.audit" else "user" if owner == "platform.user-triggers"
                else "declared" if declared and declarations else "observed" if owner else "unrecorded")
        result.append({"name": name, "table": table, "sql": sql or "", "owner": plugin, "kind": kind,
                       "sources": declarations, "timing": timing.group(1).upper() if timing else "",
                       "event": event.group(1).upper() if event else ""})
    return result
