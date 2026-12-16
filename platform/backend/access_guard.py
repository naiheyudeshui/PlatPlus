"""Enforce an operation's declared reads and writes with the SQLite authorizer.

Top-level statements may only touch the (table, column) pairs the operation declares.
Statements running inside a trigger are recognised by the authorizer's trigger argument:
platform-compiled triggers are held to their own declared access, so a passive
operation can complete a cross-table write-back the caller never declared; triggers the
ledger did not compile are allowed but reported as warnings until they are declared.
Platform storage (platplus_, wb_, workbench_ tables) stays available to platform code.
"""
from contextlib import contextmanager
import sqlite3

PLATFORM_PREFIXES = ("platplus_", "wb_", "workbench_", "sqlite_", "ppr_", "ppv_")

ROW_ACTIONS = {sqlite3.SQLITE_INSERT: "insert", sqlite3.SQLITE_DELETE: "delete"}
DDL = {getattr(sqlite3, name) for name in dir(sqlite3) if name.startswith(("SQLITE_CREATE_", "SQLITE_DROP_"))} | {
    sqlite3.SQLITE_ALTER_TABLE, sqlite3.SQLITE_REINDEX, sqlite3.SQLITE_ANALYZE}
# Creating an object that already exists cannot change the schema: with IF NOT EXISTS it
# is a no-op, without it the statement fails. Storage helpers that re-run idempotent
# CREATE statements inside an operation are therefore allowed once the object exists.
CREATE = {getattr(sqlite3, name) for name in dir(sqlite3)
          if name.startswith("SQLITE_CREATE_") and not name.startswith(("SQLITE_CREATE_TEMP", "SQLITE_CREATE_VTABLE"))}
FORBIDDEN = {sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH}
UNSAFE_FUNCTIONS = {"load_extension", "readfile", "writefile", "edit", "fts3_tokenizer"}


class AccessDenied(PermissionError):
    """A statement touched data outside the operation's declaration."""


class AuditedConnection(sqlite3.Connection):
    """A connection whose authorizer cannot be replaced while an operation guard is active.

    Code that installs its own authorizer during an operation (for example a bounded
    query helper) is chained after the guard instead of silently removing it.
    """

    _guard = None

    def set_authorizer(self, callback):
        if self._guard is None:
            return super().set_authorizer(callback)
        self._guard.inner = callback
        return None


def platform_table(name):
    return isinstance(name, str) and name.startswith(PLATFORM_PREFIXES)


class OperationGuard:
    def __init__(self, con, operation, reads, writes, *, entity_tables, triggers, saved_queries=False):
        self.con, self.operation = con, operation
        self.reads, self.writes = reads, writes
        self.saved_queries = saved_queries
        self.saved_query_depth = 0
        # Recorded read scopes of registered modules (ADR 0013), innermost last; None is an
        # unregistered query (a preview or a validation before the module is saved).
        self.saved_scopes = []
        self.module_violation = None
        self.entity_tables = entity_tables
        self.triggers = triggers
        rows = con.execute("SELECT type,name FROM sqlite_master").fetchall()
        self.existing = {name for _, name in rows}
        self.views = {name for kind, name in rows if kind == "view"}
        self.stored = {name for kind, name in rows if kind == "table"}
        self.all_triggers = {name for kind, name in rows if kind == "trigger"}
        self.inner = None
        self.violation = None
        self.warnings = []

    def allowed(self, table, column, write, scope):
        reads, writes = scope
        if write:
            return (table, column) in writes or (table, "*") in writes
        if not column or str(column).lower() in ("rowid", "oid", "_rowid_"):
            # Row identity carries no field value; any declared access to the table covers it.
            return any(owner == table for owner, _ in reads | writes)
        return any(pair in reads or pair in writes for pair in ((table, column), (table, "*")))

    def check(self, action, first, second, database, origin):
        if database not in (None, "main", "temp") or action in FORBIDDEN:
            return self.deny(f"不允许访问数据库 {database or first}")
        if action == sqlite3.SQLITE_FUNCTION:
            return self.deny(f"不允许调用 {second}") if str(second).lower() in UNSAFE_FUNCTIONS else sqlite3.SQLITE_OK
        if action in CREATE and first in self.existing:
            return sqlite3.SQLITE_OK
        if action in DDL:
            table = second if action in (sqlite3.SQLITE_CREATE_INDEX, sqlite3.SQLITE_DROP_INDEX,
                                         sqlite3.SQLITE_CREATE_TRIGGER, sqlite3.SQLITE_DROP_TRIGGER) else first
            return sqlite3.SQLITE_OK if platform_table(table) or platform_table(first) else self.deny(f"操作中不能修改表结构 {first}")
        if action == sqlite3.SQLITE_PRAGMA:
            return self.deny("不允许修改 writable_schema") if str(first).lower() == "writable_schema" else sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ:
            table, column, write = first, second, False
        elif action == sqlite3.SQLITE_UPDATE:
            table, column, write = first, second, True
        elif action in ROW_ACTIONS:
            table, column, write = first, ROW_ACTIONS[action], True
        else:
            return sqlite3.SQLITE_OK
        if table in self.views or table not in self.stored or platform_table(table):
            return sqlite3.SQLITE_OK
        if not write and origin in self.views and platform_table(origin):
            # A host-generated reference view joins the sources' current values (ADR 0016).
            return sqlite3.SQLITE_OK
        if origin in self.all_triggers:
            compiled = self.triggers.get(origin)
            if compiled is None:
                self.warnings.append({"trigger": origin, "access": "write" if write else "read",
                                      "table": table, "column": column})
                return sqlite3.SQLITE_OK
            if self.allowed(table, column, write, (compiled["reads"], compiled["writes"])):
                return sqlite3.SQLITE_OK
            return self.deny(f"触发器 {origin} 未声明{'写入' if write else '读取'} {self.label(table, column)}")
        if self.allowed(table, column, write, (self.reads, self.writes)):
            return sqlite3.SQLITE_OK
        if self.saved_query_depth and not write:
            if not self.saved_queries:
                return self.deny(f"操作 {self.operation} 未声明读取 {self.label(table, column)}（保存的查询需要声明 savedQueries）")
            module = self.saved_scopes[-1] if self.saved_scopes else None
            if module is None or self.allowed(table, column, False, (module[1], set())):
                return sqlite3.SQLITE_OK
            self.module_violation = self.module_violation or \
                f"模块 {module[0]} 登记的读取范围不含 {self.label(table, column)}，请重新保存该模块"
            return self.deny(self.module_violation)
        return self.deny(f"操作 {self.operation} 未声明{'写入' if write else '读取'} {self.label(table, column)}")

    def label(self, table, column):
        entity = self.entity_tables.get(table, table)
        return f"{entity}:{column}" if column in ("insert", "delete") else f"{entity}.{column}"

    def deny(self, message):
        self.violation = self.violation or message
        return sqlite3.SQLITE_DENY

    def __call__(self, action, first, second, database, origin):
        result = self.check(action, first, second, database, origin)
        if result == sqlite3.SQLITE_OK and self.inner is not None:
            return self.inner(action, first, second, database, origin)
        return result


@contextmanager
def saved_query(con, reads=None, module=None):
    """Mark the statements of a user-saved, read-only query run for the active operation.

    Inside this scope an operation that declares savedQueries may read what the saved
    query reads; writes are still checked against its declaration (and query_rows runs
    with query_only on). A registered module passes the reads recorded for it (ADR 0013)
    and is held to them; a nested scope without reads keeps the enclosing module's.
    Without an active guard this does nothing.
    """
    guard = getattr(con, "_guard", None)
    if guard is None:
        yield
        return
    inherited = guard.saved_scopes[-1] if guard.saved_scopes else None
    guard.saved_scopes.append((module, set(reads)) if reads is not None else inherited)
    guard.saved_query_depth += 1
    try:
        yield
    finally:
        guard.saved_query_depth -= 1
        guard.saved_scopes.pop()


@contextmanager
def guarded(con, operation, reads, writes, *, entity_tables, triggers, saved_queries=False):
    """Run the body with the operation's authorizer; translate a denial into AccessDenied."""
    if not isinstance(con, AuditedConnection):
        raise TypeError("业务操作需要 AuditedConnection 连接")
    guard = OperationGuard(con, operation, reads, writes, entity_tables=entity_tables, triggers=triggers,
                           saved_queries=saved_queries)
    sqlite3.Connection.set_authorizer(con, guard)
    con._guard = guard
    try:
        yield guard
    except Exception as error:
        # Callers may wrap the SQLite error (query_rows reports a ValueError); the
        # recorded violation is still the reason.
        if guard.violation and not isinstance(error, AccessDenied):
            raise AccessDenied(guard.violation) from error
        raise
    finally:
        con._guard = None
        sqlite3.Connection.set_authorizer(con, None)
    if guard.violation:
        raise AccessDenied(guard.violation)
