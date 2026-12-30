import { addDays, clock, dayKey, dayStart, deviceTimeZone, duration, fromLocal, iso, ms, setTimeZone, toLocal } from './time.js';
import { attachTips, columns, dots, esc, growthChart, shortDay, dayRows, table, trail } from './charts.js';
import { bins, byDay, mean, median, mergeSleeps } from './summary.js';
import { GAP, feedGaps, feedToJoin, groupFeeds } from './feeds.js';
import { gainPerDay, gainText, goalsFor, kg, last24 } from './goals.js';
import { FAMILY_WIDE, KIND_OF, TYPES, clean, cleanBaby, cleanName, entriesCsv, feedsCsv, fromOldExport, startFeed, stopFeed, stopSleep, switchSide, timerKind } from './rules.js';
import { NEWBORN_HOURS, plan } from './plan.js';
import { CENTILES, MAX_DAYS, PRETERM_CENTILES, PRETERM_FROM_DAYS, PRETERM_TO_DAYS, SEXES, centileText, pretermWeightAt, pretermZ, weightAt, zScore } from './growth.js';
import * as store from './store.js';
import * as cr from './crypto.js';
import qrcode from './vendor/qrcode.js';

const CODE_URL = 'https://github.com/rdahis/baby-data-tracker';
const FEEDBACK = `<p class="today">Found a bug or have a suggestion? Email <a href="mailto:hello@baby-data-tracker.com">hello@baby-data-tracker.com</a> or <a href="${CODE_URL}/issues" target="_blank" rel="noopener">open an issue on GitHub</a>.</p>`;
const TAGLINE = '<p class="tagline">Made with love by sleep deprived parents 🫶</p>';
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main'), sheet = $('#sheet'), toast = $('#toast');
const NAMES = { feeds: 'Feed', sleeps: 'Sleep', nappies: 'Nappy', pumps: 'Pump', weights: 'Weight' };

let tab = 'log';
let me = null;            // the answer from /api/me
let fam = null;           // this family on this phone (see store.js)
let babyId = localStorage.getItem('baby');
let data = null;          // the entries of the baby shown, by kind, newest first
let G = null;             // goals for the baby shown (goals.js)
let historyDays = 7;
let filter = 'all';
let range = 7;
let standard = null;      // the weight chart for a preterm baby: 'preterm', 'who', or null to pick by age
let skew = 0;             // server clock minus phone clock, so timers agree on every phone
const now = () => Date.now() + skew;
let lastChange = 0;       // when this phone last saw a change, for polling faster just after one

// ---- The family's records ----

const all = (type) => [...fam.records.values()].filter((r) => r.type === type && !r.deleted_at);
const familyRecord = () => all('family')[0] ?? null;
const babies = () => fam.babies.map((id) => all('baby').find((b) => b.baby_id === id) ?? { baby_id: id, name: 'Baby', birth_date: dayKey(Date.now()) });
const baby = () => babies().find((b) => b.baby_id === babyId) ?? babies()[0];
const babyName = () => baby()?.name ?? 'Baby';
// '10 weeks' or, for a preterm baby, '10 weeks (4 weeks corrected)'; ageOld puts 'old' after the age from birth.
const corrected = (day) => { const c = G.correctedText(day); return c ? ` (${c} corrected)` : ''; };
const ageLabel = (day) => G.ageText(day) + corrected(day);
const ageOld = (day) => `${G.ageText(day)} old${corrected(day)}`;
const possessive = (name) => `${name}'${name.endsWith('s') ? '' : 's'}`;
// Names come from each person's own sealed record. Until someone has written one, their email stands in.
function names() {
  const out = {};
  for (const m of fam.members) out[m.user_id] = m.email.split('@')[0];
  for (const r of all('member')) out[r.user_id] = r.name;
  return out;
}
const myRole = () => fam.members.find((m) => m.user_id === me.user.id)?.role ?? fam.role;
const mayManage = () => ['owner', 'parent'].includes(myRole());

function buildData() {
  const b = baby();
  babyId = b.baby_id;
  G = goalsFor(b.birth_date, b.due_date);
  setTimeZone(familyRecord()?.timezone ?? deviceTimeZone());
  data = { latest: {} };
  for (const [kind, type] of Object.entries(TYPES)) {
    data[kind] = all(type).filter((r) => FAMILY_WIDE.has(kind) || r.baby_id === babyId).sort((x, y) => ms(y.started_at) - ms(x.started_at));
    data.latest[kind] = data[kind][0] ?? null;
  }
  data.latest.breast = data.feeds.find((p) => p.kind === 'breast') ?? null;
}

// ---- Saving ----

// Saves one record: a new one when `row` is null. `fields` are merged into what the record held.
async function put(type, row, fields, opts = {}) {
  const t = iso(now()), who = me.user.id;
  const merged = row
    ? { ...store.fieldsOf(row), ...fields, updated_by: who, updated_at: t }
    : { ...fields, logged_by: who, updated_by: who, created_at: t, updated_at: t };
  const baby_id = row ? row.baby_id : opts.baby ?? null;
  const k = KIND_OF[type] && timerKind(KIND_OF[type], merged);
  const lock = k ? await cr.timerLock(fam.keys, baby_id, k) : null;
  const deleted = opts.deleted ?? Boolean(row?.deleted_at);
  const { saved } = await store.push(fam, [{ id: row?.id ?? crypto.randomUUID(), type, baby_id, version: row?.version ?? 0, fields: merged, lock, deleted }], { babies: opts.newBaby ? [baby_id] : [] });
  lastChange = Date.now();
  return saved[0];
}
const putEntry = (kind, row, fields, opts = {}) => put(TYPES[kind], row, fields, { baby: FAMILY_WIDE.has(kind) ? null : babyId, ...opts });

async function refresh() {
  let changed = false, serverNow = null;
  try {
    ({ changed, now: serverNow } = await store.pull(fam));
    if (serverNow) skew = ms(serverNow) - Date.now();
    if (changed) lastChange = Date.now();
    if (!fam.members.some((m) => m.user_id === me.user.id)) return boot(); // removed from the family
    $('#offline').hidden = true;
  } catch (e) {
    if (e.status === 404) { await store.forgetFamily(fam.id); return boot(); } // the family was deleted
    $('#offline').innerHTML = e.expired ? 'You were signed out. <button class="link" data-signin>Sign in again</button>' : "Can't reach the app. What you see may be out of date.";
    $('#offline').hidden = false;
  }
  if (changed || tab !== 'settings') render();
}
// Runs a save, redraws, and offers one follow-up button.
async function save(work, message, undo) {
  main.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const row = await work();
    showToast(message, undo && { label: undo.label ?? 'Undo', run: () => undo.run(row) });
  } catch (e) {
    showToast(e.message);
    if (e.status === 409) await refresh();
  }
  main.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  render();
}
const remove = (kind, id) => {
  const row = fam.records.get(id);
  const name = partName(kind, row);
  return save(() => putEntry(kind, row, {}, { deleted: true }), `${name} deleted`, {
    run: (gone) => save(() => putEntry(kind, gone, {}, { deleted: false }), `${name} restored`),
  });
};
const undoNew = (kind) => ({ run: (row) => save(() => putEntry(kind, row, {}, { deleted: true }), 'Undone') });

let toastTimer;
function showToast(message, action) {
  clearTimeout(toastTimer);
  toast.innerHTML = `<span>${esc(message)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  toast.hidden = false;
  if (action) $('button', toast).onclick = () => { toast.hidden = true; action.run(); };
  toastTimer = setTimeout(() => { toast.hidden = true; }, action ? 8000 : 5000);
}

// ---- Describing entries in words ----

const minutes = (sec) => (sec < 30 ? 'under 1m' : `${Math.round(sec / 60)}m`);
function describe(kind, e) {
  if (kind === 'feeds' && e.kind === 'bottle') return [`Bottle, ${e.volume_ml} ml`, e.milk === 'formula' ? 'Formula' : 'Breast milk'];
  if (kind === 'feeds') {
    if (!e.ended_at) return ['Breastfeeding now', `On the ${e.last_side}`];
    const sides = [e.left_sec && `left ${minutes(e.left_sec)}`, e.right_sec && `right ${minutes(e.right_sec)}`].filter(Boolean).join(', ');
    return [`Breast, ${minutes(e.left_sec + e.right_sec)}`, sides && sides[0].toUpperCase() + sides.slice(1)];
  }
  if (kind === 'sleeps') return e.ended_at ? [`Slept ${duration(ms(e.ended_at) - ms(e.started_at))}`, `Until ${clock(ms(e.ended_at))}`] : ['Asleep now', ''];
  if (kind === 'nappies') return [nappy(e), ''];
  if (kind === 'weights') {
    const gain = gainPerDay(e, data.weights);
    return [kg(e.weight_g), gain === null ? '' : `${gainText(gain)} since the weighing before`];
  }
  return [`Pumped ${e.total_ml} ml`, ''];
}
const nappy = (e) => (e.wet && e.dirty ? 'Wet and dirty nappy' : e.wet ? 'Wet nappy' : 'Dirty nappy');
// A feed record is one part of a feed: a breastfeed or a bottle.
const partName = (kind, row) => (kind !== 'feeds' ? NAMES[kind] : row?.kind === 'bottle' ? 'Bottle' : 'Breastfeed');

// ---- Feeds, made of their parts (see public/feeds.js) ----

const allParts = () => data.feeds;
const allFeeds = () => groupFeeds(allParts(), now());
// "Breast 25m + bottle 60 ml"
function feedText(f) {
  const breast = f.running ? 'breastfeeding now' : f.breasts ? `breast ${minutes(f.breastSec)}` : '';
  const bottle = f.bottles ? `${f.bottles > 1 ? 'bottles' : 'bottle'} ${f.bottleMl} ml` : '';
  const text = [breast, bottle].filter(Boolean).join(' + ');
  return text[0].toUpperCase() + text.slice(1);
}
// A time, with the day when it is not the same day as `ref`.
const when = (t, ref) => (dayKey(t) === dayKey(ref) ? clock(t) : `${clock(t)} on ${shortDay(dayKey(t))}`);

// The Feed choice in the form. New entries follow the rule; an edited one stays in its feed until you pick another.
// It offers the nearest feeds before and after, and a feed of its own. `picked` keeps an earlier choice when the time changes.
function feedPick(row, start, picked) {
  const others = groupFeeds(allParts().filter((p) => p.id !== row.id), now());
  const mine = row.id ? others.find((f) => f.id === row.feed_id) : null; // its feed, when other parts share it
  const near = [others.filter((f) => f.start <= start).at(-1), others.find((f) => f.start > start)];
  const feeds = [...new Set([mine, ...near].filter(Boolean))].sort((a, b) => a.start - b.start);
  const own = row.id && !mine ? row.feed_id : 'new';
  const options = feeds.map((f) => [f.id, `With the feed at ${when(f.start, start)}`, feedText(f)]);
  options.push([own, !row.id ? 'A new feed' : mine ? 'A feed of its own' : 'On its own', '']);
  let chosen = row.id ? mine?.id ?? row.feed_id : feedToJoin(others, start) ?? 'new';
  if (options.some(([v]) => v === picked)) chosen = picked;
  return `<fieldset data-group="feed_id" ${options.length < 2 ? 'hidden' : ''}><legend>Feed</legend><div class="pick stack">${options.map(([v, text, small]) =>
    `<label><input type="radio" name="feed_id" value="${esc(v)}" ${v === chosen ? 'checked' : ''}><span>${text}${small ? `<small>${esc(small)}</small>` : ''}</span></label>`).join('')}</div></fieldset>`;
}

// data-since elements are updated every second by tick(), without redrawing the screen
const ago = (t) => `<b data-since="${ms(t)}"></b> ago`;
const running = (t, extra = 0) => `<b data-since="${ms(t) - extra}" data-timer></b>`;
function tick() {
  for (const el of document.querySelectorAll('[data-since]')) {
    const gone = Math.max(0, now() - Number(el.dataset.since));
    if ('timer' in el.dataset) {
      const s = Math.floor(gone / 1000), pad = (n) => String(n).padStart(2, '0');
      el.textContent = `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
    } else el.textContent = gone < 60000 ? 'under 1m' : duration(gone);
  }
}

// Twins and siblings: a row of buttons to choose whose entries are shown and logged.
const babyChips = () => (babies().length < 2 ? '' : `<div class="chips babies">${babies().map((b) =>
  `<button data-baby="${esc(b.baby_id)}" aria-pressed="${b.baby_id === babyId}">${esc(b.name)}</button>`).join('')}</div>`);

// ---- The plan: what is probably next, and the rest of the day ----

const PLAN_LABEL = { wake: 'Wakes up', sleep: 'Sleep', feed: 'Feed', bedtime: 'Bedtime' };
function planCard() {
  const p = plan(data, now(), G);
  const line = (text, small = '') => `<p class="state">${text}${small ? `<small>${small}</small>` : ''}</p>`;
  let html = '';
  if (p.night) {
    html = line('Night time', `The plan starts again in the morning. Bedtime was around ${clock(p.bed)}.`);
  } else {
    const wake = p.items.find((x) => x.kind === 'wake'), next = p.nextSleep, feed = p.nextFeed;
    const awake = `usual awake time ${duration(p.window)}${p.ownWindows ? '' : ' for this age'}`;
    if (wake) html += line(wake.late ? 'May wake any time now' : `Likely to wake around <b>${clock(wake.at)}</b>`, next ? `then ${PLAN_LABEL[next.kind].toLowerCase()} around ${clock(next.at)}` : '');
    else if (!next) html += line('Log a sleep to see when the next one is due');
    else if (next.late) html += line(next.kind === 'bedtime' ? 'Bedtime now' : 'Ready for sleep now', `awake longer than the usual ${duration(p.window)}`);
    else html += line(`${next.kind === 'bedtime' ? 'Bedtime' : 'Next sleep'} around <b>${clock(next.at)}</b>`, awake);
    if (!feed) html += line(p.gap === null ? 'Log a few more feeds to see when the next one is due' : 'No feed due in this plan');
    else html += line(feed.late ? `Feed due since <b>${clock(feed.due)}</b>` : `Next feed around <b>${clock(feed.at)}</b>`, `usual gap ${duration(p.gap)}`);
    const rows = p.items.map((x) => `<li style="--c:var(--${x.kind === 'feed' ? 'feeds' : 'sleeps'})"><time>${x.late ? 'Now' : clock(x.at)}</time><span class="dot"></span>${PLAN_LABEL[x.kind]}${x.kind === 'sleep' ? `, about ${duration(x.end - x.at)}` : ''}</li>`);
    if (rows.length) {
      html += `<details><summary>${p.newborn ? `Rough plan for the next ${NEWBORN_HOURS} hours` : `Plan until bedtime, around ${clock(p.bed)}`}</summary><ol>${rows.join('')}</ol>
        <p class="goal-note">${p.newborn ? 'Newborns keep no schedule: feed whenever the baby is hungry. ' : ''}Times come from the last 3 days and the baby's age, and move as you log. <a href="/sources">Sources</a></p></details>`;
    }
  }
  return `<section class="card plan"><div class="top"><h2>Next up</h2></div>${html}</section>`;
}

// ---- Screen 1: Log ----

function card(kind, state, buttons, link = '', note = '') {
  return `<section class="card" style="--c:var(--${kind})"><div class="top"><h2><span class="dot"></span>${NAMES[kind]}</h2>${link}</div>
    <p class="state">${state}</p>${note ? `<p class="goal-note">${note}</p>` : ''}<div class="row">${buttons}</div></section>`;
}
const big = (action, label, small = '', cls = '') => `<button class="big ${cls}" data-do="${action}">${label}${small ? `<small>${small}</small>` : ''}</button>`;
const link = (action, label) => `<button class="link" data-do="${action}">${label}</button>`;

// Breastfeeds have no ml, so bottles are only compared with the target when there were no breastfeeds.
function fluidNote(recent, today) {
  if (!G.mlPerKg(today)) return '';
  const target = G.fluidTarget(today, data.weights);
  if (!target) return `Add ${esc(possessive(babyName()))} weight to see a fluid target.`;
  const { bottleMl, feeds, breastfeeds } = recent;
  if (!feeds) return `Full-day target ${target.ml} ml`;
  if (!breastfeeds) {
    const gap = bottleMl - target.ml;
    return `Last 24h: ${bottleMl} ml, target ${target.ml} ml (${gap === 0 ? 'on target' : `${Math.abs(gap)} ml ${gap < 0 ? 'under' : 'over'}`})`;
  }
  // breastfeeds counts feeds with any breastfeeding in them
  const breast = `${breastfeeds} ${breastfeeds === 1 ? 'breastfeed' : 'breastfeeds'}`;
  return `Last 24h: ${bottleMl ? `bottles ${bottleMl} ml + ` : ''}${breast} · full-day target ${target.ml} ml`;
}
function wetNote(recent, today) {
  const least = G.wetMinimum(today);
  return least === null ? '' : `Last 24h: ${recent.wet} wet, expect ${least} or more`;
}

function drawLog() {
  const { latest } = data;
  const name = esc(babyName());
  const feed = data.feeds.find((f) => !f.ended_at), nap = data.sleeps.find((s) => !s.ended_at);
  const todayKey = dayKey(now()), recent = last24(data, now()), fluid = fluidNote(recent, todayKey);
  const day = byDay(data, [todayKey], now())[0];
  const today = [`${day.feeds} ${day.feeds === 1 ? 'feed' : 'feeds'}`, `${duration(day.sleepMs)} sleep`, `${day.nappies} ${day.nappies === 1 ? 'nappy' : 'nappies'}`, `${day.pumpMl} ml pumped`];
  const age = G.ageDays(todayKey) < 0 ? `${name} is due on ${shortDay(G.birthDay)}` : `${name} is ${ageOld(todayKey)}`;
  // No plan before the birth date.
  let html = `${babyChips()}<p class="today">${age}<br>Today: ${today.join(' · ')}</p>` + (G.ageDays(todayKey) < 0 ? '' : planCard());

  const feeds = allFeeds(), last = feeds.at(-1);
  if (feed) {
    const other = feed.last_side === 'left' ? 'right' : 'left';
    const before = feed[feed.last_side + '_sec'];
    const mine = feeds.find((f) => f.id === feed.feed_id);
    const partOf = mine && mine.parts.length > 1 ? `<small>Part of the feed that started ${clock(mine.start)}</small>` : '';
    html += card('feeds', `${running(feed.side_started_at, before * 1000)} on the ${feed.last_side}${feed[other + '_sec'] ? `, after ${minutes(feed[other + '_sec'])} on the ${other}` : ''}${partOf}`,
      big('feed-stop', 'Stop', '', 'solid') + big('feed-switch', `Switch to ${other}`), link('feed-discard', 'Discard'), fluid);
  } else {
    const side = latest.breast?.last_side;
    let state = 'No feeds yet';
    if (last) {
      const lastBreast = last.parts.findLast((p) => p.kind === 'breast');
      state = `Started ${ago(iso(last.start))}: ${feedText(last).toLowerCase()}${lastBreast ? `, finished ${lastBreast.last_side}` : ''}`;
      // Still open: what is logged now joins it (the rule in public/feeds.js)
      if (now() - last.end <= GAP) state += `<small>Breastfeeds and bottles before ${clock(last.end + GAP)} join this feed</small>`;
    }
    html += card('feeds', state,
      big('feed-left', 'Left', side === 'right' ? 'next side' : '') + big('feed-right', 'Right', side === 'left' ? 'next side' : '') + big('feed-bottle', 'Bottle'), link('feed-past', 'Add past feed'), fluid);
  }

  if (nap) html += card('sleeps', `Asleep for ${running(nap.started_at)}`, big('sleep-stop', `${name} woke up`, '', 'solid'), link('sleep-edit', 'Edit start time'));
  else html += card('sleeps', latest.sleeps?.ended_at ? `Awake for <b data-since="${ms(latest.sleeps.ended_at)}"></b>` : 'No sleeps yet', big('sleep-start', 'Fell asleep'), link('sleep-past', 'Add past sleep'));

  html += card('nappies', latest.nappies ? `${ago(latest.nappies.started_at)}, ${nappy(latest.nappies).replace(' nappy', '').toLowerCase()}` : 'No nappies yet',
    big('nappy-wet', 'Wet') + big('nappy-dirty', 'Dirty') + big('nappy-both', 'Both'), link('nappy-past', 'Add past nappy'), wetNote(recent, todayKey));
  html += card('pumps', latest.pumps ? `${ago(latest.pumps.started_at)}, ${latest.pumps.total_ml} ml` : 'No pumping yet', big('pump', 'Log pumping'));
  const gain = latest.weights && gainPerDay(latest.weights, data.weights);
  html += card('weights', latest.weights ? `<b>${kg(latest.weights.weight_g)}</b>, ${ago(latest.weights.started_at)}${gain === null ? '' : `, ${gainText(gain)}`}` : 'No weighings yet',
    big('weight', 'Log weight'), G.birthWeight(data.weights) ? '' : link('weight-birth', 'Add birth weight'));
  main.innerHTML = html;
}

function act(action) {
  const feed = data.feeds.find((f) => !f.ended_at), nap = data.sleeps.find((s) => !s.ended_at);
  const nappyNow = (wet, dirty) => save(() => putEntry('nappies', null, clean('nappies', { started_at: iso(now()), wet, dirty }, now())), 'Nappy saved', undoNew('nappies'));
  const start = (side) => {
    const feeds = allFeeds(), join = feeds.find((f) => f.id === feedToJoin(feeds, now()));
    const message = `Timer started on the ${side}${join ? `, in the feed from ${clock(join.start)}` : ''}`;
    return save(() => putEntry('feeds', null, startFeed(side, join?.id, now())), message, undoNew('feeds'));
  };
  const actions = {
    'feed-left': () => start('left'),
    'feed-right': () => start('right'),
    'feed-switch': () => save(() => putEntry('feeds', feed, switchSide(feed, now())), 'Switched sides'),
    'feed-stop': () => save(() => putEntry('feeds', feed, stopFeed(feed, now())), 'Feed saved', { label: 'Edit', run: (row) => openForm('feeds', row) }),
    'feed-discard': () => remove('feeds', feed.id),
    'feed-bottle': () => openForm('feeds', { kind: 'bottle' }),
    'feed-past': () => openForm('feeds', { kind: 'breast' }),
    'sleep-start': () => save(() => putEntry('sleeps', null, { started_at: iso(now()), ended_at: null, note: '' }), 'Sleep started', undoNew('sleeps')),
    'sleep-stop': () => save(() => putEntry('sleeps', nap, stopSleep(nap, now())), 'Sleep saved', { label: 'Edit', run: (row) => openForm('sleeps', row) }),
    'sleep-edit': () => openForm('sleeps', nap),
    'sleep-past': () => openForm('sleeps', {}),
    'nappy-wet': () => nappyNow(1, 0),
    'nappy-dirty': () => nappyNow(0, 1),
    'nappy-both': () => nappyNow(1, 1),
    'nappy-past': () => openForm('nappies', { wet: 1 }),
    pump: () => openForm('pumps', {}),
    weight: () => openForm('weights', {}),
    'weight-birth': () => openForm('weights', { started_at: iso(fromLocal(G.birthDay + 'T12:00')) }),
  };
  actions[action]();
}

// ---- Add / edit form ----

// The optional baby fields, on the sign-up form and in Settings.
const babyExtras = (b) => input('Due date', 'due_date', 'date', b?.due_date ?? '')
  + pick('Sex', 'sex', b?.sex ?? '', [['female', 'Girl'], ['male', 'Boy'], ['', 'Not set']]);
const babyFields = (form) => ({ name: form.elements.name.value, birth_date: form.elements.birth_date.value, due_date: form.elements.due_date.value, sex: form.elements.sex.value });
const input = (label, name, type, value, more = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${more}></label>`;
const number = (label, name, value, step) => `<label>${label}<span class="step"><button type="button" data-step="${-step}" aria-label="${label}: ${step} less">−</button>
  <input name="${name}" type="number" inputmode="numeric" min="0" value="${esc(value)}"><button type="button" data-step="${step}" aria-label="${label}: ${step} more">+</button></span></label>`;
const pick = (label, name, value, options) => `<fieldset data-group="${name}"><legend>${label}</legend><div class="pick">${options.map(([v, text]) =>
  `<label><input type="radio" name="${name}" value="${v}" ${v === value ? 'checked' : ''}><span>${text}</span></label>`).join('')}</div></fieldset>`;

// row has an id when editing; otherwise it only carries defaults
function openForm(kind, row) {
  const startedAt = row.started_at ?? iso(now());
  const start = toLocal(ms(startedAt));
  const end = row.ended_at ? toLocal(ms(row.ended_at)) : '';
  const leftMin = row.left_sec ? Math.round(row.left_sec / 60) : '', rightMin = row.right_sec ? Math.round(row.right_sec / 60) : '';
  const lastBottle = data.feeds.find((f) => f.kind === 'bottle');
  let fields = '';
  if (kind === 'feeds') {
    fields = pick('Type', 'kind', row.kind, [['breast', 'Breast'], ['bottle', 'Bottle']])
      + input('Started', 'started_at', 'datetime-local', start, 'required')
      + `<div data-show="bottle">${number('Amount (ml)', 'volume_ml', row.volume_ml ?? '', 10)}
         ${pick('Milk', 'milk', row.milk ?? lastBottle?.milk ?? 'breast_milk', [['breast_milk', 'Breast milk'], ['formula', 'Formula']])}</div>`
      + `<div data-show="breast"><div class="pair">${number('Left (min)', 'left', leftMin, 5)}${number('Right (min)', 'right', rightMin, 5)}</div>
         ${pick('Finished on', 'last_side', row.last_side ?? 'right', [['left', 'Left'], ['right', 'Right']])}</div>`
      + `<div data-feed>${feedPick(row, ms(startedAt))}</div>`;
  } else if (kind === 'sleeps') {
    fields = input('Fell asleep', 'started_at', 'datetime-local', start, 'required') + input('Woke up (leave empty if still asleep)', 'ended_at', 'datetime-local', end);
  } else if (kind === 'nappies') {
    const value = row.wet && row.dirty ? 'both' : row.dirty ? 'dirty' : 'wet';
    fields = pick('Type', 'nappy', value, [['wet', 'Wet'], ['dirty', 'Dirty'], ['both', 'Both']]) + input('Time', 'started_at', 'datetime-local', start, 'required');
  } else if (kind === 'weights') {
    fields = input('Weight (kg)', 'kg', 'number', row.weight_g ? row.weight_g / 1000 : '', 'inputmode="decimal" step="0.001" min="0" placeholder="for example 3.52"') + input('Time', 'started_at', 'datetime-local', start, 'required');
  } else {
    fields = number('Total amount (ml)', 'total_ml', row.total_ml ?? '', 10) + input('Time', 'started_at', 'datetime-local', start, 'required');
  }
  sheet.innerHTML = `<form novalidate><h2>${row.id ? 'Edit' : 'Add'} ${kind === 'feeds' ? 'breastfeed or bottle' : NAMES[kind].toLowerCase()}</h2>${fields}
    <label>Note (optional)<textarea name="note" rows="1" maxlength="500">${esc(row.note)}</textarea></label>
    <p class="error" role="alert" hidden></p>
    <div class="row" style="--c:var(--ink-2)"><button type="button" class="big" data-close>Cancel</button><button class="big solid">Save</button></div>
    ${row.id ? '<button type="button" class="delete">Delete this entry</button>' : ''}</form>`;

  const form = $('form', sheet);
  const showFields = () => {
    for (const part of form.querySelectorAll('[data-show]')) part.hidden = part.dataset.show !== form.elements.kind.value;
    const side = $('[data-group=last_side]', form);
    if (side) side.hidden = !(Number(form.elements.left.value) && Number(form.elements.right.value));
  };
  showFields();
  let pickedFeed = false;
  form.oninput = (e) => {
    showFields();
    if (e.target.name === 'feed_id') pickedFeed = true;
    // A new time can mean other feeds nearby. A feed you picked stays picked when it is still offered.
    const t = fromLocal(form.elements.started_at.value);
    if (kind === 'feeds' && e.target.name === 'started_at' && !Number.isNaN(t)) {
      $('[data-feed]', form).innerHTML = feedPick(row, t, pickedFeed ? $('[name=feed_id]:checked', form)?.value : undefined);
    }
  };
  form.onclick = (e) => {
    const step = e.target.dataset.step;
    if (step) {
      e.preventDefault();
      const box = $('input', e.target.parentElement);
      box.value = Math.max(0, Number(box.value) + Number(step));
      showFields();
    }
    if ('close' in e.target.dataset) sheet.close();
    if (e.target.classList.contains('delete')) { sheet.close(); remove(kind, row.id); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.elements;
    // Times and minutes that were not touched keep their original seconds.
    const time = (text, before, original) => (!text ? null : text === before && original ? original : iso(fromLocal(text)));
    const body = { note: f.note.value, started_at: time(f.started_at.value, start, startedAt) };
    if (kind === 'feeds') {
      Object.assign(body, { kind: f.kind.value, volume_ml: f.volume_ml.value, milk: f.milk.value, last_side: f.last_side.value, feed_id: $('[name=feed_id]:checked', form)?.value });
      body.left_sec = f.left.value === String(leftMin) ? row.left_sec ?? 0 : Math.round(Number(f.left.value) * 60);
      body.right_sec = f.right.value === String(rightMin) ? row.right_sec ?? 0 : Math.round(Number(f.right.value) * 60);
    } else if (kind === 'sleeps') body.ended_at = time(f.ended_at.value, end, row.ended_at);
    else if (kind === 'nappies') Object.assign(body, { wet: f.nappy.value !== 'dirty', dirty: f.nappy.value !== 'wet' });
    else if (kind === 'weights') body.kg = f.kg.value;
    else Object.assign(body, { total_ml: f.total_ml.value });

    const button = $('.solid', form), error = $('.error', form);
    button.disabled = true;
    error.hidden = true;
    try {
      if (row.id && kind === 'feeds' && !row.ended_at) throw new Error('Stop the timer before editing this feed.');
      const fields = clean(kind, body, now());
      if (kind === 'feeds' && !row.id) fields.feed_id ??= crypto.randomUUID();
      const saved = await putEntry(kind, row.id ? row : null, fields);
      sheet.close();
      const joined = !row.id && kind === 'feeds' && body.feed_id && body.feed_id !== 'new';
      showToast(`${partName(kind, body)} ${joined ? 'added to the feed' : 'saved'}`, row.id ? null : { label: 'Undo', run: () => undoNew(kind).run(saved) });
      render();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  };
  sheet.showModal();
}

// ---- Screen 2: History ----

function dayName(key) {
  const today = dayKey(now());
  if (key === today) return 'Today';
  if (key === addDays(today, -1)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-AU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'));
}
// A feed with more than one part: what it added up to, then each part, which opens its own edit form.
function feedItem(f, who) {
  const parts = f.parts.map((p) => {
    const [what, more] = describe('feeds', p);
    const small = [more, p.note].filter(Boolean).map(esc).join(' · ');
    return `<button class="part" data-kind="feeds" data-id="${esc(p.id)}"><time>${clock(ms(p.started_at))}</time><span>${esc(what)}${small ? `<small>${small}</small>` : ''}</span></button>`;
  }).join('');
  // Who logged it goes on the summary line, so the parts get the full width.
  const by = [...new Set(f.parts.map((p) => who[p.logged_by] ?? ''))].join(' and ');
  return `<div class="item feed" style="--c:var(--feeds)"><time>${clock(f.start)}</time><span class="dot"></span>
    <span class="what">${esc(feedText(f))}<small>${f.running ? 'Still going' : `${duration(f.end - f.start)} in all`} · ${esc(by)}</small>${parts}</span></div>`;
}
function drawHistory() {
  const who = names();
  const kinds = Object.keys(NAMES).filter((k) => filter === 'all' || filter === k);
  const first = addDays(dayKey(now()), 1 - historyDays);
  // Feeds are listed whole, at the time they started. A feed that began just before the first day is still shown.
  const shown = kinds.flatMap((kind) => (kind === 'feeds'
    ? groupFeeds(data.feeds, now()).filter((f) => f.end >= dayStart(first)).map((f) => ({ kind, f, t: f.start }))
    : data[kind].filter((e) => dayKey(ms(e.started_at)) >= first || (kind === 'sleeps' && (!e.ended_at || dayKey(ms(e.ended_at)) >= first)))
      .map((e) => ({ kind, e, t: ms(e.started_at) }))))
    .sort((a, b) => b.t - a.t);
  let html = `${babyChips()}<div class="chips">${[['all', 'All'], ['feeds', 'Feeds'], ['sleeps', 'Sleep'], ['nappies', 'Nappies'], ['pumps', 'Pumping'], ['weights', 'Weight']]
    .map(([v, t]) => `<button data-filter="${v}" aria-pressed="${filter === v}">${t}</button>`).join('')}</div>`;
  let day = null;
  for (const { kind, e: entry, f, t } of shown) {
    const key = dayKey(t);
    if (key !== day) { html += `${day ? '</div>' : ''}<h2 class="day">${dayName(key)}</h2><div class="list">`; day = key; }
    if (f && f.parts.length > 1) { html += feedItem(f, who); continue; }
    const e = f ? f.parts[0] : entry;
    const [what, more] = describe(kind, e);
    const small = [more, e.note].filter(Boolean).map(esc).join(' · ');
    html += `<button class="item" data-kind="${kind}" data-id="${esc(e.id)}" style="--c:var(--${kind})"><time>${clock(ms(e.started_at))}</time><span class="dot"></span>
      <span class="what">${esc(what)}${small ? `<small>${small}</small>` : ''}</span><span class="by">${esc(who[e.logged_by] ?? '')}</span></button>`;
  }
  html += day ? '</div>' : `<p class="empty">Nothing logged in the last ${historyDays} days.</p>`;
  html += '<button class="link" data-more>Show an earlier week</button>';
  main.innerHTML = html;
}

// ---- Screen 3: Trends ----

const DOWNLOADS = [['feeds', 'Feeds'], ['feed_parts', 'Breastfeeds and bottles'], ['sleeps', 'Sleep'], ['nappies', 'Nappies'], ['pumps', 'Pumping'], ['weights', 'Weight']];
const downloadButtons = () => `<div class="downloads">${DOWNLOADS.map(([k, t]) => `<button data-csv="${k}">${t} (CSV)</button>`).join('')}</div>`;

function drawTrends() {
  const name = esc(babyName());
  const today = dayKey(now());
  const days = Array.from({ length: range }, (_, i) => addDays(today, i - range + 1));
  const rows = byDay(data, days, now());
  // Averages use complete days only: not today, and not the first day with data for that chart.
  const complete = (has) => {
    const first = rows.findIndex(has);
    return first < 0 ? [] : rows.slice(first === 0 ? 0 : first + 1, -1);
  };
  const average = (has, value) => mean(complete(has).map(value));
  const tile = (label, value) => `<div><b>${value ?? '–'}</b>${label}</div>`;
  const round = (v) => (v === null ? null : Math.round(v * 10) / 10);
  const section = (kind, title, body) => `<section class="card" style="--c:var(--${kind})"><h2><span class="dot"></span>${title}</h2>${body}</section>`;
  const nothing = (text) => `<p class="empty">${text}</p>`;
  const inRange = (list) => list.filter((e) => dayKey(ms(e.started_at)) >= days[0]);
  const newest = [...rows].reverse();
  // A histogram: how many sessions fell in each bin, stacked by series. Empty bins past the last full one are left off.
  const histogram = ({ title, series, unit, width, cap, label, tipLabel }) => {
    const counted = series.map((x) => ({ ...x, values: bins(x.values, width, cap).map((b) => b.count) }));
    let n = counted[0].values.length;
    while (n > 1 && counted.every((x) => !x.values[n - 1])) n -= 1;
    const keys = bins([], width, cap).slice(0, n);
    return columns({ title, unit, days: keys.map((_, i) => i), series: counted.map((x) => ({ ...x, values: x.values.slice(0, n) })),
      label: (i) => label(keys[i]), tipLabel: (i) => tipLabel(keys[i]), note: 'Each column counts the sessions in that range.' });
  };

  let html = `${babyChips()}<div class="chips">${[7, 14, 30].map((n) => `<button data-range="${n}" aria-pressed="${range === n}">${n} days</button>`).join('')}</div>`;

  // Day view: what happened each day, and today's plan in dashed outlines.
  const p = G.ageDays(today) < 0 ? { items: [] } : plan(data, now(), G), tomorrow = dayStart(addDays(today, 1));
  const planned = p.items.flatMap((x) => {
    if (x.kind === 'wake') return [{ start: now(), end: x.at, tip: `Likely to wake around ${clock(x.at)}` }];
    if (x.kind === 'sleep') return [{ start: x.at, end: x.end, tip: `Planned sleep\n${clock(x.at)} to ${clock(x.end)}` }];
    if (x.kind === 'bedtime') return [{ start: x.at, end: tomorrow, tip: `Bedtime around ${clock(x.at)}` }];
    return [];
  });
  html += `<section class="card"><h2>Day view</h2>${dayRows({
    title: 'Each day, midnight to midnight', days, now: now(),
    sleeps: data.sleeps.map((s) => ({ start: ms(s.started_at), end: s.ended_at ? ms(s.ended_at) : null })),
    feeds: groupFeeds(data.feeds, now()).map((f) => ({ time: f.start, tip: `${clock(f.start)} ${feedText(f)}` })),
    nappies: data.nappies.map((n) => ({ time: ms(n.started_at), tip: `${clock(ms(n.started_at))} ${nappy(n)}` })),
    planned, plannedFeeds: p.items.filter((x) => x.kind === 'feed').map((x) => ({ time: x.at, tip: `Feed around ${clock(x.at)}` })),
    legendItems: [['l-sleep', 'Asleep'], ['l-feed', 'Feed'], ['l-nappy', 'Nappy'], ['l-planned', 'Planned sleep']],
  })}</section>`;

  const pumps = inRange(data.pumps), pumped = (r) => r.pumps > 0;
  const pumpAverage = average(pumped, (r) => r.pumpMl);
  html += section('pumps', 'Pumping', !pumps.length ? nothing('No pumping logged in this period.') :
    `<div class="tiles">${tile('average per session', Math.round(mean(pumps.map((p) => p.total_ml))) + ' ml')}${tile('average per full day', pumpAverage === null ? null : Math.round(pumpAverage) + ' ml')}</div>`
    + columns({ title: 'Total per day (ml)', days, unit: ' ml', series: [{ name: 'Pumped', color: 'var(--orange)', values: rows.map((r) => r.pumpMl) }] })
    + dots({ title: 'Each session by time of day (ml)', color: 'var(--orange)', unit: ' ml', points: pumps.map((p) => {
      const t = toLocal(ms(p.started_at));
      return { hour: Number(t.slice(11, 13)) + Number(t.slice(14)) / 60, value: p.total_ml, label: `${shortDay(t.slice(0, 10))}, ${t.slice(11)}` };
    }) })
    + table(['Day', 'Sessions', 'Total ml'], newest.map((r) => [shortDay(r.day), r.pumps, r.pumpMl])));

  const slept = (r) => r.sleepMs > 0, finished = inRange(data.sleeps).filter((s) => s.ended_at);
  const longest = finished.length ? Math.max(...finished.map((s) => ms(s.ended_at) - ms(s.started_at))) : null;
  const sleepAverage = average(slept, (r) => r.sleepMs);
  // Naps: sleeps that started between 07:00 and 19:00, with sleeps logged twice merged into one.
  const hourOf = (t) => Number(toLocal(t).slice(11, 13));
  const naps = mergeSleeps(finished, now()).filter(([a]) => hourOf(a) >= 7 && hourOf(a) < 19).map(([a, b]) => (b - a) / 60000);
  const hm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
  html += section('sleeps', 'Sleep', !rows.some(slept) ? nothing('No sleep logged in this period.') :
    `<div class="tiles">${tile('average per full day', sleepAverage === null ? null : duration(sleepAverage))}${tile('longest stretch', longest === null ? null : duration(longest))}${naps.length ? tile('typical nap', duration(median(naps) * 60000)) : ''}</div>`
    + (naps.length ? histogram({ title: 'Length of each nap (hours:minutes)', unit: naps.length === 1 ? ' nap' : ' naps', width: 15, cap: 180,
      series: [{ name: 'Naps', color: 'var(--sleeps)', values: naps }],
      label: (b) => (b.to === null ? `${hm(b.from)}+` : hm(b.from)), tipLabel: (b) => (b.to === null ? `${hm(b.from)} or longer` : `${hm(b.from)} to ${hm(b.to)}`) })
      + '<p class="today">Naps are sleeps that started between 07:00 and 19:00.</p>' : '')
    + table(['Day', 'Total sleep'], newest.map((r) => [shortDay(r.day), duration(r.sleepMs)])));

  const target = G.fluidTarget(today, data.weights), targets = days.map((d) => G.fluidTarget(d, data.weights)?.ml ?? null);
  const targetNote = !G.mlPerKg(today) ? '' : !target ? `Add ${esc(possessive(babyName()))} weight on the Log screen to see a fluid target.` :
    `Target today: ${target.perKg} ml × ${kg(target.grams)}${target.usesBirth ? ` (birth weight, until ${name} is back above it)` : ''} = ${target.ml} ml. Breastfeeds are not in the ml, so on days with breastfeeds ${name} drank more than the bars show.${G.preterm ? ` This guide was written for babies born at term. ${name} was born early, so follow your hospital's or nurse's plan where it differs.` : ''} <a href="/sources">Where these numbers come from</a>`;
  // Feeds count on the day they started, so one that began before the period is left out.
  const feeds = groupFeeds(data.feeds, now()).filter((f) => dayKey(f.start) >= days[0]), fed = (r) => r.feeds > 0, gap = median(feedGaps(feeds));
  // Bins of 10, 20, 30 or 50 ml, whichever is the smallest that fits the biggest bottle in about 12 columns.
  const bottles = inRange(data.feeds).filter((p) => p.kind === 'bottle');
  const biggest = Math.max(0, ...bottles.map((b) => b.volume_ml));
  const bottleWidth = [10, 20, 30, 50].find((w) => biggest < w * 12) ?? 50;
  html += section('feeds', 'Feeds', !feeds.length ? nothing('No feeds logged in this period.') :
    `<div class="tiles">${tile('average per full day', round(average(fed, (r) => r.feeds)))}${tile('typical gap, start to start', gap === null ? null : duration(gap))}</div>`
    + columns({ title: 'Feeds per day', days, series: [{ name: 'Breast only', color: 'var(--blue)', values: rows.map((r) => r.breastOnly) },
      { name: 'Breast and bottle', color: 'var(--violet)', values: rows.map((r) => r.both) }, { name: 'Bottle only', color: 'var(--orange)', values: rows.map((r) => r.bottleOnly) }] })
    + (rows.some((r) => r.breastMilkMl + r.formulaMl) ? columns({ title: 'Bottle milk per day (ml)', days, unit: ' ml', series: [{ name: 'Breast milk', color: 'var(--blue)', values: rows.map((r) => r.breastMilkMl) }, { name: 'Formula', color: 'var(--orange)', values: rows.map((r) => r.formulaMl) }],
      lines: [{ name: 'Target', values: targets }, { name: 'Usual from week 4', values: days.map(G.usualMl), faint: true }] }) : '')
    + (targetNote ? `<p class="today">${targetNote}</p>` : '')
    + (bottles.length ? histogram({ title: 'Size of each bottle (ml)', unit: '', width: bottleWidth, cap: bottleWidth * 12,
      series: [{ name: 'Breast milk', color: 'var(--blue)', values: bottles.filter((b) => b.milk !== 'formula').map((b) => b.volume_ml) },
        { name: 'Formula', color: 'var(--orange)', values: bottles.filter((b) => b.milk === 'formula').map((b) => b.volume_ml) }],
      label: (b) => (b.to === null ? `${b.from}+` : String(b.from)), tipLabel: (b) => (b.to === null ? `${b.from} ml or more` : `${b.from} to ${b.to - 1} ml`) }) : '')
    + table(['Day', 'Feeds', 'Breast only', 'Breast + bottle', 'Bottle only', 'Breast milk ml', 'Formula ml', 'Target ml'],
      newest.map((r) => [shortDay(r.day), r.feeds, r.breastOnly, r.both, r.bottleOnly, r.breastMilkMl, r.formulaMl, G.fluidTarget(r.day, data.weights)?.ml ?? '–'])));

  const changed = (r) => r.nappies > 0;
  html += section('nappies', 'Nappies', !rows.some(changed) ? nothing('No nappies logged in this period.') :
    `<div class="tiles">${tile('wet per full day', round(average(changed, (r) => r.wet)))}${tile('dirty per full day', round(average(changed, (r) => r.dirty)))}</div>`
    + columns({ title: 'Wet and dirty per day', days, stacked: false, series: [{ name: 'Wet', color: 'var(--blue)', values: rows.map((r) => r.wet) }, { name: 'Dirty', color: 'var(--orange)', values: rows.map((r) => r.dirty) }],
      lines: [{ name: 'Fewest wet to expect', values: days.map(G.wetMinimum) }] })
    + '<p class="today">A nappy that was both counts once in each. If wet nappies stay below the line, check with your nurse or GP. <a href="/sources">Sources</a></p>'
    + table(['Day', 'Nappies', 'Wet', 'Dirty'], newest.map((r) => [shortDay(r.day), r.nappies, r.wet, r.dirty])));

  const weights = [...data.weights].sort((a, b) => ms(a.started_at) - ms(b.started_at)), newestWeight = weights.at(-1), born = G.birthWeight(weights);
  const gain = newestWeight ? gainPerDay(newestWeight, weights) : null;
  // WHO curves need the sex, and start at term: the due date for preterm babies.
  const sex = SEXES[baby().sex] ? baby().sex : null;
  const whoDays = (w) => G.devDays(dayKey(ms(w.started_at)));
  const whoZ = (w) => (sex ? zScore(sex, whoDays(w), w.weight_g / 1000) : null);
  // Preterm babies also have the INTERGROWTH-21st preterm curves, by postmenstrual age, from 27 to 64 weeks.
  const pmaDays = (w) => G.pmaDays(dayKey(ms(w.started_at)));
  const pretermZw = (w) => (sex && G.preterm ? pretermZ(sex, pmaDays(w), w.weight_g / 1000) : null);
  const weeksText = (d) => `${Math.floor(d / 7)}+${d % 7} weeks`;
  const pretermChart = (list) => {
    const onChart = list.filter((w) => pretermZw(w) !== null);
    if (!onChart.length) return `<p class="today">The preterm curves cover 27 to 64 weeks of postmenstrual age (weeks of pregnancy at birth plus weeks since birth). ${esc(babyName())} is past them, so use the WHO chart.</p>`;
    const first = Math.min(...onChart.map(pmaDays)), last = Math.max(...onChart.map(pmaDays));
    const from = Math.max(PRETERM_FROM_DAYS, Math.floor(first / 7) * 7);
    const upTo = Math.min(PRETERM_TO_DAYS, Math.max(from + 56, Math.ceil(last / 7) * 7 + 28));
    const gap = upTo - from > 16 * 7 ? 4 : 2, ticks = [];
    for (let d = from; d <= upTo; d += gap * 7) ticks.push([d, `${d / 7}w`]);
    return growthChart({
      title: `Weight for postmenstrual age (kg), INTERGROWTH-21st curves for preterm ${SEXES[sex].toLowerCase()}s`, color: 'var(--weights)', from, upTo, ticks,
      curves: PRETERM_CENTILES.map(([c, z]) => ({ name: `${c}${c === 3 ? 'rd' : 'th'}`, bold: c === 50, points: Array.from({ length: 41 }, (_, i) => [from + (upTo - from) * i / 40, pretermWeightAt(sex, from + (upTo - from) * i / 40, z)]) })),
      points: onChart.map((w) => {
        const day = dayKey(ms(w.started_at));
        return { days: pmaDays(w), value: w.weight_g / 1000, label: `${shortDay(day)}, ${weeksText(pmaDays(w))} postmenstrual\n${kg(w.weight_g)}, ${centileText(pretermZw(w))}` };
      }),
    }) + `<p class="today">For babies born before 37 weeks. Postmenstrual age is the weeks of pregnancy at birth plus the weeks since birth: ${esc(babyName())} was born at ${G.gestationAtBirth}. The lines show the weights of 3, 10, 50, 90 and 97 in 100 healthy preterm babies at each age.${onChart.length < list.length ? ' Weighings before 27 weeks or after 64 weeks are not on this chart.' : ''} At 64 weeks (about 6 months corrected) these curves meet the WHO's. <a href="/sources">Sources</a></p>`;
  };
  // A preterm baby sees the preterm chart until 64 weeks, then the WHO chart, unless a parent picked one.
  const shownStandard = !sex || !G.preterm ? 'who' : standard ?? (G.pmaDays(today) <= PRETERM_TO_DAYS ? 'preterm' : 'who');
  const standardChips = !sex || !G.preterm ? '' : `<div class="chips">${[['preterm', 'Preterm curves'], ['who', 'WHO curves']]
    .map(([k, t]) => `<button data-standard="${k}" aria-pressed="${shownStandard === k}">${t}</button>`).join('')}</div>`;
  const weightChart = (list) => {
    if (shownStandard === 'preterm') return pretermChart(list);
    const onChart = list.filter((w) => whoZ(w) !== null);
    const plain = trail({ title: 'All weighings (kg)', color: 'var(--weights)', unit: ' kg', points: list.map((w) => {
      const day = dayKey(ms(w.started_at));
      return { time: ms(w.started_at), value: w.weight_g / 1000, label: `${shortDay(day)}, ${ageOld(day)}` };
    }) });
    if (!sex) return plain + `<p class="today">Add ${esc(possessive(babyName()))} sex in Settings to compare with the WHO growth curves.</p>`;
    if (!onChart.length) return plain + `<p class="today">The WHO growth curves start at the due date${G.preterm ? `, ${shortDay(G.dueDay)}` : ''}, and go to 2 years${G.preterm ? ' corrected' : ''}.</p>`;
    const last = Math.max(...onChart.map(whoDays));
    const upTo = Math.min(MAX_DAYS, Math.max(56, Math.ceil(last * 1.25)));
    return growthChart({
      title: `Weight for ${G.correcting(today) ? 'corrected ' : ''}age (kg), WHO curves for ${SEXES[sex].toLowerCase()}s`, color: 'var(--weights)', upTo,
      curves: CENTILES.map(([c, z]) => ({ name: `${c}${c === 3 ? 'rd' : 'th'}`, bold: c === 50, points: Array.from({ length: 41 }, (_, i) => [upTo * i / 40, weightAt(sex, upTo * i / 40, z)]) })),
      points: onChart.map((w) => {
        const day = dayKey(ms(w.started_at));
        return { days: whoDays(w), value: w.weight_g / 1000, label: `${shortDay(day)}, ${ageOld(day)}\n${kg(w.weight_g)}, ${centileText(whoZ(w))}` };
      }),
    }) + `<p class="today">The lines show the weights of 3, 15, 50, 85 and 97 in 100 healthy breastfed babies at each age.${G.preterm ? ` Age is counted from the due date, as for any baby born early.${onChart.length < list.length ? ' Weighings before the due date are not on the chart.' : ''}` : ''} A single weighing matters less than the direction over several. <a href="/sources">Sources</a></p>`;
  };
  html += section('weights', 'Weight', !weights.length ? nothing('No weighings yet.') :
    `<div class="tiles">${tile('latest', kg(newestWeight.weight_g))}${tile('since the weighing before', gain === null ? null : gainText(gain))}${born && born !== newestWeight ? tile('since birth', `${newestWeight.weight_g < born.weight_g ? '−' : '+'}${Math.abs(newestWeight.weight_g - born.weight_g)} g`) : ''}</div>`
    + standardChips + weightChart(weights)
    + table(['Day', 'Age', 'Weight', 'Change', ...(sex ? ['WHO'] : []), ...(sex && G.preterm ? ['Preterm'] : [])], [...weights].reverse().map((w) => {
      const day = dayKey(ms(w.started_at)), change = gainPerDay(w, weights), z = whoZ(w), zp = pretermZw(w);
      const c = (v) => (v === null ? '–' : centileText(v).replace(' centile', ''));
      return [shortDay(day), ageLabel(day), kg(w.weight_g), change === null ? '–' : gainText(change), ...(sex ? [c(z)] : []), ...(sex && G.preterm ? [c(zp)] : [])];
    })));

  html += `<section class="card"><h2>Download all data</h2>${downloadButtons()}</section>`;
  main.innerHTML = html;
  attachTips(main);
}

// ---- Files: CSV, the full JSON export, and importing ----

function download(name, text, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const fileName = (what, ext) => `${babyName().replace(/[^\w-]+/g, '-').toLowerCase()}-${what}-${dayKey(now())}.${ext}`;
function downloadCsv(what) {
  const who = names();
  if (what === 'feeds') return download(fileName('feeds', 'csv'), feedsCsv(data.feeds, who, now()));
  const kind = what === 'feed_parts' ? 'feeds' : what;
  download(fileName(what, 'csv'), entriesCsv(kind, data[kind], who));
}
// Everything this family has, readable without the app. It can be imported again.
function downloadJson() {
  const records = [...fam.records.values()].filter((r) => !r.deleted_at && KIND_OF[r.type]).map((r) => ({ id: r.id, type: r.type, baby_id: r.baby_id, ...store.fieldsOf(r) }));
  const out = {
    format: 'baby-data-tracker', version: 1, exported_at: iso(now()), timezone: familyRecord()?.timezone,
    babies: babies().map((b) => ({ id: b.baby_id, name: b.name, birth_date: b.birth_date, due_date: b.due_date ?? null, sex: b.sex ?? null })),
    people: Object.entries(names()).map(([user_id, name]) => ({ user_id, name })), records,
  };
  download(`baby-data-tracker-${dayKey(now())}.json`, JSON.stringify(out, null, 1), 'application/json');
}

// Old app: the export from scripts/export-old.mjs. This app: its own JSON export. Uploads in batches of 100.
async function importFile(file) {
  let json;
  try { json = JSON.parse(await file.text()); } catch { return showToast('That file is not JSON.'); }
  const people = Object.entries(names());
  const peopleSelect = (label, field) => `<label>${esc(label)}<select name="${esc(field)}">${people.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('')}<option value="">Nobody</option></select></label>`;
  let oldNames = [];
  if (json.format === 'baby-tracker-old') {
    oldNames = [...new Set(Object.values(json.tables ?? {}).flat().flatMap((r) => [r.logged_by, r.updated_by]).filter(Boolean))];
  } else if (json.format !== 'baby-data-tracker') return showToast('This file is not an export from this app or the old one.');
  const counts = json.format === 'baby-tracker-old'
    ? Object.entries(json.tables ?? {}).map(([k, rows]) => `${rows.length} ${k}`).join(', ')
    : `${json.records?.length ?? 0} entries`;
  sheet.innerHTML = `<form><h2>Import entries</h2><p class="today">The file has ${esc(counts)}. Entries already here are skipped, so importing twice adds nothing.</p>
    <label>Whose entries are these?<select name="baby">${babies().map((b) => `<option value="${esc(b.baby_id)}" ${b.baby_id === babyId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
    ${oldNames.map((n) => peopleSelect(`Who is "${n}" in the old app?`, 'person:' + n)).join('')}
    <p class="error" role="alert" hidden></p>
    <div class="row" style="--c:var(--ink-2)"><button type="button" class="big" data-close>Cancel</button><button class="big solid">Import</button></div></form>`;
  const form = $('form', sheet);
  // Guess the old names from the new ones.
  for (const n of oldNames) {
    const match = people.find(([, name]) => name.toLowerCase() === n.toLowerCase());
    if (match) form.elements['person:' + n].value = match[0];
  }
  form.onclick = (e) => { if ('close' in e.target.dataset) sheet.close(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const target = form.elements.baby.value, error = $('.error', form), button = $('.solid', form);
    button.disabled = true;
    try {
      let records, skipped = { deleted: 0, running: 0 };
      if (json.format === 'baby-tracker-old') {
        const map = Object.fromEntries(oldNames.map((n) => [n, form.elements['person:' + n].value || null]));
        ({ records, skipped } = fromOldExport(json, target, map));
      } else {
        records = (json.records ?? []).filter((r) => KIND_OF[r.type] && /^[0-9a-f-]{36}$/.test(r.id)).map((r) => {
          const kind = KIND_OF[r.type], { id, type, baby_id, ...fields } = r;
          return { id, kind, baby_id: FAMILY_WIDE.has(kind) ? null : fam.babies.includes(baby_id) ? baby_id : target, fields };
        });
      }
      let added = 0, already = 0;
      for (let i = 0; i < records.length; i += 100) {
        button.textContent = `Importing ${Math.min(i + 100, records.length)} of ${records.length}…`;
        const batch = records.slice(i, i + 100).map((r) => ({ id: r.id, type: TYPES[r.kind], baby_id: r.baby_id, version: 0, fields: r.fields, lock: null }));
        const out = await store.push(fam, batch);
        added += out.saved.length;
        already += out.conflicts.length;
      }
      sheet.close();
      lastChange = Date.now();
      const byKind = Object.keys(TYPES).map((k) => `${records.filter((r) => r.kind === k).length} ${k}`).join(', ');
      showToast(`Imported ${added} (${byKind}). ${already} were already here.${skipped.deleted + skipped.running ? ` Left out ${skipped.deleted} deleted and ${skipped.running} running timers.` : ''}`);
      render();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Import';
    }
  };
  sheet.showModal();
}

// ---- Invite links and QR codes ----

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true, alt: 'QR code of the link' });
}
// kind 'join' adds a person; kind 'device' gives the key to another phone of someone already in the family.
async function makeLink(kind, role) {
  const secret = cr.newInviteSecret();
  const out = await store.api('POST', 'invites', {
    family: fam.id, kind, role, id_hash: await cr.inviteId(secret), sealed_key: await cr.wrapForInvite(secret, fam.id, fam.keys.raw, fam.keys.keyId),
  });
  return { url: `${location.origin}/join#${secret}`, expires: out.expires_at };
}
function showLink(title, text, url) {
  sheet.innerHTML = `<form><h2>${esc(title)}</h2><p class="today">${esc(text)}</p>
    <div class="qr">${qrSvg(url)}</div>
    <label>The link<input readonly value="${esc(url)}"></label>
    <div class="row" style="--c:var(--blue)">${navigator.share ? '<button type="button" class="big" data-share>Share</button>' : ''}<button type="button" class="big" data-copy>Copy</button><button type="button" class="big solid" data-close>Done</button></div></form>`;
  const form = $('form', sheet);
  form.onclick = async (e) => {
    if ('close' in e.target.dataset) sheet.close();
    if ('copy' in e.target.dataset) { await navigator.clipboard.writeText(url).catch(() => {}); e.target.textContent = 'Copied'; }
    if ('share' in e.target.dataset) navigator.share({ title: 'Baby Data Tracker', text, url }).catch(() => {});
  };
  form.onsubmit = (e) => e.preventDefault();
  if (!sheet.open) sheet.showModal();
}
async function inviteSomeone(role) {
  const { url } = await makeLink('join', role);
  showLink(role === 'carer' ? 'Invite a carer' : 'Invite the other parent',
    `Send this link to one person only. It works once, for 48 hours. ${role === 'carer' ? 'A carer can log and read entries, but cannot invite or remove people.' : ''}`, url);
}
async function addPhone() {
  const { url } = await makeLink('device');
  showLink('Add a phone', 'On the new phone, scan this code with the camera, or open the link there. Sign in with the same Google account. It works once, for 1 hour.', url);
}

// ---- Screen 4: Settings ----

function drawSettings() {
  const who = names(), role = myRole(), fr = familyRecord();
  const zones = Intl.supportedValuesOf?.('timeZone') ?? [fr?.timezone ?? deviceTimeZone()];
  const sectionStart = (title) => `<section class="card settings"><h2>${title}</h2>`;
  let html = '';
  if (me.families.length > 1) {
    html += `${sectionStart('Family')}<label>Show the family<select data-family>${me.families.map((f, i) => `<option value="${esc(f.id)}" ${f.id === fam.id ? 'selected' : ''}>Family ${i + 1}${f.id === fam.id ? ` (${esc(babies().map((b) => b.name).join(', '))})` : ''}</option>`).join('')}</select></label></section>`;
  }
  html += `${sectionStart(babies().length > 1 ? 'Babies' : 'Baby')}<div class="list">${babies().map((b) =>
    `<button class="item" data-edit-baby="${esc(b.baby_id)}"><span class="what">${esc(b.name)}<small>Born ${esc(shortDay(b.birth_date))}/${esc(b.birth_date.slice(0, 4))}${goalsFor(b.birth_date, b.due_date).gestationAtBirth ? ` at ${goalsFor(b.birth_date, b.due_date).gestationAtBirth}` : ''}${SEXES[b.sex] ? ` · ${SEXES[b.sex]}` : ''}</small></span><span class="by">Edit</span></button>`).join('')}</div>
    ${mayManage() ? '<button class="link" data-add-baby>Add a baby</button>' : ''}</section>`;

  html += `${sectionStart('People')}<div class="list">${fam.members.map((m) => `<div class="item"><span class="what">${esc(who[m.user_id])}${m.user_id === me.user.id ? ' (you)' : ''}<small>${esc(m.email)} · ${esc(m.role)}</small></span>
    ${role === 'owner' && m.user_id !== me.user.id ? `<button class="link" data-remove="${esc(m.user_id)}">Remove</button>` : ''}</div>`).join('')}</div>
    <div class="row wrap" style="--c:var(--blue)">${mayManage() ? '<button class="big" data-invite="parent">Invite a parent</button><button class="big" data-invite="carer">Invite a carer</button>' : ''}<button class="big" data-add-phone>Add a phone</button></div>
    <p class="today">Check this list now and then. Anyone on it can read every entry.</p></section>`;

  html += `${sectionStart('Time zone')}<label>Days start at midnight in<select data-timezone>${zones.map((z) => `<option ${z === (fr?.timezone ?? '') ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></label></section>`;

  html += `${sectionStart('Recovery code')}<p class="today">With it, anyone in the family can open the entries on a new phone after losing every phone. Without it, and without a phone that has the app, the entries are gone for good: nobody can reset it.</p>
    <p class="code" data-code hidden></p>
    <div class="row wrap" style="--c:var(--ink-2)"><button class="big" data-show-code>Show the code</button>${mayManage() ? '<button class="big" data-new-code>Make a new code</button>' : ''}</div></section>`;

  html += `${sectionStart('Your data')}${downloadButtons()}
    <div class="row wrap" style="--c:var(--ink-2)"><button class="big" data-json>Everything (JSON)</button>${mayManage() ? '<label class="big file">Import a file<input type="file" accept=".json,application/json" data-import></label>' : ''}</div>
    ${fam.unreadable ? `<p class="today">${fam.unreadable} entries could not be opened with this phone's key.</p>` : ''}</section>`;

  html += `${sectionStart('Account')}<p class="today">Signed in as ${esc(me.user.email)}</p>
    <div class="stack-links">
      <button class="link" data-signout>Sign out</button>
      <button class="link" data-signout-all>Sign out on every phone</button>
      ${role === 'owner' ? '<button class="link danger" data-delete-family>Delete this family and all its entries</button>' : '<button class="link danger" data-leave>Leave this family</button>'}
      <button class="link danger" data-delete-account>Delete my account</button>
    </div></section>`;

  html += `<footer class="about"><p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/sources">Sources</a> · <a href="${CODE_URL}" target="_blank" rel="noopener">Code on GitHub</a></p>${FEEDBACK}${TAGLINE}</footer>`;
  main.innerHTML = html;
}

function editBaby(b) {
  const isNew = !b;
  sheet.innerHTML = `<form novalidate><h2>${isNew ? 'Add a baby' : `Edit ${esc(b.name)}`}</h2>
    ${input('Name', 'name', 'text', b?.name ?? '', 'autocomplete="off" maxlength="40" required')}
    ${input('Birth date', 'birth_date', 'date', b?.birth_date ?? '', 'required')}
    ${babyExtras(b)}
    <p class="error" role="alert" hidden></p>
    <div class="row" style="--c:var(--ink-2)"><button type="button" class="big" data-close>Cancel</button><button class="big solid">Save</button></div>
    ${!isNew && mayManage() && babies().length > 1 ? `<button type="button" class="delete">Delete ${esc(b.name)} and all ${esc(possessive(b.name))} entries</button>` : ''}</form>`;
  const form = $('form', sheet);
  form.onclick = async (e) => {
    if ('close' in e.target.dataset) sheet.close();
    if (e.target.classList.contains('delete') && confirm(`Delete ${b.name} and every entry for ${b.name}? This cannot be undone.`)) {
      await store.api('DELETE', `families/${fam.id}/babies/${b.baby_id}`).catch((err) => showToast(err.message));
      sheet.close();
      await refresh();
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const fields = cleanBaby(babyFields(form));
      if (isNew) {
        const id = crypto.randomUUID();
        await put('baby', null, fields, { baby: id, newBaby: true });
        babyId = id;
        localStorage.setItem('baby', id);
      } else await put('baby', b.id ? b : null, fields, { baby: b.baby_id });
      sheet.close();
      render();
    } catch (err) {
      $('.error', form).textContent = err.message;
      $('.error', form).hidden = false;
    }
  };
  sheet.showModal();
}

async function settingsClick(e) {
  const b = e.target.closest('button, select, input');
  if (!b) return;
  const d = b.dataset;
  try {
    if ('editBaby' in d) editBaby(babies().find((x) => x.baby_id === d.editBaby));
    else if ('addBaby' in d) editBaby(null);
    else if ('invite' in d) await inviteSomeone(d.invite);
    else if ('addPhone' in d) await addPhone();
    else if ('remove' in d) {
      const name = names()[d.remove];
      if (!confirm(`Remove ${name} from the family? They will be signed out and cannot download anything more. What their phone already holds stays on it.`)) return;
      await store.api('DELETE', `families/${fam.id}/members/${d.remove}`);
      await refresh();
    } else if ('showCode' in d) {
      const box = $('[data-code]', main);
      box.textContent = familyRecord()?.recovery_code ?? 'Not found on this phone.';
      box.hidden = !box.hidden;
    } else if ('newCode' in d) {
      if (!confirm('Make a new recovery code? The old one stops working.')) return;
      const bytes = cr.newRecoveryBytes(), code = await cr.recoveryCode(bytes);
      await store.api('PUT', `families/${fam.id}/recovery`, { recovery_wrap: await cr.wrapForRecovery(bytes, fam.id, fam.keys.raw, fam.keys.keyId) });
      await put('family', familyRecord(), { recovery_code: code });
      const box = $('[data-code]', main);
      box.textContent = code;
      box.hidden = false;
      showToast('New recovery code made. Write it down.');
    } else if ('csv' in d) downloadCsv(d.csv);
    else if ('json' in d) downloadJson();
    else if ('signout' in d || 'signoutAll' in d) {
      await store.api('POST', '/auth/logout', { everywhere: 'signoutAll' in d });
      location.href = '/';
    } else if ('leave' in d) {
      if (!confirm('Leave this family? This phone forgets the key, and you can only come back with a new invite.')) return;
      await store.api('DELETE', `families/${fam.id}/members/${me.user.id}`);
      await store.forgetFamily(fam.id);
      location.href = '/';
    } else if ('deleteFamily' in d) {
      if (prompt(`This erases the family, every baby and every entry, for everyone in it. It cannot be undone. Download your data first if you want a copy.\n\nType DELETE to confirm.`) !== 'DELETE') return;
      await store.api('DELETE', `families/${fam.id}`);
      await store.forgetFamily(fam.id);
      location.href = '/';
    } else if ('deleteAccount' in d) {
      if (prompt(`This erases your account. In families where you are the only person, it also erases every entry. It cannot be undone.\n\nType DELETE to confirm.`) !== 'DELETE') return;
      await store.api('DELETE', 'account');
      for (const f of me.families) await store.forgetFamily(f.id);
      location.href = '/';
    }
  } catch (err) {
    showToast(err.message);
  }
}
main.addEventListener('change', async (e) => {
  if (tab !== 'settings') return;
  if (e.target.matches('[data-timezone]')) {
    await put('family', familyRecord(), { timezone: e.target.value }).catch((err) => showToast(err.message));
    showToast(`Days now follow ${e.target.value}`);
    render();
  }
  if (e.target.matches('[data-family]')) { localStorage.setItem('family', e.target.value); location.reload(); }
  if (e.target.matches('[data-import]') && e.target.files[0]) importFile(e.target.files[0]);
});

// ---- Before the app: welcome, setting up a family, joining, getting the key onto this phone ----

function setupScreen(html) {
  document.body.classList.add('setup');
  $('#title').textContent = 'Baby Data Tracker';
  $('#settings').hidden = true;
  main.innerHTML = html;
  main.onsubmit = null;
  window.scrollTo(0, 0);
}
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const devSignIn = (next) => (!local ? '' : `<form class="card" data-dev><p class="today">Test sign-in, on this computer only (npm run demo or npm run dev)</p>
  ${input('Name', 'as', 'text', '', 'pattern="[A-Za-z]+" autocomplete="off"')}<button class="big">Sign in as this person</button><input type="hidden" name="next" value="${esc(next)}"></form>`);
// Trends screenshots for the sign-in page, taken from npm run demo (a made-up baby, not anyone's real entries).
const SCREENS = `<figure class="screens">${[['feeds', 'Feeds per day and bottle milk against the target'], ['sleep', 'When the baby was asleep, day by day'], ['nappies', 'Wet and dirty nappies per day']]
  .map(([k, alt]) => `<img src="/screens/trends-${k}.png?v=2" alt="${alt}" width="358" loading="lazy">`).join('')}<figcaption>The Trends screen, with made-up data.</figcaption></figure>`;
const LOGIN_ERRORS = { failed: 'Signing in did not work. Try again.', cancelled: 'Signing in was cancelled.', unavailable: 'Google sign-in is not set up on this server yet.' };

function welcome(invited) {
  const next = invited ? '/join' : '/';
  const err = LOGIN_ERRORS[new URLSearchParams(location.search).get('login')];
  setupScreen(`<section class="welcome">
    <h2>${invited ? 'You were invited to a family' : 'Feeds, sleep, nappies, pumping and weight, logged together.'}</h2>
    <p>${invited ? 'Sign in with Google to join. You will see the same entries as the person who invited you. You can also add your own.' : 'End-to-end encryption, plots, easy one-hand use, and more. All for free. No analytics, no ads.'}</p>
    ${err ? `<p class="error">${esc(err)}</p>` : ''}
    <a class="big solid button" href="/auth/google?next=${encodeURIComponent(next)}">Sign in with Google</a>
    <p class="today">Google only provides your email address. <a href="/privacy">Privacy</a> and <a href="/terms">Terms</a>.</p>
    <p class="today">Open source: <a href="${CODE_URL}" target="_blank" rel="noopener">see the code on GitHub</a>.</p>
    ${invited ? '' : SCREENS}
    ${devSignIn(next)}
    ${FEEDBACK}
    ${TAGLINE}</section>`);
  const dev = $('[data-dev]', main);
  if (dev) dev.onsubmit = (e) => { e.preventDefault(); location.href = `/auth/dev?as=${encodeURIComponent(dev.elements.as.value)}&next=${encodeURIComponent(next)}`; };
}

const consent = `<label class="check"><input type="checkbox" name="agree" required><span>I agree to the <a href="/terms" target="_blank">terms</a> and the
  <a href="/privacy" target="_blank">privacy policy</a>. Entries about my baby's health are stored end-to-end encrypted. This app is not medical advice.</span></label>`;

// A family in five steps: you, the baby, the time zone, the recovery code, an invite.
function onboarding() {
  if (!me.can_create) {
    return setupScreen(`<section class="welcome"><h2>New families are invite-only for now</h2>
      <p>Ask a family already using the app to invite you from Settings, then open their link. You are signed in as ${esc(me.user.email)}.</p>
      <button class="link" data-signout-setup>Sign out</button>${TAGLINE}</section>`);
  }
  const answers = {};
  const step = (n, total, title, body, button = 'Next') => setupScreen(`<form class="welcome" novalidate><p class="today">Step ${n} of ${total}</p><h2>${title}</h2>${body}
    <p class="error" role="alert" hidden></p><button class="big solid">${button}</button></form>`);
  const fail = (err) => { const box = $('.error', main); box.textContent = err.message; box.hidden = false; $('.solid', main).disabled = false; };

  const you = () => {
    step(1, 5, 'About you', input('Your name, as the family will see it', 'name', 'text', answers.name ?? '', 'autocomplete="given-name" maxlength="40"') + consent);
    main.onsubmit = (e) => {
      e.preventDefault();
      try {
        answers.name = cleanName(e.target.elements.name.value);
        if (!e.target.elements.agree.checked) throw new Error('Tick the box to agree before going on.');
        theBaby();
      } catch (err) { fail(err); }
    };
  };
  const theBaby = () => {
    step(2, 5, 'Your baby', input("Baby's name", 'name', 'text', answers.baby?.name ?? '', 'autocomplete="off" maxlength="40"')
      + input('Birth date', 'birth_date', 'date', answers.baby?.birth_date ?? '')
      + babyExtras(answers.baby)
      + input('Birth weight in kg (optional)', 'kg', 'number', answers.kg ?? '', 'inputmode="decimal" step="0.001" min="0" placeholder="for example 3.52"')
      + '<p class="today">You can add a twin or sibling later, in Settings.</p>');
    main.onsubmit = (e) => {
      e.preventDefault();
      try {
        answers.baby = cleanBaby(babyFields(e.target));
        answers.kg = e.target.elements.kg.value;
        if (answers.kg) clean('weights', { started_at: iso(Date.now()), kg: answers.kg });
        zone();
      } catch (err) { fail(err); }
    };
  };
  const zone = () => {
    const here = answers.timezone ?? deviceTimeZone();
    const zones = Intl.supportedValuesOf?.('timeZone') ?? [here];
    step(3, 5, 'Time zone', `<label>Days start at midnight in<select name="timezone">${zones.map((z) => `<option ${z === here ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></label>
      <p class="today">This phone says ${esc(deviceTimeZone())}. Change it in Settings if you move.</p>`, 'Create the family');
    main.onsubmit = async (e) => {
      e.preventDefault();
      $('.solid', main).disabled = true;
      answers.timezone = e.target.elements.timezone.value;
      try { await create(); } catch (err) { fail(err); }
    };
  };
  // Everything is made here, on this phone: the family key, the recovery code and the first sealed records.
  const create = async () => {
    const familyId = crypto.randomUUID(), firstBaby = crypto.randomUUID(), raw = cr.newFamilyKey(), keys = await cr.familyKeys(raw, 1);
    const recovery = cr.newRecoveryBytes(), code = await cr.recoveryCode(recovery);
    setTimeZone(answers.timezone);
    const t = iso(Date.now()), who = me.user.id, base = { logged_by: who, updated_by: who, created_at: t, updated_at: t };
    const plain = [
      { type: 'family', baby_id: null, fields: { timezone: answers.timezone, recovery_code: code } },
      { type: 'member', baby_id: null, fields: { user_id: who, name: answers.name } },
      { type: 'baby', baby_id: firstBaby, fields: answers.baby },
    ];
    if (answers.kg) {
      const at = Math.min(fromLocal(answers.baby.birth_date + 'T12:00'), Date.now());
      plain.push({ type: 'weight', baby_id: firstBaby, fields: clean('weights', { started_at: iso(at), kg: answers.kg }) });
    }
    const records = [];
    for (const p of plain) {
      const id = crypto.randomUUID();
      records.push({ id, baby_id: p.baby_id, version: 0, key_id: 1, sealed: await cr.seal(keys.record, cr.recordAad(familyId, id, p.baby_id, 1), { ...p.fields, ...base, type: p.type }) });
    }
    await store.api('POST', 'families', { id: familyId, recovery_wrap: await cr.wrapForRecovery(recovery, familyId, raw, 1), babies: [firstBaby], records });
    await store.saveKey(familyId, raw, 1);
    localStorage.setItem('family', familyId);
    me = await store.api('GET', 'me');
    fam = await store.openFamily(familyId);
    await store.pull(fam);
    showCode(code);
  };
  const showCode = (code) => {
    step(4, 5, 'Your recovery code', `<p>Write this down, or save it in your password manager. If every phone with the app is lost, it is the only way back to your entries. Nobody can reset it, including us.</p>
      <p class="code">${esc(code)}</p><button type="button" class="link" data-copy-code>Copy the code</button>
      ${input('To check you have it, type the last group of five', 'last', 'text', '', 'autocomplete="off" autocapitalize="characters"')}`);
    $('[data-copy-code]', main).onclick = () => navigator.clipboard.writeText(code).then(() => showToast('Copied')).catch(() => {});
    main.onsubmit = (e) => {
      e.preventDefault();
      if (e.target.elements.last.value.trim().toUpperCase() !== code.slice(-5)) return fail(new Error('That does not match the last group. Look again.'));
      invite();
    };
  };
  const invite = () => {
    step(5, 5, 'Invite the other parent', `<p>They sign in with their own Google account and see the same entries. You can also do this later, in Settings.</p>
      <button type="button" class="big" data-invite-now>Make an invite link</button>${TAGLINE}`, 'Start logging');
    $('[data-invite-now]', main).onclick = () => inviteSomeone('parent').catch((err) => showToast(err.message));
    main.onsubmit = (e) => { e.preventDefault(); startApp(); };
  };
  you();
}

// The link's secret was kept in sessionStorage while signing in. Redeeming it works once.
function joinScreen(secret) {
  setupScreen(`<form class="welcome" novalidate><h2>Open the invite</h2>
    <p>This link adds you to a family, or adds this phone if you are already in it. You are signed in as ${esc(me.user.email)}.</p>${consent}
    <p class="error" role="alert" hidden></p><button class="big solid">Continue</button>
    <button type="button" class="link" data-cancel-invite>Not now</button></form>`);
  $('[data-cancel-invite]', main).onclick = () => { sessionStorage.removeItem('invite'); history.replaceState(null, '', '/'); boot(); };
  main.onsubmit = async (e) => {
    e.preventDefault();
    const error = $('.error', main), button = $('.solid', main);
    if (!e.target.elements.agree.checked) { error.textContent = 'Tick the box to agree before going on.'; error.hidden = false; return; }
    button.disabled = true;
    try {
      const out = await store.api('POST', 'invites/redeem', { id_hash: await cr.inviteId(secret) });
      const { raw, keyId } = await cr.unwrapInvite(secret, out.family, out.sealed_key);
      await store.saveKey(out.family, raw, keyId);
      sessionStorage.removeItem('invite');
      localStorage.setItem('family', out.family);
      history.replaceState(null, '', '/');
      boot();
    } catch (err) {
      if (err.status === 410) sessionStorage.removeItem('invite');
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  };
}

function needKey(familyId) {
  setupScreen(`<form class="welcome" novalidate><h2>This phone needs your family's key</h2>
    <p>Entries are encrypted. The key never goes to the server. Bring it to this phone in one of two ways.</p>
    <h3>From a phone that has the app</h3><p>On that phone, open Settings, then Add a phone. Scan the code with this phone's camera, or open the link here.</p>
    <h3>With the recovery code</h3>${input('Recovery code', 'code', 'text', '', 'autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"')}
    <p class="error" role="alert" hidden></p><button class="big solid">Open with the code</button>
    <button type="button" class="link" data-signout-setup>Sign out</button></form>`);
  main.onsubmit = async (e) => {
    e.preventDefault();
    const error = $('.error', main);
    try {
      const bytes = await cr.parseRecoveryCode(e.target.elements.code.value);
      const { recovery_wrap } = await store.api('GET', `recovery?family=${familyId}`);
      let key;
      try { key = await cr.unwrapRecovery(bytes, familyId, recovery_wrap); } catch { throw new Error('That is not the recovery code of this family. If it was changed, use the newest one.'); }
      await store.saveKey(familyId, key.raw, key.keyId);
      boot();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  };
}

// Someone who joined but closed the app before giving their name.
function askName() {
  sheet.innerHTML = `<form novalidate><h2>Welcome to the family</h2>${input('Your name, as the family will see it', 'name', 'text', '', 'autocomplete="given-name" maxlength="40"')}
    <p class="error" role="alert" hidden></p><button class="big solid">Save</button></form>`;
  const form = $('form', sheet);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await put('member', null, { user_id: me.user.id, name: cleanName(form.elements.name.value) });
      sheet.close();
      render();
    } catch (err) { $('.error', form).textContent = err.message; $('.error', form).hidden = false; }
  };
  sheet.showModal();
}

// ---- Navigation ----

function render() {
  if (!fam || !me) return;
  buildData();
  // Keep any opened tables open when the screen redraws itself.
  const open = [...main.querySelectorAll('details')].map((d) => d.open);
  ({ log: drawLog, history: drawHistory, trends: drawTrends, settings: drawSettings })[tab]();
  main.querySelectorAll('details').forEach((d, i) => { d.open = open[i] ?? false; });
  $('#title').textContent = { log: 'Log', history: 'History', trends: 'Trends', settings: 'Settings' }[tab];
  document.querySelectorAll('nav button').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#settings').setAttribute('aria-pressed', String(tab === 'settings'));
  tick();
}
main.addEventListener('click', (e) => {
  if (document.body.classList.contains('setup')) {
    if (e.target.closest('[data-signout-setup]')) store.api('POST', '/auth/logout', {}).finally(() => { location.href = '/'; });
    return;
  }
  if (tab === 'settings') return settingsClick(e);
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.do) act(b.dataset.do);
  if (b.dataset.baby) { babyId = b.dataset.baby; localStorage.setItem('baby', babyId); render(); }
  if (b.dataset.filter) { filter = b.dataset.filter; render(); }
  if (b.dataset.range) { range = Number(b.dataset.range); render(); }
  if (b.dataset.standard) { standard = b.dataset.standard; render(); }
  if (b.dataset.csv) downloadCsv(b.dataset.csv);
  if ('more' in b.dataset) { historyDays += 7; render(); }
  if (b.dataset.id) {
    const row = data[b.dataset.kind].find((r) => r.id === b.dataset.id);
    if (b.dataset.kind === 'feeds' && !row.ended_at) showToast('Stop the timer on the Log screen before editing.');
    else openForm(b.dataset.kind, row);
  }
});
document.querySelector('nav').onclick = (e) => {
  const next = e.target.dataset.tab;
  if (!next || !fam) return;
  tab = next;
  window.scrollTo(0, 0);
  render();
};
$('#settings').onclick = () => { if (!fam) return; tab = tab === 'settings' ? 'log' : 'settings'; window.scrollTo(0, 0); render(); };
$('#offline').addEventListener('click', (e) => { if (e.target.closest('[data-signin]')) location.href = local ? '/' : '/auth/google?next=/'; });

// Asks for changes every 10 seconds while a timer runs or just after a change, every 30 seconds otherwise,
// and not at all while the app is in the background.
let pollTimer;
function schedule() {
  clearTimeout(pollTimer);
  const timer = fam && [...fam.records.values()].some((r) => r.lock && !r.deleted_at);
  pollTimer = setTimeout(async () => {
    if (!document.hidden && fam) await refresh();
    schedule();
  }, timer || Date.now() - lastChange < 120000 ? 10000 : 30000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && fam) refresh(); });

let started = false;
function startApp() {
  started = true;
  document.body.classList.remove('setup');
  $('#settings').hidden = false;
  tab = 'log';
  render();
  if (!all('member').some((m) => m.user_id === me.user.id)) askName();
  schedule();
}

async function boot() {
  fam = null;
  started = false;
  const query = new URLSearchParams(location.search);
  if (location.pathname === '/join' && location.hash.length > 1) {
    sessionStorage.setItem('invite', location.hash.slice(1));
    history.replaceState(null, '', '/join');
  }
  const invite = sessionStorage.getItem('invite');
  // The demo's links say who to sign in as: /?as=Pat, or /join?as=Alex#... The server allows this only on a test copy.
  const as = local && /^[A-Za-z]{1,20}$/.test(query.get('as') ?? '') ? query.get('as') : null;
  const demoSignIn = () => { location.href = `/auth/dev?as=${as}&next=${invite ? '/join' : '/'}`; };
  try {
    me = await store.api('GET', 'me');
  } catch (e) {
    if (e.status === 401 && as) return demoSignIn();
    if (e.status === 401) return welcome(Boolean(invite));
    setupScreen(`<p class="empty">${esc(e.message)} Retrying in a few seconds.</p>`);
    setTimeout(boot, 5000);
    return;
  }
  if (as && me.local && me.user.email !== `${as.toLowerCase()}@example.test`) return demoSignIn();
  if (as) history.replaceState(null, '', location.pathname);
  if (invite) return joinScreen(invite);
  if (!me.families.length) return onboarding();
  const chosen = me.families.find((f) => f.id === localStorage.getItem('family')) ?? me.families[0];
  fam = await store.openFamily(chosen.id);
  if (!fam) return needKey(chosen.id);
  fam.role = chosen.role;
  if (fam.babies.length) startApp(); // draw what this phone has, then ask for changes
  try {
    const { now: serverNow } = await store.pull(fam);
    if (serverNow) skew = ms(serverNow) - Date.now();
  } catch (e) {
    if (e.status === 404) { await store.forgetFamily(fam.id); return boot(); }
    if (!fam.babies.length) return setupScreen(`<p class="empty">${esc(e.message)}</p>`);
  }
  if (started) render(); else startApp();
}

setInterval(tick, 1000);
boot();
