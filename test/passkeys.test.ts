// Phase 8 #3, R14: passkeys. Several added, named, listed with when each was
// last used, renamed and removed; adding and removing need a recent code. A
// passkey signs in on its own (both factors: user verification is required),
// stands in for the code at the code step, and confirms it's you before
// something sensitive. Refused: a challenge never issued, expired, already
// used, or issued to another account or session; a replayed answer; a counter
// that goes backwards; a removed or unknown passkey; another account's passkey;
// the wrong origin or relying party; no user verification; a registration
// answer to a sign-in. Failures are throttled. The password, the authenticator
// app and recovery codes still recover the account.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../server/auth/password';
import { LIMITS } from '../server/auth/throttle';
import { OPEN_CHALLENGES_PER_ADDRESS, OPEN_CHALLENGES_PER_MINUTE } from '../server/auth/passkeys';
import { FakePasskey } from './fake-authenticator';
import { OWNER, call, codeAt, nextCode, signInFully, testApp, testConfig } from './helpers';

const ORIGIN = 'https://tasks.example.com';
const RP = 'tasks.example.com';
type T = Awaited<ReturnType<typeof testApp>>;
type Options = { challenge: string; rp: { id?: string }; rpId?: string; allowCredentials?: { id: string }[]; excludeCredentials?: { id: string }[] };

let t: T;
let me: Awaited<ReturnType<typeof signInFully>>;
const laptop = new FakePasskey(RP, ORIGIN, false);
const phone = new FakePasskey(RP, ORIGIN, true);

/** A code typed to add a passkey: the account's next authenticator code. */
let secretOf: Record<string, string> = {};
async function add(cookie: string, pk: FakePasskey, name?: string, bend = {}) {
  const options = (await call(t.app, { url: '/api/passkeys/options', body: { code: nextCode(t, secretOf[cookie] ?? me.secret) }, cookie })).json as unknown as Options;
  return call(t.app, { url: '/api/passkeys', body: { response: pk.create(options, bend), ...(name ? { name } : {}) }, cookie });
}
// each sign-in asks from its own address (one address may only ask for a few challenges a minute)
let asked = 0;
async function loginOptions() { return (await call(t.app, { url: '/api/auth/passkey/options', body: { purpose: 'login' }, headers: { 'x-forwarded-for': `10.77.0.${++asked}` } })).json as unknown as Options; }
async function login(pk: FakePasskey, bend = {}, options?: Options) {
  return call(t.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: pk.get(options ?? await loginOptions(), bend) } });
}
async function confirm(cookie: string, pk: FakePasskey, bend = {}) {
  const options = (await call(t.app, { url: '/api/auth/passkey/options', body: { purpose: 'confirm' }, cookie })).json as unknown as Options;
  return call(t.app, { url: '/api/auth/passkey', body: { purpose: 'confirm', response: pk.get(options, bend) }, cookie });
}

beforeAll(async () => {
  t = await testApp({ config: testConfig({ PUBLIC_URL: ORIGIN }) });
  me = await signInFully(t);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('adding passkeys', () => {
  it('adds several, named and listed with how each is kept; the same one can’t be added twice', async () => {
    const a = await add(me.cookie, laptop, 'MacBook Touch ID');
    expect(a.status).toBe(200);
    const b = await add(me.cookie, phone);
    expect(b.json.passkeys).toEqual([
      { id: expect.any(Number), name: 'MacBook Touch ID', createdAt: expect.any(String), lastUsedAt: null, synced: false, backedUp: false },
      { id: expect.any(Number), name: expect.stringMatching(/^Passkey on /), createdAt: expect.any(String), lastUsedAt: null, synced: true, backedUp: true },
    ]);
    // the options tell the browser not to make another on an authenticator that has one
    const options = (await call(t.app, { url: '/api/passkeys/options', body: { code: nextCode(t, me.secret) }, cookie: me.cookie })).json as unknown as Options;
    expect(options.excludeCredentials!.map((c) => c.id).sort()).toEqual([laptop.credentialId, phone.credentialId].sort());
    expect((await call(t.app, { url: '/api/passkeys', body: { response: laptop.create(options) }, cookie: me.cookie })).status).toBe(400);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: me.cookie })).json.me).toMatchObject({ passkeys: 2 });
  });

  it('needs a code typed for it (a recent sign-in isn’t enough), its own fresh challenge, the right origin and user verification', async () => {
    const extra = new FakePasskey(RP, ORIGIN);
    // a session alone (a stolen cookie, minutes after sign-in) can't add one
    expect((await call(t.app, { url: '/api/passkeys/options', body: {}, cookie: me.cookie })).status).toBe(400);
    expect((await call(t.app, { url: '/api/passkeys/options', body: { code: '000000' }, cookie: me.cookie })).status).toBe(400);
    // an answer to a challenge that was never issued, from another site, or without user verification
    const options = (await call(t.app, { url: '/api/passkeys/options', body: { code: nextCode(t, me.secret) }, cookie: me.cookie })).json as unknown as Options;
    expect((await call(t.app, { url: '/api/passkeys', body: { response: extra.create(options, { challenge: Buffer.alloc(32, 9).toString('base64url') }) }, cookie: me.cookie })).status).toBe(400);
    expect((await add(me.cookie, extra, 'x', { origin: 'https://evil.example' })).status).toBe(400);
    expect((await add(me.cookie, extra, 'x', { rpId: 'evil.example' })).status).toBe(400);
    expect((await add(me.cookie, extra, 'x', { uv: false })).status).toBe(400);
    // every passkey added is announced, in the app and by push
    const notices = await t.db.query<{ title: string; body: string }>(`SELECT title, body FROM notifications WHERE dedupe_key LIKE 'system:passkey-added:%' ORDER BY id`);
    expect(notices.map((n) => n.title)).toEqual(['A passkey was added', 'A passkey was added']);
    expect(notices[0]!.body).toContain('MacBook Touch ID');
  });
});

describe('signing in with a passkey', () => {
  it('signs in on its own, with both factors, and records when it was used', async () => {
    const r = await login(phone);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ stage: 'signed_in' });
    expect((await call(t.app, { url: '/api/bootstrap', cookie: r.cookie })).status).toBe(200);
    const list = (await call(t.app, { url: '/api/passkeys', cookie: me.cookie })).json.passkeys as { name: string; lastUsedAt: string | null }[];
    expect(list.find((p) => p.name !== 'MacBook Touch ID')!.lastUsedAt).not.toBeNull();
  });

  it('refuses a challenge that was never issued, has expired or was used already (a replayed answer)', async () => {
    expect((await login(phone, { challenge: Buffer.alloc(32, 7).toString('base64url') })).status).toBe(401);
    const old = await loginOptions();
    await t.db.query(`UPDATE webauthn_challenges SET expires_at = now() - interval '1 second' WHERE challenge = $1`, [old.challenge]);
    expect((await login(phone, {}, old)).status).toBe(401);
    // the same answer sent twice: the second is refused
    const options = await loginOptions();
    const answer = phone.get(options);
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: answer } })).status).toBe(200);
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: answer } })).status).toBe(401);
  });

  it('refuses a counter that goes backwards (a copied authenticator), the wrong origin or relying party, and no user verification', async () => {
    expect((await login(phone, { counter: 1 })).status).toBe(401);
    expect((await login(phone, { origin: 'https://evil.example' })).status).toBe(401);
    expect((await login(phone, { rpId: 'evil.example' })).status).toBe(401);
    expect((await login(phone, { uv: false })).status).toBe(401);
    expect((await login(phone, { type: 'webauthn.create' })).status).toBe(401);
    expect((await login(phone)).status).toBe(200); // the real one still works
  });

  it('refuses a passkey it doesn’t know', async () => {
    expect((await login(new FakePasskey(RP, ORIGIN))).status).toBe(401);
  });
});

describe('a passkey instead of a code', () => {
  it('at the code step: signs in, with a new session (the password-only one is finished)', async () => {
    const partial = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    expect((await call(t.app, { url: '/api/auth/status', cookie: partial })).json).toMatchObject({ stage: 'needs_code', passkeys: true });
    const r = await confirm(partial, laptop);
    expect(r.status).toBe(200);
    expect(r.cookie).toBeTruthy();
    expect((await call(t.app, { url: '/api/bootstrap', cookie: r.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/bootstrap', cookie: partial })).status).toBe(401);
  });

  it('to confirm it’s you before something sensitive', async () => {
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    expect((await call(t.app, { url: '/api/export/check', body: {}, cookie: me.cookie })).status).toBe(403);
    expect((await confirm(me.cookie, laptop)).status).toBe(200);
    expect((await call(t.app, { url: '/api/export/check', body: {}, cookie: me.cookie })).status).toBe(200);
  });

  it('only with your own passkey, for your own session’s challenge', async () => {
    const samId = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('sam@example.com', $1) RETURNING id`, [await hashPassword('another long passphrase here')]))!.id;
    const samLogin = (await call(t.app, { url: '/api/auth/login', body: { email: 'sam@example.com', password: 'another long passphrase here' } })).cookie!;
    const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie: samLogin });
    const sam = (await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(String(start.json.secret), t.clock.t) }, cookie: samLogin })).cookie!;
    const samKey = new FakePasskey(RP, ORIGIN);
    secretOf = { ...secretOf, [sam]: String(start.json.secret).replace(/\s/g, '') };
    expect((await add(sam, samKey)).status).toBe(200);
    // Sam's passkey answering your session's challenge
    const mine = (await call(t.app, { url: '/api/auth/passkey/options', body: { purpose: 'confirm' }, cookie: me.cookie })).json as unknown as Options;
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'confirm', response: samKey.get(mine) }, cookie: me.cookie })).status).toBe(400);
    // your passkey answering a challenge issued to Sam's session, sent with yours
    const his = (await call(t.app, { url: '/api/auth/passkey/options', body: { purpose: 'confirm' }, cookie: sam })).json as unknown as Options;
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'confirm', response: laptop.get(his) }, cookie: me.cookie })).status).toBe(400);
    // a sign-in challenge can't be used to confirm, nor the other way round
    const open = await loginOptions();
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'confirm', response: laptop.get(open) }, cookie: me.cookie })).status).toBe(400);
    expect((await call(t.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: laptop.get(mine) } })).status).toBe(401);
    // Sam can't rename or remove yours
    const yours = ((await call(t.app, { url: '/api/passkeys', cookie: me.cookie })).json.passkeys as { id: number }[])[0]!.id;
    expect((await call(t.app, { method: 'PATCH', url: `/api/passkeys/${yours}`, body: { name: 'mine now' }, cookie: sam })).status).toBe(404);
    expect((await call(t.app, { method: 'DELETE', url: `/api/passkeys/${yours}`, cookie: sam })).status).toBe(404);
    expect(samId).toBeGreaterThan(0);
  });
});

describe('managing and recovering', () => {
  it('renames one; removing one needs a recent code, and a removed passkey can’t sign in', async () => {
    const list = (await call(t.app, { url: '/api/passkeys', cookie: me.cookie })).json.passkeys as { id: number; name: string }[];
    const ph = list.find((p) => p.name !== 'MacBook Touch ID')!;
    expect(((await call(t.app, { method: 'PATCH', url: `/api/passkeys/${ph.id}`, body: { name: 'iPhone' }, cookie: me.cookie })).json.passkeys as { name: string }[]).map((p) => p.name)).toContain('iPhone');
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    expect((await call(t.app, { method: 'DELETE', url: `/api/passkeys/${ph.id}`, cookie: me.cookie })).status).toBe(403);
    expect((await confirm(me.cookie, laptop)).status).toBe(200);
    expect((await call(t.app, { method: 'DELETE', url: `/api/passkeys/${ph.id}`, cookie: me.cookie })).status).toBe(200);
    expect((await login(phone)).status).toBe(401);
    expect(await t.db.one(`SELECT action FROM activity_log WHERE action = 'passkey_removed'`)).toEqual({ action: 'passkey_removed' });
  });

  it('with every passkey gone, the password and a code (or a recovery code) still sign in', async () => {
    const list = (await call(t.app, { url: '/api/passkeys', cookie: me.cookie })).json.passkeys as { id: number }[];
    for (const p of list) await call(t.app, { method: 'DELETE', url: `/api/passkeys/${p.id}`, cookie: me.cookie });
    expect((await login(laptop)).status).toBe(401);
    const a = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    expect((await call(t.app, { url: '/api/auth/status', cookie: a })).json).toMatchObject({ passkeys: false });
    expect((await call(t.app, { url: '/api/auth/verify', body: { code: me.recoveryCodes[0]! }, cookie: a })).status).toBe(200);
    const b = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    expect((await call(t.app, { url: '/api/auth/verify', body: { code: nextCode(t, me.secret) }, cookie: b })).status).toBe(200);
  });

  it('wrong passkey answers are throttled like passwords; junk with no challenge of ours isn’t even counted; challenges are limited per address', async () => {
    const t2 = await testApp({ config: testConfig({ PUBLIC_URL: ORIGIN }) });
    const ask = (ip: string) => call(t2.app, { url: '/api/auth/passkey/options', body: { purpose: 'login' }, headers: { 'x-forwarded-for': ip } });
    // junk answers to no challenge of ours: refused, and they use up nothing
    for (let i = 0; i < 40; i++) {
      const junk = new FakePasskey(RP, ORIGIN).get({ challenge: Buffer.alloc(32, i).toString('base64url') });
      expect((await call(t2.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: junk }, headers: { 'x-forwarded-for': `198.51.100.${i}` } })).status).toBe(401);
    }
    expect(await t2.db.one(`SELECT count(*)::int AS n FROM login_attempts WHERE kind = 'passkey'`)).toEqual({ n: 0 });
    // real challenges answered wrongly from one address: throttled like passwords
    const statuses: number[] = [];
    for (let i = 0; i < LIMITS.ip + 1; i++) {
      const o = (await ask(`203.0.113.${i}`)).json as unknown as Options;
      statuses.push((await call(t2.app, { url: '/api/auth/passkey', body: { purpose: 'login', response: new FakePasskey(RP, ORIGIN).get(o) }, headers: { 'x-forwarded-for': '192.0.2.1' } })).status);
    }
    expect(statuses.slice(0, LIMITS.ip).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // one address asking for challenges again and again is stopped; another isn't
    const fromOne: number[] = [];
    for (let i = 0; i < OPEN_CHALLENGES_PER_ADDRESS + 1; i++) fromOne.push((await ask('192.0.2.99')).status);
    expect(fromOne.at(-1)).toBe(429);
    expect((await ask('192.0.2.100')).status).toBe(200);
    // and across the whole server
    await t2.db.query(`INSERT INTO webauthn_challenges (challenge, purpose, expires_at) SELECT md5(i::text) || md5((i+1)::text), 'login', now() + interval '5 minutes' FROM generate_series(1, ${OPEN_CHALLENGES_PER_MINUTE}) i`);
    expect((await ask('192.0.2.101')).status).toBe(429);
    await t2.app.close(); await t2.db.close();
  });

  it('a lockdown removes every passkey, so one added from a stolen session doesn’t outlast it', async () => {
    const intruder = new FakePasskey(RP, ORIGIN);
    expect((await add(me.cookie, intruder, 'Not mine')).status).toBe(200);
    expect((await login(intruder)).status).toBe(200);
    const done = await call(t.app, { url: '/api/me/lockdown', body: {}, cookie: me.cookie });
    expect(done.json).toMatchObject({ passkeys: 1 });
    expect((await login(intruder)).status).toBe(401);
  });

  it('a stranger can’t ask to confirm without a session, nor list, add or remove passkeys', async () => {
    expect((await call(t.app, { url: '/api/auth/passkey/options', body: { purpose: 'confirm' } })).status).toBe(401);
    expect((await call(t.app, { url: '/api/passkeys' })).status).toBe(401);
    expect((await call(t.app, { url: '/api/passkeys/options', body: {} })).status).toBe(401);
  });
});
