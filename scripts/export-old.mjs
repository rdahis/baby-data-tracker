// Reads every entry of the OLD app's online database ("baby") and writes one JSON file, for Settings → Import in the
// new app. It only reads: each query is a SELECT. Write the file outside this folder, because it holds your entries:
//
//   npm run export-old -- ~/Backups/old-entries.json
//
// Make a full backup first (docs/multi-family.md, section 9). Add --local to read the old database on this Mac instead.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const where = args.includes('--local') ? '--local' : '--remote';
const out = args.find((a) => !a.startsWith('--'));
if (!out) {
  console.error('Say where to write the file, outside this folder: npm run export-old -- ~/Backups/old-entries.json');
  process.exit(1);
}
if (resolve(out).startsWith(process.cwd())) {
  console.error('That path is inside the repository. Choose a folder outside it, so entries are never committed.');
  process.exit(1);
}

// This repo's wrangler.jsonc now names the new database, so a throwaway config names the old one, as it was.
const dir = mkdtempSync(join(tmpdir(), 'old-app-'));
const config = join(dir, 'wrangler.json');
writeFileSync(config, JSON.stringify({
  name: 'baby-tracker', main: resolve('src/worker.js'), compatibility_date: '2026-09-01',
  d1_databases: [{ binding: 'DB', database_name: 'baby', database_id: 'baa65c04-5521-4845-97d0-dcfce2bbbd9d', preview_database_id: '00000000-0000-0000-0000-000000000000' }],
}));
const tables = {};
try {
  for (const table of ['feeds', 'sleeps', 'nappies', 'pumps', 'weights']) {
    const local = where === '--local' ? ['--persist-to', resolve('.wrangler/state')] : [];
    const text = execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby', where, ...local, '--config', config, '--json', '--command', `SELECT * FROM ${table} ORDER BY started_at`],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
    tables[table] = JSON.parse(text)[0].results;
    console.log(`${table}: ${tables[table].length} rows`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
writeFileSync(out, JSON.stringify({ format: 'baby-tracker-old', exported_at: new Date().toISOString(), tables }));
console.log(`Written to ${out}. Import it in the new app: Settings → Your data → Import a file.`);
