"""Batch, read-only projections of existing direct references for tree workspaces.

The request identifies rows in the caller's own module. It cannot supply table
names, fields or a query. Outgoing fields come from the original keep mapping.
For the reverse direction an owner may publish a *summary*, never a row.
"""
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass

from access_guard import AccessDenied, guarded
from manifest_v2 import quote


@dataclass(frozen=True)
class Projection:
    kind: str
    read: str
    fields: tuple
    presenter: str = ""


# A host opt-in for each supported module, bounded by its existing read
# declaration. The three reference holders supply their own pure presenters.
NODE = ("study.mindmap", "nodeCard")
REQUIREMENT = ("study.requirements", "requirement")
PROJECTIONS = {
    NODE: Projection("node", "node.list", ("title",)),
    ("study.tasks", "taskCard"): Projection("task", "task.get", ("title", "status")),
    REQUIREMENT: Projection("requirement", "requirement.list", ("title", "content_md"),
                            "requirements:reference_summary"),
    ("study.pomodoro", "timer"): Projection(
        "pomodoro", "timer.state", ("task_text", "status", "elapsed_seconds", "planned_seconds", "last_resumed_at"),
        "pomodoro:reference_summary"),
    **{("study.stopwatch", module): Projection(
        "stopwatch", "watch.state", ("seq", "status", "elapsed_seconds", "last_resumed_at"),
        "stopwatch:reference_summary") for module in ("stopwatch", "spanRow")},
}
LIMIT = 500


def _select(host, con, endpoint, keys, *, identity=False):
    """Use the current primary binding. Never look up another plugin sharing its table."""
    plugin_id, module = endpoint
    plugin = host.available.get(plugin_id)
    spec = PROJECTIONS[endpoint]
    if not plugin or module not in plugin.modules or spec.read not in plugin.functions:
        return {}
    abstract = plugin.modules[module]["over"]
    bindings = host.bindings(con, plugin_id)
    binding = bindings.get(abstract)
    if not binding or len(plugin.tables[abstract]["key"]) != 1:
        return {}
    pk = plugin.tables[abstract]["key"][0]
    fields = [pk, *(() if identity else spec.fields)]
    # node.list filters out inactive records and review cards sharing its table.
    # Its backend can test status, but nodeCard cannot return that private field.
    required = set(fields) | ({"item_type", "status"} if endpoint == NODE else set())
    if not set(fields) <= plugin.module_fields(module).keys() or not required <= binding["mapping"].keys():
        return {}
    scope = plugin.columns([(abstract, field) for field in required], bindings)
    reads, writes = plugin.access(spec.read, bindings)
    if writes or not scope <= reads:
        return {}
    select = ", ".join(f"{quote(binding['mapping'][field])} AS {quote(field)}" for field in fields)
    statement = (f"SELECT {select} FROM {quote(binding['table'])} "
                 f"WHERE {quote(binding['mapping'][pk])} IN ")
    visible = plugin.expand("{item_type}<>'card' AND {status}='active'", abstract, spec.read, bindings) \
        if endpoint == NODE else "1"
    result = {}
    # One row can have many more references than the batch size.
    keys = list(keys)
    with guarded(con, f"{plugin_id}:references.summary", scope, set(), entity_tables={}, triggers={}):
        for offset in range(0, len(keys), LIMIT):
            group = keys[offset:offset + LIMIT]
            for row in con.execute(statement + "(" + ",".join("?" for _ in group) + ") AND " + visible, group):
                result[str(row[pk])] = dict(row)
    return result


def _edges(host, con, endpoint, keys):
    """Match the exact relationship and its module pair, including disabled history."""
    if not keys:
        return
    marks = ",".join("?" for _ in keys)
    for spec in host.interactions(con):
        source, owner = ((spec[side]["plugin"], spec[side]["module"]) for side in ("source", "target"))
        if endpoint not in (source, owner) or source not in PROJECTIONS or owner not in PROJECTIONS:
            continue
        reverse = endpoint == source
        peer = owner if reverse else source
        if reverse and not PROJECTIONS[peer].presenter:
            continue
        # The owner and source names come from the checked modules. For an
        # uninstalled endpoint use its old declaration only to report unavailability.
        target_plugin, source_plugin = host.available.get(owner[0]), host.available.get(source[0])
        if not target_plugin or not source_plugin:
            continue
        target_module = target_plugin.modules.get(owner[1], {})
        source_table = source_plugin.modules.get(source[1], {}).get("over")
        for keep in spec.get("keep", ()):
            link = keep["attachable"]
            declaration = target_module.get("attachable", {}).get(link)
            if not declaration or not source_table:
                continue
            table = con.execute("""SELECT name FROM platplus_reference
                WHERE owner_plugin=? AND owner_table=? AND attachable=?""",
                (owner[0], target_module["over"], link)).fetchone()
            if not table:
                continue
            # The raw source key of a deleted row could match a new row. Do
            # not attribute the former row's history to its replacement.
            origin, other = ("source_key", "owner_key") if reverse else ("owner_key", "source_key")
            query = (f"SELECT {origin},{other},orphaned_at FROM {quote(table[0])} "
                     f"WHERE {origin} IN ({marks}) AND interaction=? AND source_plugin=? AND source_table=? "
                     "ORDER BY created_at,owner_key,source_key")
            for key, related, orphan in con.execute(query, (*keys, spec["id"], source[0], source_table)):
                if reverse and orphan:
                    continue
                state = "deleted" if orphan else "unavailable" if spec["reason"] else "ok"
                mapping = {field: column for field, column in keep.get("map", {}).items()
                           if field in declaration["shape"] and field in ("title", "status") and field == column}
                yield key, peer, related, state, "in" if reverse else "out", mapping


def batch(host, payload, caller):
    """Return links and deduplicated per-kind totals in a single SQLite read snapshot."""
    plugin, module, keys = (payload.get(name) for name in ("plugin", "module", "keys"))
    endpoint = (plugin, module)
    if not caller or caller["kind"] != "pane" or caller["plugin"] != plugin or endpoint not in (NODE, REQUIREMENT):
        raise AccessDenied("请从当前导图或需求窗格查看自己的联动")
    if (set(payload) != {"plugin", "module", "keys"} or not isinstance(keys, list) or len(keys) > LIMIT
            or not all(isinstance(key, str) and 0 < len(key) <= 512 for key in keys)):
        raise ValueError(f"联动查询只接收 plugin、module 和最多 {LIMIT} 个非空文字键")
    items = {key: {"key": key, "links": [], "totals": {}} for key in keys}
    with closing(host.connect()) as con:
        con.execute("PRAGMA query_only=ON")
        con.execute("BEGIN")
        host.plugin(con, plugin)
        visible = _select(host, con, endpoint, items, identity=True)
        groups = defaultdict(list)
        for key, peer, related, state, direction, mapping in _edges(host, con, endpoint, visible):
            groups[peer].append((key, related, state, direction, mapping))
        now = host.now().astimezone()
        seen = set()
        for peer, rows in groups.items():
            spec = PROJECTIONS[peer]
            table = host.available[peer[0]].modules[peer[1]]["over"]
            allowed = {related for _, related, state, _, _ in rows if state == "ok"}
            records = _select(host, con, peer, allowed) if allowed else {}
            present = (host.handler(host.available[peer[0]], spec.presenter)
                       if spec.presenter and records else None)
            for key, related, state, direction, mapping in rows:
                identity = (key, peer[0], table, related)
                if identity in seen:
                    continue
                seen.add(identity)
                link = {"plugin": peer[0], "table": table, "key": related, "kind": spec.kind,
                        "direction": direction, "state": state, "title": ""}
                items[key]["links"].append(link)
                if state != "ok":
                    continue
                row = records.get(related)
                if row is None:
                    link["state"] = "unavailable"
                    continue
                if direction == "in":
                    try:
                        summary = present(row, now)
                    except (ValueError, TypeError, OverflowError):
                        # A damaged legacy timestamp must not hide other links.
                        link["state"] = "unavailable"
                        continue
                else:
                    summary = {field: row[col] for field, col in mapping.items() if col in row}
                link.update({field: summary[field] for field in ("title", "status", "seconds") if field in summary})
                total = items[key]["totals"].setdefault(spec.kind, {"count": 0})
                total["count"] += 1
                if "seconds" in link:
                    total["seconds"] = total.get("seconds", 0) + link["seconds"]
    return {"items": list(items.values())}
