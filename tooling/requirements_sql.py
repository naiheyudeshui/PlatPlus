"""Export and validate the draft single-tree SQL exchange format (REQ-SPEC-003)."""

import argparse
import json
import re
import sys
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from requirements_core import RequirementNode, RequirementTree, tree_from_snapshot, validate_tree


DDL = (ROOT / "platform/schema/requirements-exchange-preview.sql").read_text(encoding="utf-8").rstrip() + "\n"
ROOT_INSERT = "INSERT INTO requirement_tree VALUES ("
NODE_INSERT = "INSERT INTO requirement_node VALUES ("
SQL_TEXT = re.compile(r"'(?:[^'\x00]|'')*'")
SQL_UINT = re.compile(r"0|[1-9][0-9]{0,17}")


def sql_literal(value):
    if value is None:
        return "NULL"
    if type(value) is int:
        return str(value)
    if "\0" in value:
        raise ValueError("SQL 文本字段不能包含空字符")
    return "'" + value.replace("'", "''") + "'"


def insert(prefix, values):
    return prefix + ", ".join(map(sql_literal, values)) + ");\n"


def export_sql(tree):
    """Serialize validated nodes in deterministic parent-first order."""
    nodes = validate_tree(tree)
    result = [DDL, insert(ROOT_INSERT, (1, tree.title, tree.content_md, tree.source_node_id,
                                       tree.source_url, tree.source_config_id, tree.source_tree_name))]
    for node in nodes:
        result.append(insert(NODE_INSERT, (node.req_id, node.parent_req_id, node.position,
                                           node.title, node.content_md, node.source_node_id)))
    return "".join(result)


class SQLFile:
    def __init__(self, text):
        self.text = text
        self.offset = 0

    def take(self, token):
        if not self.text.startswith(token, self.offset):
            self.fail(f"应为 {token.strip()!r}")
        self.offset += len(token)

    def fail(self, message):
        line = self.text.count("\n", 0, self.offset) + 1
        raise ValueError(f"SQL 第 {line} 行：{message}")

    def row(self, prefix, fields):
        self.take(prefix)
        values = []
        for index, field in enumerate(fields):
            if index:
                self.take(", ")
            if field == "nullable" and self.text.startswith("NULL", self.offset):
                self.take("NULL")
                values.append(None)
                continue
            pattern = SQL_UINT if field == "integer" else SQL_TEXT
            match = pattern.match(self.text, self.offset)
            if match is None:
                self.fail("需要非负整数" if field == "integer" else "需要 SQL 文本值")
            self.offset = match.end()
            literal = match[0]
            values.append(int(literal) if field == "integer" else literal[1:-1].replace("''", "'"))
        self.take(");\n")
        return values


def import_sql(sql):
    """Read the exported statements as data, validate the tree, and return it."""
    file = SQLFile(sql)
    file.take(DDL)
    root_id, title, content, source_id, source_url, config_id, tree_name = file.row(
        ROOT_INSERT, ("integer", "text", "text", "nullable", "nullable", "nullable", "nullable")
    )
    if root_id != 1:
        file.fail("根记录编号必须是 1")
    nodes = []
    while file.offset < len(sql):
        nodes.append(RequirementNode(*file.row(
            NODE_INSERT, ("text", "nullable", "integer", "text", "text", "nullable")
        )))
    tree = RequirementTree(title, content, source_id, tuple(nodes), source_url, config_id, tree_name)
    return replace(tree, nodes=validate_tree(tree))


def main():
    parser = argparse.ArgumentParser(description="预览单棵需求树的 SQL 导出与导入校验")
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser("export", help="从只读快照导出 SQL")
    export.add_argument("snapshot", type=Path)
    export.add_argument("output", type=Path)
    check = commands.add_parser("check", help="读取 SQL 并校验树")
    check.add_argument("input", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "export":
            tree = tree_from_snapshot(json.loads(args.snapshot.read_bytes()))
            sql = export_sql(tree).encode("utf-8")
            with args.output.open("xb") as output:
                output.write(sql)
        else:
            tree = import_sql(args.input.read_bytes().decode("utf-8"))
    except (OSError, TypeError, ValueError, KeyError) as exc:
        parser.exit(1, f"{exc}\n")
    print(f"{tree.title}：{len(tree.nodes)} 个节点，另含需求树根")


if __name__ == "__main__":
    main()
