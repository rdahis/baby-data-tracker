// Encryption on the phone, with the browser's own WebCrypto. The server only ever sees what seal() returns.
// See docs/multi-family.md, section 3. Works the same in Node (tests, the demo) and in browsers.
const te = new TextEncoder(), td = new TextDecoder();
const subtle = globalThis.crypto.subtle;

// ---- Bytes and text ----

export const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export function b64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function unb64u(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Not base64url.');
  const s = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

// ---- Keys ----

// HKDF-SHA-256 with an empty salt. Every input here is already random (128 or 256 bits), so no salt is needed.
async function derive(secret, info, as) {
  const base = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(info) };
  if (as === 'bits') return new Uint8Array(await subtle.deriveBits(params, base, 256));
  if (as === 'hmac') return subtle.deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  return subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// The family key: 32 random bytes, made on the first parent's phone. Everything else is derived from it.
export const newFamilyKey = () => randomBytes(32);
export async function familyKeys(raw, keyId = 1) {
  return { raw, keyId, record: await derive(raw, 'bdt records v1', 'aes'), timer: await derive(raw, 'bdt timers v1', 'hmac') };
}

// ---- Sealing ----

const PAD = 512;
// Ties a record to its family, id, baby and key generation, so the server cannot move or swap records unnoticed.
export const recordAad = (familyId, id, babyId, keyId) => `bdt1|${familyId}|${id}|${babyId ?? '-'}|${keyId}`;

// sealed = base64url(0x01 | 12-byte IV | ciphertext and tag). The JSON is padded with spaces to a multiple of 512 bytes.
export async function seal(key, aad, value) {
  const json = te.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.ceil((json.length + 1) / PAD) * PAD).fill(32);
  padded.set(json);
  const iv = randomBytes(12);
  const box = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, padded));
  const out = new Uint8Array(1 + 12 + box.length);
  out[0] = 1;
  out.set(iv, 1);
  out.set(box, 13);
  return b64u(out);
}
// Throws if anything was changed, or if the AAD or key is wrong.
export async function open(key, aad, sealed) {
  const bytes = unb64u(sealed);
  if (bytes[0] !== 1 || bytes.length < 13 + 16) throw new Error('Unknown record format.');
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13), additionalData: te.encode(aad) }, key, bytes.slice(13));
  return JSON.parse(td.decode(plain));
}

// While a timer runs its record carries this lock. Equal for the same baby and kind, and meaningless to the server.
export async function timerLock(keys, babyId, kind) {
  const mac = new Uint8Array(await subtle.sign('HMAC', keys.timer, te.encode(`${babyId}|${kind}`)));
  return b64u(mac).slice(0, 22);
}

// ---- Handing the family key over: recovery code, invites and new phones ----

async function wrap(secret, info, familyId, raw, keyId) {
  return seal(await derive(secret, info, 'aes'), `bdt1|wrap|${info}|${familyId}`, { key: b64u(raw), key_id: keyId });
}
async function unwrap(secret, info, familyId, sealed) {
  const out = await open(await derive(secret, info, 'aes'), `bdt1|wrap|${info}|${familyId}`, sealed);
  return { raw: unb64u(out.key), keyId: out.key_id };
}
export const wrapForRecovery = (code, familyId, raw, keyId) => wrap(code, 'bdt recovery v1', familyId, raw, keyId);
export const unwrapRecovery = (code, familyId, sealed) => unwrap(code, 'bdt recovery v1', familyId, sealed);

// An invite link carries 16 random bytes after the '#'. Browsers never send that part to a server.
// The server gets id_hash, derived from the secret, and the family key sealed with another key derived from it.
export const newInviteSecret = () => b64u(randomBytes(16));
export async function inviteId(secret) {
  return b64u(await derive(unb64u(secret), 'bdt invite id v1', 'bits'));
}
export const wrapForInvite = (secret, familyId, raw, keyId) => wrap(unb64u(secret), 'bdt invite key v1', familyId, raw, keyId);
export const unwrapInvite = (secret, familyId, sealed) => unwrap(unb64u(secret), 'bdt invite key v1', familyId, sealed);

// ---- The recovery code ----

// 16 random bytes as 26 Crockford base32 characters, then 4 more from a SHA-256 checksum: six groups of five.
// Crockford base32 leaves out I, L, O and U, and reads I and L as 1 and O as 0, so it survives handwriting.
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function base32(bytes, chars) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += ABC[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits) out += ABC[(value << (5 - bits)) & 31];
  return out.slice(0, chars);
}
async function checksum(bytes) {
  return base32(new Uint8Array(await subtle.digest('SHA-256', bytes)).slice(0, 3), 4);
}
export const newRecoveryBytes = () => randomBytes(16);
export async function recoveryCode(bytes) {
  const text = base32(bytes, 26) + (await checksum(bytes));
  return text.match(/.{5}/g).join('-');
}
// Gives the 16 bytes back, or throws with a message to show when a character was mistyped.
export async function parseRecoveryCode(text) {
  const clean = String(text).toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  if (clean.length !== 30 || [...clean].some((c) => !ABC.includes(c))) throw new Error('A recovery code has 30 letters and numbers, in six groups of five.');
  let bits = 0, value = 0;
  const bytes = [];
  for (const c of clean.slice(0, 26)) {
    value = (value << 5) | ABC.indexOf(c);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; value &= (1 << bits) - 1; }
  }
  const raw = Uint8Array.from(bytes.slice(0, 16));
  if ((await checksum(raw)) !== clean.slice(26)) throw new Error('That code has a typo somewhere. Check each group again.');
  return raw;
}
