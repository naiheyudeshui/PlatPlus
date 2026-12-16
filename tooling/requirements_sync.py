"""Preview a requirements merge offline using a common version (REQ-SPEC-002/005)."""

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from requirements_sql import export_sql, import_sql
from requirements_core import tree_from_snapshot
from requirements_markdown import export_markdown, import_markdown
from requirements_merge import merge_trees


def read_tree(path):
    data = path.read_bytes()
    if path.suffix.lower() == ".sql":
        return import_sql(data.decode("utf-8"))
    if path.suffix.lower() == ".json":
        return tree_from_snapshot(json.loads(data))
    if path.suffix.lower() == ".md":
        return import_markdown(data.decode("utf-8"))
    raise ValueError(f"{path}：请选择单树 SQL、需求 Markdown 导出或 JSON 快照")


def describe_changes(remote, merged):
    """Measure the changes that would need to reach the remote tree."""
    before = {node.req_id: node for node in remote.nodes}
    after = {node.req_id: node for node in merged.nodes}
    edited = {}
    for identifier in sorted(before.keys() & after.keys()):
        fields = [field for field in ("title", "content_md", "parent_req_id", "position")
                  if getattr(before[identifier], field) != getattr(after[identifier], field)]
        if fields:
            edited[identifier] = fields
    return {"root": [field for field in ("title", "content_md")
                     if getattr(remote, field) != getattr(merged, field)],
            "add": sorted(after.keys() - before.keys()), "edit": edited,
            "delete": sorted(before.keys() - after.keys())}


def main():
    parser = argparse.ArgumentParser(description="使用共同版本预览需求三方合并")
    commands = parser.add_subparsers(dest="command", required=True)
    preview = commands.add_parser("preview", help="比较本地副本和图谱副本的变更")
    for source, help_text in (("base", "上次同步时的共同版本"), ("local", "本地编辑后的副本"),
                              ("remote", "当前图谱副本")):
        preview.add_argument(source, type=Path, help=help_text + "（.sql、.md 或 .json）")
    preview.add_argument("--local-delete", action="append", default=[], metavar="REQ_ID",
                         help="本地已明确删除的编号，可重复传入")
    preview.add_argument("--remote-delete", action="append", default=[], metavar="REQ_ID",
                         help="图谱已明确删除的编号，可重复传入")
    preview.add_argument("--merged-sql", type=Path, help="无冲突时将合并草案存入一份新 SQL 文件")
    export = commands.add_parser("export-markdown", help="将一棵树导出为保留编号与层级的 Markdown")
    export.add_argument("input", type=Path)
    export.add_argument("output", type=Path)
    check = commands.add_parser("check-markdown", help="读回需求 Markdown 并检查树")
    check.add_argument("input", type=Path)
    check.add_argument("--output-sql", type=Path, help="把读回的树另存为 SQL 草案")
    args = parser.parse_args()
    try:
        if args.command == "export-markdown":
            tree = read_tree(args.input)
            data = export_markdown(tree).encode("utf-8")
            with args.output.open("xb") as target:
                target.write(data)
            print(f"{tree.title}：导出 {len(tree.nodes)} 个节点")
            return 0
        if args.command == "check-markdown":
            tree = import_markdown(args.input.read_bytes().decode("utf-8"))
            if args.output_sql:
                data = export_sql(tree).encode("utf-8")
                with args.output_sql.open("xb") as target:
                    target.write(data)
            print(f"{tree.title}：读回 {len(tree.nodes)} 个节点")
            return 0
        base, local, remote = map(read_tree, (args.base, args.local, args.remote))
        choices = merge_trees(base, local, remote, local_deleted=args.local_delete, remote_deleted=args.remote_delete)
        report = {"ok": choices.tree is not None, "conflicts": [asdict(conflict) for conflict in choices.conflicts]}
        if choices.tree is not None:
            report["changes"] = describe_changes(remote, choices.tree)
            if args.merged_sql:
                data = export_sql(choices.tree).encode("utf-8")
                with args.merged_sql.open("xb") as output:
                    output.write(data)
                report["mergedSql"] = str(args.merged_sql)
        print(json.dumps(report, ensure_ascii=False, indent=2))
    except (OSError, TypeError, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")
    return 0 if report["ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
