// Sealing changes a device couldn't save before the server signed you out.
//
// While you're signed in, unsaved changes are kept readable on the device (they
// have to be: the app works offline from them). Once the server has signed you
// out (the session expired or was revoked), they're sealed to your account's
// public key: ECDH P-256 with a one-time key, HKDF-SHA256, AES-256-GCM. Only
// the server holds the private key, and it opens them only for the same
// account once it signs in again, so another account on the device, the
// signed-out screen, or anyone reading the browser's storage sees a count and
// nothing else. WebCrypto, so the same code runs in the browser and in tests.

export interface SealedBlob { v: 1; n: number; epk: string; iv: string; ct: string }

const INFO = 'ash-tasks outbox v1';
const b64u = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const bytes = (s: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

export const canSeal = () => typeof globalThis.crypto !== 'undefined' && !!globalThis.crypto.subtle;

/** Seal a list (the changes waiting) to a public key (raw P-256, base64url). */
export async function sealEntries(publicKey: string, entries: unknown[]): Promise<SealedBlob> {
  const subtle = globalThis.crypto.subtle;
  const theirs = await subtle.importKey('raw', bytes(publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const mine = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256);
  const epk = await subtle.exportKey('raw', mine.publicKey);
  const ikm = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: new TextEncoder().encode(INFO) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(entries)));
  return { v: 1, n: entries.length, epk: b64u(epk), iv: b64u(iv), ct: b64u(ct) };
}

export const SEAL_INFO = INFO;
