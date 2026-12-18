"""REQ-SPEC-004: move or delete a requirement through the declared host functions."""

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from requirements_core import parse_metadata
from workbench import Workbench
from workbench_plugins import ConflictError


PLUGIN = "study.requirements"


class RequirementsLocalEditsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.host = Workbench(ROOT, Path(temporary.name)).host
        self.tree = self.call("tree.create", request="tree", title="测试")["tree"]["id"]

    def call(self, function, *, request=None, this=None, expected=None, **args):
        return self.host.call(PLUGIN, function, args=args, this=this, expected=expected, request_id=request)["value"]

    def create(self, number, parent=None, content=""):
        identifier = f"REQ-TEST-{number:03d}"
        args = {"parent_id": parent} if parent else {}
        return self.call("requirement.create", request=identifier, req_id=identifier, tree_id=self.tree,
                         title=identifier, content_md=content, **args)["node"]

    def test_listing_preserves_each_branch_and_orders_siblings(self):
        self.create(6)
        root = self.create(4)
        self.create(3, root["req_id"])
        first = self.create(2, root["req_id"])
        self.create(1, first["req_id"])
        rows = self.call("requirement.list", tree_id=self.tree)["nodes"]
        self.assertEqual([row["req_id"] for row in rows],
                         [f"REQ-TEST-{number:03d}" for number in (4, 2, 1, 3, 6)])

    def test_move_keeps_children_and_updates_yaml_and_revision(self):
        first, next_parent = self.create(1), self.create(2)
        item = self.create(3, first["req_id"],
                           "```yaml\nreq_id: REQ-TEST-003\nparent: REQ-TEST-001\n```\n")
        child = self.create(4, item["req_id"])
        with self.assertRaisesRegex(ValueError, "自身或自己的后代"):
            self.call("requirement.move", request="cycle", this=item["req_id"], parent_id=child["req_id"])
        moved = self.call("requirement.move", request="move", this=item["req_id"], expected=item["revision"],
                          parent_id=next_parent["req_id"])["node"]
        self.assertEqual(moved["parent_id"], next_parent["req_id"])
        self.assertEqual(parse_metadata(moved["content_md"])["parent"], next_parent["req_id"])
        with self.assertRaises(ConflictError):
            self.call("requirement.move", request="old", this=item["req_id"], expected=item["revision"])
        rows = {item["req_id"]: item for item in self.call("requirement.list", tree_id=self.tree)["nodes"]}
        self.assertEqual(rows[child["req_id"]]["parent_id"], moved["req_id"])
        self.tree = self.call("tree.create", request="another", title="另一棵树")["tree"]["id"]
        outside = self.create(5)
        with self.assertRaisesRegex(ValueError, "同一棵树"):
            self.call("requirement.move", request="different", this=item["req_id"], parent_id=outside["req_id"])

    def test_delete_preserves_children_structured_references_and_evidence(self):
        parent = self.create(1)
        item = self.create(2, parent["req_id"])
        dependent = self.create(3, content="```yaml\nreq_id: REQ-TEST-003\ndepends_on: [REQ-TEST-002]\n```")
        with self.assertRaisesRegex(ValueError, "请先确认"):
            self.call("requirement.delete", request="unconfirmed", this=item["req_id"], confirm=False)
        with self.assertRaisesRegex(ValueError, "子节点"):
            self.call("requirement.delete", request="parent", this=parent["req_id"], confirm=True)
        with self.assertRaisesRegex(ValueError, "仍引用"):
            self.call("requirement.delete", request="referenced", this=item["req_id"], confirm=True)
        self.call("requirement.edit", request="remove-dependency", this=dependent["req_id"],
                  title=dependent["title"], content_md="")
        source = self.host.call("study.mindmap", "node.create", args={"title": "来源"}, request_id="source")["value"]["node"]
        self.host.gesture({"gesture": "drop",
                           "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": source["id"]},
                           "target": {"plugin": PLUGIN, "module": "requirement", "key": item["req_id"]}},
                          request_id="drop")
        with self.assertRaisesRegex(ValueError, "来源关联"):
            self.call("requirement.delete", request="evidence", this=item["req_id"], confirm=True)
        self.assertEqual(self.call("requirement.delete", request="delete", this=dependent["req_id"],
                                   expected=2, confirm=True), {"deleted": dependent["req_id"]})
        self.assertEqual([row["req_id"] for row in self.call("requirement.list", tree_id=self.tree)["nodes"]],
                         [parent["req_id"], item["req_id"]])
