"""The workbench with the official platplus/2 plugins (ADR 0016, redesign 9.6).

A new workspace installs every official plugin, binds the shared tables the preset names
and confirms the preset interactions. A restart preserves these settings. The tests also
cover host calls, gestures, bindings and read-only rejection of a pre-v2 database.
"""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
import provenance
import schema_ledger
from workbench import DATABASE, LEGACY_DATABASE, PLUGINS, SYSTEM, Workbench

OFFICIAL = {json.loads((ROOT / folder / "plugin.json").read_text(encoding="utf-8"))["id"]
            for folder in (*PLUGINS, *SYSTEM)}
PRESET = json.loads((ROOT / "apps/workbench/interactions-v2.json").read_text(encoding="utf-8"))


class Workspace(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)

    def sql(self, app, statement, *args):
        with closing(sqlite3.connect(app.database)) as con:
            return con.execute(statement, args).fetchall()

    def concrete(self, app):
        return {(plugin, table): (concrete, mode) for plugin, table, concrete, mode in
                self.sql(app, "SELECT plugin_id,table_name,concrete,mode FROM platplus_table_binding WHERE state='active'")}

    def test_requirement_plugin_appends_rounds_and_refuses_old_form_revision(self):
        from workbench_plugins import ConflictError

        host = Workbench(ROOT, self.data).host
        plugin = "study.requirements"
        tree = host.call(plugin, "tree.create", args={"title": "讨论"}, request_id="tree")["value"]["tree"]
        host.call(plugin, "requirement.create", args={"title": "来源选择", "tree_id": tree["id"],
                  "req_id": "REQ-TEST-020"}, request_id="parent")
        question = host.call(plugin, "requirement.create", args={"title": "选表", "tree_id": tree["id"],
                             "req_id": "Q-TEST-021", "parent_id": "REQ-TEST-020", "content_md": "新增来源怎样使用？"},
                             request_id="question")["value"]["node"]
        args = {"round": 1, "section": "reply", "text": "能从按钮发起吗？"}
        result = host.call(plugin, "discussion.append", this=question["req_id"], args=args,
                           expected=question["revision"], request_id="reply")["value"]["node"]
        self.assertEqual(result["discussion"][0]["reply"], args["text"])
        self.assertEqual(result["questionStatus"], "OPEN")
        self.assertEqual(result["title"], "[待定] 选表")
        with self.assertRaises(ConflictError):
            host.call(plugin, "discussion.append", this=question["req_id"], args=args,
                      expected=question["revision"], request_id="stale")
        exchanges = (
            (1, "response", "可以从插件函数发起。"), (1, "next", "从哪里选择？"),
            (2, "reply", "如果两张表都有同一个编号怎么办？"), (2, "response", "由来源编号区分。"),
            (2, "next", "是否使用窗格选中的来源？"),
            (3, "reply", "确认。"), (3, "response", "按窗格的来源执行。"),
            (3, "conclusion", "确认使用窗格选中的来源。"),
        )
        for number, section, value in exchanges:
            result = host.call(plugin, "discussion.append", this=question["req_id"], expected=result["revision"],
                               args={"round": number, "section": section, "text": value},
                               request_id=f"{number}-{section}")["value"]["node"]
        nodes = host.call(plugin, "requirement.list", args={"tree_id": tree["id"]})["value"]["nodes"]
        self.assertEqual({row["req_id"] for row in nodes}, {"REQ-TEST-020", "Q-TEST-021"})
        saved = next(row for row in nodes if row["req_id"] == question["req_id"])
        self.assertEqual(saved["content_md"], result["content_md"])
        self.assertEqual(saved["revision"], result["revision"])
        self.assertEqual(len(saved["discussion"]), 3)
        self.assertEqual(saved["discussion"][0]["reply"], "能从按钮发起吗？")
        self.assertEqual(saved["discussionConclusion"], exchanges[-1][2])
        self.assertEqual(saved["questionStatus"], "RESOLVED")
        self.assertEqual(saved["title"], "[已答] 选表")

    def test_requirements_keep_traceable_mindmap_evidence_across_restart(self):
        app = Workbench(ROOT, self.data)
        host = app.host
        tree = host.call("study.requirements", "tree.create", args={"title": "仓库"}, request_id="tree")["value"]["tree"]
        args = {"tree_id": tree["id"], "req_id": "REQ-APP-901", "title": "检查引用"}
        node = host.call("study.requirements", "requirement.create", args=args, request_id="req")["value"]["node"]
        with self.assertRaisesRegex(ValueError, "已存在"):
            host.call("study.requirements", "requirement.create", args=args, request_id="duplicate")
        source = host.call("study.mindmap", "node.create", args={"title": "原因"}, request_id="source")["value"]["node"]
        drop = {"gesture": "drop", "source": {"plugin": "study.mindmap", "module": "nodeCard", "key": source["id"]},
                "target": {"plugin": "study.requirements", "module": "requirement", "key": node["req_id"]}}
        self.assertEqual(host.gesture(drop, request_id="evidence")["interaction"], "mindmap>requirements")
        self.assertEqual(host.gesture(drop, request_id="evidence-again")["kept"], [])
        host.call("study.mindmap", "node.edit", this=source["id"], args={"title": "新的原因"}, request_id="rename")
        reopened = Workbench(ROOT, self.data).host
        nodes = reopened.call("study.requirements", "requirement.list", args={"tree_id": tree["id"]})["value"]["nodes"]
        self.assertEqual(json.loads(nodes[0]["evidence"]), [{"plugin": "study.mindmap", "key": source["id"],
                                                          "state": "ok", "title": "新的原因"}])
        self.assertEqual(self.sql(app, "SELECT operation,rule_id,entry FROM platplus_operation_log WHERE request_id='evidence'"),
                         [("host:keep", "mindmap>requirements", "drop")])

    def test_plugin_binding_profiles_create_switch_and_reuse_a_table(self):
        app = Workbench(ROOT, self.data)
        plugin = "study.requirements"
        route = "/api/v2/binding-profiles"
        create = {"plugin": plugin, "action": "save", "name": "第二套", "tables": {"trees": None, "nodes": None}}
        plan = app.write(route + "/preview", create)
        self.assertTrue(all(item["create"] for item in plan["tables"]))
        self.assertEqual(app.read(route, {"plugin": plugin})["profiles"], [])
        app.write(route + "/apply", {**create, "hash": plan["hash"], "requestId": "save-profile"})
        current = app.read(route, {"plugin": plugin})
        self.assertTrue(current["profiles"][0]["active"] or current["profiles"][1]["active"])
        app.host.call(plugin, "tree.create", args={"title": "原树"}, request_id="old-tree")
        switch = {"plugin": plugin, "action": "switch", "name": "第二套"}
        plan = app.write(route + "/preview", switch)
        self.assertEqual(plan["blockers"], [])
        result = app.write(route + "/apply", {**switch, "hash": plan["hash"], "requestId": "switch-profile"})
        self.assertTrue(next(item for item in result["profiles"] if item["name"] == "第二套")["active"])
        self.assertEqual(app.host.call(plugin, "tree.list")["value"]["trees"], [])
        new_tables = {name: binding["table"] for name, binding in result["current"].items()}
        reuse = {"plugin": plugin, "action": "save", "name": "复用", "tables": new_tables}
        plan = app.write(route + "/preview", reuse)
        self.assertTrue(all(not item["create"] for item in plan["tables"]))
        app.write(route + "/apply", {**reuse, "hash": plan["hash"], "requestId": "reuse-profile"})
        old = {"plugin": plugin, "action": "switch", "name": "安装绑定"}
        plan = app.write(route + "/preview", old)
        app.write(route + "/apply", {**old, "hash": plan["hash"], "requestId": "switch-back"})
        self.assertEqual(app.host.call(plugin, "tree.list")["value"]["trees"][0]["title"], "原树")
        self.assertEqual(len(Workbench(ROOT, self.data).read(route, {"plugin": plugin})["profiles"]), 3)

    def test_binding_profiles_can_share_one_table_and_keep_the_other_independent(self):
        app = Workbench(ROOT, self.data)
        plugin = "study.requirements"
        route = "/api/v2/binding-profiles"
        original = app.read(route, {"plugin": plugin})["current"]
        tree = app.host.call(plugin, "tree.create", args={"title": "共用树"}, request_id="tree")["value"]["tree"]
        app.host.call(plugin, "requirement.create", args={"tree_id": tree["id"], "req_id": "REQ-MIX-001",
                      "title": "原配置的需求"}, request_id="original")

        def apply(name, action, request, **extra):
            payload = {"plugin": plugin, "action": action, "name": name, **extra}
            plan = app.write(route + "/preview", payload)
            return app.write(route + "/apply", {**payload, "hash": plan["hash"], "requestId": request})

        apply("共用树", "save", "save", tables={"trees": original["trees"]["table"], "nodes": None})
        result = apply("共用树", "switch", "switch")
        self.assertEqual(result["current"]["trees"]["table"], original["trees"]["table"])
        self.assertNotEqual(result["current"]["nodes"]["table"], original["nodes"]["table"])
        self.assertEqual(app.host.call(plugin, "tree.list")["value"]["trees"][0]["id"], tree["id"])
        query = {"tree_id": tree["id"]}
        self.assertEqual(app.host.call(plugin, "requirement.list", args=query)["value"]["nodes"], [])
        app.host.call(plugin, "requirement.create", args={**query, "req_id": "REQ-MIX-001",
                      "title": "新配置的需求"}, request_id="other")
        apply("安装绑定", "switch", "switch-back")
        nodes = app.host.call(plugin, "requirement.list", args=query)["value"]["nodes"]
        self.assertEqual([node["title"] for node in nodes], ["原配置的需求"])

    def test_a_new_workspace_installs_binds_and_confirms_the_preset(self):
        app = Workbench(ROOT, self.data, seed=True)
        self.assertEqual(app.database.name, DATABASE)
        self.assertEqual(set(app.installed_now), OFFICIAL)
        tables = self.concrete(app)
        # Shared because the plugins declare the same table, or because the preset says so.
        self.assertEqual(tables[("study.calendar", "events")], (tables[("study.tasks", "tasks")][0], "shared"))
        self.assertEqual(tables[("study.pomodoro", "projects")], (tables[("study.tasks", "categories")][0], "shared"))
        self.assertEqual(tables[("study.review", "cards")], (tables[("study.mindmap", "nodes")][0], "shared"))
        registered = {item["id"]: item for item in app.read("/api/v2/interactions", {})["interactions"]}
        preset = {item["id"] for item in PRESET["confirm"]}
        self.assertLessEqual(preset, set(registered))
        self.assertTrue(all(registered[key]["state"] == "confirmed" and registered[key]["decidedBy"] == "workbench-preset"
                            for key in preset))
        # The rest are each plugin's gestures inside itself, registered with the plugin.
        self.assertTrue(all(item["source"]["plugin"] == item["target"]["plugin"]
                            for key, item in registered.items() if key not in preset))
        self.assertTrue(all(item["label"] for item in registered.values()))
        plugins = {item["id"]: item for item in app.read("/api/v2/plugins", {})["plugins"]}
        self.assertEqual({key for key, item in plugins.items() if item["state"] == "installed"}, OFFICIAL)
        # Every pane the page can open: the tool plugins and each installed platplus/2 plugin.
        described = {item["id"]: item for item in app.describe()}
        self.assertEqual(OFFICIAL & set(described), OFFICIAL)
        self.assertTrue(all(manifest["format"] == "platplus/2" for manifest in described.values()))
        self.assertEqual(described["study.tasks"]["format"], "platplus/2")
        self.assertIn("taskCard", [target["id"] for target in described["study.tasks"]["targets"]])
        self.assertNotIn("study.productivity", described)
        self.assertEqual(self.sql(app, "SELECT title FROM pp_study_tasks__tasks"), [("验证跨插件拖放",)])
        self.assertFalse(any(app.host.invariants().values()))

    def test_the_registry_lists_groups_modules_and_a_changing_revision(self):
        app = Workbench(ROOT, self.data, seed=True)
        registry = app.read("/api/v2/registry", {})
        groups = {item["plugin"]: item["group"] for item in registry["apps"]}
        self.assertEqual(groups["study.tasks"], "app")
        self.assertEqual(groups["study.table-grid"], "tool")
        self.assertEqual(groups["system.help"], "system")
        self.assertTrue(all(item["state"] == "installed" for item in registry["apps"]))
        modules = {(item["plugin"], item["module"]): item for item in registry["modules"]}
        self.assertEqual(modules[("study.tasks", "taskCard")]["gestures"]["drop"], "target")
        self.assertEqual(modules[("study.tasks", "taskCard")]["provides"]["placement"], "string")
        self.assertTrue(modules[("study.tasks", "taskCard")]["signature"])
        revision = registry["revision"]
        app.write("/api/v2/interactions/state", {"id": PRESET["confirm"][0]["id"], "state": "disabled"})
        self.assertGreater(app.read("/api/v2/registry", {})["revision"], revision)

    def test_system_tools_and_page_templates_are_host_registered(self):
        app = Workbench(ROOT, self.data, seed=True)
        registry = app.read("/api/v2/registry", {})
        tools = {item["id"]: item for item in registry["systemTools"]}
        self.assertEqual(tools["system.help"]["kind"], "panel")
        self.assertEqual(tools["system.theme"]["command"], "theme")
        described = {item["id"] for item in app.describe()}
        for tool, plugin in (("system.theme", "official.system-theme"), ("system.feedback", "official.bug-feedback")):
            self.assertEqual(tools[tool]["config"]["panePluginId"], plugin)
            self.assertIn(plugin, described)
        self.assertEqual(registry["pageTemplates"], [])
        revision = registry["revision"]
        saved = app.write("/api/v2/page-templates", {
            "title": "工作布局", "layout": {"schema": "workbench.layout.bsp/v1",
                "tree": {"kind": "leaf", "id": "leaf-1", "pluginId": "study.tasks", "instanceId": "i-1"}},
            "pinned": True,
        })
        self.assertEqual(saved["title"], "工作布局")
        self.assertGreater(app.read("/api/v2/registry", {})["revision"], revision)
        self.assertEqual(len(app.read("/api/v2/page-templates", {})["pageTemplates"]), 1)
        updated = app.write("/api/v2/page-templates/update", {
            "id": saved["id"], "expectedRevision": saved["revision"],
            "fields": {"title": "新布局", "pinned": False,
                       "icon": {"kind": "library", "name": "layouts"},
                       "viewport": {"width": 390, "height": 844}},
        })
        self.assertEqual(updated["title"], "新布局")
        self.assertEqual(updated["icon"]["name"], "layouts")
        self.assertEqual(updated["viewport"], {"width": 390, "height": 844})
        imported = app.write("/api/v2/page-templates/import", {"items": [
            {"id": saved["id"], "title": "重复", "layout": saved["layout"]},
            {"id": "page-imported", "title": "导入", "layout": saved["layout"],
             "pinned": True, "icon": {"kind": "library", "name": "app"}},
        ]})
        self.assertEqual(imported["skipped"], [saved["id"]])
        self.assertEqual(imported["imported"], ["page-imported"])
        app.write("/api/v2/page-templates/delete", {"id": saved["id"]})
        app.write("/api/v2/page-templates/delete", {"id": "page-imported"})
        self.assertEqual(app.read("/api/v2/page-templates", {})["pageTemplates"], [])
        feedback = app.write("/api/v2/feedback", {"title": "布局问题", "body": "窗格拖动越界",
                                                  "context": {"pluginId": "study.tasks"}})
        self.assertGreater(feedback["id"], 0)
        self.assertEqual(self.sql(app, "SELECT title,body FROM platplus_feedback"), [("布局问题", "窗格拖动越界")])

    def test_a_restart_installs_nothing_again_and_keeps_user_decisions(self):
        app = Workbench(ROOT, self.data, seed=True)
        rule = PRESET["confirm"][0]["id"]
        app.write("/api/v2/interactions/state", {"id": rule, "state": "disabled"})
        changes = self.sql(app, "SELECT count(*) FROM platplus_schema_change")[0][0]
        again = Workbench(ROOT, self.data, seed=True)
        self.assertEqual((again.installed_now, again.seeded), ([], []))
        self.assertEqual(self.sql(again, "SELECT state,decided_by FROM platplus_interaction WHERE id=?", rule), [("disabled", "user")])
        self.assertEqual(self.sql(again, "SELECT count(*) FROM pp_study_tasks__tasks")[0][0], 1)
        self.assertEqual(self.sql(again, "SELECT count(*) FROM platplus_schema_change")[0][0], changes)
        with closing(sqlite3.connect(again.database)) as con:
            drift = schema_ledger.drift(con)
        self.assertEqual((drift["missing"], drift["changed"], drift["unrecorded"]), ([], [], []))

    def test_another_database_is_refused(self):
        with closing(sqlite3.connect(self.data / DATABASE)) as con, con:
            con.execute("CREATE TABLE notes (id TEXT)")
        with self.assertRaisesRegex(ValueError, "专用数据目录"):
            Workbench(ROOT, self.data)


class LegacyWorkspace(unittest.TestCase):
    def test_old_database_is_rejected_before_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            database = directory / LEGACY_DATABASE
            with closing(sqlite3.connect(database)) as con, con:
                con.execute("CREATE TABLE platplus_productivity (id INTEGER PRIMARY KEY)")
                con.execute("INSERT INTO platplus_productivity VALUES (1)")
            original = database.read_bytes()
            with self.assertRaisesRegex(ValueError, '升级到第二版'):
                Workbench(ROOT, directory)
            self.assertEqual(database.read_bytes(), original)
            self.assertEqual(list(directory.iterdir()), [database])


class Routes(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Workbench(ROOT, Path(self.temp.name), seed=True)
        self.task = self.sql("SELECT id FROM pp_study_tasks__tasks")[0][0]

    def sql(self, statement, *args):
        with closing(sqlite3.connect(self.app.database)) as con:
            return con.execute(statement, args).fetchall()

    def gesture(self, target, values=None, request="gesture-1", **extra):
        token = provenance.CHANNEL.set("page")
        try:
            return self.app.write("/api/v2/gesture", {
                "gesture": "drop", "requestId": request, "values": values or {},
                "source": {"plugin": "study.tasks", "module": "taskCard", "key": self.task}, "target": target, **extra})
        finally:
            provenance.CHANNEL.reset(token)

    def test_a_read_needs_no_request_and_a_write_needs_one(self):
        listed = self.app.write("/api/v2/call", {"plugin": "study.calendar", "function": "event.list",
                                                 "args": {"search": "验证"}})["value"]
        self.assertEqual([event["title"] for event in listed["events"]], ["验证跨插件拖放"])
        with self.assertRaisesRegex(ValueError, "requestId|请求"):
            self.app.write("/api/v2/call", {"plugin": "study.calendar", "function": "event.edit", "this": self.task,
                                            "args": {"title": "x"}})

    def test_a_drop_on_the_calendar_places_the_task_and_the_feed_names_its_users(self):
        cursor = self.app.read("/api/changes", {"since": ""})["cursor"]
        result = self.gesture({"plugin": "study.calendar", "module": "timeGrid", "key": None},
                              {"day": "2026-12-14", "minute": 540, "allDay": False})
        self.assertEqual([item["function"] for item in result["results"]], ["study.calendar:event.place"])
        self.assertEqual(self.sql("SELECT start_at,plan_end FROM pp_study_tasks__tasks WHERE id=?", self.task),
                         [("2026-12-14T09:00", "2026-12-14T09:40")])
        feed = self.app.read("/api/changes", {"since": str(cursor)})
        # Each call of a gesture is recorded as <request>#<n>.
        self.assertEqual(feed["sources"][0]["requestId"], "gesture-1#0")
        self.assertEqual(feed["sources"][0]["operation"], "study.calendar:event.place")
        users = {(item["plugin"], item["via"]) for item in feed["users"]}
        self.assertLessEqual({("study.tasks", "table:tasks"), ("study.calendar", "table:events")}, users)

    def test_a_drop_on_the_timer_hands_back_a_board_the_start_consumes(self):
        prefill = self.gesture({"plugin": "study.pomodoro", "module": "timer", "key": None})
        self.assertEqual(prefill["function"], "study.pomodoro:timer.start")
        self.assertEqual(prefill["prefill"]["subject"]["title"], "验证跨插件拖放")
        started = self.app.write("/api/v2/call", {"plugin": "study.pomodoro", "function": "timer.start", "requestId": "start-1",
                                                  "board": prefill["board"],
                                                  "args": {"task_text": "验证跨插件拖放", "planned_seconds": 2400,
                                                           "subject": prefill["prefill"]["subject"]}})
        self.assertTrue(started["value"])
        self.assertEqual(self.sql("SELECT subject__plugin,subject__key FROM ppv_study_pomodoro__sessions"),
                         [("study.tasks", self.task)])
        # The board is used once.
        self.assertEqual(self.sql("SELECT count(*) FROM platplus_board")[0][0], 0)

    def test_attaching_to_a_node_is_listed_under_references(self):
        node = self.sql("SELECT id FROM pp_study_mindmap__nodes WHERE title='接收节点'")[0][0]
        kept = self.gesture({"plugin": "study.mindmap", "module": "nodeCard", "key": node}, gesture="attach")["kept"]
        self.assertEqual(kept, [{"attachable": "tasks", "owner": node, "source": self.task}])
        references = {item["attachable"]: item for item in self.app.read("/api/v2/references", {})["references"]
                      if item["plugin"] == "study.mindmap"}
        self.assertEqual((references["tasks"]["total"], references["tasks"]["orphaned"]), (1, 0))
        rows = self.app.read("/api/v2/references/rows", {"plugin": "study.mindmap", "table": "nodes", "attachable": "tasks"})["rows"]
        self.assertEqual([(row["owner_key"], row["source_key"]) for row in rows], [(node, self.task)])
        by = self.app.read("/api/v2/referenced-by", {"plugin": "study.tasks", "table": "tasks", "key": self.task})["references"]
        self.assertEqual([(item["plugin"], item["attachable"], item["key"]) for item in by], [("study.mindmap", "tasks", node)])

    def test_a_disabled_interaction_does_not_run(self):
        rule = "study.tasks.taskCard>study.calendar.timeGrid:drop:event.place"
        self.app.write("/api/v2/interactions/state", {"id": rule, "state": "disabled"})
        with self.assertRaises(Exception):
            self.gesture({"plugin": "study.calendar", "module": "timeGrid", "key": None},
                         {"day": "2026-12-14", "minute": 540, "allDay": False})
        self.assertEqual(self.sql("SELECT start_at FROM pp_study_tasks__tasks WHERE id=?", self.task), [(None,)])

    def test_bindings_list_shared_tables_with_their_users(self):
        bindings = {(item["plugin"], item["table"]): item for item in self.app.read("/api/v2/bindings", {})["bindings"]}
        events = bindings[("study.calendar", "events")]
        self.assertEqual(events["mode"], "shared")
        self.assertIn("study.tasks", events["users"])
        # Rebinding is previewed before it runs.
        preview = self.app.write("/api/v2/rebind/preview", {"plugin": "study.calendar", "table": "events",
                                                            "concrete": "pp_study_mindmap__nodes"})
        self.assertIn("hash", preview)


if __name__ == "__main__":
    unittest.main()
