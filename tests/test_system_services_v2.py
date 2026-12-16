"""Verify the v2 Trigger, Mermaid and file preview services through workbench HTTP."""

import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from server import create_server


TRIGGERS = "official.sqlite-triggers"
MERMAID = "official.mermaid-designer"
VISUALIZER = "official.universal-visualizer"
DIAGRAMS = "/api/platform/files/settings/plugin.official.mermaid-designer.documents"
TASKS = "pp_study_tasks__tasks"


class SystemServicesV2(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "platplus-workbench.sqlite"
        self.server = create_server(0, data_dir=Path(directory.name))
        self.worker = Thread(target=self.server.serve_forever)
        self.worker.start()
        self.addCleanup(self.stop_server)
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()

    def request(self, path, payload=None, *, plugin=None, expect=200, headers=None, raw=False):
        request_headers = {"Origin": self.base, **(headers or {})}
        if plugin is not None:
            request_headers.update({"X-PlatPlus-Plugin": plugin, "X-PlatPlus-Instance": "test-pane"})
        data = payload
        if isinstance(payload, dict):
            data = json.dumps(payload).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        request = Request(self.base + path, data=data, headers=request_headers)
        try:
            response = urlopen(request, timeout=15)
        except HTTPError as error:
            response = error
        with response:
            body = response.read()
            self.assertEqual(response.status, expect, body[:300])
            return body if raw else json.loads(body)

    def uninstall(self, plugin):
        self.request("/api/v2/uninstall", {"plugin": plugin, "requestId": f"uninstall-{plugin}"})

    def test_trigger_capabilities_keep_preview_commit_and_audit(self):
        sql = (f"CREATE TRIGGER v2_note AFTER UPDATE OF status ON {TASKS} "
               f"BEGIN UPDATE {TASKS} SET note = 'updated' WHERE id = NEW.id; END")
        self.request("/api/triggers/preview", {"sql": sql}, plugin=VISUALIZER, expect=403)
        plan = self.request("/api/triggers/preview", {"sql": sql}, plugin=TRIGGERS)
        self.assertEqual(plan["writes"], [f"{TASKS}.note"])
        create = {"sql": sql, "scopeHash": plan["scopeHash"], "requestId": "v2-create"}
        self.request("/api/triggers/create", {**create, "scopeHash": "0" * 64}, plugin=TRIGGERS, expect=400)
        self.assertEqual(self.request("/api/triggers/create", create, plugin=TRIGGERS)["name"], "v2_note")
        found = next(row for row in self.request("/api/triggers", plugin=TRIGGERS)["triggers"] if row["name"] == "v2_note")
        self.assertEqual(found["origin"]["kind"], "user")
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT actor,request_id FROM platplus_schema_change WHERE object='v2_note'")
                             .fetchone(), ("user", "v2-create"))
        self.request("/api/triggers/delete", {"name": "v2_note", "requestId": "v2-delete"}, plugin=TRIGGERS)
        self.assertNotIn("v2_note", {row["name"] for row in self.request("/api/triggers", plugin=TRIGGERS)["triggers"]})
        self.uninstall(TRIGGERS)
        self.request("/api/triggers", plugin=TRIGGERS, expect=404)

    def test_mermaid_keeps_its_saved_setting_and_checks_optimistic_revisions(self):
        initial = self.request(DIAGRAMS, plugin=MERMAID)
        documents = {"schema": "workbench.mermaid-documents/v1",
                     "documents": [{"id": "diagram-1", "title": "流程", "source": "flowchart TD\n A --> B"}]}
        save = {"value": documents, "expectedRevision": initial["revision"], "requestId": "v2-diagram-save"}
        self.request(DIAGRAMS, save, plugin=VISUALIZER, expect=403)
        saved = self.request(DIAGRAMS, save, plugin=MERMAID)
        self.assertEqual(self.request(DIAGRAMS, plugin=MERMAID), saved)
        self.request(DIAGRAMS, {**save, "requestId": "different-edit"}, plugin=MERMAID, expect=409)
        self.assertEqual(self.request(DIAGRAMS, plugin=MERMAID)["value"], documents)
        self.request("/api/platform/files/settings/some.other.key", plugin=MERMAID, expect=403)
        self.uninstall(MERMAID)
        self.request(DIAGRAMS, plugin=MERMAID, expect=403)
        self.assertEqual(self.request(DIAGRAMS)["value"], documents)

    def test_visualizer_upload_and_binary_read_have_independent_permissions(self):
        payload = b'{"preview": true}'
        header = {"Content-Type": "application/octet-stream", "X-File-Name": "sample.json", "X-Request-Id": "v2-upload"}
        self.request("/api/platform/files/upload", payload, headers=header, plugin=MERMAID, expect=403)
        uploaded = self.request("/api/platform/files/upload", payload, headers=header, plugin=VISUALIZER)
        asset = uploaded["asset"]
        route = f"/api/platform/files/{asset['assetId']}"
        self.assertEqual(self.request(route, plugin=VISUALIZER)["name"], "sample.json")
        self.assertEqual(self.request(route + "/content", plugin=VISUALIZER, raw=True), payload)
        self.request(route, plugin=MERMAID, expect=403)
        self.uninstall(VISUALIZER)
        self.request(route, plugin=VISUALIZER, expect=403)
        self.request(route + "/content", plugin=VISUALIZER, expect=403)
        self.request("/api/platform/files/upload", payload, headers=header, plugin=VISUALIZER, expect=403)
