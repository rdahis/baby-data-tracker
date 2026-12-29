// The server, run with wrangler on a throwaway database. Records are sealed with the real public/crypto.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import * as cr from '../public/crypto.js';

const dir = mkdtempSync(join(tmpdir(), 'baby-api-'));
const base = 'http://localhost:8799';
const BETA = ['ana@example.test', 'bea@example.test', 'solo@example.test', 'own@example.test'];
let server;

// A fake Google on 127.0.0.1:8798: hands out whatever token the test prepared, and the key to check it.
let googleKey, wrongKey, nextToken = null, lastTokenRequest = null;
const google = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/certs') return res.end(JSON.stringify({ keys: [{ ...(await exportJWK(googleKey.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] }));
  lastTokenRequest = new URLSearchParams(body);
  res.end(JSON.stringify({ id_token: nextToken }));
});

function sql(command) {
  return JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby-data-tracker', '--local', '--persist-to', dir, '--json', '--command', command],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0].results;
}
async function startServer(...vars) {
  const s = spawn('npx', ['wrangler', 'dev', '--port', '8799', '--local-upstream', 'localhost:8799', '--persist-to', dir, '--test-scheduled', ...vars.flatMap((v) => ['--var', v])], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/api/me'); return s; } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
  throw new Error('server did not start');
}
async function stopServer(s) {
  const gone = new Promise((r) => s.on('exit', r));
  process.kill(-s.pid, 'SIGTERM');
  await gone;
}
before(async () => {
  googleKey = await generateKeyPair('RS256');
  wrongKey = await generateKeyPair('RS256');
  await new Promise((r) => google.listen(8798, '127.0.0.1', r));
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'baby-data-tracker', '--local', '--persist-to', dir], { stdio: 'ignore' });
  server = await startServer('AUTH_MODE:local', 'GOOGLE_CLIENT_ID:client-1', 'GOOGLE_CLIENT_SECRET:test-secret',
    'GOOGLE_TOKEN_URL:http://127.0.0.1:8798/token', 'GOOGLE_CERTS_URL:http://127.0.0.1:8798/certs', `BETA_EMAILS:${JSON.stringify(BETA)}`, 'ADMIN_EMAILS:["boss@example.test"]');
});
after(async () => {
  if (server) await stopServer(server);
  google.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- Helpers: people, requests and families ----

const cookieFrom = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(name + '='))?.split(';')[0] ?? null;
async function signIn(name) {
  const res = await fetch(`${base}/auth/dev?as=${name}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return cookieFrom(res, 'session');
}
async function call(cookie, method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method, redirect: 'manual',
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'GET' ? {} : { Origin: base, 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const uuid = () => crypto.randomUUID();
async function sealed(f, id, babyId, value) {
  return { id, baby_id: babyId, version: 0, key_id: 1, sealed: await cr.seal(f.keys.record, cr.recordAad(f.id, id, babyId, 1), value) };
}
// A family as the onboarding screens make it: family, member and baby records, all sealed.
async function newFamily(cookie, me) {
  const f = { id: uuid(), baby: uuid(), keys: await cr.familyKeys(cr.newFamilyKey()) };
  const records = [
    await sealed(f, uuid(), null, { type: 'family', timezone: 'Australia/Melbourne' }),
    await sealed(f, uuid(), null, { type: 'member', user_id: me, name: 'Ana' }),
    await sealed(f, uuid(), f.baby, { type: 'baby', name: 'Bubba', birth_date: '2026-11-16' }),
  ];
  const out = await call(cookie, 'POST', '/api/families', { id: f.id, recovery_wrap: await cr.wrapForRecovery(cr.newRecoveryBytes(), f.id, f.keys.raw, 1), babies: [f.baby], records });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  return f;
}
const meOf = async (cookie) => (await call(cookie, 'GET', '/api/me')).body.user.id;
async function invite(cookie, f, kind = 'join', role = 'parent') {
  const secret = cr.newInviteSecret();
  const out = await call(cookie, 'POST', '/api/invites', { family: f.id, kind, role, id_hash: await cr.inviteId(secret), sealed_key: await cr.wrapForInvite(secret, f.id, f.keys.raw, 1) });
  return { secret, ...out };
}
const redeem = async (cookie, secret) => call(cookie, 'POST', '/api/invites/redeem', { id_hash: await cr.inviteId(secret) });

// ---- Signing in ----

test('without a session the API answers 401, and test sign-in makes one', async () => {
  for (const p of ['/api/me', '/api/sync?family=' + uuid()]) assert.equal((await call(null, 'GET', p)).status, 401);
  assert.equal((await call('session=nonsense', 'GET', '/api/me')).status, 401);
  const ana = await signIn('Ana');
  const me = await call(ana, 'GET', '/api/me');
  assert.deepEqual([me.status, me.body.user.email, me.body.families, me.body.can_create, me.body.local], [200, 'ana@example.test', [], true, true]);
  // Signing in again is the same person.
  assert.equal(await meOf(await signIn('ana')), me.body.user.id);
  const out = await call(ana, 'POST', '/auth/logout', {});
  assert.equal(out.status, 200);
  assert.equal((await call(ana, 'GET', '/api/me')).status, 401);
});

test('a family: created with sealed records, synced, and "nothing changed" is a 204', async () => {
  const ana = await signIn('Ana'), me = await meOf(ana);
  const f = await newFamily(ana, me);
  const first = await call(ana, 'GET', `/api/sync?family=${f.id}&since=0`);
  assert.equal(first.status, 200);
  assert.deepEqual([first.body.role, first.body.babies, first.body.members.map((m) => m.email)], ['owner', [f.baby], ['ana@example.test']]);
  // The server holds only sealed text; the phone opens it.
  const names = [];
  for (const r of first.body.records) names.push((await cr.open(f.keys.record, cr.recordAad(f.id, r.id, r.baby_id, r.key_id), r.sealed)).type);
  assert.deepEqual(names.sort(), ['baby', 'family', 'member']);
  assert.ok(!JSON.stringify(sql(`SELECT * FROM records WHERE family_id = '${f.id}'`)).includes('Bubba'));
  assert.equal((await call(ana, 'GET', `/api/sync?family=${f.id}&since=${first.body.seq}`)).status, 204);
  // A new entry: only it comes back.
  const nappy = await sealed(f, uuid(), f.baby, { type: 'nappy', started_at: new Date().toISOString(), wet: 1, dirty: 0 });
  const saved = await call(ana, 'POST', '/api/records', { family: f.id, records: [nappy] });
  assert.deepEqual([saved.status, saved.body.saved[0].version, saved.body.conflicts], [200, 1, []]);
  const next = await call(ana, 'GET', `/api/sync?family=${f.id}&since=${first.body.seq}`);
  assert.deepEqual(next.body.records.map((r) => r.id), [nappy.id]);
  // Deleting is a change too, so other phones hear of it, and it can be undone.
  const del = await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...nappy, version: 1, deleted: true }] });
  assert.equal(del.body.saved[0].version, 2);
  const gone = await call(ana, 'GET', `/api/sync?family=${f.id}&since=${next.body.seq}`);
  assert.ok(gone.body.records[0].deleted_at);
  await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...nappy, version: 2, deleted: false }] });
  assert.equal(sql(`SELECT deleted_at FROM records WHERE id = '${nappy.id}'`)[0].deleted_at, null);
});

test('one family cannot reach another', async () => {
  const ana = await signIn('Ana'), bea = await signIn('Bea');
  const a = await newFamily(ana, await meOf(ana)), b = await newFamily(bea, await meOf(bea));
  const [aRecord] = (await call(ana, 'GET', `/api/sync?family=${a.id}&since=0`)).body.records;
  // Bea cannot read Ana's family, write to it, invite to it, recover it or delete it. The answer does not say whether it exists.
  assert.equal((await call(bea, 'GET', `/api/sync?family=${a.id}&since=0`)).status, 404);
  assert.equal((await call(bea, 'POST', '/api/records', { family: a.id, records: [await sealed(a, uuid(), null, { type: 'pump' })] })).status, 404);
  assert.equal((await invite(bea, a)).status, 404);
  assert.equal((await call(bea, 'GET', `/api/recovery?family=${a.id}`)).status, 404);
  assert.equal((await call(bea, 'DELETE', `/api/families/${a.id}`)).status, 404);
  assert.equal((await call(bea, 'DELETE', `/api/families/${a.id}/babies/${a.baby}`)).status, 404);
  // Nor reach Ana's records through her own family: not by id, not through Ana's baby.
  const steal = await call(bea, 'POST', '/api/records', { family: b.id, records: [{ ...(await sealed(b, aRecord.id, null, { type: 'pump' })), version: 1 }] });
  assert.equal(steal.status, 409);
  const clash = await call(bea, 'POST', '/api/records', { family: b.id, records: [await sealed(b, aRecord.id, null, { type: 'pump' }), await sealed(b, uuid(), null, { type: 'pump' })] });
  assert.deepEqual(clash.body.conflicts, [aRecord.id]);
  assert.equal((await call(bea, 'POST', '/api/records', { family: b.id, records: [await sealed(b, uuid(), a.baby, { type: 'nappy' })] })).status, 400);
  assert.equal(sql(`SELECT family_id, version FROM records WHERE id = '${aRecord.id}'`)[0].family_id, a.id);
  // A record moved to another baby on the server no longer opens.
  const row = sql(`SELECT sealed FROM records WHERE id = '${aRecord.id}'`)[0];
  await assert.rejects(cr.open(a.keys.record, cr.recordAad(a.id, aRecord.id, b.baby, 1), row.sealed));
});

test('an entry changed on another phone first is not overwritten', async () => {
  const ana = await signIn('Ana'), f = await newFamily(ana, await meOf(ana));
  const r = await sealed(f, uuid(), f.baby, { type: 'weight', weight_g: 3500 });
  await call(ana, 'POST', '/api/records', { family: f.id, records: [r] });
  const phone1 = await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...r, version: 1 }] });
  assert.equal(phone1.body.saved[0].version, 2);
  const phone2 = await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...r, version: 1 }] });
  assert.deepEqual([phone2.status, phone2.body.error], [409, 'This entry was just changed on the other phone. Try again.']);
  assert.equal((await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...r, version: 0 }] })).status, 409); // "new" with a used id
  assert.equal((await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...r, version: -1 }] })).status, 400);
  assert.equal((await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...r, sealed: 'not base64!' }] })).status, 400);
});

test('one running timer per baby, even when two phones tap at once', async () => {
  const ana = await signIn('Ana'), f = await newFamily(ana, await meOf(ana));
  const lock = await cr.timerLock(f.keys, f.baby, 'sleep');
  const start = async () => call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...(await sealed(f, uuid(), f.baby, { type: 'sleep' })), lock }] });
  const both = await Promise.all([start(), start()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(both.find((r) => r.status === 409).body.error, 'A timer is already running.');
  // A feed timer for the same baby, and a sleep timer for a twin, are other locks.
  assert.equal((await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...(await sealed(f, uuid(), f.baby, { type: 'feed_part' })), lock: await cr.timerLock(f.keys, f.baby, 'feed') }] })).status, 200);
  // Stopping clears the lock, so the next sleep can start.
  const running = both.find((r) => r.status === 200).body.saved[0];
  const stop = await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...(await sealed(f, running.id, f.baby, { type: 'sleep' })), version: running.version, lock: null }] });
  assert.equal(stop.status, 200);
  assert.equal((await start()).status, 200);
});

test('invites work once, expire, and only parents can invite', async () => {
  const ana = await signIn('Ana'), cam = await signIn('Cam'), dee = await signIn('Dee'), eve = await signIn('Eve');
  const f = await newFamily(ana, await meOf(ana));
  const inv = await invite(ana, f);
  assert.equal(inv.status, 200);
  const joined = await redeem(cam, inv.secret);
  assert.deepEqual([joined.status, joined.body.family, joined.body.kind, joined.body.role], [200, f.id, 'join', 'parent']);
  assert.deepEqual((await cr.unwrapInvite(inv.secret, f.id, joined.body.sealed_key)).raw, f.keys.raw);
  // The key is erased on the server once used, and the link does nothing a second time.
  assert.equal(sql(`SELECT sealed_key FROM invites WHERE family_id = '${f.id}'`)[0].sealed_key, null);
  assert.equal((await redeem(dee, inv.secret)).status, 410);
  assert.equal((await call(cam, 'GET', `/api/sync?family=${f.id}&since=0`)).body.members.length, 2);
  assert.equal((await redeem(dee, cr.newInviteSecret())).status, 410);
  // Expired links do nothing.
  const old = await invite(ana, f);
  sql(`UPDATE invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id_hash = '${await cr.inviteId(old.secret)}'`);
  assert.equal((await redeem(dee, old.secret)).status, 410);
  // A carer can log, but not invite.
  const carer = await invite(cam, f, 'join', 'carer');
  assert.equal((await redeem(dee, carer.secret)).body.role, 'carer');
  assert.equal((await invite(dee, f)).status, 403);
  // A link to add a phone works only for someone already in the family, and adds nobody.
  const phone = await invite(dee, f, 'device');
  assert.equal(phone.status, 200);
  assert.equal((await redeem(eve, phone.secret)).status, 410);
  const phone2 = await invite(dee, f, 'device');
  assert.equal((await redeem(dee, phone2.secret)).body.kind, 'device');
  assert.equal((await call(ana, 'GET', `/api/sync?family=${f.id}&since=0`)).body.members.length, 3);
  // Only an owner removes people. Whoever is removed is signed out and can download nothing more.
  const camId = await meOf(cam), deeId = await meOf(dee);
  assert.equal((await call(cam, 'DELETE', `/api/families/${f.id}/members/${deeId}`)).status, 403);
  assert.equal((await call(ana, 'DELETE', `/api/families/${f.id}/members/${camId}`)).status, 200);
  assert.equal((await call(cam, 'GET', '/api/me')).status, 401);
  assert.equal((await call(await signIn('Cam'), 'GET', `/api/sync?family=${f.id}&since=0`)).status, 404);
  // Only an owner deletes the family.
  assert.equal((await call(dee, 'DELETE', `/api/families/${f.id}`)).status, 403);
  assert.equal((await call(ana, 'DELETE', `/api/families/${f.id}`)).status, 200);
  assert.equal(sql(`SELECT count(*) AS n FROM records WHERE family_id = '${f.id}'`)[0].n, 0);
});

test('while the beta list is set, only listed emails start a family; anyone can join', async () => {
  const zed = await signIn('Zed');
  const me = await call(zed, 'GET', '/api/me');
  assert.equal(me.body.can_create, false);
  const f = { id: uuid(), baby: uuid(), keys: await cr.familyKeys(cr.newFamilyKey()) };
  const out = await call(zed, 'POST', '/api/families', { id: f.id, recovery_wrap: 'abc', babies: [f.baby], records: [] });
  assert.equal(out.status, 403);
  const ana = await signIn('Ana'), g = await newFamily(ana, await meOf(ana));
  assert.equal((await redeem(zed, (await invite(ana, g)).secret)).status, 200);
});

test('the statistics page: only for ADMIN_EMAILS, counts only', async () => {
  assert.equal((await call(null, 'GET', '/api/admin/stats')).status, 401);
  const own = await signIn('Own'), f = await newFamily(own, await meOf(own));
  assert.equal((await call(own, 'GET', '/api/admin/stats')).status, 404);
  const nappy = await sealed(f, uuid(), f.baby, { type: 'nappy', started_at: new Date().toISOString(), wet: 1, dirty: 0 });
  assert.equal((await call(own, 'POST', '/api/records', { family: f.id, records: [nappy] })).status, 200);

  const boss = await signIn('Boss');
  const out = await call(boss, 'GET', '/api/admin/stats');
  assert.equal(out.status, 200);
  const s = out.body;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());
  assert.deepEqual([s.days.length, s.days.at(-1), s.active_daily.length, s.entries_by_hour.length], [30, today, 30, 24]);
  assert.equal(s.totals.accounts, sql('SELECT COUNT(*) AS n FROM users')[0].n);
  assert.equal(s.totals.entries, sql('SELECT COUNT(*) AS n FROM records WHERE deleted_at IS NULL AND baby_id IS NOT NULL')[0].n);
  assert.ok(s.active_daily.at(-1) >= 1 && s.active_weekly.at(-1) >= s.active_daily.at(-1));
  assert.ok(s.entries.at(-1) >= 2 && s.signups.at(-1) >= 1 && s.families.at(-1) >= 1);
  assert.equal(s.entries_by_hour.reduce((a, b) => a + b, 0), s.entries.reduce((a, b) => a + b, 0));
  assert.ok(!JSON.stringify(s).includes(f.id), 'no family ids leave the server');
  const mine = s.accounts.find((a) => a.email === 'own@example.test');
  assert.deepEqual([mine.role, typeof mine.family, typeof mine.last_login], ['owner', 'number', 'string']);
  assert.equal(s.family_list.length, s.totals.families);
  const fam = s.family_list.find((x) => x.family === mine.family);
  assert.ok(fam.entries >= 2 && fam.entries_7 >= 2 && fam.entries_30 >= fam.entries_7);
  assert.equal(fam.active_days_30, 1);
  assert.equal((await call(boss, 'GET', '/api/admin/stats?days=90')).body.days.length, 90);
});

test('deleting an account erases a family nobody is left in, and hands a shared one on', async () => {
  const solo = await signIn('Solo'), f = await newFamily(solo, await meOf(solo));
  assert.equal((await call(solo, 'DELETE', '/api/account')).status, 200);
  assert.equal((await call(solo, 'GET', '/api/me')).status, 401);
  assert.equal(sql(`SELECT count(*) AS n FROM families WHERE id = '${f.id}'`)[0].n, 0);
  assert.deepEqual((await call(await signIn('Solo'), 'GET', '/api/me')).body.families, []);
  // The owner leaves a shared family: whoever joined next becomes its owner.
  const own = await signIn('Own'), fay = await signIn('Fay'), g = await newFamily(own, await meOf(own));
  await redeem(fay, (await invite(own, g)).secret);
  await call(own, 'DELETE', '/api/account');
  assert.equal((await call(fay, 'GET', `/api/sync?family=${g.id}&since=0`)).body.role, 'owner');
});

test('writes must come from this site, as JSON', async () => {
  const ana = await signIn('Ana');
  assert.equal((await call(ana, 'POST', '/api/records', {}, { Origin: 'https://evil.example' })).status, 403);
  const noOrigin = await fetch(base + '/api/records', { method: 'POST', headers: { Cookie: ana, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noOrigin.status, 403);
  assert.equal((await call(ana, 'POST', '/api/records', {}, { 'Content-Type': 'text/plain' })).status, 415);
  const res = await fetch(base + '/api/me', { headers: { Cookie: ana } });
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
});

test('the daily clean-up erases entries deleted over 30 days ago', async () => {
  const ana = await signIn('Ana'), f = await newFamily(ana, await meOf(ana));
  const old = await sealed(f, uuid(), f.baby, { type: 'nappy' }), recent = await sealed(f, uuid(), f.baby, { type: 'nappy' });
  await call(ana, 'POST', '/api/records', { family: f.id, records: [{ ...old, deleted: true }, { ...recent, deleted: true }] });
  sql(`UPDATE records SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE id = '${old.id}'`);
  const ran = await fetch(base + '/__scheduled?cron=17+16+*+*+*');
  assert.equal(ran.status, 200, await ran.text());
  assert.deepEqual(sql(`SELECT id FROM records WHERE id IN ('${old.id}', '${recent.id}')`).map((r) => r.id), [recent.id]);
});

// ---- Google sign-in, against the fake Google ----

async function googleLogin(claims = {}, { key = googleKey, state } = {}) {
  const start = await fetch(base + '/auth/google?next=/join', { redirect: 'manual' });
  const to = new URL(start.headers.get('location'));
  const login = cookieFrom(start, 'login');
  nextToken = await new SignJWT({ email: 'G.User@Example.com', email_verified: true, nonce: to.searchParams.get('nonce'), ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('g-123').setIssuer(claims.iss ?? 'https://accounts.google.com')
    .setAudience(claims.aud ?? 'client-1').setIssuedAt().setExpirationTime(claims.exp ?? '5m').sign(key.privateKey);
  const back = await fetch(`${base}/auth/google/callback?code=c1&state=${state ?? to.searchParams.get('state')}`, { redirect: 'manual', headers: { Cookie: login } });
  return { to, location: back.headers.get('location'), session: cookieFrom(back, 'session') };
}

test('Google sign-in: PKCE and a checked ID token make a session', async () => {
  const ok = await googleLogin();
  assert.equal(ok.to.origin + ok.to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual([ok.to.searchParams.get('scope'), ok.to.searchParams.get('code_challenge_method'), ok.to.searchParams.get('client_id')], ['openid email', 'S256', 'client-1']);
  assert.equal(ok.location, '/join');
  assert.ok(ok.session);
  // The server sent the verifier that matches the challenge, and the secret, to the token endpoint.
  const verifier = lastTokenRequest.get('code_verifier');
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), ok.to.searchParams.get('code_challenge'));
  assert.equal(lastTokenRequest.get('client_secret'), 'test-secret');
  assert.equal((await call(ok.session, 'GET', '/api/me')).body.user.email, 'g.user@example.com');
});
test('Google sign-in: anything wrong, and no session', async () => {
  const failures = [
    [{}, { state: 'wrong' }],
    [{ nonce: 'wrong' }],
    [{ email_verified: false }],
    [{ aud: 'another-app' }],
    [{ iss: 'https://evil.example' }],
    [{ exp: Math.floor(Date.now() / 1000) - 60 }],
    [{}, { key: wrongKey }],
  ];
  for (const [claims, opts] of failures) {
    const out = await googleLogin(claims, opts);
    assert.deepEqual([out.location, out.session], ['/?login=failed', null], JSON.stringify(claims));
  }
  // Only paths on this site after signing in.
  const start = await fetch(base + '/auth/google?next=//evil.example', { redirect: 'manual' });
  const next = cookieFrom(start, 'login').split('.')[3];
  assert.equal(Buffer.from(next, 'base64url').toString(), '/');
});

test('without AUTH_MODE=local there is no test sign-in', async () => {
  await stopServer(server);
  server = await startServer();
  assert.equal((await fetch(`${base}/auth/dev?as=Ana`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/auth/google`, { redirect: 'manual' })).headers.get('location'), '/?login=unavailable');
  assert.equal((await call(null, 'GET', '/api/me')).status, 401);
});
