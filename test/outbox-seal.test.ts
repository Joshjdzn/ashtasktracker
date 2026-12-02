// Changes left on a device after the server signed it out: sealed in the
// browser (WebCrypto, the same code) to the account's public key, opened only
// with that account's private key on the server; another account's key, or a
// changed byte, opens nothing.
import { createECDH } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { sealEntries } from '../shared/outbox-seal';
import { outboxKey, unsealEntries } from '../server/outbox';
import { call, signInFully, testApp, testConfig } from './helpers';

const pair = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { publicKey: e.getPublicKey().toString('base64url'), privateKey: e.getPrivateKey().toString('base64url') }; };

describe('sealing unsaved changes', () => {
  const entries = [{ seq: 'a1', at: '2026-12-01T15:00:00Z', op: { type: 'task.create', fields: { title: 'Ask about the storage unit' } } }];
  it('opens for the same account, and only that one', async () => {
    const me = pair(), other = pair();
    const blob = await sealEntries(me.publicKey, entries);
    expect(blob.n).toBe(1);
    expect(JSON.stringify(blob)).not.toContain('storage unit');
    expect(unsealEntries(me.privateKey, blob)).toEqual(entries);
    expect(() => unsealEntries(other.privateKey, blob)).toThrow();
  });
  it('a changed byte opens nothing', async () => {
    const me = pair();
    const blob = await sealEntries(me.publicKey, entries);
    const ct = Buffer.from(blob.ct, 'base64url');
    ct[5] = ct[5]! ^ 1;
    expect(() => unsealEntries(me.privateKey, { ...blob, ct: ct.toString('base64url') })).toThrow();
  });
});

describe('/api/outbox/unseal', () => {
  it('opens what was sealed to your key, and nothing sealed to another account’s', async () => {
    const t = await testApp();
    const { cookie } = await signInFully(t);
    const boot = await call(t.app, { url: '/api/bootstrap', cookie });
    const publicKey = boot.json.outboxKey as string;
    expect(publicKey).toMatch(/^[\w-]{80,}$/);
    // the private key is sealed at rest
    const row = await t.db.one<{ value: { sealedPrivate: string }; secret: boolean }>(`SELECT value, secret FROM user_settings WHERE key = 'outboxKey'`);
    expect(row!.secret).toBe(true);
    const owner = await t.db.one<{ id: number }>(`SELECT id FROM users ORDER BY id LIMIT 1`);
    const { privateKey } = await outboxKey(t.db, t.config, owner!.id);
    expect(row!.value.sealedPrivate).not.toContain(privateKey);
    // the same key each time
    expect((await call(t.app, { url: '/api/bootstrap', cookie })).json.outboxKey).toBe(publicKey);

    const entries = [{ seq: 'b1', at: '2026-12-01T15:00:00Z', op: { type: 'task.create', fields: { title: 'Pay the plumber' } } }];
    const mine = await sealEntries(publicKey, entries);
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('other@example.com', 'x') RETURNING id`))!.id;
    const theirs = await sealEntries((await outboxKey(t.db, t.config, other)).publicKey, entries);

    const res = await call(t.app, { url: '/api/outbox/unseal', body: { blobs: [mine, theirs] }, cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ entries: [entries, []], failed: 1 });
    // signed out: nothing opens
    expect((await call(t.app, { url: '/api/outbox/unseal', body: { blobs: [mine] } })).status).toBe(401);
    // and a malformed one is refused, not guessed at
    expect((await call(t.app, { url: '/api/outbox/unseal', body: { blobs: [{ ...mine, v: 2 }] }, cookie })).status).toBe(400);
  });

  it('a key sealed under an earlier SESSION_SECRET is replaced, so the app still opens', async () => {
    const t = await testApp();
    const { cookie } = await signInFully(t);
    const before = (await call(t.app, { url: '/api/bootstrap', cookie })).json.outboxKey as string;
    const sealedBefore = (await t.db.one<{ value: { sealedPrivate: string } }>(`SELECT value FROM user_settings WHERE key = 'outboxKey'`))!.value.sealedPrivate;
    // the same database, a server started with a different secret
    const moved = await testApp({ db: t.db, config: testConfig({ SESSION_SECRET: 'r'.repeat(48) }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await call(moved.app, { url: '/api/bootstrap', cookie });
    expect(res.status).toBe(200);
    const after = res.json.outboxKey as string;
    expect(after).toMatch(/^[\w-]{80,}$/);
    expect(after).not.toBe(before);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/outbox key could not be opened/);
    expect(warn.mock.calls.flat().join(' ')).not.toContain(sealedBefore);
    warn.mockRestore();
    // what's sealed to the new key opens; from now on it stays the same
    const entries = [{ seq: 'c1', at: '2026-12-01T15:00:00Z', op: { type: 'task.create', fields: { title: 'Return the drill' } } }];
    const res2 = await call(moved.app, { url: '/api/outbox/unseal', body: { blobs: [await sealEntries(after, entries)] }, cookie });
    expect(res2.json).toEqual({ entries: [entries], failed: 0 });
    expect((await call(moved.app, { url: '/api/bootstrap', cookie })).json.outboxKey).toBe(after);
    await moved.app.close();
  });
});
