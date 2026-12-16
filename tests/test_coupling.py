"""Data coupling (ADR 0014) and notices (ADR 0015): versions, edit leases, the change feed and impact."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
from workbench import Workbench
import leases
import provenance
from workbench_plugins import ConflictError


TASKS, WORKLOG, NODES = "pp_study_tasks__tasks", "pp_study_tasks__worklog", "pp_study_mindmap__nodes"


class Coupling(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name), seed=True)
        self.task = self.call("task.create", "made", values={"title": "共享任务", "start_at": "2026-12-12T09:00"})

    def call(self, function, request_id, this=None, expected=None, **args):
        return self.app.write("/api/v2/call", {"plugin": "study.tasks", "function": function, "this": this, "args": args,
                                               "expected": expected, "requestId": request_id})["value"]["item"]

    def sql(self, statement, *args):
        with closing(sqlite3.connect(self.app.database)) as con, con:
            return con.execute(statement, args).fetchall()

    def as_pane(self, plugin, instance):
        token = leases.HOLDER.set(leases.holder(plugin, instance, "page"))
        self.addCleanup(leases.HOLDER.reset, token)

    def grid(self, instance="grid-1"):
        args = {"pluginId": "study.table-grid", "instanceId": instance, "inputId": "rows"}
        bound = self.app.write("/api/bindings", {**args, "source": TASKS, "apply": True, "expectedRevision": 0})
        read = self.app.write("/api/bindings/records", {**args, "op": "read", "bindingRevision": bound["revision"], "limit": 10})
        return args, bound["revision"], next(row for row in read["items"] if row["id"] == self.task["id"]), read

    def update(self, args, revision, values, **extra):
        return self.app.write("/api/bindings/records", {**args, "op": "update", "bindingRevision": revision,
                                                        "key": {"id": self.task["id"]}, "values": values, **extra})

    def test_a_table_write_needs_the_version_it_read_and_advances_it(self):
        args, revision, row, read = self.grid()
        self.assertEqual((read["version"], read["total"]), ("updated_at", 2))
        self.assertNotIn("updated_at", read["writable"])
        with self.assertRaisesRegex(ValueError, "expectedVersion"):
            self.update(args, revision, {"note": "x"}, requestId="no-version")
        with self.assertRaisesRegex(ValueError, "由平台推进"):
            self.update(args, revision, {"updated_at": "x"}, expectedVersion=row["updated_at"], requestId="stamp")
        self.update(args, revision, {"note": "表格"}, expectedVersion=row["updated_at"], requestId="first")
        after = self.sql(f"SELECT note,updated_at FROM {TASKS} WHERE id=?", self.task["id"])[0]
        self.assertEqual(after[0], "表格")
        self.assertGreater(after[1], row["updated_at"])
        # A form prepared on the old row now conflicts, and so does a stale cell value.
        with self.assertRaisesRegex(ConflictError, "已被修改"):
            self.update(args, revision, {"note": "旧表单"}, expectedVersion=row["updated_at"], requestId="stale")
        with self.assertRaisesRegex(ConflictError, "已被其他写入"):
            self.update(args, revision, {"note": "y"}, expectedVersion=after[1], expected={"note": "旧值"}, requestId="cell")
        # The task plugin sees the advanced version as well.
        with self.assertRaisesRegex(Exception, "刷新|更新|冲突|变"):
            self.call("task.update", "old-form", self.task["id"], row["updated_at"], values={"title": "旧"})

    def test_a_lease_blocks_every_other_holder_until_it_is_released(self):
        self.as_pane("study.table-grid", "grid-1")
        held = self.app.write("/api/leases", {"op": "acquire", "label": "共享任务",
                                              "items": [{"entity": "study.tasks:tasks", "key": self.task["id"]}]})
        args, revision, row, _ = self.grid()
        # The holder itself still writes.
        self.update(args, revision, {"note": "自己"}, expectedVersion=row["updated_at"], requestId="own")
        current = self.sql(f"SELECT updated_at FROM {TASKS} WHERE id=?", self.task["id"])[0][0]
        # Another pane, a plugin button and an agent are refused, with the holder named.
        self.as_pane("study.tasks", "tasks-1")
        with self.assertRaises(leases.LeaseConflict) as caught:
            self.call("task.update", "other", self.task["id"], current, values={"title": "别人"})
        self.assertEqual(caught.exception.lease["holder"], {"kind": "pane", "plugin": "study.table-grid", "instance": "grid-1"})
        self.assertIn("被 study.table-grid（窗格 grid-1） 锁定".replace("） ", "）"), str(caught.exception).replace("） ", "）"))
        self.assertEqual(self.sql(f"SELECT title FROM {TASKS} WHERE id=?", self.task["id"])[0][0], "共享任务")
        self.assertFalse(self.sql("SELECT 1 FROM platplus_operation_log WHERE request_id='other'"))
        with self.assertRaises(leases.LeaseConflict):
            self.app.write("/api/leases", {"op": "acquire", "items": [{"table": TASKS, "key": self.task["id"]}]})
        self.assertEqual(len(self.app.read("/api/leases", {"table": TASKS})["leases"]), 1)
        self.as_pane("study.table-grid", "grid-1")
        self.app.write("/api/leases", {"op": "release", "group": held["group"]})
        self.as_pane("study.tasks", "tasks-1")
        self.call("task.update", "after", self.task["id"], current, values={"title": "释放后"})

    def test_a_lease_group_is_all_or_nothing(self):
        other = self.call("task.create", "other-task", values={"title": "另一项"})
        self.as_pane("study.table-grid", "grid-1")
        self.app.write("/api/leases", {"op": "acquire", "items": [{"table": TASKS, "key": other["id"]}]})
        self.as_pane("study.calendar", "cal-1")
        with self.assertRaises(leases.LeaseConflict):
            self.app.write("/api/leases", {"op": "acquire", "items": [
                {"table": TASKS, "key": self.task["id"]}, {"table": TASKS, "key": other["id"]}]})
        self.assertEqual([row[0] for row in self.sql("SELECT row_key FROM platplus_lease")], [other["id"]])

    def test_the_change_feed_names_the_rows_and_their_users(self):
        _, _, _, _ = self.grid("grid-9")
        cursor = self.app.read("/api/changes", {})["cursor"]
        self.call("task.update", "feed", self.task["id"], self.task["updated_at"], values={"title": "改名"})
        feed = self.app.read("/api/changes", {"since": str(cursor)})
        self.assertEqual(feed["tables"][TASKS], [self.task["id"]])
        self.assertIn("feed", feed["requests"])
        users = {(item["plugin"], item["instance"]) for item in feed["users"]}
        self.assertIn(("study.table-grid", "grid-9"), users)
        # Both plugins bound to the task table use the row.
        self.assertLessEqual({("study.calendar", None), ("study.tasks", None)}, users)
        self.assertEqual(self.app.read("/api/changes", {"since": str(feed["cursor"])})["tables"], {})

    def test_impact_lists_references_users_and_edits(self):
        with closing(sqlite3.connect(self.app.database)) as con, con:
            con.execute(f"""INSERT INTO {WORKLOG}(id,task_id,source,started_at,ended_at,seconds)
                           VALUES ('log-1',?,'manual','2026-12-11T09:00','2026-12-11T09:30',1800)""", (self.task["id"],))
        impact = self.app.read("/api/impact", {"table": TASKS, "key": self.task["id"]})
        worklog = next(item for item in impact["references"] if item["table"] == WORKLOG)
        self.assertEqual(worklog["rows"], 1)
        self.assertLessEqual({"study.tasks", "study.calendar"}, {item["plugin"] for item in impact["users"]})
        self.assertTrue(any(item["plugin"] == "study.metrics" for item in self.app.read(
            "/api/impact", {"table": NODES})["users"]))

    def test_a_bound_delete_needs_the_impact_it_was_shown_and_may_then_cascade(self):
        import sqlite3 as raw
        args, revision, row, _ = self.grid()
        delete = {**args, "op": "delete", "bindingRevision": revision, "key": {"id": self.task["id"]}, "values": {},
                  "expectedVersion": row["updated_at"]}
        with self.assertRaisesRegex(ConflictError, "查看影响"):
            self.app.write("/api/bindings/records", {**delete, "requestId": "blind"})
        impact = self.app.read("/api/impact", {"table": TASKS, "key": self.task["id"]})
        # The owner's own guard still decides: a task with work records cannot simply disappear.
        self.sql(f"""INSERT INTO {WORKLOG}(id,task_id,source,started_at,ended_at,seconds)
                    VALUES ('log-1',?,'manual','2026-12-11T09:00','2026-12-11T09:30',1800)""", self.task["id"])
        impact = self.app.read("/api/impact", {"table": TASKS, "key": self.task["id"]})
        self.assertEqual(next(item["rows"] for item in impact["references"] if item["table"] == WORKLOG), 1)
        with self.assertRaises(raw.IntegrityError):
            self.app.write("/api/bindings/records", {**delete, "impactHash": impact["hash"], "requestId": "owner-says-no"})
        self.sql("CREATE TABLE shelf(id TEXT PRIMARY KEY, name TEXT)")
        self.sql("CREATE TABLE book(id TEXT PRIMARY KEY, shelf_id TEXT REFERENCES shelf(id) ON DELETE CASCADE, title TEXT)")
        for operation, columns in (("read", ["id", "name"]), ("delete", [])):
            request = self.app.write("/api/v2/access/request", {"plugin": "study.table-grid",
                "capability": "records." + operation, "table": "shelf", "columns": columns,
                "requestId": "shelf-" + operation, "purpose": "回归测试新建表"})
            self.app.write("/api/v2/access/decide", {"requestId": request["requestId"], "state": "approved"})
        self.sql("INSERT INTO shelf VALUES ('s1','窗边')")
        self.sql("INSERT INTO book VALUES ('b1','s1','一'),('b2','s1','二')")
        args = {**args, "instanceId": "shelves"}
        bound = self.app.write("/api/bindings", {**args, "source": "shelf", "apply": True, "expectedRevision": 0})
        impact = self.app.read("/api/impact", {"table": "shelf", "key": "s1"})
        self.assertEqual(impact["references"], [{"table": "book", "column": "shelf_id", "onDelete": "CASCADE", "rows": 2}])
        self.app.write("/api/bindings/records", {**args, "op": "delete", "bindingRevision": bound["revision"], "key": {"id": "s1"},
                                                 "values": {}, "impactHash": impact["hash"], "requestId": "seen"})
        self.assertEqual(self.sql("SELECT COUNT(*) FROM book")[0][0], 0)
        self.assertEqual(self.sql("SELECT operation FROM platplus_operation_log WHERE request_id='seen'"), [("records.delete",)])

    def test_failed_checks_travel_as_notices(self):
        import notices
        args, revision, row, _ = self.grid()
        with notices.collecting() as items:
            self.update(args, revision, {"due_at": "2026-12-12T08:00"}, expectedVersion=row["updated_at"], requestId="late")
        self.assertEqual(items, [{"plugin": "study.tasks", "level": "warning", "message": "截止时间必须晚于开始时间",
                                  "target": {"table": TASKS, "key": self.task["id"], "check": items[0]["target"]["check"]}}])

    def test_operations_list_the_checks_that_judge_them(self):
        listed = {item["id"]: item for item in self.app.read("/api/operations", {})["operations"]}
        self.assertIn("plan", [check["check"] for check in listed["study.tasks:task.update"]["checks"]])
        self.assertIn("structureUpdate", [guard["guard"] for guard in listed["study.tasks:task.update"]["guards"]])
        # A calendar function writing the shared table is judged by the task plugin as well.
        self.assertIn(("study.tasks", "plan"), [(check["plugin"], check["check"]) for check in listed["study.calendar:event.edit"]["checks"]])
        self.assertEqual(listed["study.metrics:metrics.saveDashboard"]["checks"], [])
        grid = listed["study.table-grid:records.write"]
        self.assertEqual((grid["kind"], grid["checks"]), ("binding", "bound"))


class Http(unittest.TestCase):
    """The page sees notices in a header and every failure in one body format."""

    @classmethod
    def setUpClass(cls):
        from server import create_server
        cls.temp = tempfile.TemporaryDirectory()
        cls.server = create_server(0, data_dir=Path(cls.temp.name), seed=True)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.temp.cleanup()

    def post(self, path, payload, **headers):
        request = urllib.request.Request(self.base + path, json.dumps(payload).encode(), method="POST",
                                         headers={"Content-Type": "application/json", "Origin": self.base, **headers})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.loads(response.read()), response.headers
        except urllib.error.HTTPError as error:
            with error:
                return error.code, json.loads(error.read()), error.headers

    def test_notices_header_and_lock_errors(self):
        status, created, _ = self.post("/api/v2/call", {"plugin": "study.tasks", "function": "task.create", "requestId": "http-made",
                                                        "args": {"values": {"title": "页面", "start_at": "2026-12-12T09:00"}}})
        task = created["value"]["item"]
        pane = {"X-PlatPlus-Plugin": "study.table-grid", "X-PlatPlus-Instance": "grid-http"}
        args = {"pluginId": "study.table-grid", "instanceId": "grid-http", "inputId": "rows"}
        _, bound, _ = self.post("/api/bindings", {**args, "source": "pp_study_tasks__tasks", "apply": True, "expectedRevision": 0}, **pane)
        status, _, headers = self.post("/api/bindings/records", {
            **args, "op": "update", "bindingRevision": bound["revision"], "key": {"id": task["id"]},
            "values": {"due_at": "2026-12-12T08:00"}, "expectedVersion": task["updated_at"], "requestId": "http-late"}, **pane)
        self.assertEqual(status, 200)
        notice = json.loads(headers["X-PlatPlus-Notices"])[0]
        self.assertEqual((notice["plugin"], notice["level"], notice["message"]), ("study.tasks", "warning", "截止时间必须晚于开始时间"))
        self.post("/api/leases", {"op": "acquire", "items": [{"table": "pp_study_tasks__tasks", "key": task["id"]}]}, **pane)
        status, body, _ = self.post("/api/leases", {"op": "acquire", "items": [{"table": "pp_study_tasks__tasks", "key": task["id"]}]},
                                    **{"X-PlatPlus-Plugin": "study.calendar", "X-PlatPlus-Instance": "cal"})
        self.assertEqual((status, body["code"], body["lock"]["holder"]["instance"]), (409, "lock", "grid-http"))
        status, body, _ = self.post("/api/v2/call", {"plugin": "study.tasks", "function": "task.create", "args": {}})
        self.assertEqual((status, body["code"]), (400, "invalid"))
        status, body, _ = self.post("/api/v2/call", {"plugin": "study.tasks", "function": "nope", "args": {}})
        self.assertEqual((status, body["code"]), (404, "not-found"))


if __name__ == "__main__":
    unittest.main()
