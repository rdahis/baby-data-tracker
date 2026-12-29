// A feed is one or more breastfeeds and bottles given close together. Each of them (a "part") stores its feed's id, feed_id.
// No screen code and no server here: the phone decides which feed a new part joins, so this keeps working once entries are encrypted.
import { ms } from './time.js';

// A part that starts at most an hour after the feed's last part ended belongs to that feed.
export const GAP = 60 * 60000;

// Parts with the same feed_id, as feeds, oldest first. A running breastfeed timer counts as lasting until now.
export function groupFeeds(parts, now) {
  const byId = new Map();
  const sorted = [...parts].sort((a, b) => ms(a.started_at) - ms(b.started_at));
  for (const p of sorted) {
    const id = p.feed_id ?? p.id;
    if (!byId.has(id)) {
      byId.set(id, { id, parts: [], start: ms(p.started_at), end: 0, running: false, breasts: 0, bottles: 0, breastSec: 0, bottleMl: 0, breastMilkMl: 0, formulaMl: 0 });
    }
    const f = byId.get(id);
    f.parts.push(p);
    f.end = Math.max(f.end, p.ended_at ? ms(p.ended_at) : now);
    if (!p.ended_at) f.running = true;
    if (p.kind === 'bottle') {
      const ml = p.volume_ml ?? 0;
      f.bottles += 1;
      f.bottleMl += ml;
      if (p.milk === 'formula') f.formulaMl += ml;
      else f.breastMilkMl += ml;
    } else {
      f.breasts += 1;
      f.breastSec += (p.left_sec ?? 0) + (p.right_sec ?? 0);
    }
  }
  const feeds = [...byId.values()].sort((a, b) => a.start - b.start);
  for (const f of feeds) f.type = f.breasts && f.bottles ? 'both' : f.breasts ? 'breast' : 'bottle';
  return feeds;
}

// The rule: which feed a new part from `start` to `end` joins. First the feed before it, if that feed's last part ended
// at most an hour before the part starts. Then the feed after it, if that one starts at most an hour after the part ends.
// null means the part opens a new feed.
export function feedToJoin(feeds, start, end = start) {
  let before = null, after = null;
  for (const f of feeds) {
    if (f.start <= start) { if (!before || f.start > before.start) before = f; }
    else if (!after || f.start < after.start) after = f;
  }
  if (before && start - before.end <= GAP) return before.id;
  if (after && after.start - end <= GAP) return after.id;
  return null;
}

// Time from the start of one feed to the start of the next.
export function feedGaps(feeds) {
  const t = feeds.map((f) => f.start).sort((a, b) => a - b);
  return t.slice(1).map((x, i) => x - t[i]);
}
