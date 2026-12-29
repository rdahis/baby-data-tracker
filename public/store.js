// This phone's copy of the family's entries, kept in IndexedDB, and syncing it with the server.
// The family key lives here too. The server only ever receives sealed records (see crypto.js).
import { familyKeys, open, recordAad, seal } from './crypto.js';

const DAY = 86400000;

// ---- Talking to the server ----

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path.startsWith('/') ? path : '/api/' + path, {
      method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error("Can't reach the app. Nothing was saved."), { offline: true });
  }
  if (res.status === 204) return null;
  const out = await res.json().catch(() => ({ error: 'Something went wrong.' }));
  if (res.status === 401) throw Object.assign(new Error('You were signed out. Nothing was saved.'), { status: 401, expired: true });
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}

// ---- IndexedDB, as plain promises ----

let opened;
function db() {
  opened ??= new Promise((ok, fail) => {
    const req = indexedDB.open('baby-data-tracker', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('keys'); req.result.createObjectStore('families'); };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  return opened;
}
async function idb(storeName, mode, run) {
  const d = await db();
  return new Promise((ok, fail) => {
    const tx = d.transaction(storeName, mode);
    const req = run(tx.objectStore(storeName));
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = () => fail(tx.error);
  });
}
const get = (s, k) => idb(s, 'readonly', (o) => o.get(k));
const put = (s, k, v) => idb(s, 'readwrite', (o) => o.put(v, k));
const del = (s, k) => idb(s, 'readwrite', (o) => o.delete(k));

// Asks the browser not to clear this storage when space runs low. Safari also keeps it for apps added to the Home Screen.
export const keepStorage = () => navigator.storage?.persist?.().catch(() => false);

// ---- The family on this phone ----

export async function saveKey(familyId, raw, keyId) {
  await put('keys', familyId, { raw, keyId });
  await keepStorage();
}
export async function forgetFamily(familyId) {
  await del('keys', familyId);
  await del('families', familyId);
}

// null when this phone does not have the family's key yet.
export async function openFamily(familyId) {
  const key = await get('keys', familyId);
  if (!key) return null;
  const cached = (await get('families', familyId)) ?? {};
  return {
    id: familyId, keys: await familyKeys(key.raw, key.keyId),
    seq: cached.seq ?? 0, syncedAt: cached.syncedAt ?? 0, role: cached.role ?? null,
    babies: cached.babies ?? [], members: cached.members ?? [],
    records: new Map((cached.records ?? []).map((r) => [r.id, r])),
    unreadable: cached.unreadable ?? 0,
  };
}

// Saving the whole family after each change is simple; waiting a moment keeps a burst of taps to one save.
let saveTimer;
function persist(fam) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    put('families', fam.id, {
      seq: fam.seq, syncedAt: fam.syncedAt, role: fam.role, babies: fam.babies, members: fam.members,
      records: [...fam.records.values()], unreadable: fam.unreadable,
    }).catch((e) => console.error('Could not save on this phone:', e));
  }, 500);
}

// What the server keeps outside the seal, next to what is inside it.
const ENVELOPE = ['type', 'id', 'baby_id', 'seq', 'version', 'lock', 'deleted_at', 'key_id'];
export const fieldsOf = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !ENVELOPE.includes(k)));

async function openOne(fam, r) {
  const plain = await open(fam.keys.record, recordAad(fam.id, r.id, r.baby_id, r.key_id), r.sealed);
  if (typeof plain?.type !== 'string') throw new Error('No type.');
  return { ...plain, id: r.id, baby_id: r.baby_id, seq: r.seq, version: r.version, lock: r.lock, key_id: r.key_id, deleted_at: r.deleted_at };
}

// Fetches what changed since the last sync. Returns { changed, now } (now is the server's clock).
// Every 20 days it fetches everything again, because erased records are not announced.
export async function pull(fam) {
  const full = Date.now() - fam.syncedAt > 20 * DAY;
  const out = await api('GET', `sync?family=${fam.id}&since=${full ? 0 : fam.seq}`);
  if (!out) return { changed: false, now: null };
  if (full) { fam.records.clear(); fam.unreadable = 0; }
  for (const r of out.records) {
    try {
      fam.records.set(r.id, await openOne(fam, r));
    } catch {
      // Sealed with a key this phone does not have, or changed by someone without the key. Left out, and counted.
      fam.records.delete(r.id);
      fam.unreadable += 1;
    }
  }
  const babies = new Set(out.babies);
  for (const [k, r] of fam.records) if (r.baby_id && !babies.has(r.baby_id)) fam.records.delete(k);
  Object.assign(fam, { seq: out.seq, role: out.role, babies: out.babies, members: out.members, syncedAt: Date.now() });
  persist(fam);
  return { changed: true, now: out.now };
}

// Seals and saves records. Each item: { id, type, baby_id, version (0 for new), fields, lock, deleted }.
// Returns the records as now saved. Throws when the server refuses a single item (409 when another phone changed it).
export async function push(fam, items, { babies = [] } = {}) {
  const now = new Date().toISOString();
  const sealed = [];
  for (const it of items) {
    const plain = { ...it.fields, type: it.type };
    sealed.push({
      id: it.id, baby_id: it.baby_id, version: it.version, lock: it.lock ?? null, key_id: fam.keys.keyId, deleted: Boolean(it.deleted),
      sealed: await seal(fam.keys.record, recordAad(fam.id, it.id, it.baby_id, fam.keys.keyId), plain),
    });
  }
  const out = await api('POST', 'records', { family: fam.id, babies, records: sealed });
  for (const b of babies) if (!fam.babies.includes(b)) fam.babies.push(b);
  const done = new Map(out.saved.map((s) => [s.id, s]));
  const saved = [];
  for (const it of items) {
    const s = done.get(it.id);
    if (!s) continue;
    const old = fam.records.get(it.id);
    const rec = {
      ...it.fields, type: it.type, id: it.id, baby_id: it.baby_id, seq: s.seq, version: s.version, lock: it.lock ?? null, key_id: fam.keys.keyId,
      deleted_at: it.deleted ? old?.deleted_at ?? now : null,
    };
    fam.records.set(it.id, rec);
    saved.push(rec);
  }
  persist(fam);
  return { saved, conflicts: out.conflicts };
}
