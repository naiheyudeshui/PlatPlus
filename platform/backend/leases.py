"""Edit leases: a pane that starts editing a record holds it until it saves, cancels or times out (ADR 0014).

Reading and previewing take no lease. Entering an edit takes one lease group over every
row the edit may change (a task and its sessions are leased together, all or none).
While a lease is active, a call by any other holder that changes one of its rows is
refused before it commits, whatever the entry: a table edit, a drop, a plugin button or
a trigger fired by them. The refusal names the holder, so the workbench can say who is
editing the record.

A holder is a pane (plugin and instance) on the workbench page, the user without a pane,
or an agent (any caller outside the page). Leases expire on their own; an open edit
renews its lease.
"""
from contextvars import ContextVar
import json
import time
import uuid

from workbench_plugins import ConflictError

HOLDER = ContextVar("platplus_lease_holder", default=None)
TTL_MIN, TTL_MAX, TTL_DEFAULT = 10, 600, 120
MAX_ITEMS = 50


class LeaseConflict(ConflictError):
    """A change touched a row another holder is editing."""

    def __init__(self, message, lease):
        super().__init__(message)
        self.lease = lease


def ensure_storage(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_lease (
        table_name TEXT NOT NULL, row_key TEXT NOT NULL, group_id TEXT NOT NULL,
        holder_kind TEXT NOT NULL CHECK(holder_kind IN ('pane','user','agent')),
        holder_plugin TEXT, holder_instance TEXT, label TEXT,
        acquired_at REAL NOT NULL, expires_at REAL NOT NULL,
        PRIMARY KEY (table_name,row_key))""")
    con.execute("CREATE INDEX IF NOT EXISTS platplus_lease_group ON platplus_lease(group_id)")


def holder(plugin_id=None, instance_id=None, channel="api"):
    """The holder a request acts for: its pane if it names one, else the user (page) or an agent."""
    if plugin_id and instance_id:
        return {"kind": "pane", "plugin": str(plugin_id)[:100], "instance": str(instance_id)[:150]}
    return {"kind": "user" if channel == "page" else "agent", "plugin": None, "instance": None}


def same(first, second):
    return bool(first) and bool(second) and (first["kind"], first.get("plugin"), first.get("instance")) == \
        (second["kind"], second.get("plugin"), second.get("instance"))


def row_key(key):
    """The key as the write record stores it: text for one column, a JSON array for several."""
    if isinstance(key, (list, tuple)):
        return json.dumps(list(key), ensure_ascii=False, separators=(",", ":"))
    if isinstance(key, (str, int, float)) and not isinstance(key, bool):
        return str(key)
    raise ValueError("记录键必须是文字、数字或数组")


def _describe(row):
    table, key, group, kind, plugin, instance, label, acquired, expires = row
    return {"table": table, "key": key, "group": group,
            "holder": {"kind": kind, "plugin": plugin, "instance": instance}, "label": label,
            "acquiredAt": acquired, "expiresAt": expires, "secondsLeft": max(0, round(expires - time.time()))}


COLUMNS = "table_name,row_key,group_id,holder_kind,holder_plugin,holder_instance,label,acquired_at,expires_at"


def purge(con):
    con.execute("DELETE FROM platplus_lease WHERE expires_at<=?", (time.time(),))


def message(lease):
    who = lease["holder"]
    name = (f"{who['plugin']}（窗格 {who['instance']}）" if who["kind"] == "pane"
            else "用户" if who["kind"] == "user" else "智能体")
    doing = f"正在编辑“{lease['label']}”" if lease.get("label") else "正在编辑这条记录"
    return f"{lease['table']} 的记录 {lease['key']} 被 {name} 锁定：{doing}，约 {lease['secondsLeft']} 秒后自动释放"


def acquire(con, items, who, *, ttl=TTL_DEFAULT, label=None, group=None):
    """Lease every (table, key) for `who`, all or none; re-acquiring one's own rows renews them."""
    ensure_storage(con)
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ValueError(f"一次锁定 1 到 {MAX_ITEMS} 条记录")
    ttl = min(TTL_MAX, max(TTL_MIN, int(ttl if isinstance(ttl, (int, float)) else TTL_DEFAULT)))
    purge(con)
    group = group or "lease-" + uuid.uuid4().hex
    now = time.time()
    rows = []
    for table, key in items:
        current = con.execute(f"SELECT {COLUMNS} FROM platplus_lease WHERE table_name=? AND row_key=?", (table, key)).fetchone()
        if current:
            lease = _describe(current)
            if not same(lease["holder"], who):
                raise LeaseConflict(message(lease), lease)
        rows.append((table, key))
    for table, key in rows:
        con.execute(f"""INSERT INTO platplus_lease({COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(table_name,row_key) DO UPDATE SET group_id=excluded.group_id, label=excluded.label,
            expires_at=excluded.expires_at""",
                    (table, key, group, who["kind"], who.get("plugin"), who.get("instance"),
                     None if label is None else str(label)[:200], now, now + ttl))
    return {"group": group, "expiresAt": now + ttl, "ttl": ttl, "rows": [{"table": t, "key": k} for t, k in rows]}


def renew(con, group, who, *, ttl=TTL_DEFAULT):
    ensure_storage(con)
    ttl = min(TTL_MAX, max(TTL_MIN, int(ttl if isinstance(ttl, (int, float)) else TTL_DEFAULT)))
    purge(con)
    renewed = con.execute("""UPDATE platplus_lease SET expires_at=? WHERE group_id=? AND holder_kind=?
        AND holder_plugin IS ? AND holder_instance IS ?""",
                          (time.time() + ttl, group, who["kind"], who.get("plugin"), who.get("instance"))).rowcount
    if not renewed:
        raise ConflictError("锁已过期或已被释放，请重新开始编辑")
    return {"group": group, "renewed": renewed, "ttl": ttl}


def release(con, group, who):
    ensure_storage(con)
    released = con.execute("""DELETE FROM platplus_lease WHERE group_id=? AND holder_kind=?
        AND holder_plugin IS ? AND holder_instance IS ?""",
                           (group, who["kind"], who.get("plugin"), who.get("instance"))).rowcount
    return {"group": group, "released": released}


def active(con, table=None, key=None):
    ensure_storage(con)
    purge(con)
    clauses, values = ["expires_at>?"], [time.time()]
    if table is not None:
        clauses.append("table_name=?")
        values.append(table)
    if key is not None:
        clauses.append("row_key=?")
        values.append(str(key))
    return [_describe(row) for row in con.execute(
        f"SELECT {COLUMNS} FROM platplus_lease WHERE {' AND '.join(clauses)} ORDER BY acquired_at", values)]


def enforce(con, request_id, who):
    """Refuse the call if it changed a row someone else holds; runs before the call commits."""
    if not con.execute("SELECT 1 FROM sqlite_master WHERE name='platplus_lease'").fetchone():
        return
    now = time.time()
    for row in con.execute(f"""SELECT DISTINCT {', '.join('l.' + c for c in COLUMNS.split(','))}
            FROM platplus_cell_change c JOIN platplus_lease l ON l.table_name=c.table_name AND l.row_key=c.row_key
            WHERE c.request_id=? AND l.expires_at>?""", (request_id, now)):
        lease = _describe(row)
        if not same(lease["holder"], who):
            raise LeaseConflict(message(lease), lease)
