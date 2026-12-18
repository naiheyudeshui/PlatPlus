"""Host-owned approval and revocation records for managed plugin access."""

import hashlib
import json
import sqlite3

from access_guard import AccessDenied, platform_table
from workbench_plugins import ConflictError

RECORD_SERVICES = frozenset({"records.read", "records.update", "records.delete"})
SERVICES = RECORD_SERVICES | {"schema.list", "query.read"}


def ensure_storage(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_plugin_access (
        request_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, manifest_hash TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('capability','source')),
        scope_json TEXT NOT NULL, purpose TEXT NOT NULL, requested_by TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','revoked')),
        decided_by TEXT, result_json TEXT, revoked_by TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, decided_at TEXT, revoked_at TEXT)""")
    con.execute("""CREATE INDEX IF NOT EXISTS platplus_plugin_access_lookup
        ON platplus_plugin_access(plugin_id,kind,state)""")


def describe(row):
    return {"requestId": row["request_id"], "plugin": row["plugin_id"], "kind": row["kind"],
            "scope": json.loads(row["scope_json"]), "purpose": row["purpose"],
            "state": row["state"], "requestedBy": row["requested_by"], "decidedBy": row["decided_by"],
            "result": json.loads(row["result_json"]) if row["result_json"] else None,
            "createdAt": row["created_at"], "decidedAt": row["decided_at"],
            "revokedBy": row["revoked_by"], "revokedAt": row["revoked_at"]}


def requests(con, plugin_id=None):
    rows = con.execute("""SELECT * FROM platplus_plugin_access WHERE (? IS NULL OR plugin_id=?)
        ORDER BY created_at,request_id""", (plugin_id, plugin_id))
    return [describe(row) for row in rows]


def find(con, request_id):
    return con.execute("SELECT * FROM platplus_plugin_access WHERE request_id=?", (request_id,)).fetchone()


def submit(con, plugin, signature, kind, scope, purpose, actor, request_id):
    for name, value, limit in (("requestId", request_id, 150), ("用途", purpose, 500), ("申请人", actor, 150)):
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise ValueError(f"{name}需要 1 到 {limit} 个字符")
    encoded = json.dumps(scope, ensure_ascii=False, sort_keys=True)
    identity = (plugin.id, signature, kind, encoded, purpose, actor)
    previous = find(con, request_id)
    if previous is not None:
        if tuple(previous[key] for key in ("plugin_id", "manifest_hash", "kind", "scope_json",
                                           "purpose", "requested_by")) != identity:
            raise ConflictError("相同申请标识不能用于另一项申请")
        return describe(previous)
    con.execute("""INSERT INTO platplus_plugin_access
        (request_id,plugin_id,manifest_hash,kind,scope_json,purpose,requested_by,state)
        VALUES (?,?,?,?,?,?,?,'pending')""", (request_id, *identity))
    return describe(find(con, request_id))


def active_sources(con, plugin_id=None):
    rows = con.execute("""SELECT * FROM platplus_plugin_access WHERE kind='source' AND state='approved'
        AND (? IS NULL OR plugin_id=?) ORDER BY request_id""", (plugin_id, plugin_id))
    return [(row["plugin_id"], row["manifest_hash"], json.loads(row["result_json"])) for row in rows]


def require_capability(con, plugin, signature, name):
    if name not in SERVICES or name not in plugin.manifest.get("capabilities", ()):
        raise AccessDenied(f"{plugin.id} 未声明宿主能力 {name}")
    if con.execute("""SELECT 1 FROM platplus_plugin_access WHERE plugin_id=? AND manifest_hash=?
        AND kind='capability' AND state='approved' AND json_extract(scope_json,'$.name')=?""",
                   (plugin.id, signature, name)).fetchone() is None:
        raise AccessDenied(f"{plugin.id} 的宿主能力 {name} 尚未获批")


def catalog_scope(con, plugin, signature):
    require_capability(con, plugin, signature, "schema.list")
    return object_scope(con, plugin, signature, "schema.list")


def approved_scopes(con, plugin, signature, service):
    for row in con.execute("""SELECT result_json FROM platplus_plugin_access
        WHERE plugin_id=? AND manifest_hash=? AND kind='capability' AND state='approved'
        AND json_extract(scope_json,'$.name')=?""", (plugin.id, signature, service)):
        yield json.loads(row[0] or "{}") or {}


def object_scope(con, plugin, signature, service):
    """The union of approved scopes. A table may have grants from several requests."""
    scope = {}
    for result in approved_scopes(con, plugin, signature, service):
        for name, columns in result.get("objects", {}).items():
            scope.setdefault(name, set()).update(columns)
    return scope


def query_scope(con, sql):
    """Measure concrete reads with EXPLAIN without executing the SQL."""
    from modules import measure_query
    if not isinstance(sql, str) or not sql.strip() or len(sql) > 100000:
        raise ValueError("请填写单条只读 SQL（最长 100000 字符）")
    return {"name": "query.read", "sql": sql, "reads": [list(pair) for pair in
            sorted(measure_query(con, sql, business_only=True))]}


def query_grant(scope):
    return {"sqlHash": hashlib.sha256(scope["sql"].encode("utf-8")).hexdigest(), "reads": scope["reads"]}


def query_approved(con, plugin, signature, scope):
    # The same statement may expand the physical reads if a view is edited.
    # Keep the checked columns immutable at approval time.
    grant = query_grant(scope)
    return not grant["reads"] or any(record == grant for record in
                                     approved_scopes(con, plugin, signature, "query.read"))


def capture_catalog(con):
    return capture_objects(con, {"name": "schema.list"})


def capture_objects(con, scope, *, version_for=None):
    """Record actual columns at approval time. Future columns require a new grant."""
    from dataset_bindings import schema_objects
    operation, table = scope["name"], scope.get("table")
    objects, views = {}, {}
    for item in schema_objects(con, {}):
        if table is not None and item["name"] != table:
            continue
        columns = item["columns"]
        if operation in {"records.update", "records.delete"}:
            keys = [column for column in columns if column["primaryKey"]]
            if item["kind"] != "table" or not keys or (operation == "records.delete" and len(keys) != 1):
                continue
            if operation == "records.delete":
                columns = []
            else:
                version = version_for(con, item["name"]) if version_for else None
                columns = [column for column in columns if not column["primaryKey"] and not column["generated"]
                           and (version is None or column["name"] != version["column"])]
        allowed = {column["name"] for column in columns}
        if table is not None:
            requested = set(scope["columns"])
            if not requested <= allowed:
                raise ValueError(f"{table} 不支持申请的操作或列")
            columns = [column for column in columns if column["name"] in requested]
        if columns or operation == "records.delete":
            names = [column["name"] for column in columns]
            if item["kind"] == "view" and operation == "records.read":
                try:
                    views[item["name"]] = sorted(view_scope(con, item["name"], names))
                except (ValueError, AccessDenied):
                    if table is not None:
                        raise
                    continue
            objects[item["name"]] = names
    if table is not None and table not in objects:
        raise ValueError(f"{table} 不能授予 {operation} 权限")
    result = {"operation": operation.removeprefix("schema.").removeprefix("records."), "objects": objects}
    if views:
        result["viewReads"] = views
    return result


def view_scope(con, name, columns):
    """Compile a view projection and its row count without reading records."""
    from dataset_bindings import identifier
    from access_guard import UNSAFE_FUNCTIONS
    source = identifier(name)
    projection = ", ".join(map(identifier, columns))
    reads, denied = set(), []

    # A persistent SQLite view can only reference its own database. The bound
    # queries use an unqualified name, so a temporary object must not mask it.
    objects = dict(con.execute("SELECT name, type FROM main.sqlite_schema WHERE type IN ('table', 'view')"))
    if objects.get(name) != "view" or con.execute(
        "SELECT 1 FROM temp.sqlite_schema WHERE name=? COLLATE NOCASE AND type IN ('table', 'view')", (name,)
    ).fetchone():
        raise AccessDenied(f"无法确认视图 {name} 来自主数据库")

    def authorize(action, table, column, database, _origin):
        if action == sqlite3.SQLITE_READ:
            # COUNT(*) can report an empty column and no database, including
            # for a view's underlying table on SQLite 3.45. Keep that dependency.
            unqualified_count = database is None and column == "" and table in objects
            if platform_table(table) or (database != "main" and not unqualified_count):
                denied.append(table)
                return sqlite3.SQLITE_DENY
            reads.add((table, column or ""))
        elif action == sqlite3.SQLITE_FUNCTION and str(column).lower() in UNSAFE_FUNCTIONS:
            denied.append(column)
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    con.set_authorizer(authorize)
    try:
        con.execute(f"EXPLAIN SELECT {projection} FROM {source}").fetchall()
        con.execute(f"EXPLAIN SELECT COUNT(*) FROM {source}").fetchall()
    except sqlite3.Error as error:
        if denied:
            raise AccessDenied(f"视图 {name} 使用了不可授权的对象 {denied[0]}") from error
        raise ValueError(f"视图 {name} 无法解析：{error}") from error
    finally:
        con.set_authorizer(None)
    return reads


def check_view(con, plugin, signature, name, columns):
    approved = {tuple(pair) for result in approved_scopes(con, plugin, signature, "records.read")
                for pair in result.get("viewReads", {}).get(name, [])}
    if not view_scope(con, name, columns) <= approved:
        raise AccessDenied(f"视图 {name} 的读取范围已变化，请重新批准")


def decide(con, row, state, actor, result):
    if state == "revoked":
        con.execute("""UPDATE platplus_plugin_access SET state=?,revoked_by=?,revoked_at=CURRENT_TIMESTAMP
            WHERE request_id=?""", (state, actor, row["request_id"]))
    else:
        con.execute("""UPDATE platplus_plugin_access SET state=?,decided_by=?,decided_at=CURRENT_TIMESTAMP,result_json=?
            WHERE request_id=?""", (state, actor, json.dumps(result, ensure_ascii=False), row["request_id"]))
    return describe(find(con, row["request_id"]))
