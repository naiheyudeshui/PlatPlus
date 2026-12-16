"""The system-tool panes use only the services assigned to their official IDs."""

import json
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))

from access_guard import AccessDenied
from leases import HOLDER, holder
from server import create_server
from workbench import PLUGINS, Workbench


MANAGER = "official.plugin-manager"
THEME = "official.system-theme"
FEEDBACK = "official.bug-feedback"
TOOLS = {MANAGER: "plugins.manage", THEME: "theme.manage", FEEDBACK: "feedback.submit"}


class SystemToolsV2Tests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.directory = workspace.name

    def get(self, app, service, caller):
        return app.read("/api/v2/service/" + service, {"plugin": caller})

    def post(self, app, service, caller, payload):
        return app.write("/api/v2/service/" + service, {"plugin": caller, "payload": payload})

    def feedback_rows(self, app):
        with closing(app.connect()) as con:
            return [(row["title"], row["body"], json.loads(row["context_json"]))
                    for row in con.execute("SELECT title,body,context_json FROM platplus_feedback ORDER BY id")]

    def test_catalog_upgrade_keeps_settings_feedback_and_dock_targets(self):
        old_plugins = [folder for folder in PLUGINS if folder.rsplit("/", 1)[-1] not in
                       {"plugin-manager", "system-theme", "bug-feedback"}]
        old = Workbench(ROOT, self.directory, plugins=old_plugins)
        with old.host.transaction() as con:
            con.executemany("""INSERT INTO platplus_app(plugin_id,name,app_group,sort_order,state,manifest_hash)
                               VALUES (?,?,'tool',?,'installed','catalog')""",
                            [(plugin, plugin, 107 + offset) for offset, plugin in enumerate(TOOLS)])
        old.files.save_setting("official.system-theme.default", {"version": 4, "name": "旧工作区主题"}, 0)
        old.host.add_feedback("旧反馈", "保留正文", {"pluginId": "study.tasks"})

        app = Workbench(ROOT, self.directory)
        self.assertEqual(set(app.installed_now) & TOOLS.keys(), TOOLS.keys())
        described = {item["id"]: item for item in app.describe()}
        for plugin in TOOLS:
            self.assertEqual(described[plugin]["format"], "platplus/2")
        dock = {item["id"]: item for item in app.read("/api/v2/system-tools", {})["systemTools"]}
        self.assertEqual(dock["system.theme"]["config"]["panePluginId"], THEME)
        self.assertEqual(dock["system.feedback"]["config"]["panePluginId"], FEEDBACK)
        self.assertEqual(app.files.get_setting("official.system-theme.default")["value"]["name"], "旧工作区主题")
        self.assertEqual(self.feedback_rows(app), [("旧反馈", "保留正文", {"pluginId": "study.tasks"})])
        self.assertTrue(self.get(app, "theme.manage", THEME)["available"])

    def test_capabilities_keep_manager_and_feedback_lifecycles_separate(self):
        app = Workbench(ROOT, self.directory)
        with self.assertRaises(AccessDenied):
            self.get(app, "theme.manage", FEEDBACK)
        with self.assertRaises(AccessDenied):
            self.get(app, "plugins.manage", THEME)
        self.assertIn(MANAGER, {item["id"] for item in self.get(app, "plugins.manage", MANAGER)["plugins"]})
        target = {"plugin": "official.component-lab"}
        self.post(app, "plugins.manage", MANAGER, {"op": "uninstall", **target})
        self.assertNotIn(target["plugin"], {item["id"] for item in app.describe()})
        self.post(app, "plugins.manage", MANAGER, {"op": "install", **target})
        self.assertIn(target["plugin"], {item["id"] for item in app.describe()})
        with self.assertRaises((AccessDenied, ValueError)):
            self.post(app, "plugins.manage", MANAGER, {"op": "uninstall", "plugin": MANAGER})
        feedback = {"title": "窗格反馈", "body": "测试内容", "context": {"pluginId": "study.tasks", "instanceId": "t1"}}
        with self.assertRaises(AccessDenied):
            self.post(app, "feedback.submit", MANAGER, feedback)
        token = HOLDER.set(holder("study.tasks", "t1", "page"))
        try:
            with self.assertRaises(AccessDenied):
                self.post(app, "feedback.submit", FEEDBACK, feedback)
        finally:
            HOLDER.reset(token)
        self.assertTrue(self.post(app, "feedback.submit", FEEDBACK, feedback)["id"])
        self.assertEqual(self.feedback_rows(app), [(feedback["title"], feedback["body"], feedback["context"])])

    def test_reinstall_exposes_the_pane_to_a_running_server(self):
        target = "official.component-lab"
        Workbench(ROOT, self.directory).host.uninstall(target, request_id="old-uninstall")
        with create_server(0, data_dir=Path(self.directory)) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{server.server_port}"
                content = f"{base}/plugins/{target}/web/main.mjs"

                def available_plugins():
                    with urlopen(base + "/api/plugins", timeout=5) as response:
                        return {item["id"] for item in json.load(response)["plugins"]}

                self.assertNotIn(target, available_plugins())
                with self.assertRaises(HTTPError) as missing:
                    urlopen(content, timeout=5)
                self.assertEqual(missing.exception.code, 404)
                missing.exception.close()
                service = base + "/api/v2/service/plugins.manage"
                request = Request(service, data=json.dumps({"plugin": MANAGER,
                    "payload": {"op": "install", "plugin": target}}).encode("utf-8"),
                    headers={"Content-Type": "application/json", "X-PlatPlus-Plugin": MANAGER,
                             "X-PlatPlus-Instance": "manager-pane"})
                with urlopen(request, timeout=5) as response:
                    self.assertEqual(response.status, 200)
                self.assertIn(target, available_plugins())
                with urlopen(content, timeout=5) as response:
                    self.assertEqual(response.status, 200)
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
