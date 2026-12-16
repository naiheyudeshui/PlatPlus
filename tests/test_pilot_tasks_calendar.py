"""9.3 acceptance: study.tasks and study.calendar as platplus/2 plugins (ADR 0016).

Each runs alone; installed one after the other and bound to one table, the calendar's
events are the tasks themselves, whichever was installed first; without the binding
they stay apart and a task dropped on the time grid is not a candidate.
"""
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))

from plugin_host import Host  # noqa: E402

PILOTS = ROOT / "plugins/official"
NAMES = ("tasks", "calendar", "pomodoro", "stopwatch", "mindmap", "review")


class Clock:
    def __init__(self):
        self.value = datetime(2026, 12, 14, 9, 0, 0)

    def __call__(self):
        return self.value


class PilotCase(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.host = self.make("pilot.sqlite")
        self.requests = 0

    def tearDown(self):
        self.folder.cleanup()

    def make(self, name):
        dirs = [PILOTS / item for item in NAMES if (PILOTS / item / "plugin.json").is_file()]
        return Host(Path(self.folder.name) / name, dirs, now=self.clock)

    def call(self, plugin, function, this=None, host=None, **args):
        self.requests += 1
        return (host or self.host).call(plugin, function, this=this, args=args, request_id=f"r{self.requests}")["value"]

    def read(self, plugin, function, this=None, **args):
        return self.host.call(plugin, function, this=this, args=args)["value"]

    def rows(self, sql, *params):
        with closing(self.host.connect()) as con:
            return [dict(row) for row in con.execute(sql, params)]

    def concrete(self, plugin, table):
        return next(item["concrete"] for item in self.host.describe_bindings(plugin) if item["table"] == table)

    def task(self, title="写周报", **values):
        return self.call("study.tasks", "task.create", values={"title": title, **values})["item"]

    def candidate(self, wanted):
        return next((item for item in self.host.candidates() if item["id"] == wanted), None)


GRID = "study.tasks.taskCard>study.calendar.timeGrid:drop:event.place"
STRETCH = "study.calendar.eventBlock:stretch:event.resize"


class TasksAlone(PilotCase):
    def setUp(self):
        super().setUp()
        self.host.install("study.tasks")

    def test_a_task_dropped_on_another_task_reorders_through_the_host(self):
        first = self.task("第一项")
        second = self.task("第二项")
        spec = next(item for item in self.host.candidates()
                    if item["source"] == {"plugin": "study.tasks", "module": "taskCard"}
                    and item["target"] == {"plugin": "study.tasks", "module": "taskCard"}
                    and item["calls"][0]["function"] == "study.tasks:task.reorder")
        self.host.register(spec)
        result = self.host.gesture({
            "gesture": "drop", "requestId": "task-reorder",
            "source": {"plugin": "study.tasks", "module": "taskCard", "key": first["id"]},
            "target": {"plugin": "study.tasks", "module": "taskCard", "key": second["id"]},
            "values": {"placement": "after"},
        }, request_id="task-reorder")
        self.assertEqual(result["results"][0]["function"], "study.tasks:task.reorder")
        self.assertEqual(self.rows("SELECT operation FROM platplus_operation_log WHERE operation='study.tasks:task.reorder'"),
                         [{"operation": "study.tasks:task.reorder"}])

    def test_tasks_tree_categories_tags_and_status(self):
        category = self.call("study.tasks", "category.save", name="工作")["id"]
        tag = self.call("study.tasks", "tag.save", name="本周")["id"]
        parent = self.task("季度计划", category_id=category)
        child = self.call("study.tasks", "task.create", values={"title": "第一周"}, parent_id=parent["id"])["item"]
        self.assertEqual(child["parent_id"], parent["id"])
        self.call("study.tasks", "task.addTag", this=child["id"], tag_id=tag)
        listed = self.read("study.tasks", "task.list")
        by_title = {item["title"]: item for item in listed["items"]}
        self.assertEqual(set(by_title), {"季度计划", "第一周"})
        self.assertEqual(by_title["季度计划"]["child_count"], 1)
        self.assertEqual(listed["categories"][0]["name"], "工作")
        self.assertEqual([t["name"] for t in by_title["第一周"]["tags"]], ["本周"])
        with self.assertRaisesRegex(ValueError, "仍有未完成子任务"):
            self.call("study.tasks", "task.setStatus", this=parent["id"], status="completed")
        self.call("study.tasks", "task.setStatus", this=child["id"], status="completed")
        done = self.call("study.tasks", "task.setStatus", this=parent["id"], status="completed")["item"]
        self.assertEqual((done["status"], done["completed_at"]), ("completed", "2026-12-14 09:00:00"))

    def test_reorder_by_drop_and_no_cycles(self):
        a, b, c = self.task("A"), self.task("B"), self.task("C")
        drop = self.host.gesture({"gesture": "drop", "source": {"plugin": "study.tasks", "module": "taskCard", "key": c["id"]},
                                  "target": {"plugin": "study.tasks", "module": "taskCard", "key": a["id"]},
                                  "values": {"placement": "before"}}, request_id="drop-1")
        self.assertEqual(drop["interaction"], "study.tasks.taskCard>study.tasks.taskCard:drop:task.reorder")
        order = [item["title"] for item in self.read("study.tasks", "task.list")["items"]]
        self.assertEqual(order, ["C", "A", "B"])
        self.call("study.tasks", "task.reorder", this=b["id"], anchor_id=a["id"], placement="inside")
        with self.assertRaisesRegex(ValueError, "环"):
            self.call("study.tasks", "task.reorder", this=a["id"], anchor_id=b["id"], placement="inside")

    def test_worklog_rolls_up_and_keeps_history(self):
        item = self.task("读书")
        self.call("study.tasks", "worklog.record", this=item["id"],
                  work={"started_at": "2026-12-14T08:00", "ended_at": "2026-12-14T08:30", "seconds": 1500})
        row = self.rows(f"SELECT actual_seconds,actual_first_at FROM {self.concrete('study.tasks', 'tasks')}")[0]
        self.assertEqual((row["actual_seconds"], row["actual_first_at"]), (1500, "2026-12-14T08:00"))
        with self.assertRaisesRegex(ValueError, "已有执行记录"):
            self.call("study.tasks", "task.delete", this=item["id"])
        self.call("study.tasks", "task.archive", this=item["id"])
        self.assertEqual(self.read("study.tasks", "task.list")["items"], [])

    def test_guards_refuse_an_unreasonable_plan(self):
        with self.assertRaisesRegex(ValueError, "截止时间必须晚于开始时间"):
            self.task("赶工", start_at="2026-12-15T10:00", due_at="2026-12-15T09:00")
        item = self.task("会议", start_at="2026-12-15T10:00", duration_min=60)
        self.assertEqual(item["plan_end"], "2026-12-15T11:00", "the reaction derives the end")
        table = self.concrete("study.tasks", "tasks")
        with closing(self.host.connect()) as con, self.assertRaisesRegex(sqlite3.IntegrityError, "计划结束必须晚于开始"):
            con.execute(f"UPDATE {table} SET plan_end='2026-12-15T09:00' WHERE id=?", (item["id"],))

    def test_repeating_task_occurrences(self):
        item = self.task("晨跑", start_at="2026-12-14", rrule="FREQ=DAILY;COUNT=3")
        self.call("study.tasks", "occurrence.finish", this=item["id"], occurrence_key="2026-12-15", status="completed")
        self.call("study.tasks", "occurrence.move", this=item["id"], occurrence_key="2026-12-16", start_at="2026-12-18")
        shown = self.read("study.tasks", "task.list", **{"from": "2026-12-14", "to": "2026-12-20", "calendar": True})
        self.assertEqual([(entry["start_at"], entry["status"]) for entry in shown["calendar_items"]],
                         [("2026-12-14", "needs_action"), ("2026-12-15", "completed"), ("2026-12-18", "needs_action")])


LEGACY_TASKS = {"tasks": "study_schedule_item", "worklog": "study_task_worklog", "categories": "wbp_study_pomodoro_pomodoro_project_legacy",
                "tags": "study_task_tag_def", "taskTags": "study_task_tag", "dependencies": "study_task_dependency",
                "occurrences": "study_schedule_occurrence", "dictionaryOrder": "study_task_dictionary_order"}


class ExistingData(PilotCase):
    def test_task_tables_of_the_old_service_are_bound_not_copied(self):
        with closing(sqlite3.connect(Path(self.folder.name) / "pilot.sqlite")) as con:
            con.executescript((ROOT / "tests/fixtures/legacy-study-tasks.sql").read_text(encoding="utf-8"))
            con.execute("INSERT INTO study_schedule_item(id,title,start_at,all_day) VALUES ('old-1','旧任务','2026-12-15',1)")
            con.commit()
        installed = self.host.install("study.tasks", bind=LEGACY_TASKS)
        self.assertEqual(installed["warnings"], [])
        self.assertEqual({item["table"]: item["concrete"] for item in installed["bindings"]}, LEGACY_TASKS)
        self.assertEqual([item["title"] for item in self.read("study.tasks", "task.list")["items"]], ["旧任务"])
        self.call("study.tasks", "worklog.record", this="old-1",
                  work={"started_at": "2026-12-15T08:00", "ended_at": "2026-12-15T08:20", "seconds": 1200})
        self.assertEqual(self.rows("SELECT actual_seconds FROM study_schedule_item WHERE id='old-1'")[0]["actual_seconds"], 1200)
        self.assertFalse([row for row in self.rows("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'pp_study_tasks%'")])


class CalendarAlone(PilotCase):
    def test_calendar_manages_its_own_events(self):
        self.host.install("study.calendar")
        created = self.call("study.calendar", "event.create", title="看牙", start_at="2026-12-15T14:00", duration_min=45)
        self.call("study.calendar", "event.place", this=created["id"], day="2026-12-16", minute=600, allDay=False)
        self.host.gesture({"gesture": "stretch", "source": {"plugin": "study.calendar", "module": "eventBlock", "key": created["id"]},
                           "target": {"plugin": "study.calendar", "module": "eventBlock", "key": created["id"]},
                           "values": {"start_at": "2026-12-16T10:00", "plan_end": "2026-12-16T12:00"}}, request_id="stretch-1")
        events = self.read("study.calendar", "event.list", **{"from": "2026-12-14", "to": "2026-12-20"})["events"]
        self.assertEqual([(e["start_at"], e["duration_min"], e["plan_end"]) for e in events], [("2026-12-16T10:00", 120, "2026-12-16T12:00")])
        self.assertTrue(self.concrete("study.calendar", "events").startswith("pp_study_calendar__events"))


class Together(PilotCase):
    def drop_on_grid(self, key, request_id="grid-1", **values):
        return self.host.gesture({"gesture": "drop", "source": {"plugin": "study.tasks", "module": "taskCard", "key": key},
                                  "target": {"plugin": "study.calendar", "module": "timeGrid"},
                                  "values": {"day": "2026-12-15", "minute": 540, "allDay": False, **values}}, request_id=request_id)

    def test_tasks_first_then_calendar_bound_to_the_task_table(self):
        self.host.install("study.tasks")
        table = self.concrete("study.tasks", "tasks")
        installed = self.host.install("study.calendar", bind={"events": table})
        self.assertTrue(any(w["kind"] == "rules" and w["plugin"] == "study.tasks" for w in installed["warnings"]))
        item = self.task("写周报", duration_min=50)
        spec = self.candidate(GRID)
        self.assertEqual((spec["relation"], spec["calls"][0]["this"]), ("shared", "source"))
        self.host.register(spec)
        self.drop_on_grid(item["id"])
        task = self.read("study.tasks", "task.get", this=item["id"])["item"]
        self.assertEqual((task["start_at"], task["duration_min"], task["plan_end"]), ("2026-12-15T09:00", 50, "2026-12-15T09:50"))
        events = self.read("study.calendar", "event.list", **{"from": "2026-12-15", "to": "2026-12-15"})["events"]
        self.assertEqual([event["id"] for event in events], [item["id"]], "the calendar shows the task itself")
        self.host.gesture({"gesture": "stretch", "source": {"plugin": "study.calendar", "module": "eventBlock", "key": item["id"]},
                           "target": {"plugin": "study.calendar", "module": "eventBlock", "key": item["id"]},
                           "values": {"start_at": "2026-12-15T09:00", "plan_end": "2026-12-15T10:30"}}, request_id="stretch-2")
        self.assertEqual(self.read("study.tasks", "task.get", this=item["id"])["item"]["duration_min"], 90,
                         "stretching in the calendar changes the task's length")
        # The calendar creates tasks: status and the other task columns take the task plugin's defaults.
        created = self.call("study.calendar", "event.create", title="日历里新建", start_at="2026-12-16")
        listed = {entry["id"]: entry for entry in self.read("study.tasks", "task.list")["items"]}
        self.assertEqual(listed[created["id"]]["status"], "needs_action")
        # The task plugin's guards hold for writes through the calendar.
        self.call("study.tasks", "worklog.record", this=item["id"],
                  work={"started_at": "2026-12-15T09:00", "ended_at": "2026-12-15T09:30", "seconds": 1800})
        with self.assertRaisesRegex(sqlite3.IntegrityError, "已有执行记录"):
            self.call("study.calendar", "event.delete", this=item["id"])

    def test_calendar_first_then_tasks_bound_to_the_event_table(self):
        self.host.install("study.calendar")
        before = self.call("study.calendar", "event.create", title="先有的事件", start_at="2026-12-15")
        events = self.concrete("study.calendar", "events")
        self.host.install("study.tasks", bind={"tasks": events})
        columns = {row["name"]: row["dflt_value"] for row in self.rows(f"SELECT name,dflt_value FROM pragma_table_info('{events}')")}
        self.assertEqual(columns["status"], "'needs_action'", "added columns carry the task plugin's defaults")
        listed = {entry["id"]: entry for entry in self.read("study.tasks", "task.list")["items"]}
        self.assertEqual(listed[before["id"]]["status"], "needs_action", "existing events read as open tasks")
        item = self.task("后加的任务", start_at="2026-12-16T08:00", duration_min=30)
        shown = self.read("study.calendar", "event.list", **{"from": "2026-12-14", "to": "2026-12-20"})["events"]
        self.assertEqual({event["id"] for event in shown}, {before["id"], item["id"]})
        self.assertIsNotNone(self.candidate(GRID))

    def test_events_kept_alone_then_merged_into_the_task_table(self):
        self.host.install("study.tasks")
        self.host.install("study.calendar")
        kept = self.call("study.calendar", "event.create", title="独立事件", start_at="2026-12-15T10:00", duration_min=30)
        self.call("study.calendar", "event.create", title="全天事件", start_at="2026-12-16")
        old = self.concrete("study.calendar", "events")
        target = self.concrete("study.tasks", "tasks")
        keys = sorted(row["id"] for row in self.rows(f"SELECT id FROM {old}"))
        preview = self.host.rebind_preview("study.calendar", "events", target)
        self.assertEqual((preview["rows"], preview["conflicts"], preview["refused"]), (2, [], []))
        applied = self.host.rebind_apply("study.calendar", "events", target, preview["hash"])
        self.assertEqual(sorted(row["key"] for row in applied["applied"] if row["ok"]), keys, "the preview said what happened")
        self.assertIn(kept["id"], keys)
        titles = {row["title"]: row["status"] for row in self.rows(f"SELECT title,status FROM {target}")}
        self.assertEqual(titles, {"独立事件": "needs_action", "全天事件": "needs_action"}, "events became tasks")
        with closing(self.host.connect()) as con, self.assertRaisesRegex(sqlite3.IntegrityError, "旧表只读"):
            con.execute(f"DELETE FROM {old}")
        self.assertEqual(self.concrete("study.calendar", "events"), target)

    def test_without_binding_the_two_stay_apart(self):
        self.host.install("study.tasks")
        self.host.install("study.calendar")
        self.assertIsNone(self.candidate(GRID), "no shared table, no drop from task to time grid")
        self.assertIsNotNone(self.candidate(STRETCH))
        self.task("只在任务里")
        self.assertEqual(self.read("study.calendar", "event.list", **{"from": "2026-12-14", "to": "2026-12-20"})["events"], [])


if __name__ == "__main__":
    unittest.main()
