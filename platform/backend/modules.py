"""Registry of the sub-modules plugins add at run time: saved queries and user triggers (ADR 0013).

A manifest declares what a plugin may do before it is installed. Tools such as metrics,
printing or the trigger panel grow while they are used: a user adds a metric, an agent
adds a trigger. Each such module is recorded here with the SQL it runs, the columns it
was measured to read and write, and where it came from (the plugin itself, a user on the
workbench page, or an agent calling the API). A saved query then runs only inside the
scope recorded for it, so every read of a tool is attributable to one module.

Measurement compiles the statement with SQLite's authorizer and never runs it: a query
is compiled with EXPLAIN on the live schema; a trigger is created in an in-memory copy of
the schema and the statements that fire it are compiled there.
"""
from contextlib import contextmanager
import hashlib
import json
import re
import sqlite3

from access_guard import PLATFORM_PREFIXES
from manifest_v2 import quote

KINDS = ("query", "trigger")
ORIGINS = ("plugin", "user", "agent", "import", "platform")
NAME = re.compile(r"^[A-Za-z0-9_.:-]{1,120}$")
READ_ACTIONS = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE}
UNSAFE_FUNCTIONS = {"load_extension", "readfile", "writefile", "edit", "fts3_tokenizer"}


class ModuleScopeError(ValueError):
    """A module is missing from the registry or its SQL differs from what was recorded."""


def ensure_storage(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_module (
        plugin_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('query','trigger')), name TEXT NOT NULL,
        label TEXT NOT NULL, sql TEXT NOT NULL, sql_hash TEXT NOT NULL,
        reads_json TEXT NOT NULL, writes_json TEXT NOT NULL,
        origin_kind TEXT NOT NULL CHECK(origin_kind IN ('plugin','user','agent','import','platform')),
        origin_id TEXT, request_id TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleted')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (plugin_id,kind,name))""")


def sha(text):
    return hashlib.sha256(" ".join(str(text).split()).encode("utf-8")).hexdigest()


def caller_origin():
    """Who is adding a module in the current request: the workbench page is a user, any other caller an agent."""
    from provenance import CHANNEL
    return {"kind": "user" if CHANNEL.get() == "page" else "agent", "id": None}


def _business(con, table):
    if not isinstance(table, str) or table.startswith(PLATFORM_PREFIXES) or table.lower().startswith("sqlite_"):
        return False
    row = con.execute("SELECT type FROM sqlite_master WHERE name=?", (table,)).fetchone()
    return bool(row) and row[0] == "table"


def _parameters(sql, parameters=None):
    values = {name: None for name in re.findall(r"[:@$]([A-Za-z_][A-Za-z_0-9]*)", sql)}
    values.update(parameters or {})
    return values


def measure_query(con, sql, parameters=None, *, business_only=False):
    """(table, column) pairs a read-only statement reads from business tables; '' is the whole row.

    Reads through a view are reported on the view's own tables. Platform tables are left
    out: platform storage is always available to platform code and never part of a scope.
    """
    reads, refused = set(), []
    objects = {name: kind for name, kind in con.execute(
        "SELECT name,type FROM sqlite_schema WHERE type IN ('table','view')")} if business_only else None

    def authorize(action, first, second, database, origin):
        if action == sqlite3.SQLITE_FUNCTION and str(second or first).lower() in UNSAFE_FUNCTIONS:
            refused.append(f"不允许调用 {second or first}")
            return sqlite3.SQLITE_DENY
        if action not in READ_ACTIONS:
            refused.append("只能登记只读查询")
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_READ:
            if objects is not None:
                if (database not in (None, "main") or first not in objects
                        or first.lower().startswith(PLATFORM_PREFIXES)):
                    refused.append(f"查询不能读取对象 {first}")
                    return sqlite3.SQLITE_DENY
                if objects[first] == "table":
                    reads.add((first, second or ""))
            elif database in (None, "main") and _business(con, first):
                reads.add((first, second or ""))
        return sqlite3.SQLITE_OK

    from access_guard import saved_query
    import uuid
    with saved_query(con):
        con.set_authorizer(authorize)
        try:
            # EXPLAIN reuses prepared statements and then emits no authorizer events.
            # Force a fresh prepare so each measurement sees the real reads.
            statement = f"EXPLAIN /* measure:{uuid.uuid4().hex} */ {sql}" if business_only else "EXPLAIN " + sql
            con.execute(statement, _parameters(sql, parameters)).fetchall()
        except sqlite3.Error as error:
            raise ValueError(refused[0] if refused else f"SQL 无法编译：{error}") from error
        finally:
            con.set_authorizer(None)
    return reads


TRIGGER_HEAD = re.compile(
    r"^\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(?P<name>\"(?:[^\"]|\"\")+\"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)",
    re.IGNORECASE)


def trigger_name(sql):
    match = TRIGGER_HEAD.match(sql or "")
    if not match:
        raise ValueError("需要一条 CREATE TRIGGER 语句（不能是临时触发器）")
    raw = match.group("name")
    return raw[1:-1].replace('""', '"') if raw[0] in '"[`' else raw


def tokens(sql):
    """(upper-cased word or symbol, start, end) outside strings, quoted names and comments."""
    position, length = 0, len(sql)
    while position < length:
        char = sql[position]
        if char.isspace():
            position += 1
        elif sql.startswith("--", position):
            end = sql.find("\n", position)
            position = length if end < 0 else end + 1
        elif sql.startswith("/*", position):
            end = sql.find("*/", position + 2)
            position = length if end < 0 else end + 2
        elif char in "'\"`[":
            close = "]" if char == "[" else char
            end = position + 1
            while end < length:
                if sql[end] == close:
                    if close != "]" and end + 1 < length and sql[end + 1] == close:
                        end += 2
                        continue
                    break
                end += 1
            yield sql[position:end + 1], position, end + 1
            position = end + 1
        elif char.isalnum() or char == "_":
            end = position
            while end < length and (sql[end].isalnum() or sql[end] == "_"):
                end += 1
            yield sql[position:end].upper(), position, end
            position = end
        else:
            yield char, position, position + 1
            position += 1


def framed(sql, name):
    """The trigger with its body wrapped in a frame, so writes it makes are attributed to it.

    The first statement pushes the trigger's name onto platplus_trigger_frame, the last pops
    it; audit triggers record the innermost frame with every change (provenance).
    """
    words = list(tokens(sql))
    begin = next((item for item in words if item[0] == "BEGIN"), None)
    while words and words[-1][0] == ";":
        words.pop()
    if begin is None or not words or words[-1][0] != "END":
        raise ValueError("触发器需要 BEGIN … END 语句体")
    literal = "'" + name.replace("'", "''") + "'"
    push = f"\n INSERT INTO platplus_trigger_frame(trigger_name) VALUES ({literal});"
    pop = "\n DELETE FROM platplus_trigger_frame WHERE id=(SELECT max(id) FROM platplus_trigger_frame);\n"
    end = words[-1]
    return sql[:begin[2]] + push + sql[begin[2]:end[1]].rstrip() + pop + sql[end[1]:end[2]]


def measure_trigger(con, sql):
    """Name, table, timing, event and measured (reads, writes) of a CREATE TRIGGER statement.

    The trigger is created in an in-memory copy of the schema (no rows), then an UPDATE of
    every column, an INSERT and a DELETE on its table are compiled there. SQLite codes the
    trigger body into those statements and reports each access with the trigger's name.
    """
    name = trigger_name(sql)
    words = [word for word, _, _ in tokens(sql)]
    if "TEMP" in words[:3] or "TEMPORARY" in words[:3]:
        raise ValueError("不能创建临时触发器")
    for index, word in enumerate(words[:-2]):
        if word == "RAISE" and words[index + 1] == "(" and words[index + 2] == "IGNORE":
            raise ValueError("用户触发器不能使用 RAISE(IGNORE)：它会跳过写入记录")
    clone = sqlite3.connect(":memory:")
    reads, writes, refused = set(), set(), []
    try:
        for kind in ("table", "view"):
            for (statement,) in con.execute("SELECT sql FROM sqlite_master WHERE type=? AND sql IS NOT NULL "
                                            "AND name NOT LIKE 'sqlite_%'", (kind,)):
                clone.execute(statement)
        try:
            clone.execute(sql)
        except sqlite3.Error as error:
            raise ValueError(f"触发器无法创建：{error}") from error
        row = clone.execute("SELECT tbl_name,sql FROM sqlite_master WHERE type='trigger' AND name=?", (name,)).fetchone()
        if not row:
            raise ValueError("无法识别触发器名称")
        table = row[0]
        head = re.search(r"\b(BEFORE|AFTER|INSTEAD\s+OF)?\s*(INSERT|UPDATE|DELETE)\b", sql[:sql.upper().find(" ON ")] or sql,
                         re.IGNORECASE)

        def authorize(action, first, second, database, origin):
            if origin != name:
                return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_FUNCTION and str(second or first).lower() in UNSAFE_FUNCTIONS:
                refused.append(f"不允许调用 {second or first}")
            elif action == sqlite3.SQLITE_READ:
                reads.add((first, second or ""))
            elif action == sqlite3.SQLITE_UPDATE:
                writes.add((first, second))
            elif action == sqlite3.SQLITE_INSERT:
                writes.add((first, "insert"))
            elif action == sqlite3.SQLITE_DELETE:
                writes.add((first, "delete"))
            return sqlite3.SQLITE_OK

        columns = [item[1] for item in clone.execute(f"PRAGMA table_xinfo({quote(table)})") if item[6] == 0]
        clone.set_authorizer(authorize)
        statements = [f"DELETE FROM {quote(table)} WHERE 0"]
        if columns:
            statements.append(f"UPDATE {quote(table)} SET " + ",".join(f"{quote(c)}={quote(c)}" for c in columns) + " WHERE 0")
            statements.append(f"INSERT INTO {quote(table)}({quote(columns[0])}) SELECT NULL WHERE 0")
        for statement in statements:
            try:
                clone.execute("EXPLAIN " + statement).fetchall()
            except sqlite3.Error as error:
                raise ValueError(f"触发器语句无法编译：{error}") from error
        if refused:
            raise ValueError(refused[0])
        return {"name": name, "table": table, "timing": (head.group(1) or "BEFORE").upper() if head else "",
                "event": head.group(2).upper() if head else "", "reads": reads, "writes": writes}
    finally:
        clone.close()


def pairs(items):
    return sorted([table, column] for table, column in items)


def labels(items):
    """'table.column', 'table' for a whole-row read, 'table:insert' / 'table:delete' for row events."""
    result = []
    for table, column in sorted(items):
        result.append(table if column == "" else f"{table}:{column}" if column in ("insert", "delete") else f"{table}.{column}")
    return result


def register(con, plugin_id, kind, name, *, label, sql, reads, writes=(), origin, request_id=None):
    """Record or update one module; returns the entry and whether its SQL or scope changed."""
    ensure_storage(con)
    if kind not in KINDS or not NAME.fullmatch(str(name)) or origin["kind"] not in ORIGINS:
        raise ValueError("模块类型、名称或来源无效")
    previous = con.execute("SELECT sql_hash,reads_json,writes_json,status FROM platplus_module WHERE plugin_id=? AND kind=? AND name=?",
                           (plugin_id, kind, name)).fetchone()
    reads_json, writes_json = json.dumps(pairs(reads)), json.dumps(pairs(writes))
    changed = previous is None or tuple(previous) != (sha(sql), reads_json, writes_json, "active")
    if changed:
        con.execute("""INSERT INTO platplus_module(plugin_id,kind,name,label,sql,sql_hash,reads_json,writes_json,
                origin_kind,origin_id,request_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(plugin_id,kind,name) DO UPDATE SET label=excluded.label, sql=excluded.sql,
                sql_hash=excluded.sql_hash, reads_json=excluded.reads_json, writes_json=excluded.writes_json,
                origin_kind=excluded.origin_kind, origin_id=excluded.origin_id, request_id=excluded.request_id,
                status='active', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                    (plugin_id, kind, name, label, sql, sha(sql), reads_json, writes_json,
                     origin["kind"], origin.get("id"), request_id))
    elif previous and label:
        con.execute("UPDATE platplus_module SET label=? WHERE plugin_id=? AND kind=? AND name=?", (label, plugin_id, kind, name))
    return {"entry": entry(con, plugin_id, kind, name), "changed": changed}


def unregister(con, plugin_id, kind, name, *, request_id=None):
    """Mark a module deleted; its row stays so earlier changes remain attributable."""
    ensure_storage(con)
    con.execute("""UPDATE platplus_module SET status='deleted', request_id=COALESCE(?,request_id),
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plugin_id=? AND kind=? AND name=? AND status='active'""",
                (request_id, plugin_id, kind, name))


def _entry(row):
    plugin_id, kind, name, label, sql, sql_hash, reads, writes, origin_kind, origin_id, request_id, status, created, updated = row
    return {"plugin": plugin_id, "kind": kind, "name": name, "label": label, "sql": sql, "sqlHash": sql_hash,
            "reads": {tuple(item) for item in json.loads(reads)}, "writes": {tuple(item) for item in json.loads(writes)},
            "origin": {"kind": origin_kind, "id": origin_id}, "requestId": request_id, "status": status,
            "createdAt": created, "updatedAt": updated}


COLUMNS = ("plugin_id,kind,name,label,sql,sql_hash,reads_json,writes_json,origin_kind,origin_id,request_id,status,"
           "created_at,updated_at")


def entry(con, plugin_id, kind, name):
    ensure_storage(con)
    row = con.execute(f"SELECT {COLUMNS} FROM platplus_module WHERE plugin_id=? AND kind=? AND name=?",
                      (plugin_id, kind, name)).fetchone()
    return _entry(row) if row else None


def entries(con, *, plugin_id=None, kind=None, include_deleted=False):
    ensure_storage(con)
    clauses, values = [], []
    for column, value in (("plugin_id", plugin_id), ("kind", kind)):
        if value is not None:
            clauses.append(f"{column}=?")
            values.append(value)
    if not include_deleted:
        clauses.append("status='active'")
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    return [_entry(row) for row in con.execute(f"SELECT {COLUMNS} FROM platplus_module{where} ORDER BY plugin_id,kind,name", values)]


def manifest_view(items):
    """The registry in the shape of a manifest section: plugin -> modules -> declaration."""
    result = {}
    for item in items:
        result.setdefault(item["plugin"], {})[f"{item['kind']}:{item['name']}"] = {
            "kind": item["kind"], "label": item["label"], "sql": item["sql"],
            "reads": labels(item["reads"]), "writes": labels(item["writes"]),
            "origin": item["origin"], "requestId": item["requestId"], "status": item["status"],
            "updatedAt": item["updatedAt"]}
    return [{"plugin": plugin, "modules": modules} for plugin, modules in sorted(result.items())]


@contextmanager
def scope(con, plugin_id, name, sql):
    """Run a registered saved query: inside, the operation may read only what was recorded for it."""
    item = entry(con, plugin_id, "query", name)
    if item is None or item["status"] != "active":
        measure_query(con, sql)  # SQL that no longer compiles reports why it was not registered
        raise ModuleScopeError(f"查询 {plugin_id}/{name} 未登记，请重新保存后再使用")
    if item["sqlHash"] != sha(sql):
        raise ModuleScopeError(f"查询 {plugin_id}/{name} 与登记的 SQL 不一致，请重新保存")
    from access_guard import saved_query
    guard = getattr(con, "_guard", None)
    before = guard.violation if guard is not None else None
    try:
        with saved_query(con, reads=item["reads"], module=f"{plugin_id}/{name}"):
            yield item
    except Exception as error:
        # The module read outside its record: only this module fails, the operation goes on.
        if guard is not None and guard.module_violation and guard.violation == guard.module_violation != before:
            message, guard.violation, guard.module_violation = guard.violation, before, None
            raise ModuleScopeError(message) from error
        raise
