# Launch checklist: Ricardo's own steps

Claude does the code. These steps need Ricardo's own accounts, money or judgement. Do them in this order.
Never paste a client secret, password or code into a chat: type secrets only into `npx wrangler secret put`.

Status on 2026-12-29: the app is live at https://baby-data-tracker.com with open sign-up, and the old app is retired.
Still open: two-factor login (step 5), the lawyer's checks (step 7), auto-renew for the domain (step 1) and one Google
client (step 10). This repository, `rdahis/baby-data-tracker`, is the main one; the private `rdahis/baby-tracker` is
an archive of the old history.

## 1. Domain

- [x] Buy baby-data-tracker.com on Cloudflare Registrar (done 2026-12-29).
- [ ] Optional: also buy babydatatracker.com, about US$10 a year. It is unregistered as of 2026-12-29, and people
      often drop the hyphens. Claude would then add a redirect from it.
- [ ] Turn on auto-renew: Cloudflare dashboard → Domain Registration → Manage domains → baby-data-tracker.com →
      Auto-renew.

Nothing else is needed for the domain: Cloudflare already holds its DNS. Claude adds the domain to the Worker at
deploy time, after your OK.

## 2. Contact email (about 5 minutes)

- [x] Cloudflare dashboard → baby-data-tracker.com → Email → Email Routing → Get started.
- [x] Create the address `hello@baby-data-tracker.com`. Set its destination to the Gmail you read, then confirm the
      email Cloudflare sends there.

## 3. Prove to Google that you own the domain (about 10 minutes)

Use the same Google account as for step 4.

- [x] Open https://search.google.com/search-console → Add property → **Domain** → `baby-data-tracker.com`.
- [x] Copy the `google-site-verification=…` text.
- [x] Cloudflare dashboard → baby-data-tracker.com → DNS → Records → Add record: Type `TXT`, Name `@`, Content the
      copied text → Save.
- [x] Back in Search Console → Verify. It can take a few minutes.

## 4. Google sign-in (about 20 minutes)

Done 2026-12-29: project `baby-data-tracker`, client "Baby Data Tracker web", its ID in `wrangler.jsonc`.

Use a **new** Google Cloud project, so the old app's sign-in client ("Cloudflare Access" in project
`baby-tracker-519005`) stays untouched until the old app is retired. Google also recommends separate projects for
testing and production.

- [x] https://console.cloud.google.com → project menu → New project → name `Baby Data Tracker` → Create, then select
      it.
- [x] Google Auth Platform → Get started.
  - App name: `Baby Data Tracker`.
  - User support email: your Gmail. It must be a Google account or group you manage.
  - Audience: **External**.
  - Contact email: hello@baby-data-tracker.com.
  - Create.
- [x] Branding:
  - Home page `https://baby-data-tracker.com`
  - Privacy policy `https://baby-data-tracker.com/privacy`
  - Terms `https://baby-data-tracker.com/terms`
  - Authorized domain `baby-data-tracker.com`
  - Skip the logo for now: a logo adds to the review.
- [x] Data access → Add or remove scopes → tick only `openid` and `.../auth/userinfo.email` → Update → Save.
- [x] Clients → Create client → Web application, name `Baby Data Tracker web`.
  - Authorized JavaScript origins: `https://baby-data-tracker.com`.
  - Authorized redirect URIs: `https://baby-data-tracker.com/auth/google/callback`.
  - Create.
- [x] Give Claude the **client ID**. It is not secret.
- [x] Keep the **client secret** on screen and type it only when Claude asks you to run
      `npx wrangler secret put GOOGLE_CLIENT_SECRET`.
- [x] Audience → Test users → add your Gmail and Mariana's. Until step 9, only test users can sign in.
      Not needed in the end: the app went to production the same day.

## 5. Accounts that can change the code (about 15 minutes)

Whoever controls these can ship a version of the app that reads families' keys, so each needs two-factor login, with
an authenticator app or security key, not SMS:

Skipped for now (Ricardo, 2026-12-29). Do it before opening sign-ups beyond friends. When it is done, add back to
`docs/privacy-policy.md` ("The code you run") the sentence "We protect our accounts with two-factor login."

- [ ] GitHub
- [ ] Cloudflare
- [ ] The Google account that owns the project

## 6. Decisions only you can make

- [x] **Who runs the app.** The privacy policy names an operator: you personally, or an organisation.
      Decided: Ricardo personally, Melbourne.
- [x] **Public repository.** Making the code public is what lets families check the encryption promise. Claude checks
      the git history for secrets and entries before you flip it.
      Decided: public, as a fresh repository `rdahis/baby-data-tracker` with one starting commit, so the old
      history that named the baby stays private in `rdahis/baby-tracker`.
- [x] **Beta list.** Decide whose emails go in `BETA_EMAILS`, the people allowed to create a family at first.
      Decided: Ricardo's Gmail and Mariana's. The list lives only in the secret, never in the repo.
      Removed on 2026-12-29: anyone who signs in with Google can create a family.
- [x] **Countries.** Australia only during the beta, or everyone? Australia only is simpler under GDPR.
      Decided: everyone, so the GDPR questions in step 7 apply.

## 7. Legal checks (a lawyer, before opening sign-ups beyond friends)

Claude's drafts are in `docs/privacy-policy.md` and `docs/terms.md`. Ask the lawyer to check:

1. **Privacy Act.** Whether the app counts as a "health service" under the Privacy Act 1988. If it does, the
   small-business exemption does not apply and the Australian Privacy Principles do.
2. **Overseas disclosure.** The wording on Cloudflare and Google holding data overseas (APP 8).
3. **GDPR**, if EU or UK families can sign up:
   - the legal bases, including explicit consent for health data
   - whether an EU or UK representative is needed
4. **Liability.** Limitation-of-liability wording valid under the Australian Consumer Law for a free service.
5. **Medical device rules.** Whether showing fluid targets and nappy minimums could make the app a medical device
   under the TGA's software rules. The app only records and compares against published guides.
6. **The name.** A trade mark search for "Baby Data Tracker" at IP Australia, and in the US if you launch there. The
   name is descriptive, so it is unlikely to clash, but also hard to protect.
7. **Your employer.** Whether a personal app sits within Monash's outside-work and intellectual property rules.

Also check one medical source yourself: the "usual 750 ml from week 4" line cites Kent et al. (2006), and its exact
daily mean needs confirming (see `docs/multi-family.md`, section 8).

## 8. Going live (Claude runs each command, with your OK each time)

Done 2026-12-29: all ten steps. The old entries (145 live) are in the new app, and the import file is deleted.

The branch already works on this computer with `npm run demo`. Going live takes these steps, in order:

1. Merge the branch into `main`.
2. Create the database in Cloudflare's Oceania region: `npx wrangler d1 create baby-data-tracker --location oc`. Its
   id goes into `wrangler.jsonc` in place of the placeholder, and the client ID from step 4 goes into
   `GOOGLE_CLIENT_ID`. Claude commits both: neither is secret.
3. You type the secrets: `npx wrangler secret put GOOGLE_CLIENT_SECRET`, and
   `npx wrangler secret put BETA_EMAILS` with a list such as `["you@gmail.com","mariana@gmail.com"]`.
4. `npm run deploy`. This creates the Worker `baby-data-tracker` and attaches baby-data-tracker.com. The old app is not
   touched.
5. Check the site: sign in with Google, create a test family, invite a second account, add a phone, use the recovery
   code, delete the test family.

Then move your family in (details in `docs/multi-family.md`, section 9):

6. A full backup of the old database, outside the repo:
   `npx wrangler d1 export baby --remote --output ~/Backups/baby-before-move.sql`. The command needs the old
   `wrangler.jsonc`, so Claude runs it from a checkout of the old `main`.
7. `npm run export-old -- ~/Backups/old-entries.json` (read only).
8. On your phone at baby-data-tracker.com: sign in, onboard with your baby's real name and birth date, and keep the
   recovery code. Invite Mariana and let her join first, so both of you exist. Then Settings → Your data → Import a
   file, and match the old names to the two of you.
9. Compare a few days of totals between the two apps. Keep using the old one until you are happy.
10. Delete `~/Backups/old-entries.json`: it is unencrypted.

## 9. After the site is live and checked

- [x] Google Auth Platform → Audience → **Publish app** (moves from Testing to In production).
- [x] Branding → submit for **brand verification**. Google says this takes 2–3 business days and checks the domains
      from step 3. It passed in about a minute, and the branding is published.
- [x] Remove `BETA_EMAILS` when you want open sign-up.

## 10. Retiring the old app (only once the new one is checked)

Done 2026-12-29: steps 1 to 4. Both backups are in `~/Backups`, outside any repo.

Still to do by hand: step 5 (Google's Delete button did nothing), and removing the Google identity provider that
Cloudflare Zero Trust no longer uses (Zero Trust → Integrations → Identity providers).

Claude runs each of these with your OK:

1. A final backup of the old database, saved outside the repo.
2. Deleting the old Worker `baby-tracker`.
3. Deleting its Cloudflare Access application and the "Baby tracker family" policy.
4. Deleting the old database after a waiting period you choose.
5. Deleting the "Cloudflare Access" OAuth client in project `baby-tracker-519005`.

## Other names checked on 2026-12-29

For the record. Registry lookups only; Cloudflare's search is the final word.

| Name | .app | .com | Note |
|---|---|---|---|
| sleepyfeed | free | free | No app by that name found |
| dozelog | free | free | No app by that name found |
| smallfeeds | free | free | No app by that name found |
| bubnotes | free | free | Australian "bub"; "Wee Notes" and "Baby Notes" apps exist |
| cradlelog | free | free | Dropped: a "Cradle Log" baby app exists |
| feedandnap | free | free | Dropped: a "FeedNap" app exists |
| hushlog | free | taken | Dropped: "Hush", an encrypted baby tracker, is launching |
