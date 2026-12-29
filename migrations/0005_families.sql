-- Any family can sign up. Entries are encrypted on the phone, so the server stores sealed records it cannot open,
-- plus who belongs to which family. See docs/multi-family.md.
-- This only creates tables: running it on the old database by mistake changes nothing there.

-- Google's `sub` is the login. The email is kept only to contact the person about their account.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

-- One row per signed-in browser. Only a SHA-256 hash of the cookie is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE families (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,      -- goes up by one on every change; phones ask for what came after the seq they have
  key_id INTEGER NOT NULL DEFAULT 1,   -- which generation of the family key seals new records
  recovery_wrap TEXT,                  -- the family key sealed with the recovery code; useless without the code
  created_at TEXT NOT NULL
);

-- carer: can log and read, cannot invite, remove people or delete the family.
CREATE TABLE members (
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'parent', 'carer')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (family_id, user_id)
);
CREATE INDEX members_user ON members (user_id);

-- Names and birth dates are sealed records; this row only says the baby exists.
CREATE TABLE babies (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX babies_family ON babies (family_id);

-- join: makes the person a member. device: hands the key to a new phone of someone already in the family.
CREATE TABLE invites (
  id_hash TEXT PRIMARY KEY,            -- derived from the secret in the link; the secret itself never reaches the server
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('join', 'device')),
  role TEXT CHECK (role IN ('parent', 'carer')),
  sealed_key TEXT,                     -- the family key sealed with the link's secret; erased when used
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX invites_family ON invites (family_id);

CREATE TABLE records (
  id TEXT PRIMARY KEY,                 -- made by the phone
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  baby_id TEXT REFERENCES babies(id) ON DELETE CASCADE,  -- NULL for family-wide records
  seq INTEGER NOT NULL,                -- the family's seq when this record last changed
  version INTEGER NOT NULL DEFAULT 1,  -- a change names the version it read, so two phones cannot overwrite each other
  lock TEXT,                           -- opaque, set while a timer runs
  key_id INTEGER NOT NULL,
  sealed TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX records_sync ON records (family_id, seq);
CREATE INDEX records_baby ON records (baby_id);
-- At most one running feed timer and one running sleep timer per baby, even if both phones tap at once.
CREATE UNIQUE INDEX one_timer ON records (family_id, lock) WHERE lock IS NOT NULL AND deleted_at IS NULL;
