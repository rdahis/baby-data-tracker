import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addDays, dayKey, dayStart, fromLocal, setTimeZone, toLocal } from '../public/time.js';
import { bins, byDay, median } from '../public/summary.js';
import { feedGaps, feedToJoin, groupFeeds } from '../public/feeds.js';
import { gainPerDay, goalsFor, last24 } from '../public/goals.js';
import { centileText, pretermWeightAt, pretermZ, weightAt, zScore } from '../public/growth.js';
import * as cr from '../public/crypto.js';
import { Problem, clean, cleanBaby, entriesCsv, feedsCsv, fromOldExport, startFeed, stopFeed, switchSide, timerKind } from '../public/rules.js';

// The tests use Melbourne, the first family's timezone, because it has daylight saving.
setTimeZone('Australia/Melbourne');
const { ageText, fluidTarget, mlPerKg, usualMl, wetMinimum } = goalsFor('2026-11-16');

// ---- Time and daily totals ----

test('times convert both ways in the family timezone, across daylight saving', () => {
  for (const t of ['2026-07-01T03:10', '2026-12-27T03:10', '2026-10-04T00:30', '2026-10-04T03:30', '2027-04-04T04:00']) assert.equal(toLocal(fromLocal(t)), t);
  assert.equal(new Date(fromLocal('2026-12-27T03:10')).toISOString(), '2026-12-26T16:10:00.000Z');
  assert.equal(dayStart('2026-10-05') - dayStart('2026-10-04'), 23 * 3600000);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(dayKey(Date.parse('2026-12-26T13:00:00Z')), '2026-12-27');
  // Another family's timezone moves the day; an unknown name changes nothing.
  assert.equal(setTimeZone('America/Sao_Paulo'), true);
  assert.equal(dayKey(Date.parse('2026-12-26T13:00:00Z')), '2026-12-26');
  assert.equal(setTimeZone('Not/A_Zone'), false);
  assert.equal(dayKey(Date.parse('2026-12-27T02:30:00Z')), '2026-12-26');
  setTimeZone('Australia/Melbourne');
});
test('sleep is split at midnight and overlaps count once', () => {
  const at = (s) => new Date(fromLocal(s)).toISOString();
  const data = { feeds: [], nappies: [], pumps: [], sleeps: [
    { started_at: at('2026-12-20T22:00'), ended_at: at('2026-12-21T02:00') },
    { started_at: at('2026-12-21T01:00'), ended_at: at('2026-12-21T03:00') },
  ] };
  const rows = byDay(data, ['2026-12-20', '2026-12-21'], Date.now());
  assert.deepEqual(rows.map((r) => r.sleepMs / 3600000), [2, 3]);
});
// ---- Feeds made of breastfeeds and bottles ----

const T = Date.parse('2026-12-20T10:00:00Z'), MIN = 60000;
const part = (id, feed_id, startMin, endMin, more) => ({
  id, feed_id, started_at: new Date(T + startMin * MIN).toISOString(), ended_at: endMin === null ? null : new Date(T + endMin * MIN).toISOString(), ...more,
});
test('a new part joins a feed that ended at most an hour before, else opens a new feed', () => {
  const feeds = groupFeeds([part('a', 'F', 0, 20, { kind: 'breast', left_sec: 600, right_sec: 600 }), part('b', 'G', 200, 200, { kind: 'bottle', volume_ml: 60 })], T);
  assert.equal(feedToJoin(feeds, T + 80 * MIN), 'F'); // exactly 60 minutes after F's last part ended
  assert.equal(feedToJoin(feeds, T + 80 * MIN + 1000), null); // one second later
  assert.equal(feedToJoin(feeds, T + 10 * MIN), 'F'); // during the feed
  assert.equal(feedToJoin(feeds, T + 150 * MIN), 'G'); // added afterwards, 50 minutes before a later feed
  assert.equal(feedToJoin(feeds, T + 130 * MIN), null); // 110 minutes after F, 70 before G
  assert.equal(feedToJoin([], T), null);
  // A running timer lasts until now, so a bottle given during it joins its feed.
  const running = groupFeeds([part('c', 'H', 0, null, { kind: 'breast', left_sec: 0, right_sec: 0 })], T + 90 * MIN);
  assert.equal(feedToJoin(running, T + 90 * MIN), 'H');
});
test('parts with the same feed id add up to one feed', () => {
  const parts = [
    part('a', 'F', 0, 20, { kind: 'breast', left_sec: 700, right_sec: 500, last_side: 'right' }),
    part('b', 'F', 30, 30, { kind: 'bottle', volume_ml: 40, milk: 'formula' }),
    part('c', 'F', 31, 31, { kind: 'bottle', volume_ml: 30, milk: 'breast_milk' }),
    part('d', 'G', 200, 200, { kind: 'bottle', volume_ml: 90, milk: 'formula' }),
    part('e', null, 300, 320, { kind: 'breast', left_sec: 1200, right_sec: 0 }), // no feed id: a feed of its own
  ];
  const [f, g, h] = groupFeeds(parts.reverse(), T);
  assert.deepEqual([f.id, f.type, f.parts.map((p) => p.id), f.breastSec, f.bottleMl, f.formulaMl, f.breastMilkMl, f.end - f.start], ['F', 'both', ['a', 'b', 'c'], 1200, 70, 40, 30, 31 * MIN]);
  assert.deepEqual([g.type, h.id, h.type], ['bottle', 'e', 'breast']);
  assert.deepEqual(feedGaps([h, f, g]), [200 * MIN, 100 * MIN]); // start to start
  assert.equal(median(feedGaps([f, g, h])), 150 * MIN);
});
test('trends count each feed once, by type, on the day it started; bottle ml count on the day of the bottle', () => {
  const at = (s) => new Date(fromLocal(s)).toISOString();
  const p = (id, feed_id, s, more) => ({ id, feed_id, started_at: at(s), ended_at: at(s), ...more });
  const feeds = [
    p('a', 'F', '2026-12-20T23:30', { kind: 'breast', left_sec: 600, right_sec: 0 }),
    p('b', 'F', '2026-12-21T00:10', { kind: 'bottle', volume_ml: 50, milk: 'formula' }), // a top-up after midnight
    p('c', 'G', '2026-12-21T03:00', { kind: 'bottle', volume_ml: 80, milk: 'breast_milk' }),
    p('d', 'H', '2026-12-21T06:00', { kind: 'breast', left_sec: 300, right_sec: 300 }),
    p('e', 'H', '2026-12-21T06:30', { kind: 'breast', left_sec: 0, right_sec: 400 }), // back on the breast: same feed
    p('f', 'I', '2026-12-21T09:00', { kind: 'bottle', volume_ml: 30, milk: 'formula' }),
    p('g', 'I', '2026-12-21T09:00', { kind: 'bottle', volume_ml: 40, milk: 'breast_milk' }), // both milks at once
  ];
  const rows = byDay({ feeds, sleeps: [], nappies: [], pumps: [] }, ['2026-12-20', '2026-12-21'], Date.now());
  assert.deepEqual(rows.map((r) => [r.feeds, r.breastOnly, r.both, r.bottleOnly, r.formulaMl, r.breastMilkMl]), [[1, 0, 1, 0, 0, 0], [3, 1, 0, 2, 80, 120]]);
});

test('age in days, then weeks, then months', () => {
  const ages = { '2026-11-17': '1 day', '2026-11-27': '11 days', '2026-11-30': '2 weeks', '2026-12-22': '5 weeks 1 day', '2027-02-08': '2 months 23 days', '2027-02-16': '3 months', '2027-03-15': '3 months 27 days' };
  for (const [day, text] of Object.entries(ages)) assert.equal(ageText(day), text);
  const other = goalsFor('2027-01-31');
  assert.equal(other.ageText('2027-05-01'), '3 months'); // 31 April does not exist, so 3 months is 1 May
  assert.equal(other.mlPerKg('2027-04-30'), 150);
  assert.equal(other.mlPerKg('2027-05-01'), 120);
});
test('targets change on the right days', () => {
  assert.deepEqual(['2026-11-20', '2026-11-21', '2027-02-15', '2027-02-16', '2027-05-15', '2027-05-16'].map(mlPerKg), [null, 150, 150, 120, 120, null]);
  assert.deepEqual(['2026-12-13', '2026-12-14', '2027-05-15', '2027-05-16'].map(usualMl), [null, 750, 750, null]);
  assert.deepEqual(['2026-11-15', '2026-11-16', '2026-11-19', '2026-11-21', '2026-12-31', '2027-05-16'].map(wetMinimum), [null, 1, 3, 5, 5, null]);
});
test('fluid target uses birth weight until the baby regains it, and only weights known that day', () => {
  const w = (day, weight_g) => ({ started_at: new Date(fromLocal(day + 'T10:00')).toISOString(), weight_g });
  const weights = [w('2026-12-06', 3900), w('2026-11-22', 3300), w('2026-11-16', 3500)];
  assert.deepEqual(fluidTarget('2026-11-27', weights), { ml: 525, perKg: 150, grams: 3500, usesBirth: true });
  assert.deepEqual(fluidTarget('2026-12-06', weights), { ml: 585, perKg: 150, grams: 3900, usesBirth: false });
  assert.equal(fluidTarget('2026-11-27', [w('2026-11-28', 3500)]), null);
  assert.equal(fluidTarget('2026-11-27', []), null);
  assert.equal(gainPerDay(weights[0], weights), 43);
  assert.equal(gainPerDay(weights[2], weights), null);
});
test('last 24 hours', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const bottle = (id, feed_id, started_at, volume_ml) => ({ id, feed_id, started_at, ended_at: started_at, kind: 'bottle', milk: 'formula', volume_ml });
  const feeds = [
    bottle('a', 'A', '2026-12-25T23:00:00Z', 500), // more than 24 hours ago
    bottle('b', 'B', '2026-12-26T01:00:00Z', 60), bottle('c', 'B', '2026-12-26T01:00:30Z', 20),
    { id: 'd', feed_id: 'D', started_at: '2026-12-26T05:00:00Z', ended_at: '2026-12-26T05:20:00Z', kind: 'breast', left_sec: 1200, right_sec: 0 },
    bottle('e', 'D', '2026-12-26T05:30:00Z', 30),
  ];
  const nappies = [{ started_at: '2026-12-26T02:00:00Z', wet: 1 }, { started_at: '2026-12-26T03:00:00Z', wet: 0 }, { started_at: '2026-12-25T02:00:00Z', wet: 1 }];
  assert.deepEqual(last24({ feeds, nappies }, now), { bottleMl: 110, feeds: 2, breastfeeds: 1, wet: 1 });
});

// The migration, on a database with the tables as they were before it.
test('migration 0004 groups existing feeds by the same rule', () => {
  const db = mkdtempSync(join(tmpdir(), 'baby-migration-'));
  const run = (...args) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'baby-data-tracker', '--local', '--persist-to', db, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const row = (id, start, end, kind, deleted = 'NULL') => `('${id}', '${start}', '${end}', '${kind}', ${kind === 'bottle' ? 60 : 'NULL'}, 'Ricardo', 'Ricardo', 'x', 'x', ${deleted})`;
  const seed = `INSERT INTO feeds (id, started_at, ended_at, kind, volume_ml, logged_by, updated_by, created_at, updated_at, deleted_at) VALUES
    ${row('a', '2026-12-20T10:00:00.000Z', '2026-12-20T10:20:00.000Z', 'breast')},
    ${row('b', '2026-12-20T11:20:00.000Z', '2026-12-20T11:20:00.000Z', 'bottle')},
    ${row('c', '2026-12-20T12:20:01.000Z', '2026-12-20T12:20:01.000Z', 'bottle')},
    ${row('d', '2026-12-20T12:30:00.000Z', '2026-12-20T12:30:00.000Z', 'bottle', "'x'")},
    ${row('e', '2026-12-20T13:00:00.000Z', '2026-12-20T13:30:00.000Z', 'breast')},
    ${row('f', '2026-12-20T15:00:00.000Z', '2026-12-20T15:00:00.000Z', 'bottle')};`;
  try {
    const earlier = readdirSync('migrations').filter((m) => m < '0004').sort().map((m) => readFileSync(join('migrations', m), 'utf8'));
    writeFileSync(join(db, 'before.sql'), [...earlier, seed].join('\n'));
    run('--file', join(db, 'before.sql'));
    run('--file', 'migrations/0004_feed_parts.sql');
    const [{ results }] = JSON.parse(run('--json', '--command', 'SELECT id, feed_id FROM feeds ORDER BY started_at'));
    // b: exactly 60 minutes after a ended. c: 60 minutes 1 second after b. d: deleted, so on its own. e: 40 minutes after c.
    assert.deepEqual(results.map((r) => `${r.id}:${r.feed_id}`), ['a:a', 'b:a', 'c:c', 'd:d', 'e:c', 'f:f']);
  } finally { rmSync(db, { recursive: true, force: true }); }
});


// ---- Encryption (public/crypto.js) ----

test('a sealed record opens only with its key and its exact family, id and baby', async () => {
  const keys = await cr.familyKeys(cr.newFamilyKey());
  const aad = cr.recordAad('fam', 'rec', 'baby', 1);
  const value = { type: 'nappy', started_at: '2026-12-27T01:00:00.000Z', wet: 1, dirty: 0, note: 'ok' };
  const sealed = await cr.seal(keys.record, aad, value);
  assert.deepEqual(await cr.open(keys.record, aad, sealed), value);
  // Padded to 512 bytes: a nappy and a feed look the same size.
  const longer = await cr.seal(keys.record, aad, { ...value, note: 'x'.repeat(300) });
  assert.equal(longer.length, sealed.length);
  await assert.rejects(cr.open(keys.record, cr.recordAad('fam', 'rec', 'other-baby', 1), sealed)); // moved to another baby
  await assert.rejects(cr.open(keys.record, cr.recordAad('other-fam', 'rec', 'baby', 1), sealed));
  await assert.rejects(cr.open(keys.record, cr.recordAad('fam', 'rec2', 'baby', 1), sealed)); // swapped with another record
  const other = await cr.familyKeys(cr.newFamilyKey());
  await assert.rejects(cr.open(other.record, aad, sealed));
  const bytes = cr.unb64u(sealed);
  bytes[40] ^= 1;
  await assert.rejects(cr.open(keys.record, aad, cr.b64u(bytes))); // one bit changed
});
test('timer locks match for the same baby and kind only, and reveal neither', async () => {
  const keys = await cr.familyKeys(cr.newFamilyKey()), again = await cr.familyKeys(keys.raw);
  const feed = await cr.timerLock(keys, 'b1', 'feed');
  assert.match(feed, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(await cr.timerLock(again, 'b1', 'feed'), feed);
  assert.notEqual(await cr.timerLock(keys, 'b1', 'sleep'), feed);
  assert.notEqual(await cr.timerLock(keys, 'b2', 'feed'), feed);
});
test('recovery code: six groups of five, typos caught, and it opens the family key', async () => {
  const bytes = cr.newRecoveryBytes(), code = await cr.recoveryCode(bytes);
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{5}-){5}[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.deepEqual(await cr.parseRecoveryCode(code), bytes);
  // Lower case, spaces, and O and I written for 0 and 1 all still work.
  assert.deepEqual(await cr.parseRecoveryCode(code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'i')), bytes);
  const typo = code.slice(0, 3) + (code[3] === 'A' ? 'B' : 'A') + code.slice(4);
  await assert.rejects(cr.parseRecoveryCode(typo), /typo/);
  await assert.rejects(cr.parseRecoveryCode(code.slice(0, -1)), /30 letters/);
  const raw = cr.newFamilyKey();
  const wrap = await cr.wrapForRecovery(bytes, 'fam', raw, 1);
  const back = await cr.unwrapRecovery(await cr.parseRecoveryCode(code), 'fam', wrap);
  assert.deepEqual([back.raw, back.keyId], [raw, 1]);
  await assert.rejects(cr.unwrapRecovery(cr.newRecoveryBytes(), 'fam', wrap));
  await assert.rejects(cr.unwrapRecovery(bytes, 'another-family', wrap));
});
test('invite links: the server gets an id and a sealed key, the link keeps the secret', async () => {
  const secret = cr.newInviteSecret();
  assert.match(secret, /^[A-Za-z0-9_-]{22}$/);
  const id = await cr.inviteId(secret);
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await cr.inviteId(secret), id);
  assert.notEqual(await cr.inviteId(cr.newInviteSecret()), id);
  const raw = cr.newFamilyKey();
  const sealed = await cr.wrapForInvite(secret, 'fam', raw, 2);
  assert.deepEqual(await cr.unwrapInvite(secret, 'fam', sealed), { raw, keyId: 2 });
  await assert.rejects(cr.unwrapInvite(cr.newInviteSecret(), 'fam', sealed));
});

// ---- Checks and files, now run on the phone (public/rules.js) ----

const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
test('bad entries are refused with a message', () => {
  const bad = [
    ['nappies', { started_at: ago(1) }],
    ['nappies', { started_at: ago(-60), wet: 1 }],
    ['pumps', { started_at: ago(1), total_ml: '' }],
    ['pumps', { started_at: ago(1), total_ml: 5000 }],
    ['feeds', { started_at: ago(1), kind: 'bottle', milk: 'formula' }],
    ['feeds', { started_at: ago(5), kind: 'breast', left_sec: 0, right_sec: 0 }],
    ['feeds', { started_at: ago(5), kind: 'bottle', volume_ml: 60, milk: 'formula', feed_id: 'not a feed' }],
    ['sleeps', { started_at: ago(5), ended_at: ago(10) }],
    ['weights', { started_at: ago(1), kg: '' }],
    ['weights', { started_at: ago(1), kg: 3520 }], // grams typed by mistake
  ];
  for (const [kind, body] of bad) assert.throws(() => clean(kind, body), Problem, JSON.stringify(body));
  assert.equal(clean('weights', { started_at: ago(1), kg: '3.525' }).weight_g, 3525);
  assert.equal(clean('pumps', { started_at: ago(1), total_ml: '0' }).total_ml, 0);
  assert.match(clean('feeds', { started_at: ago(1), kind: 'bottle', volume_ml: 60, milk: 'formula', feed_id: 'new' }).feed_id, /^[0-9a-f-]{36}$/);
  assert.equal('feed_id' in clean('feeds', { started_at: ago(1), kind: 'bottle', volume_ml: 60, milk: 'formula' }), false); // an edit keeps its feed
  assert.throws(() => cleanBaby({ name: ' ', birth_date: '2026-11-16' }), /name/);
  assert.throws(() => cleanBaby({ name: 'Bubba', birth_date: '2099-01-01' }), /future/);
  assert.deepEqual(cleanBaby({ name: ' Bubba ', birth_date: '2026-11-16' }), { name: 'Bubba', birth_date: '2026-11-16', due_date: null, sex: null });
  assert.deepEqual(cleanBaby({ name: 'Bubba', birth_date: '2026-11-16', due_date: '2026-12-28', sex: 'male' }), { name: 'Bubba', birth_date: '2026-11-16', due_date: '2026-12-28', sex: 'male' });
  assert.equal(cleanBaby({ name: 'Bubba', birth_date: '2026-11-16', sex: 'other' }).sex, null);
  assert.throws(() => cleanBaby({ name: 'Bubba', birth_date: '2026-11-16', due_date: '2027-11-16' }), /18 weeks/);
  assert.throws(() => cleanBaby({ name: 'Bubba', birth_date: '2026-11-16', due_date: '2026-10-16' }), /3 weeks before/);
});

test('corrected age for a baby born at 34 weeks, and none for one born 3 weeks early', () => {
  const pre = goalsFor('2026-11-16', '2026-12-28'); // 6 weeks early
  assert.equal(pre.preterm, true);
  assert.equal(pre.gestationAtBirth, '34+0 weeks');
  assert.equal(pre.correctedText('2026-11-26'), '35+3 weeks'); // before the due date: weeks of pregnancy
  assert.equal(pre.correctedText('2027-01-25'), '4 weeks');
  assert.equal(pre.ageText('2027-01-25'), '10 weeks');
  assert.equal(pre.devDays('2027-01-25'), 28);
  // The day plan and month steps follow the corrected age; the start on day 5 follows the birth date.
  assert.equal(pre.mlPerKg('2026-11-21'), 150);
  assert.equal(pre.mlPerKg('2027-03-27'), 150); // 4 months from birth, 3 months less a day corrected
  assert.equal(pre.mlPerKg('2027-03-28'), 120);
  assert.equal(pre.wetMinimum('2026-11-18'), 2);
  assert.equal(pre.usualMl('2027-01-24'), null);
  assert.equal(pre.usualMl('2027-01-25'), 750);
  // Correcting stops at 2 years corrected (730 days; 2028 is a leap year).
  assert.equal(pre.correcting('2028-12-26'), true);
  assert.equal(pre.correcting('2028-12-27'), false);
  assert.equal(pre.correctedText('2028-12-27'), null);
  const nearTerm = goalsFor('2026-11-16', '2026-12-07'); // 3 weeks early: 37+0, born at term
  assert.equal(nearTerm.preterm, false);
  assert.equal(nearTerm.correctedText('2027-01-25'), null);
  assert.equal(nearTerm.devDays('2027-01-25'), nearTerm.ageDays('2027-01-25'));
});

test('WHO weight for age', () => {
  // The WHO's own table: medians at birth, and 3 SD at birth for girls.
  assert.equal(weightAt('male', 0, 0), 3.3464);
  assert.equal(weightAt('female', 0, 0), 3.2322);
  assert.equal(Math.abs(zScore('female', 0, 3.2322)) < 1e-9, true);
  assert.equal(centileText(zScore('male', 0, 3.3464)), '50th centile');
  assert.equal(centileText(zScore('male', 0, weightAt('male', 0, -1.881))), '3rd centile');
  assert.equal(centileText(1.036), '85th centile');
  assert.equal(centileText(-3.5), 'below the 1st centile');
  // Between rows the values are interpolated, so they rise smoothly.
  assert.ok(weightAt('male', 10, 0) > weightAt('male', 7, 0) && weightAt('male', 10, 0) < weightAt('male', 14, 0));
  assert.equal(zScore('male', 731, 12), null);
  assert.equal(zScore('male', -1, 3), null);
  assert.equal(zScore(null, 30, 4), null);
});
test('INTERGROWTH-21st preterm weight for postmenstrual age', () => {
  // The published table (kg at -3, 0 and +3 SD), to the 2 decimals it is printed with.
  const r2 = (v) => Math.round(v * 100) / 100;
  assert.deepEqual([-3, 0, 3].map((z) => r2(pretermWeightAt('male', 40 * 7, z))), [2.25, 3.43, 5.23]);
  assert.deepEqual([-3, 0, 3].map((z) => r2(pretermWeightAt('male', 64 * 7, z))), [5.30, 7.79, 11.44]);
  assert.equal(r2(pretermWeightAt('male', 27 * 7, 0)), 0.67);
  assert.deepEqual([-3, 0, 3].map((z) => r2(pretermWeightAt('female', 35 * 7, z))), [1.30, 2.07, 3.27]);
  assert.equal(Math.abs(pretermZ('female', 35 * 7, pretermWeightAt('female', 35 * 7, 1.2816)) - 1.2816) < 1e-9, true);
  assert.equal(centileText(pretermZ('male', 40 * 7, 3.43)), '50th centile');
  // Outside 27 to 64 weeks, or without a sex, there is no answer.
  assert.equal(pretermZ('male', 27 * 7 - 1, 1), null);
  assert.equal(pretermZ('male', 64 * 7 + 1, 8), null);
  assert.equal(pretermWeightAt(null, 40 * 7, 0), null);
  // Postmenstrual age: born at 33+0 (7 weeks early), 3 weeks old is 36+0.
  const g = goalsFor('2026-11-02', '2026-12-21');
  assert.equal(g.pmaDays('2026-11-02'), 33 * 7);
  assert.equal(g.pmaDays('2026-11-23'), 36 * 7);
});
test('bins count values, with the cap and over in the last bin', () => {
  const b = bins([0, 14, 15, 44, 180, 400], 15, 180);
  assert.equal(b.length, 13);
  assert.deepEqual(b.slice(0, 3).map((x) => x.count), [2, 1, 1]);
  assert.deepEqual(b.at(-1), { from: 180, to: null, count: 2 });
});
test('feed timer: switch adds the time to the side that was running, stop ends it', () => {
  const t0 = Date.parse('2026-12-27T01:00:00Z');
  const part = startFeed('left', 'F', t0);
  assert.equal(timerKind('feeds', part), 'feed');
  const switched = { ...part, ...switchSide(part, t0 + 300000) };
  assert.deepEqual([switched.left_sec, switched.right_sec, switched.last_side], [300, 0, 'right']);
  const stopped = { ...switched, ...stopFeed(switched, t0 + 420000) };
  assert.deepEqual([stopped.left_sec, stopped.right_sec, stopped.ended_at, stopped.side_started_at], [300, 120, '2026-12-27T01:07:00.000Z', null]);
  assert.equal(timerKind('feeds', stopped), null);
  assert.equal(timerKind('nappies', {}), null);
});
test('CSV has local times, names, totals and safe notes', () => {
  const names = { u1: 'Ricardo', u2: 'Mariana' };
  const pump = { id: 'p1', started_at: '2026-12-26T16:10:00.000Z', total_ml: 75, note: '=1+1, "ok"', logged_by: 'u1', updated_by: 'u2', created_at: 'x' };
  const [head, row] = entriesCsv('pumps', [pump], names).replace('\ufeff', '').trim().split('\r\n');
  assert.equal(head, 'id,started_local,total_ml,note,logged_by,updated_by,started_utc,created_utc');
  assert.equal(row, `p1,2026-12-27 03:10,75,"'=1+1, ""ok""",Ricardo,Mariana,2026-12-26T16:10:00.000Z,x`);
  assert.match(entriesCsv('sleeps', [], names), /^\ufeffid,started_local,ended_local,duration_min,note,logged_by,updated_by,started_utc,ended_utc,created_utc\r\n$/);
  const bottle = (id, at, ml, milk) => ({ id, feed_id: 'F', started_at: at, ended_at: at, kind: 'bottle', volume_ml: ml, milk, note: '', logged_by: 'u1' });
  const feeds = feedsCsv([bottle('a', '2026-12-26T16:10:00.000Z', 60, 'formula'), bottle('b', '2026-12-26T17:00:00.000Z', 60, 'formula')], names, Date.now());
  assert.match(feeds, /^\ufeff?feed_id,started_local,ended_local,duration_min,type,breast_min,left_min,right_min,bottles,breast_milk_ml,formula_ml,parts,/);
  assert.match(feeds, /\r\nF,2026-12-27 03:10,2026-12-27 04:00,50,bottle,,,,2,0,120,2,,Ricardo,/);
});
test('old entries come in with their ids, for one baby, without deleted rows or running timers', () => {
  const row = (id, more) => ({ id, started_at: '2026-12-20T10:00:00.000Z', ended_at: '2026-12-20T10:20:00.000Z', logged_by: 'Mariana', updated_by: 'Ricardo', created_at: 'c', updated_at: 'u', deleted_at: null, note: null, ...more });
  const file = { format: 'baby-tracker-old', tables: {
    feeds: [row('f1', { kind: 'breast', left_sec: 600, right_sec: 600, last_side: 'right', feed_id: 'F' }), row('f2', { ended_at: null, kind: 'breast' }), row('f3', { kind: 'bottle', volume_ml: 60, milk: 'formula', feed_id: null })],
    sleeps: [row('s1', { deleted_at: 'x' })], nappies: [row('n1', { wet: 1, dirty: 0 })], pumps: [row('p1', { total_ml: 80 })], weights: [],
  } };
  const { records, skipped } = fromOldExport(file, 'B', { Mariana: 'u2', Ricardo: 'u1' });
  assert.deepEqual(skipped, { deleted: 1, running: 1 });
  assert.deepEqual(records.map((r) => [r.id, r.kind, r.baby_id]), [['f1', 'feeds', 'B'], ['f3', 'feeds', 'B'], ['n1', 'nappies', 'B'], ['p1', 'pumps', null]]);
  assert.deepEqual([records[0].fields.feed_id, records[1].fields.feed_id, records[0].fields.logged_by, records[0].fields.updated_by, records[0].fields.note], ['F', 'f3', 'u2', 'u1', '']);
  assert.throws(() => fromOldExport({ format: 'other' }, 'B', {}), Problem);
});
