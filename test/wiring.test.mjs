// Cheap checks that the pieces still fit together: mistakes here break the whole page in the browser,
// and the logic tests never load app.js or admin.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pub = join(root, 'public');
const htmlFiles = readdirSync(pub).filter((f) => f.endsWith('.html'));

test('every module loads: no syntax errors, every named import exists', async () => {
  const modules = readdirSync(pub).filter((f) => f.endsWith('.js')).map((f) => join(pub, f));
  modules.push(join(root, 'src/worker.js'));
  for (const file of modules) {
    try {
      await import(pathToFileURL(file));
    } catch (e) {
      // Node links every import before running any code: bad syntax or a missing export is a SyntaxError,
      // a missing file is ERR_MODULE_NOT_FOUND. Anything else is the page code reaching for the browser
      // (document, window), which is fine here.
      if (e instanceof SyntaxError || e.code === 'ERR_MODULE_NOT_FOUND') assert.fail(`${file.slice(root.length)}: ${e.message}`);
    }
  }
});

test('pages point only at files that exist', () => {
  // /privacy, /terms and /sources are served from privacy.html etc.; / is index.html.
  const served = (path) => existsSync(join(pub, path)) || existsSync(join(pub, path + '.html')) || path === '/';
  for (const page of htmlFiles) {
    const html = readFileSync(join(pub, page), 'utf8');
    for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"#?]*)/g)) {
      assert.ok(served(path), `${page} links to ${path}, which is not in public/`);
    }
  }
  const manifest = JSON.parse(readFileSync(join(pub, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(existsSync(join(pub, icon.src)), `manifest icon ${icon.src} is missing`);
});

test('pages have no inline scripts or on*= handlers, which the CSP in public/_headers blocks', () => {
  for (const page of htmlFiles) {
    const html = readFileSync(join(pub, page), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/, `${page} has an inline <script>`);
    assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i, `${page} has an inline on*= handler`);
  }
});

test('migrations are numbered 0001, 0002, ... with no gaps or repeats', () => {
  const files = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  files.forEach((f, i) => assert.match(f, new RegExp(`^${String(i + 1).padStart(4, '0')}_[a-z0-9_]+\\.sql$`), `unexpected migration name ${f}`));
});
