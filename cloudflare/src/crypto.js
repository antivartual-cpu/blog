const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const toBase64Url = bytes => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = s => fromBase64(s.replace(/-/g, '+').replace(/_/g, '/'));

export async function sha256(data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
export const sha256Hex = async data => [...await sha256(data)].map(b => b.toString(16).padStart(2, '0')).join('');

export const randomToken = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

async function key(secret) {
  return crypto.subtle.importKey('raw', await sha256(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Sealed values are encrypted and authenticated; `kind` stops one sealed
// value (e.g. the OAuth state cookie) from being accepted as another.
export async function seal(kind, value, secret, ttlSeconds) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = JSON.stringify({ ...value, kind, exp: Date.now() + ttlSeconds * 1000 });
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret), encoder.encode(body)));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return toBase64Url(out);
}

export async function unseal(kind, sealed, secret) {
  try {
    const bytes = fromBase64Url(sealed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await key(secret), bytes.slice(12));
    const value = JSON.parse(decoder.decode(plain));
    return value.kind === kind && value.exp > Date.now() ? value : null;
  } catch {
    return null;
  }
}
