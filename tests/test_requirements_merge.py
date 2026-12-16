"""REQ-SPEC-005: preview changes against the last common requirement tree."""

import json
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tooling"))
from requirements_sql import export_sql, import_sql
from requirements_core import RequirementNode, RequirementTree, parse_metadata, update_metadata
from requirements_merge import merge_trees


A, B, C, D = ("REQ-TEST-00" + number for number in "1234")


def node(identifier, parent=None, position=0):
    content = f"```yaml\nreq_id: {identifier}\nparent: {parent or '示例'}\n```\n\n正文\n"
    return RequirementNode(identifier, parent, position, identifier, content, "origin-" + identifier)


def moved(item, parent, position=0):
    return replace(item, parent_req_id=parent, position=position,
                   content_md=update_metadata(item.content_md, parent=parent or "示例"))


def tree(*nodes):
    return RequirementTree("示例", "", "root", nodes)


class RequirementsMergeTests(unittest.TestCase):
    def test_disjoint_edits_preserve_both_and_move_updates_parent_metadata(self):
        a, b = node(A), node(B, position=1)
        c = node(C, A)
        base = tree(a, b, c)
        local = tree(a, b, moved(c, B))
        remote_body = c.content_md.replace("正文", "图谱改过正文")
        remote = tree(replace(a, title="改过标题"), b, replace(c, content_md=remote_body))

        result = merge_trees(base, local, remote)
        self.assertFalse(result.conflicts)
        result_nodes = {item.req_id: item for item in result.tree.nodes}
        self.assertEqual(result_nodes[A].title, "改过标题")
        self.assertIn("图谱改过正文", result_nodes[C].content_md)
        self.assertEqual(result_nodes[C].parent_req_id, B)
        self.assertEqual(parse_metadata(result_nodes[C].content_md)["parent"], B)

    def test_same_field_and_conflicting_moves_report_both_sides(self):
        a, b, c = node(A), node(B, position=1), node(C, position=2)
        d = node(D, A)
        result = merge_trees(tree(a, b, c, d), tree(a, b, c, moved(replace(d, title="左"), B)),
                             tree(a, b, c, moved(replace(d, title="右"), C)))
        self.assertIsNone(result.tree)
        self.assertEqual([(item.req_id, item.kind, item.field, item.local, item.remote) for item in result.conflicts],
                         [(D, "edit", "title", "左", "右"), (D, "move", "parent_req_id", B, C)])

    def test_deletion_requires_marker_and_conflicts_with_edit_or_move(self):
        a, b, c = node(A), node(B, position=1), node(C, A)
        base = tree(a, b, c)
        local = tree(a, b)
        self.assertEqual(merge_trees(base, local, base).tree, base)
        self.assertEqual(merge_trees(base, local, base, local_deleted=[C]).tree, local)
        self.assertEqual(merge_trees(base, local, local, local_deleted=[C], remote_deleted=[C]).tree, local)
        for updated, kind in ((replace(c, title="改过"), "delete-edit"), (moved(c, B), "delete-move")):
            with self.subTest(kind=kind):
                result = merge_trees(base, local, tree(a, b, updated), local_deleted=[C])
                self.assertIsNone(result.tree)
                self.assertEqual(result.conflicts[0].kind, kind)
        with self.assertRaisesRegex(ValueError, "不能同时声明删除"):
            merge_trees(base, base, base, local_deleted=[C])
        with self.assertRaisesRegex(ValueError, "不存在于共同版本"):
            merge_trees(base, local, base, local_deleted=[D])

    def test_deletion_reports_a_surviving_structured_reference(self):
        a, b = node(A), node(B, position=1)
        a = replace(a, content_md=update_metadata(a.content_md, depends_on=[B]))
        result = merge_trees(tree(a, b), tree(a), tree(a, b), local_deleted=[B])
        self.assertIsNone(result.tree)
        self.assertEqual((result.conflicts[0].req_id, result.conflicts[0].kind), (A, "delete-reference"))

    def test_new_ids_merge_without_copying_local_storage_ids(self):
        a, b, c = node(A), node(B, position=1), node(C, position=1)
        base = tree(a)
        result = merge_trees(base, tree(a, b), tree(a, c))
        by_id = {item.req_id: item for item in result.tree.nodes}
        self.assertEqual(set(by_id), {A, B, C})
        self.assertIsNone(by_id[B].source_node_id)
        self.assertEqual(by_id[C].source_node_id, c.source_node_id)
        self.assertEqual(merge_trees(base, tree(a, b), tree(a, b)).tree, tree(a, b))
        conflict = merge_trees(base, tree(a, b), tree(a, replace(b, title="不同内容")))
        self.assertIsNone(conflict.tree)
        self.assertEqual((conflict.conflicts[0].req_id, conflict.conflicts[0].kind), (B, "new-id"))

    def test_two_valid_input_trees_can_merge_into_a_cycle_or_an_orphan(self):
        a, b = node(A), node(B, position=1)
        base = tree(a, b)
        one = tree(replace(b, position=0), moved(a, B))
        two = tree(a, moved(b, A))
        result = merge_trees(base, one, two)
        self.assertIsNone(result.tree)
        self.assertEqual(result.conflicts[0].kind, "structure")
        self.assertIn("父子环", result.conflicts[0].message)
        result = merge_trees(base, tree(a), tree(a, b, node(C, B)), local_deleted=[B])
        self.assertIsNone(result.tree)
        self.assertIn("缺少父节点", result.conflicts[0].message)

    def test_relative_order_is_checked_without_treating_renumbering_as_a_move(self):
        a, b, c = node(A), node(B, position=1), node(C, position=2)
        base = tree(a, b, c)
        removed = tree(a, replace(c, position=1))
        new_first = tree(node(D), replace(a, position=1), replace(b, position=2), replace(c, position=3))
        result = merge_trees(base, removed, new_first, local_deleted=[B])
        self.assertFalse(result.conflicts)
        self.assertEqual([item.req_id for item in result.tree.nodes], [D, A, C])
        local = tree(replace(b, position=0), replace(a, position=1), c)
        remote = tree(a, replace(c, position=1), replace(b, position=2))
        result = merge_trees(base, local, remote)
        self.assertIsNone(result.tree)
        self.assertEqual(result.conflicts[0].field, "sibling_order")

    def test_independent_reorderings_and_partial_snapshots_keep_other_siblings_in_place(self):
        a, b, c, d = (node(identifier, position=index) for index, identifier in enumerate((A, B, C, D)))
        base = tree(a, b, c, d)
        left = tree(replace(b, position=0), replace(a, position=1), c, d)
        right = tree(a, b, replace(d, position=2), replace(c, position=3))
        self.assertEqual([item.req_id for item in merge_trees(base, left, right).tree.nodes], [B, A, D, C])
        partial = tree(*left.nodes[:-1])
        self.assertEqual([item.req_id for item in merge_trees(base, partial, base).tree.nodes], [B, A, C, D])

    def test_preview_cli_emits_sql_only_for_checked_result_and_reports_conflict(self):
        a = node(A)
        base, local, remote = tree(a), tree(replace(a, title="本地改动")), tree(a)
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            arguments = []
            for name, item in (("base", base), ("local", local), ("remote", remote)):
                path = folder / f"{name}.sql"
                path.write_bytes(export_sql(item).encode("utf-8"))
                arguments.append(str(path))
            target = folder / "merged.sql"
            command = [sys.executable, "-X", "utf8", str(ROOT / "tooling/requirements_sync.py"),
                       "preview", *arguments, "--merged-sql", str(target)]
            clean = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", check=True)
            self.assertEqual(json.loads(clean.stdout)["changes"]["edit"], {A: ["title"]})
            self.assertEqual(import_sql(target.read_bytes().decode("utf-8")), local)
            target.unlink()
            (folder / "remote.sql").write_bytes(export_sql(tree(replace(a, title="图谱改动"))).encode("utf-8"))
            conflict = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(conflict.returncode, 2, conflict.stderr)
            self.assertEqual(json.loads(conflict.stdout)["conflicts"][0]["remote"], "图谱改动")
            self.assertFalse(target.exists())
