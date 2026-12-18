"""9.5 acceptance: study.mindmap (and study.review, which keeps the cards) as platplus/2 plugins (ADR 0016).

The mind map edits and moves nodes on its own; a task attached to a node is a reference
both sides can find; a node dropped on the pomodoro or the stopwatch is referenced the
same way a task is. Links of the old link table come in as references once.
"""
import json
import sqlite3
import unittest
from contextlib import closing

from test_pilot_tasks_calendar import ROOT, PilotCase

PRESET = json.loads((ROOT / "apps/workbench/interactions-v2.json").read_text(encoding="utf-8"))
ATTACH = "tasks>mindmap"


class MindmapCase(PilotCase):
    def node(self, title, **args):
        return self.call("study.mindmap", "node.create", title=title, **args)["node"]

    def nodes(self):
        return {row["title"]: row for row in self.read("study.mindmap", "node.list")["nodes"]}

    def drop_node(self, key, anchor, zone, request_id):
        return self.host.gesture({"gesture": "drop", "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": key},
                                  "target": {"plugin": "study.mindmap", "module": "nodeCard", "key": anchor},
                                  "values": {"zone": zone}}, request_id=request_id)


class MindmapAlone(MindmapCase):
    def setUp(self):
        super().setUp()
        self.host.install("study.mindmap")

    def test_listing_a_branch_keeps_visible_descendants_and_display_order(self):
        root = self.node("C")
        child = self.node("A", parent_id=root["id"])
        leaf = self.node("B", parent_id=child["id"])
        self.node("D")
        branch = self.read("study.mindmap", "node.list", root_id=root["id"])["nodes"]
        self.assertEqual([row["id"] for row in branch], [child["id"], leaf["id"], root["id"]])
        table = self.concrete("study.mindmap", "nodes")
        with self.host.transaction() as con:
            con.execute(f"UPDATE {table} SET status='suspended' WHERE id=?", (root["id"],))
        branch = self.read("study.mindmap", "node.list", root_id=root["id"])["nodes"]
        self.assertEqual([row["id"] for row in branch], [child["id"], leaf["id"]])

    def test_corrupt_bound_branch_cannot_loop_on_read_move_or_delete(self):
        item = self.node("独立节点")
        table = self.concrete("study.mindmap", "nodes")
        with self.host.transaction() as con:
            con.execute(f"INSERT INTO {table}(id,parent_id,title) VALUES ('bad','bad','循环')")
        with self.assertRaisesRegex(ValueError, "存在循环"):
            self.read("study.mindmap", "node.list", root_id="bad")
        with self.assertRaisesRegex(ValueError, "存在循环"):
            self.call("study.mindmap", "node.move", this=item["id"], anchor_id="bad", zone="inside")
        with self.assertRaisesRegex(ValueError, "存在循环"):
            self.call("study.mindmap", "node.delete", this="bad", mode="recursive")
        self.assertIsNone(self.nodes()["独立节点"]["parent_id"])

    def test_create_edit_move_and_delete_nodes(self):
        root = self.node("线性代数")
        first = self.node("矩阵", parent_id=root["id"])
        second = self.node("行列式", parent_id=root["id"])
        self.call("study.mindmap", "node.edit", this=second["id"], content_md="按行展开")
        drop = self.drop_node(second["id"], first["id"], "before", "m1")
        self.assertEqual(drop["interaction"], "study.mindmap.nodeCard>study.mindmap.nodeCard:drop:node.move")
        children = sorted((row for row in self.nodes().values() if row["parent_id"] == root["id"]), key=lambda row: row["sort_order"])
        self.assertEqual([row["title"] for row in children], ["行列式", "矩阵"])
        self.drop_node(first["id"], second["id"], "inside", "m2")
        self.assertEqual(self.nodes()["矩阵"]["parent_id"], second["id"])
        with self.assertRaisesRegex(ValueError, "自身或其后代"):
            self.call("study.mindmap", "node.move", this=second["id"], anchor_id=first["id"], zone="inside")
        self.host.gesture({"gesture": "drop", "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": first["id"]},
                           "target": {"plugin": "study.mindmap", "module": "canvas"}, "values": {"zone": "root"}}, request_id="m3")
        self.assertIsNone(self.nodes()["矩阵"]["parent_id"])
        self.call("study.mindmap", "node.delete", this=root["id"], mode="self")
        self.assertIsNone(self.nodes()["行列式"]["parent_id"], "children move up")
        self.assertNotIn("线性代数", self.nodes())


class MindmapWithOthers(MindmapCase):
    def setUp(self):
        super().setUp()
        for plugin in ("study.tasks", "study.mindmap", "study.pomodoro", "study.stopwatch"):
            self.host.install(plugin)
        self.host.seed(PRESET["confirm"])

    def test_a_task_attached_to_a_node_is_seen_from_both_sides(self):
        node = self.node("第三章")
        item = self.task("做第三章习题")
        attached = self.host.gesture({"gesture": "attach", "source": {"plugin": "study.tasks", "module": "taskCard", "key": item["id"]},
                                      "target": {"plugin": "study.mindmap", "module": "nodeCard", "key": node["id"]}},
                                     request_id="a1")
        self.assertEqual(attached["kept"], [{"attachable": "tasks", "owner": node["id"], "source": item["id"]}])
        self.assertEqual(self.read("study.tasks", "task.get", this=item["id"])["item"]["title"], "做第三章习题",
                         "the task plugin is not touched")
        shown = json.loads(self.nodes()["第三章"]["tasks"])
        self.assertEqual([(entry["key"], entry["title"], entry["state"]) for entry in shown], [(item["id"], "做第三章习题", "ok")])
        self.assertEqual([(ref["plugin"], ref["key"]) for ref in self.host.referenced_by("study.tasks", "tasks", item["id"])],
                         [("study.mindmap", node["id"])])

    def test_a_node_dropped_on_the_timers_is_referenced(self):
        node = self.node("复习错题")
        board = self.host.gesture({"gesture": "drop", "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": node["id"]},
                                   "target": {"plugin": "study.pomodoro", "module": "timer"}}, request_id="p1")
        self.assertEqual(board["prefill"]["subject"], {"title": "复习错题"})
        session = self.host.call("study.pomodoro", "timer.start", args={"subject": board["prefill"]["subject"]},
                                 request_id="p2", board=board["board"])["value"]["session"]
        current = self.read("study.pomodoro", "timer.state")["current"]
        self.assertEqual((current["id"], current["subject__plugin"], current["subject__title"]),
                         (session["id"], "study.mindmap", "复习错题"))
        self.host.gesture({"gesture": "drop", "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": node["id"]},
                           "target": {"plugin": "study.stopwatch", "module": "stopwatch"}}, request_id="s1")
        root = self.read("study.stopwatch", "watch.state")["current"]
        self.assertEqual(root["subject__title"], "复习错题")
        owners = {ref["plugin"] for ref in self.host.referenced_by("study.mindmap", "nodes", node["id"])}
        self.assertEqual(owners, {"study.pomodoro", "study.stopwatch"})

    def test_old_links_come_in_as_references_once(self):
        node, item = self.node("概率"), self.task("背公式")
        result = self.host.adopt_references(ATTACH, [(node["id"], item["id"]), (node["id"], "gone")])
        self.assertEqual((result["adopted"], result["skipped"]), (1, [[node["id"], "gone"]]))
        self.assertEqual(self.host.adopt_references(ATTACH, [(node["id"], item["id"])])["adopted"], 0, "a second run adds nothing")
        self.assertEqual(len(json.loads(self.nodes()["概率"]["tasks"])), 1)


class Table66(PilotCase):
    """Redesign 6.6: the preset and the derived candidates together give every row of the table."""

    def test_every_registration_of_6_6_takes_effect(self):
        self.host.install("study.tasks")
        tasks = self.concrete("study.tasks", "tasks")
        categories = self.concrete("study.tasks", "categories")
        self.host.install("study.calendar", bind={"events": tasks})
        self.host.install("study.pomodoro", bind={"projects": categories})
        for plugin in ("study.stopwatch", "study.mindmap"):
            self.host.install(plugin)
        seeded = self.host.seed(PRESET["confirm"])
        self.assertEqual(sorted(seeded), sorted(spec["id"] for spec in PRESET["confirm"]
                                               if spec["target"]["plugin"] in self.host.available))
        with closing(self.host.connect()) as con:
            effective = {spec["id"] for spec in self.host.interactions(con, effective_only=True)}
        self.assertLessEqual(set(seeded), effective)
        for own in ("study.calendar.eventBlock:stretch:event.resize",
                    "study.mindmap.nodeCard>study.mindmap.nodeCard:drop:node.move",
                    "study.tasks.taskCard>study.tasks.taskCard:drop:task.reorder",
                    "study.tasks.categoryChip>study.tasks.taskCard:attach:task.assignCategory"):
            self.assertIn(own, effective, "in-plugin interactions are confirmed at install")
        derived = {item["id"] for item in self.host.candidates()}
        self.assertIn("study.tasks.taskCard>study.calendar.timeGrid:drop:event.place", derived)
        self.assertIn("study.tasks.taskCard>study.mindmap.nodeCard:attach:tasks", derived)


class ReviewKeepsTheCards(MindmapCase):
    def test_cards_and_nodes_share_one_table_without_seeing_each_other(self):
        self.host.install("study.mindmap")
        nodes = self.concrete("study.mindmap", "nodes")
        self.host.install("study.review", bind={"cards": nodes})
        chapter = self.node("集合")
        card = self.call("study.review", "card.create", title="空集是什么", content_md="没有元素的集合", parent_id=chapter["id"])
        self.assertEqual(set(self.nodes()), {"集合"}, "the mind map shows nodes, not cards")
        due = self.read("study.review", "review.due", now="2100-01-01 00:00:00")["cards"]
        self.assertEqual([row["id"] for row in due], [card["id"]])
        rated = self.call("study.review", "review.rate", this=card["id"], rating=3)
        self.assertEqual(rated["reps"], 1)
        self.assertEqual(len(self.rows(f"SELECT * FROM {self.concrete('study.review', 'log')}")), 1, "only a rating writes a record")
        with self.assertRaisesRegex(ValueError, "分支下还有卡片"):
            self.call("study.mindmap", "node.delete", this=chapter["id"], mode="recursive")
        with closing(self.host.connect()) as con, self.assertRaisesRegex(sqlite3.IntegrityError, "节点不能挂在卡片下面"):
            con.execute(f"INSERT INTO {nodes}(id,parent_id,title) VALUES ('x',?,'子')", (card["id"],))


if __name__ == "__main__":
    unittest.main()
