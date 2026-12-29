// Time helpers. Days follow the family's timezone, including daylight saving. Times are stored as UTC ISO strings.
export let TZ = 'UTC';
let fmt;

// The family's timezone, from its settings. Returns false, and changes nothing, for a name the browser does not know.
export function setTimeZone(name) {
  if (name === TZ && fmt) return true;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: name, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch {
    return false;
  }
  TZ = name;
  return true;
}
// The timezone this phone is set to, offered when a family is set up.
export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
setTimeZone(deviceTimeZone());

function parts(ms) {
  const p = {};
  for (const x of fmt.formatToParts(ms)) p[x.type] = x.value;
  return p;
}
function offset(ms) {
  const p = parts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

export const ms = (iso) => Date.parse(iso);
export const iso = (t) => new Date(t).toISOString();

// '2026-12-27T03:10' as shown on a clock in TZ (also the format of datetime-local inputs)
export function toLocal(t) {
  const p = parts(t);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function fromLocal(text) {
  const guess = Date.parse(text + ':00Z');
  const first = guess - offset(guess);
  return guess - offset(first);
}
export const dayKey = (t) => toLocal(t).slice(0, 10);
export const clock = (t) => toLocal(t).slice(11);
export const dayStart = (key) => fromLocal(key + 'T00:00');
export function addDays(key, n) {
  return new Date(Date.parse(key + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
export function duration(milliseconds) {
  const min = Math.max(0, Math.floor(milliseconds / 60000));
  if (min < 60) return `${min}m`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
  return `${Math.floor(min / 1440)} days`;
}
