"""9.4 acceptance: study.pomodoro and study.stopwatch as platplus/2 plugins (ADR 0016).

Neither writes the task tables. A dropped task is copied into the inputs and referenced;
the execution record is written by the chained call registered after the timer finished.
"""
import json
import sqlite3
import unittest
from contextlib import closing
from datetime import timedelta

from test_pilot_tasks_calendar import ROOT, PilotCase

import notices  # noqa: E402

PRESET = json.loads((ROOT / "apps/workbench/interactions-v2.json").read_text(encoding="utf-8"))
SPECS = {spec["id"]: spec for spec in PRESET["confirm"]}


class TimerCase(PilotCase):
    def drop(self, plugin, module, task_key, target_key=None, request_id="drop"):
        return self.host.gesture({"gesture": "drop", "source": {"plugin": "study.tasks", "module": "taskCard", "key": task_key},
                                  "target": {"plugin": plugin, "module": module, "key": target_key}}, request_id=request_id)

    def worklog(self, task_key):
        return self.rows(f"SELECT source,seconds,session_id,started_at,ended_at FROM {self.concrete('study.tasks', 'worklog')} "
                         "WHERE task_id=? ORDER BY started_at", task_key)

    def later(self, **delta):
        self.clock.value += timedelta(**delta)


class PomodoroAlone(TimerCase):
    def test_typed_subject_counts_down_and_the_clock_settles_it(self):
        self.host.install("study.pomodoro")
        project = self.call("study.pomodoro", "project.save", name="阅读")["id"]
        started = self.call("study.pomodoro", "timer.start", task_text="读论文", planned_seconds=600, project_id=project)["session"]
        self.assertEqual((started["status"], started["remaining_seconds"]), ("running", 600))
        self.later(minutes=4)
        self.call("study.pomodoro", "timer.pause", this=started["id"])
        self.later(minutes=30)
        state = self.read("study.pomodoro", "timer.state")
        self.assertEqual(state["current"]["elapsed_seconds"], 240, "a paused countdown does not run")
        self.call("study.pomodoro", "timer.resume", this=started["id"])
        self.later(minutes=7)
        state = self.read("study.pomodoro", "timer.state")
        self.assertIsNone(state["current"], "the clock finished it at zero")
        self.assertEqual((state["history"][0]["status"], state["history"][0]["elapsed_seconds"]), ("completed", 600))
        self.assertEqual(state["summary"]["today"]["completed"], 1)
        with self.assertRaisesRegex(sqlite3.IntegrityError, "已有进行中"):
            self.call("study.pomodoro", "timer.start", task_text="一")
            self.call("study.pomodoro", "timer.start", task_text="二")


class PomodoroWithTasks(TimerCase):
    def setUp(self):
        super().setUp()
        self.host.install("study.tasks")
        self.host.install("study.pomodoro")
        self.host.seed(PRESET["confirm"])
        self.item = self.task("写周报", duration_min=25)

    def start_from_drop(self):
        board = self.drop("study.pomodoro", "timer", self.item["id"])
        self.assertEqual(board["prefill"], {"subject": {"title": "写周报", "duration_min": 25}}, "the drop only fills the inputs")
        self.assertEqual(self.rows(f"SELECT count(*) AS n FROM {self.concrete('study.pomodoro', 'sessions')}")[0]["n"], 0)
        self.requests += 1
        return self.host.call("study.pomodoro", "timer.start", args={"subject": board["prefill"]["subject"], "note_text": "第一稿"},
                              request_id="start", board=board["board"])["value"]["session"]

    def test_session_follows_the_task_title_and_survives_its_deletion(self):
        session = self.start_from_drop()
        current = self.read("study.pomodoro", "timer.state")["current"]
        self.assertEqual((current["task_text"], current["subject__title"], current["subject__state"]), ("写周报", "写周报", "ok"))
        self.call("study.tasks", "task.update", this=self.item["id"], values={"title": "写月报"})
        current = self.read("study.pomodoro", "timer.state")["current"]
        self.assertEqual((current["task_text"], current["subject__title"]), ("写周报", "写月报"), "copy stays, reference follows")
        self.call("study.pomodoro", "timer.abandon", this=session["id"])
        self.call("study.tasks", "task.delete", this=self.item["id"])
        history = self.read("study.pomodoro", "timer.state")["history"]
        self.assertEqual((history[0]["subject__state"], history[0]["task_text"]), ("deleted", "写周报"), "来源已删除, the session stays")

    def test_finishing_writes_one_execution_record_through_the_chain(self):
        session = self.start_from_drop()
        self.later(minutes=10)
        self.call("study.pomodoro", "timer.finish", this=session["id"])
        records = self.worklog(self.item["id"])
        self.assertEqual([(r["source"], r["seconds"], r["session_id"]) for r in records], [("pomodoro", 600, session["id"])])
        self.assertEqual(self.read("study.tasks", "task.get", this=self.item["id"])["item"]["actual_seconds"], 600)
        self.host.call("study.pomodoro", "timer.finish", this=session["id"], request_id=f"r{self.requests}")  # replay
        self.assertEqual(len(self.worklog(self.item["id"])), 1, "replaying the finish does not write again")

    def test_the_clock_settling_a_countdown_also_runs_the_chain(self):
        session = self.start_from_drop()
        self.later(minutes=26)
        self.read("study.pomodoro", "timer.state")
        self.assertEqual([(r["seconds"], r["session_id"]) for r in self.worklog(self.item["id"])], [(1500, session["id"])])

    def test_turning_the_chained_call_off_keeps_only_the_reference(self):
        self.host.set_call_state("tasks>pomodoro", 1, False)
        session = self.start_from_drop()
        self.later(minutes=5)
        self.call("study.pomodoro", "timer.finish", this=session["id"])
        self.assertEqual(self.worklog(self.item["id"]), [])
        self.assertEqual(self.read("study.pomodoro", "timer.state")["history"][0]["subject__title"], "写周报")

    def test_without_the_task_plugin_timing_goes_on_and_the_chain_is_skipped(self):
        session = self.start_from_drop()
        self.host.uninstall("study.tasks")
        self.later(minutes=5)
        with notices.collecting() as shown:
            self.call("study.pomodoro", "timer.finish", this=session["id"])
        self.assertTrue(any("未安装" in item["message"] for item in shown))
        history = self.read("study.pomodoro", "timer.state")["history"]
        self.assertEqual((history[0]["status"], history[0]["subject__state"]), ("completed", "unavailable"))

    def test_projects_can_be_the_task_categories(self):
        other = self.make("shared.sqlite")
        other.install("study.tasks")
        categories = next(item["concrete"] for item in other.describe_bindings("study.tasks") if item["table"] == "categories")
        other.install("study.pomodoro", bind={"projects": categories})
        category = self.call("study.tasks", "category.save", host=other, name="工作")["id"]
        started = self.call("study.pomodoro", "timer.start", host=other, task_text="周会", project_id=category)["session"]
        self.assertEqual(started["project_id"], category)


class Stopwatch(TimerCase):
    def setUp(self):
        super().setUp()
        self.host.install("study.tasks")
        self.host.install("study.stopwatch")
        self.host.seed(PRESET["confirm"])

    def state(self):
        return self.read("study.stopwatch", "watch.state")

    def test_alone_total_and_segments(self):
        root = self.call("study.stopwatch", "watch.start")["current"]
        self.later(minutes=3)
        self.call("study.stopwatch", "watch.lap", this=root["id"])
        self.later(minutes=2)
        self.call("study.stopwatch", "watch.pause", this=root["id"])
        self.later(minutes=10)
        self.call("study.stopwatch", "watch.resume", this=root["id"])
        self.later(minutes=1)
        finished = self.call("study.stopwatch", "watch.finish", this=root["id"])["finished"]
        self.assertEqual(finished["elapsed_seconds"], 360)
        self.assertEqual([(s["seq"], s["elapsed_seconds"], s["status"]) for s in finished["segments"]], [(1, 180, "done"), (2, 180, "done")])
        spans = self.concrete("study.stopwatch", "spans")
        with closing(self.host.connect()) as con, self.assertRaisesRegex(sqlite3.IntegrityError, "分段只能挂在总计时下面"):
            con.execute(f"INSERT INTO {spans}(id,parent_id,status,started_at) VALUES ('x',?,'done','2026-12-14T09:00:00')",
                        (finished["segments"][0]["id"],))

    def test_a_task_on_the_total_records_the_total(self):
        item = self.task("整理笔记")
        result = self.drop("study.stopwatch", "stopwatch", item["id"])
        self.assertEqual(result["results"][0]["function"], "study.stopwatch:watch.start")
        root = self.state()["current"]
        self.assertEqual(root["subject__title"], "整理笔记")
        self.later(minutes=4)
        self.call("study.stopwatch", "watch.lap", this=root["id"])
        self.later(minutes=6)
        self.call("study.stopwatch", "watch.finish", this=root["id"])
        self.assertEqual([(r["source"], r["seconds"], r["session_id"]) for r in self.worklog(item["id"])],
                         [("stopwatch", 600, root["id"])], "only the total had the task, so one record of the total")

    def test_tasks_on_segments_record_each_segment_and_the_path_stays_exclusive(self):
        first, second = self.task("读"), self.task("写")
        root = self.call("study.stopwatch", "watch.start")["current"]
        segment = root["segments"][0]["id"]
        self.drop("study.stopwatch", "spanRow", first["id"], segment, request_id="d1")
        from workbench_plugins import ConflictError
        with self.assertRaisesRegex(ConflictError, "上下级路径"):
            self.drop("study.stopwatch", "stopwatch", second["id"], root["id"], request_id="d2")
        self.later(minutes=5)
        self.call("study.stopwatch", "watch.lap", this=root["id"])
        segment2 = self.state()["current"]["segments"][1]["id"]
        self.drop("study.stopwatch", "spanRow", second["id"], segment2, request_id="d3")
        self.later(minutes=2)
        self.call("study.stopwatch", "watch.finish", this=root["id"])
        self.assertEqual([(r["seconds"], r["session_id"]) for r in self.worklog(first["id"])], [(300, segment)])
        self.assertEqual([(r["seconds"], r["session_id"]) for r in self.worklog(second["id"])], [(120, segment2)])


if __name__ == "__main__":
    unittest.main()
