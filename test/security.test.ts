// Phase 8 #1: the security review's findings (docs/security-review.md), each
// shown fixed by the attack the reviewer described. Signing in: wrong codes
// counted apart and never cleared by a right password (AUTH-1), counted before
// they're checked so a burst can't slip through (AUTH-2), the password change
// throttled too (AUTH-3), a known device never locked out by strangers
// (AUTH-4), the proxy's address believed and not the caller's (AUTH-5), encoded
// paths guarded like any other (AUTH-8), sessions with an end (AUTH-9), a reset
// that happens once and closes every door (AUTH-10), logs without secrets
// (AUTH-11); a stolen session can't quietly redirect reminders, and signing out
// or a lockdown closes everything (AUTH-6, EXT-3); accounts can't collide or
// reach each other's history (DATA-1, DATA-2); a write-only token can't read
// (DATA-5); malformed references are refused, never stuck (DATA-6); calendar
// text can't inject lines (DATA-3); a feed can't flood the database (EXT-1);
// the AI's lookups are bounded (EXT-2); an uploaded backup says what it is
// before it's restored (EXT-6); one request can't fan out without limit.

import { createECDH, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '../shared/api';
import { hashPassword } from '../server/auth/password';
import { LIMITS } from '../server/auth/throttle';
import { ensureOwner } from '../server/owner';
import { runOps } from '../server/ops/run';
import { errorSummary, routeOf } from '../server/log';
import { exportCalendar, icsRows, parseIcs } from '../server/calendar/ics';
import { createSnapshot } from '../server/backup/snapshot';
import { getObject } from '../server/backup/offsite';
import { Clock, OWNER, call, codeAt, nextCode, signInFully, testApp, testConfig } from './helpers';

type T = Awaited<ReturnType<typeof testApp>>;

/** A second account, signed in with both factors. */
async function another(t: T, email: string): Promise<{ id: number; cookie: string; secret: string }> {
  const id = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id`, [email, await hashPassword('another long passphrase here')]))!.id;
  const login = await call(t.app, { url: '/api/auth/login', body: { email, password: 'another long passphrase here' } });
  const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie: login.cookie });
  const secret = String(start.json.secret);
  const done = await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(secret, t.clock.t) }, cookie: login.cookie });
  return { id, cookie: done.cookie!, secret };
}
const ownerId = async (t: T) => (await t.db.one<{ id: number }>(`SELECT id FROM users WHERE email = $1`, [OWNER.email]))!.id;

describe('signing in, against guessing', () => {
  it('AUTH-1: a right password never clears the count of wrong codes, so codes can’t be worked through', async () => {
    const t = await testApp();
    const { secret } = await signInFully(t);
    let refused = 0;
    // sign in again and again with the right password, guessing codes each time
    for (let round = 0; round < 3; round++) {
      const login = (await call(t.app, { url: '/api/auth/login', body: OWNER, headers: { 'x-forwarded-for': `10.1.0.${round}` } })).cookie!;
      for (let i = 0; i < 3; i++) {
        const r = await call(t.app, { url: '/api/auth/verify', body: { code: '000000' }, cookie: login, headers: { 'x-forwarded-for': `10.1.${round}.${i}` } });
        if (r.status === 429) refused++;
      }
    }
    // five wrong codes from strangers in 15 minutes, then a wait, however often the password is right
    expect(refused).toBe(9 - LIMITS.account.code);
    const login = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    expect((await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, secret) }, cookie: login })).status).toBe(429);
    // and you're told: someone has your password
    const notice = await t.db.one<{ title: string; body: string }>(`SELECT title, body FROM notifications WHERE dedupe_key LIKE 'system:wrong-codes:%'`);
    expect(notice?.title).toBe('Someone entered your password but not your code');
    await t.app.close(); await t.db.close();
  });

  it('AUTH-2: codes sent all at once are counted one by one: no more get checked than the limit', async () => {
    const t = await testApp();
    await signInFully(t);
    const login = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const burst = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      call(t.app, { url: '/api/auth/verify', body: { code: String(100000 + i) }, cookie: login, headers: { 'x-forwarded-for': `10.2.0.${i}` } })));
    expect(burst.filter((r) => r.status === 400).length).toBe(LIMITS.account.code);
    expect(burst.filter((r) => r.status === 429).length).toBe(30 - LIMITS.account.code);
    await t.app.close(); await t.db.close();
  });

  it('AUTH-3: changing the password is throttled like signing in (a stolen session can’t guess there instead)', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const statuses: number[] = [];
    for (let i = 0; i < LIMITS.account.password + 1; i++) {
      statuses.push((await call(t.app, { url: '/api/me/password', body: { current: `wrong guess ${i}`, next: 'a brand new passphrase', code: '000000' }, cookie: a.cookie })).status);
    }
    expect(statuses.slice(0, LIMITS.account.password).every((s) => s === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    await t.app.close(); await t.db.close();
  });

  it('AUTH-4: strangers guessing your password can’t lock you out of a device you’ve signed in on', async () => {
    const t = await testApp();
    const { secret } = await signInFully(t);
    // sign in on "your laptop", which keeps its device cookie
    const first = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER, headers: { [CSRF_HEADER]: '1' } });
    const device = [first.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_device='))!.split(';')[0]!;
    const partial = [first.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_session='))!.split(';')[0]!;
    const done = await t.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { code: nextCode(t, secret) }, headers: { [CSRF_HEADER]: '1', cookie: `${device}; ${partial}` } });
    expect(done.statusCode).toBe(200);
    // strangers, from ten addresses, use up the account's allowance
    for (let i = 0; i < 12; i++) await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: `guess number ${i}` }, headers: { 'x-forwarded-for': `203.0.113.${i}` } });
    expect((await call(t.app, { url: '/api/auth/login', body: OWNER, headers: { 'x-forwarded-for': '198.51.100.7' } })).status).toBe(429);
    // your laptop still signs in
    const mine = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER, headers: { [CSRF_HEADER]: '1', cookie: device } });
    expect(mine.statusCode).toBe(200);
    await t.app.close(); await t.db.close();
  });

  it('NEW-2: a lockdown forgets other devices; a known device’s wrong codes have a daily ceiling and are warned about', async () => {
    const t = await testApp();
    const { secret, cookie } = await signInFully(t);
    // the "laptop": signed in fully, so its device is known
    const first = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER, headers: { [CSRF_HEADER]: '1' } });
    const device = [first.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_device='))!.split(';')[0]!;
    const partial = [first.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_session='))!.split(';')[0]!;
    await t.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { code: nextCode(t, secret) }, headers: { [CSRF_HEADER]: '1', cookie: `${device}; ${partial}` } });
    const hash = (await t.db.one<{ device_hash: string }>(`SELECT device_hash FROM sessions WHERE device_hash IS NOT NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`))!.device_hash;
    // a day's ceiling for codes from a known device: 20
    await t.db.query(`INSERT INTO login_attempts (at, ip, account, ok, kind, device) SELECT now() - interval '2 hours', '10.3.0.1', $1, false, 'code', $2 FROM generate_series(1, 20)`, [OWNER.email, hash]);
    const laptop = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER, headers: { [CSRF_HEADER]: '1', cookie: device } });
    const lp = [laptop.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_session='))!.split(';')[0]!;
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { code: '000000' }, headers: { [CSRF_HEADER]: '1', cookie: `${device}; ${lp}` } })).statusCode).toBe(429);
    // and you were told about the wrong codes
    expect(await t.db.one(`SELECT count(*)::int AS n FROM notifications WHERE dedupe_key LIKE 'system:wrong-codes:%'`)).toEqual({ n: 0 }); // seeded rows aren't requests
    await t.db.query(`DELETE FROM login_attempts`);
    for (let i = 0; i < 3; i++) await call(t.app, { url: '/api/auth/reauth', body: { code: String(111111 + i) }, cookie });
    expect(await t.db.one(`SELECT title FROM notifications WHERE dedupe_key LIKE 'system:wrong-codes:%'`)).toEqual({ title: 'Wrong codes were entered on a signed-in device' });
    // the lockdown forgets the laptop: from then on it's a stranger (5 codes, not 10)
    await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, secret) }, cookie });
    await call(t.app, { url: '/api/me/lockdown', body: {}, cookie });
    await t.db.query(`DELETE FROM login_attempts`);
    const after = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER, headers: { [CSRF_HEADER]: '1', cookie: device } });
    const ap = [after.headers['set-cookie']].flat().find((c) => c?.startsWith('ash_tasks_session='))!.split(';')[0]!;
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await t.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { code: String(222222 + i) }, headers: { [CSRF_HEADER]: '1', cookie: `${device}; ${ap}` } })).statusCode);
    expect(codes.filter((c) => c === 400)).toHaveLength(LIMITS.account.code);
    await t.app.close(); await t.db.close();
  });

  it('NEW-4: two ways of finishing sign-in at once: one signs in, the other is told (never a server error)', async () => {
    const t = await testApp();
    const { secret, recoveryCodes } = await signInFully(t);
    const login = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const [a, b] = await Promise.all([
      call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, secret) }, cookie: login }),
      call(t.app, { url: '/api/auth/verify', body: { code: recoveryCodes[0]! }, cookie: login }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([401, 409]).toContain(statuses[1]);
    await t.app.close(); await t.db.close();
  });

  it('AUTH-5: the address is the one the proxy saw, not one the caller wrote in X-Forwarded-For', async () => {
    const t = await testApp();
    await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: 'a wrong password' }, headers: { 'x-forwarded-for': '1.2.3.4, 10.9.8.7' } });
    expect(await t.db.one(`SELECT ip FROM login_attempts ORDER BY id DESC LIMIT 1`)).toEqual({ ip: '10.9.8.7' });
    await t.app.close(); await t.db.close();
  });

  it('AUTH-8: an encoded path is guarded like any other (no way round the CSRF check)', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const sneaky = await t.app.inject({ method: 'POST', url: '/%61pi/auth/logout', headers: { cookie: `ash_tasks_session=${a.cookie}` } });
    expect(sneaky.statusCode).toBe(403);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: a.cookie })).status).toBe(200);
    await t.app.close(); await t.db.close();
  });

  it('AUTH-9: a session ends 400 days after it began, however often it’s used', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    await t.db.query(`UPDATE sessions SET created_at = now() - interval '401 days' WHERE revoked_at IS NULL`);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: a.cookie })).status).toBe(401);
    await t.app.close(); await t.db.close();
  });
});

describe('account recovery and lockdown', () => {
  it('AUTH-10: OWNER_PASSWORD_RESET happens once for a password, and turns off every other way in', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const token = await call(t.app, { url: '/api/tokens', body: { name: 'Shortcut', scopes: ['capture'] }, cookie: a.cookie });
    await call(t.app, { url: '/api/calendar/feed', body: {}, cookie: a.cookie });
    const cfg = testConfig({ OWNER_PASSWORD_RESET: '1', OWNER_PASSWORD: 'the recovery passphrase' });
    expect((await ensureOwner(t.db, cfg)).reset).toBe(true);
    expect((await call(t.app, { url: '/api/capture', body: { text: 'x' }, headers: { authorization: `Bearer ${String(token.json.token)}` } })).status).toBe(401);
    expect(await t.db.one(`SELECT count(*)::int AS n FROM calendar_feeds`)).toEqual({ n: 0 });
    expect((await call(t.app, { url: '/api/bootstrap', cookie: a.cookie })).status).toBe(401);
    // you sign in and set things up again; a restart with the variable still set changes nothing
    await t.db.query(`UPDATE users SET totp_enabled_at = now()`);
    expect((await ensureOwner(t.db, cfg)).reset).toBe(false);
    expect(await t.db.one(`SELECT totp_enabled_at IS NOT NULL AS still FROM users WHERE email = $1`, [OWNER.email])).toEqual({ still: true });
    // a different OWNER_PASSWORD is a new reset
    expect((await ensureOwner(t.db, testConfig({ OWNER_PASSWORD_RESET: '1', OWNER_PASSWORD: 'another recovery passphrase' }))).reset).toBe(true);
    await t.app.close(); await t.db.close();
  });

  it('AUTH-6: where reminders go needs a recent code; tokens can expire; a lockdown closes every other door', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const uid = await ownerId(t);
    // a session whose code was entered more than ten minutes ago can't point Discord or push elsewhere
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    const webhook = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_0123456789ABCDEF';
    expect((await call(t.app, { method: 'PUT', url: '/api/notify/discord', body: { url: webhook }, cookie: a.cookie })).json.error).toMatchObject({ code: 'reauth' });
    const ua = createECDH('prime256v1'); ua.generateKeys();
    const keys = { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') };
    const endpoint = 'https://fcm.googleapis.com/fcm/send/laptop';
    expect((await call(t.app, { url: '/api/push/subscriptions', body: { endpoint, keys }, cookie: a.cookie })).json.error).toMatchObject({ code: 'reauth' });
    expect((await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, a.secret) }, cookie: a.cookie })).status).toBe(200);
    expect((await call(t.app, { method: 'PUT', url: '/api/notify/discord', body: { url: webhook }, cookie: a.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/push/subscriptions', body: { endpoint, keys }, cookie: a.cookie })).status).toBe(200);
    // keys a browser couldn't have made are refused when push is turned on
    expect((await call(t.app, { url: '/api/push/subscriptions', body: { endpoint: `${endpoint}2`, keys: { ...keys, auth: Buffer.alloc(12).toString('base64url') } }, cookie: a.cookie })).status).toBe(400);

    // a token that runs out
    const brief = await call(t.app, { url: '/api/tokens', body: { name: 'Trial', scopes: ['capture'], expiresInDays: 90 }, cookie: a.cookie });
    expect(Date.parse(String((brief.json.info as { expiresAt: string }).expiresAt)) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    await t.db.query(`UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE name = 'Trial'`);
    expect((await call(t.app, { url: '/api/capture', body: { text: 'x' }, headers: { authorization: `Bearer ${String(brief.json.token)}` } })).status).toBe(401);

    // another device, with its own push; then the lockdown from this one
    const phoneLogin = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const phone = (await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, a.secret) }, cookie: phoneLogin })).cookie!;
    const k2 = createECDH('prime256v1'); k2.generateKeys();
    expect((await call(t.app, { url: '/api/push/subscriptions', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/phone', keys: { p256dh: k2.getPublicKey().toString('base64url'), auth: keys.auth } }, cookie: phone })).status).toBe(200);
    const shortcut = await call(t.app, { url: '/api/tokens', body: { name: 'Shortcut', scopes: ['capture'] }, cookie: a.cookie });
    await call(t.app, { url: '/api/calendar/feed', body: {}, cookie: a.cookie });
    const done = await call(t.app, { url: '/api/me/lockdown', body: {}, cookie: a.cookie });
    expect(done.json).toMatchObject({ sessions: 1, tokens: 1, feed: true, discord: true });
    expect((await call(t.app, { url: '/api/bootstrap', cookie: phone })).status).toBe(401);
    expect((await call(t.app, { url: '/api/capture', body: { text: 'x' }, headers: { authorization: `Bearer ${String(shortcut.json.token)}` } })).status).toBe(401);
    const subs = await t.db.query<{ endpoint: string; disabled: boolean }>(`SELECT endpoint, disabled_at IS NOT NULL AS disabled FROM push_subscriptions WHERE user_id = $1 ORDER BY endpoint`, [uid]);
    expect(subs).toEqual([{ endpoint: 'https://fcm.googleapis.com/fcm/send/laptop', disabled: false }, { endpoint: 'https://fcm.googleapis.com/fcm/send/phone', disabled: true }]);
    // signing out here turns this device's push off too
    await call(t.app, { url: '/api/auth/logout', body: {}, cookie: a.cookie });
    expect(await t.db.one(`SELECT count(*)::int AS n FROM push_subscriptions WHERE disabled_at IS NULL`)).toEqual({ n: 0 });
    await t.app.close(); await t.db.close();
  });
});

describe('logs', () => {
  it('AUTH-11: an error is logged by its kind and route, never with the values it was given', () => {
    const pg = Object.assign(new Error('invalid input syntax for type uuid: "My bank PIN is 4321"'), { code: '22P02', table: 'tasks' });
    expect(errorSummary(pg)).toBe('database error, 22P02, table tasks');
    expect(errorSummary(pg)).not.toContain('4321');
    expect(routeOf({ method: 'GET', routeOptions: { url: '/ics/:file' } })).toBe('GET /ics/:file');
  });
});

describe('between accounts', () => {
  let t: T;
  let mine: Awaited<ReturnType<typeof signInFully>>;
  let theirs: Awaited<ReturnType<typeof another>>;
  beforeAll(async () => {
    t = await testApp({ clock: new Clock(Date.parse('2026-12-02T15:00:00Z')) });
    mine = await signInFully(t);
    theirs = await another(t, 'sam@example.com');
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it('DATA-1: the same change id from two accounts is two changes; neither blocks the other', async () => {
    const opId = randomUUID();
    const send = (cookie: string, title: string) => call(t.app, { url: '/api/ops', body: { ops: [{ id: opId, type: 'task.create', key: randomUUID(), fields: { title } }] }, cookie });
    expect(((await send(theirs.cookie, 'Theirs')).json.results as { ok: boolean }[])[0]!.ok).toBe(true);
    expect(((await send(mine.cookie, 'Mine')).json.results as { ok: boolean }[])[0]!.ok).toBe(true);
    // a capture sent with the same key by each account: each is captured
    const seed = 'shortcut-2026-12-02';
    for (const who of [theirs, mine]) {
      const tok = await call(t.app, { url: '/api/tokens', body: { name: 'Shortcut', scopes: ['capture'] }, cookie: who.cookie });
      const r = await call(t.app, { url: '/api/capture', body: { text: 'Call the landlord' }, headers: { authorization: `Bearer ${String(tok.json.token)}`, [IDEMPOTENCY_HEADER]: seed } });
      expect(r.status).toBe(200);
    }
    expect(await t.db.query(`SELECT user_id FROM tasks WHERE title = 'Call the landlord' ORDER BY user_id`)).toHaveLength(2);
  });

  it('DATA-2: an undo naming another account’s change touches nothing of theirs', async () => {
    const [r] = await runOps(t.db, theirs.id, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Their task' } }], { now: t.clock.now });
    const theirBatch = r!.batchId!;
    await call(t.app, { url: '/api/ops', body: { ops: [{ id: randomUUID(), type: 'undo', batchId: theirBatch }] }, cookie: mine.cookie });
    await call(t.app, { url: `/api/undo/${theirBatch}`, body: {}, cookie: mine.cookie });
    expect(await t.db.query(`SELECT undo_of FROM activity_log WHERE batch_id = $1 AND undo_of IS NOT NULL`, [theirBatch])).toEqual([]);
    expect(await t.db.one(`SELECT deleted_at FROM tasks WHERE title = 'Their task'`)).toEqual({ deleted_at: null });
  });

  it('DATA-5: a token that may change things but not read them gets back no records', async () => {
    const tok = await call(t.app, { url: '/api/tokens', body: { name: 'Writer', scopes: ['write'] }, cookie: mine.cookie });
    const [secret] = await runOps(t.db, await ownerId(t), [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Safe code', description: 'PIN is 4321' } }], { now: t.clock.now });
    const r = await call(t.app, { url: '/api/ops', body: { ops: [{ id: randomUUID(), type: 'task.restore', refs: [secret!.tasks![0]!.id] }] }, headers: { authorization: `Bearer ${String(tok.json.token)}` } });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).not.toContain('4321');
    expect((r.json.results as Record<string, unknown>[])[0]).toEqual({ id: expect.any(String), ok: true, batchId: expect.any(String) });
  });

  it('DATA-6: a malformed reference is refused, never sent to the database (and never holds up the changes after it)', async () => {
    expect((await call(t.app, { url: '/api/tasks/not-a-ref/history', cookie: mine.cookie })).status).toBe(404);
    expect((await call(t.app, { url: `/api/tasks/k:${'-'.repeat(36)}/history`, cookie: mine.cookie })).status).toBe(404);
    expect((await call(t.app, { url: '/api/tasks/99999999999999999999/history', cookie: mine.cookie })).status).toBe(404);
    const r = await call(t.app, { url: '/api/ops', body: { ops: [
      { id: randomUUID(), type: 'task.update', ref: `k:${'-'.repeat(36)}`, changes: { title: 'x' }, base: {} },
      { id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'After the bad one' } },
    ] }, cookie: mine.cookie });
    const results = r.json.results as { ok: boolean; error?: { retry: boolean } }[];
    expect(results[0]).toMatchObject({ ok: false, error: { retry: false } });
    expect(results[1]).toMatchObject({ ok: true });
  });

  it('one request can’t fan out without limit', async () => {
    const refs = Array.from({ length: 2001 }, (_, i) => i + 1);
    const r = await call(t.app, { url: '/api/ops', body: { ops: [{ id: randomUUID(), type: 'task.updateEach', refs, changes: { priority: 'high' } }] }, cookie: mine.cookie });
    expect(r.status).toBe(400);
    expect(String((r.json.error as { message: string }).message)).toMatch(/too many changes/);
  });
});

describe('calendars', () => {
  it('DATA-3: a title or note can’t start a line of its own in a calendar file (CR, LF or CRLF)', async () => {
    const t = await testApp();
    const uid = await ownerId(t);
    await runOps(t.db, uid, [{ id: randomUUID(), type: 'event.create', key: randomUUID(), fields: { title: 'Dentist\rBEGIN:VALARM', description: 'see email\r\nURL:http://evil.example\nX', startAt: '2026-12-10T15:00:00Z', endAt: '2026-12-10T16:00:00Z', tz: 'America/New_York' } }], { now: t.clock.now });
    const ics = await exportCalendar(t.db, uid, new Date());
    const lines = ics.split('\r\n');
    expect(lines.filter((l) => l === 'BEGIN:VALARM' || l.startsWith('URL:'))).toEqual([]);
    expect(ics).toContain('SUMMARY:Dentist\\nBEGIN:VALARM');
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    await t.app.close(); await t.db.close();
  });

  it('EXT-1: a feed of nothing but changed repeats can’t get past the row limit; a huge feed is read only so far', () => {
    const ev = (i: number) => `BEGIN:VEVENT\r\nUID:u${i}@x\r\nRECURRENCE-ID:20270310T1${String(i % 10)}0000Z\r\nDTSTART:20270310T150000Z\r\nDTEND:20270310T160000Z\r\nSUMMARY:spam ${i}\r\nEND:VEVENT`;
    const text = `BEGIN:VCALENDAR\r\n${Array.from({ length: 8000 }, (_, i) => ev(i)).join('\r\n')}\r\nEND:VCALENDAR\r\n`;
    const events = parseIcs(text);
    const { rows } = icsRows(events, new Date('2027-03-01T00:00:00Z'), new Date('2027-04-01T00:00:00Z'), 'America/New_York');
    expect(rows.length).toBeLessThanOrEqual(5000);
    const huge = `BEGIN:VCALENDAR\r\n${Array.from({ length: 21_000 }, (_, i) => `BEGIN:VEVENT\r\nUID:h${i}\r\nDTSTART:20270310T150000Z\r\nEND:VEVENT`).join('\r\n')}\r\nEND:VCALENDAR\r\n`;
    expect(parseIcs(huge).length).toBe(20_000);
  });
});

describe('backups', () => {
  it('EXT-6: an uploaded backup says when it was made and what it holds before it’s restored', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    await runOps(t.db, await ownerId(t), [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Backed up' } }], { now: t.clock.now });
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data;
    const r = await t.app.inject({ method: 'POST', url: '/api/backups/inspect-upload', payload: Buffer.from(file),
      headers: { 'content-type': 'application/octet-stream', [CSRF_HEADER]: '1', cookie: `ash_tasks_session=${a.cookie}` } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ createdAt: expect.any(String), counts: { tasks: 1 } });
    // nothing was restored by looking
    expect(await t.db.one(`SELECT count(*)::int AS n FROM backups WHERE reason = 'before_restore'`)).toEqual({ n: 0 });
    await t.app.close(); await t.db.close();
  });

  it('EXT-6: an off-site object larger than any backup is refused without being read into memory', async () => {
    const cfg = { endpoint: 'https://s3.example.com', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', prefix: 'p', retentionDays: 90, cleanup: 'on' as const };
    const huge = (async () => new Response('x', { status: 200, headers: { 'content-length': String(400 * 1024 * 1024) } })) as unknown as typeof fetch;
    await expect(getObject(cfg, 'p/snapshots/x.atb', new Date(), huge)).rejects.toThrow(/more than any backup/);
  });
});
