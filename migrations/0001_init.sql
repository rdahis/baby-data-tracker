-- One table per kind of event. Times are UTC ISO strings; the app shows Melbourne time.
-- deleted_at: deleting hides a row, so Undo works and nothing is lost by accident.

CREATE TABLE feeds (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,                 -- NULL while a breastfeed timer is running
  kind TEXT NOT NULL CHECK (kind IN ('breast', 'bottle')),
  left_sec INTEGER NOT NULL DEFAULT 0,
  right_sec INTEGER NOT NULL DEFAULT 0,
  last_side TEXT CHECK (last_side IN ('left', 'right')),
  side_started_at TEXT,          -- when the current side's timer began
  volume_ml INTEGER,             -- bottle only
  milk TEXT CHECK (milk IN ('breast_milk', 'formula')),
  note TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);

CREATE TABLE sleeps (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,                 -- NULL while asleep
  note TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);

CREATE TABLE nappies (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,      -- time of the change
  wet INTEGER NOT NULL DEFAULT 0,
  dirty INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);

CREATE TABLE pumps (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  duration_min INTEGER,
  left_ml INTEGER NOT NULL DEFAULT 0,
  right_ml INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);

CREATE INDEX feeds_time ON feeds (started_at);
CREATE INDEX sleeps_time ON sleeps (started_at);
CREATE INDEX nappies_time ON nappies (started_at);
CREATE INDEX pumps_time ON pumps (started_at);

-- At most one feed timer and one sleep timer at a time, even if both phones tap at once.
CREATE UNIQUE INDEX one_running_feed ON feeds (kind) WHERE ended_at IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX one_running_sleep ON sleeps (ifnull(ended_at, 'running')) WHERE ended_at IS NULL AND deleted_at IS NULL;
