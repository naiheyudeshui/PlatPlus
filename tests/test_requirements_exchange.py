"""REQ-SPEC-003/005/006: validate metadata, structure and the SQL exchange preview."""

import json
import sqlite3
import sys
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tooling"))
from requirements_sql import export_sql, import_sql
from requirements_markdown import export_markdown, import_markdown
from requirements_core import (RequirementNode, RequirementTree, append_discussion, discussion_rounds,
                               migrate_open_question, new_question, parse_metadata, tree_from_snapshot, validate_tree)


def node(id, parent=None, position=0):
    content = f"```yaml\nreq_id: {id}\nextra: {{units: [1, 2]}}\n```\n作者说 '保留';\n"
    return RequirementNode(id, parent, position, id, content)


class RequirementsExchangeTests(unittest.TestCase):
    def test_rounds_preserve_the_previous_exchange_and_stay_open_until_conclusion(self):
        content = new_question("Q-SPEC-020", "REQ-SPEC-001", "新来源从哪里选？")
        content = append_discussion(content, "reply", "需要先解释。\n\n```md\n## 第 8 轮\n```", 1)
        with self.assertRaisesRegex(ValueError, "已有内容"):
            append_discussion(content, "reply", "覆盖追问", 1)
        content = append_discussion(content, "response", "宿主返回来源编号。", 1)
        first_round = discussion_rounds(content)[0]
        content = append_discussion(content, "next", "是否采用窗格来源？", 1)
        self.assertEqual(discussion_rounds(content)[0], first_round)
        self.assertEqual(parse_metadata(content)["status"], "OPEN")
        with self.assertRaisesRegex(ValueError, "轮次已变化"):
            append_discussion(content, "reply", "采用。", 1)
        content = append_discussion(content, "reply", "确认按窗格来源。", 2)
        content = append_discussion(content, "response", "记录决定。", 2)
        content = append_discussion(content, "conclusion", "按落点窗格来源执行。", 2)
        self.assertEqual(parse_metadata(content)["status"], "RESOLVED")
        self.assertIn("## 结论\n\n按落点窗格来源执行。", content)
        tree = RequirementTree("需求", "", None, (replace(node("Q-SPEC-020"), content_md=content),))
        self.assertEqual(import_sql(export_sql(tree)), tree)
        with self.assertRaisesRegex(ValueError, "连续编号"):
            discussion_rounds(content.replace("## 第 2 轮", "## 第 3 轮"))

    def test_converting_an_open_legacy_question_keeps_multiline_reply(self):
        content = ("```yaml\nreq_id: Q-SPEC-020\nnode_type: QUESTION\nstatus: OPEN\n"
                   "question: 怎么选表？\nanswer: |\n  先问一句\n  能否继续？\ndecision: A\n```\n"
                   "## 背景\n\n两张表。\n")
        updated = migrate_open_question(content)
        self.assertNotIn("answer", parse_metadata(updated))
        self.assertEqual(discussion_rounds(updated)[0]["reply"], "先问一句\n能否继续？\n\n原记录中的选择为 A。")
        self.assertEqual(migrate_open_question(updated), updated)

    def test_first_yaml_block_preserves_multiline_answers_and_unknown_fields(self):
        content = "````md\n```yaml\nexample_only: true\n```\n````\n"
        content += "~~~yaml\nreq_id: Q-SPEC-010\nanswer: |\n  第一行\n  第二行\nextra: [a, b]\n~~~\n"
        content += "```yaml\nreq_id: Q-SPEC-011\n```\n"
        self.assertEqual(parse_metadata(content), {
            "req_id": "Q-SPEC-010", "answer": "第一行\n第二行\n", "extra": ["a", "b"]
        })
        self.assertIsNone(parse_metadata("旧节点的正文"))

    def test_bad_yaml_reports_its_location(self):
        for body in ("req_id: [", "req_id: Q-SPEC-010\nreq_id: Q-SPEC-011", "other: true"):
            with self.subTest(body=body), self.assertRaisesRegex(ValueError, "第 2 行"):
                parse_metadata(f"标题\n```yaml\n{body}\n```\n")

    def test_invalid_tree_has_explicit_reason(self):
        a, b = node("REQ-SPEC-001"), node("REQ-SPEC-002")
        cases = (
            ((a, a), "重复 req_id"),
            ((replace(a, parent_req_id=b.req_id),), "缺少父节点"),
            ((replace(a, parent_req_id=a.req_id),), "自身"),
            ((replace(a, parent_req_id=b.req_id), replace(b, parent_req_id=a.req_id)), "父子环"),
            ((a, b), "兄弟节点顺序"),
            ((replace(a, content_md=b.content_md),), "不一致"),
        )
        for nodes, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                validate_tree(RequirementTree("需求", "", None, nodes))

    def test_roundtrip_public_sample_without_losing_markdown(self):
        from requirements_transfer import bundle_snapshot
        seed = json.loads((ROOT / "examples/repo-workbench/seed.json").read_bytes())
        snapshot = bundle_snapshot(seed, "public-example")
        tree = tree_from_snapshot(snapshot)
        exported = export_sql(tree)
        result = import_sql(exported)
        self.assertEqual(result, replace(tree, nodes=validate_tree(tree)))
        self.assertEqual(len(result.nodes), len(snapshot["nodes"]) - 1)
        self.assertEqual(export_sql(replace(tree, nodes=tree.nodes[::-1])), exported)
        with closing(sqlite3.connect(":memory:")) as con:
            con.execute("PRAGMA foreign_keys = ON")
            con.executescript(exported)
            self.assertEqual(con.execute("SELECT count(*) FROM requirement_node").fetchone(), (len(tree.nodes),))
            self.assertEqual(con.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_quotes_sql_like_text_and_empty_tree(self):
        empty = RequirementTree("需求", "原样保留 '正文'", None, ())
        content = empty.content_md + "\n');\nDROP TABLE requirement_tree;\n"
        full = replace(empty, nodes=(replace(node("REQ-SPEC-001"), title="非 ASCII ① '引号'"),),
                       content_md=content)
        self.assertEqual(import_sql(export_sql(empty)), empty)
        self.assertEqual(import_sql(export_sql(full)), full)
        with self.assertRaisesRegex(ValueError, "INSERT INTO requirement_node"):
            import_sql(export_sql(full) + "DROP TABLE requirement_tree;\n")
        with self.assertRaisesRegex(ValueError, "SQL 第 1 行"):
            import_sql(export_sql(full).replace("CREATE TABLE", "CREATE TEMP TABLE", 1))

    def test_markdown_roundtrip_keeps_hierarchy_exact_content_and_source(self):
        parent = replace(node("REQ-SPEC-001"), title=r"任务 `参数` [测试] # \\")
        child = node("REQ-SPEC-002", parent.req_id)
        body = "## 正文\n\n<!-- platplus-end -->\n\n连续多行\n"
        child = replace(child, content_md=child.content_md + body, source_node_id="nchild")
        tree = RequirementTree("一棵需求树", "<!-- platplus-end- -->", "nroot", (parent, child),
                               "http://example.invalid", "config", "树")
        markdown = export_markdown(tree)
        self.assertIn("# 一棵需求树", markdown)
        self.assertEqual(import_markdown(markdown), tree)
        with self.assertRaisesRegex(ValueError, "结束标记"):
            import_markdown(markdown.rsplit("<!-- platplus-end-- -->", 1)[0])
