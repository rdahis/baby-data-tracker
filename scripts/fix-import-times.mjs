// Entries brought in with Settings → Import all reached the server at the same moment, so /admin counts them on the
// day of the import. Each sealed entry still holds the time it was really logged. This moves the server's created_at
// (and updated_at, if the entry was not changed since) back to that time, for the entries in a JSON download.
//
// 1. In the app: Settings → Download → Everything (JSON). Keep the file outside this folder.
// 2. See what would change (reads ids and times only):   npm run fix-import-times -- ~/Downloads/baby-data-tracker-....json
// 3. Change it:                                          npm run fix-import-times -- ~/Downloads/baby-data-tracker-....json --apply
//
// Only ids and times are read from the file. A time only ever moves earlier, so running it twice changes nothing,
// and entries logged in this app are left alone. Sync is not touched: phones follow seq, not these columns.
// Before applying, it writes an undo file next to the download. To try it on a throwaway local database: --local=<folder>.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const localDir = args.find((a) => a.startsWith('--local='))?.slice(8);
const where = localDir ? '--local' : '--remote';
const apply = args.includes('--apply');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Say which download to read: npm run fix-import-times -- ~/Downloads/baby-data-tracker-2026-12-30.json');
  process.exit(1);
}
if (resolve(file).startsWith(process.cwd())) {
  console.error('That file is inside the repository. Move it outside, so entries are never committed.');
  process.exit(1);
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const json = JSON.parse(readFileSync(file, 'utf8'));
if (json.format !== 'baby-data-tracker') {
  console.error('This is not a JSON download from the app (Settings → Download → Everything).');
  process.exit(1);
}
// The true times, by id. Nothing else from the file is kept.
const truth = new Map();
for (const r of json.records ?? []) {
  if (ID.test(r.id) && TIME.test(r.created_at ?? '')) truth.set(r.id, { created: r.created_at, updated: TIME.test(r.updated_at ?? '') ? r.updated_at : r.created_at });
}
console.log(`${truth.size} entries in the file with a time.`);

const d1 = (extra) => {
  const local = localDir ? ['--persist-to', resolve(localDir)] : [];
  return JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby-data-tracker', where, ...local, '--json', '-y', ...extra],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }));
};

// What the server has now for those ids.
const now = new Map();
const ids = [...truth.keys()];
for (let i = 0; i < ids.length; i += 500) {
  const list = ids.slice(i, i + 500).map((x) => `'${x}'`).join(',');
  for (const row of d1(['--command', `SELECT id, created_at, updated_at FROM records WHERE id IN (${list})`])[0].results) now.set(row.id, row);
}
// Entries logged in this app reach the server seconds after the phone stamped them. Only gaps over an hour are imports.
const HOUR = 60 * 60 * 1000;
const moves = ids.filter((x) => now.has(x) && Date.parse(now.get(x).created_at) - Date.parse(truth.get(x).created) > HOUR);
console.log(`${now.size} of them are on the server; ${moves.length} were saved over an hour after they were logged and would move.`);
if (!moves.length) process.exit(0);

// A summary by the day the server has now, so the import moment shows up.
const byDay = {};
for (const x of moves) { const d = now.get(x).created_at.slice(0, 10); byDay[d] = (byDay[d] ?? 0) + 1; }
console.log('Server day now (UTC) → entries moved:', byDay);
const newTimes = moves.map((x) => truth.get(x).created).sort();
console.log(`They would spread from ${newTimes[0]} to ${newTimes.at(-1)}.`);

if (!apply) {
  console.log('Nothing changed. Add --apply to change it.');
  process.exit(0);
}

const q = (s) => `'${s}'`; // ids and times passed the patterns above, so they hold no quotes
const fix = moves.map((x) => {
  const t = truth.get(x);
  return `UPDATE records SET created_at = ${q(t.created)}, updated_at = CASE WHEN updated_at = created_at THEN ${q(t.updated)} ELSE updated_at END
  WHERE id = ${q(x)} AND created_at > ${q(t.created)};`;
});
const undo = moves.map((x) => `UPDATE records SET created_at = ${q(now.get(x).created_at)}, updated_at = ${q(now.get(x).updated_at)} WHERE id = ${q(x)};`);
const undoFile = resolve(file).replace(/\.json$/, '') + '-undo-times.sql';
writeFileSync(undoFile, undo.join('\n') + '\n');
console.log(`Undo file: ${undoFile}`);

const dir = mkdtempSync(join(tmpdir(), 'fix-times-'));
try {
  const sqlFile = join(dir, 'fix.sql');
  writeFileSync(sqlFile, fix.join('\n') + '\n');
  // --file prints progress, not JSON, so only its exit code is read here; the check below reads the result.
  const local = localDir ? ['--persist-to', resolve(localDir)] : [];
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby-data-tracker', where, ...local, '-y', '--file', sqlFile], { stdio: ['ignore', 'ignore', 'inherit'] });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
let left = 0;
for (let i = 0; i < moves.length; i += 500) {
  const list = moves.slice(i, i + 500).map(q).join(',');
  for (const row of d1(['--command', `SELECT id, created_at FROM records WHERE id IN (${list})`])[0].results) if (row.created_at !== truth.get(row.id).created) left++;
}
console.log(`Done. ${moves.length - left} entries now carry their logged time${left ? `; ${left} did not change, check them` : ''}.`);
