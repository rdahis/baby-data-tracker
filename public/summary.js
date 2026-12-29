// Turns raw entries into numbers per day. No screen code here, so it is easy to test.
import { addDays, dayKey, dayStart, ms } from './time.js';
import { groupFeeds } from './feeds.js';

// Overlapping sleeps (both of you logged the same nap) are merged so time is not counted twice.
export function mergeSleeps(sleeps, now) {
  const sorted = sleeps.map((s) => [ms(s.started_at), s.ended_at ? ms(s.ended_at) : now]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function byDay(data, days, now) {
  const rows = {};
  for (const day of days) {
    rows[day] = { day, feeds: 0, breastOnly: 0, bottleOnly: 0, both: 0, breastMilkMl: 0, formulaMl: 0, wet: 0, dirty: 0, nappies: 0, pumps: 0, pumpMl: 0, sleepMs: 0 };
  }
  // data.feeds holds the parts (each breastfeed or bottle). Bottle ml count on the day of each bottle,
  // and feeds on the day they started.
  for (const p of data.feeds) {
    const r = rows[dayKey(ms(p.started_at))];
    if (!r) continue;
    if (p.kind === 'bottle') r[p.milk === 'formula' ? 'formulaMl' : 'breastMilkMl'] += p.volume_ml;
  }
  for (const f of groupFeeds(data.feeds, now)) {
    const r = rows[dayKey(f.start)];
    if (!r) continue;
    r.feeds += 1;
    r[{ breast: 'breastOnly', bottle: 'bottleOnly', both: 'both' }[f.type]] += 1;
  }
  for (const n of data.nappies) {
    const r = rows[dayKey(ms(n.started_at))];
    if (!r) continue;
    r.nappies += 1; r.wet += n.wet; r.dirty += n.dirty;
  }
  for (const p of data.pumps) {
    const r = rows[dayKey(ms(p.started_at))];
    if (!r) continue;
    r.pumps += 1; r.pumpMl += p.total_ml;
  }
  const merged = mergeSleeps(data.sleeps, now);
  for (const day of days) {
    const from = dayStart(day), to = dayStart(addDays(day, 1));
    for (const [a, b] of merged) rows[day].sleepMs += Math.max(0, Math.min(b, to) - Math.max(a, from));
  }
  return days.map((d) => rows[d]);
}

export function median(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
export const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
