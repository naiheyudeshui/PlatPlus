"""Run-time modules (ADR 0013): saved queries run in their recorded scope; users and agents add triggers."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
from workbench import Workbench, PLUGINS
from provenance import CHANNEL
import modules

TASKS, NODES, REVIEW_LOG = "pp_study_tasks__tasks", "pp_study_mindmap__nodes", "pp_study_review__log"
TRIGGER = f"""CREATE TRIGGER note_due AFTER UPDATE OF due_at ON {TASKS}
WHEN NEW.due_at IS NOT NULL BEGIN
  UPDATE {TASKS} SET note = 'due ' || NEW.due_at WHERE id = NEW.id;
END"""


class Modules(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name), seed=True)

    def sql(self, statement, *args):
        with closing(sqlite3.connect(self.app.database)) as con, con:
            return con.execute(statement, args).fetchall()

    def registry(self, plugin):
        found = self.app.read("/api/modules", {"plugin": plugin})["plugins"]
        return found[0]["modules"] if found else {}

    def approve_metric(self, sql, request_id):
        self.app.write("/api/metric/access/request", {"sql": sql, "requestId": request_id})
        self.app.write("/api/v2/access/decide", {"requestId": request_id, "state": "approved"})

    def test_system_metrics_are_plugin_modules_with_measured_reads(self):
        metrics = self.registry("study.metrics")
        self.assertEqual(metrics["query:metric.active_cards"]["origin"], {"kind": "plugin", "id": "study.metrics"})
        # System metrics read the tables review and the mind map are bound to.
        self.assertIn(f"{NODES}.item_type", metrics["query:metric.active_cards"]["reads"])
        self.assertIn(f"{NODES}.status", metrics["query:metric.active_cards"]["reads"])
        self.assertIn(f"{REVIEW_LOG}.reviewed_at", metrics["query:metric.review_today"]["reads"])

    def test_a_saved_metric_records_its_author_and_runs_only_inside_its_reads(self):
        sql = f"SELECT COUNT(*) FROM {TASKS} WHERE status='needs_action'"
        self.approve_metric(sql, "open-tasks")
        token = CHANNEL.set("page")
        try:
            self.app.write("/api/metric-definition", {"id": "open_tasks", "label": "未完成", "sql": sql})
        finally:
            CHANNEL.reset(token)
        item = self.registry("study.metrics")["query:metric.open_tasks"]
        self.assertEqual(item["origin"]["kind"], "user")
        self.assertEqual(item["reads"], [f"{TASKS}.status"])
        request = self.sql("""SELECT request_id FROM platplus_operation_log
            WHERE operation='study.metrics:metrics.saveDefinition'""")[0][0]
        self.assertEqual(item["requestId"], request)
        board = self.app.read("/api/dashboard", {})
        self.app.write("/api/dashboard", {"enabled_metrics": [*board["enabled_metrics"], "open_tasks"]})
        self.assertEqual(self.app.read("/api/metrics", {})["open_tasks"], 1)
        # Narrow the recorded scope: the same SQL is now refused by the guard.
        self.sql(f"UPDATE platplus_module SET reads_json='[[\"{TASKS}\",\"title\"]]' WHERE name='metric.open_tasks'")
        values = self.app.read("/api/metrics", {})
        self.assertEqual(values["open_tasks"], "—")
        self.assertIn("登记的读取范围", values["errors"]["open_tasks"])

    def test_sql_changed_outside_the_registry_is_not_run(self):
        sql = f"SELECT COUNT(*) FROM {TASKS}"
        self.approve_metric(sql, "all-tasks")
        self.app.write("/api/metric-definition", {"id": "tasks", "label": "任务", "sql": sql})
        board = self.app.read("/api/dashboard", {})
        self.app.write("/api/dashboard", {"enabled_metrics": [*board["enabled_metrics"], "tasks"]})
        self.sql(f"""UPDATE pp_study_metrics__settings SET value=replace(value,'COUNT(*) FROM {TASKS}','MAX(title) FROM {TASKS}')
                    WHERE key='workbench.metric_definitions.v1'""")
        self.assertIn("不一致", self.app.read("/api/metrics", {})["errors"]["tasks"])
        self.assertEqual(self.app.write("/api/metric/preview", {"sql": f"SELECT COUNT(*) FROM {TASKS} WHERE due_at IS NULL"})["reads"],
                         [f"{TASKS}.due_at"])

    def test_deleting_a_metric_keeps_its_module_as_deleted(self):
        self.app.write("/api/metric-definition", {"id": "gone", "label": "临时", "sql": "SELECT 1"})
        self.app.write("/api/metric-definition/delete", {"id": "gone"})
        self.assertNotIn("query:metric.gone", self.registry("study.metrics"))
        deleted = self.app.read("/api/modules", {"plugin": "study.metrics", "deleted": "1"})["plugins"][0]["modules"]
        self.assertEqual(deleted["query:metric.gone"]["status"], "deleted")

    def test_compiled_and_audit_triggers_are_listed_with_their_origin(self):
        triggers = self.registry("official.sqlite-triggers")
        audit = triggers[f"trigger:platplus_audit__{TASKS}__update"]
        self.assertEqual(audit["origin"], {"kind": "platform", "id": "platform.audit"})
        compiled = [item for item in triggers.values() if item["origin"]["kind"] == "plugin"]
        # A plugin can compile data triggers from guards, reactions and structural declarations.
        manifests = [json.loads((ROOT / folder / "plugin.json").read_bytes()) for folder in PLUGINS]
        self.assertEqual({item["origin"]["id"] for item in compiled},
                         {manifest["id"] for manifest in manifests if manifest.get("tables")
                          and manifest["id"] != "study.metrics"})

    def test_an_agent_adds_a_trigger_that_is_measured_guarded_and_attributed(self):
        preview = self.app.write("/api/triggers/preview", {"sql": TRIGGER})
        self.assertEqual((preview["name"], preview["table"], preview["event"]), ("note_due", TASKS, "UPDATE"))
        self.assertEqual(preview["writes"], [f"{TASKS}.note"])
        self.assertIn("study.tasks:tasks", [entity for owner in preview["owners"] for entity in owner["entities"]])
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.app.write("/api/triggers/create", {"sql": TRIGGER, "scopeHash": "0" * 64})
        created = self.app.write("/api/triggers/create", {"sql": TRIGGER, "scopeHash": preview["scopeHash"], "requestId": "agent-trigger-1"})
        self.assertEqual(created["name"], "note_due")
        listed = next(item for item in self.app.read("/api/triggers", {})["triggers"] if item["name"] == "note_due")
        self.assertEqual((listed["kind"], listed["origin"]["kind"], listed["removable"]), ("user", "agent", True))
        actor = self.sql("SELECT actor,request_id FROM platplus_schema_change WHERE object='note_due'")
        self.assertEqual(actor, [("agent", "agent-trigger-1")])
        # A task edit fires it under the task operation's guard; the change it makes names it.
        task = self.sql(f"SELECT id,updated_at FROM {TASKS} LIMIT 1")[0]
        self.app.write("/api/v2/call", {"plugin": "study.tasks", "function": "task.update", "this": task[0], "requestId": "edit-due",
                                        "expected": task[1], "args": {"values": {"due_at": "2026-12-20"}}})
        self.assertEqual(self.sql(f"SELECT note FROM {TASKS} WHERE id=?", task[0])[0][0], "due 2026-12-20")
        made = self.sql(f"""SELECT request_id,trigger_name FROM platplus_cell_change
                           WHERE table_name='{TASKS}' AND column_name='note'""")
        self.assertEqual(made, [("edit-due", "note_due")])
        self.assertEqual(self.sql("SELECT COUNT(*) FROM platplus_trigger_frame")[0][0], 0)
        cell = self.app.read("/api/provenance/cell", {"entity": "study.tasks:tasks", "key": task[0], "field": "note"})
        self.assertEqual(cell["history"][0]["trigger"], {"name": "note_due", "origin": {"kind": "agent", "id": None}})
        self.assertIn("note_due", [item["operation"] for item in cell["writers"] if item["kind"] == "trigger"])
        self.app.write("/api/triggers/delete", {"name": "note_due"})
        self.assertFalse(self.sql("SELECT 1 FROM sqlite_master WHERE name='note_due'"))

    def test_compiled_trigger_changes_name_their_trigger(self):
        self.app.write("/api/v2/call", {"plugin": "study.tasks", "function": "task.create", "requestId": "planned",
                                        "args": {"values": {"title": "计划", "start_at": "2026-12-20T09:00", "duration_min": 30}}})
        names = {row[0] for row in self.sql("SELECT trigger_name FROM platplus_cell_change WHERE request_id='planned'")}
        self.assertIn(None, names)  # the insert itself is the operation's

    def test_trigger_rules(self):
        cases = {
            f"CREATE TRIGGER pp_mine AFTER INSERT ON {TASKS} BEGIN SELECT 1; END": "留给平台",
            "CREATE TRIGGER t1 AFTER INSERT ON platplus_operation_log BEGIN SELECT 1; END": "业务表",
            f"CREATE TRIGGER t2 AFTER INSERT ON {TASKS} BEGIN DELETE FROM platplus_cell_change; END": "不能写入",
            f"CREATE TRIGGER t3 BEFORE DELETE ON {TASKS} BEGIN SELECT RAISE(IGNORE); END": "RAISE",
            f"CREATE TEMP TRIGGER t4 AFTER INSERT ON {TASKS} BEGIN SELECT 1; END": "CREATE TRIGGER",
            f"DROP TABLE {TASKS}": "CREATE TRIGGER",
        }
        for sql, message in cases.items():
            with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, message):
                self.app.write("/api/triggers/preview", {"sql": sql})
        compiled = next(name for name, in self.sql("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'pp_%'"))
        with self.assertRaisesRegex(ValueError, "不是用户或智能体"):
            self.app.write("/api/triggers/delete", {"name": compiled})

    def test_framing_keeps_strings_and_comments(self):
        sql = "CREATE TRIGGER x AFTER INSERT ON t BEGIN\n  -- END here\n  SELECT 'BEGIN; END';\nEND;"
        framed = modules.framed(sql, "x")
        self.assertTrue(framed.startswith("CREATE TRIGGER x AFTER INSERT ON t BEGIN\n INSERT INTO platplus_trigger_frame"))
        self.assertIn("SELECT 'BEGIN; END';", framed)
        self.assertTrue(framed.endswith("DELETE FROM platplus_trigger_frame WHERE id=(SELECT max(id) FROM platplus_trigger_frame);\nEND"))


if __name__ == "__main__":
    unittest.main()
