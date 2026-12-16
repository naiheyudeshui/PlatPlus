"""Named combinations of concrete tables for one plugin's active binding."""

import json
import time
from contextlib import closing

from manifest_v2 import quote, slug
from plugin_host import digest, dump
from workbench_plugins import ConflictError
import schema_ledger


def ensure_storage(con):
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_binding_profile (
        plugin_id TEXT NOT NULL, name TEXT NOT NULL, bindings_json TEXT NOT NULL,
        PRIMARY KEY(plugin_id, name))""")


class BindingProfiles:
    def __init__(self, bench):
        self.bench = bench
        self.host = bench.host

    @staticmethod
    def stored(con, plugin_id):
        return {row[0]: json.loads(row[1]) for row in con.execute(
            "SELECT name,bindings_json FROM platplus_binding_profile WHERE plugin_id=? ORDER BY name", (plugin_id,))}

    def list(self, plugin_id):
        with closing(self.host.connect()) as con:
            return self._list(con, plugin_id)

    def _list(self, con, plugin_id):
        self.host.plugin(con, plugin_id)
        current = self.host.bindings(con, plugin_id)
        return {"current": current, "profiles": [
            {"name": name, "tables": {key: binding["table"] for key, binding in bindings.items()},
             "active": all(current.get(key, {}).get("table") == binding["table"] and
                           current[key]["mapping"] == binding["mapping"] for key, binding in bindings.items())
                       and current.keys() == bindings.keys()}
            for name, bindings in self.stored(con, plugin_id).items()]}

    def _plan(self, con, plugin_id, name, tables, action):
        plugin = self.host.plugin(con, plugin_id)
        if not plugin.tables or not isinstance(name, str) or not 1 <= len(name.strip()) <= 80 or action not in ("save", "switch"):
            raise ValueError("需要有业务表的插件、配置名称和操作")
        name = name.strip()
        current = self.host.bindings(con, plugin_id)
        profiles = self.stored(con, plugin_id)
        if action == "save":
            if name == "安装绑定" or name in profiles:
                raise ConflictError("该绑定配置已存在，请使用新名称")
            if not isinstance(tables, dict) or tables.keys() != plugin.tables.keys():
                raise ValueError("请给每个抽象表选择已有表或新建")
            selections = {}
            for table, concrete in tables.items():
                if concrete is not None and (not isinstance(concrete, str) or not concrete):
                    raise ValueError("已有表需要表名，新表使用 null")
                previous = current.get(table, {})
                mapping = previous.get("mapping") if concrete == previous.get("table") else None
                selections[table] = {"table": concrete, "mapping": mapping}
        else:
            if tables is not None:
                raise ValueError("切换使用已保存的配置")
            if name not in profiles or profiles[name].keys() != plugin.tables.keys():
                raise ValueError("未找到符合当前清单的配置")
            selections = profiles[name]

        planned, reports = {}, []
        for table in self.host._table_order(plugin):
            selected = selections[table]
            concrete = selected["table"]
            if concrete is None:
                suffix = digest([plugin.id, name, table])[:12]
                concrete = f"pp_{slug(plugin.id)}__{slug(table)}__profile_{suffix}"
                if self.host._exists(con, concrete):
                    raise ConflictError(f"新表名称 {concrete} 已占用")
                mapping = {field: field for field in plugin.fields(table)}
                report = {"warnings": [], "errors": [], "missing": []}
            else:
                self.host._check_primary_source(con, plugin, concrete)
                registered = con.execute("SELECT status FROM platplus_table WHERE name=?", (concrete,)).fetchone()
                if registered is None or registered[0] != "active":
                    raise ValueError(f"{concrete} 不是已登记的可用业务表")
                report = self.host.compatibility(con, plugin, table, concrete, selected["mapping"])
                mapping = report["mapping"]
                if report["errors"] or report["missing"] or mapping.keys() != plugin.fields(table).keys():
                    raise ValueError(f"{concrete} 未满足 {table} 的字段或主键要求：{'；'.join(report['errors'])}")
            planned[table] = {"table": concrete, "mapping": mapping}
            if selected["table"] is not None:
                self.host._check_source_references(con, plugin, table, concrete, planned, mapping=mapping)
            users = sorted({other.id for other, _, _ in self.host.bound_to(con, concrete) if other.id != plugin.id})
            reports.append({"table": table, "from": current.get(table, {}).get("table"), "to": concrete,
                            "create": selected["table"] is None, "users": users, "warnings": report["warnings"]})
        if len({binding["table"] for binding in planned.values()}) != len(planned):
            raise ValueError("同一配置里的不同抽象表需要各自对应一张实际表")

        affected = {item["table"] for item in reports if item["from"] != item["to"] or
                    current.get(item["table"], {}).get("mapping") != planned[item["table"]]["mapping"]}
        connections = [rule["id"] for rule in self.host.interactions(con) if
                       any(rule[side]["plugin"] == plugin_id and
                           plugin.modules.get(rule[side]["module"], {}).get("over") in affected
                           for side in ("source", "target"))]
        blockers = self._blockers(con, plugin_id, current, planned, affected) if action == "switch" and affected else []
        plan = {"plugin": plugin_id, "name": name, "action": action, "tables": reports,
                "connections": connections, "blockers": blockers}
        plan["hash"] = digest([plan, planned, current, self.host.revision(con), digest(plugin.manifest),
                               con.execute("PRAGMA schema_version").fetchone()[0]])
        return plan, planned, current

    def _blockers(self, con, plugin_id, current, planned, affected):
        blockers = set()
        for name, owner, table in con.execute("SELECT name,owner_plugin,owner_table FROM platplus_reference"):
            for abstract in affected:
                if con.execute(f"""SELECT 1 FROM {quote(name)}
                    WHERE (?=? AND ?=?) OR (source_plugin=? AND source_table=?) LIMIT 1""",
                               (plugin_id, owner, abstract, table, plugin_id, abstract)).fetchone():
                    blockers.add("受影响的表已有持久引用")
        for abstract in affected:
            for concrete in {current[abstract]["table"], planned[abstract]["table"]}:
                if con.execute("SELECT 1 FROM platplus_lease WHERE table_name=? AND expires_at>? LIMIT 1",
                               (concrete, time.time())).fetchone():
                    blockers.add(f"{concrete} 有正在编辑的记录")
        if con.execute("""SELECT 1 FROM platplus_board WHERE json_extract(source_json,'$.plugin')=?
            OR json_extract(target_json,'$.plugin')=? LIMIT 1""", (plugin_id, plugin_id)).fetchone():
            blockers.add("插件还有通过拖放准备的操作")
        for abstract in affected:
            mapping = current[abstract]["mapping"]
            if plugin_id in {"study.pomodoro", "study.stopwatch"} and "status" in mapping:
                if con.execute(f"SELECT 1 FROM {quote(current[abstract]['table'])} "
                               f"WHERE {quote(mapping['status'])} IN ('running','paused') LIMIT 1").fetchone():
                    blockers.add("请先结束当前计时")
        return sorted(blockers)

    def preview(self, payload):
        with closing(self.host.connect()) as con:
            con.execute("BEGIN")
            return self._plan(con, payload.get("plugin"), payload.get("name"), payload.get("tables"), payload.get("action"))[0]

    def apply(self, payload):
        request_id = payload.get("requestId")

        def execute(con):
            plan, bindings, current = self._plan(con, payload.get("plugin"), payload.get("name"),
                                                  payload.get("tables"), payload.get("action"))
            if plan["hash"] != payload.get("hash"):
                raise ConflictError("绑定配置预览已过期，请重新预览")
            if plan["blockers"]:
                raise ConflictError("；".join(plan["blockers"]))
            plugin, name = self.host.plugin(con, plan["plugin"]), plan["name"]
            if plan["action"] == "save":
                con.execute("INSERT OR IGNORE INTO platplus_binding_profile VALUES (?,?,?)",
                            (plugin.id, "安装绑定", dump(current)))
                for item in plan["tables"]:
                    if not item["create"]:
                        continue
                    abstract, concrete = item["table"], item["to"]
                    sql = self.host._ddl(con, plugin, abstract, concrete, bindings)
                    schema_ledger.apply_migration(con, plugin.id, plugin.manifest["version"],
                                                  f"profile:{request_id}:{abstract}", sql)
                    con.execute("INSERT INTO platplus_table(name,created_by,created_from) VALUES (?,?,?)",
                                (concrete, plugin.id, abstract))
                con.execute("INSERT INTO platplus_binding_profile VALUES (?,?,?)", (plugin.id, name, dump(bindings)))
            else:
                for abstract, binding in bindings.items():
                    if (current[abstract]["table"], current[abstract]["mapping"]) != (binding["table"], binding["mapping"]):
                        self.host._write_binding(con, plugin.id, abstract, binding["table"], binding["mapping"],
                                                 "shared", request_id, "user", [])
                self.host._mount(con, plugin, request_id, "user")
            self.host._refresh(con, request_id)
            self.host.bump_registry(con)
            return {**plan, **self._list(con, plugin.id)}

        return self.bench.record_call(request_id, "host:bindingProfile." + str(payload.get("action")),
                                      payload, "host", None, execute)
