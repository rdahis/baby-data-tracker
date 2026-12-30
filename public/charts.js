// Small SVG charts. Each function returns an HTML string; attachTips() makes tapping or hovering show values.
import { addDays, clock, dayKey, dayStart, duration } from './time.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const W = 360, LEFT = 34, RIGHT = 6;
export const shortDay = (key) => `${Number(key.slice(8))}/${Number(key.slice(5, 7))}`;

function niceMax(v) {
  if (v <= 4) return 4;
  const unit = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 6, 8, 10]) if (v <= m * unit) return m * unit;
}
const every = (n) => (n <= 7 ? 1 : n <= 14 ? 2 : 5);

function yAxis(max, y) {
  let s = '';
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const v = max * f;
    if (!Number.isInteger(v)) continue;
    s += `<line class="grid" x1="${LEFT}" x2="${W - RIGHT}" y1="${y(v)}" y2="${y(v)}"/><text x="${LEFT - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  return s;
}
function bar(x, top, w, h, color, rounded) {
  if (h <= 0) return '';
  const r = rounded ? Math.min(4, w / 2, h) : 0;
  return `<path fill="${color}" d="M${x} ${top + h}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${top + h}Z"/>`;
}
const legend = (series, lines) => (series.length + lines.length < 2 ? '' :
  `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}${
    lines.map((l) => `<span><i class="goal ${l.faint ? 'faint' : ''}"></i>${esc(l.name)}</span>`).join('')}</div>`);

// Columns per day. series: [{name, color, values}], stacked on top of each other or side by side.
// lines: [{name, values, faint}], a dashed level per day to compare with. A null value draws nothing.
// label turns a key in days into its text under the column (default: '29/12').
// tipLabel names a column in its tip (default: label); note ends the description read out by screen readers.
export function columns({ title, days, series, lines = [], unit = '', stacked = true, label = shortDay, tipLabel = label, note = 'Values are in the table below.' }) {
  lines = lines.filter((l) => l.values.some((v) => v !== null));
  const H = 150, base = H - 20, top = 8;
  const totals = days.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  const max = niceMax(Math.max(...(stacked ? totals : series.flatMap((s) => s.values)), ...lines.flatMap((l) => l.values)));
  const y = (v) => base - (v / max) * (base - top);
  const band = (W - LEFT - RIGHT) / days.length;
  let marks = '', hits = '';
  days.forEach((day, i) => {
    const x0 = LEFT + i * band;
    if (stacked) {
      const w = Math.min(24, band - 3);
      const shown = series.filter((s) => s.values[i] > 0);
      let sum = 0;
      shown.forEach((s, k) => {
        const from = y(sum) - (k ? 2 : 0); // 2px gap between stacked parts
        sum += s.values[i];
        marks += bar(x0 + (band - w) / 2, y(sum), w, from - y(sum), s.color, k === shown.length - 1);
      });
    } else {
      const w = Math.min(12, (band - 4) / series.length);
      const start = x0 + (band - w * series.length) / 2;
      series.forEach((s, k) => { marks += bar(start + k * w + 0.5, y(s.values[i]), w - 1.5, base - y(s.values[i]), s.color, true); });
    }
    if ((days.length - 1 - i) % every(days.length) === 0) marks += `<text x="${x0 + band / 2}" y="${H - 4}" text-anchor="middle">${label(day)}</text>`;
    for (const l of lines) if (l.values[i] !== null) marks += `<line class="goal ${l.faint ? 'faint' : ''}" x1="${x0}" x2="${x0 + band}" y1="${y(l.values[i])}" y2="${y(l.values[i])}"/>`;
    const tip = series.map((s) => `${s.name}: ${s.values[i]}${unit}`);
    if (stacked && series.length > 1) tip.push(`Total: ${totals[i]}${unit}`);
    for (const l of lines) if (l.values[i] !== null) tip.push(`${l.name}: ${l.values[i]}${unit}`);
    hits += `<rect class="hit" x="${x0}" y="0" width="${band}" height="${base}" data-tip="${esc([tipLabel(day), ...tip].join('\n'))}"/>`;
  });
  return `<div class="chart"><h3>${esc(title)}</h3>${legend(series, lines)}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${title}. ${note}`)}">${yAxis(max, y)}${marks}${hits}</svg></div>`;
}

// One dot per session: time of day across, amount up.
export function dots({ title, points, color, unit }) {
  const H = 160, base = H - 20, top = 10;
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const y = (v) => base - (v / max) * (base - top);
  const x = (hour) => LEFT + (hour / 24) * (W - LEFT - RIGHT);
  let s = yAxis(max, y);
  for (const h of [0, 6, 12, 18, 24]) s += `<text x="${x(h)}" y="${H - 4}" text-anchor="${h === 24 ? 'end' : 'middle'}">${String(h).padStart(2, '0')}:00</text>`;
  for (const p of points) s += `<circle cx="${x(p.hour)}" cy="${y(p.value)}" r="4.5" fill="${color}" stroke="var(--surface)" stroke-width="2"/>`;
  for (const p of points) s += `<circle class="hit" cx="${x(p.hour)}" cy="${y(p.value)}" r="12" data-tip="${esc(`${p.label}\n${p.value}${unit}`)}"/>`;
  return `<div class="chart"><h3>${esc(title)}</h3><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${s}</svg></div>`;
}

// Values over time, joined by a line. The scale fits the values and does not start at zero.
export function trail({ title, points, color, unit }) {
  const H = 160, base = H - 20, top = 10;
  const values = points.map((p) => p.value), low = Math.min(...values), high = Math.max(...values);
  const step = [0.1, 0.2, 0.5, 1, 2, 5].find((s) => (high - low) / s <= 3) ?? 10;
  const min = Math.floor(low / step) * step, max = Math.max(min + step, Math.ceil(high / step) * step);
  const y = (v) => base - ((v - min) / (max - min)) * (base - top);
  const start = points[0].time, span = points.at(-1).time - start;
  const x = (t) => (span ? LEFT + 12 + ((t - start) / span) * (W - LEFT - RIGHT - 24) : (LEFT + W) / 2);
  let s = '';
  for (let v = min; v < max + step / 2; v += step) s += `<line class="grid" x1="${LEFT}" x2="${W - RIGHT}" y1="${y(v)}" y2="${y(v)}"/><text x="${LEFT - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(1)}</text>`;
  for (const t of span > 3 * 86400000 ? [start, start + span / 2, start + span] : [start]) s += `<text x="${x(t)}" y="${H - 4}" text-anchor="middle">${shortDay(dayKey(t))}</text>`;
  s += `<polyline fill="none" stroke="${color}" stroke-width="2" points="${points.map((p) => `${x(p.time)},${y(p.value)}`).join(' ')}"/>`;
  for (const p of points) s += `<circle cx="${x(p.time)}" cy="${y(p.value)}" r="4.5" fill="${color}" stroke="var(--surface)" stroke-width="2"/>`;
  for (const p of points) s += `<circle class="hit" cx="${x(p.time)}" cy="${y(p.value)}" r="12" data-tip="${esc(`${p.label}\n${p.value}${unit}`)}"/>`;
  return `<div class="chart"><h3>${esc(title)}</h3><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}. Values are in the table below.">${s}</svg></div>`;
}

// Weight against age in days, over reference curves (WHO or INTERGROWTH-21st centiles), each named at its right end.
// curves: [{name, bold, points: [[days, value]]}]; points: [{days, value, label}]. The axis runs from `from` to
// `upTo` days; ticks: [[days, text]] replaces the default labels (weeks to 13 weeks, months after).
export function growthChart({ title, curves, points, color, upTo, from = 0, ticks = null }) {
  const H = 190, base = H - 20, top = 8, right = W - 30;
  const values = [...curves.flatMap((c) => c.points.map((p) => p[1])), ...points.map((p) => p.value)];
  const step = Math.max(...values) - Math.min(...values) > 6 ? 2 : 1;
  const min = Math.floor(Math.min(...values) / step) * step, max = Math.ceil(Math.max(...values) / step) * step;
  const y = (v) => base - ((v - min) / (max - min)) * (base - top);
  const x = (d) => LEFT + ((d - from) / (upTo - from)) * (right - LEFT);
  let s = '';
  for (let v = min; v <= max; v += step) s += `<line class="grid" x1="${LEFT}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/><text x="${LEFT - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  if (!ticks) {
    // Weeks up to 13 weeks, months after that.
    const weeks = upTo <= 91, unit = weeks ? 7 : 30.4375, gap = weeks ? (upTo > 49 ? 2 : 1) : upTo > 365 ? 3 : upTo > 183 ? 2 : 1;
    ticks = [];
    for (let k = 0; k * unit <= upTo; k += gap) ticks.push([k * unit, `${k}${k ? (weeks ? 'w' : 'm') : ''}`]);
  }
  for (const [d, text] of ticks) s += `<text x="${x(d)}" y="${H - 4}" text-anchor="middle">${esc(text)}</text>`;
  for (const c of curves) {
    s += `<polyline class="centile ${c.bold ? 'bold' : ''}" fill="none" points="${c.points.map(([d, v]) => `${x(d)},${y(v)}`).join(' ')}"/>`;
    s += `<text x="${right + 3}" y="${y(c.points.at(-1)[1]) + 4}">${esc(c.name)}</text>`;
  }
  if (points.length > 1) s += `<polyline fill="none" stroke="${color}" stroke-width="2" points="${points.map((p) => `${x(p.days)},${y(p.value)}`).join(' ')}"/>`;
  for (const p of points) s += `<circle cx="${x(p.days)}" cy="${y(p.value)}" r="4.5" fill="${color}" stroke="var(--surface)" stroke-width="2"/>`;
  for (const p of points) s += `<circle class="hit" cx="${x(p.days)}" cy="${y(p.value)}" r="12" data-tip="${esc(p.label)}"/>`;
  return `<div class="chart"><h3>${esc(title)}</h3><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}. Values are in the table below.">${s}</svg></div>`;
}

// One row per day, midnight to midnight: a bar wherever he was asleep, a tick at each feed, a dot at each nappy. Feeds are
// passed in by the caller, so a feed of several breastfeeds and bottles can be one tick.
// planned: [{start, end, tip}] drawn as dashed outlines; plannedFeeds: [{time, tip}] as faint ticks.
export function dayRows({ title, days, sleeps, now, feeds = [], nappies = [], planned = [], plannedFeeds = [], legendItems = [] }) {
  const row = days.length > 14 ? 13 : 20, axis = 18, H = days.length * row + axis;
  const x = (f) => LEFT + f * (W - LEFT - RIGHT);
  let s = '', hits = '';
  for (const h of [0, 6, 12, 18, 24]) {
    s += `<line class="grid" x1="${x(h / 24)}" x2="${x(h / 24)}" y1="${axis - 3}" y2="${H}"/><text x="${x(h / 24)}" y="10" text-anchor="${h === 24 ? 'end' : 'middle'}">${String(h).padStart(2, '0')}:00</text>`;
  }
  [...days].reverse().forEach((day, i) => {
    const from = dayStart(day), to = dayStart(addDays(day, 1)), top = axis + i * row;
    const at = (t) => x((t - from) / (to - from)), inside = (t) => t >= from && t < to;
    if (i % (days.length > 14 ? 2 : 1) === 0) s += `<text x="${LEFT - 6}" y="${top + row / 2 + 4}" text-anchor="end">${shortDay(day)}</text>`;
    const span = (start, end, tip, extra) => {
      const a = Math.max(start, from), b = Math.min(end, to);
      if (b <= a) return;
      s += `<rect x="${at(a)}" y="${top + 2}" width="${Math.max(1.5, at(b) - at(a))}" height="${row - 4}" rx="2" ${extra}/>`;
      hits += `<rect class="hit" x="${at(a) - 3}" y="${top}" width="${at(b) - at(a) + 6}" height="${row}" data-tip="${esc(tip)}"/>`;
    };
    for (const z of sleeps) span(z.start, z.end ?? now, `${clock(z.start)} to ${z.end ? clock(z.end) : 'now'}\n${duration((z.end ?? now) - z.start)}`, 'fill="var(--sleeps)"');
    for (const z of planned) span(z.start, z.end, z.tip, 'class="planned"');
    const tick = (p, cls) => {
      if (!inside(p.time)) return;
      s += `<rect class="${cls}" x="${at(p.time) - 1}" y="${top + 1}" width="2" height="${row - 2}"/>`;
      hits += `<rect class="hit" x="${at(p.time) - 4}" y="${top}" width="8" height="${row}" data-tip="${esc(p.tip)}"/>`;
    };
    for (const p of feeds) tick(p, 'feed');
    for (const p of plannedFeeds) tick(p, 'feed planned-feed');
    for (const p of nappies) {
      if (!inside(p.time)) continue;
      s += `<circle class="nappy" cx="${at(p.time)}" cy="${top + row - 3}" r="2.5"/>`;
      hits += `<circle class="hit" cx="${at(p.time)}" cy="${top + row - 3}" r="6" data-tip="${esc(p.tip)}"/>`;
    }
  });
  const legendHtml = legendItems.length ? `<div class="legend">${legendItems.map(([cls, name]) => `<span><i class="${cls}"></i>${esc(name)}</span>`).join('')}</div>` : '';
  return `<div class="chart"><h3>${esc(title)}</h3>${legendHtml}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}. Daily totals are in the tables below.">${s}${hits}</svg></div>`;
}

export function table(head, rows) {
  const line = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`;
  return `<details><summary>Show as table</summary><div class="scroll"><table><thead>${line(head, 'th')}</thead><tbody>${rows.map((r) => line(r, 'td')).join('')}</tbody></table></div></details>`;
}

export function attachTips(root) {
  const clear = () => {
    root.querySelectorAll('.tip').forEach((t) => t.remove());
    root.querySelectorAll('.hit.on').forEach((t) => t.classList.remove('on'));
  };
  const show = (e) => {
    const hit = e.target.closest?.('[data-tip]');
    clear();
    if (!hit) return;
    hit.classList.add('on');
    const chart = hit.closest('.chart'), box = chart.getBoundingClientRect(), h = hit.getBoundingClientRect();
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.textContent = hit.dataset.tip;
    chart.append(tip);
    const middle = h.left + h.width / 2 - box.left;
    tip.style.left = `${Math.max(0, Math.min(box.width - tip.offsetWidth, middle - tip.offsetWidth / 2))}px`;
    tip.style.top = `${Math.max(-tip.offsetHeight / 2, h.top - box.top - tip.offsetHeight - 4)}px`;
  };
  root.onpointerover = show;
  root.onclick = show;
  root.onpointerleave = clear;
}
