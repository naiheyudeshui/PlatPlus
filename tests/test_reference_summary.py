"""Cross-pane link previews use the current binding and never write business data."""
from contextlib import closing
from datetime import timedelta
from pathlib import Path
import tempfile
import unittest

from test_pilot_tasks_calendar import Clock, ROOT
import leases
from access_guard import AccessDenied
from workbench import Workbench


MAP, REQ = "study.mindmap", "study.requirements"
POM, WATCH = "study.pomodoro", "study.stopwatch"
ROUTE = "/api/v2/references/summary"


class Summaries(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.clock = Clock()
        self.app = Workbench(ROOT, Path(folder.name), now=self.clock)
        self.host = self.app.host
        self.node = self.host.call(MAP, "node.create", args={"title": "导图"}, request_id="n")["value"]["node"]["id"]
        self.source = {"plugin": MAP, "module": "nodeCard", "key": self.node}
        self.query = {"plugin": MAP, "module": "nodeCard", "keys": [self.node]}

    def query_as(self, caller=MAP, **updates):
        token = leases.HOLDER.set(leases.holder(caller, "pane-1"))
        try:
            return self.app.write(ROUTE, {**self.query, **updates})["items"]
        finally:
            leases.HOLDER.reset(token)

    def attach_task(self):
        key = self.host.call("study.tasks", "task.create", args={"values": {"title": "买书", "note": "私人"}},
                             request_id="t")["value"]["item"]["id"]
        self.host.gesture({"gesture": "attach", "source": {"plugin": "study.tasks", "module": "taskCard", "key": key},
                           "target": self.source}, request_id="attach")
        return key

    def test_scope_and_existing_visible_rows_only(self):
        with self.assertRaises(AccessDenied):
            self.app.write(ROUTE, self.query)
        with self.assertRaises(AccessDenied):
            self.query_as(REQ)
        with self.assertRaises(AccessDenied):
            self.query_as(module="nodeEditor")
        for invalid in ({"keys": ["a"] * 501}, {"keys": [None]}, {"bindingId": "other"}, {"fields": ["note"]}):
            with self.assertRaises(ValueError):
                self.query_as(**invalid)
        self.attach_task()
        first, missing = self.query_as(keys=[self.node, "unknown", self.node])
        self.assertEqual(missing["links"], [])
        self.assertEqual(first["totals"], {"task": {"count": 1}})
        self.assertEqual(first["links"][0]["status"], "needs_action")
        self.assertNotIn("私人", str(first))
        with self.host.transaction() as con:
            con.execute("UPDATE pp_study_mindmap__nodes SET status='suspended' WHERE id=?", (self.node,))
        self.assertEqual(self.query_as()[0]["links"], [])

    def test_link_lifecycle_and_two_way_refresh(self):
        cursor = self.app.read("/api/changes", {})["cursor"]
        key = self.attach_task()
        feed = self.app.read("/api/changes", {"since": cursor})
        self.assertIn("attach", feed["requests"])
        self.assertLessEqual({MAP, "study.tasks"}, {item["plugin"] for item in feed["users"]})
        self.host.set_state("tasks>mindmap", "disabled")
        self.assertEqual(self.query_as()[0]["links"][0]["title"], "买书")
        self.host.uninstall("study.tasks")
        link = self.query_as()[0]["links"][0]
        self.assertEqual((link["state"], link["title"]), ("unavailable", ""))
        self.host.install("study.tasks")
        self.host.call("study.tasks", "task.delete", this=key, request_id="delete")
        result = self.query_as()[0]
        self.assertEqual(result["totals"], {})
        self.assertEqual(result["links"][0]["state"], "deleted")
        cursor = self.app.read("/api/changes", {})["cursor"]
        self.host.release(MAP, "nodes", "tasks", self.node, key)
        self.assertEqual(self.query_as()[0]["links"], [])
        feed = self.app.read("/api/changes", {"since": cursor})
        self.assertLessEqual({MAP, "study.tasks"}, {item["plugin"] for item in feed["users"]})

    def test_evidence_and_phase_without_body(self):
        tree = self.host.call(REQ, "tree.create", args={"title": "规范"}, request_id="tree")["value"]["tree"]["id"]
        key = "REQ-DOC-101"
        body = "```yaml\nreq_id: REQ-DOC-101\nstatus: DRAFT\n```\n私人内容"
        self.host.call(REQ, "requirement.create", request_id="req", args={
            "title": "标题", "req_id": key, "tree_id": tree, "content_md": body})
        self.host.gesture({"gesture": "drop", "source": self.source,
                           "target": {"plugin": REQ, "module": "requirement", "key": key}}, request_id="ref")
        item = self.query_as()[0]
        self.assertEqual(item["links"][0]["status"], "DRAFT")
        self.assertNotIn("私人内容", str(item))
        evidence = self.query_as(REQ, plugin=REQ, module="requirement", keys=[key])[0]["links"][0]
        self.assertEqual((evidence["title"], evidence["direction"]), ("导图", "out"))
        self.assertNotIn("status", evidence)
        cursor = self.app.read("/api/changes", {})["cursor"]
        self.host.call(REQ, "requirement.edit", this=key, args={"title": "新版", "content_md": body}, request_id="edit")
        users = self.app.read("/api/changes", {"since": cursor})["users"]
        self.assertIn((MAP, "referenced-by:evidence"), {(item["plugin"], item["via"]) for item in users})
        self.host.available[REQ].modules["requirement"]["read"] = ["req_id"]
        link = self.query_as()[0]["links"][0]
        self.assertEqual((link["state"], link["title"]), ("unavailable", ""))

    def test_only_direct_sessions_count_once(self):
        task = {"plugin": "study.tasks", "module": "taskCard", "key": self.attach_task()}
        for source, seconds in ((self.source, 12), (task, 20), (self.source, 37)):
            board = self.host.gesture({"gesture": "drop", "source": source,
                                       "target": {"plugin": POM, "module": "timer"}}, request_id=f"drop-{seconds}")
            timer = self.host.call(POM, "timer.start", board=board["board"], request_id=f"start-{seconds}",
                                   args={"planned_seconds": 60})["value"]["session"]
            self.clock.value += timedelta(seconds=seconds)
            self.host.call(POM, "timer.finish", this=timer["id"], request_id=f"finish-{seconds}")
        item, = self.query_as(keys=[self.node, self.node])
        self.assertEqual(item["totals"], {"task": {"count": 1}, "pomodoro": {"count": 2, "seconds": 49}})
        self.assertCountEqual([link["seconds"] for link in item["links"] if link["kind"] == "pomodoro"], [12, 37])

    def test_pomodoro_prefill_and_running_watch_are_read_only(self):
        board = self.host.gesture({"gesture": "drop", "source": self.source,
                                   "target": {"plugin": POM, "module": "timer"}}, request_id="prefill")
        self.assertEqual(self.query_as()[0]["links"], [])
        self.host.call(POM, "timer.start", board=board["board"], request_id="timer",
                       args={"task_text": "编写", "planned_seconds": 60, "note_text": "个人备注"})
        self.host.gesture({"gesture": "drop", "source": self.source,
                           "target": {"plugin": WATCH, "module": "stopwatch"}}, request_id="watch")
        self.clock.value += timedelta(seconds=90)
        item = self.query_as()[0]
        self.assertNotIn("个人备注", str(item))
        self.assertEqual(item["totals"], {"pomodoro": {"count": 1, "seconds": 60},
                                          "stopwatch": {"count": 1, "seconds": 90}})
        with closing(self.host.connect()) as con:
            self.assertEqual(con.execute("SELECT status FROM pp_study_pomodoro__sessions").fetchone()[0], "running")
        self.assertEqual(self.query_as()[0], item)
        with closing(self.host.connect()) as con, con:
            con.execute("UPDATE pp_study_pomodoro__sessions SET last_resumed_at='bad timestamp'")
        damaged = self.query_as()[0]
        self.assertEqual(damaged["totals"], {"stopwatch": {"count": 1, "seconds": 90}})
        self.assertEqual(next(link["state"] for link in damaged["links"] if link["kind"] == "pomodoro"),
                         "unavailable")
