"""REQ-PLUG-001: host approval, isolated sources and tool migration."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from access_guard import AccessDenied
import leases
from manifest_v2 import check_manifest, ManifestError
from plugin_host import Host
from workbench import Workbench
from workbench_plugins import ConflictError


PLUGIN = "study.mindmap"


class SourceAccess(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.plugin = self.directory / "mindmap"
        (self.plugin / "backend").mkdir(parents=True)
        (self.plugin / "web").mkdir()
        (self.plugin / "web/main.mjs").touch()
        original = ROOT / "plugins/official/mindmap"
        backend = (original / "backend/mindmap.py").read_text(encoding="utf-8")
        (self.plugin / "backend/mindmap.py").write_text(backend + """

def request_source(ctx):
    return ctx.request_source({"nodes": None}, purpose="团队导图")


def create_step(ctx):
    return ctx.call("node.create", args={"title": "通过步骤新增"})["value"]
""", encoding="utf-8")
        self.manifest = json.loads((original / "plugin.json").read_text(encoding="utf-8"))
        self.manifest["additionalSources"] = True
        self.manifest["functions"].update({
            "source.request": {"handler": "mindmap:request_source", "requestsSources": True},
            "source.undeclared": {"handler": "mindmap:request_source"},
            "node.createStep": {"handler": "mindmap:create_step", "calls": ["node.create"]},
        })
        self.save_manifest()
        self.host = self.reopen()
        self.host.install(PLUGIN)

    def save_manifest(self):
        (self.plugin / "plugin.json").write_text(json.dumps(self.manifest), encoding="utf-8")

    def reopen(self):
        return Host(self.directory / "workbench.sqlite", [self.plugin])

    def call(self, function, **kwargs):
        return self.host.call(PLUGIN, function, **kwargs)["value"]

    def request(self, request_id="new-source", scope=None):
        return self.host.request_access(PLUGIN, "source", scope or {"nodes": None},
                                        purpose="团队导图", actor="owner", request_id=request_id)

    def approve(self, request_id="new-source"):
        return self.host.decide_access(request_id, "approved", actor="admin")["result"]

    def primary_table(self):
        return self.host.describe_bindings(PLUGIN)[0]["concrete"]

    def test_plugin_requests_then_host_approves_and_calls_use_the_selected_source(self):
        with self.assertRaises(AccessDenied):
            self.call("source.undeclared")
        asked = self.call("source.request", request_id="ask")
        self.assertEqual(asked, self.call("source.request", request_id="ask"))
        self.assertEqual(self.host.access_requests(PLUGIN)[0]["state"], "pending")
        with self.assertRaises(AccessDenied):
            self.call("node.list", binding_id="pending")
        group = self.approve(asked["requestId"])
        source = group["bindingId"]
        other_table = group["bindings"]["nodes"]["table"]
        main = self.call("node.create", args={"title": "个人"}, request_id="main")["node"]
        with closing(self.host.connect()) as con, con:
            con.execute(f'INSERT INTO "{other_table}"(id,title,updated_at) VALUES (?,?,?)',
                        (main["id"], "团队", main["updated_at"]))
        edit = dict(this=main["id"], args={"title": "团队新名称"}, request_id="edit")
        pane = leases.holder(PLUGIN, "editing-pane", "page")
        with self.host.transaction() as con:
            lease = leases.acquire(con, [(other_table, main["id"])], pane)
        with self.assertRaises(leases.LeaseConflict):
            self.call("node.edit", **edit, binding_id=source, expected=main["updated_at"])
        with self.host.transaction() as con:
            leases.release(con, lease["group"], pane)
        self.call("node.edit", **edit, binding_id=source, expected=main["updated_at"])
        with self.assertRaisesRegex(ConflictError, "记录已被修改"):
            self.call("node.edit", this=main["id"], args={"title": "旧表单"}, request_id="stale",
                      binding_id=source, expected=main["updated_at"])
        with self.assertRaises(ConflictError):
            self.call("node.edit", **edit)
        self.call("node.createStep", binding_id=source, request_id="step")
        self.assertEqual([item["title"] for item in self.call("node.list")["nodes"]], ["个人"])
        names = {item["title"] for item in self.call("node.list", binding_id=source)["nodes"]}
        self.assertEqual(names, {"团队新名称", "通过步骤新增"})
        self.assertFalse(any(self.host.invariants().values()))
        self.host = self.reopen()
        self.assertEqual(self.host.access_requests(PLUGIN)[0]["result"]["bindingId"], source)
        self.host.decide_access(asked["requestId"], "revoked", actor="admin")
        with self.assertRaises(AccessDenied):
            self.call("node.list", binding_id=source)
        with closing(self.host.connect()) as con:
            self.assertEqual(con.execute(f'SELECT count(*) FROM "{other_table}"').fetchone()[0], 2)
            data = con.execute("SELECT input_json FROM platplus_operation_log WHERE request_id='edit'").fetchone()[0]
            self.assertEqual(json.loads(data)["bindingId"], source)
        self.assertFalse(any(self.host.invariants().values()))

    def test_approval_is_atomic_idempotent_and_installs_guards(self):
        self.request()
        with patch.object(self.host, "_refresh", side_effect=RuntimeError("failure after creating table")):
            with self.assertRaises(RuntimeError):
                self.approve()
        self.assertEqual(self.host.access_requests(PLUGIN)[0]["state"], "pending")
        with closing(self.host.connect()) as con:
            self.assertEqual([row[0] for row in con.execute("SELECT name FROM platplus_table")],
                             [self.primary_table()])
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = list(pool.map(lambda _: self.approve(), range(2)))
        self.assertEqual(first, second)
        table = first["bindings"]["nodes"]["table"]
        with closing(self.host.connect()) as con, con, self.assertRaises(sqlite3.IntegrityError):
            con.execute(f'INSERT INTO "{table}"(id,title) VALUES (?,?)', ("blank", ""))
        self.assertEqual(self.call("node.list", binding_id=first["bindingId"])["nodes"], [])

    def test_approval_rejects_unregistered_or_incompatible_tables_and_stale_manifests(self):
        self.request("unknown", {"nodes": "unregistered"})
        with self.assertRaisesRegex(ValueError, "已登记"):
            self.approve("unknown")
        with closing(self.host.connect()) as con, con:
            con.execute("CREATE TABLE bad_nodes(id TEXT PRIMARY KEY)")
            con.execute("INSERT INTO platplus_table(name) VALUES ('bad_nodes')")
        self.request("missing", {"nodes": "bad_nodes"})
        with self.assertRaisesRegex(ValueError, "完整字段"):
            self.approve("missing")
        self.host.decide_access("missing", "rejected", actor="admin")
        self.request()
        approved = self.approve()
        self.request("outdated")
        self.manifest["version"] = "3.0.1"
        self.save_manifest()
        self.host = self.reopen()
        with self.assertRaises(ConflictError):
            self.approve("outdated")
        with self.assertRaises(AccessDenied):
            self.call("node.list", binding_id=approved["bindingId"])
        self.assertFalse(any(self.host.invariants().values()))

    def test_a_registered_compatible_table_can_be_reused_after_revocation(self):
        self.request()
        first = self.approve()
        table = first["bindings"]["nodes"]["table"]
        self.call("node.create", args={"title": "保留"}, binding_id=first["bindingId"], request_id="original")
        self.host.decide_access("new-source", "revoked", actor="admin")
        self.request("adopt", {"nodes": table})
        next_source = self.approve("adopt")
        self.assertNotEqual(next_source["bindingId"], first["bindingId"])
        self.assertEqual(self.call("node.list", binding_id=next_source["bindingId"])["nodes"][0]["title"], "保留")

    def test_related_tables_are_provisioned_as_one_source(self):
        self.manifest["tables"]["maps"] = {
            "key": ["id"], "fields": [{"name": "id", "type": "string"}],
        }
        nodes = self.manifest["tables"]["nodes"]
        nodes["fields"].append({"name": "map_id", "type": "string"})
        nodes["references"].append({"fields": ["map_id"], "table": "maps"})
        self.save_manifest()
        self.host = Host(self.directory / "related.sqlite", [self.plugin])
        self.host.install(PLUGIN)
        with self.assertRaisesRegex(ValueError, "每张抽象表"):
            self.request()
        self.request(scope={"nodes": None, "maps": None})
        bindings = self.approve()["bindings"]
        child, parent = bindings["nodes"]["table"], bindings["maps"]["table"]
        with closing(self.host.connect()) as con, con:
            links = con.execute("SELECT * FROM pragma_foreign_key_list(?)", (child,)).fetchall()
            self.assertEqual({row["table"] for row in links}, {child, parent})
            primary_parent = self.host.bindings(con, PLUGIN)["maps"]["table"]
            con.execute(f'INSERT INTO "{primary_parent}"(id) VALUES (?)', ("primary-only",))
            with self.assertRaises(sqlite3.IntegrityError):
                con.execute(f'INSERT INTO "{child}"(id,title,map_id) VALUES (?,?,?)',
                            ("n1", "节点", "primary-only"))
        self.assertFalse(any(self.host.invariants().values()))


class ToolMigration(unittest.TestCase):
    def test_manifest_rejects_source_request_without_table_opt_in(self):
        with self.assertRaisesRegex(ManifestError, "additionalSources"):
            check_manifest({"format": "platplus/2", "id": "test.example", "version": "1.0.0",
                            "functions": {"source.request": {"handler": "a:b", "requestsSources": True}}})

    def test_old_app_rows_migrate_to_v2_and_revoked_catalog_access_stays_revoked(self):
        catalog = "study.table-catalog"
        component_lab = "official.component-lab"
        with tempfile.TemporaryDirectory() as directory:
            old_plugins = ["plugins/official/tasks"]
            previous = Workbench(ROOT, directory, plugins=old_plugins)
            with previous.host.transaction() as con:
                for plugin_id, order in ((catalog, 101), (component_lab, 106)):
                    con.execute("""INSERT INTO platplus_app(plugin_id,name,app_group,sort_order,state,manifest_hash)
                        VALUES (?,?,'tool',?,'installed','catalog')""", (plugin_id, plugin_id, order))
            tools = ["plugins/official/table-catalog", "plugins/official/component-lab", "plugins/official/table-grid"]
            app = Workbench(ROOT, directory, plugins=[*old_plugins, *tools])
            self.assertEqual(set(app.installed_now), {catalog, component_lab, "study.table-grid"})
            for plugin_id in (catalog, component_lab):
                self.assertEqual([item["format"] for item in app.describe() if item["id"] == plugin_id], ["platplus/2"])
            found = {item["plugin"]: (item["group"], item["order"]) for item in app.read("/api/v2/apps", {})["apps"]}
            self.assertEqual(found[catalog], ("tool", 101))
            self.assertEqual(found[component_lab], ("tool", 106))
            inventory = {item["plugin"]: item for item in app.read("/api/v2/plugin-inventory", {})["plugins"]}
            self.assertEqual(inventory[catalog]["role"], "system-tool")
            self.assertEqual(inventory["study.table-grid"]["role"], "system-plugin")
            self.assertEqual(inventory["study.tasks"]["role"], "business")
            self.assertTrue(app.read("/api/v2/service/schema.list", {"plugin": catalog})["objects"])
            with app.host.transaction() as con:
                con.execute("CREATE TABLE catalog_added_later (id TEXT PRIMARY KEY)")
            old_scope = app.read("/api/v2/service/schema.list", {"plugin": catalog})["objects"]
            self.assertNotIn("catalog_added_later", [item["name"] for item in old_scope])
            app.host.request_access(catalog, "capability", {"name": "schema.list"}, purpose="新增表",
                                    actor="local", request_id="new-catalog-scope")
            app.host.decide_access("new-catalog-scope", "approved", actor="local")
            new_scope = app.read("/api/v2/service/schema.list", {"plugin": catalog})["objects"]
            self.assertIn("catalog_added_later", [item["name"] for item in new_scope])
            app.host.decide_access("new-catalog-scope", "revoked", actor="local")
            with self.assertRaises(AccessDenied):
                app.read("/api/v2/service/schema.list", {"plugin": component_lab})
            grant = next(item for item in app.read("/api/v2/access", {"plugin": catalog})["requests"]
                         if item["requestId"] == "workbench:study.table-catalog:schema.list")
            app.host.decide_access(grant["requestId"], "revoked", actor="admin")
            reopened = Workbench(ROOT, directory, plugins=[*old_plugins, *tools])
            self.assertEqual(reopened.installed_now, [])
            with self.assertRaises(AccessDenied):
                reopened.read("/api/v2/service/schema.list", {"plugin": catalog})
