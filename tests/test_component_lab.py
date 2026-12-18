"""HTTP contracts for the component lab, with no access to installed workspace data."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend"), str(ROOT / "examples")]

from file_assets import FileAssets
from server import create_server
from workbench import TOOL_SERVICES
from workbench_app import configure


LAB = "official.component-lab"
DESIGNS = "/api/component-lab/designs"
OPEN = "/api/component-lab/workspace"
CLOSE = "/api/component-lab/close"
EXPORT = "/api/repository-bundles/export"
EXAMPLE = {"id": "sample", "name": "项目", "revision": 0,
           "design": {"schema": "platplus.design/v1", "id": "demo.project", "name": "项目", "blocks": []}}
GET = object()


class ComponentLab(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        _, profile, assembly = configure("repo-workbench")
        server = create_server(0, root=ROOT, data_dir=Path(folder.name), profile=profile, assembly=assembly)
        thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.parent = f"http://127.0.0.1:{server.server_port}"
        self.preview = server.RequestHandlerClass.preview

    def request(self, path, data=GET, *, url=None, plugin=LAB, pane="pane1", origin=None, status=200):
        url = url or self.parent
        headers = {"Content-Type": "application/json", "Origin": origin or url}
        if plugin:
            headers["X-PlatPlus-Plugin"] = plugin
        if pane:
            headers["X-PlatPlus-Instance"] = pane
        body = None if data is GET else json.dumps(data).encode()
        try:
            response = urlopen(Request(url + path, data=body, headers=headers), timeout=15)
        except HTTPError as exc:
            response = exc
        with response:
            result = json.load(response)
            if status is None:
                return response.code, result
            self.assertEqual(response.code, status, (path, result))
            return result

    def test_requires_lab_pane_and_same_origin(self):
        for plugin, pane in [(None, None), (LAB, None), (None, "pane1"), ("study.mindmap", "pane1")]:
            for path, body in [(DESIGNS, GET), (DESIGNS, EXAMPLE), (OPEN, {}), (CLOSE, {})]:
                with self.subTest(plugin=plugin, pane=pane, path=path):
                    self.request(path, body, plugin=plugin, pane=pane, status=403)
        for path, body in [(DESIGNS, EXAMPLE), (OPEN, {}), (CLOSE, {})]:
            self.request(path, body, origin="http://example.invalid", status=403)
        self.assertEqual(self.request(DESIGNS)["designs"], [])
        self.assertIsNone(self.preview.server)

    def test_design_and_preview_grants_are_separate(self):
        with patch.dict(TOOL_SERVICES, {LAB: {"components.design"}}):
            self.request(DESIGNS, EXAMPLE)
            self.request(OPEN, {}, status=403)
            self.request(CLOSE, {}, status=403)
        with patch.dict(TOOL_SERVICES, {LAB: {"components.preview"}}):
            self.request(DESIGNS, status=403)
            self.request(DESIGNS, EXAMPLE, status=403)
        self.assertIsNone(self.preview.server)

    def test_settings_route_cannot_bypass_design_permissions_or_revision_check(self):
        original = self.request(DESIGNS, EXAMPLE)
        raw = "/api/platform/files/settings/plugin.official.component-lab.designs"
        for payload in (GET, {"value": {}, "expectedRevision": 1}):
            self.request(raw, payload, status=403)
            self.request(raw, payload, plugin=None, pane=None, status=403)
            self.request(raw.replace(".", "%2E"), payload, plugin=None, pane=None, status=403)
            code, _ = self.request(raw.replace(".", "%252E"), payload, plugin=None, pane=None, status=None)
            self.assertIn(code, (400, 403))
        self.assertEqual(self.request(DESIGNS), original)

    def test_reject_invalid_design_inputs(self):
        invalid = [{"id": " "}, {"id": "x" * 101}, {"name": ""}, {"name": "x" * 201},
                   {"design": []}, {"revision": True}, {"revision": "0"}, {"remove": True}]
        for body in [None, [], {}] + [{**EXAMPLE, **change} for change in invalid]:
            with self.subTest(body=body):
                self.request(DESIGNS, body, status=400)
        self.assertEqual(self.request(DESIGNS)["designs"], [])

    def test_imported_layout_cannot_claim_a_workspace_file_or_register_unknown_controls(self):
        search = {"key": "box", "id": "wb.search-box", "version": "1.0.0", "slots": {},
                  "layout": {"width": 50}, "props": {"fill": True}}
        design = {**EXAMPLE["design"], "blocks": [search]}
        image = {"kind": "asset", "assetId": "02564009-27f6-45e9-b4fa-e4c436e9726b"}
        invalid = [{**design, "image": image}, *({**design, "blocks": [{**search, **change}]} for change in [
            image, {"props": {"placeholder": image}}, {"props": image}, {"treeTarget": "missing"},
            {"slots": {"image": image}}, {"layout": {"width": 0}}, {"id": "wb.unknown"}])]
        with patch.object(FileAssets, "save_setting") as save:
            for layout in invalid:
                self.request(DESIGNS, {**EXAMPLE, "design": layout}, status=400)
            save.assert_not_called()
        result = self.request(DESIGNS, {**EXAMPLE, "design": design})
        self.assertEqual(result["designs"][0]["design"], design)

    def test_revisions_are_per_design_and_not_reused_after_removal(self):
        first, = self.request(DESIGNS, EXAMPLE)["designs"]
        self.assertGreater(first["revision"], 0)
        self.request(DESIGNS, EXAMPLE, pane="pane2", status=409)
        self.request(DESIGNS, {**EXAMPLE, "id": "other"}, pane="pane2")
        saved = self.request(DESIGNS, {**first, "name": "项目新版"})["designs"]
        second = next(item for item in saved if item["id"] == first["id"])
        self.assertGreater(second["revision"], first["revision"])
        self.request(DESIGNS, first, pane="pane2", status=409)
        self.request(DESIGNS, {**first, "remove": True}, pane="pane2", status=409)
        self.assertEqual(self.request(DESIGNS, pane="pane2")["designs"], saved)
        kept = self.request(DESIGNS, {**second, "remove": True})["designs"]
        self.assertEqual([item["id"] for item in kept], ["other"])
        self.request(DESIGNS, second, pane="pane2", status=409)
        self.request(DESIGNS, EXAMPLE)
        self.request(DESIGNS, first, pane="pane2", status=409)

    def test_simultaneous_writes_keep_only_the_winning_edit(self):
        first, = self.request(DESIGNS, EXAMPLE)["designs"]
        ready = threading.Barrier(2, timeout=10)
        save = FileAssets.save_setting

        def after_both_read(*args, **kwargs):
            ready.wait()
            return save(*args, **kwargs)

        def edit(pane):
            return self.request(DESIGNS, {**first, "name": pane}, pane=pane, status=None)

        with patch.object(FileAssets, "save_setting", after_both_read), ThreadPoolExecutor(2) as pool:
            results = list(pool.map(edit, ["pane1", "pane2"]))
        self.assertCountEqual([code for code, _ in results], [200, 409])
        self.assertEqual(self.request(DESIGNS), dict(results)[200])

    def test_isolated_workspace_lifecycle(self):
        before = self.request(EXPORT, plugin=None, pane=None)["plugins"]
        original = self.request(DESIGNS, EXAMPLE)
        child = self.request(OPEN, {})["url"].rstrip("/")
        folder = Path(self.preview.folder.name)
        self.assertTrue(folder.exists())
        self.assertEqual(self.request(OPEN, {})["url"], child + "/")
        self.assertEqual(self.request("/api/health", url=child)["profile"]["id"], "component-lab-sandbox")
        sample = self.request(EXPORT, url=child, plugin=None, pane=None)["plugins"]
        self.assertEqual([n["title"] for n in sample["study.mindmap"]["nodes"]], ["项目开发"])
        self.assertEqual([n["req_id"] for n in sample["study.requirements"]["nodes"]], ["REQ-LAB-001"])
        self.assertEqual(self.request(DESIGNS, url=child)["designs"], [])
        self.request(DESIGNS, {**EXAMPLE, "name": "临时设计"}, url=child)
        self.request(OPEN, {}, url=child, status=400)
        self.request(CLOSE, {}, status=400)
        self.request(CLOSE, {}, url=child, plugin="study.mindmap", status=403)
        self.assertTrue(self.request(CLOSE, {}, url=child)["closed"])
        limit = time.monotonic() + 5
        while folder.exists() and time.monotonic() < limit:
            time.sleep(0.02)
        self.assertFalse(folder.exists())
        self.assertEqual(self.request(DESIGNS), original)
        self.assertEqual(self.request(EXPORT, plugin=None, pane=None)["plugins"], before)

    def test_idle_workspace_expires(self):
        child = self.request(OPEN, {})["url"].rstrip("/")
        folder = Path(self.preview.folder.name)
        self.preview.timer.cancel()
        active = self.preview.server.RequestHandlerClass.preview
        active.last_seen -= 901
        self.request(DESIGNS, EXAMPLE, url=child)
        self.preview._expire()
        self.assertTrue(folder.exists())
        self.preview.timer.cancel()
        active.last_seen -= 901
        self.preview._expire()
        self.assertIsNone(self.preview.server)
        self.assertFalse(folder.exists())
