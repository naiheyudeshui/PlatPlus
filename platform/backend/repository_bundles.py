"""System-managed exchange of the repository pilot's two plugins (REQ-SPEC-007/008)."""

from contextlib import closing
from functools import lru_cache
from graphlib import CycleError, TopologicalSorter
import json
import sqlite3

import leases
import plugin_access
import provenance
import schema_ledger
from access_guard import AccessDenied, guarded
from contracts import validator
from manifest_v2 import candidates, quote
from plugin_host import Table, digest, dump
from requirements_core import NODE_ID, discussion_rounds, parse_metadata
from workbench_plugins import ConflictError


SCHEMA = "platplus.repository-bundle/v1"
CONTRACT = "repository-bundle-v1.schema.json"
MINDMAP, REQUIREMENTS = "study.mindmap", "study.requirements"
UNITS = ((MINDMAP, "nodes"), (REQUIREMENTS, "trees"), (REQUIREMENTS, "nodes"))
CONNECTION, ATTACHABLE = "mindmap>requirements", "evidence"
IMPORT = "host:repositoryBundle.import"
SIZE_LIMIT = 980 * 1024  # Leave room for the preview token and request envelope in the HTTP limit.
ROW_LIMIT = 5000
TYPES = {"string": str, "integer": int, "datetime": str}
LOCAL_FIELDS = {"revision", "created_at", "updated_at"}
NODE_UNIT = (REQUIREMENTS, "nodes")
TREE_UNIT = (REQUIREMENTS, "trees")
OPTIONAL_FIELDS = {TREE_UNIT: {"content_md": "", "source_url": None, "source_config_id": None,
                               "source_tree_name": None, "source_node_id": None},
                   NODE_UNIT: {"position": None, "source_node_id": None}}
RULE_FIELDS = ("gesture", "source", "target", "calls", "keep", "relation", "prefill")


def import_choices(choices):
    if choices is None:
        choices = {}
    if not isinstance(choices, dict) or set(choices) - {"nodes", "connections"}:
        raise ValueError("choices 需要 nodes 或 connections 对象")
    result = {}
    for group in ("nodes", "connections"):
        selected = choices.get(group, {})
        if not isinstance(selected, dict) or any(not key or value not in ("local", "incoming")
                                                for key, value in selected.items()):
            raise ValueError(f"{group} 逐项选择 local 或 incoming")
        result[group] = selected
    return result


def rule_definition(spec):
    return {field: spec[field] for field in RULE_FIELDS if field in spec}


def allowed_size(bundle):
    if len(dump(bundle).encode("utf-8")) > SIZE_LIMIT:
        raise ValueError("仓库交换包超过当前工作台单次可导入的大小")


@lru_cache(maxsize=1)
def bundle_validator():
    return validator(CONTRACT)


def key_for(handle):
    return handle.declaration["key"][0]


def label(unit):
    return ":".join(unit)


def row_content(row):
    return {name: value for name, value in row.items() if name not in LOCAL_FIELDS}


def validate_rows(unit, handle, rows, *, validate_contents=True):
    if len(rows) > ROW_LIMIT:
        raise ValueError(f"{label(unit)}：此版本每个导入单元最多处理 {ROW_LIMIT} 条记录")
    fields, key = handle.fields, key_for(handle)
    indexed = {}
    for row in rows:
        row = {**OPTIONAL_FIELDS.get(unit, {}), **row}
        if set(row) != fields.keys():
            bad = sorted(set(row) ^ fields.keys())
            raise ValueError(f"{label(unit)}：交换包字段不匹配：{', '.join(bad)}")
        identifier = row[key]
        if not isinstance(identifier, str) or not 1 <= len(identifier) <= 500 or identifier != identifier.strip():
            raise ValueError(f"{label(unit)}：缺少有效的记录键 {key}")
        if identifier in indexed:
            raise ValueError(f"{label(unit)}：重复记录键 {identifier}")
        if validate_contents:
            for field, declaration in fields.items():
                value = row[field]
                constraints = declaration.get("constraints", {})
                if value is None and not constraints.get("required"):
                    continue
                if type(value) is not TYPES[declaration["type"]]:
                    raise ValueError(f"{label(unit)} {identifier}.{field}：类型不符合声明")
                if isinstance(value, int) and not -(2**63) <= value < 2**63:
                    raise ValueError(f"{label(unit)} {identifier}.{field}：整数超过 SQLite 的存储范围")
                if isinstance(value, str) and not constraints.get("minLength", 0) <= len(value) <= constraints.get("maxLength", 200000):
                    raise ValueError(f"{label(unit)} {identifier}.{field}：长度不符合声明")
                if value not in constraints.get("enum", [value]):
                    raise ValueError(f"{label(unit)} {identifier}.{field}：值不在声明范围")
            if unit == (MINDMAP, "nodes") and row["item_type"] == "card":
                raise ValueError(f"{identifier}：复习卡片应由复习插件导出")
            if unit == (REQUIREMENTS, "nodes"):
                if len(identifier) > 80 or not NODE_ID.fullmatch(identifier):
                    raise ValueError(f"{identifier}：编号格式例如 REQ-APP-001 或 Q-APP-001")
                if identifier.startswith("Q-"):
                    body = row["content_md"] or ""
                    metadata = parse_metadata(body)
                    if not metadata or metadata["req_id"] != identifier or metadata.get("node_type") != "QUESTION" or metadata.get("parent") != row["parent_id"]:
                        raise ValueError(f"{identifier}：问题正文的编号、类型和父需求需与记录一致")
                    discussion_rounds(body, metadata)
            if unit == (REQUIREMENTS, "nodes") and (row["revision"] is None or row["revision"] < 1):
                raise ValueError(f"{identifier}：版本需要是大于零的整数")
            if unit == NODE_UNIT and row['position'] is not None and row['position'] < 0:
                raise ValueError(f"{identifier}：兄弟顺序须为非负整数")
        indexed[identifier] = row
    return indexed


class RepositoryBundles:
    """Resolve data through host bindings and restore references through the existing keep registration."""

    def __init__(self, bench):
        self.bench = bench
        self.host = bench.host

    def _handles(self, con, units=UNITS):
        plugins = {plugin: self.host.plugin(con, plugin) for plugin in dict.fromkeys(unit[0] for unit in units)}
        for plugin_id, signature, source in plugin_access.active_sources(con):
            if plugin_id in plugins and signature == digest(plugins[plugin_id].manifest) and any(
                    (plugin_id, table) in units for table in source["bindings"]):
                raise ValueError(f"{plugin_id} 有额外活动来源，此版交换包只支持默认绑定")
        return {unit: Table(self.host, con, plugins[unit[0]], unit[1], self.host.bindings(con, unit[0]), None) for unit in units}

    def _rows(self, unit, handle):
        where = "{item_type} <> 'card'" if unit == (MINDMAP, "nodes") else None
        return handle.rows(where, order="{" + key_for(handle) + "}", raw=True, limit=ROW_LIMIT + 1)

    @staticmethod
    def _portable(unit, row):
        defaults = OPTIONAL_FIELDS.get(unit, {})
        return {key: value for key, value in row.items() if key not in defaults or value != defaults[key]}

    def _configuration(self, con):
        row = con.execute("SELECT spec_json,state FROM platplus_interaction WHERE id=?", (CONNECTION,)).fetchone()
        spec = json.loads(row["spec_json"]) if row else None
        current = spec and spec.get("signature") == self.host._interaction_signature(spec)
        result = {"enabled": bool(row and row["state"] == "confirmed" and current)}
        return result, tuple(row) if row else None

    def _reference_table(self, con):
        row = con.execute("SELECT name FROM platplus_reference WHERE owner_plugin=? AND owner_table='nodes' AND attachable=?",
                          (REQUIREMENTS, ATTACHABLE)).fetchone()
        return quote(row[0]) if row else None

    def _reference_rows(self, con, owner_ids=None):
        table = self._reference_table(con)
        if not table:
            return []
        where = "" if owner_ids is None else " AND owner_key IN (SELECT value FROM json_each(?))"
        scope = () if owner_ids is None else (dump(owner_ids),)
        rows = list(con.execute(
            f"SELECT owner_key,source_key,created_at,orphaned_at FROM {table} "
            "WHERE source_plugin=? AND source_table='nodes'" + where + " ORDER BY owner_key,source_key LIMIT ?",
            (MINDMAP, *scope, ROW_LIMIT + 1)))
        if len(rows) > ROW_LIMIT:
            raise ValueError(f"证据关联超过此版本一次可处理的 {ROW_LIMIT} 条记录")
        return rows

    @staticmethod
    def _reference_payload(rows, node_ids):
        return [dict(requirementId=owner, nodeId=source, state="deleted" if orphaned or source not in node_ids else "ok",
                     createdAt=created, **({"orphanedAt": orphaned} if orphaned else {}))
                for owner, source, created, orphaned in rows]

    def export_options(self):
        with closing(self.host.connect()) as con:
            con.execute("BEGIN")
            trees = self._rows((REQUIREMENTS, "trees"), self._handles(con)[(REQUIREMENTS, "trees")])
            return {"trees": trees[:ROW_LIMIT], "truncated": len(trees) > ROW_LIMIT}

    def _evidence_nodes(self, handle, references):
        seeds = sorted({source for _, source, _, orphaned in references if not orphaned})
        if not seeds:
            return []
        table = quote(handle.binding["table"])
        key, parent, kind = (handle._column(field) for field in ("id", "parent_id", "item_type"))
        # The tree references a node, so its ancestor path must travel with it.
        # UNION visits each key once, even if existing data contains a loop.
        ids = [row[0] for row in handle.con.execute(f"""
            WITH RECURSIVE evidence(id) AS (
                SELECT value FROM json_each(?)
                UNION
                SELECT node.{parent} FROM {table} AS node JOIN evidence ON node.{key}=evidence.id
                WHERE node.{parent} IS NOT NULL AND node.{kind}<>'card'
            )
            SELECT id FROM evidence LIMIT ?
            """, (dump(seeds), ROW_LIMIT + 1))]
        if len(ids) > ROW_LIMIT:
            raise ValueError(f"证据节点及其上级超过此版本一次可处理的 {ROW_LIMIT} 条记录")
        return handle.rows("{id} IN (SELECT value FROM json_each(?)) AND {item_type}<>'card'",
                           (dump(ids),), order="{id}", raw=True)

    def _tree_export(self, con, handles, tree_id, root_id=None):
        tree = handles[(REQUIREMENTS, "trees")].get(tree_id, raw=True)
        if tree is None:
            raise ValueError("找不到所选需求树，请刷新后重新选择")
        handle = handles[NODE_UNIT]
        where, params = "{tree_id}=?", (tree_id,)
        if root_id is not None:
            root = handle.get(root_id, raw=True)
            if root is None or root["tree_id"] != tree_id:
                raise ValueError("所选节点不在当前需求树中")
            table = quote(handle.binding["table"])
            key, parent, tree_field = (handle._column(field) for field in ("req_id", "parent_id", "tree_id"))
            where += f""" AND {{req_id}} IN (
                WITH RECURSIVE
                branch(id) AS (SELECT ? UNION SELECT n.{key} FROM {table} n JOIN branch b
                    ON n.{parent}=b.id WHERE n.{tree_field}=? LIMIT ?),
                ancestry(id) AS (SELECT ? UNION SELECT n.{parent} FROM {table} n JOIN ancestry a
                    ON n.{key}=a.id WHERE n.{parent} IS NOT NULL AND n.{tree_field}=? LIMIT ?)
                SELECT id FROM branch UNION SELECT id FROM ancestry)"""
            params += (root_id, tree_id, ROW_LIMIT + 1, root_id, tree_id, ROW_LIMIT + 1)
        nodes = handle.rows(where, params, order="{req_id}", raw=True, limit=ROW_LIMIT + 1)
        if len(nodes) > ROW_LIMIT:
            raise ValueError(f"所选需求树超过此版本一次可处理的 {ROW_LIMIT} 个节点")
        refs = self._reference_rows(con, [node["req_id"] for node in nodes])
        active_refs = [ref for ref in refs if not ref["orphaned_at"]]
        evidence = []
        if active_refs:
            source = handles.get((MINDMAP, "nodes"))
            if source is None:
                source = self._handles(con, ((MINDMAP, "nodes"),))[(MINDMAP, "nodes")]
            evidence = self._evidence_nodes(source, active_refs)
        return {REQUIREMENTS: {"trees": [self._portable(TREE_UNIT, tree)],
                               "nodes": [self._portable(NODE_UNIT, row) for row in nodes]},
                MINDMAP: {"nodes": evidence}}, refs

    def export(self, tree_id=None, *, scope=None, root_id=None):
        if scope == REQUIREMENTS and not tree_id:
            raise ValueError("请先选择要导出的需求树")
        with closing(self.host.connect()) as con:
            con.execute("BEGIN")
            if scope == MINDMAP:
                unit = (MINDMAP, "nodes")
                handle = self._handles(con, (unit,))[unit]
                nodes = self._rows(unit, handle)
                if len(nodes) > ROW_LIMIT:
                    raise ValueError(f"思维导图超过此版本一次可处理的 {ROW_LIMIT} 个节点")
                plugins, refs = {MINDMAP: {"nodes": nodes}, REQUIREMENTS: {"trees": [], "nodes": []}}, []
            elif tree_id is None:
                handles = self._handles(con)
                plugins = {plugin: {} for plugin, _ in UNITS}
                for unit, handle in handles.items():
                    plugins[unit[0]][unit[1]] = [self._portable(unit, row) for row in self._rows(unit, handle)]
                refs = self._reference_rows(con)
            else:
                handles = self._handles(con, (TREE_UNIT, NODE_UNIT) if scope else UNITS)
                plugins, refs = self._tree_export(con, handles, tree_id, root_id)
            interaction, _ = self._configuration(con)
            rules = [] if scope else [{"id": rule["id"], "enabled": rule["effective"], "definition": rule_definition(rule)}
                     for rule in self.host.interactions(con) if rule["source"]["plugin"] != rule["target"]["plugin"]
                     and not rule["reason"] and (tree_id is None or rule["id"] == CONNECTION)]
            bundle = {"schema": SCHEMA, "plugins": plugins,
                      "configuration": {"interaction": interaction, "interactions": rules},
                      "references": self._reference_payload(refs, {row["id"] for row in plugins[MINDMAP]["nodes"]})}
        self._validate_bundle(bundle)
        return bundle

    @staticmethod
    def _validate_bundle(bundle):
        allowed_size(bundle)
        bundle_validator().validate(bundle)

    def _preset(self, con):
        spec = next((item for item in self.bench.preset["confirm"] if item["id"] == CONNECTION), None)
        if not spec:
            raise ValueError("当前工作台缺少需求证据关联预设")
        self.host.check_interaction(con, spec)
        return spec

    def _plan(self, con, bundle, apply_configuration, choices, expected, new, scope):
        units = UNITS
        if scope == MINDMAP:
            units = ((MINDMAP, "nodes"),)
        elif scope == REQUIREMENTS and not (bundle["plugins"][MINDMAP]["nodes"] or bundle["references"]):
            units = (TREE_UNIT, NODE_UNIT)
        handles = self._handles(con, units)
        pending, combined, conflicts = {}, {}, []
        node_conflicts, replacements = [], {}
        unchanged = 0
        current = {unit: validate_rows(unit, handle, self._rows(unit, handle), validate_contents=False)
                   for unit, handle in handles.items()}
        existing_nodes = current.get(NODE_UNIT, {})
        if (any(existing_nodes.get(key, {}).get('revision') != version for key, version in expected.items())
                or new.intersection(existing_nodes)):
            raise ConflictError('需求已变化，请重新读取并预览')
        for unit, handle in handles.items():
            incoming = validate_rows(unit, handle, bundle["plugins"][unit[0]][unit[1]])
            existing = current[unit]
            pending[unit] = set()
            combined[unit] = existing | {key: row for key, row in incoming.items() if key not in existing}
            for key, row in incoming.items():
                if key not in existing:
                    pending[unit].add(key)
                elif row_content(existing[key]) == row_content(row):
                    unchanged += 1
                elif unit == NODE_UNIT:
                    local = existing[key]
                    choice = choices["nodes"].get(key)
                    node_conflicts.append({"key": key, "local": row_content(local), "incoming": row_content(row),
                                           "choice": choice})
                    if choice == "incoming":
                        replacements[key] = combined[unit][key] = {**row, "revision": local["revision"]}
                    elif choice is None:
                        conflicts.append({"unit": label(unit), "key": key, "reason": "请选择保留哪一个需求节点"})
                    else:
                        unchanged += 1
                else:
                    conflicts.append({"unit": label(unit), "key": key, "reason": "目标已有同编号记录，内容不同"})
        if set(choices["nodes"]) - {row["key"] for row in node_conflicts}:
            raise ConflictError("需求冲突已变化，请重新预览")
        orders = self._order(combined, conflicts)
        inserts = {unit: [combined[unit][key] for key in orders[unit] if key in pending[unit]] for unit in units}
        existing_refs = (self._reference_payload(self._reference_rows(con), current[(MINDMAP, "nodes")])
                         if scope is None or bundle["references"] else [])
        references = self._plan_references(bundle, combined, existing_refs, conflicts)
        live_config, raw_config = self._configuration(con)
        incoming_enabled = bundle["configuration"]["interaction"]["enabled"]
        connections = [] if scope else self._plan_connections(con, bundle, choices["connections"], conflicts)
        if apply_configuration and CONNECTION in choices["connections"]:
            raise ValueError("请用同一个入口选择证据连接的导入方式")
        summary = {"counts": {"insert": sum(map(len, pending.values())), "unchanged": unchanged,
                              "references": len(references)}, "conflicts": conflicts,
                   "nodeConflicts": node_conflicts, "replacementCount": len(replacements), "connections": connections,
                   "configuration": {"currentEnabled": live_config["enabled"], "incomingEnabled": incoming_enabled,
                                     "apply": apply_configuration}}
        schema_version = con.execute("PRAGMA schema_version").fetchone()[0]
        registry = con.execute("SELECT revision FROM platplus_registry WHERE id=1").fetchone()[0]
        token = digest([bundle, summary, choices, scope, raw_config, existing_refs, schema_version, registry,
                        [(unit, handles[unit].binding, current[unit]) for unit in units]])
        if references or apply_configuration:
            self._preset(con)
        return {**summary, "previewToken": token}, handles, inserts, replacements, references

    def _plan_connections(self, con, bundle, choices, conflicts):
        incoming = bundle["configuration"].get("interactions", [])
        ids = {item["id"] for item in incoming}
        if len(ids) != len(incoming) or set(choices) - ids:
            raise ValueError("连接编号重复，或选择的连接已变化")
        if not incoming:
            return []
        local = {rule["id"]: rule for rule in self.host.interactions(con)}
        installed = {key: self.host.available[key] for key in self.host.installed(con) if key in self.host.available}
        approved_definitions = {spec["id"]: spec for spec in candidates(installed, self.host.shared(con))}
        approved_definitions.update({spec["id"]: spec for spec in self.bench.preset["confirm"]})
        result = []
        for item in incoming:
            key = item["id"]
            current = local.get(key)
            before = {"enabled": current["effective"], "definition": rule_definition(current)} if current else None
            after = {"enabled": item["enabled"], "definition": item["definition"]}
            reason = current["reason"] if current else None
            if not reason and (before is None or before["definition"] != after["definition"]):
                trusted = approved_definitions.get(key)
                if trusted is None or rule_definition(trusted) != after["definition"]:
                    reason = "规则定义不同，请在目标工作区核对声明和权限" if current else "目标未登记这条连接"
                else:
                    try:
                        self.host.check_interaction(con, trusted)
                    except (KeyError, ValueError) as error:
                        reason = str(error)
                    if reason is None and current and any(current.get(field) != trusted.get(field)
                                                          for field in ("source", "target", "keep")):
                        reason = "来源、落点或引用规则发生变化，请在数据与连接中处理"
            selected = choices.get(key, "local")
            if selected == "incoming" and reason:
                conflicts.append({"unit": "connection", "key": key, "reason": reason})
            result.append({"id": key, "local": before, "incoming": after, "choice": selected,
                           "reason": reason, "different": before != after})
        return result

    @staticmethod
    def _order(data, conflicts):
        orders = {}
        for unit, rows in data.items():
            graph = {}
            for key, row in rows.items():
                parent = row.get("parent_id")
                if unit == (REQUIREMENTS, "nodes"):
                    if row["tree_id"] not in data[(REQUIREMENTS, "trees")]:
                        conflicts.append({"unit": label(unit), "key": key, "reason": "需求树不存在"})
                    if parent in rows and row["tree_id"] != rows[parent]["tree_id"]:
                        conflicts.append({"unit": label(unit), "key": key, "reason": "父需求属于另一棵树"})
                if parent is not None and parent not in rows:
                    conflicts.append({"unit": label(unit), "key": key, "reason": f"父节点 {parent} 不存在"})
                graph[key] = [parent] if parent in rows else []
            try:
                orders[unit] = tuple(TopologicalSorter(graph).static_order())
            except CycleError as error:
                conflicts.append({"unit": label(unit), "key": error.args[1][0], "reason": "父子关系成环"})
                orders[unit] = ()
        return orders

    @staticmethod
    def _plan_references(bundle, data, existing, conflicts):
        local = {(ref["requirementId"], ref["nodeId"]): ref for ref in existing}
        seen = set()
        pending = []
        for ref in bundle["references"]:
            owner, node = key = (ref["requirementId"], ref["nodeId"])
            owner_exists = owner in data[(REQUIREMENTS, "nodes")]
            source_exists = node in data[(MINDMAP, "nodes")]
            reason = None
            if key in seen:
                reason = "交换包内证据关联重复"
            elif not owner_exists:
                reason = "引用的需求不存在"
            elif source_exists != (ref["state"] == "ok"):
                reason = "来源节点及其删除状态不一致"
            elif key in local:
                if ref["state"] != local[key]["state"]:
                    reason = "目标证据关联的删除状态不同"
            else:
                pending.append(ref)
            if reason:
                conflicts.append({"unit": ATTACHABLE, "key": f"{owner} → {node}", "reason": reason})
            seen.add(key)
        return pending

    def _restore_config(self, con, enable, request_id):
        default = self._preset(con)
        row = con.execute("SELECT spec_json FROM platplus_interaction WHERE id=?", (CONNECTION,)).fetchone()
        spec = default if row is None else json.loads(row[0])
        if any(spec.get(field) != default.get(field) for field in ("source", "target", "keep", "calls", "gesture")):
            raise ConflictError("目标工作台使用了自定义的证据连接，请在数据与连接中处理")
        self.host.check_interaction(con, spec)
        if row is not None:
            existing = next(rule for rule in self.host.interactions(con) if rule["id"] == CONNECTION)
            if enable and existing["reason"]:
                raise ConflictError(existing["reason"])
        stored = dict(spec)
        if row is None:
            stored["signature"] = self.host._interaction_signature(spec)
        state = "confirmed" if enable else "disabled"
        con.execute("""INSERT INTO platplus_interaction(id,spec_json,state,decided_by) VALUES (?,?,?,'repository-bundle')
            ON CONFLICT(id) DO UPDATE SET spec_json=excluded.spec_json,state=excluded.state,
            decided_by=excluded.decided_by,changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                    (CONNECTION, dump(stored), state))
        self.host._rebuild_references(con, request_id)
        self.host.bump_registry(con)

    def _write(self, con, summary, handles, inserts, replacements, references, request_id):
        # Apply confirmed configuration before linking. Defer disabling until the historical links are present.
        config = summary["configuration"]
        enable = config["incomingEnabled"]
        apply = config["apply"] and config["currentEnabled"] != enable
        if apply and enable:
            self._restore_config(con, enable, request_id)
        self._apply_connections(con, summary["connections"], request_id, enabled=True)
        warnings = []
        for unit, rows in inserts.items():
            if not rows:
                continue
            handle = handles[unit]
            allowed = {(handle.binding["table"], "insert")}
            reads, writes = self.host.foreign_key_scope(con, allowed)
            reads |= {(handle.binding["table"], column) for column in handle.binding["mapping"].values()}
            with guarded(con, IMPORT, reads, allowed | writes, entity_tables=self.host.labels(con),
                         triggers=schema_ledger.trigger_registry(con)) as guard:
                for row in rows:
                    handle.insert(row)
            warnings += guard.warnings
        if replacements:
            handle = handles[NODE_UNIT]
            table, mapping = handle.binding["table"], handle.binding["mapping"]
            reads = {(table, column) for column in mapping.values()}
            writes = reads - {(table, mapping[key_for(handle)])}
            fk_reads, fk_writes = self.host.foreign_key_scope(con, writes)
            with guarded(con, IMPORT, fk_reads | reads, fk_writes | writes, entity_tables=self.host.labels(con),
                         triggers=schema_ledger.trigger_registry(con)) as guard:
                for key, row in replacements.items():
                    handle.update(key, {field: value for field, value in row_content(row).items()
                                        if field != key_for(handle)})
            warnings += guard.warnings
        if references:
            spec = self._preset(con)
            table = self._reference_table(con)
            if not table:
                raise ValueError("目标工作台尚未登记证据关联，请先启用本工作台的导图证据连接")
            for ref in references:
                owner, node = ref["requirementId"], ref["nodeId"]
                self.host.keep(con, spec, spec["keep"][0], owner, node, request_id)
                con.execute(f"""UPDATE {table} SET created_at=COALESCE(?,created_at),
                    orphaned_at=CASE WHEN ? THEN COALESCE(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) END
                    WHERE owner_key=? AND source_key=? AND source_plugin=? AND source_table='nodes'""",
                    (ref.get("createdAt"), ref["state"] == "deleted", ref.get("orphanedAt"), owner, node, MINDMAP))
        if apply and not enable:
            self._restore_config(con, enable, request_id)
        self._apply_connections(con, summary["connections"], request_id, enabled=False)
        return warnings

    def _apply_connections(self, con, connections, request_id, *, enabled):
        selected = [item for item in connections if item["choice"] == "incoming" and item["different"]
                    and item["incoming"]["enabled"] == enabled]
        for item in selected:
            state = "confirmed" if enabled else "disabled"
            old = con.execute("SELECT spec_json FROM platplus_interaction WHERE id=?", (item["id"],)).fetchone()
            spec = json.loads(old[0]) if old else {"id": item["id"]}
            for field in RULE_FIELDS:
                spec.pop(field, None)
            spec.update(item["incoming"]["definition"])
            spec["signature"] = self.host._interaction_signature(spec)
            con.execute("""INSERT INTO platplus_interaction(id,spec_json,state,decided_by)
                VALUES (?,?,?,'repository-bundle') ON CONFLICT(id) DO UPDATE SET spec_json=excluded.spec_json,
                state=excluded.state,decided_by=excluded.decided_by,changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                        (item["id"], dump(spec), state))
        if selected:
            self.host._rebuild_references(con, f"{request_id}:{'enable' if enabled else 'disable'}")
            self.host.bump_registry(con)

    def _validate_scope(self, scope, bundle, apply_configuration, choices):
        if scope is None:
            return
        if apply_configuration or choices["connections"]:
            raise ValueError("请在仓库交换中导入连接设置")
        plugins = bundle["plugins"]
        requirements = plugins[REQUIREMENTS]
        if scope == MINDMAP:
            if requirements["trees"] or requirements["nodes"] or bundle["references"]:
                raise ValueError("请从需求管理或仓库交换导入含需求的数据包")
            return
        if not requirements["trees"]:
            raise ValueError("数据包没有需求树，请从思维导图导入导图数据")
        nodes = {row.get("id"): row.get("parent_id") for row in plugins[MINDMAP]["nodes"]
                 if isinstance(row.get("id"), str) and (row.get("parent_id") is None or isinstance(row["parent_id"], str))}
        pending = [ref["nodeId"] for ref in bundle["references"] if ref["state"] == "ok"]
        evidence = set()
        while pending:
            key = pending.pop()
            if key in nodes and key not in evidence:
                evidence.add(key)
                pending.append(nodes[key])
        if len(evidence) != len(plugins[MINDMAP]["nodes"]):
            raise ValueError("数据包包含与需求证据无关的导图节点，请从仓库交换导入")

    def preview(self, bundle, apply_configuration, choices=None, *, expected=None, new=None, scope=None):
        self._validate_bundle(bundle)
        choices = import_choices(choices)
        self._validate_scope(scope, bundle, apply_configuration, choices)
        expected, new = self._expectations(expected, new)
        with self.host.transaction() as con:
            summary, handles, inserts, replacements, references = self._plan(con, bundle, apply_configuration, choices, expected, new, scope)
            if not summary["conflicts"]:
                con.execute("SAVEPOINT repository_bundle_preview")
                try:
                    request_id = "bundle-preview:" + summary["previewToken"]
                    with provenance.attributed(con, request_id, IMPORT, "bundle"):
                        summary["warnings"] = self._write(con, summary, handles, inserts, replacements, references, request_id)
                    who = leases.HOLDER.get() or leases.holder(channel=provenance.CHANNEL.get())
                    leases.enforce(con, request_id, who)
                except (AccessDenied, sqlite3.IntegrityError, ValueError, ConflictError) as error:
                    summary["conflicts"].append({"unit": "import", "key": "", "reason": str(error)})
                finally:
                    con.execute("ROLLBACK TO repository_bundle_preview")
                    con.execute("RELEASE repository_bundle_preview")
        return summary

    @staticmethod
    def _expectations(expected, new):
        expected = {} if expected is None else expected
        new = [] if new is None else new
        if (not isinstance(expected, dict) or any(type(version) is not int or version < 1 for version in expected.values())
                or not isinstance(new, list) or any(not isinstance(key, str) for key in new)):
            raise ValueError('需求预期版本或新增编号无效')
        return expected, set(new)

    def apply(self, bundle, apply_configuration, preview_token, request_id, choices=None, *, expected=None, new=None, scope=None):
        self._validate_bundle(bundle)
        choices = import_choices(choices)
        self._validate_scope(scope, bundle, apply_configuration, choices)
        expected, new = self._expectations(expected, new)
        if not isinstance(preview_token, str) or not preview_token:
            raise ValueError("请先预览此交换包")

        def execute(con):
            summary, handles, inserts, replacements, references = self._plan(con, bundle, apply_configuration, choices, expected, new, scope)
            if summary["previewToken"] != preview_token:
                raise ConflictError("目标工作台或交换包已变化，请重新预览")
            if summary["conflicts"]:
                raise ConflictError("交换包有冲突，请在预览中查看")
            warnings = self._write(con, summary, handles, inserts, replacements, references, request_id)
            con.executemany("""INSERT INTO platplus_access_warning
                (request_id,operation,trigger_name,access,table_name,column_name) VALUES (?,?,?,?,?,?)""",
                ((request_id, IMPORT, warning["trigger"], warning["access"], warning["table"], warning["column"])
                 for warning in {tuple(item.values()): item for item in warnings}.values()))
            summary["warnings"] = warnings
            return {**summary, "requestId": request_id, "applied": True}

        audit = {"bundleHash": digest(bundle), "applyConfiguration": apply_configuration, "previewToken": preview_token}
        if scope:
            audit["plugin"] = scope
        if any(choices.values()):
            audit["choices"] = choices
        if expected or new:
            audit.update(expectedRevisions=expected, newRequirements=sorted(new))
        return self.bench.record_call(request_id, IMPORT, audit, "bundle", CONNECTION, execute)
