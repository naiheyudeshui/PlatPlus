"""Exercise the generated contract, help resolution and staleness safeguards."""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tooling"))
from build_dev_manual import AGENT_HELP, ARCHITECTURE, FUNCTION, INDEX, REQ_LINK, TEST_SOURCE, check_generated
from help_audit import TASKS, audit_help
from jsonschema import Draft202012Validator
from manifest_v2 import load_plugin
from workbench import Workbench


class TaskDocumentationTests(unittest.TestCase):
    def test_generated_example_can_be_submitted_to_the_workbench(self):
        check_generated()
        descriptor = json.loads((ROOT / AGENT_HELP).read_text(encoding="utf-8"))["operations"][0]
        http = descriptor["http"]
        example = http["example"]
        plugin = load_plugin(ROOT / TASKS)
        self.assertEqual(http["bodySchema"]["properties"]["args"], plugin.args_schema(FUNCTION))
        schema = Draft202012Validator(http["bodySchema"])
        schema.validate(example)
        self.assertFalse(schema.is_valid({**example, "args": {"values": {"unexpected": "field"}}}))
        with tempfile.TemporaryDirectory() as directory:
            bench = Workbench(ROOT, Path(directory))
            response = bench.write(http["path"], example)
            self.assertEqual(response["value"]["item"]["title"], "写周报")
            self.assertEqual(response["returned"], response["value"]["item"]["id"])
            self.assertEqual(bench.write(http["path"], example), response)

    def copy_sources(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        shutil.copytree(ROOT / TASKS, root / TASKS)
        for source in (ARCHITECTURE, INDEX, REQ_LINK, TEST_SOURCE):
            (root / source).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / source, root / source)
        return root

    def test_changes_to_source_contract_make_the_reference_stale(self):
        root = self.copy_sources()
        check_generated(root)
        backend = root / TASKS / "backend/tasks.py"
        contents = backend.read_text(encoding="utf-8")
        backend.write_text(contents.replace("去掉首尾空白后保存", "去掉首尾空白后持久化"), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "已过期.*task-create.md"):
            check_generated(root)
        backend.write_text(contents.replace("（REQ-DEV-001）", ""), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "缺少关联 REQ-DEV-001 的 Docstring"):
            check_generated(root)

    def test_audit_identifies_missing_operation_and_anchor(self):
        root = self.copy_sources()
        plugin = load_plugin(root / TASKS)
        self.assertEqual(audit_help(plugin, [FUNCTION])[FUNCTION]["anchor"], "task-title")
        manifest = root / TASKS / "docs/manual.json"
        original = manifest.read_text(encoding="utf-8")
        altered = json.loads(original)
        del altered["help"][FUNCTION]
        manifest.write_text(json.dumps(altered), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, r"study\.tasks:task\.create"):
            audit_help(plugin, [FUNCTION])
        manifest.write_text(original, encoding="utf-8")
        page = root / TASKS / "docs/add.md"
        page.write_text("# 新增任务\n\n## 没有锚点\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "正文缺少声明的章节锚点"):
            audit_help(plugin, [FUNCTION])


if __name__ == "__main__":
    unittest.main()
