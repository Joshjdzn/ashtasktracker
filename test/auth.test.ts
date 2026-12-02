// Phase 0 acceptance 1–4: the account, sign-in with mandatory two-step
// verification, throttling that survives a restart, and devices.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../server/app';
import { ensureOwner } from '../server/owner';
import { Clock, OWNER, call, codeAt, freshDb, nextCode, signInFully, testApp, testConfig } from './helpers';
import type { Db } from '../server/db/db';

describe('the account', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });
  afterAll(async () => { await db.close(); });

  it('is created once from OWNER_EMAIL / OWNER_PASSWORD, and a second start creates nothing', async () => {
    const config = testConfig();
    expect(await ensureOwner(db, config)).toEqual({ created: true, reset: false });
    expect(await ensureOwner(db, config)).toEqual({ created: false, reset: false });
    expect((await db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM users`))?.n).toBe(1);
  });
  it('refuses to start in production with no account and no owner variables', async () => {
    const empty = await freshDb();
    const config = { ...testConfig(), ownerEmail: null, ownerPassword: null };
    await expect(ensureOwner(empty, config)).rejects.toThrow(/OWNER_EMAIL and OWNER_PASSWORD/);
    await empty.close();
  });
});

describe('signing in', () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => { t = await testApp(); });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it('refuses a wrong password without saying whether the email exists', async () => {
    const wrong = await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: 'nope nope nope' } });
    const unknown = await call(t.app, { url: '/api/auth/login', body: { email: 'who@example.com', password: 'nope nope nope' } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.json).toEqual(unknown.json);
  });

  it('requires enrolling two-step verification before anything else is reachable', async () => {
    const login = await call(t.app, { url: '/api/auth/login', body: OWNER });
    expect(login.json.stage).toBe('needs_enrolment');
    const cookie = login.cookie!;
    expect((await call(t.app, { url: '/api/auth/status', cookie })).json.stage).toBe('needs_enrolment');
    const boot = await call(t.app, { url: '/api/bootstrap', cookie });
    expect(boot.status).toBe(401);
    expect(boot.json).toMatchObject({ error: { code: 'needs_enrolment' } });

    const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie });
    expect(start.json.uri).toMatch(/^otpauth:\/\/totp\/Ash%20Tasks%3Aowner%40example\.com\?secret=/);
    expect(String(start.json.qrSvg)).toContain('<svg');
    const secret = String(start.json.secret);
    const bad = await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: '000000' }, cookie });
    expect(bad.status).toBe(400);
    const ok = await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(secret, t.clock.t) }, cookie });
    expect(ok.status).toBe(200);
    expect(ok.json.recoveryCodes).toHaveLength(10);
    // finishing sign-in issues a new session: the password-only token is finished (a planted token never gets signed in)
    expect(ok.cookie).toBeTruthy();
    expect(ok.cookie).not.toBe(cookie);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: ok.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/bootstrap', cookie })).status).toBe(401);
  });

  it('asks for a code on the next sign-in, refuses a replayed code, and accepts each recovery code once', async () => {
    const t2 = await testApp();
    const { secret, recoveryCodes } = await signInFully(t2);
    const used = codeAt(secret, t2.clock.t); // the code enrolment just consumed

    const login = await call(t2.app, { url: '/api/auth/login', body: OWNER });
    expect(login.json.stage).toBe('needs_code');
    const cookie = login.cookie!;
    expect((await call(t2.app, { url: '/api/auth/verify', body: { code: used }, cookie })).status).toBe(400); // replay
    expect((await call(t2.app, { url: '/api/auth/verify', body: { code: nextCode(t2, secret) }, cookie })).status).toBe(200);

    const again = (await call(t2.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const rc = recoveryCodes[3]!;
    const first = await call(t2.app, { url: '/api/auth/verify', body: { code: rc.toUpperCase() }, cookie: again });
    expect(first.status).toBe(200);
    expect(first.json.usedRecoveryCode).toBe(true);
    const third = (await call(t2.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    expect((await call(t2.app, { url: '/api/auth/verify', body: { code: rc }, cookie: third })).status).toBe(400);
    const boot = await call(t2.app, { url: '/api/bootstrap', cookie: first.cookie });
    expect(boot.json.me).toMatchObject({ recoveryCodesLeft: 9, totpEnabled: true });
    await t2.app.close(); await t2.db.close();
  });
});

describe('throttling', () => {
  it('blocks the 11th wrong password from one address for 15 minutes, and survives a restart', async () => {
    const t = await testApp();
    for (let i = 0; i < 10; i++) {
      expect((await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: `wrong-${i}-wrong` } })).status).toBe(401);
    }
    const blocked = await call(t.app, { url: '/api/auth/login', body: OWNER });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(800);
    expect(String((blocked.json.error as { message: string }).message)).toMatch(/Wait 15 minutes/);

    // a restart: a new app on the same database still refuses
    await t.app.close();
    const restarted = await buildApp({ db: t.db, config: testConfig(), now: new Clock().now });
    expect((await call(restarted, { url: '/api/auth/login', body: OWNER })).status).toBe(429);
    // after the window, the right password works again
    await t.db.query(`UPDATE login_attempts SET at = at - interval '16 minutes'`);
    expect((await call(restarted, { url: '/api/auth/login', body: OWNER })).status).toBe(200);
    await restarted.close(); await t.db.close();
  });

  it('counts wrong codes too, per account', async () => {
    const t = await testApp();
    const { secret } = await signInFully(t);
    const login = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    // ten wrong codes, each from a different address, so only the per-account limit can trip
    for (let i = 0; i < 10; i++) await call(t.app, { url: '/api/auth/verify', body: { code: '000000' }, cookie: login, headers: { 'x-forwarded-for': `10.0.0.${i}` } });
    // even the right code is refused while the account waits
    const blocked = await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, secret) }, cookie: login, headers: { 'x-forwarded-for': '10.9.9.9' } });
    expect(blocked.status).toBe(429);
    await t.app.close(); await t.db.close();
  });
});

describe('devices', () => {
  it('lists sessions, revokes one (that browser is signed out), and signs out everywhere else', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const bLogin = (await call(t.app, { url: '/api/auth/login', body: OWNER, headers: { 'user-agent': 'Phone Safari' } })).cookie!;
    const b = (await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, a.secret) }, cookie: bLogin, headers: { 'user-agent': 'Phone Safari' } })).cookie!;
    const cLogin = (await call(t.app, { url: '/api/auth/login', body: OWNER, headers: { 'user-agent': 'Laptop Firefox' } })).cookie!;
    const c = (await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, a.secret) }, cookie: cLogin })).cookie!;

    const list = await call(t.app, { url: '/api/sessions', cookie: a.cookie });
    const sessions = list.json.sessions as { id: string; current: boolean; userAgent: string }[];
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);

    const phone = sessions.find((s) => s.userAgent === 'Phone Safari')!;
    expect((await call(t.app, { method: 'DELETE', url: `/api/sessions/${phone.id}`, cookie: a.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: b })).status).toBe(401);

    expect((await call(t.app, { url: '/api/sessions/revoke-others', body: {}, cookie: a.cookie })).json.signedOut).toBe(1);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: c })).status).toBe(401);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: a.cookie })).status).toBe(200);

    expect((await call(t.app, { url: '/api/auth/logout', body: {}, cookie: a.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: a.cookie })).status).toBe(401);
    await t.app.close(); await t.db.close();
  });
});

describe('password and recovery', () => {
  it('changes the password with the current one and a code, signing other devices out', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const other = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const weak = await call(t.app, { url: '/api/me/password', body: { current: OWNER.password, next: 'short', code: nextCode(t, a.secret) }, cookie: a.cookie });
    expect(weak.status).toBe(400);
    const ok = await call(t.app, { url: '/api/me/password', body: { current: OWNER.password, next: 'a new long passphrase', code: nextCode(t, a.secret) }, cookie: a.cookie });
    expect(ok.status).toBe(200);
    expect((await call(t.app, { url: '/api/auth/status', cookie: other })).json.stage).toBe('signed_out');
    expect((await call(t.app, { url: '/api/auth/login', body: OWNER })).status).toBe(401);
    expect((await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: 'a new long passphrase' } })).status).toBe(200);
    await t.app.close(); await t.db.close();
  });

  it('after SESSION_SECRET changes, a recovery code still signs in (the app’s codes can’t be checked; nothing fails)', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const moved = await testApp({ db: t.db, clock: t.clock, config: testConfig({ SESSION_SECRET: 'r'.repeat(48) }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const login = await call(moved.app, { url: '/api/auth/login', body: OWNER });
    expect(login.json.stage).toBe('needs_code');
    const code = await call(moved.app, { url: '/api/auth/verify', body: { code: nextCode(t, a.secret) }, cookie: login.cookie });
    expect(code.status).toBe(400);
    const rc = await call(moved.app, { url: '/api/auth/verify', body: { code: a.recoveryCodes[0] }, cookie: login.cookie });
    expect(rc.status).toBe(200);
    expect((await call(moved.app, { url: '/api/auth/status', cookie: rc.cookie })).json.stage).toBe('signed_in');
    expect(warn.mock.calls.flat().join(' ')).toMatch(/authenticator secret could not be opened/);
    warn.mockRestore();
    await moved.app.close(); await t.app.close(); await t.db.close();
  });

  it('moves to a new authenticator app: after a code from it matches, its codes work and the old app’s don’t; recovery codes stay', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    expect((await call(t.app, { url: '/api/me/authenticator/start', body: {} })).status).toBe(401);
    const start = await call(t.app, { url: '/api/me/authenticator/start', body: {}, cookie: a.cookie });
    expect(start.status).toBe(200);
    const fresh = String(start.json.secret);
    // a wrong code changes nothing
    expect((await call(t.app, { url: '/api/me/authenticator/confirm', body: { code: '000000' }, cookie: a.cookie })).status).toBe(400);
    expect((await call(t.app, { url: '/api/me/authenticator/confirm', body: { code: codeAt(fresh, t.clock.t) }, cookie: a.cookie })).status).toBe(200);
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE dedupe_key LIKE 'system:authenticator-moved:%'`))!.n).toBe(1);
    // signing in again: the old app's code is refused, the new one's works
    const login = await call(t.app, { url: '/api/auth/login', body: OWNER });
    expect((await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, a.secret) }, cookie: login.cookie })).status).toBe(400);
    expect((await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, fresh) }, cookie: login.cookie })).status).toBe(200);
    expect((await t.db.one<{ n: number }>(`SELECT jsonb_array_length(recovery_codes)::int AS n FROM users`))!.n).toBe(10);
    // only with a second factor just given
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '2 hours'`);
    expect((await call(t.app, { url: '/api/me/authenticator/start', body: {}, cookie: a.cookie })).status).toBe(403);
    await t.app.close(); await t.db.close();
  });

  it('after SESSION_SECRET changes: in with a recovery code, move the app, and codes work again', async () => {
    const t = await testApp();
    const a = await signInFully(t);
    const moved = await testApp({ db: t.db, clock: t.clock, config: testConfig({ SESSION_SECRET: 'q'.repeat(48) }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const login = await call(moved.app, { url: '/api/auth/login', body: OWNER });
    const rc = await call(moved.app, { url: '/api/auth/verify', body: { code: a.recoveryCodes[1] }, cookie: login.cookie });
    const start = await call(moved.app, { url: '/api/me/authenticator/start', body: {}, cookie: rc.cookie });
    expect((await call(moved.app, { url: '/api/me/authenticator/confirm', body: { code: codeAt(String(start.json.secret), t.clock.t) }, cookie: rc.cookie })).status).toBe(200);
    const again = await call(moved.app, { url: '/api/auth/login', body: OWNER });
    expect((await call(moved.app, { url: '/api/auth/verify', body: { code: nextCode(t, String(start.json.secret)) }, cookie: again.cookie })).status).toBe(200);
    warn.mockRestore();
    await moved.app.close(); await t.app.close(); await t.db.close();
  });

  it('OWNER_PASSWORD_RESET restores the env password and clears two-step verification', async () => {
    const t = await testApp();
    await signInFully(t);
    const reset = await ensureOwner(t.db, testConfig({ OWNER_PASSWORD_RESET: '1', OWNER_PASSWORD: 'the recovery passphrase' }));
    expect(reset.reset).toBe(true);
    const login = await call(t.app, { url: '/api/auth/login', body: { email: OWNER.email, password: 'the recovery passphrase' } });
    expect(login.json.stage).toBe('needs_enrolment');
    await t.app.close(); await t.db.close();
  });
});

describe('trusted devices', () => {
  it('keep a trusted device signed in for 90 days from its last use, and anything else for 12 hours', async () => {
    const t = await testApp();
    const { secret } = await signInFully(t); // signInFully keeps the default: trusted
    const trusted = await t.db.one<{ days: number; trusted: boolean }>(`SELECT trusted, extract(epoch FROM expires_at - now()) / 86400 AS days FROM sessions ORDER BY created_at DESC LIMIT 1`);
    expect(trusted?.trusted).toBe(true);
    expect(trusted!.days).toBeGreaterThan(89);
    expect(trusted!.days).toBeLessThanOrEqual(90);

    const login = await call(t.app, { url: '/api/auth/login', body: { ...OWNER, remember: false } });
    // the password alone: ten minutes to enter the code
    expect(String(login.headers['set-cookie'])).toMatch(/ash_tasks_session=[^;]+;[^,]*Max-Age=600/);
    const verified = await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, secret) }, cookie: login.cookie });
    expect(String(verified.headers['set-cookie'])).toMatch(/Max-Age=43200/);
    const brief = await t.db.one<{ hours: number; trusted: boolean }>(`SELECT trusted, extract(epoch FROM expires_at - now()) / 3600 AS hours FROM sessions ORDER BY created_at DESC LIMIT 1`);
    expect(brief?.trusted).toBe(false);
    expect(brief!.hours).toBeLessThanOrEqual(12);

    await t.app.close(); await t.db.close();
  });

  it('slides the session and refreshes the cookie when the trusted device comes back', async () => {
    const t = await testApp();
    const { cookie } = await signInFully(t);
    await t.db.query(`UPDATE sessions SET last_seen_at = now() - interval '60 days', expires_at = now() + interval '30 days'`);
    const res = await call(t.app, { url: '/api/bootstrap', cookie });
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/Max-Age=7776000/); // 90 days
    const row = await t.db.one<{ days: number }>(`SELECT extract(epoch FROM expires_at - now()) / 86400 AS days FROM sessions WHERE revoked_at IS NULL`);
    expect(row!.days).toBeGreaterThan(89);
    await t.app.close(); await t.db.close();
  });

  it('a year is a choice that needs a fresh code; going back to 90 days applies to every trusted device at once', async () => {
    const t = await testApp();
    const { cookie, secret } = await signInFully(t);
    // the last code was entered over ten minutes ago
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    const longer = await call(t.app, { url: '/api/me/trusted-days', method: 'PUT', body: { days: 365 }, cookie });
    expect(longer.status).toBe(403);
    expect(longer.json.error).toMatchObject({ code: 'reauth' });
    expect((await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, secret) }, cookie })).status).toBe(200);
    const ok = await call(t.app, { url: '/api/me/trusted-days', method: 'PUT', body: { days: 365 }, cookie });
    expect(ok.status).toBe(200);
    expect(ok.json.me).toMatchObject({ trustedDays: 365 });
    await t.db.query(`UPDATE sessions SET last_seen_at = now() - interval '2 minutes'`);
    const slid = await call(t.app, { url: '/api/bootstrap', cookie });
    expect(String(slid.headers['set-cookie'])).toMatch(/Max-Age=31536000/);

    // back to 90 days: no code needed, and a device last used 100 days ago is signed out at once
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '1 day'`);
    await t.db.query(`INSERT INTO sessions (user_id, token_hash, trusted, expires_at, last_seen_at, mfa_at)
                      SELECT user_id, '\\xdeadbeef', true, now() + interval '265 days', now() - interval '100 days', now() - interval '100 days' FROM sessions LIMIT 1`);
    const shorter = await call(t.app, { url: '/api/me/trusted-days', method: 'PUT', body: { days: 90 }, cookie });
    expect(shorter.status).toBe(200);
    const old = await t.db.one<{ alive: boolean }>(`SELECT expires_at > now() AS alive FROM sessions WHERE token_hash = '\\xdeadbeef'`);
    expect(old!.alive).toBe(false);
    expect((await call(t.app, { url: '/api/bootstrap', cookie })).status).toBe(200); // this one, just used, stays
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM activity_log WHERE entity = 'security'`))!.n).toBe(2);
    await t.app.close(); await t.db.close();
  });
});
