// A baby's age, and what to expect at that age. These are general guides, with sources on the /sources page.
// Change them here if your nurse or GP says so.
import { groupFeeds } from './feeds.js';
import { dayKey, ms } from './time.js';

// The same calendar day `n` months after `day` ('2026-11-16' + 3 = '2027-02-16'). A day that does not exist rolls over.
export function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}

// Everything that depends on the birth date ('YYYY-MM-DD', on the family's calendar).
export function goalsFor(birthDay) {
  const months3 = addMonths(birthDay, 3), months6 = addMonths(birthDay, 6);
  const ageDays = (day) => Math.round((Date.parse(day) - Date.parse(birthDay)) / 86400000);

  function monthsAndDays(day) {
    const [y, m, d] = day.split('-').map(Number), [by, bm, bd] = birthDay.split('-').map(Number);
    const months = (y - by) * 12 + m - bm - (d < bd ? 1 : 0);
    return [months, 'month', ageDays(day) - ageDays(addMonths(birthDay, months))];
  }
  function ageText(day) {
    const n = ageDays(day);
    const count = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    if (n < 14) return count(n, 'day');
    const [big, word, rest] = n < 84 ? [Math.floor(n / 7), 'week', n % 7] : monthsAndDays(day);
    return count(big, word) + (rest ? ` ${count(rest, 'day')}` : '');
  }

  // ml per kg per day: 150 from day 5 to 3 months, then 120 to 6 months. No target outside those ages.
  function mlPerKg(day) {
    if (ageDays(day) < 5 || day >= months6) return null;
    return day < months3 ? 150 : 120;
  }
  // Average intake from week 4 to 6 months, whatever the weight. Shown only as a reference.
  const usualMl = (day) => (ageDays(day) >= 28 && day < months6 ? 750 : null);

  const birthWeight = (weights) => weights.find((w) => dayKey(ms(w.started_at)) === birthDay) ?? null;

  // Uses the latest weight known on that day, or the birth weight while the baby is still below it.
  function fluidTarget(day, weights) {
    const perKg = mlPerKg(day);
    const known = weights.filter((w) => dayKey(ms(w.started_at)) <= day).sort((a, b) => ms(b.started_at) - ms(a.started_at));
    if (!perKg || !known.length) return null;
    const birth = birthWeight(known);
    const usesBirth = Boolean(birth && birth.weight_g > known[0].weight_g);
    const grams = usesBirth ? birth.weight_g : known[0].weight_g;
    return { ml: Math.round((perKg * grams) / 1000), perKg, grams, usesBirth };
  }

  // At least 1 on day 1, rising to 5 (heavy, disposable) from day 5. Until solids start, around 6 months.
  function wetMinimum(day) {
    const n = ageDays(day);
    return n < 0 || day >= months6 ? null : Math.min(5, Math.max(1, n));
  }

  return { birthDay, ageDays, ageText, mlPerKg, usualMl, birthWeight, fluidTarget, wetMinimum };
}

// ---- The last 24 hours, because "today so far" always looks low in the morning ----

// A feed with parts on both sides of the 24-hour mark counts once.
export function last24(data, now) {
  const recent = (list) => list.filter((e) => ms(e.started_at) > now - 86400000);
  const parts = recent(data.feeds), feeds = groupFeeds(parts, now);
  return {
    bottleMl: parts.reduce((sum, p) => sum + (p.kind === 'bottle' ? p.volume_ml : 0), 0),
    feeds: feeds.length,
    breastfeeds: feeds.filter((f) => f.breasts).length, // feeds that had any breastfeeding
    wet: recent(data.nappies).filter((n) => n.wet).length,
  };
}

// ---- Weight ----

export const kg = (grams) => (grams % 10 ? (grams / 1000).toFixed(3) : (grams / 1000).toFixed(2)) + ' kg';

// Grams per day since the previous weighing. Weighings less than a day apart are too noisy to compare.
export function gainPerDay(weight, weights) {
  const before = weights.filter((w) => ms(weight.started_at) - ms(w.started_at) >= 86400000)
    .sort((a, b) => ms(b.started_at) - ms(a.started_at))[0];
  if (!before) return null;
  return Math.round((weight.weight_g - before.weight_g) / ((ms(weight.started_at) - ms(before.started_at)) / 86400000));
}
export const gainText = (g) => `${g > 0 ? '+' : g < 0 ? '−' : ''}${Math.abs(g)} g/day`;
