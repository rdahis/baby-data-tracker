import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, fromLocal, setTimeZone } from '../public/time.js';
import { goalsFor } from '../public/goals.js';
import { guide, plan as planFor } from '../public/plan.js';

setTimeZone('Australia/Melbourne');
const G = goalsFor('2026-12-10');
const plan = (data, now) => planFor(data, now, G);

const at = (s) => new Date(fromLocal(s)).toISOString();
const sleep = (from, to) => ({ started_at: at(from), ended_at: to ? at(to) : null });
const entries = (more) => ({ feeds: [], sleeps: [], nappies: [], pumps: [], weights: [], ...more });
const MIN = 60000;

test('age bands: no bedtime before 8 weeks', () => {
  assert.equal(guide(G.ageDays('2026-12-29')).bed, null);
  assert.equal(guide(G.ageDays('2027-02-10')).bed, '21:30'); // 8 weeks
  assert.equal(guide(G.ageDays('2027-03-20')).bed, '20:00'); // 3 months
  assert.equal(guide(-3).bed, null); // not born yet
  // Born 6 weeks early: at 10 weeks old, 4 weeks corrected, still no bedtime.
  const pre = goalsFor('2026-12-10', '2027-01-21');
  assert.equal(planFor(entries(), fromLocal('2027-02-18T10:00'), pre).newborn, true);
  assert.equal(planFor(entries(), fromLocal('2027-02-18T10:00'), G).newborn, false);
});

test('newborn with no history: age defaults, 6 hours ahead, no bedtime', () => {
  const p = plan(entries({ sleeps: [sleep('2026-12-29T08:30', '2026-12-29T10:00')] }), fromLocal('2026-12-29T10:10'));
  assert.equal(p.newborn, true);
  assert.equal(clock(p.nextSleep.at), '10:45');
  assert.ok(p.items.every((x) => x.kind !== 'bedtime' && x.at < fromLocal('2026-12-29T16:10')));
  assert.equal(p.nextFeed, null); // no feeds, so no guess
});

test('own awake times and feed gaps win over the age default, within the age range', () => {
  const sleeps = [], feeds = [];
  for (let h = 0; h < 48; h += 2) { // naps of 50 min with 70 min awake, feeds every 3 hours
    const t = fromLocal('2026-12-27T00:00') + h * 60 * MIN;
    sleeps.push({ started_at: new Date(t).toISOString(), ended_at: new Date(t + 50 * MIN).toISOString() });
  }
  for (let h = 0; h < 48; h += 3) {
    const t = new Date(fromLocal('2026-12-27T00:00') + h * 60 * MIN).toISOString();
    feeds.push({ id: `f${h}`, kind: 'bottle', volume_ml: 90, started_at: t, ended_at: t });
  }
  const now = fromLocal('2026-12-28T23:00'); // last nap ended 22:50, last feed at 21:00
  const p = plan(entries({ sleeps, feeds }), now);
  assert.equal(p.window, 70 * MIN);
  assert.equal(p.gap, 180 * MIN);
  assert.equal(clock(p.nextSleep.at), '00:00');
  assert.equal(clock(p.nextFeed.at), '00:00');
});

test('awake times longer than the age range are capped', () => {
  const sleeps = [];
  for (let i = 0; i < 6; i++) { // 150 min awake, more than the newborn longest of 90
    const t = fromLocal('2026-12-28T06:00') + i * 180 * MIN;
    sleeps.push({ started_at: new Date(t).toISOString(), ended_at: new Date(t + 30 * MIN).toISOString() });
  }
  const p = plan(entries({ sleeps }), fromLocal('2026-12-28T21:35'));
  assert.equal(p.window, 90 * MIN);
});

test('overdue sleep and feed show as due now', () => {
  const now = fromLocal('2026-12-29T12:00');
  const p = plan(entries({ sleeps: [sleep('2026-12-29T09:00', '2026-12-29T10:00')] }), now);
  assert.equal(p.nextSleep.late, true);
  assert.equal(p.nextSleep.at, now);
  assert.equal(clock(p.nextSleep.due), '10:45');
});

test('asleep now: expected wake time comes first', () => {
  const p = plan(entries({ sleeps: [sleep('2026-12-29T10:00', null)] }), fromLocal('2026-12-29T10:20'));
  assert.equal(p.items[0].kind, 'wake');
  assert.equal(clock(p.items[0].at), '11:00');
  assert.equal(clock(p.nextSleep.at), '11:45');
});

test('3 months: naps chained from wake-up to bedtime', () => {
  const p = plan(entries({ sleeps: [sleep('2027-03-19T20:00', '2027-03-20T07:00')] }), fromLocal('2027-03-20T07:10'));
  const naps = p.items.filter((x) => x.kind === 'sleep').map((x) => `${clock(x.at)}-${clock(x.end)}`);
  assert.deepEqual(naps, ['08:30-09:45', '11:15-12:30', '14:00-15:15', '16:45-18:00']);
  assert.equal(clock(p.items.at(-1).at), '19:30');
  assert.equal(p.items.at(-1).kind, 'bedtime');
});

test('3 months: a late nap is cut short so bedtime stays near the usual time', () => {
  const p = plan(entries({ sleeps: [sleep('2027-03-20T15:30', '2027-03-20T16:30')] }), fromLocal('2027-03-20T16:35'));
  // awake 90 min to 18:00, nap cut to 30 min so 90 min awake ends at 20:00
  assert.deepEqual(p.items.map((x) => [x.kind, clock(x.at)]), [['sleep', '18:00'], ['bedtime', '20:00']]);
});

test('3 months: night time has no plan', () => {
  const p = plan(entries({ sleeps: [sleep('2027-03-19T20:00', null)] }), fromLocal('2027-03-20T02:00'));
  assert.equal(p.night, true);
  assert.deepEqual(p.items, []);
});
