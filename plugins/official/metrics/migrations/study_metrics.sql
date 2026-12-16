-- Metric definitions and dashboard preferences of study.metrics, one JSON value per key
-- (the original system kept them in app_setting under the same keys).
CREATE TABLE IF NOT EXISTS study_metric_setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
