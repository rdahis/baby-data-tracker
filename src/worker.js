// The server. Files in public/ are served directly; /auth/ and /api/ come here.
// It handles Google sign-in, who belongs to which family, invites, and a store of sealed records it cannot open.
// Every entry is encrypted on the phone (public/crypto.js), so nothing here reads a time, an amount or a name.
// See docs/multi-family.md.
import { createRemoteJWKSet, jwtVerify } from 'jose';

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const DAY = 86400000;
const SESSION_DAYS = 60, EXTEND_BELOW_DAYS = 30;
const INVITE_HOURS = { join: 48, device: 1 };
const PURGE_AFTER_DAYS = 30;
const MAX_RECORDS = 100, MAX_SEALED = 65536;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
const stamp = (t = Date.now()) => new Date(t).toISOString();

// ---- Small helpers ----

function b64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (text) => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

function id(value, label = 'id') {
  if (typeof value !== 'string' || !ID.test(value)) throw new Problem(400, `That ${label} is not valid.`);
  return value;
}
function sealedText(value, label = 'record') {
  if (typeof value !== 'string' || value.length > MAX_SEALED || !B64U.test(value)) throw new Problem(400, `That ${label} is not valid.`);
  return value;
}
// Only paths on this site, so a link cannot send someone elsewhere after they sign in.
const safeNext = (next) => (typeof next === 'string' && /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : '/');

// ---- Cookies ----

// Online the cookies are __Host- cookies: HTTPS only, this host only. On a Mac over http they drop the prefix and Secure.
function cookieName(url, base) {
  return url.protocol === 'https:' ? `__Host-${base}` : base;
}
function setCookie(url, base, value, maxAgeSec) {
  return `${cookieName(url, base)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${url.protocol === 'https:' ? '; Secure' : ''}`;
}
function readCookie(request, url, base) {
  const name = cookieName(url, base);
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// ---- Sessions ----

async function newSession(env, url, userId) {
  const token = random(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, stamp(now), stamp(now + SESSION_DAYS * DAY)).run();
  return setCookie(url, 'session', token, SESSION_DAYS * 86400);
}
// The signed-in user, or null. A session with less than 30 days left is extended, so nobody is logged out at 3am.
async function signedIn(request, env, url, out) {
  const token = readCookie(request, url, 'session');
  if (!token || !B64U.test(token)) return null;
  const hash = await sha256(token);
  const now = Date.now();
  const row = await env.DB.prepare(`SELECT s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).bind(hash, stamp(now)).first();
  if (!row) return null;
  if (Date.parse(row.expires_at) - now < EXTEND_BELOW_DAYS * DAY) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(stamp(now + SESSION_DAYS * DAY), hash).run();
    out.cookies.push(setCookie(url, 'session', token, SESSION_DAYS * 86400));
  }
  return { id: row.user_id, email: row.email, tokenHash: hash };
}
async function findOrCreateUser(env, sub, email) {
  const now = stamp();
  const row = await env.DB.prepare(`INSERT INTO users (id, google_sub, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, last_login_at = excluded.last_login_at RETURNING id`)
    .bind(crypto.randomUUID(), sub, email, now, now).first();
  return row.id;
}

// ---- Google sign-in (OAuth code flow with PKCE) ----

const GOOGLE = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  certs: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: ['https://accounts.google.com', 'accounts.google.com'],
};
// The tests run a fake Google on 127.0.0.1. These settings accept nothing else, so they cannot point login elsewhere.
const onlyLocal = (u, fallback) => (typeof u === 'string' && u.startsWith('http://127.0.0.1:') ? u : fallback);
const jwks = new Map();

const back = (to, cookies = []) => {
  const headers = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
};

async function startGoogle(env, url) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return back('/?login=unavailable');
  const state = random(16), verifier = random(32), nonce = random(16);
  const next = b64u(new TextEncoder().encode(safeNext(url.searchParams.get('next'))));
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + '/auth/google/callback', response_type: 'code',
    scope: 'openid email', state, nonce, code_challenge: await sha256(verifier), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return back(`${onlyLocal(env.GOOGLE_AUTH_URL, GOOGLE.auth)}?${params}`, [setCookie(url, 'login', `${state}.${verifier}.${nonce}.${next}`, 600)]);
}

async function finishGoogle(request, env, url) {
  const clear = setCookie(url, 'login', '', 0);
  const fail = (why) => { console.error('Google sign-in failed:', why); return back('/?login=failed', [clear]); };
  const [state, verifier, nonce, next] = (readCookie(request, url, 'login') ?? '').split('.');
  if (url.searchParams.get('error')) return back('/?login=cancelled', [clear]);
  if (!state || url.searchParams.get('state') !== state) return fail('state');
  const code = url.searchParams.get('code');
  if (!code) return fail('code');

  let idToken;
  try {
    const res = await fetch(onlyLocal(env.GOOGLE_TOKEN_URL, GOOGLE.token), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: url.origin + '/auth/google/callback', grant_type: 'authorization_code', code_verifier: verifier,
      }),
    });
    idToken = (await res.json()).id_token;
    if (!res.ok || typeof idToken !== 'string') return fail(`token ${res.status}`);
  } catch (e) {
    return fail(`token ${e.message}`);
  }

  let claims;
  try {
    const certs = onlyLocal(env.GOOGLE_CERTS_URL, GOOGLE.certs);
    if (!jwks.has(certs)) jwks.set(certs, createRemoteJWKSet(new URL(certs)));
    ({ payload: claims } = await jwtVerify(idToken, jwks.get(certs), { issuer: GOOGLE.issuers, audience: env.GOOGLE_CLIENT_ID, algorithms: ['RS256'] }));
  } catch (e) {
    return fail(e.code ?? e.message);
  }
  if (claims.nonce !== nonce) return fail('nonce');
  if (claims.email_verified !== true || typeof claims.email !== 'string' || typeof claims.sub !== 'string') return fail('email');

  const userId = await findOrCreateUser(env, 'google:' + claims.sub, claims.email.toLowerCase());
  let to = '/';
  try { to = safeNext(new TextDecoder().decode(Uint8Array.from(atob(next.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)))); } catch { /* keep / */ }
  return back(to, [clear, await newSession(env, url, userId)]);
}

// On a Mac (AUTH_MODE=local): sign in as a made-up person, without Google. Refused unless the site is opened as localhost,
// so AUTH_MODE=local set on the live site by mistake still lets nobody in.
async function devLogin(env, url) {
  if (env.AUTH_MODE !== 'local') throw new Problem(404, 'Not found.');
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Problem(403, 'Test sign-in only works on this computer.');
  const name = url.searchParams.get('as') ?? '';
  if (!/^[A-Za-z]{1,20}$/.test(name)) throw new Problem(400, 'Choose a name made of letters.');
  const userId = await findOrCreateUser(env, 'dev:' + name.toLowerCase(), name.toLowerCase() + '@example.test');
  return back(safeNext(url.searchParams.get('next')), [await newSession(env, url, userId)]);
}

// ---- Families ----

async function membership(env, familyId, userId) {
  const row = await env.DB.prepare(`SELECT m.role, f.seq, f.key_id FROM members m JOIN families f ON f.id = m.family_id
    WHERE m.family_id = ? AND m.user_id = ?`).bind(id(familyId, 'family'), userId).first();
  // The same answer whether the family does not exist or you are not in it.
  if (!row) throw new Problem(404, 'That family was not found.');
  return row;
}
const mayManage = (role) => role === 'owner' || role === 'parent';
function need(ok, message = 'Only a parent in this family can do that.') {
  if (!ok) throw new Problem(403, message);
}
const bump = (env, familyId) => env.DB.prepare('UPDATE families SET seq = seq + 1 WHERE id = ? RETURNING seq').bind(familyId);

// ---- The owner's statistics page, /admin ----

// Only emails in the ADMIN_EMAILS secret (a JSON list) may read it. Everyone else gets "Not found".
function isAdmin(env, email) {
  if (!env.ADMIN_EMAILS) return false;
  try { return JSON.parse(env.ADMIN_EMAILS).map((e) => String(e).toLowerCase()).includes(email); } catch { return false; }
}

// Counts only, from what the server keeps anyway: when accounts and families were made, and when sealed records were
// saved. Nothing new is stored for this. Records carry no person, so "active" means a family that saved something.
// Days and hours are in one time zone, since each family's own is sealed.
const ADMIN_ZONE = 'Australia/Melbourne';
async function adminStats(env, me, url) {
  if (!isAdmin(env, me.email)) throw new Problem(404, 'Not found.');
  const days = Number(url.searchParams.get('days')) === 90 ? 90 : 30;
  const span = days + 6; // six days more, so "active in the last 7 days" is complete on the first day shown
  const since = stamp(Date.now() - (span + 1) * DAY);
  const all = async (query, ...binds) => (await env.DB.prepare(query).bind(...binds).all()).results;
  const hour = (column) => `substr(${column}, 1, 13)`; // '2026-12-29T05': one UTC hour

  const [totals] = await all(`SELECT (SELECT COUNT(*) FROM users) AS accounts, (SELECT COUNT(*) FROM families) AS families,
    (SELECT COUNT(*) FROM babies) AS babies, (SELECT COUNT(*) FROM records WHERE deleted_at IS NULL AND baby_id IS NOT NULL) AS entries`);
  const signups = await all(`SELECT ${hour('created_at')} AS h, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY h`, since);
  const families = await all(`SELECT ${hour('created_at')} AS h, COUNT(*) AS n FROM families WHERE created_at >= ? GROUP BY h`, since);
  // Entries are records about a baby. That includes the baby itself and a birth weight, saved when a family is made.
  const entries = await all(`SELECT ${hour('created_at')} AS h, COUNT(*) AS n FROM records
    WHERE deleted_at IS NULL AND baby_id IS NOT NULL AND created_at >= ? GROUP BY h`, since);
  const saves = await all(`SELECT ${hour('created_at')} AS h, family_id FROM records WHERE deleted_at IS NULL AND created_at >= ?
    UNION SELECT ${hour('updated_at')} AS h, family_id FROM records WHERE deleted_at IS NULL AND updated_at >= ?`, since, since);

  // A UTC hour as a day and hour in ADMIN_ZONE. Its offsets are whole hours, so an hour maps to one local hour.
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: ADMIN_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const seen = new Map();
  const local = (h) => {
    if (!seen.has(h)) {
      const p = Object.fromEntries(format.formatToParts(new Date(`${h}:00:00Z`)).map((x) => [x.type, x.value]));
      seen.set(h, { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) });
    }
    return seen.get(h);
  };
  const today = local(stamp().slice(0, 13)).day;
  const dayList = Array.from({ length: span }, (_, i) => stamp(Date.parse(today) - (span - 1 - i) * DAY).slice(0, 10));
  const index = new Map(dayList.map((d, i) => [d, i]));
  const shown = (i) => i !== undefined && i >= span - days;

  const perDay = (rows) => {
    const out = dayList.map(() => 0);
    for (const r of rows) { const i = index.get(local(r.h).day); if (i !== undefined) out[i] += r.n; }
    return out.slice(-days);
  };
  const byHour = Array(24).fill(0);
  for (const r of entries) if (shown(index.get(local(r.h).day))) byHour[local(r.h).hour] += r.n;
  const active = dayList.map(() => new Set());
  for (const r of saves) { const i = index.get(local(r.h).day); if (i !== undefined) active[i].add(r.family_id); }
  const weekly = dayList.map((_, i) => new Set(active.slice(Math.max(0, i - 6), i + 1).flatMap((set) => [...set])).size);

  // Who has an account: the Google email, which the server keeps anyway. Names are sealed, so there are none here.
  // Families are numbered by when they were made, so their ids never leave the server.
  // Entries in the last 7 and 30 days count records about a baby made in the last 7 × 24 and 30 × 24 hours.
  const entriesSince = (column) => `(SELECT COUNT(*) FROM records r WHERE r.family_id = f.id AND r.deleted_at IS NULL
    AND r.baby_id IS NOT NULL AND r.created_at >= ?) AS ${column}`;
  const familyRows = await all(`SELECT f.id, f.created_at, (SELECT COUNT(*) FROM records r WHERE r.family_id = f.id AND r.deleted_at IS NULL
    AND r.baby_id IS NOT NULL) AS entries, ${entriesSince('entries_7')}, ${entriesSince('entries_30')},
    (SELECT MAX(r.updated_at) FROM records r WHERE r.family_id = f.id) AS last_save
    FROM families f ORDER BY f.created_at, f.id`, stamp(Date.now() - 7 * DAY), stamp(Date.now() - 30 * DAY));
  const familyNo = new Map(familyRows.map((f, i) => [f.id, i + 1]));
  const memberRows = await all(`SELECT u.email, u.created_at, u.last_login_at, m.family_id, m.role FROM users u
    LEFT JOIN members m ON m.user_id = u.id ORDER BY u.created_at, u.email, m.joined_at`);
  const accounts = memberRows.map((m) => ({
    email: m.email, signed_up: m.created_at, last_login: m.last_login_at,
    family: familyNo.get(m.family_id) ?? null, role: m.role ?? null,
  }));
  // Active days: of the last 30 days in ADMIN_ZONE, how many the family saved or changed something on, as in "Active families".
  const activeDays = new Map();
  active.forEach((set, i) => { if (i >= span - 30) for (const fam of set) activeDays.set(fam, (activeDays.get(fam) ?? 0) + 1); });
  const familyList = familyRows.map((f) => ({
    family: familyNo.get(f.id), created: f.created_at, entries: f.entries, entries_7: f.entries_7, entries_30: f.entries_30,
    active_days_30: activeDays.get(f.id) ?? 0, last_save: f.last_save,
  }));

  return {
    accounts, family_list: familyList,
    zone: ADMIN_ZONE, days: dayList.slice(-days), totals,
    active_daily: active.map((set) => set.size).slice(-days), active_weekly: weekly.slice(-days),
    signups: perDay(signups), families: perDay(families), entries: perDay(entries), entries_by_hour: byHour,
  };
}

function canCreate(env, email) {
  if (!env.BETA_EMAILS) return true;
  try { return JSON.parse(env.BETA_EMAILS).map((e) => String(e).toLowerCase()).includes(email); } catch { return false; }
}

// One record as the phone sends it. version 0 means a new record.
function recordIn(r, babies) {
  const out = { id: id(r?.id), baby_id: r.baby_id ?? null, version: r.version, lock: r.lock ?? null, key_id: r.key_id, sealed: sealedText(r.sealed), deleted: r.deleted === true };
  if (out.baby_id !== null && !babies.has(out.baby_id)) throw new Problem(400, 'That baby is not in this family.');
  if (!Number.isInteger(out.version) || out.version < 0) throw new Problem(400, 'That version is not valid.');
  if (out.lock !== null && (typeof out.lock !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(out.lock))) throw new Problem(400, 'That timer lock is not valid.');
  if (!Number.isInteger(out.key_id) || out.key_id < 1) throw new Problem(400, 'That key id is not valid.');
  return out;
}
function recordStatements(env, familyId, records) {
  const now = stamp();
  const seq = '(SELECT seq FROM families WHERE id = ?)';
  return records.map((r) => (r.version === 0
    // ON CONFLICT DO NOTHING: an id that exists already, in this family or another, is reported back and left alone.
    ? env.DB.prepare(`INSERT INTO records (id, family_id, baby_id, seq, version, lock, key_id, sealed, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ${seq}, 1, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id, version, seq`)
      .bind(r.id, familyId, r.baby_id, familyId, r.lock, r.key_id, r.sealed, now, now, r.deleted ? now : null)
    // Only if nobody changed it since this phone read it.
    : env.DB.prepare(`UPDATE records SET baby_id = ?, seq = ${seq}, version = version + 1, lock = ?, key_id = ?, sealed = ?, updated_at = ?,
        deleted_at = CASE WHEN ? THEN coalesce(deleted_at, ?) ELSE NULL END
        WHERE id = ? AND family_id = ? AND version = ? RETURNING id, version, seq`)
      .bind(r.baby_id, familyId, r.lock, r.key_id, r.sealed, now, r.deleted ? 1 : 0, now, r.id, familyId, r.version)));
}
// Results of recordStatements, in order: what was saved and which ids were refused.
function savedAndRefused(records, results) {
  const saved = [], conflicts = [];
  records.forEach((r, i) => {
    const row = results[i].results[0];
    if (row) saved.push(row); else conflicts.push(r.id);
  });
  return { saved, conflicts };
}

async function createFamily(env, me, body) {
  need(canCreate(env, me.email), 'New families are invite-only for now. Ask a family already using the app for an invite.');
  const familyId = id(body?.id, 'family');
  const babies = new Set((Array.isArray(body.babies) ? body.babies : []).map((b) => id(b, 'baby')));
  if (!babies.size || babies.size > 8) throw new Problem(400, 'A family starts with one baby.');
  const records = (Array.isArray(body.records) ? body.records : []).slice(0, MAX_RECORDS + 1).map((r) => recordIn(r, babies));
  if (records.length > MAX_RECORDS) throw new Problem(400, 'Too many records at once.');
  if (records.some((r) => r.version !== 0)) throw new Problem(400, 'New records have version 0.');
  const now = stamp();
  const results = await env.DB.batch([
    env.DB.prepare('INSERT INTO families (id, seq, key_id, recovery_wrap, created_at) VALUES (?, 1, 1, ?, ?)').bind(familyId, sealedText(body.recovery_wrap, 'recovery code'), now),
    env.DB.prepare("INSERT INTO members (family_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(familyId, me.id, now),
    ...[...babies].map((b) => env.DB.prepare('INSERT INTO babies (id, family_id, created_at) VALUES (?, ?, ?)').bind(b, familyId, now)),
    ...recordStatements(env, familyId, records),
  ]);
  return { family: familyId, role: 'owner', ...savedAndRefused(records, results.slice(2 + babies.size)) };
}

// Everything that changed after `since`. When nothing did, this reads one row and answers 204: the cheap check.
async function sync(env, me, url) {
  const familyId = url.searchParams.get('family');
  const since = Number(url.searchParams.get('since') ?? 0);
  if (!Number.isInteger(since) || since < 0) throw new Problem(400, 'That since is not valid.');
  const fam = await membership(env, familyId, me.id);
  if (since >= fam.seq) return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  const [records, babies, members] = await env.DB.batch([
    env.DB.prepare('SELECT id, baby_id, seq, version, lock, key_id, sealed, updated_at, deleted_at FROM records WHERE family_id = ? AND seq > ? ORDER BY seq')
      .bind(familyId, since),
    env.DB.prepare('SELECT id FROM babies WHERE family_id = ? ORDER BY created_at').bind(familyId),
    env.DB.prepare('SELECT m.user_id, m.role, m.joined_at, u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.family_id = ? ORDER BY m.joined_at')
      .bind(familyId),
  ]);
  return {
    now: stamp(), seq: fam.seq, key_id: fam.key_id, role: fam.role,
    babies: babies.results.map((b) => b.id), members: members.results, records: records.results,
  };
}

async function writeRecords(env, me, body) {
  const familyId = body?.family;
  const fam = await membership(env, familyId, me.id);
  const { results } = await env.DB.prepare('SELECT id FROM babies WHERE family_id = ?').bind(familyId).all();
  const babies = new Set(results.map((b) => b.id));
  const added = (Array.isArray(body.babies) ? body.babies : []).map((b) => id(b, 'baby'));
  if (added.length) need(mayManage(fam.role));
  for (const b of added) babies.add(b);
  const records = (Array.isArray(body.records) ? body.records : []).slice(0, MAX_RECORDS + 1).map((r) => recordIn(r, babies));
  if (records.length > MAX_RECORDS) throw new Problem(400, 'Too many records at once.');
  if (!records.length) throw new Problem(400, 'Nothing to save.');
  const now = stamp();
  const out = await env.DB.batch([
    bump(env, familyId),
    ...added.map((b) => env.DB.prepare('INSERT INTO babies (id, family_id, created_at) VALUES (?, ?, ?)').bind(b, familyId, now)),
    ...recordStatements(env, familyId, records),
  ]);
  const result = { seq: out[0].results[0].seq, ...savedAndRefused(records, out.slice(1 + added.length)) };
  // One entry from the Log screen: say so plainly when another phone changed it first.
  if (records.length === 1 && result.conflicts.length) throw new Problem(409, 'This entry was just changed on the other phone. Try again.');
  return result;
}

async function removeMember(env, me, familyId, userId) {
  const fam = await membership(env, familyId, me.id);
  id(userId, 'person');
  if (userId !== me.id) need(fam.role === 'owner', 'Only an owner can remove someone.');
  const target = await env.DB.prepare('SELECT role FROM members WHERE family_id = ? AND user_id = ?').bind(familyId, userId).first();
  if (!target) throw new Problem(404, 'That person is not in this family.');
  const statements = [env.DB.prepare('DELETE FROM members WHERE family_id = ? AND user_id = ?').bind(familyId, userId), bump(env, familyId)];
  // Removed by someone else: their sessions end too, so they can download nothing more.
  if (userId !== me.id) statements.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId));
  await env.DB.batch(statements);
  await afterLeaving(env, [familyId]);
  return { ok: true };
}
// A family nobody is left in is erased. A family left without an owner gets one: whoever joined first.
async function afterLeaving(env, familyIds) {
  for (const f of familyIds) {
    const left = await env.DB.prepare('SELECT user_id, role FROM members WHERE family_id = ? ORDER BY joined_at').bind(f).all();
    if (!left.results.length) await env.DB.prepare('DELETE FROM families WHERE id = ?').bind(f).run();
    else if (!left.results.some((m) => m.role === 'owner')) {
      await env.DB.batch([
        env.DB.prepare("UPDATE members SET role = 'owner' WHERE family_id = ? AND user_id = ?").bind(f, left.results[0].user_id),
        bump(env, f),
      ]);
    }
  }
}

async function deleteAccount(env, me, url, out) {
  const { results } = await env.DB.prepare('SELECT family_id FROM members WHERE user_id = ?').bind(me.id).all();
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(me.id).run(); // sessions, memberships and their invites go with it
  await afterLeaving(env, results.map((r) => r.family_id));
  out.cookies.push(setCookie(url, 'session', '', 0));
  return { ok: true };
}

// ---- Invites and new phones ----

async function createInvite(env, me, body) {
  const fam = await membership(env, body?.family, me.id);
  const kind = body.kind === 'device' ? 'device' : 'join';
  let role = null;
  if (kind === 'join') {
    need(mayManage(fam.role), 'Only a parent in this family can invite someone.');
    role = body.role === 'carer' ? 'carer' : 'parent';
  }
  if (typeof body.id_hash !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.id_hash)) throw new Problem(400, 'That invite is not valid.');
  const now = Date.now(), expires = stamp(now + INVITE_HOURS[kind] * 3600000);
  await env.DB.prepare(`INSERT INTO invites (id_hash, family_id, kind, role, sealed_key, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(body.id_hash, body.family, kind, role, sealedText(body.sealed_key, 'invite'), me.id, stamp(now), expires).run();
  return { expires_at: expires };
}

// Works once. In one transaction it reads the sealed key, marks the invite used, erases the key and adds the member.
async function redeemInvite(env, me, body) {
  const idHash = body?.id_hash;
  if (typeof idHash !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(idHash)) throw new Problem(400, 'That invite is not valid.');
  const now = stamp();
  // A link to add a phone only works for someone already in the family.
  const valid = `id_hash = ?1 AND used_at IS NULL AND expires_at > ?2
    AND (kind = 'join' OR EXISTS (SELECT 1 FROM members WHERE family_id = invites.family_id AND user_id = ?3))`;
  const [read, used] = await env.DB.batch([
    env.DB.prepare(`SELECT family_id, kind, role, sealed_key FROM invites WHERE ${valid}`).bind(idHash, now, me.id),
    env.DB.prepare(`UPDATE invites SET used_at = ?2, used_by = ?3, sealed_key = NULL WHERE ${valid} RETURNING family_id`).bind(idHash, now, me.id),
    env.DB.prepare(`INSERT OR IGNORE INTO members (family_id, user_id, role, joined_at)
      SELECT family_id, used_by, role, used_at FROM invites WHERE id_hash = ? AND used_by = ? AND used_at = ? AND kind = 'join'`).bind(idHash, me.id, now),
    env.DB.prepare(`UPDATE families SET seq = seq + 1 WHERE id = (SELECT family_id FROM invites WHERE id_hash = ? AND used_by = ? AND used_at = ?)`)
      .bind(idHash, me.id, now),
  ]);
  const row = read.results[0];
  if (!row || !used.results[0]) throw new Problem(410, 'This link was already used or has expired. Ask for a new one.');
  return { family: row.family_id, kind: row.kind, role: row.role, sealed_key: row.sealed_key };
}

// ---- Cleaning up, once a day ----

export async function cleanup(env, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM records WHERE deleted_at IS NOT NULL AND deleted_at < ?').bind(stamp(now - PURGE_AFTER_DAYS * DAY)),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(stamp(now)),
    env.DB.prepare('DELETE FROM invites WHERE expires_at < ?').bind(stamp(now - DAY)),
  ]);
}

// ---- Routes ----

async function route(request, env, out) {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method;

  if (method !== 'GET' && method !== 'HEAD') {
    // Writes come only from this site's own pages: browsers always send Origin on these requests, and will not let
    // another website send JSON here.
    if (request.headers.get('Origin') !== url.origin) throw new Problem(403, 'Requests must come from this site.');
    if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) throw new Problem(415, 'Expected JSON.');
  }
  if (method === 'GET' && path === '/auth/google') return startGoogle(env, url);
  if (method === 'GET' && path === '/auth/google/callback') return finishGoogle(request, env, url);
  if (method === 'GET' && path === '/auth/dev') return devLogin(env, url);
  if (!path.startsWith('/api/') && path !== '/auth/logout') throw new Problem(404, 'Not found.');

  const me = await signedIn(request, env, url, out);
  if (!me) throw new Problem(401, 'Please sign in.');
  const body = method === 'POST' || method === 'PUT' ? await request.json().catch(() => ({})) : {};
  const [, , what, familyId, sub, subId] = path.split('/');

  if (method === 'POST' && path === '/auth/logout') {
    if (body.everywhere) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(me.id).run();
    else await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(me.tokenHash).run();
    out.cookies.push(setCookie(url, 'session', '', 0));
    return { ok: true };
  }
  if (method === 'GET' && what === 'me') {
    const { results } = await env.DB.prepare('SELECT family_id AS id, role FROM members WHERE user_id = ? ORDER BY joined_at').bind(me.id).all();
    return { user: { id: me.id, email: me.email }, families: results, can_create: canCreate(env, me.email), local: env.AUTH_MODE === 'local' };
  }
  if (method === 'DELETE' && what === 'account') return deleteAccount(env, me, url, out);
  if (method === 'GET' && what === 'admin' && familyId === 'stats') return adminStats(env, me, url);
  if (method === 'GET' && what === 'sync') return sync(env, me, url);
  if (method === 'POST' && what === 'records') return writeRecords(env, me, body);
  if (method === 'POST' && what === 'invites' && familyId === 'redeem') return redeemInvite(env, me, body);
  if (method === 'POST' && what === 'invites') return createInvite(env, me, body);
  if (method === 'GET' && what === 'recovery') {
    const fam = await membership(env, url.searchParams.get('family'), me.id);
    const row = await env.DB.prepare('SELECT recovery_wrap FROM families WHERE id = ?').bind(url.searchParams.get('family')).first();
    return { recovery_wrap: row.recovery_wrap, key_id: fam.key_id };
  }
  if (what === 'families' && !familyId && method === 'POST') return createFamily(env, me, body);
  if (what === 'families' && familyId) {
    const fam = await membership(env, familyId, me.id);
    if (method === 'DELETE' && !sub) {
      need(fam.role === 'owner', 'Only an owner can delete the family.');
      await env.DB.prepare('DELETE FROM families WHERE id = ?').bind(familyId).run();
      return { ok: true };
    }
    if (method === 'PUT' && sub === 'recovery') {
      need(mayManage(fam.role));
      await env.DB.batch([
        env.DB.prepare('UPDATE families SET recovery_wrap = ? WHERE id = ?').bind(sealedText(body.recovery_wrap, 'recovery code'), familyId),
        bump(env, familyId),
      ]);
      return { ok: true };
    }
    if (method === 'DELETE' && sub === 'members') return removeMember(env, me, familyId, subId);
    if (method === 'DELETE' && sub === 'babies') {
      need(mayManage(fam.role));
      const gone = await env.DB.prepare('DELETE FROM babies WHERE id = ? AND family_id = ? RETURNING id').bind(id(subId, 'baby'), familyId).first();
      if (!gone) throw new Problem(404, 'That baby is not in this family.');
      await bump(env, familyId).run();
      return { ok: true };
    }
  }
  throw new Problem(404, 'Not found.');
}

const SECURITY = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export default {
  async fetch(request, env) {
    const out = { cookies: [] };
    let response;
    try {
      const result = await route(request, env, out);
      response = result instanceof Response ? result : Response.json(result);
    } catch (e) {
      let status = 500, error = 'Something went wrong. Nothing was saved.';
      if (e instanceof Problem) ({ status, message: error } = e);
      else if (String(e.message).includes('records.family_id, records.lock')) [status, error] = [409, 'A timer is already running.'];
      else if (String(e.message).includes('UNIQUE')) [status, error] = [409, 'That id is already in use.'];
      else console.error(e);
      response = Response.json({ error }, { status });
    }
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(SECURITY)) if (!headers.has(k)) headers.set(k, v);
    for (const c of out.cookies) headers.append('Set-Cookie', c);
    return new Response(response.body, { status: response.status, headers });
  },
  // Awaited rather than left to waitUntil, so a failure shows in the logs as a failed run.
  async scheduled(_event, env) {
    await cleanup(env);
  },
};
