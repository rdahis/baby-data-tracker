-- Weighings, stored in whole grams. One logged on the day he was born counts as his birth weight.
CREATE TABLE weights (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,      -- time of the weighing
  weight_g INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX weights_time ON weights (started_at);
