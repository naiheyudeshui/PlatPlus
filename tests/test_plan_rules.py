"""The plan rules of study.tasks, measured at every place that applies them (ADR 0010, 0016).

The task functions and the calendar's functions write the same rows when the calendar is
bound to the task table. The task functions call tasks_plan before writing, the web editors
mirror it in studyPlanRules.mjs, and the `plan` check judges whatever any plugin wrote.
Each copy runs the shared cases in tests/fixtures/plan-rules.json; a difference between any
two shows up here as a case one accepts and another rejects.
"""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from itertools import count

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend"), str(ROOT / "plugins/official/tasks/backend")]
import tasks_plan as rules
from workbench import Workbench

CASES = json.loads((ROOT / "tests/fixtures/plan-rules.json").read_text(encoding="utf-8"))["cases"]
TABLE = "pp_study_tasks__tasks"


class PlanRules(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name))
        self.requests = count()

    def call(self, plugin, function, this=None, expected=None, **args):
        return self.app.write("/api/v2/call", {"plugin": plugin, "function": function, "this": this, "args": args,
                                               "expected": expected, "requestId": f"plan-{next(self.requests)}"})["value"]

    def task(self, op, id=None, expected_updated_at=None, **args):
        return self.call("study.tasks", op, id, expected_updated_at, **args)["item"]

    def task_create(self, case):
        values = {"title": "Plan", **{key: case[key] for key in ("start_at", "due_at", "duration_min") if case[key] is not None}}
        return self.task("task.create", values=values)

    def calendar_create(self, case):
        args = {"title": "Plan", **{key: case[key] for key in ("start_at", "duration_min") if case[key] is not None}}
        return self.call("study.calendar", "event.create", **args)

    def verdict(self, create, case):
        try:
            create(case)
            return True
        except ValueError as error:
            self.assertRegex(str(error), "晚于|1–10080", case["why"])
            return False

    def judged(self, key):
        """The plan check's latest verdict on a row, whoever wrote it."""
        with closing(sqlite3.connect(self.app.database)) as con:
            row = con.execute("""SELECT ok FROM platplus_check_verdict WHERE plugin_id='study.tasks' AND check_name='plan'
                                 AND row_key=? ORDER BY created_at DESC, rowid DESC LIMIT 1""", (key,)).fetchone()
        return None if row is None else bool(row[0])

    # ------------------------------------------------------------ shared cases
    def test_every_copy_decides_every_shared_case_alike(self):
        for case in CASES:
            with self.subTest(case["why"]):
                decided = {"rules": self.verdict(lambda row: rules.check_plan(row), case),
                           "task entry": self.verdict(self.task_create, case)}
                # The calendar sets no deadline; it applies the length rule to what it writes.
                if case["due_at"] is None:
                    decided["calendar entry"] = self.verdict(self.calendar_create, case)
                self.assertEqual(decided, dict.fromkeys(decided, case["ok"]))

    # ------------------------------------------------------------ across plugins
    def test_a_plan_saved_by_the_calendar_is_judged_and_edited_through_the_tasks(self):
        placed = self.call("study.calendar", "event.create", title="Two days", start_at="2026-11-26T22:00", duration_min=2880)
        key = placed["id"]
        self.assertTrue(self.judged(key))
        current = self.task("task.get", id=key)
        renamed = self.task("task.update", id=key, expected_updated_at=current["updated_at"], values={"title": "Renamed"})
        self.assertEqual((renamed["title"], renamed["duration_min"]), ("Renamed", 2880))
        with self.assertRaisesRegex(ValueError, "晚于"):
            self.task("task.update", id=key, expected_updated_at=renamed["updated_at"], values={"due_at": "2026-11-26T21:00"})

    def test_changing_only_the_deadline_keeps_an_all_day_item_all_day(self):
        item = self.task("task.create", values={"title": "Read", "start_at": "2026-11-26"})
        item = self.task("task.update", id=item["id"], expected_updated_at=item["updated_at"], values={"due_at": "2026-11-26T17:00"})
        self.assertEqual((item["all_day"], item["start_at"], item["due_at"]), (1, "2026-11-26", "2026-11-26T17:00"))

    def test_a_write_that_leaves_the_plan_alone_does_not_judge_it(self):
        # A row stored before these rules, with its deadline before its start.
        item = self.task("task.create", values={"title": "Old", "start_at": "2026-11-27"})
        with closing(sqlite3.connect(self.app.database)) as con:
            con.execute(f"UPDATE {TABLE} SET due_at='2026-11-26' WHERE id=?", (item["id"],))
            con.commit()
            stamp = con.execute(f"SELECT updated_at FROM {TABLE} WHERE id=?", (item["id"],)).fetchone()[0]
        item = self.task("task.update", id=item["id"], expected_updated_at=stamp, values={"title": "Old, renamed"})
        self.call("study.calendar", "event.edit", item["id"], title="Old, renamed again")
        item = self.task("task.get", id=item["id"])
        with self.assertRaisesRegex(ValueError, "晚于"):
            self.task("task.update", id=item["id"], expected_updated_at=item["updated_at"], values={"due_at": "2026-11-26T23:00"})
        with self.assertRaisesRegex(ValueError, "晚于"):
            self.task("task.update", id=item["id"], expected_updated_at=item["updated_at"], values={"start_at": "2026-11-28"})


if __name__ == "__main__":
    unittest.main()
