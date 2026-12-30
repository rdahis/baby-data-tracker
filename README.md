# Baby Data Tracker

A phone-first app for logging a baby's feeds, sleep, nappies, pumping and weight, shared by the parents and carers of
each family. Entries are encrypted on the phone: the server stores only sealed records it cannot open.

Made with love by sleep deprived parents.

## Run it

```bash
npm install        # first time only
npm run demo       # two made-up families in a separate database, http://localhost:8788
npm run dev        # an empty copy on this computer, http://localhost:8787
npm test
```

`npm run demo` prints one link per demo person (Alex and Sam in family A, Jo and Kim with twins in family B) and the
two recovery codes. Open each link in its own browser or private window. `http://localhost:8788/?as=Name` signs in as a
new person, who goes through onboarding.

Both commands turn on test sign-in (`AUTH_MODE=local`), which works only at `localhost`. Phones on the Wi-Fi cannot use
a copy on this computer: encryption in the browser needs https or localhost.

Every pull request runs `.github/workflows/ci.yml`: `npm test`, a Worker build without deploying, and two guards
(no edits to migrations already on main, no data files in git). It takes about a minute and needs no secrets.

## How it works

- **Sign-in:** Google, handled by the Worker itself (OAuth with PKCE; the ID token is checked with `jose`). A sign-in lasts
  60 days in an HttpOnly cookie.
- **Families:** a family has members (owner, parent or carer) and one or more babies. Pumping belongs to the family;
  everything else belongs to one baby.
- **Encryption:** the first parent's phone makes the family key. Every entry, name, birth date and the time zone is
  sealed with AES-GCM before it leaves the phone. Invite links carry the key after the `#`, which browsers never send to
  the server. The recovery code opens a sealed copy of the key kept on the server. Details and limits:
  [docs/multi-family.md](docs/multi-family.md).
- **Checks, totals, charts and CSVs** all run on the phone (`public/rules.js`, `public/summary.js`).
- **Sync:** phones ask "anything new since change N?" every 10 to 30 seconds while the app is open; the answer is
  usually an empty 204. One running timer per baby is enforced by the database with an opaque lock.

## Feeds

A feed is one or more breastfeeds and bottles. A new one joins the latest feed if it starts at most an hour after that
feed's last part ended; otherwise it starts a new feed. The rule lives in `public/feeds.js`, and the edit form can move a
breastfeed or bottle to another feed or give it one of its own.

## Where things are

| File | What it does |
|---|---|
| `public/app.js` | Screens: sign-in, onboarding, invites, Log, History, Trends, Settings |
| `public/crypto.js` | Family key, sealing, recovery codes, invite links, timer locks |
| `public/store.js` | Talks to the server; keeps keys and a copy of the entries on the phone (IndexedDB) |
| `public/rules.js` | Checks entries, timers, CSV files, importing the old app's entries |
| `public/feeds.js` | Groups breastfeeds and bottles into feeds |
| `public/summary.js` | Daily totals |
| `public/goals.js` | Age, fluid target and expected wet nappies, from each baby's birth date |
| `public/plan.js` | Next feed, next sleep and the day plan, from the baby's age and last 3 days |
| `public/time.js` | The family's time zone and daylight saving |
| `public/privacy.html`, `terms.html` | Made from `docs/privacy-policy.md` and `docs/terms.md` by `npm run pages` |
| `src/worker.js` | Sign-in, families, invites, sync; stores sealed records |
| `migrations/` | Database tables |
| `scripts/demo.mjs` | The demo families |
| `scripts/export-old.mjs` | Reads the old app's entries into a file for Import |

## Online

The app is meant to live at https://baby-data-tracker.com: Worker `baby-data-tracker`, D1 database `baby-data-tracker`.
[docs/launch-checklist.md](docs/launch-checklist.md) lists the steps to get it there, in order.

- Publish a change: merge it into `main`. When CI passes on that commit, `.github/workflows/deploy.yml` runs
  `npm run deploy`, which updates the online tables first, then the app. By hand: `npm test`, then `npm run deploy`.
- The action needs the repository secret `CLOUDFLARE_API_TOKEN`: in Cloudflare, My Profile → API Tokens → Create
  Token → "Edit Cloudflare Workers" template, add Account → D1 → Edit, limit it to this account and the
  baby-data-tracker.com zone. Then `gh secret set CLOUDFLARE_API_TOKEN --env production` and paste it.
- Secrets live only in Cloudflare: `npx wrangler secret put GOOGLE_CLIENT_SECRET`, and while the beta is invite-only,
  `BETA_EMAILS` (a JSON list of the emails allowed to start a family; anyone invited can join).
- `/admin` shows usage counts (active families, sign-ups, entries, time of day) to the emails in the `ADMIN_EMAILS`
  secret, also a JSON list. It reads only what the server keeps anyway and stores nothing new.
- Full backup: `npx wrangler d1 export baby-data-tracker --remote --output ~/Backups/baby-data-tracker.sql`. It holds
  only sealed records, but keep it out of this folder anyway.
- Never set `AUTH_MODE=local` on the deployed app: it turns test sign-in on.

The first app (Worker `baby-tracker`, database `baby`, at baby-tracker.rdahis.workers.dev, behind Cloudflare Access)
keeps running from its last deploy until it is retired. Nothing in this repository changes it any more.
`npm run export-old -- ~/Backups/old-entries.json` copies its entries into a file that Settings → Import reads.
