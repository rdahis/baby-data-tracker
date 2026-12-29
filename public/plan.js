// The day plan: when the baby will probably feed and sleep next, from their age and their last 3 days. No screen code here.
// Starting values follow Huckleberry's guide (huckleberrycare.com/blog/first-year-of-sleep-expectations and its
// sample schedules), listed on the /sources page. They are guides, not rules: change them here if your nurse or GP says so.
import { groupFeeds } from './feeds.js';
import { median, mergeSleeps } from './summary.js';
import { dayKey, fromLocal, ms, toLocal } from './time.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// window: [shortest, usual, longest] awake time in minutes. nap: usual nap in minutes. bed: usual bedtime.
// Before 8 weeks there is no bedtime and no schedule, only a rough rhythm for the next few hours.
const AGES = [
  { from: 0, window: [30, 45, 90], nap: 60, bed: null }, // the usual 45 is our pick: the guide gives only 30 to 90
  { from: 28, window: [30, 60, 90], nap: 60, bed: null },
  { from: 56, window: [60, 75, 105], nap: 75, bed: '21:30' },
  { from: 91, window: [60, 90, 120], nap: 75, bed: '20:00' },
  { from: 122, window: [90, 105, 150], nap: 60, bed: '19:15' },
  { from: 182, window: [120, 150, 180], nap: 75, bed: '19:15' },
  { from: 274, window: [150, 180, 210], nap: 60, bed: '19:00' },
  { from: 365, window: [180, 210, 240], nap: 60, bed: '19:15' },
];
export const guide = (ageDays) => AGES.findLast((a) => ageDays >= a.from) ?? AGES[0];
export const NEWBORN_HOURS = 6;

// Minutes since midnight on a Melbourne clock, and whether two times of day are within 3 hours of each other.
const minuteOfDay = (t) => { const c = toLocal(t).slice(11); return Number(c.slice(0, 2)) * 60 + Number(c.slice(3)); };
function near(a, b) {
  const d = Math.abs(minuteOfDay(a) - minuteOfDay(b));
  return Math.min(d, 1440 - d) <= 180;
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// The baby's usual value at this time of day: the median of samples within 3 hours of `at`,
// or of all samples when fewer than 3 are that close. null when there are fewer than 3 in all.
function usual(samples, at) {
  const close = samples.filter((s) => near(s.at, at)).map((s) => s.value);
  if (close.length >= 3) return median(close);
  return samples.length >= 3 ? median(samples.map((s) => s.value)) : null;
}

// What the last 3 days say: awake times, naps, gaps between feeds and night-sleep starts, each with the time it began.
export function habits(data, now) {
  const since = now - 3 * DAY;
  const sleeps = mergeSleeps(data.sleeps, now).filter(([a]) => a >= since);
  const windows = [], naps = [], nights = [];
  sleeps.forEach(([a, b], i) => {
    if (i > 0) windows.push({ at: sleeps[i - 1][1], value: a - sleeps[i - 1][1] });
    if (b < now && b - a < 4 * HOUR) naps.push({ at: a, value: b - a }); // long night stretches are not naps
    if (b - a >= 3 * HOUR && minuteOfDay(a) >= 17 * 60) nights.push(minuteOfDay(a));
  });
  const feeds = groupFeeds(data.feeds, now).map((f) => f.start).filter((t) => t >= since);
  const gaps = feeds.slice(1).map((t, i) => ({ at: feeds[i], value: t - feeds[i] }));
  return { windows, naps, gaps, nights };
}

// Everything the Log screen and the day view need. items: [{kind: 'wake' | 'sleep' | 'feed' | 'bedtime', at, due, end?, late}]. at is never before now; due is when it fell due.
// data: the baby's entries (data.feeds holds breastfeeds and bottles); G: goalsFor(birth date, due date) from goals.js.
// The guide follows the corrected age for preterm babies.
export function plan(data, now, G) {
  const today = dayKey(now), age = guide(G.devDays(today)), h = habits(data, now), newborn = !age.bed;
  const [shortest, usualWindow, longest] = age.window.map((m) => m * MIN);

  // A window under 10 minutes is a sleep logged in two parts; one over twice the longest is a sleep nobody logged.
  const windows = h.windows.filter((w) => w.value >= 10 * MIN && w.value <= 2 * longest);
  // A gap over 8 hours is a feed nobody logged.
  const gaps = h.gaps.filter((g) => g.value <= 8 * HOUR);
  const windowAt = (t) => clamp(usual(windows, t) ?? usualWindow, shortest, longest);
  const napAt = (t) => usual(h.naps, t) ?? age.nap * MIN;
  const gapAt = (t) => usual(gaps, t);

  // Bedtime: the baby's own when 2 nights or more show one, kept within an hour of the guide.
  let bed = null;
  if (!newborn) {
    const guideMin = minuteOfDay(fromLocal(`${today}T${age.bed}`));
    const own = h.nights.length >= 2 ? median(h.nights) : guideMin;
    const m = Math.round(clamp(own, guideMin - 60, guideMin + 60));
    bed = fromLocal(`${today}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }

  const asleep = data.sleeps.find((s) => !s.ended_at);
  const ended = data.sleeps.filter((s) => s.ended_at).map((s) => ms(s.ended_at));
  const lastWake = ended.length ? Math.max(...ended) : null;
  const night = !newborn && (minuteOfDay(now) < 5 * 60 || Boolean(asleep && ms(asleep.started_at) >= bed - 90 * MIN));
  const until = newborn ? now + NEWBORN_HOURS * HOUR : bed;
  const items = [];

  // Sleep: start from when he woke (or will wake), then alternate awake time and naps.
  let wakeAt = null, nextSleep = null;
  if (!night && (asleep || lastWake)) {
    let t = lastWake;
    if (asleep) {
      const start = ms(asleep.started_at);
      t = wakeAt = Math.max(now, start + napAt(start));
      items.push({ kind: 'wake', at: t, due: start + napAt(start), late: start + napAt(start) < now });
    }
    for (let i = 0; i < 12; i++) {
      const w = windowAt(t), due = t + w, s = Math.max(due, now);
      if (!newborn && s >= bed - 45 * MIN) { items.push({ kind: 'bedtime', at: s, due, late: due < now }); break; }
      if (newborn && s >= until) break;
      // The last nap is cut short so that the awake time after it still ends at bedtime.
      const n = newborn ? napAt(s) : Math.min(napAt(s), bed - windowAt(s) - s);
      if (n < 20 * MIN) { items.push({ kind: 'bedtime', at: s, due, late: due < now }); break; }
      items.push({ kind: 'sleep', at: s, end: s + n, due, late: due < now });
      t = s + n;
    }
    nextSleep = items.find((x) => x.kind === 'sleep' || x.kind === 'bedtime') ?? null;
  }

  // Feeds: from the last one, at the usual gap for that time of day. An overdue feed is shown as due now.
  let nextFeed = null;
  const feedTimes = groupFeeds(data.feeds, now).map((f) => f.start);
  if (!night && feedTimes.length) {
    let f = Math.max(...feedTimes);
    for (let i = 0; i < 12; i++) {
      const gap = gapAt(f);
      if (gap === null) break;
      const due = f + gap, at = Math.max(due, now);
      if (at >= until) break;
      items.push({ kind: 'feed', at, due, late: due < now });
      f = at;
    }
    nextFeed = items.find((x) => x.kind === 'feed') ?? null;
  }

  // At the same time, the feed comes first: eat, then sleep.
  items.sort((a, b) => a.at - b.at || (a.kind === 'feed' ? -1 : b.kind === 'feed' ? 1 : 0));
  return {
    newborn, night, bed, until, items, wakeAt, nextSleep, nextFeed,
    lastWake: asleep ? null : lastWake,
    window: lastWake ? windowAt(lastWake) : usualWindow,
    gap: feedTimes.length ? gapAt(Math.max(...feedTimes)) : null,
    ownWindows: windows.length >= 3, ownGaps: gaps.length >= 3,
  };
}
