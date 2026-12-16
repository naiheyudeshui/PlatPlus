"""Write records and plugin verdicts (ADR 0011, 0016), with the task table as the subject.

Every declared call records who changed which cell, from which entry and channel. The
checks plugins declare on an entity run whenever a call changes their fields, whatever
the entry, and their verdicts are kept beside the record; a failed verdict never undoes
the write. The reverse view answers, for one cell: who may write it, who judges it, and
how it changed.
"""
from contextlib import closing
from itertools import count
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
import provenance
from workbench import Workbench

TASKS = "study.tasks:tasks"
TABLE, WORKLOG, TAGS = "pp_study_tasks__tasks", "pp_study_tasks__worklog", "pp_study_tasks__tags"


class Provenance(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name))
        self.requests = count()

    def task(self, op, channel="page", id=None, expected_updated_at=None, **args):
        token = provenance.CHANNEL.set(channel)
        try:
            return self.app.write("/api/v2/call", {"plugin": "study.tasks", "function": op, "this": id, "args": args,
                                                   "expected": expected_updated_at,
                                                   "requestId": f"t-{next(self.requests)}"})["value"]["item"]
        finally:
            provenance.CHANNEL.reset(token)

    def cell(self, key, field):
        return self.app.read("/api/provenance/cell", {"entity": TASKS, "key": key, "field": field})

    def sql(self, statement, *args):
        with closing(sqlite3.connect(self.app.database)) as con:
            return con.execute(statement, args).fetchall()

    def test_each_cell_change_is_recorded_under_its_request_entry_and_channel(self):
        item = self.task("task.create", values={"title": "Report", "start_at": "2026-11-26T09:00"})
        self.task("task.update", channel="api", id=item["id"], expected_updated_at=item["updated_at"],
                  values={"due_at": "2026-11-26T17:00"})
        history = self.cell(item["id"], "due_at")["history"]
        self.assertEqual([(h["change"], h["old"], h["new"], h["operation"], h["entry"], h["channel"]) for h in history],
                         [("update", None, "2026-11-26T17:00", "study.tasks:task.update", "plugin", "api"),
                          ("insert", None, None, "study.tasks:task.create", "plugin", "page")])
        title = self.cell(item["id"], "title")["history"]
        self.assertEqual([(h["change"], h["new"], h["channel"]) for h in title], [("insert", "Report", "page")])

    def test_writes_made_by_triggers_are_recorded_under_the_call_that_caused_them(self):
        item = self.task("task.create", values={"title": "Plan", "start_at": "2026-11-26T09:00", "duration_min": 90})
        # The planOnInsert guard fills plan_end inside the same call.
        plan_end = self.cell(item["id"], "plan_end")["history"]
        self.assertEqual([(h["new"], h["operation"]) for h in plan_end][0], ("2026-11-26T10:30", "study.tasks:task.create"))

    def test_a_write_outside_any_declaration_is_recorded_without_a_request(self):
        item = self.task("task.create", values={"title": "Raw"})
        with closing(sqlite3.connect(self.app.database)) as con:
            con.execute(f"UPDATE {TABLE} SET note='edited by hand' WHERE id=?", (item["id"],))
            con.commit()
        latest = self.cell(item["id"], "note")["history"][0]
        self.assertEqual((latest["new"], latest["attributed"], latest["operation"]), ("edited by hand", False, None))

    def test_verdicts_are_recorded_and_never_undo_the_write(self):
        item = self.task("task.create", values={"title": "Essay", "start_at": "2026-11-26T09:00"})
        verdict = self.sql("SELECT plugin_id,check_name,ok,message FROM platplus_check_verdict WHERE row_key=?", item["id"])
        self.assertEqual(verdict, [("study.tasks", "plan", 1, None)])
        # A row the task plugin judges wrong, written where its entry is not in the way.
        with closing(sqlite3.connect(self.app.database)) as con:
            con.execute(f"UPDATE {TABLE} SET due_at='2026-11-26T08:00' WHERE id=?", (item["id"],))
            con.commit()
            stamp = con.execute(f"SELECT updated_at FROM {TABLE} WHERE id=?", (item["id"],)).fetchone()[0]
        # The next declared call that sets the plan is judged on the row as written.
        renamed = self.task("task.update", id=item["id"], expected_updated_at=stamp, values={"title": "Essay, renamed"})
        self.assertEqual(self.sql("SELECT count(*) FROM platplus_check_verdict WHERE row_key=?", item["id"])[0][0], 1,
                         "a write that leaves the plan alone is not judged")
        self.assertEqual(renamed["due_at"], "2026-11-26T08:00")

    def test_the_reverse_view_names_writers_and_judges_of_a_cell(self):
        item = self.task("task.create", values={"title": "Read", "start_at": "2026-11-26T09:00", "due_at": "2026-11-26T17:00"})
        view = self.cell(item["id"], "due_at")
        writers = {(w["plugin"], w["operation"]) for w in view["writers"]}
        # The calendar shares the task table: its event.create inserts rows, so it writes every column.
        self.assertLessEqual({("study.tasks", "task.update"), ("study.tasks", "task.create"),
                              ("study.calendar", "event.create")}, writers)
        self.assertNotIn(("study.calendar", "event.place"), writers, "a calendar drop never sets the deadline")
        self.assertEqual([(c["plugin"], c["check"], c["latest"]["ok"]) for c in view["checks"]],
                         [("study.tasks", "plan", True)])
        self.assertEqual(self.cell(item["id"], "title")["checks"], [], "no plugin judges the title")

    def test_a_check_that_fails_is_recorded_as_its_own_verdict(self):
        item = self.task("task.create", values={"title": "Probe", "start_at": "2026-11-26T09:00"})
        host = self.app.host
        host.handler(host.available["study.tasks"], "tasks_plan:verdict")
        tasks_plan = host._modules[("study.tasks", "tasks_plan")]
        original = tasks_plan.verdict
        tasks_plan.verdict = lambda row, changed: 1 / 0
        self.addCleanup(setattr, tasks_plan, "verdict", original)
        updated = self.task("task.update", id=item["id"], expected_updated_at=item["updated_at"], values={"duration_min": 30})
        self.assertEqual(updated["duration_min"], 30)
        latest = self.cell(item["id"], "duration_min")["checks"][0]["latest"]
        self.assertEqual((latest["ok"], latest["message"].split("：")[0]), (False, "判定函数出错"))

    # ------------------------------------------------------------ the schedule in the general table
    def bind_grid(self, source=TABLE, instance="deadlines", revision=0):
        """The general table's open entity bound to a table (ADR 0012)."""
        args = {"pluginId": "study.table-grid", "instanceId": instance, "inputId": "rows"}
        bound = self.app.write("/api/bindings", {**args, "source": source, "apply": True, "expectedRevision": revision})
        return args, bound

    def test_a_bound_table_is_written_under_the_translated_declaration_and_judged_by_its_owner(self):
        item = self.task("task.create", values={"title": "Report", "start_at": "2026-11-26T10:00", "due_at": "2026-11-26T17:00"})
        args, bound = self.bind_grid()
        self.assertIn("due_at", bound["writable"])
        self.assertNotIn("id", bound["writable"])
        read = self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"]})
        self.assertEqual(read["key"], ["id"])
        self.assertEqual([row["due_at"] for row in read["items"] if row["id"] == item["id"]], ["2026-11-26T17:00"])
        token = provenance.CHANNEL.set("page")
        try:
            row = next(row for row in read["items"] if row["id"] == item["id"])
            self.assertEqual(read["version"], "updated_at")
            changed = self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                               "key": {"id": item["id"]}, "values": {"due_at": "2026-11-26T09:00"},
                                                               "expectedVersion": row["updated_at"], "requestId": "grid-1"})
        finally:
            provenance.CHANNEL.reset(token)
        self.assertEqual(changed, {"changed": 1}, "the owner's verdict does not undo the write")
        view = self.cell(item["id"], "due_at")
        latest = view["history"][0]
        self.assertEqual((latest["old"], latest["new"], latest["operation"], latest["entry"], latest["channel"]),
                         ("2026-11-26T17:00", "2026-11-26T09:00", "records.update", "binding", "page"))
        self.assertIn({"plugin": "study.table-grid", "operation": "records.write", "kind": "binding",
                       "instance": "deadlines", "input": "rows"}, view["writers"])
        judged = view["checks"][0]
        self.assertEqual((judged["plugin"], judged["latest"]["requestId"], judged["latest"]["ok"], judged["latest"]["message"]),
                         ("study.tasks", "grid-1", False, "截止时间必须晚于开始时间"))
        # The task plugin's own entry still refuses to set such a plan.
        current = self.app.write("/api/v2/call", {"plugin": "study.tasks", "function": "task.get", "this": item["id"]})["value"]["item"]
        with self.assertRaisesRegex(ValueError, "晚于"):
            self.task("task.update", id=item["id"], expected_updated_at=current["updated_at"], values={"start_at": "2026-11-26T10:30"})

    def test_a_binding_writes_only_what_its_declaration_names(self):
        from workbench_plugins import ConflictError
        item = self.task("task.create", values={"title": "Only fields"})
        args, bound = self.bind_grid()
        # The grid declares rows:delete, but a delete runs only after its impact was shown (ADR 0014).
        with self.assertRaisesRegex(ConflictError, "查看影响"):
            self.app.write("/api/bindings/records", {**args, "op": "delete", "bindingRevision": bound["revision"],
                                                     "key": {"id": item["id"]}, "values": {}, "requestId": "grid-del"})
        with self.assertRaisesRegex(ValueError, "通用写入授权"):
            self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                     "key": {"id": item["id"]}, "values": {"id": "other"}, "requestId": "grid-id"})
        self.assertEqual(self.sql(f"SELECT count(*) FROM {TABLE} WHERE id=?", item["id"])[0][0], 1)

    def test_a_foreign_key_column_is_written_under_its_measured_reads(self):
        # Moving a work log to another task makes SQLite read the referenced task key.
        first = self.task("task.create", values={"title": "First"})
        second = self.task("task.create", values={"title": "Second"})
        with closing(sqlite3.connect(self.app.database)) as con, con:
            con.execute(f"""INSERT INTO {WORKLOG}(id,task_id,source,started_at,ended_at,seconds)
                           VALUES ('log-1',?,'manual','2026-12-11T09:00','2026-12-11T09:30',1800)""", (first["id"],))
        args, bound = self.bind_grid(WORKLOG)
        self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                 "key": {"id": "log-1"}, "values": {"task_id": second["id"]},
                                                 "requestId": "grid-move-log"})
        self.assertEqual(self.sql(f"SELECT task_id FROM {WORKLOG} WHERE id='log-1'")[0][0], second["id"])

    def test_a_changed_binding_refuses_writes_prepared_for_the_old_one(self):
        from workbench_plugins import ConflictError
        item = self.task("task.create", values={"title": "Moved"})
        args, bound = self.bind_grid()
        self.bind_grid(TAGS, revision=bound["revision"])
        with self.assertRaises(ConflictError):
            self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                     "key": {"id": item["id"]}, "values": {"due_at": "2026-11-27"},
                                                     "requestId": "grid-stale"})

    def test_a_view_is_read_only_and_platform_tables_cannot_be_bound(self):
        self.task("task.create", values={"title": "Seen"})
        with closing(sqlite3.connect(self.app.database)) as con, con:
            con.execute(f"CREATE VIEW v_open_tasks AS SELECT id,title FROM {TABLE} WHERE status='needs_action'")
        self.app.write("/api/v2/access/request", {"plugin": "study.table-grid", "capability": "records.read",
            "table": "v_open_tasks", "columns": ["id", "title"], "purpose": "查询待办", "requestId": "view-read"})
        self.app.write("/api/v2/access/decide", {"requestId": "view-read", "state": "approved"})
        args, bound = self.bind_grid("v_open_tasks", instance="view")
        self.assertEqual(bound["writable"], [])
        read = self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"]})
        self.assertEqual((read["key"], read["writable"]), ([], []))
        from access_guard import AccessDenied
        with self.assertRaisesRegex(AccessDenied, "尚未获准修改"):
            self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": bound["revision"],
                                                     "key": {}, "values": {"title": "x"}, "requestId": "grid-view"})
        with self.assertRaisesRegex(ValueError, "平台表"):
            self.bind_grid("platplus_operation_log", instance="x")

    def test_the_schema_lists_business_sources_with_their_owner(self):
        objects = {item["name"]: item for item in self.app.read("/api/schema", {})["objects"]}
        # A shared table is listed under the plugin that created it.
        self.assertEqual(objects[TABLE]["entity"], "study.tasks:tasks")
        self.assertEqual(objects[TABLE]["columns"][0]["name"], "id")
        self.assertEqual(objects[TABLE]["columns"][0]["primaryKey"], 1)
        # The host's reference tables and views are platform objects (ADR 0016).
        self.assertFalse([name for name in objects if name.startswith(("platplus_", "wb_", "workbench_", "sqlite_", "ppr_", "ppv_"))])
        args, bound = self.bind_grid()
        listed = self.app.read("/api/bindings", {"pluginId": "study.table-grid", "instanceId": "deadlines"})
        self.assertEqual((listed["bound"]["rows"]["source"], listed["bound"]["rows"]["revision"]),
                         (TABLE, bound["revision"]))


if __name__ == "__main__":
    unittest.main()
