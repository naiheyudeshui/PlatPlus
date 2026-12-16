"""Table print reads through its binding; the trigger panel reports where each trigger came from."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
from workbench import Workbench

TASKS, NODES, TAGS = "pp_study_tasks__tasks", "pp_study_mindmap__nodes", "pp_study_tasks__tags"


class OfficialTools(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name), seed=True)

    def test_table_print_reads_pages_through_its_binding_and_cannot_write(self):
        args = {"pluginId": "official.table-print", "instanceId": "print", "inputId": "rows"}
        bound = self.app.write("/api/bindings", {**args, "source": NODES, "apply": True, "expectedRevision": 0})
        self.assertEqual(bound["writable"], [])
        first = self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"], "limit": 1})
        second = self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"],
                                                          "limit": 1, "offset": 1})
        self.assertTrue(first["hasMore"])
        self.assertNotEqual(first["items"][0]["id"], second["items"][0]["id"])
        with self.assertRaisesRegex(ValueError, "records.write"):
            self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                     "key": {"id": first["items"][0]["id"]}, "values": {"title": "x"},
                                                     "requestId": "print-write"})
        with self.assertRaisesRegex(ValueError, "1 到 500"):
            self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"], "limit": 501})

    def test_triggers_report_their_declarations(self):
        with closing(sqlite3.connect(self.app.database)) as con, con:
            con.execute(f"CREATE TRIGGER handmade AFTER INSERT ON {TAGS} BEGIN SELECT 1; END")
        triggers = {item["name"]: item for item in self.app.read("/api/triggers", {})["triggers"]}
        # A platplus/2 plugin's guards are compiled on the table its abstract table is bound to.
        compiled = triggers["pp_study_tasks__categories__before_insert"]
        self.assertEqual((compiled["kind"], compiled["owner"], compiled["timing"], compiled["event"]),
                         ("declared", "study.tasks", "BEFORE", "INSERT"))
        self.assertEqual(compiled["sources"], ["guard:categories.fields"])
        self.assertEqual(triggers[f"platplus_audit__{TASKS}__update"]["kind"], "audit")
        # The host's reference bookkeeping is reported as observed platform triggers.
        self.assertTrue(any(item["kind"] == "observed" and item["owner"] == "platform.references" for item in triggers.values()))
        self.assertEqual((triggers["handmade"]["kind"], triggers["handmade"]["owner"]), ("unrecorded", None))


if __name__ == "__main__":
    unittest.main()
