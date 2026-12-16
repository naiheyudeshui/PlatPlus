"""Check the documented help for the first operation covered by REQ-HELP-001."""

import argparse
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from jsonschema import ValidationError
from manifest_v2 import load_plugin
from manuals import install_manuals, manual_help

TASKS = Path("plugins/official/tasks")
PILOT_OPERATIONS = ("task.create",)


def audit_help(plugin, targets):
    """Use the same manifest, Markdown and anchor checks as the running workbench."""
    targets = tuple(targets)
    unknown = sorted(set(targets) - set(plugin.modules) - set(plugin.functions))
    if unknown:
        raise ValueError(f"{plugin.id}：清单中找不到 {', '.join(unknown)}")
    try:
        with closing(sqlite3.connect(":memory:")) as con:
            con.row_factory = sqlite3.Row
            install_manuals(con, {plugin.id: plugin.dir}, lambda _: {*plugin.modules, *plugin.functions})
            topics = {name: manual_help(con, plugin.id, name, None) for name in targets}
    except (OSError, ValueError, ValidationError) as error:
        raise ValueError(f"{plugin.id} docs/manual.json（{', '.join(targets)}）：{error}") from error
    missing = [f"{plugin.id}:{name}" for name, topic in topics.items() if not topic or not topic["anchor"]]
    if missing:
        raise ValueError("以下操作缺少帮助映射或章节锚点：" + "、".join(missing))
    return topics


def main():
    parser = argparse.ArgumentParser(description="检查新增任务的用户帮助映射和章节锚点")
    parser.parse_args()
    try:
        for name, topic in audit_help(load_plugin(ROOT / TASKS), PILOT_OPERATIONS).items():
            print(f"study.tasks:{name} → {topic['pageId']}#{topic['anchor']}")
    except (OSError, ValueError, ValidationError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
