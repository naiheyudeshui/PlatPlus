-- Tables of the former study.productivity task service (plugins/official/productivity/migrations/study_task.sql,
-- study_schedule.sql and the pomodoro project table), kept to test binding existing data (ADR 0016).
-- Task model v1. Times remain device-local; one planned window per task.
CREATE TABLE IF NOT EXISTS study_schedule_item (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
 note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=4000),
 item_kind TEXT NOT NULL DEFAULT 'task' CHECK(item_kind IN ('task','review_block')),
 status TEXT NOT NULL DEFAULT 'needs_action' CHECK(status IN ('needs_action','in_progress','completed','cancelled')),
 importance REAL NOT NULL DEFAULT 0 CHECK(importance>=0 AND importance<=1),
 priority REAL NOT NULL DEFAULT 0 CHECK(priority>=0 AND priority<=1),
 category_id TEXT,
 parent_id TEXT REFERENCES study_schedule_item(id) ON DELETE RESTRICT,
 sort_order REAL NOT NULL DEFAULT 0,
 all_day INTEGER NOT NULL DEFAULT 1 CHECK(all_day IN (0,1)),
 start_at TEXT, duration_min INTEGER CHECK(duration_min IS NULL OR (typeof(duration_min)='integer' AND duration_min BETWEEN 1 AND 10080)),
 plan_end TEXT, due_at TEXT,
 rrule TEXT NOT NULL DEFAULT '', repeat_from TEXT NOT NULL DEFAULT 'schedule' CHECK(repeat_from IN ('schedule','completion')),
 scope_ref TEXT NOT NULL DEFAULT '',
 actual_first_at TEXT, actual_last_at TEXT, actual_seconds INTEGER NOT NULL DEFAULT 0 CHECK(actual_seconds>=0),
 completed_at TEXT, archived_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now','localtime')),
 CHECK(parent_id IS NULL OR parent_id<>id)
);
CREATE TABLE IF NOT EXISTS study_task_tag_def (
 id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(trim(name)) BETWEEN 1 AND 100),
 color TEXT NOT NULL DEFAULT '#4f7cac', status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 sort_order REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS study_task_dictionary_order (
 kind TEXT NOT NULL CHECK(kind IN ('category','tag')),
 item_id TEXT NOT NULL,
 sort_order INTEGER NOT NULL,
 PRIMARY KEY(kind,item_id)
);
CREATE TABLE IF NOT EXISTS study_task_tag (
 task_id TEXT NOT NULL REFERENCES study_schedule_item(id) ON DELETE CASCADE,
 tag_id TEXT NOT NULL REFERENCES study_task_tag_def(id) ON DELETE RESTRICT,
 PRIMARY KEY(task_id,tag_id)
);
CREATE TABLE IF NOT EXISTS study_task_dependency (
 predecessor_id TEXT NOT NULL REFERENCES study_schedule_item(id) ON DELETE CASCADE,
 successor_id TEXT NOT NULL REFERENCES study_schedule_item(id) ON DELETE CASCADE,
 kind TEXT NOT NULL DEFAULT 'FS' CHECK(kind IN ('FS','SS','FF','SF')),
 lag_min INTEGER NOT NULL DEFAULT 0 CHECK(typeof(lag_min)='integer' AND lag_min>=0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(predecessor_id,successor_id), CHECK(predecessor_id<>successor_id)
);
CREATE TABLE IF NOT EXISTS study_task_worklog (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES study_schedule_item(id) ON DELETE RESTRICT,
 occurrence_key TEXT NOT NULL DEFAULT '', source TEXT NOT NULL CHECK(source IN ('pomodoro','stopwatch','manual')),
 session_id TEXT UNIQUE, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
 seconds INTEGER NOT NULL CHECK(typeof(seconds)='integer' AND seconds>=0), note TEXT NOT NULL DEFAULT '',
 edited INTEGER NOT NULL DEFAULT 0 CHECK(edited IN (0,1)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(ended_at>=started_at), CHECK(source='manual' OR session_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS study_task_command (
 request_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, result_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_status ON study_schedule_item(status,archived_at);
CREATE INDEX IF NOT EXISTS idx_task_category ON study_schedule_item(category_id);
CREATE INDEX IF NOT EXISTS idx_task_parent ON study_schedule_item(parent_id,sort_order);
CREATE INDEX IF NOT EXISTS idx_task_tag_target ON study_task_tag(tag_id);
CREATE INDEX IF NOT EXISTS idx_task_successor ON study_task_dependency(successor_id);
CREATE INDEX IF NOT EXISTS idx_task_worklog_owner ON study_task_worklog(task_id);
CREATE TABLE IF NOT EXISTS study_schedule_occurrence (
  item_id TEXT NOT NULL REFERENCES study_schedule_item(id) ON DELETE CASCADE,
  original_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','skipped','moved')),
  moved_to TEXT,
  done_at TEXT,
  PRIMARY KEY (item_id, original_at)
);
CREATE TABLE IF NOT EXISTS wbp_study_pomodoro_pomodoro_project_legacy (
 id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(name)) BETWEEN 1 AND 100),
 color TEXT NOT NULL DEFAULT '#4f7cac' CHECK(length(color) BETWEEN 4 AND 32),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
