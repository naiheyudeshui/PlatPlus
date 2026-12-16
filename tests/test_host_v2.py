"""platplus/2 host acceptance (ADR 0016, redesign 9.2) with fixture plugins.

fx.cards owns cards and a log; fx.timer starts runs from dropped cards (copy + reference,
and a chained call that writes the log); fx.board places items, and shares the cards table
when installed with a binding; fx.tree holds a tree whose references are exclusive along
the path; fx.raw holds rows to merge into the cards table.
"""
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))

import leases  # noqa: E402
import notices  # noqa: E402
from access_guard import AccessDenied  # noqa: E402
from manifest_v2 import ManifestError, candidates, check_manifest, load_plugin  # noqa: E402
from plugin_host import Host  # noqa: E402
from workbench_plugins import ConflictError  # noqa: E402

FIXTURES = ROOT / "tests/fixtures/v2"
NAMES = ("cards", "timer", "board", "tree", "raw")

DROP_TO_TIMER = {
    "id": "cards>timer", "gesture": "drop",
    "source": {"plugin": "fx.cards", "module": "cardItem"}, "target": {"plugin": "fx.timer", "module": "clock"},
    "calls": [
        {"function": "fx.timer:run.start", "this": None,
         "args": {"subject": {"from": "source", "map": {"title": "title", "planned": "minutes"}}}},
        {"function": "fx.cards:log.record", "when": {"after": "fx.timer:run.finish", "on": "kept:subject"},
         "this": {"from": "kept:subject"},
         "args": {"work": {"from": "finished", "map": {"seconds": "elapsed", "started_at": "label"}}}},
    ],
    "keep": [{"attachable": "subject", "on": "returns", "from": "source", "map": {"title": "title"}, "onSourceDelete": "orphan"}],
}


class Clock:
    def __init__(self):
        self.value = datetime(2026, 12, 12, 9, 0, 0)

    def __call__(self):
        return self.value


class HostCase(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.host = self.make("a.sqlite")

    def tearDown(self):
        self.folder.cleanup()

    def make(self, name):
        return Host(Path(self.folder.name) / name, [FIXTURES / item for item in NAMES], now=self.clock)

    def rows(self, sql, *params, host=None):
        with closing((host or self.host).connect()) as con:
            return [dict(row) for row in con.execute(sql, params)]

    def card(self, key, title="写周报", minutes=40, host=None):
        return (host or self.host).call("fx.cards", "card.create", args={"id": key, "title": title, "minutes": minutes},
                                        request_id=f"card-{key}")

    def concrete(self, plugin, table, host=None):
        return next(item["concrete"] for item in (host or self.host).describe_bindings(plugin) if item["table"] == table)

    def ledger(self, plugin):
        return self.rows("SELECT kind,object,actor FROM platplus_schema_change WHERE plugin_id=? ORDER BY id", plugin)


class Manifests(unittest.TestCase):
    def test_fixtures_load_and_negative_examples_are_refused(self):
        for name in NAMES:
            load_plugin(FIXTURES / name)
        for path in sorted((ROOT / "spec/examples/invalid-v2").glob("*.json")):
            fixture = json.loads(path.read_text(encoding="utf-8"))
            with self.subTest(path.name), self.assertRaises(ManifestError) as caught:
                check_manifest(fixture["manifest"])
            self.assertIn(fixture["error"], str(caught.exception))

    def test_candidates_follow_the_declarations(self):
        plugins = {plugin.id: plugin for plugin in (load_plugin(FIXTURES / name) for name in NAMES)}
        alone = {item["id"] for item in candidates(plugins, lambda a, b: a == b)}
        self.assertIn("fx.cards.cardItem>fx.timer.clock:drop:run.start", alone)
        self.assertNotIn("fx.cards.cardItem>fx.board.slot:drop:item.place", alone, "sharing needs a binding")
        bound = {item["id"]: item for item in candidates(
            plugins, lambda a, b: a == b or {a, b} == {("fx.cards", "cards"), ("fx.board", "items")})}
        shared = bound["fx.cards.cardItem>fx.board.slot:drop:item.place"]
        self.assertEqual((shared["relation"], shared["calls"][0]["this"]), ("shared", "source"))
        self.assertEqual(shared["calls"][0]["args"], {"slot": {"from": "gesture", "field": "slot"}})
        self.assertEqual(bound["fx.cards.cardItem>fx.timer.clock:drop:run.start"]["keep"][0]["on"], "returns")
        self.assertEqual(bound["fx.board.itemBlock:stretch:item.resize"]["relation"], "own")
        self.assertEqual(bound["fx.cards.cardItem>fx.tree.span:drop:subject"]["calls"], [])


class CopyReferenceShare(HostCase):
    def test_drop_copies_values_and_keeps_a_reference_the_view_follows(self):
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register(DROP_TO_TIMER)
        self.card("c1")
        result = self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": "c1"},
                                    "target": {"plugin": "fx.timer", "module": "clock", "key": None}}, request_id="drop-1")
        run = result["results"][0]["returned"]
        self.assertEqual(result["kept"], [{"attachable": "subject", "owner": run, "source": "c1"}])
        view = self.rows("SELECT * FROM ppv_fx_timer__runs WHERE id=?", run)[0]
        self.assertEqual((view["label"], view["planned"], view["subject__title"], view["subject__state"]),
                         ("写周报", 40, "写周报", "ok"))
        self.host.call("fx.cards", "card.rename", this="c1", args={"title": "写月报"}, request_id="rename")
        view = self.rows("SELECT * FROM ppv_fx_timer__runs WHERE id=?", run)[0]
        self.assertEqual((view["label"], view["subject__title"]), ("写周报", "写月报"), "copy stays, reference follows")
        listed = self.host.call("fx.timer", "run.list")["value"]["runs"][0]
        self.assertEqual(listed["subject__title"], "写月报", "a plugin reading its table reads the view")
        self.host.call("fx.cards", "card.delete", this="c1", request_id="delete")
        view = self.rows("SELECT * FROM ppv_fx_timer__runs WHERE id=?", run)[0]
        self.assertEqual((view["label"], view["subject__state"], view["subject__title"]), ("写周报", "deleted", None))
        self.host.uninstall("fx.cards")
        self.card  # the run survives without its source plugin
        self.assertEqual(len(self.host.call("fx.timer", "run.list")["value"]["runs"]), 1)

    def test_uninstalled_source_shows_unavailable_and_comes_back(self):
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register(DROP_TO_TIMER)
        self.card("c1")
        self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": "c1"},
                           "target": {"plugin": "fx.timer", "module": "clock"}}, request_id="drop-1")
        self.host.uninstall("fx.cards")
        self.assertEqual(self.rows("SELECT subject__state FROM ppv_fx_timer__runs")[0]["subject__state"], "unavailable")
        self.host.install("fx.cards")
        self.assertEqual(self.rows("SELECT subject__state,subject__title FROM ppv_fx_timer__runs")[0],
                         {"subject__state": "ok", "subject__title": "写周报"})
        kinds = {row["object"].split(":")[0] for row in self.ledger("platform.references")}
        self.assertTrue({"reference", "views"} <= kinds, "association tables and views are in the ledger")

    def test_reinstall_rechecks_bindings_and_authorizations(self):
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register(DROP_TO_TIMER)
        self.host.uninstall("fx.cards")
        self.host.install("fx.cards")
        self.assertTrue(self.host.interaction(DROP_TO_TIMER["id"])["effective"])
        plugin = self.host.available["fx.cards"]
        plugin.manifest["capabilities"] = ["schema.list"]
        self.host.request_access(plugin.id, "capability", {"name": "schema.list"}, purpose="读取目录",
                                 actor="local", request_id="catalog-access")
        self.host.decide_access("catalog-access", "approved", actor="local")
        self.host.set_state(DROP_TO_TIMER["id"], "confirmed")
        self.host.uninstall(plugin.id)
        self.host.install(plugin.id)
        self.assertIn("授权", self.host.interaction(DROP_TO_TIMER["id"])["reason"])
        with self.assertRaisesRegex(ConflictError, "授权"):
            self.host.set_state(DROP_TO_TIMER["id"], "confirmed")

    def test_reinstall_with_changed_declaration_requires_reconfirmation(self):
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register(DROP_TO_TIMER)
        self.host.uninstall("fx.cards")
        self.host.available["fx.cards"].manifest["version"] = "9.9.0"
        self.host.install("fx.cards")
        self.assertIn("模块声明", self.host.interaction(DROP_TO_TIMER["id"])["reason"])
        self.host.set_state(DROP_TO_TIMER["id"], "confirmed")
        self.assertTrue(self.host.interaction(DROP_TO_TIMER["id"])["effective"])

    def test_click_and_drop_call_the_same_function_only_the_board_keeps(self):
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register({**DROP_TO_TIMER, "id": "prefill", "prefill": True, "calls": DROP_TO_TIMER["calls"][:1]})
        self.card("c1")
        manual = self.host.call("fx.timer", "run.start", args={"subject": {"title": "读论文", "planned": 25}}, request_id="click")
        board = self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": "c1"},
                                   "target": {"plugin": "fx.timer", "module": "clock"}}, request_id="drop")
        self.assertEqual(board["prefill"], {"subject": {"title": "写周报", "planned": 40}})
        self.assertEqual(self.rows("SELECT COUNT(*) AS n FROM pp_fx_timer__runs")[0]["n"], 1, "a prefill only fills inputs")
        edited = {"subject": {"title": "写周报", "planned": 25}}
        dropped = self.host.call("fx.timer", "run.start", args=edited, request_id="start", board=board["board"])
        refs = self.host.reference_rows("fx.timer", "runs", "subject")
        self.assertEqual([(ref["owner_key"], ref["source_key"]) for ref in refs], [(dropped["returned"], "c1")])
        self.assertNotIn(manual["returned"], [ref["owner_key"] for ref in refs])
        self.assertEqual(self.rows("SELECT planned FROM pp_fx_timer__runs WHERE id=?", dropped["returned"])[0]["planned"], 25)

    def test_sharing_needs_the_install_time_binding(self):
        self.host.install("fx.cards")
        self.host.install("fx.board")
        spec = {"id": "cards>slot", "gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem"},
                "target": {"plugin": "fx.board", "module": "slot"},
                "calls": [{"function": "fx.board:item.place", "this": "source", "args": {"slot": {"from": "gesture", "field": "slot"}}}]}
        with self.assertRaisesRegex(ValueError, "绑定到同一张表"):
            self.host.register(spec)
        other = self.make("b.sqlite")
        other.install("fx.cards")
        result = other.install("fx.board", bind={"items": self.concrete("fx.cards", "cards", other)})
        self.assertTrue(any(item["kind"] == "rules" for item in result["warnings"]), "binding lists the rules already there")
        other.register(spec)
        self.card("c1", host=other)
        other.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": "c1"},
                       "target": {"plugin": "fx.board", "module": "slot"}, "values": {"slot": "morning"}}, request_id="place")
        self.assertEqual(self.rows("SELECT slot FROM pp_fx_cards__cards", host=other)[0]["slot"], "morning")
        other.gesture({"gesture": "stretch", "source": {"plugin": "fx.board", "module": "itemBlock", "key": "c1"},
                       "target": {"plugin": "fx.board", "module": "itemBlock", "key": "c1"}, "values": {"minutes": 55}},
                      request_id="stretch")
        self.assertEqual(self.rows("SELECT minutes FROM pp_fx_cards__cards", host=other)[0]["minutes"], 55,
                         "stretching in the board changes the card itself")


class RulesPerPlugin(HostCase):
    """4.5: a concrete table, many plugins; each plugin's guards and checks come and go with it."""

    def setUp(self):
        super().setUp()
        self.host.install("fx.cards")
        self.host.install("fx.board", bind={"items": self.concrete("fx.cards", "cards")})

    def data_hash(self):
        return self.rows("SELECT id,title,minutes,slot FROM pp_fx_cards__cards ORDER BY id")

    def item(self, key, title, slot=None):
        return self.host.call("fx.board", "item.create", args={"id": key, "title": title, "slot": slot}, request_id=f"item-{key}")

    def test_uninstall_unmounts_only_that_plugins_rules(self):
        with self.assertRaisesRegex(sqlite3.IntegrityError, "最多 40"):
            self.item("x", "长" * 41)
        with self.assertRaisesRegex(sqlite3.IntegrityError, "槽位已关闭"):
            self.card("y")
            self.host.call("fx.board", "item.place", this="y", args={"slot": "closed"}, request_id="closed")
        with notices.collecting() as raised:
            self.host.call("fx.board", "item.place", this="y", args={"slot": "late"}, request_id="late")
        self.assertEqual([item["plugin"] for item in raised], ["fx.board"])
        self.host.call("fx.cards", "card.rename", this="y", args={"title": "改名"}, request_id="r")
        with notices.collecting():
            self.host.call("fx.board", "item.create", args={"id": "m", "title": "长任务"}, request_id="m0")
        with notices.collecting() as raised:
            self.card("big", minutes=200)
        self.assertEqual([(item["plugin"], item["target"]["check"]) for item in raised], [("fx.cards", "long")])
        before = self.data_hash()
        verdicts = self.rows("SELECT * FROM platplus_check_verdict WHERE plugin_id='fx.cards'")
        self.assertEqual(self.host.invariants(), {"duplicate": [], "orphan": [], "missing": [], "misattributed": []})

        self.host.uninstall("fx.cards")
        drops = [row for row in self.ledger("fx.cards") if row["kind"] == "drop"]
        self.assertTrue(drops and all(row["actor"] == "platform.host" for row in drops), "the ledger records each removal")
        self.assertEqual(self.data_hash(), before, "uninstalling changes no row")
        self.assertEqual(self.rows("SELECT * FROM platplus_check_verdict WHERE plugin_id='fx.cards'"), verdicts)
        self.item("x", "长" * 41)  # fx.cards's maxLength left with it
        with self.assertRaisesRegex(sqlite3.IntegrityError, "槽位已关闭"):
            self.host.call("fx.board", "item.place", this="x", args={"slot": "closed"}, request_id="closed-2")
        with notices.collecting() as raised:
            self.host.call("fx.board", "item.place", this="x", args={"slot": "late"}, request_id="late-2")
        self.assertEqual([item["plugin"] for item in raised], ["fx.board"], "only the remaining plugin judges")
        self.assertEqual(self.host.invariants()["orphan"], [])

        self.host.call("fx.board", "item.place", this="x", args={"slot": "a"}, request_id="back")
        after_uninstall = self.data_hash()
        self.host.install("fx.cards")
        self.assertEqual(self.data_hash(), after_uninstall, "reinstalling changes no row")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "最多 40"):
            self.item("z", "长" * 41)
        self.assertEqual(self.host.invariants(), {"duplicate": [], "orphan": [], "missing": [], "misattributed": []})

    def test_a_stray_trigger_is_reported(self):
        with closing(self.host.connect()) as con:
            con.execute("CREATE TRIGGER pp_fx_ghost__cards__before_insert BEFORE INSERT ON pp_fx_cards__cards BEGIN SELECT 1; END")
            con.commit()
        self.assertEqual(self.host.invariants()["orphan"], ["pp_fx_ghost__cards__before_insert"])


CASES = [
    {"id": "ok", "title": "普通", "minutes": 30},
    {"id": "long-title", "title": "长" * 41, "minutes": 10},
    {"id": "no-title", "title": None, "minutes": 10},
    {"id": "negative", "title": "负数", "minutes": -5},
    {"id": "big", "title": "大任务", "minutes": 200},
]


def outcome(host, request_ids):
    """Per case: written?, refusal reason, verdicts (plugin, check, ok, message)."""
    with closing(host.connect()) as con:
        written = {row[0]: row for row in con.execute(f"SELECT id,title,minutes FROM {cards_table(con)}")}
        result = {}
        for case in CASES:
            verdicts = [tuple(row) for row in con.execute(
                "SELECT plugin_id,check_name,ok,message FROM platplus_check_verdict WHERE row_key=? AND request_id IN (%s) ORDER BY 1,2"
                % ",".join("?" * len(request_ids)), (case["id"], *request_ids))]
            result[case["id"]] = {"written": case["id"] in written, "verdicts": verdicts}
        return result


def cards_table(con):
    return con.execute("SELECT concrete FROM platplus_table_binding WHERE plugin_id='fx.cards' AND table_name='cards'").fetchone()[0]


class OnePipeline(HostCase):
    """4.7: the same case table through a plugin function, a rebind merge and two instances."""

    def by_function(self, host, holders=None):
        refused, ids = {}, []
        for index, case in enumerate(CASES):
            token = leases.HOLDER.set(holders[index % 2]) if holders else None
            try:
                host.call("fx.cards", "card.create", args=dict(case), request_id=f"case-{case['id']}")
                ids.append(f"case-{case['id']}")
            except sqlite3.IntegrityError as error:
                refused[case["id"]] = str(error)
            finally:
                if token:
                    leases.HOLDER.reset(token)
        return refused, ids

    def test_three_entries_judge_rows_the_same(self):
        first = self.make("function.sqlite")
        first.install("fx.cards")
        refused_function, ids = self.by_function(first)
        by_function = outcome(first, ids)

        second = self.make("instances.sqlite")
        second.install("fx.cards")
        holders = [leases.holder("fx.cards", "pane-1"), leases.holder("fx.cards", "pane-2")]
        refused_instances, ids = self.by_function(second, holders)
        by_instances = outcome(second, ids)

        third = self.make("merge.sqlite")
        third.install("fx.cards")
        third.install("fx.raw")
        for case in CASES:
            third.call("fx.raw", "entry.add", args=dict(case), request_id=f"raw-{case['id']}")
        preview = third.rebind_preview("fx.raw", "entries", self.concrete("fx.cards", "cards", third))
        applied = third.rebind_apply("fx.raw", "entries", self.concrete("fx.cards", "cards", third), preview["hash"])
        refused_merge = {item["key"]: item["message"] for item in applied["refused"]}
        by_merge = outcome(third, [applied["requestId"]])

        self.assertEqual(refused_function, refused_instances)
        self.assertEqual(refused_function, refused_merge)
        self.assertEqual(sorted(refused_function), ["long-title", "negative", "no-title"])
        strip = lambda result: {key: {"written": value["written"], "verdicts": [v[:2] + v[2:] for v in value["verdicts"]]}  # noqa: E731
                                for key, value in result.items()}
        self.assertEqual(strip(by_function), strip(by_instances))
        self.assertEqual(strip(by_function), strip(by_merge))
        self.assertEqual(by_function["big"]["verdicts"], [("fx.cards", "long", 0, "超过两小时的卡片请拆分")])

    def test_plugin_code_cannot_write_outside_the_pipeline(self):
        self.host.install("fx.cards")
        with closing(self.host.connect()) as con:
            from plugin_host import Context
            plugin = self.host.available["fx.cards"]
            context = Context(self.host, con, plugin, "card.list", self.host.bindings(con, "fx.cards"), None, {}, "x", 0)
            with self.assertRaisesRegex(ValueError, "只能读取"):
                context.sql("DELETE FROM {cards}")
        for name in NAMES:
            for path in (FIXTURES / name / "backend").glob("*.py"):
                text = path.read_text(encoding="utf-8")
                self.assertNotIn("sqlite3", text)
                self.assertNotIn(".execute(", text)


class Rebind(HostCase):
    def test_preview_matches_apply_and_the_old_table_stays_read_only(self):
        self.host.install("fx.cards")
        self.host.install("fx.raw")
        self.host.install("fx.timer")
        self.card("same", title="目标里的")
        for case in [{"id": "same", "title": "来源里的", "minutes": 5}, {"id": "new", "title": "新行", "minutes": 5},
                     {"id": "bad", "title": "长" * 50, "minutes": 5}]:
            self.host.call("fx.raw", "entry.add", args=case, request_id=f"raw-{case['id']}")
        target = self.concrete("fx.cards", "cards")
        old = self.concrete("fx.raw", "entries")
        preview = self.host.rebind_preview("fx.raw", "entries", target, {"same": "overwrite"})
        self.assertEqual((preview["rows"], [c["key"] for c in preview["conflicts"]], [r["key"] for r in preview["refused"]]),
                         (3, ["same"], ["bad"]))
        self.assertEqual(self.rows(f"SELECT title FROM {target} WHERE id='same'")[0]["title"], "目标里的", "a preview writes nothing")
        with self.assertRaises(ConflictError):
            self.host.rebind_apply("fx.raw", "entries", target, preview["hash"], {"same": "keep-target"})
        applied = self.host.rebind_apply("fx.raw", "entries", target, preview["hash"], {"same": "overwrite"})
        self.assertEqual(sorted((row["key"], row["ok"]) for row in applied["applied"]), [("bad", False), ("new", True), ("same", True)])
        self.assertEqual({row["id"]: row["title"] for row in self.rows(f"SELECT id,title FROM {target}")},
                         {"same": "来源里的", "new": "新行"})
        self.assertEqual(len(self.rows(f"SELECT * FROM {old}")), 3, "refused rows stay in the old table")
        with closing(self.host.connect()) as con, self.assertRaisesRegex(sqlite3.IntegrityError, "旧表只读"):
            con.execute(f"DELETE FROM {old}")
        self.assertEqual(self.concrete("fx.raw", "entries"), target)
        self.host.drop_retired(old)
        self.assertEqual(self.rows("SELECT name FROM sqlite_master WHERE name=?", old), [])
        self.assertEqual(self.rows("SELECT operation,entry FROM platplus_operation_log WHERE request_id=?", applied["requestId"]),
                         [{"operation": "fx.raw:rebind", "entry": "rebind"}])

    def test_new_keys_rewrite_references(self):
        self.host.install("fx.cards")
        self.host.install("fx.raw")
        self.host.install("fx.timer")
        self.card("dup")
        self.host.call("fx.raw", "entry.add", args={"id": "dup", "title": "来源", "minutes": 1}, request_id="raw-dup")
        target = self.concrete("fx.cards", "cards")
        preview = self.host.rebind_preview("fx.raw", "entries", target, {"dup": "new-key"})
        applied = self.host.rebind_apply("fx.raw", "entries", target, preview["hash"], {"dup": "new-key"})
        fresh = applied["applied"][0]["newKey"]
        self.assertTrue(fresh.startswith("dup-"))
        self.assertEqual({row["id"] for row in self.rows(f"SELECT id FROM {target}")}, {"dup", fresh})


class Chains(HostCase):
    def setUp(self):
        super().setUp()
        self.host.install("fx.cards")
        self.host.install("fx.timer")
        self.host.register(DROP_TO_TIMER)

    def drop(self, key, request_id):
        result = self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": key},
                                    "target": {"plugin": "fx.timer", "module": "clock"}}, request_id=request_id)
        return result["results"][0]["returned"]

    def log(self):
        return self.rows("SELECT card_id,seconds,started_at FROM pp_fx_cards__log ORDER BY rowid")

    def test_finishing_writes_the_card_log_once(self):
        self.card("c1", minutes=None)
        run = self.drop("c1", "drop-1")
        self.clock.value += timedelta(minutes=10)
        self.host.call("fx.timer", "run.finish", this=run, request_id="finish-1")
        self.assertEqual(self.log(), [{"card_id": "c1", "seconds": 600, "started_at": "写周报"}])
        self.host.call("fx.timer", "run.finish", this=run, request_id="finish-1")
        self.assertEqual(len(self.log()), 1, "replaying the finish writes nothing twice")
        self.assertEqual(self.rows("SELECT status FROM platplus_chain_log"), [{"status": "done"}])

    def test_the_clock_finishing_counts_as_finish(self):
        self.card("c2", minutes=None)
        self.host.call("fx.cards", "card.rename", this="c2", args={"title": "定时"}, request_id="r")
        run = self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": "c2"},
                                 "target": {"plugin": "fx.timer", "module": "clock"}}, request_id="d")["results"][0]["returned"]
        with closing(self.host.connect()) as con, con:
            con.execute("UPDATE pp_fx_timer__runs SET planned=300 WHERE id=?", (run,))
        self.clock.value += timedelta(minutes=30)
        self.host.call("fx.timer", "run.list")
        self.assertEqual(self.rows("SELECT status,elapsed FROM pp_fx_timer__runs")[0], {"status": "done", "elapsed": 300})
        self.assertEqual(self.log()[0]["seconds"], 300)

    def test_a_failed_chained_call_keeps_the_finish_and_tells(self):
        self.card("c3")
        run = self.drop("c3", "drop-3")
        with notices.collecting() as raised:
            self.host.call("fx.timer", "run.finish", this=run, request_id="finish-3")  # 0 seconds: the log guard refuses
        self.assertEqual(self.rows("SELECT status FROM pp_fx_timer__runs")[0]["status"], "done")
        self.assertEqual(self.log(), [])
        self.assertEqual(self.rows("SELECT status FROM platplus_chain_log")[0]["status"], "failed")
        self.assertIn("记录时长必须大于零", raised[0]["message"])

    def test_deleted_source_or_missing_plugin_skips_with_a_notice(self):
        self.card("c4")
        run = self.drop("c4", "drop-4")
        self.host.call("fx.cards", "card.delete", this="c4", request_id="del")
        self.clock.value += timedelta(minutes=1)
        with notices.collecting() as raised:
            self.host.call("fx.timer", "run.finish", this=run, request_id="finish-4")
        self.assertIn("来源已删除", raised[0]["message"])
        self.card("c5")
        run = self.drop("c5", "drop-5")
        self.host.uninstall("fx.cards")
        with notices.collecting() as raised:
            self.host.call("fx.timer", "run.finish", this=run, request_id="finish-5")
        self.assertIn("未安装", raised[0]["message"])
        self.assertEqual(self.rows("SELECT status FROM pp_fx_timer__runs WHERE id=?", run)[0]["status"], "done")

    def test_disabling_the_registration_keeps_only_the_reference(self):
        self.card("c6")
        run = self.drop("c6", "drop-6")
        self.host.set_state("cards>timer", "disabled")
        self.clock.value += timedelta(minutes=1)
        self.host.call("fx.timer", "run.finish", this=run, request_id="finish-6")
        self.assertEqual(self.log(), [])
        self.assertEqual(len(self.host.reference_rows("fx.timer", "runs", "subject")), 1)
        self.assertEqual(self.rows("SELECT subject__title,subject__state FROM ppv_fx_timer__runs WHERE id=?", run),
                         [{"subject__title": "写周报", "subject__state": "ok"}])
        self.host.call("fx.cards", "card.delete", this="c6", request_id="delete-disabled-source")
        self.assertEqual(self.rows("SELECT subject__state FROM ppv_fx_timer__runs WHERE id=?", run),
                         [{"subject__state": "deleted"}])


class Exclusive(HostCase):
    def test_one_subject_per_row_and_one_row_per_path(self):
        self.host.install("fx.cards")
        self.host.install("fx.tree")
        spec = {"id": "cards>span", "gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem"},
                "target": {"plugin": "fx.tree", "module": "span"}, "calls": [],
                "keep": [{"attachable": "subject", "on": "target", "from": "source", "map": {"title": "title"}}]}
        self.host.register(spec)
        for key, parent in (("root", None), ("a", "root"), ("b", "root")):
            self.host.call("fx.tree", "span.add", args={"id": key, "parent_id": parent}, request_id=f"span-{key}")
        self.card("c1")
        self.card("c2", title="第二张")

        def drop(card, span):
            return self.host.gesture({"gesture": "drop", "source": {"plugin": "fx.cards", "module": "cardItem", "key": card},
                                      "target": {"plugin": "fx.tree", "module": "span", "key": span}},
                                     request_id=f"drop-{card}-{span}")
        drop("c1", "root")
        with self.assertRaisesRegex(ConflictError, "上下级路径"):
            drop("c1", "a")
        with self.assertRaisesRegex(ConflictError, "已经绑定"):
            drop("c2", "root")
        self.host.release("fx.tree", "spans", "subject", "root")
        drop("c1", "a")
        drop("c1", "b")
        with self.assertRaisesRegex(ConflictError, "上下级路径"):
            drop("c2", "root")
        self.assertEqual(self.rows("SELECT id,subject__title FROM ppv_fx_tree__spans WHERE subject__key IS NOT NULL ORDER BY id"),
                         [{"id": "a", "subject__title": "写周报"}, {"id": "b", "subject__title": "写周报"}])


class Access(HostCase):
    def test_a_function_is_held_to_its_declaration(self):
        self.host.install("fx.cards")
        self.card("c1")
        self.host.call("fx.cards", "log.record", this="c1", args={"work": {"seconds": 5, "started_at": "x"}}, request_id="log")
        with self.assertRaises(AccessDenied):
            # card.delete declares only log.card_id; reading log.seconds is outside it
            with closing(self.host.connect()) as con:
                from plugin_host import Context
                from access_guard import guarded
                import schema_ledger
                plugin = self.host.available["fx.cards"]
                bindings = self.host.bindings(con, "fx.cards")
                reads, writes = plugin.access("card.delete", bindings)
                with guarded(con, "fx.cards:card.delete", reads, writes, entity_tables={}, triggers=schema_ledger.trigger_registry(con)):
                    Context(self.host, con, plugin, "card.delete", bindings, None, {}, "x", 0).sql("SELECT {log.seconds} FROM {log}")


if __name__ == "__main__":
    unittest.main()
