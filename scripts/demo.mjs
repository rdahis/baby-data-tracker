// Runs the app on this computer with two made-up families, in a separate database, so real entries are never touched.
//   Family A: Alex and Sam, with Bubba, born three weeks ago, in Melbourne.
//   Family B: Jo and Kim, with twins Mia and Leo, born ten days ago, in São Paulo.
// Everything goes through the app's own API and is sealed with public/crypto.js, as a phone would do it.
// It prints one link per person. Each opens the app signed in as that person, on a phone that holds the family key.
// Open two in different browsers (or one in a private window) to see both phones of one family, or both families.
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as cr from '../public/crypto.js';

const port = 8788, base = `http://localhost:${port}`, dir = '.wrangler/demo';
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const rand = (a, b) => a + Math.random() * (b - a);
const int = (a, b) => Math.round(rand(a, b));
const at = (t) => new Date(t).toISOString();

rmSync(dir, { recursive: true, force: true });
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'baby-data-tracker', '--local', '--persist-to', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
const server = spawn('npx', ['wrangler', 'dev', '--var', 'AUTH_MODE:local', '--var', 'ADMIN_EMAILS:["alex@example.test"]', '--port', String(port), '--local-upstream', `localhost:${port}`, '--persist-to', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.kill(s));
server.on('exit', (code) => process.exit(code ?? 0));
for (let i = 0; ; i++) {
  try { await fetch(base + '/api/me'); break; } catch { if (i > 150) throw new Error('The server did not start.'); await new Promise((r) => setTimeout(r, 300)); }
}

// ---- Talking to the API as one person ----

async function signIn(name) {
  const res = await fetch(`${base}/auth/dev?as=${name}`, { redirect: 'manual' });
  return res.headers.getSetCookie().find((c) => c.startsWith('session=')).split(';')[0];
}
async function call(cookie, method, path, body) {
  const res = await fetch(base + path, { method, headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${out.error}`);
  return out;
}
const userId = async (cookie) => (await (await fetch(base + '/api/me', { headers: { Cookie: cookie } })).json()).user.id;

// A record as the app makes it: the fields, who logged it and when, sealed with the family key.
async function sealed(f, who, type, babyId, fields, when = Date.now()) {
  const id = crypto.randomUUID(), t = at(when);
  const plain = { ...fields, type, logged_by: who, updated_by: who, created_at: t, updated_at: t };
  return { id, baby_id: babyId, version: 0, key_id: 1, sealed: await cr.seal(f.keys.record, cr.recordAad(f.id, id, babyId, 1), plain) };
}
async function newFamily(cookie, name, timezone, babies) {
  const who = await userId(cookie);
  const f = { id: crypto.randomUUID(), keys: await cr.familyKeys(cr.newFamilyKey(), 1), babies: babies.map((b) => ({ ...b, id: crypto.randomUUID() })) };
  const recovery = cr.newRecoveryBytes();
  f.code = await cr.recoveryCode(recovery);
  const records = [
    await sealed(f, who, 'family', null, { timezone, recovery_code: f.code }),
    await sealed(f, who, 'member', null, { user_id: who, name }),
  ];
  for (const b of f.babies) records.push(await sealed(f, who, 'baby', b.id, { name: b.name, birth_date: b.birth_date, due_date: b.due_date ?? null, sex: b.sex ?? null }));
  await call(cookie, 'POST', '/api/families', { id: f.id, recovery_wrap: await cr.wrapForRecovery(recovery, f.id, f.keys.raw, 1), babies: f.babies.map((b) => b.id), records });
  return f;
}
async function invite(cookie, f, kind, role = 'parent') {
  const secret = cr.newInviteSecret();
  await call(cookie, 'POST', '/api/invites', { family: f.id, kind, role, id_hash: await cr.inviteId(secret), sealed_key: await cr.wrapForInvite(secret, f.id, f.keys.raw, 1) });
  return secret;
}
async function join(cookieFrom, cookieTo, f, name) {
  const secret = await invite(cookieFrom, f, 'join');
  await call(cookieTo, 'POST', '/api/invites/redeem', { id_hash: await cr.inviteId(secret) });
  const who = await userId(cookieTo);
  await call(cookieTo, 'POST', '/api/records', { family: f.id, records: [await sealed(f, who, 'member', null, { user_id: who, name })] });
}
async function save(cookie, f, records) {
  for (let i = 0; i < records.length; i += 100) await call(cookie, 'POST', '/api/records', { family: f.id, records: records.slice(i, i + 100) });
}

// ---- Made-up days: feeds, nappies, sleep, pumping and weight ----

// Each entry is logged by one of the two parents, more often the first.
async function makeDays(f, parents, babyId, born, timezone, { pumps = true, birthWeight = 3500 } = {}) {
  const now = Date.now(), first = Math.max(now - 21 * DAY, born), out = [];
  const add = async (type, fields, baby = babyId) => out.push(await sealed(f, Math.random() < 0.6 ? parents[0] : parents[1], type, baby, { note: '', ...fields }, ms(fields.started_at)));
  const ms = (s) => Date.parse(s);
  const hourOf = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' });
  // Loses a little weight at first, then gains about 30 g a day.
  for (let d = 0; born + d * DAY < now; d += d < 4 ? 4 : 3) {
    await add('weight', { started_at: at(born + d * DAY), weight_g: d === 0 ? birthWeight : birthWeight - 210 + Math.round((d - 4) * 30) });
  }
  let side = 'left';
  for (let t = first; t < now - 2 * HOUR;) {
    const hour = Number(hourOf.format(t)), night = hour >= 20 || hour < 6;
    // One feed: its breastfeeds and bottles share a feed_id.
    const feed_id = crypto.randomUUID();
    const milk = () => (Math.random() < 0.65 ? 'breast_milk' : 'formula');
    const bottle = (time, volume_ml, kind) => add('feed_part', { feed_id, started_at: at(time), ended_at: at(time), kind: 'bottle', volume_ml, milk: kind });
    const breast = async (time, left, right) => {
      await add('feed_part', { feed_id, started_at: at(time), ended_at: at(time + (left + right) * 1000), kind: 'breast', left_sec: left, right_sec: right, last_side: side });
      side = side === 'left' ? 'right' : 'left';
      return time + (left + right) * 1000;
    };
    const roll = Math.random();
    if (roll < 0.15) await bottle(t, int(6, 11) * 10, milk()); // a bottle on its own
    else if (roll < 0.22) { await bottle(t, int(3, 5) * 10, 'breast_milk'); await bottle(t + MIN, int(2, 4) * 10, 'formula'); } // both milks
    else {
      let end = await breast(t, int(300, 900), int(200, 800));
      if (Math.random() < 0.12) end = await breast(end + int(15, 35) * MIN, int(200, 500), 0); // back on the breast after a break
      if (Math.random() < 0.35) await bottle(end + int(5, 25) * MIN, int(3, 7) * 10, milk()); // a top-up bottle
    }
    const wet = Math.random() < 0.85 ? 1 : 0;
    await add('nappy', { started_at: at(t + 25 * MIN), wet, dirty: wet && Math.random() < 0.65 ? 0 : 1 });
    const progress = (t - first) / (now - first);
    const sleep = night ? rand(1.8, 2.6 + 1.8 * progress) * HOUR : rand(0.5, 1.7) * HOUR;
    const from = t + int(30, 50) * MIN;
    if (from + sleep < now) await add('sleep', { started_at: at(from), ended_at: at(from + sleep) });
    // Pumping belongs to the family, not to one baby.
    if (pumps && Math.random() < 0.45) await add('pump', { started_at: at(t + 35 * MIN), total_ml: int(45, 105) + (hour < 10 ? 50 : 0) }, null);
    t = from + sleep + int(5, night ? 10 : 40) * MIN;
  }
  return out;
}
const daysAgo = (n) => { const d = new Date(Date.now() - n * DAY); return { birth_date: d.toISOString().slice(0, 10), born: Date.parse(d.toISOString().slice(0, 10) + 'T00:00:00Z') }; };

// ---- The two families ----

const alex = await signIn('Alex'), sam = await signIn('Sam'), jo = await signIn('Jo'), kim = await signIn('Kim');
const noa = daysAgo(21), twins = daysAgo(10);
// The twins were born at 34 weeks, so their due date is 6 weeks after their birth date.
const twinsExtra = { birth_date: twins.birth_date, due_date: new Date(twins.born + 42 * DAY).toISOString().slice(0, 10) };
const a = await newFamily(alex, 'Alex', 'Australia/Melbourne', [{ name: 'Bubba', birth_date: noa.birth_date, sex: 'female' }]);
await join(alex, sam, a, 'Sam');
const aParents = [await userId(alex), await userId(sam)];
await save(alex, a, await makeDays(a, aParents, a.babies[0].id, noa.born, 'Australia/Melbourne'));

const b = await newFamily(jo, 'Jo', 'America/Sao_Paulo', [{ name: 'Mia', ...twinsExtra, sex: 'female' }, { name: 'Leo', ...twinsExtra, sex: 'male' }]);
await join(jo, kim, b, 'Kim');
const bParents = [await userId(jo), await userId(kim)];
await save(jo, b, await makeDays(b, bParents, b.babies[0].id, twins.born, 'America/Sao_Paulo', { birthWeight: 2350 }));
await save(jo, b, await makeDays(b, bParents.toReversed(), b.babies[1].id, twins.born, 'America/Sao_Paulo', { birthWeight: 2500, pumps: false }));

// One "add a phone" link per person. They last an hour in the app; here a week, so the demo can be reopened.
const links = [];
for (const [name, cookie, f] of [['Alex', alex, a], ['Sam', sam, a], ['Jo', jo, b], ['Kim', kim, b]]) {
  const secret = await invite(cookie, f, 'device');
  links.push([name, f === a ? 'family A' : 'family B', `${base}/join?as=${name}#${secret}`, await cr.inviteId(secret)]);
}
execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby-data-tracker', '--local', '--persist-to', dir, '--command',
  `UPDATE invites SET expires_at = '${at(Date.now() + 7 * DAY)}' WHERE id_hash IN (${links.map((l) => `'${l[3]}'`).join(',')})`], { stdio: 'ignore' });

console.log(`\nDemo ready at ${base}. Each link opens the app as that person, once (open a new private window for each):\n`);
for (const [name, family, link] of links) console.log(`  ${name.padEnd(5)} ${family}  ${link}`);
console.log(`\nRecovery codes, to try "I have a recovery code" on a new phone:\n  family A  ${a.code}\n  family B  ${b.code}`);
console.log(`\nAnyone else: ${base}/?as=Name signs in as a new person, who can start a family.`);
console.log(`Usage statistics, for Alex only: ${base}/admin. Ctrl-C stops the demo.`);
