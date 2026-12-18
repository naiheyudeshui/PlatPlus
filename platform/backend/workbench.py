"""The reference workbench over one SQLite file (ADR 0016, redesign 9.6).

Platform tools (table bindings, triggers, leases, the change feed, schema ledger, manuals
and files) serve the shipped platplus/2 plugins. On first start each official plugin
is installed once and uses its own tables or the bindings specified by the preset. A later uninstall or rebind
survives a restart.
"""
from __future__ import annotations

from contextlib import closing
import hashlib
import json
import sqlite3
import sys
import uuid
from pathlib import Path

from jsonschema import Draft202012Validator

import leases
import metric_queries
import modules
import plugin_access
import provenance
import reference_summary
import schema_ledger
import user_triggers
from access_guard import AccessDenied, AuditedConnection, guarded, platform_table
from binding_profiles import BindingProfiles, ensure_storage as ensure_binding_profiles
from dataset_bindings import (binding_scope, bound_records, identifier, read_binding, schema_objects,
                              table_binding)
from file_assets import FileAssets
from manuals import context_help, install_manuals, manual_catalog, manual_page, save_workspace_help
from manifest_v2 import describe_browser
from plugin_host import Host, NotFound, digest, key_text
from repository_bundles import MINDMAP, REQUIREMENTS, RepositoryBundles
from workbench_plugins import ConflictError, ensure_storage as ensure_config_storage

ROOT = Path(__file__).resolve().parents[2]
VERSION = "0.2.0"
# Tool ordering is part of the workbench layout, independent of how tools access data.
TOOL_ORDER = ("plugins/official/table-grid", "plugins/official/table-catalog", "plugins/official/metrics",
         "plugins/official/table-print", "plugins/official/universal-visualizer", "plugins/official/sqlite-triggers",
         "plugins/official/component-lab", "plugins/official/mermaid-designer",
         "plugins/official/plugin-manager", "plugins/official/system-theme", "plugins/official/bug-feedback")
SYSTEM = ("platform/system/help",)
TABLE_TOOLS = ("study.table-grid", "official.table-print")
PLUGIN_ROLES = {
    **dict.fromkeys(("study.table-catalog", "official.plugin-manager", "official.sqlite-triggers",
                     "official.system-theme", "official.bug-feedback", "system.help"), "system-tool"),
    **dict.fromkeys(("study.table-grid", "official.table-print", "study.metrics"), "system-plugin"),
}
# Installation assigns these host services to the built-in tools. A manifest by
# itself cannot turn an ordinary plugin into a workspace administrator.
TOOL_SERVICES = {
    "system.help": {"help.show"},
    "official.system-theme": {"theme.manage"},
    "official.bug-feedback": {"feedback.submit"},
    "official.plugin-manager": {"plugins.manage"},
    "official.component-lab": {"components.design", "components.preview"},
    "official.sqlite-triggers": {"triggers.read", "triggers.preview", "triggers.create", "triggers.delete"},
    "official.mermaid-designer": {"files.initialize", "mermaid.documents.read", "mermaid.documents.write"},
    "official.universal-visualizer": {"files.initialize", "files.read", "files.upload"},
}
PROTECTED_PLUGINS = frozenset({"system.help", "official.plugin-manager"})
TOOL_ROUTES = {
    "/api/component-lab/designs": "components.design",
    "/api/component-lab/workspace": "components.preview",
    "/api/component-lab/close": "components.preview",
    "/api/triggers": "triggers.read", "/api/triggers/preview": "triggers.preview",
    "/api/triggers/create": "triggers.create", "/api/triggers/delete": "triggers.delete",
    "/api/v2/feedback": "feedback.submit", "/api/v2/plugins": "plugins.manage",
    "/api/v2/install": "plugins.manage", "/api/v2/uninstall": "plugins.manage",
}
FILE_PREFIX = "/api/platform/files/"
MERMAID_DOCUMENTS = "settings/plugin.official.mermaid-designer.documents"
# platplus/2 plugins in install order: a later one may bind to a table an earlier one registered.
PLUGINS = ("plugins/official/tasks", "plugins/official/calendar", "plugins/official/pomodoro",
           "plugins/official/stopwatch", "plugins/official/mindmap", "plugins/official/review",
           "plugins/official/requirements", "plugins/official/repository-bundles", *TOOL_ORDER)
PRESET = "apps/workbench/interactions-v2.json"
DATABASE, LEGACY_DATABASE = "platplus-workbench.sqlite", "platplus-productivity.sqlite"
MARKERS = ("platplus_workbench", "platplus_productivity")
BINDING_WRITE = "records.write"

METRICS_READ = {"/api/metrics": "metrics.read", "/api/metric-definitions": "metrics.definitions",
                "/api/dashboard": "metrics.dashboard"}
METRICS_WRITE = {"/api/metric-definition": "metrics.saveDefinition",
                 "/api/metric-definition/delete": "metrics.deleteDefinition", "/api/dashboard": "metrics.saveDashboard"}


def dump(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def ensure_workbench_storage(con):
    """Platform tables of the workbench itself (the host keeps its own registries)."""
    con.execute("CREATE TABLE IF NOT EXISTS platplus_workbench (id INTEGER PRIMARY KEY CHECK(id=1))")
    con.execute("INSERT OR IGNORE INTO platplus_workbench VALUES (1)")
    ensure_config_storage(con)
    ensure_binding_profiles(con)
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_operation_log (
        request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, rule_id TEXT,
        entry TEXT NOT NULL, input_json TEXT NOT NULL, result_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_access_warning (
        id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, operation TEXT NOT NULL,
        trigger_name TEXT NOT NULL, access TEXT NOT NULL, table_name TEXT NOT NULL, column_name TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_interaction_preset (
        rule_id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_data_binding (
        plugin_id TEXT NOT NULL, instance_id TEXT NOT NULL, input_id TEXT NOT NULL,
        source TEXT NOT NULL, mapping_json TEXT NOT NULL, revision INTEGER NOT NULL, base_table TEXT,
        PRIMARY KEY (plugin_id,instance_id,input_id))""")
    if not any(row[1] == "base_table" for row in con.execute("PRAGMA table_info(platplus_data_binding)")):
        con.execute("ALTER TABLE platplus_data_binding ADD COLUMN base_table TEXT")
    provenance.ensure_storage(con)
    modules.ensure_storage(con)
    leases.ensure_storage(con)


def record_warnings(con, request_id, operation, warnings):
    """Store each distinct access by an uncompiled trigger once per call."""
    seen = set()
    for item in warnings:
        key = tuple(item.values())
        if key not in seen:
            seen.add(key)
            con.execute("""INSERT INTO platplus_access_warning
                (request_id,operation,trigger_name,access,table_name,column_name) VALUES (?,?,?,?,?,?)""",
                        (request_id, operation, item["trigger"], item["access"], item["table"], item["column"]))


class Workbench:
    def __init__(self, root, data_dir, seed=False, *, extra=(), now=None, plugins=PLUGINS, preset=None, app_manuals=None):
        self.root = Path(root)
        self.app_manuals = app_manuals or {}
        data_dir = Path(data_dir).resolve()
        legacy = data_dir / LEGACY_DATABASE
        self.database = legacy if legacy.exists() and not (data_dir / DATABASE).exists() else data_dir / DATABASE
        self._check_database()
        self._prepare_storage()
        self.host = Host(self.database, [self.root / folder for folder in (*plugins, *SYSTEM, *extra)],
                         now=now, version=VERSION)
        self.host.ensure_apps(self._app_groups())
        self._sync_system_tools()
        self.preset = preset if preset is not None else json.loads((self.root / PRESET).read_text(encoding="utf-8"))
        self.installed_now = self._install_plugins()
        self._upgrade_requirements()
        self._grant_catalog_access()
        self._grant_record_access()
        self.host.refresh("workbench-start")
        self.seeded = self.host.seed(self.preset["confirm"])
        self.files = FileAssets(self.database, workspace_id="study")
        manual_packages = self.manual_packages()
        self.manual_owners = frozenset(manual_packages)
        with closing(self.connect()) as con:
            schema_ledger.observe(con, "platform", VERSION, "file-assets", lambda _: self.files.initialize())
            schema_ledger.observe(con, "platform", VERSION, "manuals", lambda con: install_manuals(
                con, manual_packages, self.help_targets))
        self.host.builtin_queries[metric_queries.PLUGIN] = lambda con: metric_queries.builtins(self.host, con)
        self.sync_registry()
        if seed:
            self._seed()

    # ------------------------------------------------------------------ storage
    def connect(self):
        con = sqlite3.connect(self.database, timeout=8, factory=AuditedConnection)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        return con

    def _check_database(self):
        self.database.parent.mkdir(parents=True, exist_ok=True)
        if self.database.exists():
            with closing(sqlite3.connect(self.database.as_uri() + "?mode=ro", uri=True)) as existing:
                names = {row[0] for row in existing.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if names & set(MARKERS) and not {"platplus_plugin", "platplus_table_binding"} <= names:
                    raise ValueError(f"{self.database}：请备份旧工作区，并使用支持旧库的 PlatPlus 版本升级到第二版后再打开")
            if names and not names & set(MARKERS):
                raise ValueError("请选择 PlatPlus 工作台专用数据目录")

    def _prepare_storage(self):
        with closing(self.connect()) as con:
            con.execute("PRAGMA journal_mode = WAL")
            schema_ledger.baseline(con)
            con.commit()
            schema_ledger.observe(con, "platform", VERSION, "workbench-storage", ensure_workbench_storage)
    @staticmethod
    def _exists(con, name):
        return name is not None and con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None

    def _app_groups(self):
        """Host-owned app/tool/system classification: plugins never declare it."""
        groups = {}
        for index, folder in enumerate(PLUGINS):
            groups[folder] = ("app", 10 + index)
        for index, folder in enumerate(TOOL_ORDER):
            groups[folder] = ("tool", 100 + index)
        for index, folder in enumerate(SYSTEM):
            groups[folder] = ("system", 200 + index)
        groups["plugins/official/repository-bundles"] = ("tool", 100 + len(TOOL_ORDER))
        result = {}
        for plugin_id, plugin in self.host.available.items():
            if plugin.dir is None:
                continue
            relative = plugin.dir.resolve().relative_to(self.root.resolve()).as_posix()
            group, order = groups.get(relative, ("app", 10 + len(result)))
            result[plugin_id] = {"group": group, "order": order}
        return result

    def _sync_system_tools(self):
        """Register Dock commands and the pane plugins offered by their drag handles."""
        tools = (
            ("system.help", "帮助", "help", "panel", "help"),
            ("system.language", "语言", "language", "action", "language"),
            ("system.theme", "外观", "sun", "action", "theme"),
            ("system.refresh", "刷新", "refresh", "action", "refresh"),
            ("system.delete", "删除", "delete", "drop", "delete"),
            ("system.feedback", "问题反馈", "bug", "panel", "feedback"),
        )
        with closing(self.connect()) as con, con:
            for index, (tool_id, label, icon, kind, command) in enumerate(tools):
                con.execute("""INSERT OR IGNORE INTO platplus_system_tool
                    (tool_id,label,icon,kind,command,config_json,sort_order,state)
                    VALUES (?,?,?,?,?,'{}',?,'available')""",
                            (tool_id, label, icon, kind, command, 200 + index))
            for tool_id, plugin_id in (("system.theme", "official.system-theme"), ("system.feedback", "official.bug-feedback")):
                con.execute("""UPDATE platplus_system_tool
                    SET config_json=json_set(config_json,'$.panePluginId',?)
                    WHERE tool_id=? AND json_type(config_json,'$.panePluginId') IS NULL""", (plugin_id, tool_id))

    def _install_plugins(self):
        """Install each official plugin the first time this workspace sees it."""
        with closing(self.connect()) as con:
            known = {row[0] for row in con.execute("SELECT plugin_id FROM platplus_plugin")}
        installed = []
        for plugin_id in self.host.available:
            if plugin_id in known:
                continue
            bind = {}
            with closing(self.connect()) as con:
                # Earlier v2 workspaces could still store metrics in this table.
                if plugin_id == metric_queries.PLUGIN and self._exists(con, "study_metric_setting"):
                    bind["settings"] = "study_metric_setting"
                for hint in self.preset.get("bind", []):
                    if hint["plugin"] != plugin_id or hint["table"] in bind:
                        continue
                    target = self.host.bindings(con, hint["to"]["plugin"]).get(hint["to"]["table"]) \
                        if hint["to"]["plugin"] in self.host.installed(con) else None
                    if target:
                        bind[hint["table"]] = target["table"]
            meta = self._app_groups().get(plugin_id, {"group": "app", "order": 0})
            self.host.install(plugin_id, bind=bind, request_id=f"workbench-install:{plugin_id}", actor="workbench",
                             app_group=meta["group"], app_order=meta["order"])
            installed.append(plugin_id)
        return installed

    def _once(self, marker):
        """True the first time `marker` is asked for in this workspace."""
        with closing(self.connect()) as con, con:
            return con.execute("INSERT OR IGNORE INTO platplus_interaction_preset(rule_id) VALUES (?)", (marker,)).rowcount > 0

    def _upgrade_requirements(self):
        plugin_id = "study.requirements"
        plugin = self.host.available.get(plugin_id)
        if plugin is None:
            return
        with closing(self.connect()) as con:
            previous = con.execute("SELECT version FROM platplus_plugin WHERE plugin_id=? AND state='installed'",
                                   (plugin_id,)).fetchone()
        if previous and previous[0] == "0.1.0" and plugin.manifest["version"] == "0.2.0":
            self.host.install(plugin_id, actor="workbench-upgrade", request_id="requirements-root-and-order-v2")

    def _grant_catalog_access(self):
        plugin_id = "study.table-catalog"
        if plugin_id not in self.host.available:
            return
        with closing(self.connect()) as con:
            if plugin_id not in self.host.installed(con):
                return
        request_id = "workbench:study.table-catalog:schema.list"
        with self.host.transaction() as con:
            existing = plugin_access.find(con, request_id)
            if existing is not None and existing["state"] == "approved" and not json.loads(existing["result_json"] or "null"):
                con.execute("UPDATE platplus_plugin_access SET result_json=? WHERE request_id=?",
                            (json.dumps(plugin_access.capture_catalog(con), ensure_ascii=False), request_id))
                self.host.bump_registry(con)
        if existing is not None and existing["state"] != "pending":
            return
        self.host.request_access(plugin_id, "capability", {"name": "schema.list"},
                                 purpose="浏览工作区数据来源", actor="workbench", request_id=request_id)
        self.host.decide_access(request_id, "approved", actor="workbench")

    def _grant_record_access(self):
        """Migrate the official table tools' existing access once, without granting future tables or columns."""
        for plugin_id in TABLE_TOOLS:
            if plugin_id not in self.host.available:
                continue
            with closing(self.connect()) as con:
                if plugin_id not in self.host.installed(con):
                    continue
                plugin = self.host.available[plugin_id]
                grants = {service: plugin_access.find(con, f"workbench:{plugin_id}:{service}")
                          for service in plugin.manifest["capabilities"]}
            for service, previous in grants.items():
                request_id = f"workbench:{plugin_id}:{service}"
                if previous is None:
                    self.host.request_access(plugin_id, "capability", {"name": service},
                                             purpose="保留工作台中现有数据表的访问权限",
                                             actor="workbench", request_id=request_id)
                if previous is None or previous["state"] == "pending":
                    self.host.decide_access(request_id, "approved", actor="workbench")

    def binding_inputs(self, con, plugin_id):
        if plugin_id in TABLE_TOOLS:
            plugin = self.host.plugin(con, plugin_id)
            editing = "records.update" in plugin.manifest["capabilities"]
            return {"rows": {"open": True, "write": "records" if editing else "read",
                             "writable": ["*"] if editing else []}}
        return None

    def _seed(self):
        """Synthetic records for a verification run (--seed); only into an empty workspace."""
        if not self._once("seed:verification"):
            return
        self.host.call("study.tasks", "task.create", args={"values": {"title": "验证跨插件拖放", "duration_min": 40}},
                       request_id="fixture-task-v2")
        root = self.host.call("study.mindmap", "node.create", args={"title": "交互演示", "content_md": "## 知识节点"},
                              request_id="fixture-node-root")["value"]["node"]["id"]
        for index, (title, text) in enumerate((("来源节点", "拖动此节点"), ("接收节点", "可拖到此节点内或前后"))):
            self.host.call("study.mindmap", "node.create", args={"title": title, "content_md": text, "parent_id": root},
                           request_id=f"fixture-node-{index}")

    # ------------------------------------------------------------------ manuals and help
    def manual_packages(self):
        packages = dict(self.app_manuals)
        folders = {}
        folders.update({plugin_id: plugin.dir for plugin_id, plugin in self.host.available.items()})
        packages.update({plugin_id: folder for plugin_id, folder in folders.items()
                         if any((folder / 'docs' / name).is_file() for name in ('manual.json', 'help.md'))})
        return packages

    def visible_manuals(self, con):
        return ((set(self.host.installed(con)) & self.host.available.keys()) |
                self.app_manuals.keys()) & self.manual_owners

    def help_targets(self, plugin_id):
        """What a manual's help index may point at: v1 targets, or a v2 plugin's modules and functions."""
        if plugin_id in self.host.available:
            plugin = self.host.available[plugin_id]
            return {*plugin.modules, *plugin.functions}
        if plugin_id in self.app_manuals:
            return set()
        return set()

    def require_tool_service(self, plugin_id, capability):
        if capability not in TOOL_SERVICES.get(plugin_id, ()):
            raise AccessDenied(f"{plugin_id} 无法使用宿主服务 {capability}")
        with closing(self.connect()) as con:
            plugin = self.host.plugin(con, plugin_id)
            if capability not in plugin.manifest.get("capabilities", ()):
                raise AccessDenied(f"{plugin_id} 未声明宿主服务 {capability}")

    def guard_tool_route(self, path, *, write=False):
        from component_lab import SETTING
        # Reserved even for clients without pane headers. Designs use their own version check.
        if path == FILE_PREFIX + "settings/" + SETTING:
            raise AccessDenied("请通过公共组件实验室读取或保存设计")
        caller = leases.HOLDER.get()
        if not caller or caller["kind"] != "pane":
            return
        service = TOOL_ROUTES.get(path)
        if path.startswith(FILE_PREFIX):
            resource = path.removeprefix(FILE_PREFIX)
            if resource in ("status", "initialize"):
                service = "files.initialize"
            elif write and resource == "upload":
                service = "files.upload"
            elif resource == MERMAID_DOCUMENTS:
                service = "mermaid.documents.write" if write else "mermaid.documents.read"
            elif not write and not resource.startswith(("settings/", "bundles/")):
                service = "files.read"
            else:
                raise AccessDenied("此文件操作由工作台管理")
        if service:
            self.require_tool_service(caller["plugin"], service)

    def bundle_scope(self, scope):
        owners = {MINDMAP, REQUIREMENTS}
        if scope is not None and scope not in owners:
            raise ValueError("未知的插件导入导出范围")
        caller = leases.HOLDER.get()
        if caller and caller["kind"] == "pane":
            plugin = caller["plugin"]
            required = scope or "study.repository-bundles"
            if plugin != required:
                raise AccessDenied("窗格只能在自己的范围内导入导出")
        return scope

    def tool_service(self, capability, plugin_id, payload=None):
        caller = leases.HOLDER.get()
        if caller and caller["kind"] == "pane" and caller["plugin"] != plugin_id:
            raise AccessDenied("窗格只能使用自己的宿主服务")
        self.require_tool_service(plugin_id, capability)
        if payload is None:
            if capability == "theme.manage":
                return {"available": True}
            if capability == "plugins.manage":
                return self.read_v2("plugins", {})
        elif isinstance(payload, dict):
            if capability == "feedback.submit":
                return self.write_v2("feedback", payload)
            if capability == "plugins.manage" and payload.get("op") in ("install", "uninstall"):
                return self.write_v2(payload["op"], payload)
        raise ValueError("宿主服务不支持此调用方式")

    def describe(self, *, include_inactive=False):
        """Mountable plugins of both formats for the workbench page (format 2 panes mount by modules)."""
        result = []
        installed = self.installed_panes() if not include_inactive else None
        for plugin_id, plugin in self.host.available.items():
            if (installed is not None and plugin_id not in installed) or not plugin.data["entry"]:
                continue
            services = sorted(TOOL_SERVICES.get(plugin_id, set()) & set(plugin.manifest.get("capabilities", ())))
            result.append({**describe_browser(plugin), "dir": str(plugin.dir), "services": services})
        return result

    def installed_panes(self):
        with closing(self.connect()) as con:
            return set(self.host.installed(con))

    # ------------------------------------------------------------------ tables seen by the platform tools
    def entity_tables(self, con):
        """(plugin, table) -> concrete table for the tool plugins and every active platplus/2 binding.

        Own bindings come last, so a reverse lookup names the plugin that created a shared table."""
        tables = {}
        for plugin_id, table, concrete in con.execute("""SELECT plugin_id,table_name,concrete FROM platplus_table_binding
                WHERE state='active' ORDER BY mode='own', plugin_id, table_name"""):
            tables[(plugin_id, table)] = concrete
        for plugin_id, _, group in plugin_access.active_sources(con):
            for table, binding in group["bindings"].items():
                tables[(plugin_id, f"{table}/{group['bindingId']}")] = binding["table"]
        return tables

    def trigger_sources(self, con):
        return self.host.trigger_sources(con)

    def sync_registry(self):
        """List metric queries and every compiled or audit trigger in the module registry (ADR 0013)."""
        with self.host.transaction() as con:
            if metric_queries.PLUGIN in self.host.installed(con):
                migrate = con.execute("INSERT OR IGNORE INTO platplus_interaction_preset(rule_id) VALUES (?)",
                                      ("workbench:metrics:approved-sql-migration",)).rowcount > 0
                metric_queries.sync(self.host, con, migrate=migrate)
            user_triggers.sync(con, self.trigger_sources(con))

    # ------------------------------------------------------------------ reads
    def read(self, path, params):
        self.guard_tool_route(path)
        if path == "/api/component-lab/designs":
            from component_lab import designs
            return designs(self)
        if path == "/api/repository-bundles/export":
            scope = self.bundle_scope(params.get("scope"))
            root_id = params.get("node")
            if root_id is not None and scope != REQUIREMENTS:
                raise ValueError("节点范围仅用于需求树导出")
            return RepositoryBundles(self).export(params.get("tree"), scope=scope, root_id=root_id)
        if path == "/api/repository-bundles/export-options":
            self.bundle_scope(None)
            return RepositoryBundles(self).export_options()
        if path.startswith("/api/v2/"):
            return self.read_v2(path.removeprefix("/api/v2/"), params)
        if path == "/api/bindings":
            plugin, instance = params.get("pluginId"), params.get("instanceId")
            with closing(self.connect()) as con:
                if plugin is None:
                    inputs = {}
                    for plugin_id in set(TABLE_TOOLS).intersection(self.host.installed(con)):
                        inputs[plugin_id] = self.binding_inputs(con, plugin_id)
                    return {"inputs": inputs}
                inputs = self.binding_inputs(con, plugin)
                if inputs is None or not isinstance(instance, str) or not 1 <= len(instance) <= 150:
                    raise ValueError("需要已声明的插件和实例")
                bound = {name: read_binding(con, plugin, instance, name) for name in inputs}
            return {"inputs": inputs, "bound": {name: value for name, value in bound.items() if value}}
        if path == "/api/triggers":
            with closing(self.connect()) as con:
                registry = {item["name"]: item for item in modules.entries(con, plugin_id=user_triggers.REGISTRY, kind="trigger")}
                triggers = schema_ledger.triggers(con, self.trigger_sources(con))
                for trigger in triggers:
                    item = registry.get(trigger["name"])
                    trigger.update({"origin": item["origin"] if item else None,
                                    "reads": modules.labels(item["reads"]) if item else [],
                                    "writes": modules.labels(item["writes"]) if item else [],
                                    "requestId": item["requestId"] if item else None,
                                    "removable": bool(item) and item["origin"]["kind"] in ("user", "agent")})
                return {"triggers": triggers}
        if path == "/api/leases":
            with closing(self.connect()) as con, con:
                return {"leases": leases.active(con, params.get("table"), params.get("key"))}
        if path == "/api/changes":
            with closing(self.connect()) as con:
                return self.changes(con, params.get("since"))
        if path == "/api/impact":
            with closing(self.connect()) as con:
                return self.impact(con, params.get("table"), params.get("key"))
        if path == "/api/operations":
            with closing(self.connect()) as con:
                return {"operations": self.operation_rules(con)}
        if path == "/api/modules":
            with closing(self.connect()) as con:
                return {"plugins": modules.manifest_view(modules.entries(
                    con, plugin_id=params.get("plugin") or None, include_deleted=params.get("deleted") == "1"))}
        if path == "/api/schema":
            with closing(self.connect()) as con:
                objects = schema_objects(con, self.entity_tables(con))
                for item in objects:
                    version = self.host.version_for(con, item["name"])
                    if version:
                        item["versionColumn"] = version["column"]
                return {"objects": objects}
        if path == "/api/provenance/cell":
            with closing(self.connect()) as con:
                return self.cell(con, params.get("entity"), params.get("key"), params.get("field"))
        if path == "/api/schema/changes":
            with closing(self.connect()) as con:
                warnings = [dict(row) for row in con.execute("""SELECT request_id AS requestId, operation,
                    trigger_name AS triggerName, access, table_name AS tableName, column_name AS columnName,
                    created_at AS createdAt FROM platplus_access_warning ORDER BY id DESC LIMIT 200""")]
                return {"changes": schema_ledger.changes(con), "drift": schema_ledger.drift(con),
                        "accessWarnings": warnings}
        if path in ("/api/manuals/catalog", "/api/manuals/page"):
            self.require_tool_service("system.help", "help.show")
            with closing(self.connect()) as con:
                contents = manual_catalog(con, self.visible_manuals(con), params.get('locale'))
                if path.endswith('/catalog'):
                    return {"documents": contents}
                entry = next((item for item in contents if item['id'] == params.get('document')), None)
                if entry:
                    page = manual_page(con, entry['plugin_id'], params.get('page') or entry['pageId'],
                                       params.get('locale'), anchor=params.get('anchor'))
                    if page:
                        return {**page, "owner": entry['plugin_id']}
                raise NotFound('找不到帮助章节')
        if path == "/api/manuals/context":
            self.require_tool_service("system.help", "help.show")
            with closing(self.connect()) as con:
                plugin = params.get("plugin")
                if plugin not in self.visible_manuals(con):
                    return None
                target, module = params.get('target'), params.get('module')
                declared = self.help_targets(plugin)
                if target not in declared and module not in declared:
                    return None
                manual = context_help(con, plugin, target, module, params.get('locale'))
                if manual:
                    if plugin in self.host.available and plugin not in TABLE_TOOLS:
                        manual["bindings"] = [item for item in self.host.describe_bindings(plugin)]
                    else:
                        manual["bindings"] = [{**(read_binding(con, plugin, params.get("instance"), input_id) or
                                                  {"inputId": input_id, "source": None, "revision": 0}),
                                               "write": requirement["write"]}
                                              for input_id, requirement in (self.binding_inputs(con, plugin) or {}).items()]
                return manual
        if path == "/api/manuals/locales":
            with closing(self.connect()) as con:
                rows = [dict(row) for row in con.execute("""SELECT plugin_id AS pluginId, locale, COUNT(*) AS chapters
                    FROM platplus_manual_section GROUP BY plugin_id,locale ORDER BY plugin_id,locale""")]
                return {"coverage": rows}
        if path in METRICS_READ:
            return self.host.call(metric_queries.PLUGIN, METRICS_READ[path])["value"]
        return None

    def read_v2(self, path, params):
        if path == "binding-profiles":
            return BindingProfiles(self).list(params.get("plugin"))
        if path == "access":
            plugin_id = params.get("plugin") or None
            requests = self.host.access_requests(plugin_id)
            with closing(self.connect()) as con:
                plugin = self.host.available.get(plugin_id) if plugin_id in self.host.installed(con) else None
                capabilities = [name for name in plugin.manifest.get("capabilities", ())
                                if name in plugin_access.SERVICES] if plugin else []
            return {"requests": requests, "capabilities": capabilities}
        if path == "plugin-inventory":
            with closing(self.connect()) as con:
                apps = {row[0]: row[1] for row in con.execute("SELECT plugin_id,state FROM platplus_app")}
                inventory = []
                for plugin_id, plugin in sorted(self.host.available.items()):
                    manifest = plugin.manifest
                    inventory.append({"plugin": plugin_id, "format": manifest["format"],
                                      "role": PLUGIN_ROLES.get(plugin_id, "business"),
                                      "state": apps.get(plugin_id, "available"),
                                      "capabilities": manifest.get("capabilities", []),
                                      "additionalSources": manifest.get("additionalSources", False)})
                return {"plugins": inventory, "systemTools": self.host.system_tools(con)}
        if path in ("service/schema.list", "service/records.read"):
            caller = leases.HOLDER.get()
            if caller and caller["kind"] == "pane" and caller["plugin"] != params.get("plugin"):
                raise AccessDenied("窗格只能使用自己的宿主服务")
            with closing(self.connect()) as con:
                plugin = self.host.plugin(con, params.get("plugin"))
                service = path.removeprefix("service/")
                signature = digest(plugin.manifest)
                if service == "schema.list":
                    scope = plugin_access.catalog_scope(con, plugin, signature)
                else:
                    plugin_access.require_capability(con, plugin, signature, service)
                    scope = plugin_access.object_scope(con, plugin, signature, service)
                return {"objects": [{**item, "columns": [column for column in item["columns"]
                                 if column["name"] in scope[item["name"]]]}
                                    for item in schema_objects(con, self.entity_tables(con)) if item["name"] in scope]}
        if path.startswith("service/"):
            return self.tool_service(path.removeprefix("service/"), params.get("plugin"))
        if path == "registry":
            with closing(self.connect()) as con:
                return self.host.registry(con)
        if path == "apps":
            with closing(self.connect()) as con:
                return {"revision": self.host.revision(con), "apps": self.host.apps(con)}
        if path == "modules":
            with closing(self.connect()) as con:
                return {"revision": self.host.revision(con), "modules": self.host.modules(con)}
        if path == "system-tools":
            with closing(self.connect()) as con:
                return {"revision": self.host.revision(con), "systemTools": self.host.system_tools(con)}
        if path == "page-templates":
            with closing(self.connect()) as con:
                return {"revision": self.host.revision(con), "pageTemplates": self.host.page_templates(con)}
        if path == "plugins":
            with closing(self.connect()) as con:
                states = dict(con.execute("SELECT plugin_id,state FROM platplus_plugin").fetchall())
            return {"plugins": [{"id": plugin_id, "name": plugin.text("plugin.name", plugin_id),
                                 "version": plugin.manifest["version"], "state": states.get(plugin_id, "available"),
                                 "tables": list(plugin.tables), "modules": list(plugin.modules),
                                 "manageable": plugin_id not in PROTECTED_PLUGINS}
                                for plugin_id, plugin in self.host.available.items()]}
        if path == "bindings":
            with closing(self.connect()) as con:
                tables = [{"name": row[0], "createdBy": row[1], "status": row[2]} for row in
                          con.execute("SELECT name,created_by,status FROM platplus_table ORDER BY name")]
            return {"bindings": self.host.describe_bindings(params.get("plugin") or None), "tables": tables}
        if path == "interactions":
            with closing(self.connect()) as con:
                registered = self.host.interactions(con)
            known = {item["id"] for item in registered}
            labelled = [{**item, "label": self.host.label(item)} for item in registered]
            candidates = [{**item, "label": self.host.label(item)} for item in self.host.candidates() if item["id"] not in known]
            return {"interactions": labelled, "candidates": candidates}
        if path == "references":
            return {"references": self.references()}
        if path == "references/rows":
            return {"rows": self.host.reference_rows(params.get("plugin"), params.get("table"), params.get("attachable"),
                                                     params.get("owner") or None)}
        if path == "referenced-by":
            return {"references": self.host.referenced_by(params.get("plugin"), params.get("table"), params.get("key"))}
        return None

    def references(self):
        """Every generated association table with counts of its references and their state (redesign 7)."""
        result = []
        with closing(self.connect()) as con:
            for name, owner, table, attachable, cardinality in con.execute(
                    "SELECT name,owner_plugin,owner_table,attachable,cardinality FROM platplus_reference ORDER BY name").fetchall():
                if not self._exists(con, name):
                    continue
                total, orphaned = con.execute(f"SELECT COUNT(*), COUNT(orphaned_at) FROM {identifier(name)}").fetchone()
                sources = [dict(zip(("plugin", "table", "count"), row)) for row in con.execute(
                    f"SELECT source_plugin,source_table,COUNT(*) FROM {identifier(name)} GROUP BY 1,2 ORDER BY 1,2")]
                view = self.host.view_name(owner, table)
                result.append({"name": name, "plugin": owner, "table": table, "attachable": attachable,
                               "cardinality": cardinality, "total": total, "orphaned": orphaned, "sources": sources,
                               "view": view if con.execute("SELECT 1 FROM sqlite_master WHERE type='view' AND name=?", (view,)).fetchone() else None})
        return result

    # ------------------------------------------------------------------ writes
    def write(self, path, payload):
        if not isinstance(payload, dict):
            raise ValueError("预期 JSON 对象")
        self.guard_tool_route(path, write=True)
        if path == "/api/component-lab/designs":
            from component_lab import designs
            return designs(self, payload)
        if path in ("/api/repository-bundles/preview", "/api/repository-bundles/import"):
            scope = self.bundle_scope(payload.get("scope"))
            apply_configuration = payload.get("applyConfiguration", False)
            if not isinstance(apply_configuration, bool):
                raise ValueError("applyConfiguration 需要布尔值")
            choices = payload.get("choices")
            expected = payload.get("expectedRevisions")
            new = payload.get("newRequirements")
            bundles = RepositoryBundles(self)
            if path.endswith("/preview"):
                return bundles.preview(payload.get("bundle"), apply_configuration, choices, expected=expected, new=new, scope=scope)
            return bundles.apply(payload.get("bundle"), apply_configuration,
                                 payload.get("previewToken"), payload.get("requestId"), choices, expected=expected, new=new, scope=scope)
        if path.startswith("/api/v2/"):
            return self.write_v2(path.removeprefix("/api/v2/"), payload)
        if path == "/api/bindings":
            return self.bind(payload)
        if path == "/api/bindings/records":
            return self.binding_records(payload)
        if path == "/api/manuals/workspace":
            return self.record_call(payload.get("requestId"), "help.updateSection", payload, "plugin", None,
                                    lambda con: save_workspace_help(con, payload))
        if path == "/api/leases":
            return self.lease(payload)
        if path == "/api/triggers/preview":
            with closing(self.connect()) as con:
                return user_triggers.public(user_triggers.preview(con, self.entity_tables(con), payload.get("sql")))
        if path in ("/api/triggers/create", "/api/triggers/delete"):
            request_id = payload.get("requestId") or "trigger-" + uuid.uuid4().hex
            origin = modules.caller_origin()
            if path.endswith("create"):
                handler = lambda con: user_triggers.create(  # noqa: E731
                    con, self.entity_tables(con), payload.get("sql"), payload.get("scopeHash"),
                    origin=origin, request_id=request_id, replace=payload.get("replace") is True)
            else:
                handler = lambda con: user_triggers.delete(con, payload.get("name"), origin=origin,  # noqa: E731
                                                           request_id=request_id)
            return self.record_call(request_id, "trigger." + path.rsplit("/", 1)[1], payload, "host", None, handler)
        if path == "/api/metric/preview":
            return self.host.call(metric_queries.PLUGIN, "metrics.preview", args={"sql": payload.get("sql")})["value"]
        if path == "/api/metric/access/request":
            who = leases.HOLDER.get() or {}
            if who.get("kind") == "pane" and who.get("plugin") != metric_queries.PLUGIN:
                raise AccessDenied("请从指标栏提交查询读取权限申请")
            return metric_queries.request(self.host, payload)
        if path in METRICS_WRITE:
            args = {key: value for key, value in payload.items() if key != "requestId"}
            if path == "/api/dashboard":
                args = {"settings": dump(args)}
            return self.host.call(metric_queries.PLUGIN, METRICS_WRITE[path], args=args,
                                  request_id=payload.get("requestId") or "metrics-" + uuid.uuid4().hex)["value"]
        return None

    def write_v2(self, path, payload):
        host, request_id = self.host, payload.get("requestId")
        if path.startswith("service/"):
            body = payload.get("payload")
            if not isinstance(body, dict):
                raise ValueError("宿主服务需要 payload 对象")
            return self.tool_service(path.removeprefix("service/"), payload.get("plugin"), body)
        if path in ("access/request", "access/decide") and (leases.HOLDER.get() or {}).get("kind") == "pane":
            raise AccessDenied("请在插件管理的授权页面处理申请")
        if path == "access/request":
            name = payload.get("capability")
            scope = {"name": name}
            if name != "schema.list" or payload.get("table") is not None:
                scope.update(table=payload.get("table"), columns=payload.get("columns", []))
            return host.request_access(payload.get("plugin"), "capability", scope, purpose=payload.get("purpose"),
                                       actor="local-operator", request_id=request_id)
        if path == "access/decide":
            return host.decide_access(request_id, payload.get("state"), actor="local-operator")
        if path == "binding-profiles/preview":
            return BindingProfiles(self).preview(payload)
        if path == "binding-profiles/apply":
            return BindingProfiles(self).apply(payload)
        if path == "call":
            # A read declares no writes and needs no request ID; it still settles due rows first.
            return host.call(payload.get("plugin"), payload.get("function"), this=payload.get("this"),
                             args=payload.get("args") or {}, request_id=request_id, board=payload.get("board"),
                             expected=payload.get("expected"), binding_id=payload.get("bindingId"))
        if path == "gesture":
            if not isinstance(request_id, str) or not 1 <= len(request_id) <= 150:
                raise ValueError("操作需要请求标识 requestId")
            return host.gesture({key: payload.get(key) for key in ("gesture", "source", "target", "values", "interaction")},
                                request_id=request_id)
        if path == "board/drop":
            return host.drop_board(payload.get("board"))
        if path == "interactions/register":
            spec = payload.get("spec")
            if not isinstance(spec, dict):
                raise ValueError("需要交互登记 spec")
            return host.register(spec, state=payload.get("state", "confirmed"))
        if path == "interactions/state":
            return host.set_state(payload.get("id"), payload.get("state"))
        if path == "interactions/call-state":
            index = payload.get("index")
            if type(index) is not int or type(payload.get("enabled")) is not bool:
                raise ValueError("需要后续函数序号和 enabled")
            return host.set_call_state(payload.get("id"), index, payload["enabled"])
        if path == "install":
            bind = payload.get("bind") or {}
            if not isinstance(bind, dict):
                raise ValueError("bind 必须是对象")
            return host.install(payload.get("plugin"), bind=bind, request_id=request_id)
        if path == "uninstall":
            if payload.get("plugin") in PROTECTED_PLUGINS:
                raise AccessDenied("工作台内置管理工具必须保持安装")
            return host.uninstall(payload.get("plugin"), request_id=request_id)
        if path == "rebind/preview":
            return host.rebind_preview(payload.get("plugin"), payload.get("table"), payload.get("concrete"),
                                       payload.get("resolutions"))
        if path == "rebind/apply":
            return host.rebind_apply(payload.get("plugin"), payload.get("table"), payload.get("concrete"),
                                     payload.get("hash"), payload.get("resolutions"), request_id=request_id)
        if path == "tables/drop":
            return host.drop_retired(payload.get("table"), request_id=request_id)
        if path == "page-templates":
            return host.save_page_template(payload, request_id=request_id)
        if path == "page-templates/update":
            return host.update_page_template(payload.get("id"), payload.get("fields") or {},
                                              expected_revision=payload.get("expectedRevision"))
        if path == "page-templates/import":
            return host.import_page_templates(payload.get("items") or [])
        if path == "page-templates/delete":
            return host.delete_page_template(payload.get("id"))
        if path == "feedback":
            return host.add_feedback(payload.get("title"), payload.get("body"), payload.get("context"))
        if path == "system-tools":
            return host.set_system_tool(payload.get("id"), **{key: payload[key] for key in
                ("label", "icon", "kind", "command", "config", "state") if key in payload})
        if path == "references/release":
            return host.release(payload.get("plugin"), payload.get("table"), payload.get("attachable"),
                                payload.get("owner"), payload.get("source"))
        if path == "references/summary":
            return reference_summary.batch(host, payload, leases.HOLDER.get())
        if path == "referenced-by":
            return {"references": host.referenced_by(payload.get("plugin"), payload.get("table"), payload.get("key"))}
        return None

    # ------------------------------------------------------------------ tool plugins' bound records
    def binding_input(self, con, payload):
        plugin = payload.get("pluginId")
        instance = payload.get("instanceId")
        input_id = payload.get("inputId")
        requirement = (self.binding_inputs(con, plugin) or {}).get(input_id)
        if not requirement or not isinstance(instance, str) or not 1 <= len(instance) <= 150:
            raise ValueError("需要已声明的数据用途和实例")
        who = leases.HOLDER.get()
        if plugin in TABLE_TOOLS and who and who["kind"] == "pane" and \
                (who["plugin"], who["instance"]) != (plugin, instance):
            raise AccessDenied("窗格只能访问自己的数据绑定")
        return plugin, instance, input_id, requirement

    @staticmethod
    def source_kind(con, name):
        row = con.execute("SELECT type FROM sqlite_schema WHERE name=?", (name,)).fetchone()
        return row[0] if row else None

    def record_permissions(self, con, plugin_id, source, *, operation="read"):
        """Resolve the approved scopes for a system plugin against the current table or view."""
        if plugin_id not in TABLE_TOOLS:
            return None
        plugin = self.host.plugin(con, plugin_id)
        signature = digest(plugin.manifest)
        permissions = {}
        for kind in ("read", "update", "delete"):
            service = "records." + kind
            scope = plugin_access.object_scope(con, plugin, signature, service) \
                if service in plugin.manifest["capabilities"] else {}
            permissions[kind] = source in scope if kind == "delete" else scope.get(source, set())
        columns = {row["name"] for row in con.execute("SELECT * FROM pragma_table_xinfo(?)", (source,))
                   if row["hidden"] != 1}
        permissions["read"] &= columns
        if not permissions["read"]:
            raise AccessDenied(f"{plugin_id} 尚未获准读取 {source}，请在插件管理中申请")
        version = self.host.version_for(con, source)
        if version and version["column"] not in permissions["read"]:
            permissions.update(update=set(), delete=False)
        if operation != "read" and not permissions.get(operation):
            label = {"update": "修改", "delete": "删除"}.get(operation, "执行操作")
            raise AccessDenied(f"{plugin_id} 尚未获准{label} {source}")
        if self.source_kind(con, source) == "view":
            plugin_access.check_view(con, plugin, signature, source, sorted(permissions["read"]))
        return permissions

    def bind(self, payload):
        with closing(self.connect()) as con, con:
            con.execute("BEGIN IMMEDIATE" if payload.get("apply") is True else "BEGIN")
            plugin, _, _, requirement = self.binding_input(con, payload)
            if payload.get("createOwned") is True:
                raise ValueError("通用数据工具只能绑定已有数据源")
            name = payload.get("source")
            if payload.get("apply") is True:
                if platform_table(name):
                    raise ValueError("平台表不能作为数据绑定的来源")
            scope = self.record_permissions(con, plugin, name)
            return table_binding(con, payload, requirement, scope=scope)

    def binding_records(self, payload):
        operation = payload.get("op", "read")
        if operation not in ("read", "update", "delete"):
            raise ValueError("未知记录操作")

        def prepare(con):
            plugin, instance, input_id, requirement = self.binding_input(con, payload)
            if operation != "read" and requirement["write"] != "records":
                raise ValueError("此用途没有声明 records.write，请使用所属插件的操作")
            binding = read_binding(con, plugin, instance, input_id)
            if binding is None or binding["revision"] != payload.get("bindingRevision"):
                raise ConflictError("请重新读取当前数据绑定")
            if binding["baseTable"]:
                raise ConflictError("请重新绑定当前数据源")
            source = binding["source"]
            scope = self.record_permissions(con, plugin, source, operation=operation)
            version = self.host.version_for(con, source)

            def handle(current):
                return bound_records(current, plugin, instance, input_id, requirement, payload, version=version, scope=scope)

            if operation == "read":
                return handle(con)
            if operation == "delete":
                self.confirm_delete(con, binding, payload)
            # Translate the approved operation into the guard inside the transaction that writes.
            access = binding_scope(con, binding, requirement, operation, version=version, scope=scope)
            return handle, access

        if operation == "read":
            with closing(self.connect()) as con:
                con.execute("BEGIN")
                return prepare(con)
        return self.record_call(payload.get("requestId"), "records." + str(operation), payload, "binding",
                                None, None, prepare=prepare)

    def confirm_delete(self, con, binding, payload):
        """A bound delete runs only with the hash of the impact the user was shown (ADR 0014)."""
        key = payload.get("key")
        if binding["baseTable"] or not isinstance(key, dict) or len(key) != 1:
            raise ValueError("只能按单列主键删除表中的记录")
        if payload.get("impactHash") != self.impact(con, binding["source"], next(iter(key.values())))["hash"]:
            raise ConflictError("删除前请先查看影响；影响已变化，需要重新确认")

    def record_call(self, request_id, operation, payload, entry, rule_id, handler, *, prepare=None):
        """Replay-safe execution of a platform or tool-plugin call, under its declared reads and writes."""
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 150 or not isinstance(operation, str):
            raise ValueError("缺少操作或请求标识")
        encoded = dump(payload)
        with closing(self.connect()) as con, con:
            con.execute("BEGIN IMMEDIATE")
            previous = con.execute("SELECT operation,input_json,result_json FROM platplus_operation_log WHERE request_id=?",
                                   (request_id,)).fetchone()
            if previous:
                if previous[0] != operation or previous[1] != encoded:
                    raise ConflictError("相同请求标识不能用于不同操作")
                return json.loads(previous[2])
            warnings = []
            tables = self.entity_tables(con)
            access = None
            if prepare is not None:
                handler, access = prepare(con)
            if access is None:
                with provenance.attributed(con, request_id, operation, entry):
                    result = handler(con)
            else:
                reads, writes = access
                self.host.settle(con)
                labels = {table: f"{owner}:{name}" for (owner, name), table in tables.items()}
                with provenance.attributed(con, request_id, operation, entry), \
                        guarded(con, operation, reads, writes, entity_tables=labels,
                                triggers=schema_ledger.trigger_registry(con)) as active:
                    result = handler(con)
                warnings = active.warnings
            who = leases.HOLDER.get() or leases.holder(channel=provenance.CHANNEL.get())
            leases.enforce(con, request_id, who)
            import notices
            notices.from_verdicts(self.host.run_checks(con, request_id))
            con.execute("""INSERT INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json,channel,
                           holder_plugin,holder_instance) VALUES (?,?,?,?,?,?,?,?,?)""",
                        (request_id, operation, rule_id, entry, encoded, dump(result), provenance.CHANNEL.get(),
                         who.get("plugin"), who.get("instance")))
            record_warnings(con, request_id, operation, warnings)
            return result

    # ------------------------------------------------------------------ edit leases, change feed, impact
    def resolve_rows(self, con, items):
        """[(table, row key)] from [{entity|table, key}]; an entity is 'plugin:table'."""
        if not isinstance(items, list):
            raise ValueError("items 必须是数组")
        tables, rows = self.entity_tables(con), []
        for item in items:
            if not isinstance(item, dict):
                raise ValueError("每项需要 entity 或 table 以及 key")
            if "entity" in item:
                owner, _, name = str(item["entity"]).partition(":")
                table = tables.get((owner, name))
                if table is None:
                    raise ValueError(f"未声明的数据类 {item['entity']}")
            else:
                table = item.get("table")
            if not isinstance(table, str) or not self._exists(con, table):
                raise ValueError("锁定对象需要存在的业务表")
            rows.append((table, leases.row_key(item.get("key"))))
        return rows

    def lease(self, payload):
        """Acquire, renew or release an edit lease for the pane that sends the request (ADR 0014)."""
        who = leases.HOLDER.get() or leases.holder(channel=provenance.CHANNEL.get())
        op = payload.get("op")
        with closing(self.connect()) as con, con:
            con.execute("BEGIN IMMEDIATE")
            if op == "acquire":
                return leases.acquire(con, self.resolve_rows(con, payload.get("items")), who,
                                      ttl=payload.get("ttl", leases.TTL_DEFAULT), label=payload.get("label"))
            if op == "renew":
                return leases.renew(con, payload.get("group"), who, ttl=payload.get("ttl", leases.TTL_DEFAULT))
            if op == "release":
                return leases.release(con, payload.get("group"), who)
        raise ValueError("op 必须是 acquire、renew 或 release")

    def users(self, con, changed):
        """Who uses these tables: tool entities, bound panes, plugins bound to them, owners of references, modules."""
        changed, found = set(changed), []
        for plugin_id, instance, input_id, source, base in con.execute(
                "SELECT plugin_id,instance_id,input_id,source,base_table FROM platplus_data_binding"):
            for table in {source, base} & changed:
                found.append({"plugin": plugin_id, "instance": instance, "table": table, "via": f"binding:{input_id}"})
        for table in sorted(changed):
            for plugin, abstract, _ in self.host.bound_to(con, table):
                found.append({"plugin": plugin.id, "instance": None, "table": table, "via": f"table:{abstract}"})
        # A row shown through a reference changes the owner's view as well (redesign 2.5).
        concrete = {(plugin_id, table): name for plugin_id, table, name in con.execute(
            "SELECT plugin_id,table_name,concrete FROM platplus_table_binding WHERE state='active'")}
        # Include the declared sources when the *last* relation was just removed.
        # Looking only at the remaining rows would leave stale badges on the source.
        declarations = None
        for name, owner, abstract, attachable in con.execute(
                "SELECT name,owner_plugin,owner_table,attachable FROM platplus_reference").fetchall():
            if not self._exists(con, name):
                continue
            pairs = {tuple(pair) for pair in con.execute(
                f"SELECT DISTINCT source_plugin,source_table FROM {identifier(name)}").fetchall()}
            sources = {concrete.get(pair) for pair in pairs}
            for table in sorted(({name} | sources) & changed):
                found.append({"plugin": owner, "instance": None, "table": table, "via": f"reference:{attachable}"})
            if name in changed:
                if declarations is None:
                    declarations = self.host._references(con)
                pairs.update(declarations.get((owner, abstract, attachable), {}).get("sources", {}))
            for table in sorted({name, concrete.get((owner, abstract))} & changed):
                for source in sorted({plugin for plugin, source_table in pairs if (plugin, source_table) in concrete}):
                    found.append({"plugin": source, "instance": None, "table": table, "via": f"referenced-by:{attachable}"})
        for item in modules.entries(con):
            for table in sorted({table for table, _ in item["reads"] | item["writes"]} & changed):
                found.append({"plugin": item["plugin"], "instance": None, "table": table,
                              "via": f"{item['kind']}:{item['name']}", "origin": item["origin"]})
        return found

    def changes(self, con, since):
        """Tables and rows changed after `since` (a write-record cursor) and who uses them."""
        cursor = con.execute("SELECT COALESCE(MAX(id),0) FROM platplus_cell_change").fetchone()[0]
        if since in (None, ""):
            return {"cursor": cursor, "tables": {}, "users": []}
        try:
            since = int(since)
        except ValueError:
            raise ValueError("since 必须是整数") from None
        changed, requests = {}, set()
        for table, key, request_id in con.execute(
                "SELECT table_name,row_key,request_id FROM platplus_cell_change WHERE id>? AND id<=? ORDER BY id LIMIT 5000",
                (since, cursor)):
            keys = changed.setdefault(table, [])
            if key not in keys and len(keys) < 50:
                keys.append(key)
            requests.add(request_id)
        sources = []
        for request_id in sorted(item for item in requests if item):
            # A gesture's calls log as <request>#<n>; the gesture itself names the pane.
            row = con.execute("""SELECT operation,holder_plugin,holder_instance,channel FROM platplus_operation_log
                WHERE request_id=? OR request_id LIKE ? ESCAPE '\\' ORDER BY request_id=? DESC LIMIT 1""",
                              (request_id, request_id.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "#%",
                               request_id)).fetchone()
            sources.append({"requestId": request_id, "operation": row[0] if row else None,
                            "plugin": row[1] if row else None, "instance": row[2] if row else None,
                            "channel": row[3] if row else None})
        return {"cursor": cursor, "tables": changed, "requests": [item["requestId"] for item in sources],
                "sources": sources, "outside": None in requests, "users": self.users(con, set(changed))}

    def impact(self, con, table, key=None):
        """What deleting a table or one of its rows would affect: references, users and active edits."""
        if not isinstance(table, str) or not self._exists(con, table):
            raise ValueError("需要存在的表")
        key = None if key in (None, "") else str(key)
        references = []
        for (other,) in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
            for row in con.execute("SELECT \"table\",\"from\",\"to\",on_delete FROM pragma_foreign_key_list(?)", (other,)).fetchall():
                if row[0] != table:
                    continue
                count = None
                if key is not None:
                    keys = [info[1] for info in sorted(con.execute("SELECT * FROM pragma_table_info(?)", (table,)), key=lambda info: info[5]) if info[5]]
                    locate = identifier(keys[0]) if len(keys) == 1 else "rowid"
                    column = row[2] or (keys[0] if len(keys) == 1 else "rowid")
                    target = con.execute(f"SELECT {identifier(column)} FROM {identifier(table)} WHERE CAST({locate} AS TEXT)=?",
                                         (str(key),)).fetchone()
                    count = 0 if target is None else con.execute(
                        f"SELECT COUNT(*) FROM {identifier(other)} WHERE {identifier(row[1])}=?", (target[0],)).fetchone()[0]
                references.append({"table": other, "column": row[1], "onDelete": row[3], "rows": count})
        kept = []
        if key is not None:
            for plugin, abstract, _ in self.host.bound_to(con, table):
                kept += self.host.referenced_by(plugin.id, abstract, key)
            kept = [dict(item) for item in {dump(item): item for item in kept}.values()]
        users = self.users(con, {table})
        triggers = [{"name": name, "owner": owner} for name, owner in con.execute(
            "SELECT name,owner_plugin FROM platplus_schema_object WHERE type='trigger' AND table_name=? AND owner_plugin<>?",
            (table, provenance.AUDIT_OWNER))]
        digest = hashlib.sha256(dump([table, key, references, kept, users, triggers]).encode()).hexdigest()
        return {"table": table, "key": key, "references": references, "keptBy": kept, "users": users,
                "triggers": triggers, "leases": leases.active(con, table, key), "hash": digest}

    # ------------------------------------------------------------------ declared rules and cell provenance
    def operation_rules(self, con):
        """Every declared function with the guards and checks that judge its writes (ADR 0015, 0016)."""
        result = []
        for plugin_id in self.host.installed(con):
            plugin = self.host.available.get(plugin_id)
            if plugin is None:
                continue
            if plugin_id in TABLE_TOOLS and "records.update" in plugin.manifest["capabilities"]:
                result.append({"id": f"{plugin_id}:{BINDING_WRITE}", "plugin": plugin_id, "operation": BINDING_WRITE,
                               "kind": "binding", "checks": "bound", "guards": "bound"})
            bindings = self.host.bindings(con, plugin_id)
            for name, declaration in plugin.functions.items():
                item = {"id": f"{plugin_id}:{name}", "plugin": plugin_id, "operation": name,
                        "kind": "clock" if declaration.get("clock") else "write" if declaration.get("writes") else "read"}
                try:
                    _, writes = plugin.access(name, bindings)
                except Exception:
                    result.append({**item, "checks": None, "guards": None, "reason": "表尚未绑定"})
                    continue
                written = {table for table, _ in writes}
                checks, guards = [], []
                for table in sorted(written):
                    for other, abstract, binding in self.host.bound_to(con, table):
                        columns = {(table, column) for column in binding["mapping"].values()} | {(table, "insert"), (table, "*")}
                        if not writes & columns:
                            continue
                        for check_name, check in other.checks.items():
                            if check["table"] == abstract:
                                checks.append({"plugin": other.id, "check": check_name, "entity": f"{other.id}:{abstract}",
                                               "fields": check["fields"]})
                        for guard in other.tables[abstract].get("guards", []):
                            guards.append({"plugin": other.id, "guard": guard["id"], "entity": f"{other.id}:{abstract}",
                                           "events": guard.get("events", [])})
                result.append({**item, "checks": checks, "guards": guards})
        return result

    def cell(self, con, entity, key, field):
        """Who may write this cell, which checks judge it and how it changed (newest first)."""
        owner, _, name = str(entity).partition(":")
        if owner not in self.host.available:
            raise NotFound("找不到已安装的插件")
        binding = self.host.bindings(con, owner).get(name)
        plugin = self.host.available[owner]
        if binding is None or field not in binding["mapping"]:
            raise ValueError("数据表没有对应的绑定或字段")
        table, column = binding["table"], binding["mapping"][field]
        writers, checks = [], []
        for other, abstract, other_binding in self.host.bound_to(con, table):
            bindings = self.host.bindings(con, other.id)
            for function, declaration in other.functions.items():
                try:
                    _, writes = other.access(function, bindings)
                except Exception:
                    continue
                if {(table, column), (table, "*"), (table, "insert")} & writes:
                    kind = "clock" if declaration.get("clock") else "reactive" if declaration.get("on") else "action"
                    writers.append({"plugin": other.id, "operation": function, "kind": kind})
            fields = {value: field_name for field_name, value in other_binding["mapping"].items()}
            for check_name, check in other.checks.items():
                if check["table"] != abstract or fields.get(column) not in check["fields"]:
                    continue
                latest = con.execute("""SELECT request_id,ok,message,created_at FROM platplus_check_verdict
                    WHERE plugin_id=? AND check_name=? AND table_name=? AND row_key=? ORDER BY created_at DESC, rowid DESC LIMIT 1""",
                                     (other.id, check_name, table, str(key))).fetchone()
                checks.append({"plugin": other.id, "check": check_name, "fields": check["fields"],
                               "latest": None if latest is None else {"requestId": latest[0], "ok": bool(latest[1]),
                                                                      "message": latest[2], "at": latest[3]}})
        for plugin_id, instance, input_id, source, mapping, base in con.execute(
                "SELECT plugin_id,instance_id,input_id,source,mapping_json,base_table FROM platplus_data_binding"):
            if table not in (source, base) or column not in json.loads(mapping).values():
                continue
            if plugin_id in TABLE_TOOLS:
                try:
                    permission = self.record_permissions(con, plugin_id, source)
                except (NotFound, AccessDenied):
                    continue
                if column not in permission["read"] or column not in permission["update"]:
                    continue
            writers.append({"plugin": plugin_id, "operation": BINDING_WRITE, "kind": "binding",
                            "instance": instance, "input": input_id})
        for trigger, origin_kind, origin_id, written in con.execute("""SELECT name,origin_kind,origin_id,writes_json
                FROM platplus_module WHERE kind='trigger' AND status='active' AND origin_kind IN ('user','agent')"""):
            if {(table, column), (table, "insert")} & {tuple(item) for item in json.loads(written)}:
                writers.append({"plugin": "official.sqlite-triggers", "operation": trigger, "kind": "trigger",
                                "origin": {"kind": origin_kind, "id": origin_id}})
        return {"entity": f"{plugin.id}:{name}", "table": table, "key": str(key), "field": field, "column": column,
                "writers": writers, "checks": checks, "history": provenance.cell_history(con, table, key, column)}


__all__ = ["Workbench", "NotFound", "key_text", "PLUGINS", "SYSTEM"]
