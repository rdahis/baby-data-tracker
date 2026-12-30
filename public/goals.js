// A baby's age, and what to expect at that age. These are general guides, with sources on the /sources page.
// Change them here if your nurse or GP says so.
import { groupFeeds } from './feeds.js';
import { dayKey, ms } from './time.js';

// The same calendar day `n` months after `day` ('2026-11-16' + 3 = '2027-02-16'). A day that does not exist rolls over.
export function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
}

// Babies born more than 3 weeks before their due date (before 37+0 weeks) are preterm. For them, what depends on
// development (the day plan, the 3- and 6-month steps, growth charts) follows their corrected age: the age counted
// from the due date. Correcting stops at 2 years corrected. What depends on days since birth (the wet-nappy ramp
// and the start of the fluid target on day 5) keeps the age from birth.
export const PRETERM_DAYS = 22;
export const CORRECT_UNTIL_DAYS = 730;

// Everything that depends on the birth date ('YYYY-MM-DD', on the family's calendar) and, for preterm babies, the due date.
export function goalsFor(birthDay, dueDay = null) {
  const between = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const early = dueDay ? between(birthDay, dueDay) : 0;
  const preterm = early >= PRETERM_DAYS;
  // The day development is counted from: the due date for preterm babies, otherwise the birth date.
  const startDay = preterm ? dueDay : birthDay;
  const months3 = addMonths(startDay, 3), months6 = addMonths(startDay, 6);
  const ageDays = (day) => between(birthDay, day);
  const correctedDays = (day) => between(startDay, day);
  const correcting = (day) => preterm && correctedDays(day) < CORRECT_UNTIL_DAYS;
  // The age to compare with what babies usually do: corrected while correcting, then the age from birth.
  const devDays = (day) => (correcting(day) ? correctedDays(day) : ageDays(day));
  // Postmenstrual age in days: weeks of pregnancy at birth plus the days since birth, for the preterm growth chart.
  const pmaDays = (day) => 280 + correctedDays(day);

  // Weeks and days of pregnancy, as '34+2 weeks'.
  const weeksText = (days) => `${Math.floor(days / 7)}+${days % 7} weeks`;
  const gestationAtBirth = preterm ? weeksText(280 - early) : null;

  function monthsAndDays(from, day) {
    const [y, m, d] = day.split('-').map(Number), [by, bm, bd] = from.split('-').map(Number);
    const months = (y - by) * 12 + m - bm - (d < bd ? 1 : 0);
    return [months, 'month', between(from, day) - between(from, addMonths(from, months))];
  }
  function ageFrom(from, day) {
    const n = between(from, day);
    const count = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    if (n < 14) return count(n, 'day');
    const [big, word, rest] = n < 84 ? [Math.floor(n / 7), 'week', n % 7] : monthsAndDays(from, day);
    return count(big, word) + (rest ? ` ${count(rest, 'day')}` : '');
  }
  const ageText = (day) => ageFrom(birthDay, day);
  // The corrected age as text, or null when there is nothing to correct. Before the due date it is the
  // weeks of pregnancy the baby would be at ('35+3 weeks'), as neonatal units count it.
  function correctedText(day) {
    if (!correcting(day) || ageDays(day) < 0) return null;
    const n = correctedDays(day);
    return n < 0 ? weeksText(280 + n) : ageFrom(dueDay, day);
  }

  // ml per kg per day: 150 from day 5 to 3 months, then 120 to 6 months. No target outside those ages.
  // Day 5 counts from birth; the months count from the due date for preterm babies.
  function mlPerKg(day) {
    if (ageDays(day) < 5 || day >= months6) return null;
    return day < months3 ? 150 : 120;
  }
  // Average intake from week 4 to 6 months, whatever the weight. Shown only as a reference.
  const usualMl = (day) => (devDays(day) >= 28 && day < months6 ? 750 : null);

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

  return { birthDay, dueDay, preterm, gestationAtBirth, ageDays, devDays, pmaDays, correcting, ageText, correctedText, mlPerKg, usualMl, birthWeight, fluidTarget, wetMinimum };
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
