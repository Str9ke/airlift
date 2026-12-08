// Chiffrement de bout en bout des fichiers de la sauvegarde en ligne (airlift.json, running.json).
// AES-256-GCM, clé dérivée de la clé de chiffrement par PBKDF2-SHA256 (250 000 tours, sel aléatoire),
// données compressées (gzip) avant chiffrement. La clé ne quitte jamais l'appareil : GitHub ne
// stocke que l'enveloppe chiffrée. Format identique côté PC (scripts/airlift_crypto.py).
const ITER = 250000;
const te = new TextEncoder(), td = new TextDecoder();
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };

/** Clé saisie par l'utilisateur -> forme canonique (majuscules, sans espaces ni tirets). */
export const normKey = k => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isEnvelope = o => !!(o && typeof o === 'object' && o.enc === 'airlift-v1' && o.ct);

const keyCache = new Map();
async function derive(pass, salt) {
  const id = pass + ':' + b64(salt);
  if (keyCache.has(id)) return keyCache.get(id);
  const base = await crypto.subtle.importKey('raw', te.encode(normKey(pass)), 'PBKDF2', false, ['deriveKey']);
  const k = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  keyCache.set(id, k);
  return k;
}
async function pipe(u8, stream) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer()); }

let saltMemo = null; // un sel par appareil et par clé : la dérivation (lente) n'est faite qu'une fois
export async function encrypt(text, pass) {
  if (!saltMemo || saltMemo.pass !== pass) saltMemo = { pass, salt: crypto.getRandomValues(new Uint8Array(16)) };
  const salt = saltMemo.salt, iv = crypto.getRandomValues(new Uint8Array(12));
  let data = te.encode(text), z = null;
  if (typeof CompressionStream !== 'undefined') { data = await pipe(data, new CompressionStream('gzip')); z = 'gzip'; }
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await derive(pass, salt), data));
  return { enc: 'airlift-v1', kdf: 'PBKDF2-SHA256', it: ITER, salt: b64(salt), iv: b64(iv), z, ct: b64(ct) };
}

export async function decrypt(env, pass) {
  if (!pass) throw new Error('clé de chiffrement manquante');
  if ((env.it || ITER) !== ITER) throw new Error('format de chiffrement inconnu');
  let data;
  try { data = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, await derive(pass, unb64(env.salt)), unb64(env.ct))); }
  catch (e) { throw new Error('clé de chiffrement incorrecte'); }
  if (env.z === 'gzip') data = await pipe(data, new DecompressionStream('gzip'));
  return td.decode(data);
}
