# Baby Data Tracker for any family: design

Status: APPROVED by Ricardo on 2026-12-29. App code starts once the feeds branch (PR #3) is merged.

The app moves to https://baby-data-tracker.com. Any family can sign in with Google, set up their baby and invite the
other parent. Entries are encrypted on the phone with a key the server never sees. The server keeps accounts, who
belongs to which family, and sealed records it cannot open.

| Today | After |
|---|---|
| One family, written into the code | Tables for families, babies, members and invites |
| Cloudflare Access with an email list | Google sign-in handled by the Worker, with a login cookie |
| The server checks entries, adds them up and writes the CSV | The browser does all of that; the server stores sealed records |
| One family's timezone, baby's name, birthday, pronouns and parents' names | Each family's own settings, names and timezone |
| baby-tracker.rdahis.workers.dev | baby-data-tracker.com |

## 1. Who can see what

The operator (Ricardo), Cloudflare and anyone holding a copy of the database see only the right-hand column.

| Data | Stored as | Readable by the server | Why the server keeps it |
|---|---|---|---|
| Every entry: times, amounts, sides, notes, who logged it | Sealed record | No | — |
| Baby's name and birth date | Sealed record | No | — |
| Family timezone and the recovery code | Sealed record | No | — |
| Each parent's display name | Sealed record | No | — |
| Google account ID (`sub`) and email | Plain | Yes | Login needs the ID. The email is kept to tell people about a data breach and to answer deletion requests |
| Which families a user belongs to, and their role | Plain | Yes | The server decides who may download which sealed records |
| How many babies a family has (random ids only) | Plain | Yes | Ties each record to a baby so deleting one baby deletes its records, and a twin's records cannot be moved to the other twin |
| How many records, their size in 512-byte steps, when they were written and changed | Plain | Yes | Unavoidable: the server receives every write. Sync needs the order |
| Whether a feed or sleep timer is running (an opaque value) | Plain | Yes | Stops two phones starting two timers at once (section 4) |
| IP addresses, request times | Cloudflare's network | Yes, by Cloudflare | Cloudflare routes every request |

Write times leak a rough activity pattern: a sealed record created at 03:10 and changed at 03:40 says something
happened for 30 minutes. That is the price of syncing through a server. The privacy policy says so.

## 2. Tables (migration 0005)

These go into a new, empty D1 database for the new Worker (section 10). Migrations 0001–0004 also run there and leave
the old tables empty; a later migration drops them once the old app is retired. Migration 0005 only creates tables,
so running it by mistake on the old database loses nothing.

```sql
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
  seq INTEGER NOT NULL DEFAULT 0,      -- goes up by one on every write; phones ask for records above the seq they have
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

-- join: makes the person a member. device: hands the key to a new phone of someone who is already a member.
CREATE TABLE invites (
  id_hash TEXT PRIMARY KEY,            -- derived from the secret in the link; the secret itself is never sent
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('join', 'device')),
  role TEXT CHECK (role IN ('parent', 'carer')),
  sealed_key TEXT,                     -- the family key sealed with the link's secret; erased when used
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,            -- 48 hours after created_at
  used_at TEXT,
  used_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE records (
  id TEXT PRIMARY KEY,                 -- made by the phone
  family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  baby_id TEXT REFERENCES babies(id) ON DELETE CASCADE,  -- NULL for family-wide records
  seq INTEGER NOT NULL,                -- the family's seq when this record last changed
  version INTEGER NOT NULL DEFAULT 1,  -- a change must name the version it read, so two phones cannot overwrite each other
  lock TEXT,                           -- opaque, set while a timer runs (section 4)
  key_id INTEGER NOT NULL,
  sealed TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX records_sync ON records (family_id, seq);
CREATE UNIQUE INDEX one_timer ON records (family_id, lock) WHERE lock IS NOT NULL AND deleted_at IS NULL;
```

D1 enforces foreign keys, so deleting a family deletes its members, babies, invites and records in one statement.

**Every query is scoped to a family the caller belongs to.** The Worker resolves the session and membership in one
query (`sessions` → `members` for the requested `family_id`), and every records query carries `family_id = ?` from that
result, never from the request body alone. A test signs in as a member of family A and tries every route against
family B's ids.

## 3. Encryption

All of it uses the browser's built-in WebCrypto. There is no library and no build step.

### Keys

1. **Family key.** 32 random bytes, made on the first parent's phone. Every record carries `key_id` (1 for now), so a
   later version can add new key generations (section 6). From it, HKDF-SHA-256 derives:
   - the record key (AES-GCM, 256 bits), `info = "bdt records v1"`
   - the timer key (HMAC-SHA-256), `info = "bdt timers v1"`
2. **Recovery code.** 16 random bytes (128 bits), shown once at onboarding as 26 Crockford base32 characters plus a
   4-character checksum, in six groups of five: `7KQ2M-9DXRT-…`. HKDF turns it into a key that seals the family key;
   the result is `families.recovery_wrap`. The code itself is also kept inside a sealed family record, so any family
   phone can show it again. Changing the code re-seals the same family key.
3. **Invite secret.** 16 random bytes, carried only in the link's `#` part:
   `https://baby-data-tracker.com/join#<22 characters>`. Browsers never send the part after `#` to a server. From it the
   phone derives the invite's id (`id_hash`, sent to the server) and a key that seals the family key (`sealed_key`).
   The server erases `sealed_key` when the invite is used, so an old link found later in a chat history opens nothing.

Each phone keeps the family key in IndexedDB and asks the browser to keep that storage (`navigator.storage.persist()`).

### A sealed record

```
sealed = base64url( 0x01 | 12-byte random IV | AES-GCM ciphertext and tag )
AAD    = "bdt1|" + family_id + "|" + record_id + "|" + (baby_id or "-") + "|" + key_id
```

The AAD binds each record to its family, id and baby. The server cannot move a record to another baby or family, or
swap two records, without decryption failing. The plaintext is JSON, padded with spaces to the next multiple of 512
bytes, so a nappy and a feed look the same size unless the note is long.

### What is inside

The fields copy today's columns, so `describe()`, the charts and the CSV keep working on the same shapes.

| `type` | `baby_id` | Fields |
|---|---|---|
| `family` | none | `timezone`, `recovery_code` |
| `member` | none | `user_id`, `name` (each parent writes their own) |
| `baby` | the baby | `name`, `birth_date` |
| `feed_part` | the baby | `feed_id`, `started_at`, `ended_at`, `kind`, `left_sec`, `right_sec`, `last_side`, `side_started_at`, `volume_ml`, `milk`, `note` |
| `sleep` | the baby | `started_at`, `ended_at`, `note` |
| `nappy` | the baby | `started_at`, `wet`, `dirty`, `note` |
| `weight` | the baby | `started_at`, `weight_g`, `note` |
| `pump` | none | `started_at`, `total_ml`, `note` (family-wide: pumped milk is not one twin's) |

Every record also carries `logged_by` and `updated_by` (user ids) and the phone's `created_at` and `updated_at`.
The feeds branch running in parallel decides the final shape of feed parts. If it adds a row for the feed itself
(for example a note per feed), that becomes a `feed` record with the same `feed_id`. This table is updated after that
branch merges.

## 4. Sync, timers and the "anything changed?" check

**Reading.** `GET /api/sync?family=…&since=<seq>` returns every record whose `seq` is above `since`, plus the family's
babies and members. The first load asks with `since=0`. A family logging 30 entries a day stores about 11,000 sealed
records a year, roughly 7 MB, so a new phone can download everything at once. When nothing has changed, the Worker
reads one row (`families.seq`) and answers `204 No Content`, which is the cheap check.

**Writing.** `POST /api/records` sends `id`, `baby_id`, the `version` it read (0 for a new record), `lock`, `key_id`
and `sealed`. One D1 batch, which runs as a transaction, raises `families.seq`, then inserts the record or updates it
`WHERE version = ?`. If another phone changed it first, nothing is saved and the phone hears `409`: it syncs and tries
again, as today.

**One timer per baby.** While a breastfeed or sleep timer runs, its record's `lock` is
`HMAC(timer key, baby_id + "|feed")` (or `"|sleep"`), cut to 22 characters. The unique index refuses a second running
timer with the same value, even when both phones tap at once. The server sees an opaque value, not which kind of
timer it is. Stopping the timer clears `lock`.

**Polling.** Today each open phone asks every 15 seconds. Instead, a phone asks:

- every 10 seconds while a timer runs or for 2 minutes after any change
- every 30 seconds otherwise
- never while the app is in the background, and at once when it comes back

A phone open 2 hours a day then makes about 350 requests a day, so a two-phone family makes about 700. Cloudflare's free
plan (100,000 requests a day) then covers about 140 active families. Workers Paid (US$5 a month, 10 million requests)
covers about 450. Beyond that, each extra family adds about 21,000 requests a month, less than 1 US cent at
US$0.30 per million. If that ever matters, a Durable Object per family can push "something changed" over a WebSocket
instead of polling. That is not part of this plan.

## 5. Login

Google sign-in runs inside the Worker, using the OAuth authorization code flow with PKCE. It asks only for `openid email`.

1. `GET /auth/google` makes a random `state`, PKCE verifier and `nonce`. It keeps them for 10 minutes in a
   `__Host-login` cookie (HttpOnly, Secure, SameSite=Lax) and redirects to Google.
2. `GET /auth/google/callback` checks that `state` matches the cookie and exchanges the code at
   `https://oauth2.googleapis.com/token`, sending the verifier and the client secret. It then checks the ID token with
   `jose` against Google's keys (`https://www.googleapis.com/oauth2/v3/certs`): issuer, audience = our client ID, the
   `nonce`, and `email_verified`.
3. The user is found or created by `sub`; the email is updated if it changed. A new session gets 32 random bytes in
   the cookie `__Host-session` (HttpOnly, Secure, SameSite=Lax, Path=/). The database keeps only its SHA-256 hash.
4. Sessions last 60 days and are extended on use when less than 30 days are left, so nobody is logged out at 3am.
5. `POST /auth/logout` deletes the session row. "Sign out everywhere" deletes all of the user's sessions.

Writes also require `Content-Type: application/json` (as today) and an `Origin` header equal to the site's own.

**Local and test mode.** `AUTH_MODE=local` adds `GET /auth/dev?as=<name>`, which signs in a made-up user without
Google. The Worker refuses it unless the request's host is `localhost` or `127.0.0.1`, so an accidental
`AUTH_MODE=local` on the live site still lets nobody in.

**Beta gate.** While the `BETA_EMAILS` secret is set (a JSON list), only those emails can create a new family. Anyone
can still join through an invite. Deleting the secret opens sign-up to everyone.

Secrets: `GOOGLE_CLIENT_SECRET` and `BETA_EMAILS`, both set with `npx wrangler secret put`. The client ID is not secret
and goes in `wrangler.jsonc` vars.

## 6. Families, invites, new phones and recovery

**Start a family.** The phone makes the family id, family key, recovery code, first baby id and the first sealed
records. It sends them in one request; the server creates `families`, `members` (role `owner`), `babies` and `records`
together.

**Invite the other parent.** Settings → Invite. The phone makes an invite secret, seals the family key with it, sends
`id_hash` and `sealed_key`, and offers the link through the phone's share sheet (WhatsApp, Messages, AirDrop) or a QR
code. The other parent opens it, signs in with Google, agrees to the terms, types their name, and is in. A single D1
batch marks the invite used, erases `sealed_key` and adds the member, so an invite works once. It expires after 48
hours. Members see each other's names and Google emails in Settings, so a stranger who used a leaked link is visible
and an owner can remove them.

**A new phone for someone already in the family.** On any family phone: Settings → Add a phone shows a QR code. The new
phone's camera opens it, the person signs in with Google, and the key arrives the same way as an invite (kind
`device`, no new member). The QR code comes from one vendored file (`public/vendor/qrcode.js`, MIT licence, about
20 KB), which keeps the no-build rule.

**Recovery.** A member who has lost every phone signs in with Google, types the recovery code, and the phone opens
`recovery_wrap`. If every family phone is lost and nobody has the code, the entries cannot be opened by anyone,
including Ricardo. The family can start over with a new key and delete the unreadable records.

**Removing someone.** An owner removes a member: the server deletes the membership and their sessions, so they can
download nothing more. They still have whatever their phone already holds, and they know the old key.

**Key rotation is left for later.** The first version does not make new key generations. A new key would have to reach
the other members' phones sealed with something the removed person does not know, and the family's only shared secrets
(the family key and the recovery code) are ones the removed person may have. Doing it safely needs a key pair per phone,
which is a bigger change. Until then, removal protects only new entries, and only because the server refuses the removed
person: it does not re-encrypt anything. The settings screen and the privacy policy say so.

**Deleting.**

- Deleting an entry hides it for Undo, as today. A daily Cron Trigger erases hidden records after 30 days, along with
  expired sessions and invites.
- "Delete my account" erases the user, their sessions and memberships. If they were the family's last member, it also
  erases the family with all its babies and records.
- "Delete this family" (owner only) erases the family, its babies, records, invites and memberships at once.
- D1's point-in-time restore keeps changes for 30 days on the paid plan, so erased data leaves backups within 30 days.
  It is ciphertext anyway.

## 7. What moves to the browser

The new screens and moved logic go into these files:

- **`public/crypto.js`:** keys, sealing, recovery code and invite links.
- **`public/store.js`:** sync and the IndexedDB copy.
- **`public/rules.js`:** today's `clean()` checks, unchanged in meaning: the same limits and messages, run before
  sealing. The timer arithmetic (`addElapsed`, switch and stop) moves here too.
- **CSV and a full JSON export:** built in the browser and downloaded as a file. The JSON export can be imported again,
  which is also how Ricardo's current entries move over (section 9).
- **`public/time.js`:** gains `setTimeZone()`, so every family's days follow its own timezone, daylight saving
  included.
- **`public/goals.js`:** takes the baby's birth date as an argument instead of `BIRTH_DAY`.
- **The 22 places that named one family's baby, parents, birthday or timezone:** they now read the family's records.
  A sentence such as "He woke up" now uses each baby's own name, as in "Bubba woke up" or "Add Bubba's weight".
- **Twins:** a family with more than one baby gets a row of baby buttons at the top of Log, History and Trends.
- **Tagline:** "Made with love by sleep deprived parents" appears as a quiet footer line in four places:
  - the welcome page, under the sign-in button
  - the last onboarding screen
  - the bottom of Settings, next to the version
  - the foot of the privacy, terms and sources pages

  It never appears on Log, History or Trends, which stay for one-handed use at 3am.

The server's code shrinks to login, membership, invites and a store of sealed records. It no longer imports `time.js`.

**Browser hardening**, because a script injected into the page could read the key:

- A Content-Security-Policy of `default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none';
  frame-ancestors 'none'`.
- No inline `onclick` attributes. There is one today, in the offline banner.
- No third-party scripts.
- Every value shown is escaped with `esc()`, as now.

## 8. Medical guides and their sources

Each Log and Trends note that uses a target gets this line: "General guide for healthy babies born at term. Not medical
advice: check with your nurse, midwife or GP." A small page, `/sources`, lists:

- **Fluid target**
  - The guide: 150 ml per kg a day from day 5 to 3 months, then 120 ml per kg to 6 months.
  - Sources: Better Health Channel (Victorian Government), "Bottle feeding – nutrition and safety", and Queensland
    Health, "Infant formula feeding". Both follow the NHMRC Infant Feeding Guidelines (2012), which cover healthy term
    babies over 2.5 kg.
- **Wet nappies**
  - The guide: at least 1 on day 1, rising by one a day to at least 5 heavy wet disposable nappies (6 cloth) from
    day 5.
  - Source: Australian Breastfeeding Association, "Feeds and nappies in the first week".
- **"Usual from week 4" line (750 ml)**
  - The study: Kent et al. (2006), "Volume and frequency of breastfeedings and fat content of breast milk throughout
    the day", Pediatrics 117(3). It test-weighed 71 exclusively breastfed babies aged 1–6 months.
  - **To check before launch:** I could not confirm the paper's exact daily mean. Ricardo or a session with the full
    text should check that 750 ml matches it, or change the line.

Preterm and small babies have different needs, so the onboarding asks nothing about them and the note says so.

## 9. Moving Ricardo's family in as family 1

1. **Full backup** of the old database, outside the repo and never committed:
   `npx wrangler d1 export baby --remote --output ~/Backups/baby-2027-01-XX.sql`.
2. **Export.** `scripts/export-old.mjs` reads every table of the old database with
   `wrangler d1 execute baby --remote --json` (read-only) and writes `old-entries.json` to a path Ricardo gives,
   outside the repo.
3. **New family.** Ricardo signs in to the new site and creates the family with the baby's name, birth
   date and time zone, and saves the recovery code.
4. **Mariana joins** through an invite, so both user ids exist before the import.
5. **Import.** Settings → Import → `old-entries.json`. The browser asks who "Ricardo" and "Mariana" are in the old
   data (one dropdown each), turns every row into a sealed record, and uploads them in batches of 100. The old ids are
   kept, so importing twice does not duplicate anything.
6. **Check.** The import screen shows how many entries of each kind the file holds, and afterwards how many were left
   out (deleted ones and running timers). Ricardo compares the Trends screens of the old and new apps for the last
   14 days.
7. **Old app stays up.** It keeps running, untouched, until Ricardo decides to retire it. Retiring it means a final
   backup, then deleting the old Worker, its Cloudflare Access application and its database, each with Ricardo's OK.

## 10. Deploying

- **A new Worker,** `baby-data-tracker`, with a new D1 database `baby-data-tracker` created with location hint `oc`
  (Oceania). It is served at baby-data-tracker.com through a custom domain in `wrangler.jsonc`, with
  `"workers_dev": false` and `"preview_urls": false`.
- **The old Worker** `baby-tracker` keeps its last deployed version and its own database.
- **Before the merge,** the commit on `main` gets the tag `old-app-final`, so the old app can still be rebuilt from
  there if it needs an urgent fix.
- **Headers:** the Content-Security-Policy and related headers go in `public/_headers` for static files and in the
  Worker for `/api` and `/auth`.
- **Cron:** a daily Cron Trigger runs the cleanup in section 6.
- **No analytics:** no Cloudflare Web Analytics, and Workers logs record errors only, never request bodies.
- **Ricardo's OK each time:** each Cloudflare or Google step waits for Ricardo. That covers creating the database, setting
  secrets, the first deploy and every later one, and adding the domain.

## 11. Threat model

**It protects against:**

1. A leaked database, export or backup: sealed records plus the metadata in section 1.
2. Ricardo browsing the database, and Cloudflare staff.
3. A legal request for stored data: the operator can only hand over ciphertext and metadata.
4. Another family: the server checks membership on every request, and each family has its own key.
5. An old invite link found later: its sealed key was erased when it was used or expired.
6. The server tampering with entries: AES-GCM detects any change, and the AAD stops records being moved or swapped.

**It does not protect against:**

1. **A bad code update.** Whoever controls the code, the GitHub account or the Cloudflare account can ship a version
   that copies keys from phones the next time they open the app. This is the main limit of encryption in a web app.
   What makes the promise checkable is:
   - a public repository
   - tagged releases with a changelog
   - two-factor login on GitHub, Cloudflare and Google
   - a privacy policy that states this limit
2. **A phone someone else has unlocked,** or malware on it.
3. **A bug that injects script into the page.** The Content-Security-Policy and escaping reduce this risk.
4. **Metadata:** who has an account, which family they belong to, how many babies there are, and when records are
   written.
5. **A server that deletes, withholds or rolls back records.** It cannot read or forge them, but it can make them
   disappear or show an older version.
6. **Lost keys.** If every family phone's storage is cleared and nobody has the recovery code, the entries are gone.
   Safari can clear a site's storage after 7 days without a visit unless the app was added to the Home Screen, so
   onboarding asks parents to add it.

## 12. Order of work once the feeds branch is merged

1. **Server and migration 0005:** login, sessions, membership, invites, sealed-record sync, timer locks and versions.
   - Tests: one family cannot reach another, logins and sessions are checked, invites are single-use and expire, two
     timers are refused, and stale versions are refused.
2. **`public/crypto.js`, `public/store.js` and `public/rules.js`:**
   - Tests: seal and open round-trips, a tampered record or a wrong AAD fails, and a mistyped recovery code is caught
     by its checksum.
   - Today's `clean()` tests move here.
3. **Screens:**
   - welcome page, onboarding, invite and join, add a phone, recovery
   - Settings: members, babies, timezone, export and import, sign out, delete
   - baby buttons for twins and the `/sources` page
   - names, timezone and pronouns from the family's settings
4. **Demo:** `npm run demo` with two made-up families, to try isolation and invites by hand, plus the old-data import.
5. **Privacy and terms pages** in `public/`. Then the deploy steps, each with Ricardo.

Each step is its own commit, and `npm test` passes before each one.
