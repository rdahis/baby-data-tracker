// The checks on what was typed, the timer arithmetic and the CSV files. They used to run on the server; entries are
// now encrypted on the phone, so the phone runs them before sealing. Same limits, same messages.
import { iso, ms, toLocal } from './time.js';
import { groupFeeds } from './feeds.js';

// The screens name kinds after the old tables; sealed records name them by type.
export const TYPES = { feeds: 'feed_part', sleeps: 'sleep', nappies: 'nappy', pumps: 'pump', weights: 'weight' };
export const KIND_OF = Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [t, k]));
// Pumped milk belongs to the family, not to one baby.
export const FAMILY_WIDE = new Set(['pumps']);

export class Problem extends Error {}

// ---- Checking what was typed ----

function time(value, label, now) {
  const t = typeof value === 'string' ? ms(value) : NaN;
  if (Number.isNaN(t)) throw new Problem(`${label} is missing.`);
  if (t > now + 60000) throw new Problem(`${label} is in the future.`);
  return iso(t);
}
function whole(value, label, max) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Problem(`${label} should be a whole number from 0 to ${max}.`);
  return n;
}
function oneOf(value, options, label) {
  if (!options.includes(value)) throw new Problem(`Choose ${label}.`);
  return value;
}
// Which feed a breastfeed or bottle belongs to (see public/feeds.js). 'new' gives it a feed of its own.
// Nothing given: a new entry gets a feed of its own and an edited one keeps its feed.
function feedId(value) {
  if (value === undefined || value === null || value === '') return {};
  if (value === 'new') return { feed_id: crypto.randomUUID() };
  if (typeof value !== 'string' || !/^[0-9a-f-]{1,36}$/i.test(value)) throw new Problem('That feed was not found.');
  return { feed_id: value.toLowerCase() };
}

// Returns the fields to save, or throws a Problem with a message to show.
export function clean(kind, b, now = Date.now()) {
  const started_at = time(b.started_at, 'The start time', now);
  const note = String(b.note ?? '').trim().slice(0, 500);

  if (kind === 'feeds') {
    if (oneOf(b.kind, ['breast', 'bottle'], 'breast or bottle') === 'bottle') {
      const volume_ml = whole(b.volume_ml, 'Amount', 1000);
      if (!volume_ml) throw new Problem('Enter the amount in ml.');
      const milk = oneOf(b.milk, ['breast_milk', 'formula'], 'breast milk or formula');
      return { started_at, ended_at: started_at, kind: 'bottle', left_sec: 0, right_sec: 0, last_side: null, side_started_at: null, volume_ml, milk, note, ...feedId(b.feed_id) };
    }
    const left_sec = whole(b.left_sec, 'Left', 14400) ?? 0;
    const right_sec = whole(b.right_sec, 'Right', 14400) ?? 0;
    if (left_sec + right_sec === 0) throw new Problem('Enter minutes for at least one side.');
    let last_side = left_sec ? 'left' : 'right';
    if (left_sec && right_sec) last_side = oneOf(b.last_side, ['left', 'right'], 'the side the feed finished on');
    const ended_at = time(iso(ms(started_at) + (left_sec + right_sec) * 1000), 'The end time', now);
    return { started_at, ended_at, kind: 'breast', left_sec, right_sec, last_side, side_started_at: null, volume_ml: null, milk: null, note, ...feedId(b.feed_id) };
  }

  if (kind === 'sleeps') {
    const ended_at = b.ended_at ? time(b.ended_at, 'The wake-up time', now) : null;
    if (ended_at && ended_at <= started_at) throw new Problem('The wake-up time should be after falling asleep.');
    if (ended_at && ms(ended_at) - ms(started_at) > 86400000) throw new Problem('That sleep is longer than 24 hours. Check the dates.');
    return { started_at, ended_at, note };
  }

  if (kind === 'nappies') {
    if (!b.wet && !b.dirty) throw new Problem('Choose wet, dirty or both.');
    return { started_at, wet: b.wet ? 1 : 0, dirty: b.dirty ? 1 : 0, note };
  }

  if (kind === 'weights') {
    const weight_g = Math.round(Number(b.kg) * 1000);
    if (!(weight_g >= 1000 && weight_g <= 30000)) throw new Problem('Enter the weight in kg, for example 3.52.');
    return { started_at, weight_g, note };
  }

  if (kind !== 'pumps') throw new Problem('Unknown kind of entry.');
  const total_ml = whole(b.total_ml, 'Amount', 1000);
  // Zero is allowed when typed: a session that gave nothing is still data.
  if (total_ml === null) throw new Problem('Enter the amount in ml.');
  return { started_at, total_ml, note };
}

// The baby's name and birth date, and a parent's name.
export function cleanBaby(b, now = Date.now()) {
  const name = String(b.name ?? '').trim().slice(0, 40);
  if (!name) throw new Problem("Enter the baby's name.");
  const birth_date = String(b.birth_date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth_date) || Number.isNaN(Date.parse(birth_date))) throw new Problem('Enter the birth date.');
  if (Date.parse(birth_date) > now + 86400000) throw new Problem('The birth date is in the future.');
  if (Date.parse(birth_date) < now - 3 * 365 * 86400000) throw new Problem('This app is for babies under 3. Check the year.');
  // Optional. The due date is kept for babies born up to 18 weeks early (22 weeks) or 3 weeks late.
  const due_date = String(b.due_date ?? '') || null;
  if (due_date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due_date) || Number.isNaN(Date.parse(due_date))) throw new Problem('Enter the due date, or leave it empty.');
    const early = (Date.parse(due_date) - Date.parse(birth_date)) / 86400000;
    if (early > 18 * 7) throw new Problem('The due date is more than 18 weeks after the birth date. Check the year.');
    if (early < -21) throw new Problem('The due date is more than 3 weeks before the birth date. Check the dates.');
  }
  const sex = ['female', 'male'].includes(b.sex) ? b.sex : null;
  return { name, birth_date, due_date, sex };
}
export function cleanName(text) {
  const name = String(text ?? '').trim().slice(0, 40);
  if (!name) throw new Problem('Enter your name, as the others in the family will see it.');
  return name;
}

// ---- Timers ----

export function addElapsed(part, now) {
  const sec = Math.max(0, Math.round((now - ms(part.side_started_at)) / 1000));
  return {
    left_sec: part.left_sec + (part.last_side === 'left' ? sec : 0),
    right_sec: part.right_sec + (part.last_side === 'right' ? sec : 0),
  };
}
export const startFeed = (side, feed_id, now) => ({
  started_at: iso(now), ended_at: null, kind: 'breast', left_sec: 0, right_sec: 0, last_side: oneOf(side, ['left', 'right'], 'left or right'),
  side_started_at: iso(now), volume_ml: null, milk: null, note: '', feed_id: feed_id ?? crypto.randomUUID(),
});
export const switchSide = (part, now) => ({ ...addElapsed(part, now), last_side: part.last_side === 'left' ? 'right' : 'left', side_started_at: iso(now) });
export const stopFeed = (part, now) => ({ ...addElapsed(part, now), ended_at: iso(now), side_started_at: null });
export const stopSleep = (sleep, now) => ({ ended_at: iso(Math.max(now, ms(sleep.started_at) + 1000)) });
// A record holds a timer lock while it runs (see crypto.js timerLock).
export const timerKind = (kind, fields) => (fields.ended_at ? null : kind === 'feeds' ? 'feed' : kind === 'sleeps' ? 'sleep' : null);

// ---- CSV files ----

const local = (t) => (t ? toLocal(ms(t)).replace('T', ' ') : '');
const minutes = (sec) => Math.round(sec / 6) / 10;
const CSV = {
  feeds: (r) => ({
    feed_id: r.feed_id, started_local: local(r.started_at), ended_local: local(r.ended_at), kind: r.kind,
    left_min: r.kind === 'breast' ? minutes(r.left_sec) : '', right_min: r.kind === 'breast' ? minutes(r.right_sec) : '',
    last_side: r.last_side, volume_ml: r.volume_ml, milk: r.milk,
  }),
  sleeps: (r) => ({
    started_local: local(r.started_at), ended_local: local(r.ended_at),
    duration_min: r.ended_at ? minutes((ms(r.ended_at) - ms(r.started_at)) / 1000) : '',
  }),
  nappies: (r) => ({ started_local: local(r.started_at), wet: r.wet, dirty: r.dirty }),
  pumps: (r) => ({ started_local: local(r.started_at), total_ml: r.total_ml }),
  weights: (r) => ({ started_local: local(r.started_at), weight_kg: r.weight_g / 1000 }),
};
function csvCell(value) {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running notes as formulas
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export function csvText(header, rows) {
  return '\ufeff' + [header, ...rows].map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
// One row per entry, oldest first. `names` turns user ids into names. For feeds these are the parts (feed_parts.csv).
export function entriesCsv(kind, rows, names) {
  const who = (id) => names[id] ?? '';
  const shape = (r) => ({
    id: r.id, ...CSV[kind](r), note: r.note, logged_by: who(r.logged_by), updated_by: who(r.updated_by),
    started_utc: r.started_at, ...(kind === 'feeds' || kind === 'sleeps' ? { ended_utc: r.ended_at } : {}), created_utc: r.created_at,
  });
  const sorted = [...rows].sort((a, b) => ms(a.started_at) - ms(b.started_at));
  return csvText(Object.keys(shape({ ended_at: null })), sorted.map((r) => Object.values(shape(r))));
}
// One row per feed, adding up its parts.
export function feedsCsv(parts, names, now) {
  const row = (f) => {
    const breasts = f.parts.filter((p) => p.kind === 'breast');
    const sideMin = (side) => (breasts.length ? minutes(breasts.reduce((sum, p) => sum + p[side + '_sec'], 0)) : '');
    const end = f.running ? null : iso(f.end);
    return {
      feed_id: f.id, started_local: local(iso(f.start)), ended_local: local(end), duration_min: end ? minutes((f.end - f.start) / 1000) : '',
      type: f.type, breast_min: breasts.length ? minutes(f.breastSec) : '', left_min: sideMin('left'), right_min: sideMin('right'),
      bottles: f.bottles, breast_milk_ml: f.breastMilkMl, formula_ml: f.formulaMl, parts: f.parts.length,
      note: f.parts.map((p) => p.note).filter(Boolean).join(' / '), logged_by: [...new Set(f.parts.map((p) => names[p.logged_by] ?? ''))].join(' + '),
      started_utc: iso(f.start), ended_utc: end ?? '',
    };
  };
  const example = groupFeeds([{ id: '', started_at: iso(0), ended_at: iso(0), kind: 'bottle', volume_ml: 0 }], 0)[0];
  return csvText(Object.keys(row(example)), groupFeeds(parts, now).map((f) => Object.values(row(f))));
}

// ---- Bringing in entries from the old app (scripts/export-old.mjs) ----

// Turns the old tables into records for one baby. `people` maps the names in the old file to user ids.
// Old ids are kept, so importing the same file twice adds nothing the second time.
// Deleted rows and timers still running in the old app are left out and counted.
export function fromOldExport(file, babyId, people) {
  if (file?.format !== 'baby-tracker-old' || typeof file.tables !== 'object') throw new Problem('This is not a file from scripts/export-old.mjs.');
  const out = [], skipped = { deleted: 0, running: 0 };
  const keep = {
    feeds: ['feed_id', 'started_at', 'ended_at', 'kind', 'left_sec', 'right_sec', 'last_side', 'side_started_at', 'volume_ml', 'milk', 'note'],
    sleeps: ['started_at', 'ended_at', 'note'],
    nappies: ['started_at', 'wet', 'dirty', 'note'],
    pumps: ['started_at', 'total_ml', 'note'],
    weights: ['started_at', 'weight_g', 'note'],
  };
  for (const [kind, columns] of Object.entries(keep)) {
    for (const row of file.tables[kind] ?? []) {
      if (row.deleted_at) { skipped.deleted++; continue; }
      if ((kind === 'feeds' || kind === 'sleeps') && !row.ended_at) { skipped.running++; continue; }
      const fields = Object.fromEntries(columns.map((c) => [c, row[c] ?? (c === 'note' ? '' : null)]));
      if (kind === 'feeds') { fields.feed_id ??= row.id; fields.side_started_at = null; }
      out.push({
        id: row.id, kind, baby_id: FAMILY_WIDE.has(kind) ? null : babyId,
        fields: { ...fields, logged_by: people[row.logged_by] ?? null, updated_by: people[row.updated_by] ?? people[row.logged_by] ?? null, created_at: row.created_at, updated_at: row.updated_at },
      });
    }
  }
  return { records: out, skipped };
}
