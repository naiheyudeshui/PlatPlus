"""Who wrote each cell, and what every plugin's checks say about it (ADR 0011).

Every declared call registers its context (request, operation, entry, channel) for the
length of its transaction. Audit triggers compiled by the platform copy each change of an
owned table into platplus_cell_change under that context; a change without a context is
recorded with no request, which marks a write outside any declaration. Before the call
commits, the checks plugins declared on the touched entities run on the rows as written
and their verdicts are stored. A verdict never blocks the write: plugins refuse values in
their own entries; the platform keeps the record of who decided what.
"""
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import json

from manifest_v2 import quote

# 'page' for requests from the workbench page (same origin); everything else is 'api'.
CHANNEL = ContextVar("platplus_channel", default="api")
AUDIT_OWNER = "platform.audit"


def ensure_storage(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_write_context (
        id INTEGER PRIMARY KEY CHECK(id=1), request_id TEXT NOT NULL, operation TEXT NOT NULL,
        entry TEXT NOT NULL, channel TEXT NOT NULL
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_cell_change (
        id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT, table_name TEXT NOT NULL,
        row_key TEXT NOT NULL, change TEXT NOT NULL CHECK(change IN ('insert','update','delete')),
        column_name TEXT, old_value, new_value,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )""")
    if not any(row[1] == "trigger_name" for row in con.execute("PRAGMA table_info(platplus_cell_change)")):
        con.execute("ALTER TABLE platplus_cell_change ADD COLUMN trigger_name TEXT")
    # Triggers compiled or added through the platform push their name here while their body
    # runs; audit triggers record the innermost one, so a change shows which trigger made it.
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_trigger_frame (
        id INTEGER PRIMARY KEY AUTOINCREMENT, trigger_name TEXT NOT NULL)""")
    con.execute("CREATE INDEX IF NOT EXISTS platplus_cell_change_row ON platplus_cell_change(table_name,row_key)")
    con.execute("CREATE INDEX IF NOT EXISTS platplus_cell_change_request ON platplus_cell_change(request_id)")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_check_verdict (
        request_id TEXT NOT NULL, plugin_id TEXT NOT NULL, check_name TEXT NOT NULL,
        table_name TEXT NOT NULL, row_key TEXT NOT NULL, ok INTEGER NOT NULL CHECK(ok IN (0,1)), message TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (request_id,plugin_id,check_name,table_name,row_key)
    )""")
    con.execute("CREATE INDEX IF NOT EXISTS platplus_check_verdict_row ON platplus_check_verdict(table_name,row_key)")
    logged = {row[1] for row in con.execute("PRAGMA table_info(platplus_operation_log)")}
    if "channel" not in logged:
        con.execute("ALTER TABLE platplus_operation_log ADD COLUMN channel TEXT")
    # The pane (plugin and instance) a page call acted for (ADR 0014).
    for column in ("holder_plugin", "holder_instance"):
        if column not in logged:
            con.execute(f"ALTER TABLE platplus_operation_log ADD COLUMN {column} TEXT")


@contextmanager
def attributed(con, request_id, operation, entry, channel=None):
    """Writes inside this block are recorded under the given request; the outer context is restored."""
    previous = con.execute("SELECT request_id,operation,entry,channel FROM platplus_write_context WHERE id=1").fetchone()
    if previous is None:
        con.execute("DELETE FROM platplus_trigger_frame")  # frames a failed statement left behind
    con.execute("INSERT OR REPLACE INTO platplus_write_context(id,request_id,operation,entry,channel) VALUES (1,?,?,?,?)",
                (request_id, operation, entry, channel or CHANNEL.get()))
    try:
        yield
    finally:
        if previous:
            con.execute("INSERT OR REPLACE INTO platplus_write_context(id,request_id,operation,entry,channel) VALUES (1,?,?,?,?)",
                        tuple(previous))
        else:
            con.execute("DELETE FROM platplus_write_context WHERE id=1")


def current_request(con):
    """Request ID of the declared call this connection is running, if any."""
    row = con.execute("SELECT request_id FROM platplus_write_context WHERE id=1").fetchone()
    return row[0] if row else None


# ------------------------------------------------------------------ audit triggers

def _key_sql(prefix, keys):
    if len(keys) == 1:
        return f"CAST({prefix}.{quote(keys[0])} AS TEXT)"
    return "json_array(" + ",".join(f"{prefix}.{quote(key)}" for key in keys) + ")"


def _row_json(prefix, columns):
    return "json_object(" + ",".join(f"'{column}',{prefix}.{quote(column)}" for column in columns) + ")"


def compile_audit(con, tables):
    """Audit triggers for the given concrete tables, in the shape schema_ledger.install_triggers takes."""
    compiled = []
    context = "(SELECT request_id FROM platplus_write_context WHERE id=1)"
    frame = "(SELECT trigger_name FROM platplus_trigger_frame ORDER BY id DESC LIMIT 1)"
    for table in sorted(set(tables)):
        if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            continue
        info = con.execute("SELECT name,pk FROM pragma_table_info(?)", (table,)).fetchall()
        columns = [row[0] for row in info]
        keys = [row[0] for row in sorted((row for row in info if row[1]), key=lambda row: row[1])] or ["rowid"]
        insert = (f"INSERT INTO platplus_cell_change(request_id,trigger_name,table_name,row_key,change,new_value) "
                  f"VALUES ({context},{frame},'{table}',{_key_sql('NEW', keys)},'insert',{_row_json('NEW', columns)});")
        delete = (f"INSERT INTO platplus_cell_change(request_id,trigger_name,table_name,row_key,change,old_value) "
                  f"VALUES ({context},{frame},'{table}',{_key_sql('OLD', keys)},'delete',{_row_json('OLD', columns)});")
        changes = " UNION ALL ".join(
            f"SELECT '{column}',OLD.{quote(column)},NEW.{quote(column)} WHERE OLD.{quote(column)} IS NOT NEW.{quote(column)}"
            for column in columns)
        update = (f"INSERT INTO platplus_cell_change(request_id,trigger_name,table_name,row_key,change,column_name,old_value,new_value) "
                  f"SELECT {context},{frame},'{table}',{_key_sql('NEW', keys)},'update',c.* FROM ({changes}) AS c;")
        for event, body in (("insert", insert), ("update", update), ("delete", delete)):
            name = f"platplus_audit__{table}__{event}"
            sql = f"CREATE TRIGGER {quote(name)} AFTER {event.upper()} ON {quote(table)} BEGIN\n {body}\nEND"
            compiled.append({"name": name, "table": table, "sql": sql, "sources": [f"audit:{table}"], "replaces": [],
                             "reads": sorted([table, column] for column in columns),
                             "writes": [["platplus_cell_change", "insert"]],
                             "declarationHash": hashlib.sha256(sql.encode()).hexdigest()})
    return compiled


def install_audit(con, version, tables):
    import schema_ledger
    return schema_ledger.install_triggers(con, AUDIT_OWNER, version, compile_audit(con, tables))


# ------------------------------------------------------------------ checks

def changed_rows(con, request_id):
    """{(table, row_key): set of changed columns} for one request; inserts change every column."""
    rows = {}
    for table, key, change, column, new in con.execute(
            "SELECT table_name,row_key,change,column_name,new_value FROM platplus_cell_change WHERE request_id=? ORDER BY id",
            (request_id,)):
        entry = rows.setdefault((table, key), {"columns": set(), "deleted": False})
        if change == "insert":
            entry["columns"] |= set(json.loads(new))
            entry["deleted"] = False
        elif change == "delete":
            entry["deleted"] = True
        else:
            entry["columns"].add(column)
    return rows


def _row(con, table, key):
    info = con.execute("SELECT name,pk FROM pragma_table_info(?)", (table,)).fetchall()
    keys = [row[0] for row in sorted((row for row in info if row[1]), key=lambda row: row[1])] or ["rowid"]
    values = [key] if len(keys) == 1 else json.loads(key)
    found = con.execute(f"SELECT * FROM {quote(table)} WHERE " + " AND ".join(f"CAST({quote(k)} AS TEXT)=CAST(? AS TEXT)" for k in keys),
                        values).fetchone()
    return dict(zip([column[0] for column in con.execute(f"SELECT * FROM {quote(table)} LIMIT 0").description], found)) if found else None


def cell_history(con, table, key, field):
    """How one cell changed, newest first, with the request, entry and trigger of each change."""
    history = []
    origins = {}
    if con.execute("SELECT 1 FROM sqlite_master WHERE name='platplus_module'").fetchone():
        origins = {name: {"kind": kind, "id": origin_id} for name, kind, origin_id in con.execute(
            "SELECT name,origin_kind,origin_id FROM platplus_module WHERE kind='trigger'")}
    for request_id, change, column, old, new, at, operation, op_entry, channel, trigger in con.execute("""
            SELECT c.request_id,c.change,c.column_name,c.old_value,c.new_value,c.created_at,
                   l.operation,l.entry,l.channel,c.trigger_name
            FROM platplus_cell_change c
            LEFT JOIN platplus_operation_log l ON l.request_id=c.request_id
            WHERE c.table_name=? AND c.row_key=? AND (c.column_name=? OR c.column_name IS NULL)
            ORDER BY c.id DESC LIMIT 100""", (table, str(key), field)):
        if change == "insert":
            old, new = None, json.loads(new).get(field)
        elif change == "delete":
            old, new = json.loads(old).get(field), None
        history.append({"requestId": request_id, "change": change, "old": old, "new": new, "at": at,
                        "operation": operation, "entry": op_entry, "channel": channel,
                        "trigger": None if trigger is None else {"name": trigger, "origin": origins.get(trigger)},
                        "attributed": request_id is not None})
    return history
