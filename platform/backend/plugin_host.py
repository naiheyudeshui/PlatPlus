"""The platplus/2 host: plugins that install alone, tables bound at install, one write pipeline.

Registries (ADR 0016):

- platplus_plugin          installed plugins and their versions;
- platplus_table           concrete tables, with who created them (history, not ownership);
- platplus_table_binding   which concrete table each abstract table of each plugin uses;
- platplus_interaction     confirmed gestures -> functions (calls, chained calls, kept references);
- platplus_reference       association tables generated for attachables (ppr_*), with views (ppv_*).

Every write a plugin function makes goes through Context.table(...), which is the write
pipeline: translate abstract fields through the binding, run under the function's declared
scope, let every bound plugin's guards refuse in the database, record the change, then run
every bound plugin's checks, enforce edit leases and log the request. Rebinding with data
merges rows through the same code, so no entry judges a row differently.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
from datetime import datetime, timedelta
import hashlib
import importlib.util
import json
import re
import sqlite3
import sys
import uuid
from pathlib import Path

from jsonschema import Draft202012Validator

import leases
import notices
import plugin_access
import provenance
import schema_ledger
from access_guard import AccessDenied, AuditedConnection, guarded, platform_table
from manifest_v2 import AFFINITY, ManifestError, candidates, compatible, load_plugin, quote, slug
from workbench_plugins import ConflictError

HOST = "platform.host"
REFERENCES = "platform.references"
READONLY = "platform.rebind"
DEPTH_LIMIT = 8


class NotFound(LookupError):
    pass


def dump(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, default=str)


def digest(value):
    return hashlib.sha256(dump(value).encode("utf-8")).hexdigest()


def default_sql(default):
    """A declared field default as a column DEFAULT clause; added columns fill existing rows with it too."""
    if default is None:
        return ""
    if isinstance(default, str):
        return " DEFAULT '" + default.replace("'", "''") + "'"
    return " DEFAULT " + repr(int(default) if isinstance(default, bool) else default)


def key_text(value):
    return leases.row_key(value)


def ensure_platform_storage(con):
    """Platform tables every workspace has, whatever plugins are installed."""
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_operation_log (
        request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, rule_id TEXT,
        entry TEXT NOT NULL, input_json TEXT NOT NULL, result_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    provenance.ensure_storage(con)
    leases.ensure_storage(con)
    plugin_access.ensure_storage(con)
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_plugin (
        plugin_id TEXT PRIMARY KEY, version TEXT NOT NULL, manifest_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('installed','uninstalled')),
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    # Host-owned application catalogue: a plugin never declares whether it is an app,
    # a tool or a system tool (ADR 0016, module registry). A third-party plugin is an
    # app unless the installer (the host) puts it in another group.
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_app (
        plugin_id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT,
        app_group TEXT NOT NULL CHECK(app_group IN ('app','tool','system')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK(state IN ('installed','uninstalled')),
        manifest_hash TEXT,
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    # Monotonic snapshot version for /api/v2/registry. It changes when the set of
    # installed apps, their bindings or their interaction registrations change.
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_registry (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 1,
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("INSERT OR IGNORE INTO platplus_registry(id,revision) VALUES (1,1)")
    # Host-owned system tools: help, language, appearance, refresh, delete, feedback...
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_system_tool (
        tool_id TEXT PRIMARY KEY, label TEXT NOT NULL, icon TEXT,
        kind TEXT NOT NULL CHECK(kind IN ('action','panel','drop')),
        command TEXT, config_json TEXT NOT NULL DEFAULT '{}',
        sort_order INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK(state IN ('available','disabled')),
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_page_template (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, layout_json TEXT NOT NULL,
        viewport_json TEXT, icon TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL,
        context_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_table (
        name TEXT PRIMARY KEY, created_by TEXT, created_from TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_table_binding (
        plugin_id TEXT NOT NULL, table_name TEXT NOT NULL, concrete TEXT NOT NULL,
        mapping_json TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('own','shared')),
        state TEXT NOT NULL CHECK(state IN ('active','detached')), revision INTEGER NOT NULL,
        request_id TEXT, decided_by TEXT, warnings_json TEXT NOT NULL DEFAULT '[]',
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (plugin_id, table_name))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_interaction (
        id TEXT PRIMARY KEY, spec_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('confirmed','disabled')), decided_by TEXT NOT NULL,
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_interaction_preset (
        rule_id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_reference (
        name TEXT PRIMARY KEY, owner_plugin TEXT NOT NULL, owner_table TEXT NOT NULL, attachable TEXT NOT NULL,
        cardinality TEXT NOT NULL, exclusive_along TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE (owner_plugin, owner_table, attachable))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_board (
        id TEXT PRIMARY KEY, interaction TEXT NOT NULL, source_json TEXT NOT NULL, target_json TEXT NOT NULL,
        args_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_chain_log (
        request_id TEXT PRIMARY KEY, interaction TEXT NOT NULL, after TEXT NOT NULL, function TEXT NOT NULL,
        owner_key TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('done','failed','skipped')), message TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))""")


class Host:
    def __init__(self, database, plugin_dirs, *, now=None, version="0.2.0"):
        self.database = Path(database)
        self.version = version
        self.now = now or datetime.now
        self.available = {}
        for directory in plugin_dirs:
            plugin = load_plugin(directory)
            if plugin.id in self.available:
                raise ManifestError(f"重复的插件 ID {plugin.id}")
            self.available[plugin.id] = plugin
        self._modules = {}
        self._validators = {}
        self.builtin_queries = {}
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as con:
            con.execute("PRAGMA journal_mode = WAL")
            schema_ledger.baseline(con)
            con.commit()
            schema_ledger.observe(con, "platform", self.version, "host-storage", ensure_platform_storage)
        self._expire_changed_access()

    def _expire_changed_access(self):
        with self.transaction() as con:
            changed = set()
            expired = False
            for row in con.execute("SELECT * FROM platplus_plugin_access WHERE state='approved'").fetchall():
                plugin = self.available.get(row["plugin_id"])
                if plugin and digest(plugin.manifest) != row["manifest_hash"]:
                    plugin_access.decide(con, row, "revoked", HOST, None)
                    expired = True
                    if row["kind"] == "source":
                        changed.add(row["plugin_id"])
            for plugin_id in changed:
                plugin = self.available.get(plugin_id)
                if plugin and plugin_id in self.installed(con):
                    self._mount(con, plugin, "access-manifest-changed", HOST)
                else:
                    schema_ledger.install_triggers(con, plugin_id, self.version, [], actor=HOST,
                                                   request_id="access-manifest-changed")
            if expired:
                self.bump_registry(con)

    # ------------------------------------------------------------------ connections and registries
    def connect(self):
        con = sqlite3.connect(self.database, timeout=8, factory=AuditedConnection)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        return con

    @contextmanager
    def transaction(self):
        with closing(self.connect()) as con:
            con.execute("BEGIN IMMEDIATE")
            try:
                yield con
                con.commit()
            except BaseException:
                con.rollback()
                raise

    def installed(self, con):
        return [row[0] for row in con.execute("SELECT plugin_id FROM platplus_plugin WHERE state='installed' ORDER BY plugin_id")]

    # ------------------------------------------------------------------ app/module registry
    def revision(self, con):
        row = con.execute("SELECT revision FROM platplus_registry WHERE id=1").fetchone()
        return int(row[0]) if row else 1

    def bump_registry(self, con):
        con.execute("UPDATE platplus_registry SET revision=revision+1,changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=1")

    def _sync_app(self, con, plugin, group=None, order=None):
        """Record the host's app/tool/system classification; the plugin does not declare it."""
        previous = con.execute("SELECT app_group,sort_order FROM platplus_app WHERE plugin_id=?", (plugin.id,)).fetchone()
        app_group = group or (previous[0] if previous else "app")
        sort_order = order if order is not None else (previous[1] if previous else 0)
        if app_group not in ("app", "tool", "system"):
            raise ValueError(f"未知应用分组 {app_group}")
        name, icon = self._app_display(plugin)
        con.execute("""INSERT INTO platplus_app(plugin_id,name,icon,app_group,sort_order,state,manifest_hash)
            VALUES (?,?,?,?,?,'installed',?)
            ON CONFLICT(plugin_id) DO UPDATE SET name=excluded.name,icon=excluded.icon,app_group=excluded.app_group,
            sort_order=excluded.sort_order,state='installed',manifest_hash=excluded.manifest_hash,
            changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                    (plugin.id, name, icon, app_group, int(sort_order), digest(plugin.manifest)))

    @staticmethod
    def _app_display(plugin):
        icon = f"/plugins/{plugin.id}/assets/icon.svg" if plugin.data.get("icon") else None
        return plugin.text("plugin.name", plugin.id), icon

    def ensure_apps(self, groups):
        """Backfill the catalogue and refresh titles and artwork from installed packages."""
        groups = groups or {}
        with self.transaction() as con:
            for plugin_id in self.installed(con):
                plugin = self.available.get(plugin_id)
                if plugin is None:
                    continue
                hint = groups.get(plugin_id) or {}
                row = con.execute("SELECT name,icon FROM platplus_app WHERE plugin_id=?", (plugin_id,)).fetchone()
                if row is None:
                    self._sync_app(con, plugin, hint.get("group", "app"), hint.get("order", 0))
                else:
                    name, icon = self._app_display(plugin)
                    if tuple(row) != (name, icon):
                        con.execute("""UPDATE platplus_app SET name=?,icon=?,
                            changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plugin_id=?""",
                                    (name, icon, plugin_id))

    def apps(self, con):
        installed = set(self.installed(con))
        rows = {row[0]: row for row in con.execute(
            "SELECT plugin_id,name,icon,app_group,sort_order,state FROM platplus_app")}
        result = []
        for plugin_id in sorted(installed | {key for key, row in rows.items() if row[5] == "installed"}):
            row = rows.get(plugin_id)
            plugin = self.available.get(plugin_id)
            if row is None and plugin is not None:
                name, icon = self._app_display(plugin)
                result.append({"plugin": plugin_id, "name": name, "icon": icon,
                               "group": "app", "order": 0, "state": "installed"})
            elif row is not None:
                result.append({"plugin": row[0], "name": row[1], "icon": row[2], "group": row[3],
                               "order": row[4], "state": row[5]})
        return result

    def _module_signature(self, plugin, module):
        return digest({"plugin": plugin.id, "module": module,
                       "declaration": plugin.modules[module], "version": plugin.manifest["version"]})

    def modules(self, con):
        """Capabilities of the modules of installed plugins; the registry the page reads."""
        result = []
        for plugin_id in self.installed(con):
            plugin = self.available.get(plugin_id)
            if plugin is None:
                continue
            for name in plugin.modules:
                module = plugin.modules[name]
                result.append({
                    "plugin": plugin_id, "module": name, "over": module.get("over"),
                    "gestures": module.get("gestures", {}), "provides": module.get("provides", {}),
                    "attachable": module.get("attachable", {}),
                    "read": module.get("read", []), "write": module.get("write", []),
                    "signature": self._module_signature(plugin, name),
                })
        return result

    def _interaction_signature(self, spec):
        parts = []
        for side in ("source", "target"):
            plugin = self.available.get(spec[side]["plugin"])
            if plugin is None or spec[side]["module"] not in plugin.modules:
                return None
            parts.append(self._module_signature(plugin, spec[side]["module"]))
        parts.append(digest({"gesture": spec.get("gesture"), "calls": spec.get("calls", []),
                             "keep": spec.get("keep", []), "relation": spec.get("relation")}))
        return digest(parts)

    def system_tools(self, con):
        return [{"id": row[0], "label": row[1], "icon": row[2], "kind": row[3], "command": row[4],
                 "config": json.loads(row[5] or "{}"), "order": row[6], "state": row[7]}
                for row in con.execute("""SELECT tool_id,label,icon,kind,command,config_json,sort_order,state
                    FROM platplus_system_tool ORDER BY sort_order,tool_id""")]

    def set_system_tool(self, tool_id, **values):
        with self.transaction() as con:
            row = con.execute("SELECT tool_id FROM platplus_system_tool WHERE tool_id=?", (tool_id,)).fetchone()
            if row is None:
                raise NotFound("系统工具不存在")
            fields, params = [], []
            for column, value in values.items():
                if column == "config":
                    fields.append("config_json=?"); params.append(dump(value))
                elif column in ("label", "icon", "kind", "command", "state"):
                    fields.append(f"{column}=?"); params.append(value)
            if not fields:
                return next(item for item in self.system_tools(con) if item["id"] == tool_id)
            con.execute(f"UPDATE platplus_system_tool SET {','.join(fields)},changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tool_id=?",
                        (*params, tool_id))
            self.bump_registry(con)
        with closing(self.connect()) as con:
            return next(item for item in self.system_tools(con) if item["id"] == tool_id)

    def add_feedback(self, title, body, context=None):
        if not isinstance(title, str) or not title.strip():
            raise ValueError("反馈需要标题")
        if not isinstance(body, str) or not body.strip():
            raise ValueError("反馈需要内容")
        if context is not None and not isinstance(context, dict):
            raise ValueError("反馈上下文必须是对象")
        with self.transaction() as con:
            cursor = con.execute("INSERT INTO platplus_feedback(title,body,context_json) VALUES (?,?,?)",
                                 (title.strip()[:200], body.strip()[:20000], dump(context or {})))
        return {"id": cursor.lastrowid}

    @staticmethod
    def _page_icon(value):
        if value is None or isinstance(value, (str, int)):
            return value
        if not isinstance(value, dict):
            raise ValueError("页面组合图标格式无效")
        return value

    @classmethod
    def _page_icon_json(cls, value):
        icon = cls._page_icon(value)
        return dump(icon) if isinstance(icon, dict) else icon

    @classmethod
    def _page_icon_out(cls, value):
        if not isinstance(value, str):
            return value
        try:
            parsed = json.loads(value)
        except (TypeError, ValueError):
            return value
        return parsed if isinstance(parsed, dict) else value

    def page_templates(self, con):
        return [{"id": row[0], "title": row[1], "layout": json.loads(row[2]),
                 "viewport": json.loads(row[3]) if row[3] else None, "icon": self._page_icon_out(row[4]),
                 "pinned": bool(row[5]), "revision": row[6], "createdAt": row[7], "updatedAt": row[8]}
                for row in con.execute("""SELECT id,title,layout_json,viewport_json,icon,pinned,revision,created_at,updated_at
                    FROM platplus_page_template ORDER BY pinned DESC,title COLLATE NOCASE,id""")]

    def save_page_template(self, spec, *, request_id=None):
        if not isinstance(spec, dict) or not isinstance(spec.get("title"), str) or not spec["title"].strip():
            raise ValueError("页面组合需要标题")
        if not isinstance(spec.get("layout"), dict):
            raise ValueError("页面组合需要 BSP 布局")
        identifier = spec.get("id") or "page-" + uuid.uuid4().hex
        title = spec["title"].strip()[:120]
        now = datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M:%S")
        with self.transaction() as con:
            previous = con.execute("SELECT revision FROM platplus_page_template WHERE id=?", (identifier,)).fetchone()
            revision = int(spec.get("revision") or (previous[0] + 1 if previous else 1))
            if previous and spec.get("expectedRevision") is not None and int(spec["expectedRevision"]) != previous[0]:
                raise ConflictError("页面组合已被修改，请重新读取")
            con.execute("""INSERT INTO platplus_page_template(id,title,layout_json,viewport_json,icon,pinned,revision,created_at,updated_at)
                VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,layout_json=excluded.layout_json,
                viewport_json=excluded.viewport_json,icon=excluded.icon,pinned=excluded.pinned,revision=excluded.revision,updated_at=excluded.updated_at""",
                        (identifier, title, dump(spec["layout"]), dump(spec.get("viewport")) if spec.get("viewport") else None,
                         self._page_icon_json(spec.get("icon")), int(bool(spec.get("pinned"))), revision, now, now))
            self.bump_registry(con)
        with closing(self.connect()) as con:
            return next(item for item in self.page_templates(con) if item["id"] == identifier)

    def update_page_template(self, template_id, fields, *, expected_revision=None):
        if not isinstance(fields, dict):
            raise ValueError("页面组合更新需要对象")
        with self.transaction() as con:
            row = con.execute("SELECT revision FROM platplus_page_template WHERE id=?", (template_id,)).fetchone()
            if row is None:
                raise NotFound("页面组合不存在")
            if expected_revision is not None and int(expected_revision) != row[0]:
                raise ConflictError("页面组合已被修改，请重新读取")
            columns, params = [], []
            if "title" in fields:
                title = fields["title"]
                if not isinstance(title, str) or not title.strip():
                    raise ValueError("页面组合需要标题")
                columns.append("title=?"); params.append(title.strip()[:120])
            if "pinned" in fields:
                columns.append("pinned=?"); params.append(int(bool(fields["pinned"])))
            if "icon" in fields:
                columns.append("icon=?"); params.append(self._page_icon_json(fields["icon"]))
            if "viewport" in fields:
                columns.append("viewport_json=?"); params.append(dump(fields["viewport"]) if fields["viewport"] else None)
            if columns:
                now = datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M:%S")
                con.execute(f"UPDATE platplus_page_template SET {','.join(columns)},revision=revision+1,updated_at=? WHERE id=?",
                            (*params, now, template_id))
                self.bump_registry(con)
        with closing(self.connect()) as con:
            return next(item for item in self.page_templates(con) if item["id"] == template_id)

    def import_page_templates(self, items, *, request_id=None):
        if not isinstance(items, list):
            raise ValueError("页面组合导入需要数组")
        imported, skipped, invalid = [], [], []
        with self.transaction() as con:
            for index, item in enumerate(items):
                try:
                    if not isinstance(item, dict) or not isinstance(item.get("title"), str) or not item["title"].strip():
                        raise ValueError("缺少标题")
                    if not isinstance(item.get("layout"), dict):
                        raise ValueError("缺少 BSP 布局")
                    identifier = item.get("id")
                    if not isinstance(identifier, str) or not identifier:
                        identifier = "page-" + uuid.uuid4().hex
                    if con.execute("SELECT 1 FROM platplus_page_template WHERE id=?", (identifier,)).fetchone():
                        skipped.append(identifier); continue
                    now = datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M:%S")
                    con.execute("""INSERT INTO platplus_page_template(id,title,layout_json,viewport_json,icon,pinned,revision,created_at,updated_at)
                        VALUES (?,?,?,?,?,?,?,?,?)""",
                                (identifier, item["title"].strip()[:120], dump(item["layout"]),
                                 dump(item["viewport"]) if item.get("viewport") else None,
                                 self._page_icon_json(item.get("icon")), int(bool(item.get("pinned"))), 1, now, now))
                    imported.append(identifier)
                except (TypeError, ValueError) as error:
                    invalid.append({"index": index, "reason": str(error)})
            if imported:
                self.bump_registry(con)
        return {"imported": imported, "skipped": skipped, "invalid": invalid}

    def delete_page_template(self, template_id):
        with self.transaction() as con:
            if not con.execute("DELETE FROM platplus_page_template WHERE id=?", (template_id,)).rowcount:
                raise NotFound("页面组合不存在")
            self.bump_registry(con)
        return {"deleted": template_id}

    def registry(self, con):
        return {"revision": self.revision(con), "apps": self.apps(con), "modules": self.modules(con),
                "interactions": self.interactions(con), "systemTools": self.system_tools(con),
                "pageTemplates": self.page_templates(con)}

    def plugin(self, con, plugin_id):
        if plugin_id not in self.available:
            raise NotFound(f"插件 {plugin_id} 不存在")
        if plugin_id not in self.installed(con):
            raise NotFound(f"插件 {plugin_id} 未安装")
        return self.available[plugin_id]

    def bindings(self, con, plugin_id, *, state="active"):
        rows = con.execute("SELECT table_name,concrete,mapping_json,mode,revision,state FROM platplus_table_binding "
                           "WHERE plugin_id=? AND (?='any' OR state=?)", (plugin_id, state, state))
        return {row[0]: {"table": row[1], "mapping": json.loads(row[2]), "mode": row[3], "revision": row[4], "state": row[5]}
                for row in rows}

    def _source_groups(self, con, plugin):
        signature = digest(plugin.manifest)
        return [result for _, approved, result in plugin_access.active_sources(con, plugin.id)
                if approved == signature]

    def _selected_bindings(self, con, plugin, binding_id):
        if binding_id is None:
            return self.bindings(con, plugin.id)
        if not isinstance(binding_id, str) or not binding_id:
            raise ValueError("bindingId 需要非空字符串")
        for group in self._source_groups(con, plugin):
            if group["bindingId"] == binding_id:
                bindings = group["bindings"]
                for table, binding in bindings.items():
                    concrete = binding["table"]
                    if not self._exists(con, concrete):
                        raise ConflictError("来源表已变化，请重新申请绑定")
                    report = self.compatibility(con, plugin, table, concrete, binding["mapping"], warnings=False)
                    if report["errors"] or report["missing"]:
                        raise ConflictError("来源结构已变化，请重新申请绑定")
                    self._check_source_references(con, plugin, table, concrete, bindings)
                return bindings
        raise AccessDenied(f"{plugin.id} 的来源未获批、已撤销或清单已变化")

    def request_access(self, plugin_id, kind, scope, *, purpose, actor, request_id):
        """Submit through the trusted host. Merely declaring a need grants no access."""
        with self.transaction() as con:
            plugin = self.plugin(con, plugin_id)
            self._check_access_scope(plugin, kind, scope)
            return plugin_access.submit(con, plugin, digest(plugin.manifest), kind, scope, purpose, actor, request_id)

    @staticmethod
    def _check_access_scope(plugin, kind, scope):
        if not isinstance(scope, dict):
            raise ValueError("申请范围需要对象")
        if kind == "capability":
            name = scope.get("name")
            if not isinstance(name, str) or name not in plugin_access.SERVICES \
                    or name not in plugin.manifest.get("capabilities", ()):
                raise ValueError("宿主能力未知或未经插件声明")
            if name == "query.read":
                if (set(scope) != {"name", "sql", "reads"} or not isinstance(scope["sql"], str)
                        or not isinstance(scope["reads"], list)):
                    raise ValueError("需要宿主测量的 SQL 和读取范围")
                return
            if set(scope) == {"name"}:
                return
            table, columns = scope.get("table"), scope.get("columns")
            if (set(scope) != {"name", "table", "columns"} or not isinstance(table, str) or not table
                    or not isinstance(columns, list)
                    or any(not isinstance(column, str) or not column for column in columns)
                    or len(set(columns)) != len(columns) or bool(columns) == (name == "records.delete")):
                raise ValueError("请填写一个实际表及本次操作需要的列")
            return
        if kind != "source" or not plugin.manifest.get("additionalSources") or not plugin.tables:
            raise ValueError("插件未声明允许额外业务来源")
        if set(scope) != set(plugin.tables):
            raise ValueError("额外来源需要为每张抽象表选择来源，null 表示申请新建")
        if any(value is not None and (not isinstance(value, str) or not value) for value in scope.values()):
            raise ValueError("已有来源使用宿主登记的表名，新来源使用 null")

    def decide_access(self, request_id, state, *, actor):
        """Only the host administrator integration calls this method."""
        if state not in ("approved", "rejected", "revoked") or not isinstance(actor, str) or not actor.strip():
            raise ValueError("需要批准、拒绝或撤销，并记录操作者")
        with self.transaction() as con:
            row = plugin_access.find(con, request_id)
            if row is None:
                raise NotFound("权限申请不存在")
            if row["state"] == state:
                if state == "approved":
                    plugin = self.plugin(con, row["plugin_id"])
                    if digest(plugin.manifest) != row["manifest_hash"]:
                        raise ConflictError("插件声明已变化，请重新提交申请")
                return plugin_access.describe(row)
            previous = "approved" if state == "revoked" else "pending"
            if row["state"] != previous:
                raise ConflictError("申请状态已变化")
            result = None
            plugin = self.available.get(row["plugin_id"])
            if state == "approved":
                plugin = self.plugin(con, row["plugin_id"])
                if digest(plugin.manifest) != row["manifest_hash"]:
                    raise ConflictError("插件声明已变化，请重新提交申请")
                scope = json.loads(row["scope_json"])
                self._check_access_scope(plugin, row["kind"], scope)
                if row["kind"] == "source":
                    result = self._provision_source(con, plugin, scope, request_id)
                elif scope["name"] == "query.read":
                    if plugin_access.query_scope(con, scope["sql"]) != scope:
                        raise ConflictError("查询读取范围已变化，请重新提交申请")
                    result = plugin_access.query_grant(scope)
                else:
                    result = plugin_access.capture_objects(con, scope, version_for=self.version_for)
            record = plugin_access.decide(con, row, state, actor, result)
            if row["kind"] == "source" and state in ("approved", "revoked") and plugin and plugin.id in self.installed(con):
                self._mount(con, plugin, request_id, actor)
                if state == "approved":
                    self._refresh(con, request_id)
            self.bump_registry(con)
            return record

    def version_for(self, con, table):
        for plugin, abstract, binding in self.bound_to(con, table):
            version = plugin.tables[abstract].get("version")
            if version and version["field"] in binding["mapping"]:
                return {"column": binding["mapping"][version["field"]], "kind": version.get("kind", "timestamp")}
        return None

    def _provision_source(self, con, plugin, scope, request_id):
        binding_id = uuid.uuid4().hex
        bindings = {}
        occupied = {item["table"] for item in self.bindings(con, plugin.id, state="any").values()}
        occupied.update(binding["table"] for _, _, group in plugin_access.active_sources(con, plugin.id)
                        for binding in group["bindings"].values())
        for table in self._table_order(plugin):
            concrete = scope[table]
            mapping = {field: field for field in plugin.fields(table)}
            if concrete is None:
                concrete = f"pp_{slug(plugin.id)}__{slug(table)}__{binding_id}"
                sql = self._ddl(con, plugin, table, concrete, bindings)
                schema_ledger.apply_migration(con, plugin.id, plugin.manifest["version"], f"source:{binding_id}:{table}", sql)
                con.execute("INSERT INTO platplus_table(name,created_by,created_from) VALUES (?,?,?)", (concrete, plugin.id, table))
            else:
                current = con.execute("SELECT status FROM platplus_table WHERE name=?", (concrete,)).fetchone()
                if current is None or current[0] != "active" or platform_table(concrete):
                    raise ValueError(f"{concrete} 不是已登记的业务来源")
                if concrete in occupied:
                    raise ConflictError(f"{concrete} 已用于该插件的另一项绑定")
                report = self.compatibility(con, plugin, table, concrete)
                if report["errors"] or report["missing"]:
                    raise ValueError(f"{concrete} 未满足 {table} 的完整字段与主键要求")
                self._check_source_references(con, plugin, table, concrete, bindings)
            occupied.add(concrete)
            bindings[table] = {"table": concrete, "mapping": mapping, "bindingId": binding_id}
        return {"bindingId": binding_id, "bindings": bindings}

    def _check_source_references(self, con, plugin, table, concrete, bindings, *, mapping=None):
        foreign = {}
        for item in con.execute("SELECT * FROM pragma_foreign_key_list(?) ORDER BY id,seq", (concrete,)):
            foreign.setdefault(item["id"], []).append(item)
        for reference in plugin.tables[table].get("references", []):
            target = reference["table"]
            expected_table = concrete if target == table else bindings[target]["table"]
            target_mapping = (mapping or {}) if target == table else bindings[target]["mapping"]
            keys = [target_mapping.get(key, key) for key in plugin.tables[target]["key"]]
            fields = [mapping.get(field, field) for field in reference["fields"]] if mapping else reference["fields"]
            action = {"cascade": "CASCADE", "set-null": "SET NULL", "restrict": "RESTRICT"}[reference.get("onDelete", "restrict")]
            if not any([row["from"] for row in rows] == fields
                       and [row["to"] for row in rows] in (keys, [None] * len(keys))
                       and rows[0]["table"] == expected_table and rows[0]["on_delete"] == action
                       for rows in foreign.values()):
                raise ValueError(f"{concrete} 的外键与 {table} 对 {target} 的声明不一致")

    def access_requests(self, plugin_id=None):
        with closing(self.connect()) as con:
            return plugin_access.requests(con, plugin_id)

    def require_capability(self, con, plugin_id, name):
        plugin = self.plugin(con, plugin_id)
        plugin_access.require_capability(con, plugin, digest(plugin.manifest), name)

    def bound_to(self, con, concrete, *, additional=True):
        """[(plugin, abstract table, binding)] of installed plugins whose active binding is `concrete`."""
        result = []
        for plugin_id, table, mapping in con.execute("""SELECT b.plugin_id,b.table_name,b.mapping_json
                FROM platplus_table_binding b JOIN platplus_plugin p ON p.plugin_id=b.plugin_id
                WHERE b.concrete=? AND b.state='active' AND p.state='installed' ORDER BY b.plugin_id,b.table_name""", (concrete,)):
            if plugin_id in self.available:
                result.append((self.available[plugin_id], table, {"table": concrete, "mapping": json.loads(mapping)}))
        groups = plugin_access.active_sources(con) if additional else []
        installed = set(self.installed(con)) if groups else set()
        for plugin_id, signature, group in groups:
            plugin = self.available.get(plugin_id)
            if plugin and plugin_id in installed and signature == digest(plugin.manifest):
                result.extend((plugin, table, binding) for table, binding in group["bindings"].items()
                              if binding["table"] == concrete)
        return result

    def labels(self, con):
        labels = {concrete: f"{plugin}:{table}" for plugin, table, concrete in con.execute(
            "SELECT plugin_id,table_name,concrete FROM platplus_table_binding WHERE state='active'")}
        for plugin, _, group in plugin_access.active_sources(con):
            for table, binding in group["bindings"].items():
                labels.setdefault(binding["table"], f"{plugin}:{table}")
        return labels

    def shared(self, con):
        """shared((plugin, table), (plugin, table)): bound to one concrete table (or the same abstract table)."""
        concrete = {(plugin, table): name for plugin, table, name in con.execute(
            "SELECT plugin_id,table_name,concrete FROM platplus_table_binding WHERE state='active'")}

        def test(left, right):
            if left == right:
                return True
            return left in concrete and concrete.get(left) == concrete.get(right)
        return test

    # ------------------------------------------------------------------ install, bind, uninstall
    def install(self, plugin_id, *, bind=None, request_id=None, actor="user", app_group=None, app_order=None):
        """Install a plugin; each abstract table gets its own new table unless `bind` names an existing one.

        `bind` maps abstract table -> concrete table (registered by an earlier plugin or
        already in the database). A table the plugin used before an uninstall is reused,
        so reinstalling brings the same data back. Returns warnings to show the user.
        """
        plugin = self.available.get(plugin_id)
        if plugin is None:
            raise NotFound(f"插件 {plugin_id} 不存在")
        bind = dict(bind or {})
        request_id = request_id or f"install:{plugin_id}:{uuid.uuid4().hex[:8]}"
        warnings = []
        with self.transaction() as con:
            previous = self.bindings(con, plugin_id, state="any")
            for table in self._table_order(plugin):
                if table in bind:
                    warnings += self._bind(con, plugin, table, bind[table], request_id=request_id, actor=actor)
                elif table in previous and self._exists(con, previous[table]["table"]):
                    con.execute("UPDATE platplus_table_binding SET state='active',changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                                "WHERE plugin_id=? AND table_name=?", (plugin_id, table))
                    self._complete_columns(con, plugin, table, previous[table], request_id)
                else:
                    self._create_own(con, plugin, table, request_id)
            con.execute("""INSERT INTO platplus_plugin(plugin_id,version,manifest_hash,state) VALUES (?,?,?,'installed')
                ON CONFLICT(plugin_id) DO UPDATE SET version=excluded.version, manifest_hash=excluded.manifest_hash,
                state='installed', changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                        (plugin_id, plugin.manifest["version"], digest(plugin.manifest)))
            self._sync_app(con, plugin, app_group, app_order)
            self._mount(con, plugin, request_id, actor)
            self._confirm_own(con, plugin, actor="install")
            self._refresh(con, request_id)
            self.bump_registry(con)
        return {"plugin": plugin_id, "bindings": self.describe_bindings(plugin_id), "warnings": warnings}

    def uninstall(self, plugin_id, *, request_id=None):
        """Unmount only this plugin's guards and checks; tables, data and references stay (ADR 0016)."""
        request_id = request_id or f"uninstall:{plugin_id}:{uuid.uuid4().hex[:8]}"
        with self.transaction() as con:
            plugin = self.plugin(con, plugin_id)
            self._remember_reinstall_conditions(con, plugin_id)
            schema_ledger.install_triggers(con, plugin_id, plugin.manifest["version"], [], actor=HOST, request_id=request_id)
            for row in con.execute("""SELECT * FROM platplus_plugin_access
                    WHERE plugin_id=? AND state IN ('pending','approved')""", (plugin_id,)).fetchall():
                plugin_access.decide(con, row, "revoked" if row["state"] == "approved" else "rejected", HOST, None)
            con.execute("UPDATE platplus_table_binding SET state='detached',changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plugin_id=?",
                        (plugin_id,))
            con.execute("UPDATE platplus_plugin SET state='uninstalled',changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plugin_id=?",
                        (plugin_id,))
            con.execute("UPDATE platplus_app SET state='uninstalled',changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plugin_id=?",
                        (plugin_id,))
            con.execute("DELETE FROM platplus_board WHERE json_extract(source_json,'$.plugin')=? OR json_extract(target_json,'$.plugin')=?",
                        (plugin_id, plugin_id))
            self._refresh(con, request_id)
            self.bump_registry(con)
        return {"plugin": plugin_id, "state": "uninstalled"}

    def _table_order(self, plugin):
        order, seen = [], set()

        def visit(name):
            if name in seen:
                return
            seen.add(name)
            for reference in plugin.tables[name].get("references", []):
                if reference["table"] != name:
                    visit(reference["table"])
            order.append(name)
        for name in plugin.tables:
            visit(name)
        return order

    @staticmethod
    def _exists(con, name):
        return bool(con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone())

    def _ddl(self, con, plugin, table, name, bindings):
        declaration = plugin.tables[table]
        columns = []
        for field in declaration["fields"]:
            text = f"{quote(field['name'])} {AFFINITY[field['type']]}"
            columns.append(text + default_sql(field.get("default")))
        columns.append("PRIMARY KEY (" + ",".join(quote(key) for key in declaration["key"]) + ")")
        for reference in declaration.get("references", []):
            target = name if reference["table"] == table else bindings[reference["table"]]["table"]
            mapping = {} if reference["table"] == table else bindings[reference["table"]]["mapping"]
            keys = plugin.tables[reference["table"]]["key"]
            action = {"cascade": "CASCADE", "set-null": "SET NULL", "restrict": "RESTRICT"}[reference.get("onDelete", "restrict")]
            columns.append(f"FOREIGN KEY ({','.join(quote(f) for f in reference['fields'])}) REFERENCES {quote(target)}"
                           f"({','.join(quote(mapping.get(k, k)) for k in keys)}) ON DELETE {action}")
        return f"CREATE TABLE {quote(name)} (\n  " + ",\n  ".join(columns) + "\n);"

    def _create_own(self, con, plugin, table, request_id):
        base = f"pp_{slug(plugin.id)}__{slug(table)}"
        name, number = base, 1
        while self._exists(con, name):
            number += 1
            name = f"{base}_{number}"
        bindings = self.bindings(con, plugin.id, state="any")
        sql = self._ddl(con, plugin, table, name, bindings)
        schema_ledger.apply_migration(con, plugin.id, plugin.manifest["version"], f"table:{table}->{name}:{request_id}", sql)
        con.execute("INSERT INTO platplus_table(name,created_by,created_from) VALUES (?,?,?)", (name, plugin.id, table))
        mapping = {field["name"]: field["name"] for field in plugin.tables[table]["fields"]}
        self._write_binding(con, plugin.id, table, name, mapping, "own", request_id, "install", [])

    def _write_binding(self, con, plugin_id, table, concrete, mapping, mode, request_id, actor, warnings):
        con.execute("""INSERT INTO platplus_table_binding(plugin_id,table_name,concrete,mapping_json,mode,state,revision,request_id,decided_by,warnings_json)
            VALUES (?,?,?,?,?,'active',1,?,?,?) ON CONFLICT(plugin_id,table_name) DO UPDATE SET concrete=excluded.concrete,
            mapping_json=excluded.mapping_json, mode=excluded.mode, state='active', revision=revision+1,
            request_id=excluded.request_id, decided_by=excluded.decided_by, warnings_json=excluded.warnings_json,
            changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                    (plugin_id, table, concrete, dump(mapping), mode, request_id, actor, dump(warnings)))

    def columns_of(self, con, concrete):
        return {row[1]: {"type": (row[2] or "").upper(), "pk": row[5], "default": row[4]}
                for row in con.execute(f"PRAGMA table_info({quote(concrete)})")}

    def compatibility(self, con, plugin, table, concrete, mapping=None, *, warnings=True):
        """What binding `table` of `plugin` to `concrete` means: missing columns, conflicts, other plugins' rules."""
        if not self._exists(con, concrete) or concrete.startswith(("platplus_", "ppr_", "ppv_", "sqlite_")):
            raise ValueError(f"{concrete} 不是可绑定的业务表")
        mapping = dict(mapping or {field["name"]: field["name"] for field in plugin.tables[table]["fields"]})
        columns = self.columns_of(con, concrete)
        fields = plugin.fields(table)
        errors, missing, notices = [], [], []
        for field, column in mapping.items():
            if field not in fields:
                errors.append(f"{field} 不是 {table} 的字段")
            elif column not in columns:
                missing.append({"field": field, "column": column, "type": AFFINITY[fields[field]["type"]],
                                "default": fields[field].get("default")})
            else:
                actual = columns[column]["type"]
                expected = AFFINITY[fields[field]["type"]]
                if actual and expected and actual != expected and not {actual, expected} <= {"INTEGER", "REAL"}:
                    errors.append(f"{field} 的类型 {expected} 与 {concrete}.{column} 的 {actual} 不相容")
        keys = [mapping.get(key) for key in plugin.tables[table]["key"]]
        actual_keys = [name for name, info in sorted(columns.items(), key=lambda item: item[1]["pk"]) if info["pk"]]
        if keys != actual_keys:
            errors.append(f"主键 {','.join(plugin.tables[table]['key'])} 对应 {','.join(map(str, keys))}，但 {concrete} 的主键是 {','.join(actual_keys) or 'rowid'}")
        for other, other_table, binding in (self.bound_to(con, concrete) if warnings else ()):
            if other.id == plugin.id:
                continue
            rules = [f"{other.id}:{other_table}.{rule['id']}" for rule in other.tables[other_table].get("guards", [])]
            if other.field_guards(other_table):
                rules.insert(0, f"{other.id}:{other_table}.fields")
            if rules:
                notices.append({"kind": "rules", "plugin": other.id, "message": f"绑定后同时受 {other.id} 的守卫约束", "rules": rules})
            for field in other.tables[other_table]["fields"]:
                column = binding["mapping"][field["name"]]
                if field.get("constraints", {}).get("required") and column not in mapping.values() \
                        and columns.get(column, {}).get("default") is None and field.get("default") is None:
                    notices.append({"kind": "required", "plugin": other.id, "column": column,
                                     "message": f"{other.id} 要求 {column} 必填，本插件不写这一列，新增的行会被它的守卫拒绝"})
            for check in other.checks.values():
                if check["table"] == other_table:
                    notices.append({"kind": "checks", "plugin": other.id, "message": f"写入后执行 {other.id} 的判定"})
                    break
        return {"table": table, "concrete": concrete, "mapping": mapping, "missing": missing, "errors": errors,
                "warnings": notices}

    def _bind(self, con, plugin, table, concrete, *, request_id, actor, mapping=None):
        self._check_primary_source(con, plugin, concrete)
        report = self.compatibility(con, plugin, table, concrete, mapping)
        if report["errors"]:
            raise ValueError("无法绑定：" + "；".join(report["errors"]))
        self._add_columns(con, plugin, concrete, report["missing"], request_id)
        if not con.execute("SELECT 1 FROM platplus_table WHERE name=?", (concrete,)).fetchone():
            con.execute("INSERT INTO platplus_table(name,created_by,created_from) VALUES (?,NULL,NULL)", (concrete,))
        self._write_binding(con, plugin.id, table, concrete, report["mapping"], "shared", request_id, actor, report["warnings"])
        return report["warnings"]

    def _check_primary_source(self, con, plugin, concrete):
        if any(binding["table"] == concrete for group in self._source_groups(con, plugin)
               for binding in group["bindings"].values()):
            raise ConflictError("目标表已用于额外来源，请先撤销该绑定")

    def _add_columns(self, con, plugin, concrete, missing, request_id):
        if not missing:
            return
        sql = "\n".join(f"ALTER TABLE {quote(concrete)} ADD COLUMN {quote(item['column'])} {item['type']}{default_sql(item.get('default'))};"
                        for item in missing)
        schema_ledger.apply_migration(con, plugin.id, plugin.manifest["version"], f"columns:{concrete}:{request_id}", sql)

    def _complete_columns(self, con, plugin, table, binding, request_id):
        columns = self.columns_of(con, binding["table"])
        missing = [{"field": field["name"], "column": field["name"], "type": AFFINITY[field["type"]], "default": field.get("default")}
                   for field in plugin.tables[table]["fields"] if field["name"] not in binding["mapping"]]
        mapping = dict(binding["mapping"], **{item["field"]: item["column"] for item in missing})
        self._add_columns(con, plugin, binding["table"], [item for item in missing if item["column"] not in columns], request_id)
        if missing:
            con.execute("UPDATE platplus_table_binding SET mapping_json=? WHERE plugin_id=? AND table_name=?",
                        (dump(mapping), plugin.id, table))

    def bind(self, plugin_id, table, concrete, *, request_id=None, actor="user"):
        """Bind one abstract table of an installed plugin to an empty-of-own-data concrete table.

        With rows already in the current table, use rebind_preview/rebind_apply (merge).
        """
        request_id = request_id or f"bind:{plugin_id}:{uuid.uuid4().hex[:8]}"
        with self.transaction() as con:
            plugin = self.plugin(con, plugin_id)
            current = self.bindings(con, plugin_id)[table]
            if con.execute(f"SELECT 1 FROM {quote(current['table'])} LIMIT 1").fetchone():
                raise ConflictError("当前表已有数据，请先预览改绑（合并进目标表）")
            warnings = self._bind(con, plugin, table, concrete, request_id=request_id, actor=actor)
            self._mount(con, plugin, request_id, actor)
            self._refresh(con, request_id)
            self.bump_registry(con)
        return {"warnings": warnings}

    def describe_bindings(self, plugin_id=None):
        with closing(self.connect()) as con:
            rows = con.execute("""SELECT plugin_id,table_name,concrete,mapping_json,mode,state,revision,decided_by,warnings_json
                FROM platplus_table_binding WHERE (? IS NULL OR plugin_id=?) ORDER BY plugin_id,table_name""", (plugin_id, plugin_id))
            result = []
            for row in rows:
                users = [p for p, t, c in con.execute(
                    "SELECT plugin_id,table_name,concrete FROM platplus_table_binding WHERE concrete=? AND state='active'", (row[2],))]
                result.append({"plugin": row[0], "table": row[1], "concrete": row[2], "mapping": json.loads(row[3]),
                               "mode": row[4], "state": row[5], "revision": row[6], "decidedBy": row[7],
                               "warnings": json.loads(row[8]), "users": users})
            return result

    def _mount(self, con, plugin, request_id, actor):
        """(Re)compile this plugin's guards and reactions through its current bindings."""
        schema_ledger.install_triggers(con, plugin.id, plugin.manifest["version"], self._compiled_rules(con, plugin),
                                       actor=HOST if actor == "install" else actor,
                                       request_id=request_id)

    def _compiled_rules(self, con, plugin):
        groups = [self.bindings(con, plugin.id), *(item["bindings"] for item in self._source_groups(con, plugin))]
        return [rule for bindings in groups for table in plugin.tables if table in bindings
                for rule in plugin.compile_rules(table, bindings)]

    def _refresh(self, con, request_id):
        """Rebuild what depends on bindings: audit triggers, reference triggers and views."""
        tables = [row[0] for row in con.execute("SELECT name FROM platplus_table")]
        provenance.install_audit(con, self.version, [table for table in tables if self._exists(con, table)])
        self._rebuild_references(con, request_id)

    def refresh(self, request_id="refresh"):
        with self.transaction() as con:
            self._refresh(con, request_id)

    def trigger_sources(self, con):
        """Compiled trigger name -> (plugin, declarations) for every installed plugin (trigger panel)."""
        sources = {}
        for plugin_id in self.installed(con):
            plugin = self.available.get(plugin_id)
            if plugin is None:
                continue
            sources.update({item["name"]: (plugin_id, item["sources"]) for item in self._compiled_rules(con, plugin)})
        return sources

    # ------------------------------------------------------------------ interactions
    def _confirm_own(self, con, plugin, *, actor):
        """In-plugin interactions are registered and confirmed at install (ADR 0016)."""
        shared = self.shared(con)
        for item in candidates({plugin.id: plugin}, shared):
            if item["relation"] == "own":
                item["signature"] = self._interaction_signature(item)
                con.execute("INSERT OR IGNORE INTO platplus_interaction(id,spec_json,state,decided_by) VALUES (?,?,'confirmed',?)",
                            (item["id"], dump(item), actor))

    def candidates(self):
        with closing(self.connect()) as con:
            installed = {plugin_id: self.available[plugin_id] for plugin_id in self.installed(con) if plugin_id in self.available}
            result = candidates(installed, self.shared(con))
            for item in result:
                item["signature"] = self._interaction_signature(item)
            return result

    def register(self, spec, *, state="confirmed", actor="user"):
        """Record a confirmed (or disabled) interaction after checking it against the declarations."""
        spec = dict(spec)
        spec.pop("reinstallContext", None)
        with self.transaction() as con:
            self.check_interaction(con, spec)
            previous = con.execute("SELECT spec_json FROM platplus_interaction WHERE id=?", (spec["id"],)).fetchone()
            if state == "confirmed" and previous:
                expected = json.loads(previous[0]).get("reinstallContext", {}).get("access", [])
                if not set(expected) <= set(self._interaction_context(con, spec)["access"]):
                    raise ConflictError("原连接所需的授权已变化，请重新批准后再确认")
            spec["signature"] = self._interaction_signature(spec)
            con.execute("""INSERT INTO platplus_interaction(id,spec_json,state,decided_by) VALUES (?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET spec_json=excluded.spec_json, state=excluded.state,
                decided_by=excluded.decided_by, changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')""",
                        (spec["id"], dump(spec), state, actor))
            self._rebuild_references(con, f"register:{spec['id']}")
            self.bump_registry(con)
        return self.interaction(spec["id"])

    def set_state(self, interaction_id, state, *, actor="user"):
        if state not in ("confirmed", "disabled"):
            raise ValueError("state 必须是 confirmed 或 disabled")
        with self.transaction() as con:
            row = con.execute("SELECT spec_json,state FROM platplus_interaction WHERE id=?", (interaction_id,)).fetchone()
            if row is None:
                raise NotFound("交互登记不存在")
            spec = json.loads(row[0])
            if state == "confirmed":
                self.check_interaction(con, spec)
                expected = spec.get("reinstallContext", {})
                actual = self._interaction_context(con, spec)
                if not set(expected.get("access", [])) <= set(actual["access"]):
                    raise ConflictError("原连接所需的授权已变化，请重新批准后再确认")
                spec.pop("reinstallContext", None)
                spec["signature"] = self._interaction_signature(spec)
            request_id = f"interaction-state:{uuid.uuid4().hex}"
            con.execute("""UPDATE platplus_interaction SET state=?,spec_json=?,decided_by=?,
                changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?""", (state, dump(spec), actor, interaction_id))
            self._rebuild_references(con, request_id)
            self.bump_registry(con)
            con.execute("""INSERT INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json)
                VALUES (?,'host:interaction.state',?,'host',?,?)""",
                        (request_id, interaction_id, dump({"actor": actor, "state": row["state"]}),
                         dump({"state": state})))
        return self.interaction(interaction_id)

    def set_call_state(self, interaction_id, index, enabled, *, actor="user"):
        """Turn one chained call of a registration off or on; the drop and its references stay (redesign 7)."""
        with self.transaction() as con:
            row = con.execute("SELECT spec_json FROM platplus_interaction WHERE id=?", (interaction_id,)).fetchone()
            if row is None:
                raise NotFound("交互登记不存在")
            spec = json.loads(row[0])
            calls = spec.get("calls", [])
            if not 0 <= index < len(calls) or not calls[index].get("when"):
                raise ValueError("只能开关后续函数")
            if enabled:
                calls[index].pop("disabled", None)
            else:
                calls[index]["disabled"] = True
            spec["signature"] = self._interaction_signature(spec)
            con.execute("UPDATE platplus_interaction SET spec_json=?,decided_by=?,changed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
                        (dump(spec), actor, interaction_id))
            self.bump_registry(con)
        return self.interaction(interaction_id)

    def seed(self, specs):
        """Apply each preset registration once per workspace; a later user decision wins."""
        seeded = []
        for spec in specs:
            with self.transaction() as con:
                if not con.execute("INSERT OR IGNORE INTO platplus_interaction_preset(rule_id) VALUES (?)", ("v2:" + spec["id"],)).rowcount:
                    continue
                if con.execute("SELECT 1 FROM platplus_interaction WHERE id=?", (spec["id"],)).fetchone():
                    continue
                plugins = {spec["source"]["plugin"], spec["target"]["plugin"]} | {
                    call["function"].split(":")[0] for call in spec.get("calls", [])}
                if not plugins <= set(self.available):
                    continue
                self.check_interaction(con, spec, installed_only=False)
                spec = dict(spec)
                spec["signature"] = self._interaction_signature(spec)
                con.execute("INSERT INTO platplus_interaction(id,spec_json,state,decided_by) VALUES (?,?,'confirmed','workbench-preset')",
                            (spec["id"], dump(spec)))
                self._rebuild_references(con, f"preset:{spec['id']}")
                self.bump_registry(con)
                seeded.append(spec["id"])
        return seeded

    def interaction(self, interaction_id):
        with closing(self.connect()) as con:
            return next((item for item in self.interactions(con) if item["id"] == interaction_id), None)

    @staticmethod
    def _interaction_plugins(spec):
        plugins = {spec[side]["plugin"] for side in ("source", "target")}
        for call in spec.get("calls", []):
            plugins.add(call["function"].partition(":")[0])
            if call.get("when"):
                plugins.add(call["when"]["after"].partition(":")[0])
        return plugins

    def _interaction_context(self, con, spec):
        plugins = sorted(self._interaction_plugins(spec))
        bindings = {}
        for plugin in plugins:
            bindings[plugin] = {abstract: {"table": item["table"], "mapping": item["mapping"]}
                                for abstract, item in self.bindings(con, plugin).items()}
        access = []
        for plugin in plugins:
            available = self.available.get(plugin)
            if available is None:
                continue
            signature = digest(available.manifest)
            for row in con.execute("""SELECT kind,scope_json,result_json FROM platplus_plugin_access
                WHERE plugin_id=? AND manifest_hash=? AND state='approved'""", (plugin, signature)):
                access.append(digest([plugin, *row]))
        return {"bindings": bindings, "access": sorted(set(access))}

    def _remember_reinstall_conditions(self, con, plugin_id):
        for spec in self.interactions(con, effective_only=True):
            if plugin_id in self._interaction_plugins(spec):
                stored = con.execute("SELECT spec_json FROM platplus_interaction WHERE id=?", (spec["id"],)).fetchone()
                body = json.loads(stored[0])
                body["reinstallContext"] = self._interaction_context(con, body)
                con.execute("UPDATE platplus_interaction SET spec_json=? WHERE id=?", (dump(body), body["id"]))

    def interactions(self, con, *, effective_only=False):
        installed = set(self.installed(con))
        shared = self.shared(con)
        result = []
        for row in con.execute("SELECT id,spec_json,state,decided_by,changed_at FROM platplus_interaction ORDER BY id"):
            spec = json.loads(row[1])
            plugins = self._interaction_plugins(spec)
            reason = None
            if not plugins <= installed:
                reason = "未安装：" + ", ".join(sorted(plugins - installed))
            else:
                if spec.get("signature") and self._interaction_signature(spec) != spec["signature"]:
                    reason = "模块声明已变化，请重新确认"
                else:
                    try:
                        self._requirements(spec, shared)
                    except (KeyError, ValueError) as error:
                        reason = str(error)
                if reason is None and "reinstallContext" in spec:
                    expected = spec["reinstallContext"]
                    actual = self._interaction_context(con, spec)
                    if expected["access"] != actual["access"]:
                        reason = "有效授权已变化，请核对并重新确认"
                    elif expected["bindings"] != actual["bindings"]:
                        reason = "实际表绑定已变化，请重新确认"
            effective = row[2] == "confirmed" and reason is None
            if effective_only and not effective:
                continue
            result.append({**{key: value for key, value in spec.items() if key != "reinstallContext"},
                           "state": row[2], "decidedBy": row[3], "changedAt": row[4],
                           "effective": effective, "reason": reason})
        return result

    def _requirements(self, spec, shared):
        """Table bindings an interaction depends on: a call whose this is the dragged row needs a shared table."""
        source = self.available[spec["source"]["plugin"]]
        source_over = source.modules[spec["source"]["module"]].get("over")
        for call in spec.get("calls", []):
            if call.get("this") != "source":
                continue
            owner, name = call["function"].split(":", 1)
            function = self.available[owner].functions[name]
            module = function["this"].rpartition(":")[2]
            table = self.available[owner].modules[module]["over"]
            if not shared((source.id, source_over), (owner, table)):
                raise ValueError(f"需要先把 {owner}:{table} 和 {source.id}:{source_over} 绑定到同一张表")

    def check_interaction(self, con, spec, *, installed_only=True):
        """An interaction may only use declared modules, gestures, functions and readable fields (ADR 0016, 4.4)."""
        for side in ("source", "target"):
            plugin_id, module = spec[side]["plugin"], spec[side]["module"]
            if plugin_id not in self.available or module not in self.available[plugin_id].modules:
                raise ValueError(f"{side} 不是已声明的模块：{plugin_id}.{module}")
        source = self.available[spec["source"]["plugin"]]
        target = self.available[spec["target"]["plugin"]]
        source_module = source.modules[spec["source"]["module"]]
        target_module = target.modules[spec["target"]["module"]]
        gesture = spec["gesture"]
        roles = target_module.get("gestures", {})
        if gesture == "drop" and roles.get("drop") != "target" or gesture == "attach" and "target" not in (
                [roles.get("attach")] if isinstance(roles.get("attach"), str) else roles.get("attach", [])):
            raise ValueError(f"{target.id}.{spec['target']['module']} 不接收 {gesture}")
        if gesture == "stretch" and roles.get("stretch") != "source":
            raise ValueError("拉伸需要模块声明 stretch")
        readable = source.module_fields(spec["source"]["module"])
        kept = {item["attachable"]: item for item in spec.get("keep", [])}
        for index, call in enumerate(spec.get("calls", [])):
            where = f"calls[{index}]"
            owner, _, name = call["function"].partition(":")
            if owner not in self.available or name not in self.available[owner].functions:
                raise ValueError(f"{where}: 未声明的函数 {call['function']}")
            function = self.available[owner].functions[name]
            this = call.get("this")
            if this in ("source", "target") and not function.get("this"):
                raise ValueError(f"{where}: {call['function']} 没有 this")
            if this == "target" and owner != target.id:
                raise ValueError(f"{where}: this 取接收方时函数必须属于接收方插件")
            if isinstance(this, dict) and this.get("from", "").startswith("kept:"):
                if this["from"][5:] not in kept:
                    raise ValueError(f"{where}: this 指向未保持的引用 {this['from']}")
            for arg, fill in call.get("args", {}).items():
                declared = function.get("args", {}).get(arg)
                if declared is None:
                    raise ValueError(f"{where}.args.{arg}: 函数没有这个参数")
                if fill.get("from") == "source" and "map" in fill:
                    for shape_field, field in fill["map"].items():
                        if field not in readable:
                            raise ValueError(f"{where}.args.{arg}: {field} 不在来源模块的 read 里")
                        kind = declared.get("shape", {}).get(shape_field)
                        if kind is None or not compatible(kind, readable[field]["type"]):
                            raise ValueError(f"{where}.args.{arg}.{shape_field}: 类型不相容")
            when = call.get("when")
            if when:
                after_owner, _, after = when["after"].partition(":")
                if after_owner not in self.available or after not in self.available[after_owner].functions:
                    raise ValueError(f"{where}.when.after: 未声明的函数 {when['after']}")
                if not when.get("on", "").startswith("kept:") or when["on"][5:] not in kept:
                    raise ValueError(f"{where}.when.on: 需要指向本登记保持的引用")
        for item in spec.get("keep", []):
            attachable = target_module.get("attachable", {}).get(item["attachable"])
            if attachable is None:
                raise ValueError(f"keep: {spec['target']['module']} 没有附加引用 {item['attachable']}")
            for shape_field, field in item.get("map", {}).items():
                if shape_field not in attachable["shape"] or field not in readable or \
                        not compatible(attachable["shape"][shape_field], readable[field]["type"]):
                    raise ValueError(f"keep.{item['attachable']}.{shape_field}: 不在形状里或来源不可读")
            if source_module.get("over") is None:
                raise ValueError("keep: 来源模块不建在表上，没有可引用的行")
        if installed_only:
            installed = set(self.installed(con))
            if not {source.id, target.id} <= installed:
                raise ValueError("两端插件都要已安装")
            self._requirements(spec, self.shared(con))

    # ------------------------------------------------------------------ references and views
    def _references(self, con, interactions=None):
        """Keep historical references readable independently of gesture availability."""
        found = {}
        for spec in interactions if interactions is not None else self.interactions(con):
            target = self.available.get(spec["target"]["plugin"])
            source = self.available.get(spec["source"]["plugin"])
            if target is None or source is None:
                continue
            module = target.modules.get(spec["target"]["module"])
            source_module = source.modules.get(spec["source"]["module"])
            if not module or not source_module or "over" not in module or "over" not in source_module:
                continue
            for keep in spec.get("keep", []):
                declaration = module.get("attachable", {}).get(keep["attachable"])
                if declaration is None:
                    continue
                entry = found.setdefault((target.id, module["over"], keep["attachable"]),
                                         {"declaration": declaration, "sources": {}})
                readable = source.module_fields(spec["source"]["module"])
                mapping = {field: column for field, column in keep.get("map", {}).items()
                           if field in declaration["shape"] and column in readable
                           and compatible(declaration["shape"][field], readable[column]["type"])}
                entry["sources"].setdefault((source.id, source_module["over"]), mapping)
        return found

    def _rebuild_references(self, con, request_id):
        """Association tables stay; their triggers and the owner views follow bindings and interactions."""
        references = self._references(con)
        installed = set(self.installed(con))
        for (owner, table, attachable), entry in references.items():
            if owner not in installed:
                continue
            name = f"ppr_{slug(owner)}__{slug(table)}__{slug(attachable)}"
            declaration = entry["declaration"]
            if not self._exists(con, name):
                key = "PRIMARY KEY (owner_key)" if declaration["cardinality"] == "one" else \
                    "PRIMARY KEY (owner_key, source_plugin, source_table, source_key)"
                schema_ledger.apply_migration(con, REFERENCES, self.version, f"reference:{name}", f"""CREATE TABLE {quote(name)} (
  owner_key TEXT NOT NULL, source_plugin TEXT NOT NULL, source_table TEXT NOT NULL, source_key TEXT NOT NULL,
  interaction TEXT, request_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  orphaned_at TEXT, {key});""")
                con.execute("""INSERT OR IGNORE INTO platplus_reference(name,owner_plugin,owner_table,attachable,cardinality,exclusive_along)
                    VALUES (?,?,?,?,?,?)""", (name, owner, table, attachable, declaration["cardinality"],
                                              declaration.get("exclusive", {}).get("along")))
        compiled = []
        views = {}
        for name, owner, table, attachable, cardinality, along in con.execute(
                "SELECT name,owner_plugin,owner_table,attachable,cardinality,exclusive_along FROM platplus_reference ORDER BY name").fetchall():
            if owner not in installed or not self._exists(con, name):
                continue
            plugin = self.available[owner]
            binding = self.bindings(con, owner).get(table)
            if binding is None:
                continue
            key_field = plugin.tables[table]["key"][0]
            key_column = binding["mapping"][key_field]
            # Deleting the owner row deletes its references (the association is part of it).
            compiled.append(self._trigger(f"pp_ref__{name}__owner_delete", binding["table"], "AFTER DELETE",
                                          f"DELETE FROM {quote(name)} WHERE owner_key=CAST(OLD.{quote(key_column)} AS TEXT);",
                                          reads=[[binding["table"], key_column]], writes=[[name, "delete"]]))
            if along:
                parent = binding["mapping"][along]
                message = plugin.text(f"attachable.{attachable}.exclusive", "同一条上下级路径上已有绑定，先解除再绑定").replace("'", "")
                owner_table = quote(binding["table"])
                body = (f"SELECT CASE WHEN EXISTS(WITH RECURSIVE up(k) AS (SELECT {quote(parent)} FROM {owner_table} "
                        f"WHERE CAST({quote(key_column)} AS TEXT)=NEW.owner_key UNION SELECT o.{quote(parent)} FROM {owner_table} o "
                        f"JOIN up ON CAST(o.{quote(key_column)} AS TEXT)=CAST(up.k AS TEXT) WHERE o.{quote(parent)} IS NOT NULL), "
                        f"down(k) AS (SELECT {quote(key_column)} FROM {owner_table} WHERE CAST({quote(parent)} AS TEXT)=NEW.owner_key "
                        f"UNION SELECT o.{quote(key_column)} FROM {owner_table} o JOIN down ON CAST(o.{quote(parent)} AS TEXT)=CAST(down.k AS TEXT)) "
                        f"SELECT 1 FROM {quote(name)} r WHERE r.owner_key IN (SELECT CAST(k AS TEXT) FROM up UNION SELECT CAST(k AS TEXT) FROM down)) "
                        f"THEN RAISE(ABORT,'{message}') END;")
                compiled.append(self._trigger(f"pp_ref__{name}__exclusive", name, "BEFORE INSERT", body,
                                              reads=[[binding["table"], key_column], [binding["table"], parent]], writes=[]))
            entry = references.get((owner, table, attachable), {"sources": {}})
            by_concrete = {}
            for (source_plugin, source_table), _ in entry["sources"].items():
                source_binding = self.bindings(con, source_plugin, state="any").get(source_table)
                if source_binding is None or not self._exists(con, source_binding["table"]):
                    continue
                source_key = source_binding["mapping"][self.available[source_plugin].tables[source_table]["key"][0]]
                pairs = {(p.id, t) for p, t, _ in self.bound_to(con, source_binding["table"], additional=False)} | {(source_plugin, source_table)}
                item = by_concrete.setdefault(source_binding["table"], {"key": source_key, "pairs": set()})
                item["pairs"] |= pairs
            for concrete, item in sorted(by_concrete.items()):
                condition = " OR ".join(f"(source_plugin='{p}' AND source_table='{t}')" for p, t in sorted(item["pairs"]))
                compiled.append(self._trigger(
                    f"pp_ref__{name}__source_{slug(concrete)}", concrete, "AFTER DELETE",
                    f"UPDATE {quote(name)} SET orphaned_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE source_key=CAST(OLD.{quote(item['key'])} AS TEXT) "
                    f"AND orphaned_at IS NULL AND ({condition});",
                    reads=[[concrete, item["key"]]], writes=[[name, "orphaned_at"]]))
            views.setdefault((owner, table), []).append((name, attachable, cardinality, entry))
        unique = {}
        # Association-only changes (attach, detach, losing a source) also need
        # a cursor in the change feed. They live outside platplus_table, so
        # install their audit triggers with the other reference triggers.
        compiled.extend(provenance.compile_audit(con, [row[0] for row in con.execute(
            "SELECT name FROM platplus_reference")]))
        for item in compiled:
            unique[item["name"]] = item
        schema_ledger.install_triggers(con, REFERENCES, self.version, list(unique.values()), actor=HOST, request_id=request_id)
        self._rebuild_views(con, views, installed, request_id)

    @staticmethod
    def _trigger(name, table, timing, body, *, reads, writes):
        frame = f"INSERT INTO platplus_trigger_frame(trigger_name) VALUES ('{name}');"
        pop = "DELETE FROM platplus_trigger_frame WHERE id=(SELECT max(id) FROM platplus_trigger_frame);"
        sql = f"CREATE TRIGGER {quote(name)} {timing} ON {quote(table)} BEGIN\n {frame}\n {body}\n {pop}\nEND"
        return {"name": name, "table": table, "sql": sql, "sources": [f"reference:{name}"], "replaces": [],
                "reads": reads, "writes": writes, "declarationHash": hashlib.sha256(sql.encode()).hexdigest()}

    def view_name(self, plugin_id, table):
        return f"ppv_{slug(plugin_id)}__{slug(table)}"

    def _rebuild_views(self, con, views, installed, request_id):
        wanted = {}
        for (owner, table), attachables in views.items():
            plugin = self.available[owner]
            binding = self.bindings(con, owner)[table]
            key_column = binding["mapping"][plugin.tables[table]["key"][0]]
            columns = ", ".join(f"o.{quote(column)} AS {quote(field)}" for field, column in binding["mapping"].items())
            selects, joins = [columns], []
            for index, (name, attachable, cardinality, entry) in enumerate(attachables):
                shape = entry.get("declaration", {}).get("shape") or plugin.attachables(table)[attachable]["shape"]
                branches, alias_joins = [], []
                for number, ((source_plugin, source_table), mapping) in enumerate(sorted(entry["sources"].items())):
                    if source_plugin not in installed:
                        continue
                    source_binding = self.bindings(con, source_plugin).get(source_table)
                    if source_binding is None:
                        continue
                    alias = f"s{index}_{number}"
                    source_key = source_binding["mapping"][self.available[source_plugin].tables[source_table]["key"][0]]
                    alias_joins.append((alias, source_plugin, source_table, source_binding["table"], source_key))
                    branches.append((alias, source_plugin, source_table, {field: source_binding["mapping"].get(column)
                                                                         for field, column in mapping.items()}))
                def value(field, ref):
                    cases = [f"WHEN {ref}.source_plugin='{p}' AND {ref}.source_table='{t}' THEN {a}.{quote(cols[field])}"
                             for a, p, t, cols in branches if cols.get(field)]
                    return f"CASE {' '.join(cases)} END" if cases else "NULL"
                matched = " OR ".join(f"{a}.{quote(k)} IS NOT NULL" for a, _, _, _, k in alias_joins) or "0"
                if cardinality == "one":
                    ref = f"r{index}"
                    joins.append(f"LEFT JOIN {quote(name)} {ref} ON {ref}.owner_key=CAST(o.{quote(key_column)} AS TEXT)")
                    for alias, p, t, concrete, key in alias_joins:
                        joins.append(f"LEFT JOIN {quote(concrete)} {alias} ON {ref}.source_plugin='{p}' AND {ref}.source_table='{t}' "
                                     f"AND CAST({alias}.{quote(key)} AS TEXT)={ref}.source_key")
                    selects.append(f"{ref}.source_plugin AS {quote(attachable + '__plugin')}")
                    selects.append(f"{ref}.source_key AS {quote(attachable + '__key')}")
                    for field in shape:
                        selects.append(f"{value(field, ref)} AS {quote(attachable + '__' + field)}")
                    selects.append(f"CASE WHEN {ref}.owner_key IS NULL THEN NULL WHEN {ref}.orphaned_at IS NOT NULL THEN 'deleted' "
                                   f"WHEN {matched} THEN 'ok' ELSE 'unavailable' END AS {quote(attachable + '__state')}")
                else:
                    ref = f"m{index}"
                    inner = " ".join(f"LEFT JOIN {quote(concrete)} {alias} ON {ref}.source_plugin='{p}' AND {ref}.source_table='{t}' "
                                     f"AND CAST({alias}.{quote(key)} AS TEXT)={ref}.source_key"
                                     for alias, p, t, concrete, key in alias_joins)
                    fields = ",".join(f"'{field}',{value(field, ref)}" for field in shape)
                    state = (f"CASE WHEN {ref}.orphaned_at IS NOT NULL THEN 'deleted' WHEN {matched} THEN 'ok' ELSE 'unavailable' END")
                    selects.append(f"(SELECT json_group_array(json_object('plugin',{ref}.source_plugin,'key',{ref}.source_key,"
                                   f"'state',{state}{',' + fields if fields else ''})) FROM {quote(name)} {ref} {inner} "
                                   f"WHERE {ref}.owner_key=CAST(o.{quote(key_column)} AS TEXT)) AS {quote(attachable)}")
            sql = (f"CREATE VIEW {quote(self.view_name(owner, table))} AS SELECT {', '.join(selects)} "
                   f"FROM {quote(binding['table'])} o {' '.join(joins)}")
            wanted[self.view_name(owner, table)] = sql
        existing = {row[0]: row[1] for row in con.execute("SELECT name,sql FROM sqlite_master WHERE type='view' AND name LIKE 'ppv\\_%' ESCAPE '\\'")}
        statements = []
        for name in existing:
            if name not in wanted or schema_ledger.normalized(existing[name]) != schema_ledger.normalized(wanted[name]):
                statements.append(f"DROP VIEW {quote(name)};")
        for name, sql in wanted.items():
            if name not in existing or schema_ledger.normalized(existing[name]) != schema_ledger.normalized(sql):
                statements.append(sql + ";")
        if statements:
            schema_ledger.apply_migration(con, REFERENCES, self.version, f"views:{request_id}:{digest(statements)[:12]}", "\n".join(statements))

    def reference_rows(self, plugin_id, table, attachable, owner_key=None):
        with closing(self.connect()) as con:
            row = con.execute("SELECT name FROM platplus_reference WHERE owner_plugin=? AND owner_table=? AND attachable=?",
                              (plugin_id, table, attachable)).fetchone()
            if row is None:
                return []
            return [dict(item) for item in con.execute(
                f"SELECT * FROM {quote(row[0])} WHERE (? IS NULL OR owner_key=?) ORDER BY created_at", (owner_key, owner_key))]

    def referenced_by(self, plugin_id, table, key):
        """The other side of every reference to one row: which rows of which plugins keep it (redesign 7, 9.5)."""
        with closing(self.connect()) as con:
            binding = self.bindings(con, plugin_id, state="any").get(table)
            if binding is None:
                raise NotFound(f"{plugin_id}:{table} 没有绑定的表")
            pairs = {(p.id, t) for p, t, _ in self.bound_to(con, binding["table"], additional=False)} | {(plugin_id, table)}
            found = []
            for name, owner, owner_table, attachable in con.execute(
                    "SELECT name,owner_plugin,owner_table,attachable FROM platplus_reference ORDER BY name").fetchall():
                if not self._exists(con, name):
                    continue
                for row in con.execute(f"SELECT * FROM {quote(name)} WHERE source_key=? ORDER BY created_at", (key_text(key),)):
                    if (row["source_plugin"], row["source_table"]) in pairs:
                        found.append({"plugin": owner, "table": owner_table, "attachable": attachable, "key": row["owner_key"],
                                      "interaction": row["interaction"], "orphanedAt": row["orphaned_at"]})
            return found

    def adopt_references(self, interaction_id, pairs, *, attachable=None, request_id=None):
        """Bring existing links in as references of a registration (one migration, recorded like a drop).

        `pairs` are (owner key, source key); rows missing on either side are skipped and counted.
        """
        request_id = request_id or f"adopt:{interaction_id}:{uuid.uuid4().hex[:8]}"
        with self.transaction() as con:
            spec = next((item for item in self.interactions(con) if item["id"] == interaction_id), None)
            if spec is None or not spec["effective"]:
                raise ValueError("登记不存在或未生效，不能导入引用")
            keep = next((item for item in spec.get("keep", []) if attachable in (None, item["attachable"])), None)
            if keep is None:
                raise ValueError("这条登记不保持引用")
            owner_plugin = self.available[spec["target"]["plugin"]]
            source_plugin = self.available[spec["source"]["plugin"]]
            owner = Table(self, con, owner_plugin, owner_plugin.modules[spec["target"]["module"]]["over"],
                          self.bindings(con, owner_plugin.id), None)
            source = Table(self, con, source_plugin, source_plugin.modules[spec["source"]["module"]]["over"],
                           self.bindings(con, source_plugin.id), None)
            adopted, skipped = 0, []
            for owner_key, source_key in pairs:
                if owner.get(owner_key, raw=True) is None or source.get(source_key, raw=True) is None:
                    skipped.append([owner_key, source_key])
                    continue
                try:
                    adopted += bool(self.keep(con, spec, keep, owner_key, source_key, request_id))
                except ConflictError as error:
                    skipped.append([owner_key, source_key, str(error)])
            con.execute("""INSERT INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json,channel)
                VALUES (?,?,?,?,?,?,?)""", (request_id, "host:adopt", interaction_id, "migration", dump({"pairs": len(pairs)}),
                                            dump({"adopted": adopted, "skipped": skipped}), provenance.CHANNEL.get()))
        return {"adopted": adopted, "skipped": skipped, "requestId": request_id}

    def keep(self, con, spec, keep, owner_key, source_key, request_id):
        """Create one persistent reference (owner row -> source row) produced by an interaction."""
        target = self.available[spec["target"]["plugin"]]
        table = target.modules[spec["target"]["module"]]["over"]
        row = con.execute("SELECT name,cardinality FROM platplus_reference WHERE owner_plugin=? AND owner_table=? AND attachable=?",
                          (target.id, table, keep["attachable"])).fetchone()
        if row is None:
            raise ValueError("引用关联表尚未建立")
        source = self.available[spec["source"]["plugin"]]
        source_table = source.modules[spec["source"]["module"]]["over"]
        owner_key, source_key = key_text(owner_key), key_text(source_key)
        if row[1] == "one":
            current = con.execute(f"SELECT source_key FROM {quote(row[0])} WHERE owner_key=?", (owner_key,)).fetchone()
            if current is not None:
                if current[0] == source_key:
                    return False
                raise ConflictError(target.text(f"attachable.{keep['attachable']}.taken", "这一项已经绑定了，先解除再绑定"))
        try:
            with provenance.attributed(con, request_id, "host:keep", spec["gesture"]):
                inserted = con.execute(f"""INSERT OR IGNORE INTO {quote(row[0])}(owner_key,source_plugin,source_table,source_key,interaction,request_id)
                    VALUES (?,?,?,?,?,?)""", (owner_key, source.id, source_table, source_key, spec["id"], request_id)).rowcount
        except sqlite3.IntegrityError as error:
            raise ConflictError(str(error)) from error
        return inserted > 0

    def release(self, plugin_id, table, attachable, owner_key, source_key=None):
        """Remove a persistent reference (the user's 解除)."""
        with self.transaction() as con:
            row = con.execute("SELECT name FROM platplus_reference WHERE owner_plugin=? AND owner_table=? AND attachable=?",
                              (plugin_id, table, attachable)).fetchone()
            if row is None:
                raise NotFound("没有这种引用")
            count = con.execute(f"DELETE FROM {quote(row[0])} WHERE owner_key=? AND (? IS NULL OR source_key=?)",
                                (key_text(owner_key), source_key, source_key)).rowcount
        return {"released": count}

    # ------------------------------------------------------------------ the write pipeline
    def handler(self, plugin, reference):
        module_name, _, attribute = reference.partition(":")
        cache = (plugin.id, module_name)
        if cache not in self._modules:
            backend = plugin.dir / "backend"
            path = backend / f"{module_name}.py"
            name = f"platplus_plugin_{slug(plugin.id)}_{module_name}"
            spec = importlib.util.spec_from_file_location(name, path)
            module = importlib.util.module_from_spec(spec)
            sys.path.insert(0, str(backend))
            try:
                spec.loader.exec_module(module)
            finally:
                sys.path.remove(str(backend))
            self._modules[cache] = module
        return getattr(self._modules[cache], attribute)

    def validator(self, plugin, function):
        cache = (plugin.id, function)
        if cache not in self._validators:
            self._validators[cache] = Draft202012Validator(plugin.args_schema(function))
        return self._validators[cache]

    def call(self, plugin_id, function, *, this=None, args=None, request_id=None, entry="plugin", board=None,
             expected=None, binding_id=None):
        """Run one function of an installed plugin through the pipeline; a board applies its drop's references."""
        with self.transaction() as con:
            plugin = self.plugin(con, plugin_id)
            if function not in plugin.functions:
                raise NotFound(f"{plugin_id} 没有函数 {function}")
            declaration = plugin.functions[function]
            reading = not any(declaration.get(field) for field in ("writes", "calls", "requestsSources"))
            if not reading and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 150):
                raise ValueError("写入需要请求标识 requestId")
            if binding_id is not None:
                if board is not None:
                    raise ValueError("额外来源暂不支持拖放预填")
            self.settle(con)
            spec = keep_source = None
            if board is not None:
                spec, keep_source, board_target = self._board(con, board)
                if not any(call["function"] == f"{plugin_id}:{function}" and not call.get("when") for call in spec.get("calls", [])):
                    raise ValueError("这次拖放没有登记这个函数")
            result = self.invoke(con, plugin, function, this, args or {}, request_id or f"read:{uuid.uuid4().hex}",
                                 entry=entry, interaction=spec and spec["id"], expected=expected, log=not reading,
                                 binding_id=binding_id)
            if spec is not None:
                for keep in spec.get("keep", []):
                    owner = board_target.get("key") if keep["on"] == "target" else result["returned"]
                    if keep["on"] == "target|returns":
                        owner = board_target.get("key") or result["returned"]
                    if owner is not None:
                        self.keep(con, spec, keep, owner, keep_source["key"], request_id)
                con.execute("DELETE FROM platplus_board WHERE id=?", (board,))
            return result

    def invoke(self, con, plugin, function, this, args, request_id, *, entry, interaction=None, expected=None,
               log=True, depth=0, binding_id=None):
        """The pipeline for one function: scope, guards, records, checks, leases, log, then chained calls."""
        if depth > DEPTH_LIMIT:
            raise ValueError("后续函数嵌套过深")
        operation = f"{plugin.id}:{function}"
        bindings = self._selected_bindings(con, plugin, binding_id)
        inputs = {"this": this, "args": args}
        if binding_id is not None:
            inputs["bindingId"] = binding_id
            if "clock" in plugin.functions[function]:
                raise ValueError("额外来源暂不支持时钟函数")
        encoded = dump(inputs)
        if log:
            previous = con.execute("SELECT operation,input_json,result_json FROM platplus_operation_log WHERE request_id=?",
                                   (request_id,)).fetchone()
            if previous:
                if previous[0] != operation or previous[1] != encoded:
                    raise ConflictError("相同请求标识不能用于不同操作")
                return json.loads(previous[2])
        declaration = plugin.functions[function]
        self.validator(plugin, function).validate(args)
        for table, _ in plugin.paths(declaration.get("reads", []) + declaration.get("writes", []), operation):
            if table not in bindings:
                raise ValueError(f"{plugin.id}:{table} 没有绑定的表")
        row = None
        this_table = None
        if declaration.get("this"):
            this_table = plugin.modules[declaration["this"].rpartition(":")[2]]["over"]
            if this is None:
                raise ValueError(f"{operation} 需要 this")
            row = Table(self, con, plugin, this_table, bindings, None).get(this)
            if row is None:
                raise NotFound(f"{plugin.id}:{this_table} 没有 {this}")
            version = plugin.tables[this_table].get("version")
            if expected is not None and version and row.get(version["field"]) != expected:
                raise ConflictError("记录已被修改，请刷新后再试")
        reads, writes = plugin.access(function, bindings)
        extra_reads, extra_writes = self.foreign_key_scope(con, writes)
        reads, writes = reads | extra_reads, writes | extra_writes
        context = Context(self, con, plugin, function, bindings, row, args, request_id, depth, binding_id)
        handler = self.handler(plugin, declaration["handler"])
        with provenance.attributed(con, request_id, operation, entry), \
                guarded(con, operation, reads, writes, entity_tables=self.labels(con),
                        triggers=schema_ledger.trigger_registry(con), saved_queries=declaration.get("savedQueries", False)):
            context.guard = con._guard
            value = handler(context)
        if context._source_request is not None:
            scope, purpose, source_request_id = context._source_request
            plugin_access.submit(con, plugin, digest(plugin.manifest), "source", scope, purpose,
                                 operation, source_request_id)
            self.bump_registry(con)
        returned = None
        returns = declaration.get("returns")
        if returns:
            inserted = [key for table, key, op in context.touched if table == returns and op == "insert"]
            changed = [key for table, key, op in context.touched if table == returns]
            returned = inserted[0] if inserted else (key_text(this) if this_table == returns else (changed[0] if changed else None))
        result = {"value": value, "returned": returned}
        if log:
            who = leases.HOLDER.get() or leases.holder(channel=provenance.CHANNEL.get())
            leases.enforce(con, request_id, who)
            notices.from_verdicts(self.run_checks(con, request_id))
            con.execute("""INSERT INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json,channel,
                holder_plugin,holder_instance) VALUES (?,?,?,?,?,?,?,?,?)""",
                        (request_id, operation, interaction, entry, encoded, dump(result), provenance.CHANNEL.get(),
                         who.get("plugin"), who.get("instance")))
        acted = {key_text(this)} if this is not None else set()
        acted |= {key for table, key, op in context.touched if table == this_table and op != "delete"}
        if log and acted and binding_id is None:
            self.run_chains(con, plugin, function, this_table, acted, depth)
        return result

    @staticmethod
    def foreign_key_scope(con, writes):
        """What the table structure itself does when a row is written (ADR 0016: foreign keys belong to the table).

        SQLite reads the other side of a foreign key on every write, and a parent delete
        cascades or nulls child rows. Both follow from the concrete table, not from any
        plugin, so they join the scope of the write that sets them off.
        """
        reads, extra = set(), set()
        if not writes:
            return reads, extra
        keys = [(table, parent, child_column, parent_column, on_delete)
                for (table,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                for parent, child_column, parent_column, on_delete in con.execute(
                    "SELECT \"table\",\"from\",\"to\",on_delete FROM pragma_foreign_key_list(?)", (table,)).fetchall()]
        while True:  # a cascade writes another table, whose own foreign keys are then read too
            every = set(writes) | extra
            written = {table for table, _ in every}
            deleted = {table for table, column in every if column == "delete"}
            before = len(reads), len(extra)
            for table, parent, child_column, parent_column, on_delete in keys:
                if table not in written and parent not in written:
                    continue
                reads.add((table, child_column))
                if parent_column:
                    reads.add((parent, parent_column))
                else:
                    reads |= {(parent, info[1]) for info in con.execute("SELECT * FROM pragma_table_info(?)", (parent,)) if info[5]}
                if parent in deleted:
                    if on_delete == "CASCADE":
                        extra.add((table, "delete"))
                    elif on_delete in ("SET NULL", "SET DEFAULT"):
                        extra.add((table, child_column))
            if (len(reads), len(extra)) == before:
                return reads, extra

    def run_checks(self, con, request_id):
        """Every installed plugin bound to a changed table judges the rows it can see (ADR 0011, 0016)."""
        verdicts = []
        for (concrete, key), change in provenance.changed_rows(con, request_id).items():
            if change["deleted"]:
                continue
            raw = None
            for plugin, table, binding in self.bound_to(con, concrete):
                for name, check in plugin.checks.items():
                    if check["table"] != table:
                        continue
                    columns = {binding["mapping"][field]: field for field in check["fields"]}
                    touched = frozenset(columns[column] for column in change["columns"] if column in columns)
                    if not touched:
                        continue
                    raw = raw or provenance._row(con, concrete, key)
                    if raw is None:
                        continue
                    row = {field: raw.get(column) for field, column in binding["mapping"].items()}
                    try:
                        message = self.handler(plugin, check["function"])(row, touched)
                    except Exception as error:  # a failing check is itself a verdict
                        message = f"判定函数出错：{type(error).__name__}: {error}"
                    con.execute("""INSERT OR REPLACE INTO platplus_check_verdict
                        (request_id,plugin_id,check_name,table_name,row_key,ok,message) VALUES (?,?,?,?,?,?,?)""",
                                (request_id, plugin.id, name, concrete, key, int(message is None), message))
                    verdicts.append({"plugin": plugin.id, "check": name, "table": concrete, "key": key,
                                     "ok": message is None, "message": message})
        return verdicts

    def run_chains(self, con, plugin, function, table, acted, depth):
        """Calls registered to run after `function` completed, once per reference the drop kept."""
        after = f"{plugin.id}:{function}"
        for spec in self.interactions(con):
            if spec["state"] != "confirmed" or (spec["reason"] and not spec["reason"].startswith("未安装：")):
                continue
            for index, call in enumerate(spec.get("calls", [])):
                when = call.get("when")
                if not when or when["after"] != after or call.get("disabled"):
                    continue
                attachable = when["on"][5:]
                keep = next(item for item in spec["keep"] if item["attachable"] == attachable)
                if spec["target"]["plugin"] != plugin.id or plugin.modules.get(spec["target"]["module"], {}).get("over") != table:
                    continue
                row = con.execute("SELECT name FROM platplus_reference WHERE owner_plugin=? AND owner_table=? AND attachable=?",
                                  (plugin.id, table, keep["attachable"])).fetchone()
                if row is None:
                    continue
                for owner_key in sorted(acted):
                    for ref in con.execute(f"SELECT source_plugin,source_table,source_key,orphaned_at FROM {quote(row[0])} "
                                           f"WHERE owner_key=? AND interaction=?", (owner_key, spec["id"])).fetchall():
                        self._chain(con, spec, index, call, plugin, table, owner_key, dict(ref), depth,
                                    unavailable=spec["reason"])

    def _chain(self, con, spec, index, call, plugin, table, owner_key, ref, depth, *, unavailable=None):
        request_id = f"chain:{spec['id']}:{owner_key}:{call['when']['after']}:{index}"[:150]
        if con.execute("SELECT 1 FROM platplus_chain_log WHERE request_id=?", (request_id,)).fetchone():
            return
        owner, _, name = call["function"].partition(":")

        def skip(message, status="skipped"):
            con.execute("INSERT OR REPLACE INTO platplus_chain_log(request_id,interaction,after,function,owner_key,status,message) VALUES (?,?,?,?,?,?,?)",
                        (request_id, spec["id"], call["when"]["after"], call["function"], owner_key, status, message))
            notices.report(owner, "warning", message, target={"operation": call["function"], "key": owner_key})

        if ref["orphaned_at"]:
            return skip(f"来源已删除，{call['function']} 没有执行")
        if unavailable:
            return skip(f"{unavailable}，{call['function']} 没有执行")
        if owner not in self.installed(con):
            return skip(f"{owner} 未安装，{call['function']} 没有执行")
        target_plugin = self.available[owner]
        function = target_plugin.functions[name]
        this_table = target_plugin.modules[function["this"].rpartition(":")[2]]["over"] if function.get("this") else None
        if this_table and not self.shared(con)((ref["source_plugin"], ref["source_table"]), (owner, this_table)):
            return skip(f"{call['function']} 的表与引用的来源不是同一张表，没有执行")
        finished = Table(self, con, plugin, table, self.bindings(con, plugin.id), None).get(owner_key)
        args = {}
        for arg, fill in call.get("args", {}).items():
            if fill.get("from") == "finished":
                args[arg] = {field: (finished or {}).get(column) for field, column in fill.get("map", {}).items()}
            elif fill.get("from") == "value":
                args[arg] = fill.get("value")
        con.execute("SAVEPOINT platplus_chain")
        try:
            self.invoke(con, target_plugin, name, ref["source_key"] if this_table else None, args, request_id,
                        entry="chain", interaction=spec["id"], depth=depth + 1)
            con.execute("RELEASE platplus_chain")
            con.execute("INSERT OR REPLACE INTO platplus_chain_log(request_id,interaction,after,function,owner_key,status) VALUES (?,?,?,?,?,'done')",
                        (request_id, spec["id"], call["when"]["after"], call["function"], owner_key))
        except Exception as error:  # only the chained call is undone; the finished function stays
            con.execute("ROLLBACK TO platplus_chain")
            con.execute("RELEASE platplus_chain")
            skip(f"{call['function']} 没有执行：{error}", "failed")

    # ------------------------------------------------------------------ clock
    def settle(self, con, now=None):
        """Run clock functions for every row whose due time has passed (ADR 0007, 0016)."""
        now = now or self.now()
        stamp = int(now.timestamp())
        settled = []
        for plugin_id in self.installed(con):
            plugin = self.available.get(plugin_id)
            if plugin is None:
                continue
            bindings = self.bindings(con, plugin_id)
            for name, function in plugin.functions.items():
                if "clock" not in function:
                    continue
                table = plugin.modules[function["this"].rpartition(":")[2]]["over"]
                if table not in bindings:
                    continue
                due = plugin.expand(function["clock"]["due"], table, name, bindings)
                key = bindings[table]["mapping"][plugin.tables[table]["key"][0]]
                rows = con.execute(f"SELECT {quote(key)},({due}) FROM {quote(bindings[table]['table'])} WHERE ({due}) <= ?",
                                   (stamp,)).fetchall()
                for key_value, due_at in rows:
                    args = {"due": int(due_at)} if "due" in function.get("args", {}) else {}
                    self.invoke(con, plugin, name, key_value, args, f"clock:{plugin_id}:{name}:{key_value}:{int(due_at)}",
                                entry="clock")
                    settled.append({"plugin": plugin_id, "function": name, "key": key_value, "due": due_at})
        return settled

    # ------------------------------------------------------------------ gestures and the blackboard
    def gesture(self, payload, *, request_id):
        """A drop, attach or stretch the workbench wrote on the blackboard; run what is registered for it."""
        gesture = payload.get("gesture")
        source, target = payload.get("source") or {}, payload.get("target") or {}
        if source.get("bindingId") is not None or target.get("bindingId") is not None:
            raise ValueError("额外来源暂不支持手势，请直接调用业务函数")
        if gesture not in ("drop", "attach", "stretch"):
            raise ValueError("gesture 必须是 drop、attach 或 stretch")
        with self.transaction() as con:
            gestures = ("drop", "attach") if gesture in ("drop", "attach") else ("stretch",)
            matches = [spec for spec in self.interactions(con, effective_only=True)
                       if spec["gesture"] in gestures and spec["source"] == {"plugin": source.get("plugin"), "module": source.get("module")}
                       and spec["target"] == {"plugin": target.get("plugin"), "module": target.get("module")}]
            chosen = payload.get("interaction")
            if chosen:
                matches = [spec for spec in matches if spec["id"] == chosen]
            elif any(spec["gesture"] == gesture for spec in matches):
                # Dropping and attaching are one movement; registrations of the named gesture come first.
                matches = [spec for spec in matches if spec["gesture"] == gesture]
            if not matches:
                raise ValueError("这两处之间没有已确认的交互")
            if len(matches) > 1:
                return {"choices": [{"id": spec["id"], "label": self.label(spec)} for spec in matches]}
            spec = matches[0]
            source_row = self._side_row(con, spec, "source", source)
            values = payload.get("values") or {}
            if spec.get("prefill"):
                call = next(call for call in spec["calls"] if not call.get("when"))
                args = self._args(spec, call, source, source_row, target, values)
                board = "board-" + uuid.uuid4().hex
                con.execute("INSERT INTO platplus_board(id,interaction,source_json,target_json,args_json) VALUES (?,?,?,?,?)",
                            (board, spec["id"], dump(source), dump(target), dump(args)))
                return {"interaction": spec["id"], "board": board, "prefill": args, "function": call["function"],
                        "source": {"plugin": source.get("plugin"), "key": source.get("key"),
                                   "label": (source_row or {}).get("title")}}
            results, returned = [], None
            for index, call in enumerate(spec.get("calls", [])):
                if call.get("when"):
                    continue
                if call.get("onlyWithoutTargetKey") and target.get("key") is not None:
                    continue
                owner, _, name = call["function"].partition(":")
                this = {"source": source.get("key"), "target": target.get("key")}.get(call.get("this")) if call.get("this") else None
                args = self._args(spec, call, source, source_row, target, values)
                result = self.invoke(con, self.available[owner], name, this, args, f"{request_id}#{index}",
                                     entry=gesture, interaction=spec["id"])
                returned = result["returned"] or returned
                results.append({"function": call["function"], **result})
            kept = []
            for keep in spec.get("keep", []):
                owner = {"target": target.get("key"), "returns": returned}.get(keep["on"])
                if keep["on"] == "target|returns":
                    owner = target.get("key") if target.get("key") is not None else returned
                if owner is None:
                    raise ValueError("没有可以挂引用的行")
                if self.keep(con, spec, keep, owner, source.get("key"), request_id):
                    kept.append({"attachable": keep["attachable"], "owner": key_text(owner), "source": key_text(source.get("key"))})
            if kept:
                con.execute("""INSERT OR IGNORE INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json,channel)
                    VALUES (?,?,?,?,?,?,?)""", (request_id, "host:keep", spec["id"], gesture, dump(payload), dump(kept),
                                                provenance.CHANNEL.get()))
            return {"interaction": spec["id"], "results": results, "kept": kept}

    def label(self, spec):
        names = []
        for call in spec.get("calls", []):
            if call.get("when"):
                continue
            owner, _, name = call["function"].partition(":")
            plugin = self.available.get(owner)
            names.append(plugin.text(f"function.{name}", name) if plugin else name)
        return spec.get("label") or " + ".join(names) or "保持引用"

    def _side_row(self, con, spec, side, value):
        plugin = self.available[spec[side]["plugin"]]
        module = plugin.modules[spec[side]["module"]]
        if "over" not in module or value.get("key") is None:
            return None
        bindings = self.bindings(con, plugin.id)
        row = Table(self, con, plugin, module["over"], bindings, None).get(value["key"])
        if row is None:
            raise NotFound(f"{plugin.id} 中找不到 {value['key']}")
        readable = plugin.module_fields(spec[side]["module"])
        return {field: row.get(field) for field in readable}

    def _args(self, spec, call, source, source_row, target, values):
        args = {}
        for arg, fill in call.get("args", {}).items():
            origin = fill.get("from")
            if origin == "source" and "map" in fill:
                args[arg] = {shape: (source_row or {}).get(field) for shape, field in fill["map"].items()}
            elif origin == "source":
                args[arg] = source.get("key") if fill.get("field") == "key" else (source_row or {}).get(fill.get("field"))
            elif origin == "target":
                args[arg] = target.get("key") if fill.get("field") == "key" else None
            elif origin == "gesture":
                args[arg] = values.get(fill.get("field", arg))
            elif origin == "value":
                args[arg] = fill.get("value")
        return args

    def _board(self, con, board):
        row = con.execute("SELECT interaction,source_json,target_json FROM platplus_board WHERE id=?", (board,)).fetchone()
        if row is None:
            raise NotFound("拖放留下的关联已失效，请重新拖入")
        spec = next((item for item in self.interactions(con, effective_only=True) if item["id"] == row[0]), None)
        if spec is None:
            raise ValueError("这条交互已停用")
        return spec, json.loads(row[1]), json.loads(row[2])

    def drop_board(self, board):
        with self.transaction() as con:
            return {"released": con.execute("DELETE FROM platplus_board WHERE id=?", (board,)).rowcount}

    # ------------------------------------------------------------------ rebind: merge into the target table
    def rebind_preview(self, plugin_id, table, concrete, resolutions=None):
        with self.transaction() as con:
            report = self._rebind(con, plugin_id, table, concrete, resolutions or {}, apply=False)
            con.rollback()
            con.execute("BEGIN")
        return report

    def rebind_apply(self, plugin_id, table, concrete, preview_hash, resolutions=None, *, request_id=None, actor="user"):
        request_id = request_id or f"rebind:{plugin_id}:{table}:{uuid.uuid4().hex[:8]}"
        with self.transaction() as con:
            check = self._rebind(con, plugin_id, table, concrete, resolutions or {}, apply=False)
            con.rollback()
            con.execute("BEGIN IMMEDIATE")
            if check["hash"] != preview_hash:
                raise ConflictError("改绑预览已变化，请重新预览")
            return self._rebind(con, plugin_id, table, concrete, resolutions or {}, apply=True, request_id=request_id, actor=actor)

    def _rebind(self, con, plugin_id, table, concrete, resolutions, *, apply, request_id="rebind-preview", actor="user"):
        plugin = self.plugin(con, plugin_id)
        bindings = self.bindings(con, plugin_id)
        old = bindings[table]
        if any(binding["table"] == old["table"] for _, _, group in plugin_access.active_sources(con)
               for binding in group["bindings"].values()):
            raise ConflictError("旧表仍被额外来源使用，请先撤销相应绑定")
        if old["table"] == concrete:
            raise ValueError("已经绑定在这张表")
        self._check_primary_source(con, plugin, concrete)
        report = self.compatibility(con, plugin, table, concrete)
        if report["errors"]:
            raise ValueError("无法改绑：" + "；".join(report["errors"]))
        key_fields = plugin.tables[table]["key"]
        old_rows = Table(self, con, plugin, table, bindings, None).rows(raw=True)
        locked = [dict(row) for row in con.execute(
            "SELECT table_name,row_key,holder_kind,holder_plugin,label FROM platplus_lease WHERE table_name=? AND expires_at>?",
            (old["table"], __import__("time").time()))]
        references = []
        for name, owner, owner_table, attachable in con.execute(
                "SELECT name,owner_plugin,owner_table,attachable FROM platplus_reference"):
            if not self._exists(con, name):
                continue
            as_owner = con.execute(f"SELECT COUNT(*) FROM {quote(name)} WHERE ?=? AND ?=?", (owner, plugin_id, owner_table, table)).fetchone()[0] \
                if (owner, owner_table) == (plugin_id, table) else 0
            as_source = con.execute(f"SELECT COUNT(*) FROM {quote(name)} WHERE source_plugin=? AND source_table=?",
                                    (plugin_id, table)).fetchone()[0]
            if as_owner or as_source:
                references.append({"association": name, "asOwner": as_owner, "asSource": as_source})
        foreign = [{"table": other, "fields": ref["fields"]} for other, declaration in plugin.tables.items()
                   for ref in declaration.get("references", []) if ref["table"] == table and other != table]
        con.execute("SAVEPOINT platplus_rebind")
        self._add_columns(con, plugin, concrete, report["missing"], request_id)
        self._write_binding(con, plugin_id, table, concrete, report["mapping"], "shared", request_id, actor, report["warnings"])
        self._mount(con, plugin, request_id, actor)
        provenance.install_audit(con, self.version, [row[0] for row in con.execute("SELECT name FROM platplus_table")
                                                     if self._exists(con, row[0])])
        new_bindings = self.bindings(con, plugin_id)
        target = Table(self, con, plugin, table, new_bindings, None)
        rows, conflicts, refused, renamed = [], [], [], {}
        reads = {(concrete, column) for column in report["mapping"].values()}
        writes = reads | {(concrete, "insert")}
        extra_reads, extra_writes = self.foreign_key_scope(con, writes)
        reads, writes = reads | extra_reads, writes | extra_writes
        operation = f"{plugin_id}:rebind"
        with provenance.attributed(con, request_id, operation, "rebind"):
            for raw in old_rows:
                key = {field: raw[field] for field in key_fields}
                key_value = key[key_fields[0]] if len(key_fields) == 1 else key
                text = key_text(key_value if len(key_fields) == 1 else [key[f] for f in key_fields])
                exists = target.get(key_value) is not None
                choice = resolutions.get(text, resolutions.get("*", "keep-target")) if exists else "insert"
                if exists:
                    conflicts.append({"key": text, "resolution": choice})
                outcome = {"key": text, "action": choice}
                con.execute("SAVEPOINT platplus_rebind_row")
                try:
                    with guarded(con, operation, reads, writes, entity_tables=self.labels(con),
                                 triggers=schema_ledger.trigger_registry(con)):
                        if choice == "insert":
                            target.insert(raw, defaults=False)
                        elif choice == "overwrite":
                            target.update(key_value, {k: v for k, v in raw.items() if k not in key_fields}, bump=False)
                        elif choice == "new-key":
                            if len(key_fields) != 1:
                                raise ValueError("多列主键不能换新键")
                            fresh = f"{raw[key_fields[0]]}-{uuid.uuid4().hex[:6]}" if apply else f"{raw[key_fields[0]]}-new"
                            target.insert({**raw, key_fields[0]: fresh}, defaults=False)
                            renamed[text] = fresh
                            outcome["newKey"] = fresh if apply else None
                    con.execute("RELEASE platplus_rebind_row")
                    outcome["ok"] = True
                except (sqlite3.IntegrityError, ValueError) as error:
                    con.execute("ROLLBACK TO platplus_rebind_row")
                    con.execute("RELEASE platplus_rebind_row")
                    outcome.update(ok=False, message=str(error))
                    refused.append({"key": text, "message": str(error)})
                rows.append(outcome)
        verdicts = self.run_checks(con, request_id)
        preview = {"plugin": plugin_id, "table": table, "from": old["table"], "to": concrete,
                   "rows": len(old_rows), "conflicts": conflicts, "refused": refused,
                   "references": references, "foreignKeys": foreign, "leases": locked,
                   "missingColumns": report["missing"], "warnings": report["warnings"],
                   "verdicts": [{k: v for k, v in item.items() if k != "key"} | {"key": item["key"]} for item in verdicts]}
        preview["hash"] = digest({k: v for k, v in preview.items() if k != "verdicts"} | {"to_rows": [
            {k: v for k, v in row.items() if k != "newKey"} for row in rows]})
        if not apply:
            con.execute("ROLLBACK TO platplus_rebind")
            con.execute("RELEASE platplus_rebind")
            return preview
        if locked:
            raise ConflictError(f"{len(locked)} 条记录正在编辑，保存或取消后再改绑")
        con.execute("RELEASE platplus_rebind")
        for old_key, new_key in renamed.items():
            for name, owner, owner_table in con.execute("SELECT name,owner_plugin,owner_table FROM platplus_reference").fetchall():
                if not self._exists(con, name):
                    continue
                if (owner, owner_table) == (plugin_id, table):
                    con.execute(f"UPDATE {quote(name)} SET owner_key=? WHERE owner_key=?", (new_key, old_key))
                con.execute(f"UPDATE {quote(name)} SET source_key=? WHERE source_plugin=? AND source_table=? AND source_key=?",
                            (new_key, plugin_id, table, old_key))
            for other, declaration in plugin.tables.items():
                for ref in declaration.get("references", []):
                    if ref["table"] == table and other != table and len(ref["fields"]) == 1:
                        handle = Table(self, con, plugin, other, new_bindings, None)
                        column = new_bindings[other]["mapping"][ref["fields"][0]]
                        with provenance.attributed(con, request_id, operation, "rebind"):
                            con.execute(f"UPDATE {quote(handle.binding['table'])} SET {quote(column)}=? WHERE {quote(column)}=?",
                                        (new_key, old_key))
        con.execute("UPDATE platplus_table SET status='retired' WHERE name=?", (old["table"],))
        self._readonly(con, request_id)
        con.execute("""INSERT INTO platplus_operation_log(request_id,operation,rule_id,entry,input_json,result_json,channel)
            VALUES (?,?,?,?,?,?,?)""", (request_id, operation, None, "rebind",
                                         dump({"table": table, "from": old["table"], "to": concrete, "resolutions": resolutions}),
                                         dump({k: preview[k] for k in ("rows", "conflicts", "refused")}), provenance.CHANNEL.get()))
        self._refresh(con, request_id)
        if apply:
            self.bump_registry(con)
        notices.from_verdicts(verdicts)
        return {**preview, "applied": rows, "requestId": request_id}

    def _readonly(self, con, request_id):
        """Tables a rebind moved away from stay, read-only, until the user deletes them."""
        compiled = []
        for (table,) in con.execute("SELECT name FROM platplus_table WHERE status='retired' ORDER BY name").fetchall():
            if not self._exists(con, table):
                continue
            for event in ("insert", "update", "delete"):
                compiled.append(self._trigger(f"pp_readonly__{slug(table)}__{event}", table, f"BEFORE {event.upper()}",
                                              "SELECT RAISE(ABORT,'改绑后旧表只读，确认后可删除');", reads=[], writes=[]))
        schema_ledger.install_triggers(con, READONLY, self.version, compiled, actor=HOST, request_id=request_id)

    def drop_retired(self, table, *, request_id=None):
        """Delete a table a rebind left behind, after the user confirmed."""
        request_id = request_id or f"drop:{table}:{uuid.uuid4().hex[:8]}"
        with self.transaction() as con:
            row = con.execute("SELECT status FROM platplus_table WHERE name=?", (table,)).fetchone()
            if row is None or row[0] != "retired":
                raise ValueError("只能删除改绑后留下的旧表")
            if con.execute("SELECT 1 FROM platplus_table_binding WHERE concrete=?", (table,)).fetchone():
                raise ConflictError("还有插件绑定这张表（含已卸载插件留下的绑定）")
            if self._exists(con, "platplus_binding_profile") and con.execute("""SELECT 1
                FROM platplus_binding_profile, json_each(bindings_json)
                WHERE json_extract(json_each.value,'$.table')=? LIMIT 1""", (table,)).fetchone():
                raise ConflictError("还有保存的绑定配置使用这张表")
            con.execute("DELETE FROM platplus_table WHERE name=?", (table,))
            self._readonly(con, request_id)
            self._refresh(con, request_id)  # removes its audit and reference triggers first
            leftover = [row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?", (table,))]
            if leftover:
                raise ConflictError("旧表上还有触发器：" + ", ".join(leftover))
            schema_ledger.apply_migration(con, HOST, self.version, f"drop:{table}:{request_id}", f"DROP TABLE {quote(table)};")
        return {"dropped": table}

    # ------------------------------------------------------------------ invariants
    def invariants(self):
        """Every plugin trigger belongs to an active binding of an installed plugin, and every binding has its triggers."""
        with closing(self.connect()) as con:
            installed = set(self.installed(con))
            expected = {}
            for plugin_id in installed:
                plugin = self.available.get(plugin_id)
                if plugin is None:
                    continue
                for item in self._compiled_rules(con, plugin):
                    if item["name"] in expected:
                        return {"duplicate": [item["name"]], "orphan": [], "missing": []}
                    expected[item["name"]] = plugin_id
            actual = {name: table for name, table in con.execute("SELECT name,tbl_name FROM sqlite_master WHERE type='trigger'")}
            ledger = {name: owner for name, owner in con.execute(
                "SELECT name,owner_plugin FROM platplus_schema_object WHERE type='trigger'")}
            platform = {provenance.AUDIT_OWNER, REFERENCES, READONLY, "platform.user-triggers"}
            orphan = sorted(name for name in actual if ledger.get(name) not in platform and name not in expected)
            missing = sorted(name for name in expected if name not in actual)
            wrong = sorted(name for name in expected if name in actual and ledger.get(name) != expected[name])
            return {"duplicate": [], "orphan": orphan, "missing": missing, "misattributed": wrong}


class Table:
    """One abstract table of one plugin as the pipeline sees it: abstract names in, abstract names out."""

    def __init__(self, host, con, plugin, name, bindings, context):
        self.host, self.con, self.plugin, self.name = host, con, plugin, name
        if name not in plugin.tables:
            raise ValueError(f"{plugin.id} 没有抽象表 {name}")
        if name not in bindings:
            raise ValueError(f"{plugin.id}:{name} 没有绑定的表")
        self.binding = bindings[name]
        self.declaration = plugin.tables[name]
        self.fields = plugin.fields(name)
        self.context = context

    def _column(self, field):
        if field not in self.binding["mapping"]:
            raise ValueError(f"{self.name} 没有字段 {field}")
        return quote(self.binding["mapping"][field])

    def _where_key(self, key):
        keys = self.declaration["key"]
        if len(keys) == 1:
            values = [key[keys[0]] if isinstance(key, dict) else key]
        else:
            if not isinstance(key, dict):
                raise ValueError("多列主键需要用对象给出")
            values = [key[field] for field in keys]
        return " AND ".join(f"{self._column(field)}=?" for field in keys), values

    def _source(self, raw):
        view = self.host.view_name(self.plugin.id, self.name)
        if not raw and "bindingId" not in self.binding and self.con.execute(
                "SELECT 1 FROM sqlite_master WHERE type='view' AND name=?", (view,)).fetchone():
            return quote(view), True
        return quote(self.binding["table"]), False

    def _select(self, viewed):
        if viewed:
            return "*"
        return ", ".join(f"{self._column(field)} AS {quote(field)}" for field in self.binding["mapping"])

    def get(self, key, *, raw=False):
        source, viewed = self._source(raw)
        where, values = self._where_key(key)
        if viewed:
            where = " AND ".join(f"{quote(field)}=?" for field in self.declaration["key"])
        row = self.con.execute(f"SELECT {self._select(viewed)} FROM {source} WHERE {where}", values).fetchone()
        return dict(row) if row else None

    def rows(self, where=None, params=(), *, order=None, limit=None, raw=False):
        """Rows in abstract names; `where`/`order` are SQL with {field} placeholders of this table."""
        source, viewed = self._source(raw)
        sql = f"SELECT {self._select(viewed)} FROM {source}"
        bindings = {self.name: {"table": self.binding["table"], "mapping": (
            {field: field for field in self.binding["mapping"]} if viewed else self.binding["mapping"])}}
        if where:
            sql += " WHERE " + self.plugin.expand(where, self.name, "rows", bindings)
        if order:
            sql += " ORDER BY " + self.plugin.expand(order, self.name, "rows", bindings)
        if limit:
            sql += f" LIMIT {int(limit)}"
        return [dict(row) for row in self.con.execute(sql, params)]

    def _stamp(self, values, current=None):
        version = self.declaration.get("version")
        if not version:
            return values
        field = version["field"]
        if version["kind"] == "counter":
            values[field] = int((current or {}).get(field) or 0) + 1
            return values
        stamp = self.host.now().isoformat(timespec="milliseconds")
        previous = (current or {}).get(field)
        if previous and stamp <= previous:
            stamp = (datetime.fromisoformat(previous) + timedelta(milliseconds=1)).isoformat(timespec="milliseconds")
        values[field] = stamp
        return values

    def _touch(self, key, op):
        if self.context is not None:
            keys = self.declaration["key"]
            text = key_text(key[keys[0]] if len(keys) == 1 else [key[field] for field in keys])
            self.context.touched.append((self.name, text, op))

    def insert(self, values, *, defaults=True):
        values = dict(values)
        unknown = set(values) - set(self.binding["mapping"])
        if unknown:
            raise ValueError(f"{self.name} 没有字段 {', '.join(sorted(unknown))}")
        if defaults:
            for field, declaration in self.fields.items():
                if field not in values and declaration.get("default") is not None:
                    values[field] = declaration["default"]
            if self.declaration.get("version") and self.declaration["version"]["field"] not in values:
                self._stamp(values)
        for field in self.declaration["key"]:
            if values.get(field) is None:
                raise ValueError(f"{self.name} 新增时需要主键 {field}")
        columns = list(values)
        self.con.execute(f"INSERT INTO {quote(self.binding['table'])} ({', '.join(self._column(f) for f in columns)}) "
                         f"VALUES ({', '.join('?' for _ in columns)})", [values[f] for f in columns])
        self._touch(values, "insert")
        return values

    def update(self, key, values, *, bump=True):
        values = dict(values)
        if set(values) & set(self.declaration["key"]):
            raise ValueError("不能修改主键")
        current = self.get(key, raw=True)
        if current is None:
            raise NotFound(f"{self.name} 没有 {key}")
        if bump:
            self._stamp(values, current)
        if values:
            where, params = self._where_key(key)
            self.con.execute(f"UPDATE {quote(self.binding['table'])} SET {', '.join(f'{self._column(f)}=?' for f in values)} WHERE {where}",
                             [*values.values(), *params])
        self._touch(current, "update")
        return {**current, **values}

    def delete(self, key):
        where, params = self._where_key(key)
        if not self.con.execute(f"DELETE FROM {quote(self.binding['table'])} WHERE {where}", params).rowcount:
            return False
        self._touch(dict(zip(self.declaration["key"], params)), "delete")
        return True


class Context:
    """What a plugin function receives: this, args, its own tables, and nothing else."""

    def __init__(self, host, con, plugin, function, bindings, this, args, request_id, depth, binding_id=None):
        self._host, self._con, self.plugin = host, con, plugin
        self.function = function
        self._bindings = bindings
        self.this = this
        self.args = args
        self.request_id = request_id
        self.now = host.now()
        self.touched = []
        self.guard = None
        self._depth = depth
        self._binding_id = binding_id
        self._source_request = None
        self._steps = 0

    def table(self, name):
        return Table(self._host, self._con, self.plugin, name, self._bindings, self)

    def request_source(self, scope, *, purpose):
        if not self.plugin.functions[self.function].get("requestsSources"):
            raise AccessDenied(f"{self.function} 未声明可申请额外来源")
        if self._source_request is not None:
            raise ValueError("一个函数调用只能提交一项来源申请")
        self._host._check_access_scope(self.plugin, "source", scope)
        request_id = "source:" + digest([self.plugin.id, self.function, self.request_id])
        self._source_request = (dict(scope), purpose, request_id)
        return {"requestId": request_id, "state": "pending"}

    def builtin_queries(self):
        provider = self._host.builtin_queries.get(self.plugin.id)
        return provider(self._con) if provider else {}

    def query(self, sql, *, module=None, builtin=False):
        """Run bounded SQL under an approved read scope and, when named, a saved module scope."""
        from contextlib import nullcontext
        from access_guard import saved_query
        import modules
        from workbench_plugins import query_rows

        self._require_saved_queries()
        defaults = self.builtin_queries()
        default = defaults.get(module, {}) if builtin else {}
        if module and default.get("sql") == sql:
            self.restore_builtin_query(module, default["label"], sql)
        with modules.scope(self._con, self.plugin.id, module, sql) if module else nullcontext() as registration:
            scope = plugin_access.query_scope(self._con, sql)
            if (not any(item["sql"] == sql for item in defaults.values())
                    and not plugin_access.query_approved(self._con, self.plugin, digest(self.plugin.manifest), scope)):
                raise modules.ModuleScopeError("查询需要批准后才能运行，请在指标栏提交范围")
            measured = set(map(tuple, scope["reads"]))
            reads = registration["reads"] & measured if registration else measured
            with saved_query(self._con, reads=reads, module=module or self.function):
                # The same SQL may be registered in two modules with different scopes.
                return query_rows(self._con, f"/* query:{uuid.uuid4().hex} */ {sql}", limit=2)

    def restore_builtin_query(self, module, label, sql):
        import modules
        self._require_saved_queries()
        if self.builtin_queries().get(module, {}).get("sql") != sql:
            raise AccessDenied("仅能恢复宿主提供的内置查询")
        current = modules.entry(self._con, self.plugin.id, "query", module)
        if current is None or current["sqlHash"] != modules.sha(sql) or current["status"] != "active":
            scope = plugin_access.query_scope(self._con, sql)
            modules.register(self._con, self.plugin.id, "query", module,
                label=label, sql=sql, reads=set(map(tuple, scope["reads"])),
                origin={"kind": "plugin", "id": self.plugin.id})

    def query_scope(self, sql):
        """Show the requested scope without reading rows."""
        self._require_saved_queries()
        scope = plugin_access.query_scope(self._con, sql)
        builtin = any(item["sql"] == sql for item in self.builtin_queries().values())
        return scope, builtin or plugin_access.query_approved(self._con, self.plugin, digest(self.plugin.manifest), scope)

    def register_query(self, name, label, sql):
        import modules
        self._require_saved_queries()
        scope, approved = self.query_scope(sql)
        if not approved:
            raise AccessDenied("查询尚未获批，请先预览并申请读取范围")
        modules.register(self._con, self.plugin.id, "query", name, label=label, sql=sql,
                         reads=set(map(tuple, scope["reads"])), origin=modules.caller_origin(), request_id=self.request_id)

    def relabel_query(self, name, label):
        import modules
        self._require_saved_queries()
        current = modules.entry(self._con, self.plugin.id, "query", name)
        if current and current["status"] == "active" and current["label"] != label:
            modules.register(self._con, self.plugin.id, "query", name, sql=current["sql"], label=label,
                             reads=current["reads"], origin=current["origin"], request_id=current["requestId"])

    def remove_query(self, name):
        import modules
        self._require_saved_queries()
        modules.unregister(self._con, self.plugin.id, "query", name, request_id=self.request_id)

    def registered_queries(self):
        import modules
        self._require_saved_queries()
        return modules.entries(self._con, plugin_id=self.plugin.id, kind="query")

    def _require_saved_queries(self):
        if not self.plugin.functions[self.function].get("savedQueries"):
            raise AccessDenied(f"{self.function} 未声明 savedQueries")
        if "query.read" not in self.plugin.manifest.get("capabilities", ()):
            raise AccessDenied(f"{self.plugin.id} 未声明 query.read")

    def sql(self, text, params=()):
        """A read over this plugin's tables, written with {table} and {table.field} placeholders."""
        if not re.match(r"^\s*(SELECT|WITH)\b", text, re.IGNORECASE):
            raise ValueError("插件 SQL 只能读取；写入请用 table() 的 insert、update、delete")
        sql = self.plugin.expand(text, None, self.function, self._bindings)
        return [dict(row) for row in self._con.execute(sql, params)]

    def call(self, function, this=None, args=None):
        """Run another function of this plugin as a step: its scope, records and chained calls apply."""
        if function not in self.plugin.functions[self.function].get("calls", []):
            raise ValueError(f"{self.function} 没有声明会调用 {function}")
        self._steps += 1
        guard = self._con._guard
        self._con._guard = None
        sqlite3.Connection.set_authorizer(self._con, None)
        try:
            return self._host.invoke(self._con, self.plugin, function, this, args or {},
                                     f"{self.request_id}>{function}#{self._steps}"[:150], entry="step",
                                     depth=self._depth + 1, binding_id=self._binding_id)
        finally:
            self._con._guard = guard
            sqlite3.Connection.set_authorizer(self._con, guard)

    def notice(self, level, message, target=None):
        notices.report(self.plugin.id, level, message, target=target)

    @staticmethod
    def new_id(prefix):
        return f"{prefix}-{uuid.uuid4().hex[:12]}"
