"""Catalog and help are generated together, including their examples and constraints."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tooling"))
from build_component_catalog import build


class ComponentCatalogTests(unittest.TestCase):
    def test_catalog_is_current_and_shared(self):
        rows = build(check=True)
        for key in ("wb.tree-workspace", "wb.plan-card-list", "wb.search-box", "wb.relation-badge"):
            self.assertTrue({"study.requirements", "study.mindmap"} <= set(rows[key]["consumers"]))
        self.assertTrue(all(row["manual"] for row in rows.values()))
        self.assertIn("wb.mode-capsule", rows["wb.toolbar"]["slots"]["right"]["accepts"])
        self.assertNotIn("wb.search-box", rows["wb.toolbar"]["slots"]["right"]["accepts"])

    def fixture(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        base = root / "platform/web/components"
        (root / "platform/system/help/docs").mkdir(parents=True)
        (root / "spec/contracts").mkdir(parents=True)
        shutil.copy(ROOT / "spec/contracts/component.schema.json", root / "spec/contracts")
        source = ROOT / "platform/web/components"
        shutil.copytree(source / "search-box", base / "search-box")
        shutil.copy(source / "README.md", base)
        return root, base / "search-box"

    def test_unlisted_and_stale_examples(self):
        root, folder = self.fixture()
        build(root)
        build(root, check=True)
        with (folder / "README.md").open("a", encoding="utf-8") as file:
            file.write("\n补充说明")
        with self.assertRaisesRegex(ValueError, "与组件源码不一致"):
            build(root, check=True)
        (folder.parent / "unused").mkdir()
        with self.assertRaisesRegex(ValueError, "缺少 component.json"):
            build(root)

    def test_invalid_declarations_and_slots(self):
        root, folder = self.fixture()
        path = folder / "component.json"
        original = json.loads(path.read_bytes())
        for change, failure in [
            ({"unexpected": "code"}, ValidationError),
            ({"entry": "../outside.mjs"}, ValidationError),
            ({"properties": {"key": {"title": "test", "type": "boolean", "default": 2}}}, ValidationError),
            ({"slots": {"top": {"title": "test", "accepts": ["wb.missing"]}}}, ValueError),
            ({"demo": "other"}, ValueError),
        ]:
            with self.subTest(change=change):
                path.write_text(json.dumps({**original, **change}), encoding="utf-8")
                with self.assertRaises(failure):
                    build(root)
        path.write_text(json.dumps(original), encoding="utf-8")
        (folder / "examples.mjs").unlink()
        with self.assertRaisesRegex(ValueError, "样例"):
            build(root)
