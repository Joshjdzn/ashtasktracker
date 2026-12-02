// Web Push, without a library: message encryption (RFC 8291, aes128gcm per
// RFC 8188) and the server's identity (VAPID, RFC 8292). The encryption is
// checked against RFC 8291's own test vector, and its output is decrypted by an
// independent implementation (http_ece) in test/notify.test.ts.
//
// A push is a POST to the subscription's endpoint (a push service run by the
// browser's maker: Google, Mozilla, Apple, Microsoft). It carries:
//   TTL      how long the push service may keep it while the device is offline
//   Urgency  'high' wakes a sleeping phone; 'normal' may wait
//   Topic    a later push with the same topic replaces one not yet delivered
//            (so a retry after a crash can't arrive twice while queued). It's a
//            keyed hash, so the push service can't work out what it names.
//
// sendPush never throws: a subscription whose keys can't be used is `gone`
// (turned off, with the reason), and a message too long for one push is
// shortened to fit (RFC 8291 §4: at most 3,993 bytes before encryption).

import { createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');
/** A P-256 private scalar as the full 32 bytes (getPrivateKey drops leading zeros; RFC 7518 §6.2.2.1 wants them). */
const pad32 = (b: Buffer) => (b.length >= 32 ? b : Buffer.concat([Buffer.alloc(32 - b.length), b]));

export interface VapidKeys { publicKey: string; privateKey: string } // raw, base64url (65-byte uncompressed point; 32-byte scalar)

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(pad32(ecdh.getPrivateKey())) };
}

function privateKeyObject(keys: VapidKeys): KeyObject {
  const pub = fromB64u(keys.publicKey);
  const d = b64u(pad32(fromB64u(keys.privateKey)));
  return createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
}

/** RFC 8292: a signed JWT for one push service's origin, good for 12 hours. `subject` is how the push service can reach the sender (your app's https address). */
export function vapidHeader(endpoint: string, keys: VapidKeys, subject: string, now: Date): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject })));
  const input = `${header}.${claims}`;
  const sig = sign('sha256', Buffer.from(input), { key: privateKeyObject(keys), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${input}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Checks a VAPID key pair belongs together (a public key derived from the private one). */
export function vapidKeysMatch(keys: VapidKeys): boolean {
  try {
    const pub = createPublicKey(privateKeyObject(keys)).export({ format: 'jwk' }) as { x: string; y: string };
    const raw = fromB64u(keys.publicKey);
    return pub.x === b64u(raw.subarray(1, 33)) && pub.y === b64u(raw.subarray(33, 65));
  } catch { return false; }
}

/**
 * A browser's subscription keys, checked and in canonical form: p256dh a point on P-256 (65 bytes, uncompressed),
 * auth exactly 16 bytes. Null when they can't be used (so they're refused when push is turned on, not at every send).
 */
export function subscriptionKeys(p256dh: string, auth: string): { p256dh: string; auth: string } | null {
  try {
    const pub = Buffer.from(p256dh.replace(/=+$/, ''), 'base64url');
    const secret = Buffer.from(auth.replace(/=+$/, ''), 'base64url');
    if (pub.length !== 65 || pub[0] !== 4 || secret.length !== 16) return null;
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(pub); // throws for a point that isn't on the curve
    return { p256dh: b64u(pub), auth: b64u(secret) };
  } catch {
    return null;
  }
}

/** RFC 8291 §4: one record of at most 4,096 bytes, so at most 3,993 bytes of message. */
export const MAX_PLAINTEXT = 4096 - 86 - 17;

/**
 * RFC 8291 encryption of one message for one subscription. `asPrivate` and
 * `salt` are only given in tests (the RFC's example); normally both are fresh
 * random values for every message.
 */
export function encryptPayload(plaintext: Buffer, sub: { p256dh: string; auth: string }, opts: { asPrivate?: Buffer; salt?: Buffer; recordSize?: number } = {}): Buffer {
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('The subscription’s key isn’t a P-256 public key.');
  if (authSecret.length !== 16) throw new Error('The subscription’s auth secret isn’t 16 bytes.');
  const ecdh = createECDH('prime256v1');
  if (opts.asPrivate) ecdh.setPrivateKey(opts.asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = opts.salt ?? randomBytes(16);
  const rs = opts.recordSize ?? 4096;
  // IKM from the shared secret and the subscription's auth secret
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  // the whole body (header, the key, the record) must fit in one record of rs bytes
  if (86 + plaintext.length + 1 + 16 > rs) throw new Error('That message is too long for one push.');
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export interface PushMessage { title: string; body: string; tag: string; url: string; id: number; actions: boolean }
export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer | string; signal?: AbortSignal; redirect?: 'manual' | 'error' | 'follow' }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export interface SendResult { ok: boolean; status: number; gone: boolean; retry: boolean; retryAfterMs: number | null; error: string | null }

/** The message as JSON, shortened (body first, then title) until it fits in one push. */
export function fitMessage(msg: PushMessage): Buffer {
  let m = msg;
  let json = Buffer.from(JSON.stringify(m));
  for (let i = 0; json.length > MAX_PLAINTEXT && i < 40; i++) {
    const over = json.length - MAX_PLAINTEXT;
    const cut = (s: string, by: number) => `${[...s].slice(0, Math.max(0, [...s].length - Math.ceil(by / 2) - 2)).join('')}…`;
    m = m.body.length > 40 ? { ...m, body: cut(m.body, over) } : { ...m, title: cut(m.title, over), body: m.body.slice(0, 40) };
    json = Buffer.from(JSON.stringify(m));
  }
  return json;
}

/**
 * Topic: at most 32 URL-safe characters; the same notification always gets the same one. Keyed with the server's
 * private key, so the push service (which sees it in the clear) can't work out the task or time it names.
 */
export function topicFor(key: string, keys: VapidKeys): string {
  return b64u(createHmac('sha256', fromB64u(keys.privateKey)).update(`topic:${key}`).digest()).slice(0, 32);
}

/** Retry-After in seconds or as an HTTP date, kept between a second and an hour. */
function retryAfterMs(value: string | null, now: Date): number | null {
  if (!value) return null;
  const secs = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now.getTime();
  return Number.isFinite(secs) && secs > 0 ? Math.min(Math.max(secs, 1000), 3_600_000) : null;
}

export async function sendPush(fetchFn: FetchFn, sub: { endpoint: string; p256dh: string; auth: string }, msg: PushMessage, keys: VapidKeys, subject: string,
  opts: { now: Date; urgency: 'high' | 'normal' | 'low'; ttlSec: number; topic: string }): Promise<SendResult> {
  let payload: Buffer;
  try {
    payload = encryptPayload(fitMessage(msg), sub);
  } catch {
    // keys a browser sent that can't be used: this subscription can never work, so it's turned off
    return { ok: false, status: 0, gone: true, retry: false, retryAfterMs: null, error: 'This device’s push keys can’t be used. Turn push on again on it.' };
  }
  try {
    const res = await fetchFn(sub.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(opts.ttlSec), Urgency: opts.urgency, Topic: opts.topic, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: vapidHeader(sub.endpoint, keys, subject, opts.now),
      },
      body: payload,
      signal: AbortSignal.timeout(10_000),
      // a push service answers; it never sends us elsewhere
      redirect: 'manual',
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, gone: false, retry: false, retryAfterMs: null, error: null };
    const text = (await res.text().catch(() => '')).slice(0, 200);
    // 404/410: the subscription has expired or was removed (permission revoked, browser data cleared)
    if (res.status === 404 || res.status === 410) return { ok: false, status: res.status, gone: true, retry: false, retryAfterMs: null, error: 'This device’s subscription has expired.' };
    // 401/403: the push service won't take our identity for this subscription (made with an earlier key, after a restore)
    if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, gone: true, retry: false, retryAfterMs: null, error: 'The push service refused this device’s subscription. Turn push on again on it.' };
    if (res.status === 429 || res.status >= 500) return { ok: false, status: res.status, gone: false, retry: true, retryAfterMs: retryAfterMs(res.headers.get('retry-after'), opts.now), error: `The push service is busy (${res.status}).` };
    return { ok: false, status: res.status, gone: false, retry: false, retryAfterMs: null, error: `The push service refused it (${res.status}${text ? `: ${text}` : ''}).` };
  } catch (err) {
    return { ok: false, status: 0, gone: false, retry: true, retryAfterMs: null, error: `Couldn’t reach the push service (${(err as Error).name}).` };
  }
}

/** Push services we send to (an endpoint is the browser's; anything else is refused, so the server can't be pointed at other hosts). */
export const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'];
export function pushEndpointAllowed(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
    const host = u.hostname.toLowerCase();
    return [...PUSH_HOSTS, 'push.apple.com'].some((h) => host === h || host.endsWith(`.${h}`));
  } catch { return false; }
}
