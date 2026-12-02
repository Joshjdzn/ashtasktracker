// Notifications: the Web Push crypto against RFC 8291's test vector and a
// verifiable VAPID signature; quiet hours; planning (reminders follow a
// rescheduled task and disappear when it's done; your Messages session is one
// grouped reminder, which shrinks as platforms are ticked and is cancelled if
// all are done early); and sending, against mock push and Discord services:
// quiet hours, bundling, retries with Retry-After, an expired subscription, a
// crash mid-send (retried with the same Topic, so no visible duplicate), stale
// reminders after downtime, a broken Discord webhook, escalation, snooze, done
// from a notification, and the job run twice in one minute.

import { createECDH, createPublicKey, hkdfSync, createDecipheriv, randomBytes, verify } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { importJWK, jwtVerify } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpSchema } from '../shared/ops';
import { DEFAULT_NOTIFY, inQuietHours, type NotifySettings } from '../shared/notify';
import { spec } from '../shared/recurrence/rule';
import { runOps } from '../server/ops/run';
import { MAX_PLAINTEXT, encryptPayload, fitMessage, generateVapidKeys, pushEndpointAllowed, sendPush, subscriptionKeys, topicFor, vapidHeader, vapidKeysMatch, type FetchFn } from '../server/notify/webpush';
import { isDiscordWebhook } from '../server/notify/discord';
import { dispatchUser, notifyUser, planUser } from '../server/notify/engine';
import { discordSealer, saveDiscord, saveNotifySettings } from '../server/notify/settings';
import { userTime } from '../server/routines/engine';
import { materializeUser } from '../server/routines/engine';
import { setNotifyFetch } from '../server/routes/notify';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

// ── the crypto ──────────────────────────────────────────────────────────────

const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  message: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

/** What the browser does: decrypt with its private key (to read what we sent). */
function decrypt(body: Buffer, uaPrivate: string, uaPublic: string, auth: string): string {
  const salt = body.subarray(0, 16), idlen = body[20]!, asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(uaPrivate, 'base64url'));
  const shared = ecdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(uaPublic, 'base64url'), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, Buffer.from(auth, 'base64url'), info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return out.subarray(0, out.lastIndexOf(2)).toString();
}

describe('Web Push crypto', () => {
  it('matches RFC 8291’s worked example byte for byte, and a fresh message decrypts on the device', () => {
    const out = encryptPayload(Buffer.from(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.auth },
      { asPrivate: Buffer.from(RFC.asPrivate, 'base64url'), salt: Buffer.from(RFC.salt, 'base64url') });
    expect(out.toString('base64url')).toBe(RFC.message);
    const fresh = encryptPayload(Buffer.from('{"title":"Messages · Morning"}'), { p256dh: RFC.uaPublic, auth: RFC.auth });
    expect(decrypt(fresh, RFC.uaPrivate, RFC.uaPublic, RFC.auth)).toBe('{"title":"Messages · Morning"}');
  });
  it('signs a VAPID token the push service can verify with the public key (RFC 8292)', () => {
    const keys = generateVapidKeys();
    expect(vapidKeysMatch(keys)).toBe(true);
    const h = vapidHeader('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://tasks.example.com', new Date('2026-12-01T15:00:00Z'));
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    const claims = JSON.parse(Buffer.from(m[2]!, 'base64url').toString()) as { aud: string; exp: number; sub: string };
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: Date.parse('2026-12-01T15:00:00Z') / 1000 + 12 * 3600, sub: 'https://tasks.example.com' });
    const raw = Buffer.from(m[4]!, 'base64url');
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3]!, 'base64url'))).toBe(true);
  });
});

// R22: the same messages and tokens, checked by implementations that aren't ours
describe('Web Push against independent implementations (R22)', () => {
  // http_ece (web-push-libs) decrypts aes128gcm the way a browser does; jose verifies JWTs
  const ece = createRequire(import.meta.url)('http_ece') as { decrypt(buf: Buffer, params: { version: string; privateKey: ReturnType<typeof createECDH>; authSecret: Buffer }): Buffer };
  const device = () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    return { ua, sub: { p256dh: ua.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
  };

  it('http_ece decrypts every message, at every size up to RFC 8291’s limit; anything longer is refused', () => {
    const { ua, sub } = device();
    for (const n of [0, 1, 15, 16, 17, 100, 1000, MAX_PLAINTEXT]) {
      const msg = randomBytes(n);
      const out = encryptPayload(msg, sub);
      expect(out.length).toBeLessThanOrEqual(4096);
      expect(ece.decrypt(out, { version: 'aes128gcm', privateKey: ua, authSecret: Buffer.from(sub.auth, 'base64url') }).equals(msg)).toBe(true);
    }
    expect(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT + 1), sub)).toThrow(/too long/);
  });

  it('a reminder too long for one push is shortened to fit, and still decrypts', () => {
    const { ua, sub } = device();
    const json = fitMessage({ title: 'Pay the plumber', body: 'é水'.repeat(3000), tag: 'task:1', url: '/tasks?task=1', id: 1, actions: true });
    expect(json.length).toBeLessThanOrEqual(MAX_PLAINTEXT);
    const back = JSON.parse(ece.decrypt(encryptPayload(json, sub), { version: 'aes128gcm', privateKey: ua, authSecret: Buffer.from(sub.auth, 'base64url') }).toString()) as { title: string; body: string };
    expect(back.title).toBe('Pay the plumber');
    expect(back.body.endsWith('…')).toBe(true);
  });

  it('jose verifies the VAPID token for the push service’s origin, signed ES256, good for at most a day', async () => {
    const keys = generateVapidKeys();
    const now = new Date();
    const h = vapidHeader('https://fcm.googleapis.com/fcm/send/abc?x=1', keys, 'https://tasks.example.com', now);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
    const raw = Buffer.from(k!, 'base64url');
    const key = await importJWK({ kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, 'ES256');
    const { payload, protectedHeader } = await jwtVerify(jwt!, key, { audience: 'https://fcm.googleapis.com', algorithms: ['ES256'] });
    expect(protectedHeader).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(payload.sub).toBe('https://tasks.example.com');
    expect(payload.exp! - now.getTime() / 1000).toBeLessThanOrEqual(24 * 3600);
  });

  it('keeps a private key’s leading zeros (always 32 bytes), so stricter libraries accept it', () => {
    let short = 0;
    for (let i = 0; i < 1500; i++) {
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      if (ecdh.getPrivateKey().length < 32) short++;
      expect(Buffer.from(generateVapidKeys().privateKey, 'base64url').length).toBe(32);
    }
    expect(short).toBeGreaterThan(0); // Node itself drops them about 1 time in 256
  });

  it('checks a browser’s keys when push is turned on: off the curve, the wrong length or a short secret are refused', () => {
    const { sub } = device();
    expect(subscriptionKeys(sub.p256dh, sub.auth)).toEqual(sub);
    // padded and standard base64 come back canonical
    expect(subscriptionKeys(Buffer.from(sub.p256dh, 'base64url').toString('base64'), `${sub.auth}==`)).toEqual(sub);
    const off = Buffer.from(sub.p256dh, 'base64url');
    off[64] = off[64]! ^ 1; // no longer on the curve
    expect(subscriptionKeys(off.toString('base64url'), sub.auth)).toBeNull();
    expect(subscriptionKeys(sub.p256dh, randomBytes(12).toString('base64url'))).toBeNull();
    expect(subscriptionKeys(Buffer.from(sub.p256dh, 'base64url').subarray(0, 33).toString('base64url'), sub.auth)).toBeNull();
  });

  it('sends only to the push services, over https on the standard port, with no user info', () => {
    expect(pushEndpointAllowed('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(pushEndpointAllowed('https://web.push.apple.com/QG5')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evilfcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x',
      'https://user:pw@fcm.googleapis.com/x', 'https://127.0.0.1/x', 'not a url']) expect(pushEndpointAllowed(bad), bad).toBe(false);
  });

  it('never throws: keys that can’t be used turn the subscription off; Retry-After is kept within an hour; no redirects are followed', async () => {
    const keys = generateVapidKeys();
    const { sub } = device();
    const msg = { title: 't', body: 'b', tag: 'x', url: '/', id: 1, actions: false };
    const opts = { now: new Date('2026-12-02T12:00:00Z'), urgency: 'normal' as const, ttlSec: 600, topic: 'x' };
    const seen: string[] = [];
    const answer = (status: number, retryAfter: string | null): FetchFn => async (_url, init) => {
      seen.push(String(init.redirect));
      return { status, headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' ? retryAfter : null) }, text: async () => '' };
    };
    const bad = await sendPush(answer(201, null), { endpoint: 'https://fcm.googleapis.com/x', p256dh: sub.p256dh, auth: 'c2hvcnQ' }, msg, keys, 'https://t.example', opts);
    expect(bad).toMatchObject({ ok: false, gone: true, retry: false });
    const huge = await sendPush(answer(429, '10000000000000'), { endpoint: 'https://fcm.googleapis.com/x', ...sub }, msg, keys, 'https://t.example', opts);
    expect(huge).toMatchObject({ retry: true, retryAfterMs: 3_600_000 });
    const dated = await sendPush(answer(503, 'Wed, 02 Dec 2026 12:02:00 GMT'), { endpoint: 'https://fcm.googleapis.com/x', ...sub }, msg, keys, 'https://t.example', opts);
    expect(dated.retryAfterMs).toBe(120_000);
    const refused = await sendPush(answer(403, null), { endpoint: 'https://fcm.googleapis.com/x', ...sub }, msg, keys, 'https://t.example', opts);
    expect(refused).toMatchObject({ gone: true });
    expect(seen.every((r) => r === 'manual')).toBe(true);
  });

  it('keys the Topic with the server’s key: the same notification always gets the same one, and it can’t be guessed without the key', () => {
    const a = generateVapidKeys(), b = generateVapidKeys();
    const t1 = topicFor('agenda:2026-12-02', a);
    expect(t1).toBe(topicFor('agenda:2026-12-02', a));
    expect(t1).not.toBe(topicFor('agenda:2026-12-02', b));
    expect(t1).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });
});

describe('notification basics', () => {
  it('quiet hours across midnight, and only real Discord webhooks', () => {
    const q = { on: true, start: '22:30', end: '07:00' };
    expect([inQuietHours('23:00', q), inQuietHours('06:59', q), inQuietHours('07:00', q), inQuietHours('12:00', q)]).toEqual([true, true, false, false]);
    expect(inQuietHours('23:00', { ...q, on: false })).toBe(false);
    expect(isDiscordWebhook('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789')).toBe(true);
    expect(isDiscordWebhook('https://evil.example.com/api/webhooks/1/x')).toBe(false);
  });
});

// ── planning and sending, on a fake clock ───────────────────────────────────

interface Call { url: string; headers: Record<string, string>; body: Buffer | string | undefined }
function mockServices() {
  const calls: Call[] = [];
  const plan = { push: [] as number[], discord: [] as number[] }; // status codes to return next, per service (default: accepted)
  const fetch: FetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const queue = url.includes('discord') ? plan.discord : plan.push;
    const status = queue.length ? queue.shift()! : url.includes('discord') ? 200 : 201;
    const retryAfter = status === 429 ? '120' : null;
    return { status, headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' ? retryAfter : null) }, text: async () => (status === 429 && url.includes('discord') ? '{"retry_after": 30}' : '') };
  };
  return { calls, plan, fetch };
}

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
const clock = new Clock(Date.parse('2026-12-01T13:00:00Z')); // 8:00 in New York
const svc = mockServices();
const deps = () => ({ db: t.db, config: t.config, fetch: svc.fetch, now: clock.now });
const at = (iso: string) => { clock.t = Date.parse(iso); };
const settings = (p: Partial<NotifySettings> = {}): NotifySettings => ({ ...DEFAULT_NOTIFY, agenda: { ...DEFAULT_NOTIFY.agenda, on: false }, review: { ...DEFAULT_NOTIFY.review, on: false }, suggestions: { ...DEFAULT_NOTIFY.suggestions, on: false }, ...p });
async function run(...ops: NewOp[]) {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
const pending = (where = 'true') => t.db.query<{ dedupe_key: string; fire_at: string; title: string; body: string; subject_ids: number[] }>(
  `SELECT dedupe_key, fire_at, title, body, subject_ids FROM notifications WHERE user_id = $1 AND state = 'pending' AND (${where}) ORDER BY fire_at`, [userId]);
async function plan(s = settings()) { return planUser(t.db, userId, clock.now(), s, await userTime(t.db, userId)); }
async function dispatch(s = settings()) { return dispatchUser(deps(), userId, s, await userTime(t.db, userId)); }
async function subscribe(endpoint = 'https://fcm.googleapis.com/fcm/send/phone') {
  await t.db.query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, endpoint) DO UPDATE SET disabled_at = NULL`, [userId, endpoint, RFC.uaPublic, RFC.auth]);
}

beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  setNotifyFetch(svc.fetch);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('planning', () => {
  it('a task with 3 reminders has exactly 3 pending; rescheduled, 3 at the new times; done, none', async () => {
    const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Call the bank', scheduledDate: '2026-12-01', scheduledTime: '15:00',
      notify: { mode: 'custom', escalate: false, reminders: [{ anchor: 'scheduled', offsetMin: -60 }, { anchor: 'scheduled', offsetMin: -10 }, { anchor: 'scheduled', offsetMin: 0 }] } } });
    const id = r!.tasks![0]!.id;
    await plan();
    const mine = () => pending(`subject_ids = ARRAY[${Number(id)}]::bigint[]`);
    expect((await mine()).map((n) => n.fire_at)).toEqual(['2026-12-01T19:00:00.000Z', '2026-12-01T19:50:00.000Z', '2026-12-01T20:00:00.000Z']);
    await run({ type: 'task.update', ref: id, changes: { scheduledTime: '16:30' }, base: {} });
    await plan();
    expect((await mine()).map((n) => n.fire_at)).toEqual(['2026-12-01T20:30:00.000Z', '2026-12-01T21:20:00.000Z', '2026-12-01T21:30:00.000Z']);
    await run({ type: 'task.update', ref: id, changes: { status: 'done' }, base: {} });
    await plan();
    expect(await mine()).toEqual([]);
  });

  it('your Messages: one reminder per session for all three platforms; it shrinks as you tick them, and none if all are done early', async () => {
    const [g] = await run({ type: 'group.create', key: randomUUID(), fields: { name: 'Messages' } });
    const groupId = g!.groups![0]!.id;
    const twice = spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening' }] });
    const ids: Record<string, number> = {};
    for (const name of ['Texts', 'WhatsApp', 'iMessage']) {
      const [r] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: name, groupId, preset: 'communication' }, rule: twice });
      ids[name] = Number(r!.routines![0]!.id);
    }
    await materializeUser(t.db, userId, clock.now());
    await plan();
    const morning = (await pending(`dedupe_key LIKE 'grp:%'`))[0]!;
    expect(morning).toMatchObject({ title: 'Messages · Morning', body: 'Texts, WhatsApp, iMessage', fire_at: '2026-12-01T15:00:00.000Z' });
    expect(morning.subject_ids).toHaveLength(3);
    // WhatsApp ticked before 10: the reminder at 10 lists the other two
    await run({ type: 'occurrence.act', occurrence: { routineRef: ids.WhatsApp!, key: '2026-12-01T10:00' }, action: 'done' });
    await subscribe();
    at('2026-12-01T15:00:30Z');
    await dispatch();
    const sent = await t.db.one<{ body: string; state: string }>(`SELECT body, state FROM notifications WHERE dedupe_key = $1`, [morning.dedupe_key]);
    expect(sent).toEqual({ body: 'Texts, iMessage', state: 'sent' });
    // tonight: all three done early, so no reminder at 22:00
    at('2026-12-01T22:00:00Z');
    await materializeUser(t.db, userId, clock.now());
    for (const name of ['Texts', 'WhatsApp', 'iMessage']) await run({ type: 'occurrence.act', occurrence: { routineRef: ids[name]!, key: '2026-12-01T22:00' }, action: 'done' });
    await plan();
    at('2026-12-02T03:00:10Z');
    await plan();
    await dispatch();
    const evening = await t.db.query<{ state: string }>(`SELECT state FROM notifications WHERE dedupe_key = 'grp:' || $1 || ':2026-12-02T03:00:00.000Z'`, [String(groupId)]);
    expect(evening.map((e) => e.state)).not.toContain('sent');
  });
});

describe('sending', () => {
  beforeAll(async () => { await t.db.query(`DELETE FROM notifications`); svc.calls.length = 0; });
  // each starts from the same settings (no agenda or review unless it says so)
  beforeEach(async () => { await saveNotifySettings(t.db, userId, settings()); await saveDiscord(t.db, userId, null); svc.plan.push.length = 0; svc.plan.discord.length = 0; });

  it('push carries an encrypted message the device can read, with TTL, Urgency, Topic and VAPID; a second run in the same minute sends nothing', async () => {
    at('2026-12-02T15:00:00Z'); // 10:00 New York
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Pay the plumber', scheduledDate: '2026-12-02', scheduledTime: '10:05' } });
    at('2026-12-02T15:05:20Z');
    await notifyUser(deps(), userId);
    const push = svc.calls.filter((c) => c.url.includes('fcm'));
    expect(push).toHaveLength(1);
    expect(push[0]!.headers).toMatchObject({ TTL: String(DEFAULT_NOTIFY.staleMin * 60), 'Content-Encoding': 'aes128gcm', Urgency: 'normal' });
    expect(push[0]!.headers.Topic).toMatch(/^[\w-]{1,32}$/);
    expect(push[0]!.headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    const msg = JSON.parse(decrypt(push[0]!.body as Buffer, RFC.uaPrivate, RFC.uaPublic, RFC.auth)) as { title: string; url: string; actions: boolean };
    expect(msg).toMatchObject({ title: 'Pay the plumber', actions: true });
    expect(msg.url).toMatch(/^\/\?task=\d+$/);
    await notifyUser(deps(), userId);
    expect(svc.calls.filter((c) => c.url.includes('fcm'))).toHaveLength(1);
  });

  it('quiet hours: the bell keeps it at once, push waits for the morning; two due together arrive as one message', async () => {
    svc.calls.length = 0;
    at('2026-12-03T04:00:00Z'); // 23:00 New York
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Put the bins out', scheduledDate: '2026-12-02', scheduledTime: '23:10' } });
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Charge the car', scheduledDate: '2026-12-02', scheduledTime: '23:10' } });
    at('2026-12-03T04:10:30Z');
    await notifyUser(deps(), userId);
    expect(svc.calls).toHaveLength(0);
    const held = await t.db.query<{ state: string; channel: string }>(`SELECT d.state, d.channel FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.title IN ('Put the bins out', 'Charge the car') ORDER BY d.id`);
    expect(held.filter((d) => d.channel === 'bell').every((d) => d.state === 'sent')).toBe(true);
    expect(held.filter((d) => d.channel === 'push').every((d) => d.state === 'held')).toBe(true);
    at('2026-12-03T12:00:30Z'); // 07:00
    await notifyUser(deps(), userId, );
    const push = svc.calls.filter((c) => c.url.includes('fcm'));
    expect(push).toHaveLength(1); // bundled
    const msg = JSON.parse(decrypt(push[0]!.body as Buffer, RFC.uaPrivate, RFC.uaPublic, RFC.auth)) as { title: string; body: string };
    expect(msg.title).toBe('2 reminders');
    expect(msg.body).toContain('Put the bins out');
  });

  it('retries a busy push service after its Retry-After; an expired subscription is switched off and never used again', async () => {
    svc.calls.length = 0;
    at('2026-12-03T17:00:00Z');
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Book the flights', scheduledDate: '2026-12-03', scheduledTime: '12:01' } });
    at('2026-12-03T17:01:10Z');
    svc.plan.push.push(503);
    await notifyUser(deps(), userId);
    const d1 = await t.db.one<{ state: string; attempts: number; next_attempt_at: string }>(`SELECT d.state, d.attempts, d.next_attempt_at FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.title = 'Book the flights' AND d.channel = 'push'`);
    expect(d1).toMatchObject({ state: 'pending', attempts: 1 });
    at(new Date(Date.parse(d1!.next_attempt_at) + 1000).toISOString());
    await notifyUser(deps(), userId);
    expect((await t.db.one<{ state: string; attempts: number }>(`SELECT d.state, d.attempts FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.title = 'Book the flights' AND d.channel = 'push'`))).toEqual({ state: 'sent', attempts: 2 });
    // the device's subscription expires (permission revoked or data cleared): 410, switched off
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Renew the domain', scheduledDate: '2026-12-03', scheduledTime: '12:30' } });
    at('2026-12-03T17:30:10Z');
    svc.plan.push.push(410);
    await notifyUser(deps(), userId);
    const sub = await t.db.one<{ disabled_at: string | null; disabled_reason: string }>(`SELECT disabled_at, disabled_reason FROM push_subscriptions WHERE endpoint LIKE '%phone'`);
    expect(sub).toMatchObject({ disabled_reason: 'expired' });
    const before = svc.calls.length;
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Water the garden', scheduledDate: '2026-12-03', scheduledTime: '12:45' } });
    at('2026-12-03T17:45:10Z');
    await notifyUser(deps(), userId);
    expect(svc.calls.length).toBe(before);
    await subscribe();
  });

  it('a send cut off by a crash is retried with the same Topic (no visible duplicate); after a long outage, stale reminders aren’t sent', async () => {
    svc.calls.length = 0;
    at('2026-12-04T15:00:00Z');
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Send the invoice', scheduledDate: '2026-12-04', scheduledTime: '10:01' } });
    at('2026-12-04T15:01:10Z');
    await notifyUser(deps(), userId);
    const first = svc.calls.filter((c) => c.url.includes('fcm')).at(-1)!;
    // pretend the process died after the push service accepted it, before we recorded it
    await t.db.query(`UPDATE deliveries d SET state = 'sending', claimed_at = $1 FROM notifications n WHERE n.id = d.notification_id AND n.title = 'Send the invoice' AND d.channel = 'push'`, ['2026-12-04T15:01:10Z']);
    at('2026-12-04T15:04:00Z');
    await notifyUser(deps(), userId);
    const second = svc.calls.filter((c) => c.url.includes('fcm')).at(-1)!;
    expect(second).not.toBe(first);
    expect(second.headers.Topic).toBe(first.headers.Topic);
    // the server was down from 11:00 to 14:30: the 11:30 reminder is too late to be useful
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Move the car', scheduledDate: '2026-12-04', scheduledTime: '11:30' } });
    at('2026-12-04T16:00:00Z'); await plan();
    at('2026-12-04T19:30:00Z');
    const n = svc.calls.length;
    await notifyUser(deps(), userId);
    expect((await t.db.one<{ state: string; note: string }>(`SELECT state, note FROM notifications WHERE title = 'Move the car'`))).toMatchObject({ state: 'stale' });
    expect(svc.calls.length).toBe(n);
  });

  it('Discord: the documented format, mentions off; 429 waits its retry_after; a deleted webhook stops, and you’re told in the app', async () => {
    svc.calls.length = 0;
    await saveDiscord(t.db, userId, { sealed: discordSealer(t.config).seal('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789'), status: 'untested', lastError: null, lastSuccessAt: null, label: 'x' });
    const s = settings({ channels: { ...DEFAULT_NOTIFY.channels, reminder: ['bell', 'discord'] } });
    await saveNotifySettings(t.db, userId, s);
    at('2026-12-05T15:00:00Z');
    await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Call Mom', scheduledDate: '2026-12-05', scheduledTime: '10:02' } });
    at('2026-12-05T15:02:10Z');
    svc.plan.discord.push(429);
    await notifyUser(deps(), userId);
    const call1 = svc.calls.find((c) => c.url.includes('discord'))!;
    expect(call1.url).toMatch(/\/api\/webhooks\/\d+\/[\w-]+\?wait=true$/);
    expect(JSON.parse(call1.body as string)).toMatchObject({ username: 'Ash Tasks', allowed_mentions: { parse: [] }, embeds: [{ title: 'Call Mom' }] });
    const d = await t.db.one<{ state: string; next_attempt_at: string }>(`SELECT d.state, d.next_attempt_at FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.title = 'Call Mom' AND d.channel = 'discord'`);
    expect(d!.state).toBe('pending');
    expect(Date.parse(d!.next_attempt_at)).toBe(Date.parse('2026-12-05T15:02:40Z')); // retry_after 30 s
    at('2026-12-05T15:02:45Z');
    svc.plan.discord.push(404);
    await notifyUser(deps(), userId);
    const told = await t.db.one<{ title: string }>(`SELECT title FROM notifications WHERE dedupe_key LIKE 'system:discord-broken:%'`);
    expect(told!.title).toBe('Discord stopped accepting messages');
    await saveNotifySettings(t.db, userId, settings());
    await saveDiscord(t.db, userId, null);
  });

  it('escalation: still not done 30 minutes after its reminder, once more by Discord; done, no escalation', async () => {
    svc.calls.length = 0;
    await saveDiscord(t.db, userId, { sealed: discordSealer(t.config).seal('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123456789'), status: 'ok', lastError: null, lastSuccessAt: null, label: 'x' });
    at('2026-12-06T15:00:00Z');
    const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Take the medicine', scheduledDate: '2026-12-06', scheduledTime: '10:01', notify: { mode: 'default', reminders: [], escalate: true } } });
    at('2026-12-06T15:01:10Z');
    await notifyUser(deps(), userId);
    at('2026-12-06T15:31:20Z');
    await notifyUser(deps(), userId);
    expect(svc.calls.filter((c) => c.url.includes('discord')).map((c) => JSON.parse(c.body as string).embeds[0].title)).toEqual(['Still to do: Take the medicine']);
    const [r2] = await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Stretch', scheduledDate: '2026-12-06', scheduledTime: '11:00', notify: { mode: 'default', reminders: [], escalate: true } } });
    at('2026-12-06T16:00:10Z');
    await notifyUser(deps(), userId);
    await run({ type: 'task.update', ref: r2!.tasks![0]!.id, changes: { status: 'done' }, base: {} });
    at('2026-12-06T16:30:20Z');
    await notifyUser(deps(), userId);
    expect(svc.calls.filter((c) => c.url.includes('discord'))).toHaveLength(1);
    expect(r!.ok).toBe(true);
    await saveDiscord(t.db, userId, null);
  });

  it('from a notification: snooze brings it back later; done completes the task (with its history and Undo)', async () => {
    at('2026-12-07T15:00:00Z');
    const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title: 'Order the cake', scheduledDate: '2026-12-07', scheduledTime: '10:01' } });
    at('2026-12-07T15:01:10Z');
    await notifyUser(deps(), userId);
    const n = (await t.db.one<{ id: number }>(`SELECT id FROM notifications WHERE title = 'Order the cake' AND category = 'reminder'`))!;
    const { cookie } = await signInFully(t);
    expect((await call(t.app, { url: `/api/notifications/${n.id}/act`, body: { action: 'snooze', minutes: 60 }, cookie })).status).toBe(200);
    expect(await t.db.one<{ fire_at: string }>(`SELECT fire_at FROM notifications WHERE parent_id = $1 AND category = 'snooze'`, [n.id])).toEqual({ fire_at: '2026-12-07T16:01:10.000Z' });
    expect((await call(t.app, { url: `/api/notifications/${n.id}/act`, body: { action: 'done' }, cookie })).status).toBe(200);
    expect(await t.db.one<{ status: string }>(`SELECT status FROM tasks WHERE id = $1`, [r!.tasks![0]!.id])).toEqual({ status: 'done' });
    // the snooze, now pointless, isn't sent
    at('2026-12-07T16:01:30Z');
    await notifyUser(deps(), userId);
    expect(await t.db.one<{ state: string }>(`SELECT state FROM notifications WHERE parent_id = $1 AND category = 'snooze'`, [n.id])).toEqual({ state: 'canceled' });
    // and the history shows what happened on each channel
    const h = (await call(t.app, { url: '/api/notifications', cookie })).json as { notifications: { title: string; deliveries: { channel: string; state: string }[] }[] };
    const h2 = h as unknown as { notifications: { title: string; category: string; deliveries: { channel: string; state: string }[] }[] };
    expect(h2.notifications.find((x) => x.title === 'Order the cake' && x.category === 'reminder')!.deliveries.map((d) => [d.channel, d.state])).toEqual([['bell', 'sent'], ['push', 'sent']]);
  });

  it('the morning agenda and the evening review (not once you’ve reviewed the day)', async () => {
    svc.calls.length = 0;
    const s = settings({ agenda: { on: true, at: '07:30' }, review: { on: true, at: '21:00' }, quiet: { on: false, start: '22:30', end: '07:00' } });
    await saveNotifySettings(t.db, userId, s);
    at('2026-12-08T12:30:30Z'); // 07:30
    await notifyUser(deps(), userId);
    const agenda = await t.db.one<{ state: string; body: string }>(`SELECT state, body FROM notifications WHERE dedupe_key = 'agenda:2026-12-08'`);
    expect(agenda!.state).toBe('sent');
    // the same words as Today's briefing (shared/intel/briefing.ts)
    expect(agenda!.body).toMatch(/^(First: |Nothing is due or planned for today\.)/);
    expect(agenda!.body).toMatch(/open today\./);
    await run({ type: 'setting.set', setting: { key: 'reviewedOn', value: '2026-12-08' } });
    at('2026-12-09T02:00:30Z'); // 21:00
    await notifyUser(deps(), userId);
    expect(await t.db.one(`SELECT 1 FROM notifications WHERE dedupe_key = 'review:2026-12-08' AND state = 'sent'`)).toBeFalsy();
    await saveNotifySettings(t.db, userId, settings());
  });

  it('the agenda and review move when you change their time or your zone (a pending one isn’t left at the old time)', async () => {
    const s = settings({ agenda: { on: true, at: '07:30' }, review: { on: true, at: '21:00' } });
    at('2026-12-10T13:00:00Z'); // 08:00 New York
    await plan(s);
    const review = () => t.db.one<{ fire_at: string; state: string }>(`SELECT fire_at, state FROM notifications WHERE dedupe_key = 'review:2026-12-10'`);
    expect(await review()).toEqual({ fire_at: '2026-12-11T02:00:00.000Z', state: 'pending' });
    // an earlier review
    await plan({ ...s, review: { on: true, at: '20:00' } });
    expect(await review()).toEqual({ fire_at: '2026-12-11T01:00:00.000Z', state: 'pending' });
    // travelling: 20:00 is now London's
    await t.db.query(`UPDATE users SET current_tz = 'Europe/London' WHERE id = $1`, [userId]);
    await plan({ ...s, review: { on: true, at: '20:00' } });
    expect(await review()).toEqual({ fire_at: '2026-12-10T20:00:00.000Z', state: 'pending' });
    await t.db.query(`UPDATE users SET current_tz = 'America/New_York' WHERE id = $1`, [userId]);
    await t.db.query(`DELETE FROM notifications WHERE category IN ('agenda','review')`);
  });
});
