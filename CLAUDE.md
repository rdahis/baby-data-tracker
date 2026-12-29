# Notes for Claude

Two tired parents use this one-handed at 3am. Keep it simple: plain JavaScript, no framework, no build step.

- To change a table, add a new file in `migrations/`. Never edit one that has already run.
- Entries are sealed on the phone, so a new field needs no migration. It usually touches `clean()` and the CSV columns in `public/rules.js`, and `openForm()` and `describe()` in `public/app.js`. The server never sees field names.
- Store times as UTC ISO strings. Convert only through `public/time.js`.
- Deleting sets `deleted_at`, so every query needs `deleted_at IS NULL`.
- Try changes with `npm run demo`, never on the real database in `.wrangler/state`.
- Never commit entries, exports or backups.
- Run `npm test` before committing.
