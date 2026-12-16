"""study.metrics under its declarations: user metric SQL is read-only and every save is recorded."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
from workbench import PLUGINS, Workbench
from workbench_plugins import ConflictError

TASKS, NODES, TAGS = "pp_study_tasks__tasks", "pp_study_mindmap__nodes", "pp_study_tasks__tags"


class Metrics(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name), seed=True)
        with closing(self.app.connect()) as con:
            self.settings = self.app.host.bindings(con, "study.metrics")["settings"]["table"]

    def sql(self, statement, *args):
        with closing(sqlite3.connect(self.app.database)) as con:
            return con.execute(statement, args).fetchall()

    def test_system_metrics_are_read_under_saved_queries(self):
        definitions = self.app.read("/api/metric-definitions", {})["definitions"]
        self.assertEqual([item["id"] for item in definitions], ["active_cards", "due_cards", "review_today", "study_nodes"])
        values = self.app.read("/api/metrics", {})
        self.assertEqual(values["study_nodes"], self.sql(
            f"SELECT COUNT(*) FROM {NODES} WHERE item_type<>'card' AND status='active'")[0][0])
        self.assertNotIn("errors", values)
        self.assertEqual(self.app.read("/api/dashboard", {})["enabled_metrics"],
                         ["due_cards", "active_cards", "study_nodes", "review_today"])

    def test_metric_sql_reads_only_because_the_read_declares_saved_queries(self):
        from access_guard import AccessDenied
        spec = self.app.host.available["study.metrics"].functions["metrics.read"]
        spec["savedQueries"] = False
        self.addCleanup(spec.__setitem__, "savedQueries", True)
        with self.assertRaisesRegex(AccessDenied, "savedQueries"):
            self.app.read("/api/metrics", {})

    def test_preview_accepts_one_number_and_refuses_everything_else(self):
        sql = f"SELECT COUNT(*) FROM {TASKS};"
        self.approve(sql, "preview")
        self.assertEqual(self.app.write("/api/metric/preview", {"sql": sql})["value"], 1)
        for sql, message in (("SELECT 1, 2", "一列"), ("SELECT 'x'", "数值"),
                             ("SELECT 1 UNION ALL SELECT 2", "一行"), (f"DELETE FROM {TASKS}", "")):
            with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, message):
                self.app.write("/api/metric/preview", {"sql": sql})
        self.assertEqual(self.sql(f"SELECT COUNT(*) FROM {TASKS}")[0][0], 1)

    def test_custom_and_builtin_changes_are_recorded_writes(self):
        board = self.app.read("/api/dashboard", {})
        custom = {"id": "tasks_all", "label": "全部任务", "sql": f"SELECT COUNT(*) FROM {TASKS}",
                  "format": "number", "enabled": True}
        self.approve(custom["sql"], "tasks-all")
        saved = self.app.write("/api/dashboard", {**{key: board[key] for key in board if key != "schema"},
                                                  "custom_metrics": [custom]})
        self.assertEqual(saved["custom_metrics"], [custom])
        self.assertEqual(self.app.read("/api/metrics", {})["custom_tasks_all"], 1)
        renamed = self.app.write("/api/metric-definition", {"id": "due_cards", "label": "到期", "sql": "SELECT 7", "format": "number"})
        self.assertEqual((renamed["definition"]["label"], renamed["definition"]["system"]), ("到期", True))
        self.assertEqual(self.app.read("/api/metrics", {})["due_cards"], 7)
        reset = self.app.write("/api/metric-definition/delete", {"id": "due_cards"})
        self.assertTrue(reset["reset"])
        self.assertNotIn("due_cards", reset["dashboard"]["enabled_metrics"])
        # The system definition reads the review schedule wherever review's tables are bound.
        self.assertIn('"pp_study_review__schedule"', next(item for item in reset["definitions"] if item["id"] == "due_cards")["sql"])
        logged = [row[0] for row in self.sql("""SELECT operation FROM platplus_operation_log
            WHERE operation LIKE 'study.metrics:metrics.%' ORDER BY rowid""")]
        self.assertEqual(logged, ["study.metrics:metrics.saveDashboard", "study.metrics:metrics.saveDefinition",
                                  "study.metrics:metrics.deleteDefinition"])
        changes = self.sql("SELECT COUNT(*) FROM platplus_cell_change WHERE table_name=? AND request_id IS NOT NULL",
                           self.settings)
        self.assertGreater(changes[0][0], 0)

    def test_a_failing_stored_metric_reports_its_error(self):
        sql = f"SELECT COUNT(*) FROM {TASKS}"
        self.approve(sql, "broken")
        self.app.write("/api/metric-definition", {"id": "broken", "label": "坏指标", "sql": sql})
        board = self.app.read("/api/dashboard", {})
        self.app.write("/api/dashboard", {"enabled_metrics": [*board["enabled_metrics"], "broken"]})
        with closing(sqlite3.connect(self.app.database)) as con, con:
            con.execute(f"""UPDATE "{self.settings}" SET value=replace(value,'FROM pp_study_tasks__tasks','FROM missing_table')
                           WHERE key='workbench.metric_definitions.v1'""")
        values = self.app.read("/api/metrics", {})
        self.assertEqual(values["broken"], "—")
        # Changed outside the panel: the registry no longer vouches for this SQL (ADR 0013).
        self.assertIn("不一致", values["errors"]["broken"])
        self.app.sync_registry()
        self.assertIn("missing_table", self.app.read("/api/metrics", {})["errors"]["broken"])

    def test_invalid_settings_are_refused_before_anything_is_written(self):
        with self.assertRaisesRegex(ValueError, "未知指标"):
            self.app.write("/api/dashboard", {"enabled_metrics": ["nope"]})
        with self.assertRaisesRegex(ValueError, "不支持的字段"):
            self.app.write("/api/dashboard", {"extra": 1})
        self.assertEqual(self.sql(f'SELECT COUNT(*) FROM "{self.settings}"')[0][0], 0)

    def request(self, sql, request_id):
        return self.app.write("/api/metric/access/request", {"sql": sql, "requestId": request_id})

    def approve(self, sql, request_id):
        request = self.request(sql, request_id)
        if request["state"] == "pending":
            self.app.write("/api/v2/access/decide", {"requestId": request["requestId"], "state": "approved"})

    def test_query_approval_limits_preview_save_and_run(self):
        sql = (f"SELECT COUNT(*) FROM {TASKS} t JOIN {NODES} n ON t.id=n.id "
               "WHERE n.status='active'")
        preview = self.app.write("/api/metric/preview", {"sql": sql})
        self.assertTrue(preview["approvalRequired"])
        self.assertNotIn("value", preview)
        self.assertCountEqual(preview["reads"], [f"{TASKS}.id", f"{NODES}.id", f"{NODES}.status"])
        data = {"id": "linked", "label": "关联", "sql": sql}
        with self.assertRaisesRegex(ValueError, "批准"):
            self.app.write("/api/metric-definition", data)
        self.approve(sql, "linked")
        self.assertIn("value", self.app.write("/api/metric/preview", {"sql": sql}))
        self.app.write("/api/metric-definition", data)
        board = self.app.read("/api/dashboard", {})
        self.app.write("/api/dashboard", {"enabled_metrics": [*board["enabled_metrics"], "linked"]})
        values = self.app.read("/api/metrics", {})
        self.assertIsInstance(values["linked"], int)
        other_sql = sql + " AND t.due_at IS NULL"
        self.assertTrue(self.app.write("/api/metric/preview", {"sql": other_sql})["approvalRequired"])
        self.app.write("/api/v2/access/decide", {"requestId": "linked", "state": "revoked"})
        values = self.app.read("/api/metrics", {})
        self.assertEqual(values["linked"], "—")
        self.assertIn("批准", values["errors"]["linked"])
        self.assertIsInstance(values["study_nodes"], int)

    def test_view_change_between_request_and_approval_is_refused(self):
        with self.app.host.transaction() as con:
            con.execute(f"CREATE VIEW metric_view AS SELECT id FROM {TASKS} WHERE status='needs_action'")
        query = "SELECT COUNT(*) FROM metric_view"
        request = self.request(query, "view")
        self.assertTrue(request["scope"]["reads"])
        with self.app.host.transaction() as con:
            con.execute("DROP VIEW metric_view")
            con.execute(f"CREATE VIEW metric_view AS SELECT id FROM {TASKS} WHERE due_at IS NULL")
        with self.assertRaisesRegex(ConflictError, "范围已变化"):
            self.app.write("/api/v2/access/decide", {"requestId": "view", "state": "approved"})
        with self.assertRaisesRegex(ValueError, "不能读取对象"):
            self.app.write("/api/metric/preview", {"sql": "SELECT COUNT(*) FROM platplus_operation_log"})

    def test_existing_settings_and_registered_scope_survive_upgrade_and_revocation(self):
        import modules
        from metric_queries import wrapped

        sql = f"SELECT COUNT(*) FROM {TASKS}"
        with tempfile.TemporaryDirectory() as directory:
            previous = Workbench(ROOT, directory, plugins=[path for path in PLUGINS if path != "plugins/official/metrics"])
            with previous.host.transaction() as con:
                con.execute("CREATE TABLE study_metric_setting(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
                con.executemany("INSERT INTO study_metric_setting VALUES (?,?)", [
                    ("workbench.metric_definitions.v1", json.dumps([
                        {"id": "saved", "label": "升级前指标", "sql": sql},
                    ])),
                    ("workbench.dashboard.v1", json.dumps({"enabled_metrics": ["saved"]})),
                ])
                modules.register(con, "study.metrics", "query", "metric.saved", label="升级前指标", sql=wrapped(sql),
                                 reads={(TASKS, "")}, origin={"kind": "user", "id": None})
            upgraded = Workbench(ROOT, directory)
            with closing(upgraded.connect()) as con:
                self.assertEqual(upgraded.host.bindings(con, "study.metrics")["settings"]["table"], "study_metric_setting")
            self.assertEqual(upgraded.read("/api/metrics", {})["saved"], 0)
            grants = upgraded.read("/api/v2/access", {"plugin": "study.metrics"})["requests"]
            self.assertEqual(len(grants), 1)
            upgraded.write("/api/v2/access/decide", {"requestId": grants[0]["requestId"], "state": "revoked"})
            reopened = Workbench(ROOT, directory)
            self.assertEqual(reopened.read("/api/metrics", {})["saved"], "—")
            self.assertEqual(reopened.read("/api/dashboard", {})["enabled_metrics"], ["saved"])


if __name__ == "__main__":
    unittest.main()
