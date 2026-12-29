// The owner's statistics page. Counts only; adminStats() in src/worker.js says where each number comes from.
import { attachTips, columns, esc, shortDay, table } from './charts.js';

const main = document.querySelector('main');
let range = 30;

async function load() {
  const res = await fetch(`/api/admin/stats?days=${range}`);
  if (res.status === 401) {
    main.innerHTML = `<h1>Usage</h1><p>Sign in to see this page.</p>
      <a class="big solid button" href="/auth/google?next=%2Fadmin">Sign in with Google</a>`;
    return;
  }
  if (!res.ok) {
    main.innerHTML = '<p class="empty">This page is not available.</p><p><a href="/">Back to the app</a></p>';
    return;
  }
  draw(await res.json());
}

function draw(s) {
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const tile = (label, value) => `<div><b>${value}</b>${esc(label)}</div>`;
  const section = (title, color, body) => `<section class="card" style="--c:var(--${color})"><h2><span class="dot"></span>${esc(title)}</h2>${body}</section>`;
  const newest = (cols) => s.days.map((d, i) => [shortDay(d), ...cols.map((c) => c[i])]).reverse();
  const hours = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));

  let html = `<p><a href="/">Back to the app</a></p><h1>Usage</h1>
    <p class="today">Counts from what the server keeps anyway. Days and hours are ${esc(s.zone)} time.
    Records carry no person, so "active" means a family that saved or changed something that day.</p>`;
  html += `<div class="tiles">${tile('accounts', s.totals.accounts)}${tile('families', s.totals.families)}${tile('babies', s.totals.babies)}${tile('entries', s.totals.entries)}</div>`;
  // Who uses it. Times in the page's zone; an account in two families has one row per family.
  const when = (t) => (t ? new Intl.DateTimeFormat('en-AU', { timeZone: s.zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t)) : '—');
  const open = (t) => t.replace(/^<details><summary>[^<]*<\/summary>/, '').replace(/<\/details>$/, '');
  html += section('People', 'pink',
    '<p class="today">Google emails, which the server keeps to contact people about their account. Names are encrypted, so they are not here.</p>'
    + open(table(['Email', 'Family', 'Role', 'Signed up', 'Last sign-in'],
      s.accounts.map((a) => [a.email, a.family ? `Family ${a.family}` : 'none yet', a.role ?? '—', when(a.signed_up), when(a.last_login)]))));
  html += section('Families', 'orange',
    '<p class="today">"Last 7 days" and "Last 30 days" count entries saved then. An active day is one the family saved or changed something on.</p>'
    + open(table(['Family', 'Made', 'Entries', 'Last 7 days', 'Last 30 days', 'Active days of 30', 'Last save'],
      s.family_list.map((f) => [`Family ${f.family}`, when(f.created), f.entries, f.entries_7, f.entries_30, f.active_days_30, when(f.last_save)]))));

  html += `<div class="chips">${[30, 90].map((n) => `<button data-range="${n}" aria-pressed="${range === n}">${n} days</button>`).join('')}</div>`;

  html += section('Active families', 'blue',
    `<div class="tiles">${tile('today', s.active_daily.at(-1))}${tile('in the last 7 days', s.active_weekly.at(-1))}</div>`
    + columns({ title: 'Families active per day', days: s.days, series: [{ name: 'Active that day', color: 'var(--blue)', values: s.active_daily }],
      lines: [{ name: 'Active in the 7 days up to then', values: s.active_weekly }] })
    + table(['Day', 'Active that day', 'Active in 7 days'], newest([s.active_daily, s.active_weekly])));

  html += section('Sign-ups', 'violet',
    `<div class="tiles">${tile(`new accounts in ${range} days`, sum(s.signups))}${tile(`new families in ${range} days`, sum(s.families))}</div>`
    + columns({ title: 'New accounts and families per day', days: s.days, stacked: false,
      series: [{ name: 'Accounts', color: 'var(--violet)', values: s.signups }, { name: 'Families', color: 'var(--orange)', values: s.families }] })
    + table(['Day', 'Accounts', 'Families'], newest([s.signups, s.families])));

  html += section('Entries', 'aqua',
    `<div class="tiles">${tile(`saved in ${range} days`, sum(s.entries))}${tile('per day, on average', Math.round(sum(s.entries) / s.days.length))}</div>`
    + columns({ title: 'Entries saved per day', days: s.days, series: [{ name: 'Entries', color: 'var(--aqua)', values: s.entries }] })
    + '<p class="today">Entries still kept. Making a family saves one for the baby, and one more with a birth weight.</p>'
    + table(['Day', 'Entries'], newest([s.entries])));

  html += section('Time of day', 'orange',
    columns({ title: `Entries saved by hour, last ${range} days`, days: hours, label: (h) => `${h}h`,
      series: [{ name: 'Entries', color: 'var(--orange)', values: s.entries_by_hour }] })
    + '<p class="today">When entries reached the server, which is usually when they were logged.</p>'
    + table(['Hour', 'Entries'], hours.map((h, i) => [`${h}:00`, s.entries_by_hour[i]])));

  main.innerHTML = html;
  attachTips(main);
  main.querySelectorAll('[data-range]').forEach((b) => { b.onclick = () => { range = Number(b.dataset.range); load(); }; });
}

load();
