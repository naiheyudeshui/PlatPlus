"""Schema ledger (audited migrations, compiled triggers, drift) and the operation access guard."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend")]
import schema_ledger
from access_guard import AccessDenied, AuditedConnection, guarded
from workbench import Workbench

TASKS, WORKLOG = "pp_study_tasks__tasks", "pp_study_tasks__worklog"


class SchemaGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.app = Workbench(ROOT, Path(cls.directory.name), seed=True)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def connect(self, path=None):
        return closing(sqlite3.connect(path or self.app.database, factory=AuditedConnection))

    def fresh(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Workbench(ROOT, Path(directory.name)).database

    def task_id(self, con):
        return con.execute(f"SELECT id FROM {TASKS} WHERE rrule='' ORDER BY id LIMIT 1").fetchone()[0]

    def guard(self, con, reads=(), writes=()):
        return guarded(con, "test.op", set(reads), set(writes), entity_tables={},
                       triggers=schema_ledger.trigger_registry(con))

    # Ledger -------------------------------------------------------------------
    def test_restart_is_idempotent_and_leaves_no_drift(self):
        path = self.fresh()
        with self.connect(path) as con:
            rows = con.execute("SELECT count(*) FROM platplus_schema_change").fetchone()[0]
            compiled = con.execute("SELECT count(*) FROM platplus_schema_object WHERE type='trigger' AND declared=1").fetchone()[0]
        again = Workbench(ROOT, path.parent)
        self.assertEqual((again.installed_now, again.seeded), ([], []))
        with self.connect(path) as con:
            self.assertEqual(con.execute("SELECT count(*) FROM platplus_schema_change").fetchone()[0], rows)
            self.assertEqual(con.execute("SELECT count(*) FROM platplus_schema_object WHERE type='trigger' AND declared=1").fetchone()[0],
                             compiled)
            report = schema_ledger.drift(con)
        self.assertGreater(compiled, 0)
        self.assertEqual((report["missing"], report["changed"], report["unrecorded"]), ([], [], []))

    def test_edited_migration_and_migration_triggers_are_refused(self):
        with self.connect(self.fresh()) as con:
            schema_ledger.apply_migration(con, "fixture", "1", "notes.sql", "CREATE TABLE fixture_notes (id TEXT);")
            self.assertIsNone(schema_ledger.apply_migration(con, "fixture", "1", "notes.sql", "CREATE TABLE fixture_notes (id TEXT);"))
            with self.assertRaises(schema_ledger.SchemaDrift):
                schema_ledger.apply_migration(con, "fixture", "1", "notes.sql", "CREATE TABLE fixture_notes (id TEXT, body TEXT);")
            trigger = ("CREATE TABLE fixture_log (id TEXT);\n"
                       "CREATE TRIGGER fixture_t AFTER INSERT ON fixture_notes BEGIN INSERT INTO fixture_log VALUES (NEW.id); END;")
            with self.assertRaisesRegex(ValueError, "不能创建触发器"):
                schema_ledger.apply_migration(con, "fixture", "1", "log.sql", trigger)
            self.assertIsNone(con.execute("SELECT 1 FROM sqlite_master WHERE name='fixture_log'").fetchone())
            change = con.execute("SELECT kind,changes_json FROM platplus_schema_change WHERE object='notes.sql'").fetchone()
            self.assertEqual(change[0], "migration")
            self.assertIn("fixture_notes", change[1])

    def test_trigger_edited_outside_the_ledger_is_reported_and_not_overwritten(self):
        path = self.fresh()
        with self.connect(path) as con:
            name, sql = con.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'pp_%' ORDER BY name LIMIT 1").fetchone()
            con.execute(f'DROP TRIGGER "{name}"')
            con.execute(sql.replace("BEGIN", "BEGIN SELECT 1;", 1))
            con.commit()
            self.assertIn(name, schema_ledger.drift(con)["changed"])
        with self.assertRaisesRegex(schema_ledger.SchemaDrift, name):
            Workbench(ROOT, path.parent)

    # Access guard ---------------------------------------------------------------
    def test_top_level_access_is_limited_to_the_declaration(self):
        with self.connect() as con:
            task = self.task_id(con)
            with self.assertRaisesRegex(AccessDenied, f"未声明写入 {TASKS}.title"):
                with self.guard(con, reads={(TASKS, "id")}, writes={(TASKS, "status")}):
                    con.execute(f"UPDATE {TASKS} SET title='guarded' WHERE id=?", (task,))
            with self.assertRaisesRegex(AccessDenied, f"未声明读取 {TASKS}.title"):
                with self.guard(con, reads={(TASKS, "id")}):
                    con.execute(f"SELECT title FROM {TASKS}").fetchall()
            with self.assertRaisesRegex(AccessDenied, "不允许访问数据库"):
                with self.guard(con):
                    con.execute("ATTACH DATABASE ':memory:' AS other")
            con.rollback()
            # The guard is removed afterwards and cannot be replaced while active.
            con.execute(f"SELECT title FROM {TASKS}").fetchall()

    def test_recreating_an_existing_object_is_allowed_but_new_schema_is_not(self):
        with self.connect() as con:
            con.execute(f"CREATE INDEX IF NOT EXISTS idx_tasks_status ON {TASKS}(status)")
            con.commit()
            with self.guard(con):
                con.execute(f"CREATE TABLE IF NOT EXISTS {TASKS} (id TEXT)")
                con.execute(f"CREATE INDEX IF NOT EXISTS idx_tasks_status ON {TASKS}(status)")
            for statement in ("CREATE TABLE IF NOT EXISTS study_new_table (id TEXT)",
                              f"CREATE INDEX IF NOT EXISTS study_new_index ON {TASKS}(title)",
                              "DROP INDEX idx_tasks_status"):
                with self.subTest(statement=statement), self.assertRaisesRegex(AccessDenied, "不能修改表结构"):
                    with self.guard(con):
                        con.execute(statement)
            con.rollback()

    def test_compiled_trigger_completes_a_write_back_the_caller_did_not_declare(self):
        with self.connect() as con:
            task = self.task_id(con)
            insert = {(WORKLOG, column) for column in ("insert", "id", "task_id", "source", "session_id",
                                                       "started_at", "ended_at", "seconds")}
            with self.guard(con, writes=insert) as active:
                con.execute(f"""INSERT INTO {WORKLOG} (id,task_id,source,session_id,started_at,ended_at,seconds)
                    VALUES ('guard-log',?,'manual',NULL,'2031-01-01T10:00','2031-01-01T10:30',1800)""", (task,))
            self.assertEqual(active.warnings, [])
            self.assertEqual(con.execute(f"SELECT actual_seconds FROM {TASKS} WHERE id=?", (task,)).fetchone()[0], 1800)
            con.rollback()

    def test_unknown_trigger_is_allowed_with_a_warning(self):
        with self.connect() as con:
            task = self.task_id(con)
            con.execute(f"""CREATE TRIGGER rogue_note AFTER INSERT ON {WORKLOG}
                BEGIN UPDATE {TASKS} SET note=note WHERE id=NEW.task_id; END""")
            insert = {(WORKLOG, column) for column in ("insert", "id", "task_id", "source", "session_id",
                                                       "started_at", "ended_at", "seconds")}
            with self.guard(con, writes=insert) as active:
                con.execute(f"""INSERT INTO {WORKLOG} (id,task_id,source,session_id,started_at,ended_at,seconds)
                    VALUES ('rogue-log',?,'manual',NULL,'2031-01-01T10:00','2031-01-01T10:30',60)""", (task,))
            self.assertIn({"trigger": "rogue_note", "access": "write", "table": TASKS, "column": "note"}, active.warnings)
            con.rollback()

    def test_a_function_runs_under_its_declaration_on_the_bound_tables(self):
        with closing(self.app.connect()) as con:
            bindings = self.app.host.bindings(con, "study.calendar")
        reads, writes = self.app.host.available["study.calendar"].access("event.place", bindings)
        # The calendar's events are the task table: placing one writes the task's start.
        self.assertIn((TASKS, "start_at"), writes)
        self.assertNotIn((TASKS, "due_at"), writes)
        self.assertNotIn((WORKLOG, "insert"), writes)


if __name__ == "__main__":
    unittest.main()
