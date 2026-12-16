"""Inspect abstract data requirements and save explicit SQLite bindings."""
import json
import re

from access_guard import platform_table


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", value):
        raise ValueError("无效的数据库标识")
    return '"' + value + '"'


def affinity(name):
    upper = name.upper()
    if "INT" in upper:
        return "integer"
    if any(token in upper for token in ("CHAR", "CLOB", "TEXT")):
        return "text"
    if "BLOB" in upper or not upper:
        return "blob"
    if any(token in upper for token in ("REAL", "FLOA", "DOUB")):
        return "real"
    return "numeric"


def open_requirement(con, requirement, source, scope=None):
    """Concrete requirement of an open entity bound to `source` (ADR 0012).

    Fields are the source's visible columns with their declared affinity; the key is the
    table's primary key. A table without a declared primary key, or a view, has no key
    and can only be read. With `rows.*` declared, every non-key stored column is writable.
    """
    identifier(source)
    kind = con.execute("SELECT type FROM sqlite_schema WHERE name=? AND type IN ('table','view')", (source,)).fetchone()
    if not kind:
        raise ValueError("数据源不存在")
    columns = [row for row in con.execute("SELECT * FROM pragma_table_xinfo(?)", (source,)) if row["hidden"] != 1]
    key = [row["name"] for row in sorted((row for row in columns if row["pk"]), key=lambda row: row["pk"])] \
        if kind[0] == "table" else []
    stored = [row["name"] for row in columns if row["hidden"] == 0 and row["name"] not in key]
    writable = stored if kind[0] == "table" and key and requirement["write"] == "records" else []
    if scope is not None:
        readable = scope["read"]
        columns = [row for row in columns if row["name"] in readable]
        key = key if set(key) <= readable else []
        writable = [name for name in writable if name in readable and name in scope["update"]] if key else []
    return {"kind": kind[0], "key": key, "writable": writable,
            "fields": {row["name"]: {"type": affinity(row["type"]), "declared": row["type"],
                                     "nullable": row["name"] not in key and not row["notnull"]} for row in columns}}


def schema_revision(con):
    return con.execute("PRAGMA schema_version").fetchone()[0]


def inspect(con, requirement, source, mapping):
    fields, keys = requirement["fields"], requirement["key"]
    mapped = {name: mapping.get(name, name) for name in fields}
    if any(name != column for name, column in mapped.items()):
        raise ValueError("数据绑定字段已变化，请重新绑定")
    invalid = []
    for name, field in fields.items():
        if not field["nullable"] and con.execute(
            f"SELECT 1 FROM {identifier(source)} WHERE {identifier(name)} IS NULL LIMIT 1"
        ).fetchone():
            invalid.append(name)
    if keys:
        key_sql = ", ".join(map(identifier, keys))
        if con.execute(f"SELECT 1 FROM {identifier(source)} GROUP BY {key_sql} HAVING count(*)>1 LIMIT 1").fetchone():
            invalid.extend(keys)
    writable = requirement["writable"] if not invalid and not platform_table(source) else []
    return {"matches": not invalid, "mapping": mapped, "missing": [], "invalid": sorted(set(invalid)),
            "writable": writable, "suggestions": [], "schemaRevision": schema_revision(con)}


def read_binding(con, plugin, instance, input_id):
    row = con.execute("""SELECT source,mapping_json,revision,base_table FROM platplus_data_binding
                         WHERE plugin_id=? AND instance_id=? AND input_id=?""",(plugin,instance,input_id)).fetchone()
    return {"inputId":input_id,"source":row["source"],"mapping":json.loads(row["mapping_json"]),
            "revision":row["revision"],"baseTable":row["base_table"]} if row else None


def validate_values(values):
    # SQLite stores what the column accepts. The owner's checks judge the result.
    for name, value in values.items():
        if value is not None and type(value) not in (str, int, float):
            raise ValueError(f"字段类型不匹配 {name}")


def next_version(kind, previous):
    """The value a version field advances to (ADR 0014)."""
    if kind == "counter":
        return (previous if isinstance(previous, int) else 0) + 1
    from datetime import datetime, timedelta
    value = datetime.now()
    value = value.replace(microsecond=value.microsecond // 1000 * 1000)
    try:
        before = datetime.fromisoformat(previous) if isinstance(previous, str) else None
    except ValueError:
        before = None
    if before is not None and value <= before:
        value = before + timedelta(milliseconds=1)
    # Keep the form already stored: the host stamps platplus/2 rows as ISO 'T' moments, older
    # rows use a space; one form per column keeps the versions ordered as text.
    separator = "T" if isinstance(previous, str) and previous[10:11] == "T" else " "
    return value.strftime(f"%Y-%m-%d{separator}%H:%M:%S.") + f"{value.microsecond // 1000:03d}"


def _check_current(con, target, key, version, expected, payload):
    """Refuse a write prepared on an older row: the version it read, and the old value of each cell it changes."""
    from workbench_plugins import ConflictError
    wanted = [*expected] + ([version["column"]] if version else [])
    if not wanted:
        return None
    where = " AND ".join(f"{identifier(name)}=?" for name in key)
    row = con.execute(f"SELECT {', '.join(identifier(name) for name in wanted)} FROM {identifier(target)} WHERE {where}",
                      tuple(key.values())).fetchone()
    if row is None:
        raise ConflictError("记录已被删除，请刷新")
    current = dict(zip(wanted, row))
    if version:
        if "expectedVersion" not in payload:
            raise ValueError(f"写入需要读取时的版本 {version['column']}（expectedVersion）")
        if current[version["column"]] != payload["expectedVersion"]:
            raise ConflictError(f"记录已被修改（版本 {current[version['column']]}），请刷新后重试")
    for name, old in expected.items():
        if current[name] != old:
            raise ConflictError(f"{name} 已被其他写入改为 {current[name]!r}，请刷新后重试")
    return current[version["column"]] if version else None


def bound_records(con, plugin, instance, input_id, requirement, payload, *, version=None, scope=None):
    binding = read_binding(con,plugin,instance,input_id)
    if binding is None or binding["revision"] != payload.get("bindingRevision"):
        from workbench_plugins import ConflictError
        raise ConflictError("请重新读取当前数据绑定")
    source = binding["source"]
    requirement = open_requirement(con, requirement, source, scope)
    actual = inspect(con, requirement, source, binding["mapping"])
    if not actual["matches"]:
        raise ValueError("实际数据结构发生变化")
    mapped, keys = actual["mapping"], requirement["key"]
    op = payload.get("op","read")
    if op == "read":
        limit, offset = payload.get("limit", 100), payload.get("offset", 0)
        if type(limit) is not int or type(offset) is not int or not 1 <= limit <= 500 or offset < 0:
            raise ValueError("读取范围需要 1 到 500 行")
        projection = ", ".join(f"{identifier(column)} AS {identifier(name)}" for name,column in mapped.items())
        order = " ORDER BY " + ", ".join(identifier(mapped[name]) for name in keys) if keys else ""
        rows = [dict(row) for row in con.execute(
            f"SELECT {projection} FROM {identifier(source)}{order} LIMIT ? OFFSET ?", (limit + 1, offset))]
        total = con.execute(f"SELECT COUNT(*) FROM {identifier(source)}").fetchone()[0]
        writable = [name for name in actual["writable"] if not version or mapped.get(name) != version["column"]]
        stamp = next((name for name, column in mapped.items() if version and column == version["column"]), None)
        return {"items":rows[:limit],"hasMore":len(rows) > limit,"total":total,"offset":offset,
                "columns":list(mapped),"key":keys,"version":stamp,
                "writable":writable,"revision":binding["revision"],"source":source,
                **({"deletable": scope["delete"] and len(keys) == 1} if scope is not None else {}),
                "types":{name:requirement["fields"][name].get("declared", requirement["fields"][name]["type"])
                         for name in mapped}}
    values, key = payload.get("values",{}),payload.get("key")
    if not isinstance(key,dict) or set(key) != set(keys) or not isinstance(values,dict):
        raise ValueError("需要完整记录键及字段对象")
    if version and version["column"] in values:
        raise ValueError(f"版本字段 {version['column']} 由平台推进，不能直接写入")
    if not set(values) <= set(actual["writable"]) or (not actual["writable"] and
            not (op == "delete" and scope is not None and scope["delete"] and len(keys) == 1)):
        raise ValueError("字段没有通用写入授权")
    validate_values({**key, **values})
    if platform_table(source) or requirement["kind"] != "table":
        raise ValueError("此数据源不能经数据绑定写入")
    expected = payload.get("expected", {})
    if not isinstance(expected, dict) or not set(expected) <= set(mapped):
        raise ValueError("expected 必须是已绑定字段到读取时旧值的对象")
    changes = dict(values)
    previous = _check_current(con, source, key, version, expected, payload)
    if version and op == "update" and changes:
        changes[version["column"]] = next_version(version["kind"], previous)
    where = " AND ".join(f"{identifier(name)}=?" for name in key)
    if op == "update" and changes:
        assignment = ", ".join(f"{identifier(name)}=?" for name in changes)
        row = con.execute(f"UPDATE {identifier(source)} SET {assignment} WHERE {where}",
                          (*changes.values(),*key.values()))
    elif op == "delete":
        row = con.execute(f"DELETE FROM {identifier(source)} WHERE {where}",tuple(key.values()))
    else:
        raise ValueError("未知记录操作或缺少修改字段")
    if row.rowcount != 1:
        raise ValueError("操作必须定位到一条记录")
    return {"changed":row.rowcount}


def binding_scope(con, binding, requirement, operation, *, version=None, scope=None):
    """Translate an approved update or delete into the guard's concrete table scope."""
    source = binding["source"]
    requirement = open_requirement(con, requirement, source, scope)
    actual = inspect(con, requirement, source, binding["mapping"])
    if not actual["matches"]:
        raise ValueError("实际数据结构发生变化")
    if not requirement["key"] or platform_table(source):
        raise ValueError("这个数据源只能读取：视图和没有主键的表不能经表格修改")
    reads = {(source, name) for name in actual["mapping"]} | foreign_key_reads(con, source)
    if operation == "delete":
        child_reads, writes = cascade_scope(con, source)
        reads |= child_reads
        writes.add((source, "delete"))
    else:
        writes = {(source, name) for name in actual["writable"]}
    if version:
        reads.add((source, version["column"]))
        if operation == "update":
            writes.add((source, version["column"]))
    return reads, writes


def cascade_scope(con, table, seen=None):
    """(reads, writes) SQLite's foreign-key actions make when a row of `table` is deleted.

    The authorizer reports ON DELETE CASCADE / SET NULL / SET DEFAULT as ordinary writes
    to the child tables; a bound delete may make them only after its impact was shown.
    """
    seen = (seen or set()) | {table}
    reads, writes = set(), set()
    for (child,) in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
        for row in con.execute("SELECT \"table\",\"from\",on_delete FROM pragma_foreign_key_list(?)", (child,)).fetchall():
            if row[0] != table:
                continue
            reads.add((child, row[1]))
            action = str(row[2]).upper()
            if action == "CASCADE":
                writes.add((child, "delete"))
                if child not in seen:
                    more = cascade_scope(con, child, seen)
                    reads |= more[0] | foreign_key_reads(con, child)
                    writes |= more[1]
            elif action in ("SET NULL", "SET DEFAULT"):
                writes.add((child, row[1]))
    return reads, writes


def foreign_key_reads(con, table):
    """Columns SQLite reads to check the foreign keys of a write to `table` (ADR 0009, 0012)."""
    reads = {(row["table"], row["to"] or "*") for row in con.execute("SELECT * FROM pragma_foreign_key_list(?)", (table,))}
    children = [row[0] for row in con.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
    for child in children:
        reads |= {(child, row["from"]) for row in con.execute("SELECT * FROM pragma_foreign_key_list(?)", (child,))
                  if row["table"] == table}
    return reads


def table_binding(con, payload, requirement, *, scope=None):
    source = payload["source"]
    if payload.get("mapping") or payload.get("baseTable") or "confirmSchemaRevision" in payload:
        raise ValueError("通用数据工具按数据源的实际字段绑定")
    requirement = open_requirement(con, requirement, source, scope)
    result = inspect(con, requirement, source, {})
    if payload.get("apply") is not True:
        return result
    if not result["matches"]:
        raise ValueError("数据源不满足声明")
    identity = (payload["pluginId"],payload["instanceId"],payload["inputId"])
    row = con.execute("""SELECT revision FROM platplus_data_binding
        WHERE plugin_id=? AND instance_id=? AND input_id=?""",identity).fetchone()
    revision = row[0] if row else 0
    if payload.get("expectedRevision") != revision:
        from workbench_plugins import ConflictError
        raise ConflictError("数据绑定已修改，请重新预览")
    con.execute("""INSERT INTO platplus_data_binding
        (plugin_id,instance_id,input_id,source,mapping_json,revision,base_table) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (plugin_id,instance_id,input_id) DO UPDATE
        SET source=excluded.source, mapping_json=excluded.mapping_json,revision=excluded.revision,base_table=excluded.base_table""",
                (*identity,source,json.dumps(result["mapping"]),revision+1,None))
    return {**result,"revision":revision+1}


def schema_objects(con, tables):
    """Business tables and views an open entity can be bound to, with their columns (ADR 0012).

    `tables` maps (plugin, entity) to the concrete table; the owner is reported so a
    reader knows whose rules judge what is written there. Platform tables are left out.
    """
    owners = {table: f"{plugin}:{entity}" for (plugin, entity), table in tables.items()}
    objects = []
    for kind, name in con.execute("""SELECT type, name FROM sqlite_schema WHERE type IN ('table','view')
                                     ORDER BY type DESC, name"""):
        if platform_table(name):
            continue
        columns = [{"name": row["name"], "type": row["type"], "notNull": bool(row["notnull"]),
                    "primaryKey": row["pk"], "generated": row["hidden"] in (2, 3)}
                   for row in con.execute("SELECT * FROM pragma_table_xinfo(?)", (name,)) if row["hidden"] != 1]
        objects.append({"kind": kind, "name": name, "entity": owners.get(name), "columns": columns})
    return objects
