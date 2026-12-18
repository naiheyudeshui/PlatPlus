"""Scoped access to per-pane concrete data sources for the two v2 table tools."""

from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))

from access_guard import AccessDenied
from leases import HOLDER, holder
from plugin_access import view_scope
from workbench import Workbench
from workbench_plugins import ConflictError


GRID = "study.table-grid"
PRINT = "official.table-print"
TASKS = "pp_study_tasks__tasks"


class ViewScopeTests(unittest.TestCase):
    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.addCleanup(self.con.close)
        self.con.execute("CREATE TABLE tasks(title TEXT)")
        self.con.execute("CREATE VIEW titles AS SELECT title AS value FROM tasks")

    def test_count_only_view_keeps_the_underlying_table_dependency(self):
        self.con.execute("CREATE VIEW totals AS SELECT COUNT(*) AS value FROM tasks")
        reads = view_scope(self.con, "totals", ["value"])
        self.assertIn(("tasks", ""), reads)
        self.assertIn(("totals", "value"), reads)

    def test_only_a_known_main_object_with_an_empty_column_can_omit_the_database(self):
        # Replay SQLite 3.45's row-count callback even on newer SQLite builds.
        class CountConnection(sqlite3.Connection):
            reported_read = ("tasks", "", None)

            def set_authorizer(self, callback):
                def report(action, table, column, database, origin):
                    if action == sqlite3.SQLITE_READ and table == "tasks" and column == "":
                        table, column, database = self.reported_read
                    return callback(action, table, column, database, origin)
                super().set_authorizer(report if callback else None)

        con = sqlite3.connect(":memory:", factory=CountConnection)
        self.addCleanup(con.close)
        self.con.backup(con)
        reads = view_scope(con, "titles", ["value"])
        self.assertIn(("tasks", ""), reads)
        self.assertIn(("tasks", "title"), reads)
        for read in [("tasks", "title", None), ("unknown", "", None),
                     ("tasks", "", "temp"), ("tasks", "", "other")]:
            with self.subTest(read=read), self.assertRaises(AccessDenied):
                con.reported_read = read
                view_scope(con, "titles", ["value"])

    def test_a_temporary_source_cannot_mask_the_main_view(self):
        self.con.execute("CREATE TEMP VIEW Titles AS SELECT 1 AS value")
        with self.assertRaises(AccessDenied):
            view_scope(self.con, "titles", ["value"])

    def test_counting_a_platform_table_is_still_denied(self):
        self.con.execute("CREATE TABLE platplus_internal(id INTEGER)")
        self.con.execute("CREATE VIEW internal AS SELECT COUNT(*) AS value FROM platplus_internal")
        with self.assertRaisesRegex(AccessDenied, "platplus_internal"):
            view_scope(self.con, "internal", ["value"])


class TableScope(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = Workbench(ROOT, self.directory)

    def request(self, plugin, capability, table, columns, request_id):
        return self.app.write("/api/v2/access/request", {"plugin": plugin, "capability": capability,
                              "table": table, "columns": columns, "requestId": request_id,
                              "purpose": "测试本地数据权限"})

    def decide(self, request_id, state="approved"):
        return self.app.write("/api/v2/access/decide", {"requestId": request_id, "state": state})

    def bind(self, plugin, pane, table):
        args = {"pluginId": plugin, "instanceId": pane, "inputId": "rows"}
        result = self.app.write("/api/bindings", {**args, "source": table, "apply": True, "expectedRevision": 0})
        return {**args, "bindingRevision": result["revision"]}

    def test_scope_is_concrete_and_legacy_binding_route_cannot_expand_it(self):
        with self.app.host.transaction() as con:
            con.execute("CREATE TABLE scope_sample (id TEXT PRIMARY KEY, title TEXT, internal TEXT)")
            con.execute("INSERT INTO scope_sample VALUES ('1','公开','内部')")
        self.assertNotIn("scope_sample", [item["name"] for item in
                         self.app.read("/api/v2/service/records.read", {"plugin": GRID})["objects"]])
        with self.assertRaises(AccessDenied):
            self.bind(GRID, "grid", "scope_sample")
        self.assertEqual(self.request(GRID, "records.read", "scope_sample", ["id", "title"], "read")["state"],
                         "pending")
        with self.assertRaises(AccessDenied):
            self.bind(GRID, "grid", "scope_sample")
        self.assertEqual(self.decide("read")["result"]["objects"], {"scope_sample": ["id", "title"]})
        binding = self.bind(GRID, "grid", "scope_sample")
        page = self.app.write("/api/bindings/records", binding)
        self.assertEqual(page["items"], [{"id": "1", "title": "公开"}])
        self.assertEqual(page["writable"], [])
        self.assertFalse(page["deletable"])
        update = {**binding, "op": "update", "key": {"id": "1"}, "requestId": "edit"}
        with self.assertRaises(AccessDenied):
            self.app.write("/api/bindings/records", {**update, "values": {"title": "未授权"}})
        self.request(GRID, "records.update", "scope_sample", ["title"], "write")
        self.decide("write")
        with self.assertRaisesRegex(ValueError, "通用写入授权"):
            self.app.write("/api/bindings/records", {**update, "values": {"internal": "越界"}})
        self.app.write("/api/bindings/records", {**update, "values": {"title": "已授权"}})
        with self.assertRaisesRegex(ValueError, "宿主能力"):
            self.request(PRINT, "records.update", "scope_sample", ["title"], "print-write")
        self.decide("read", "revoked")
        with self.assertRaises(AccessDenied):
            self.app.write("/api/bindings/records", binding)
        self.app = Workbench(ROOT, self.directory)
        with self.assertRaises(AccessDenied):
            self.app.write("/api/bindings/records", binding)
        old = self.app.read("/api/bindings", {"pluginId": GRID, "instanceId": "grid"})
        self.assertEqual(old["bound"]["rows"]["source"], "scope_sample")

    def test_bootstrap_snapshot_does_not_grant_a_future_column(self):
        with self.app.host.transaction() as con:
            con.execute(f'ALTER TABLE "{TASKS}" ADD COLUMN added_later TEXT')
        first = self.bind(GRID, "first", TASKS)
        second = self.bind(GRID, "second", "pp_study_tasks__tags")
        self.assertNotIn("added_later", self.app.write("/api/bindings/records", first)["columns"])
        self.assertEqual(self.app.write("/api/bindings/records", second)["source"], "pp_study_tasks__tags")
        token = HOLDER.set(holder(GRID, "second"))
        try:
            with self.assertRaises(AccessDenied):
                self.app.write("/api/bindings/records", first)
            with self.assertRaises(AccessDenied):
                self.request(GRID, "records.read", TASKS, ["added_later"], "column")
        finally:
            HOLDER.reset(token)
        self.request(GRID, "records.read", TASKS, ["added_later"], "column")
        self.decide("column")
        self.assertIn("added_later", self.app.write("/api/bindings/records", first)["columns"])
        self.assertNotIn("added_later", self.app.write("/api/bindings/records", first)["writable"])
        with self.assertRaises(ConflictError):
            self.app.write("/api/bindings/records", {**first, "bindingRevision": 0})

    def test_view_is_scoped_to_the_dependencies_approved_at_the_time(self):
        with self.app.host.transaction() as con:
            con.execute("CREATE VIEW scope_view AS SELECT title AS value FROM pp_study_tasks__tasks")
        self.request(PRINT, "records.read", "scope_view", ["value"], "view")
        self.assertIn(["pp_study_tasks__tasks", "title"], self.decide("view")["result"]["viewReads"]["scope_view"])
        binding = self.bind(PRINT, "print", "scope_view")
        self.assertEqual(self.app.write("/api/bindings/records", binding)["columns"], ["value"])
        with self.app.host.transaction() as con:
            con.execute("DROP VIEW scope_view")
            con.execute("CREATE VIEW scope_view AS SELECT note AS value FROM pp_study_tasks__tasks")
        with self.assertRaisesRegex(AccessDenied, "读取范围已变化"):
            self.app.write("/api/bindings/records", binding)


if __name__ == "__main__":
    unittest.main()
