// Phase 0 acceptance 5–7: every route is guarded, cross-site requests are
// refused, security headers are on every answer, and API tokens respect scopes.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PARTIAL_ROUTES, PUBLIC_ROUTES } from '../server/app';
import { OWNER, call, nextCode, signInFully, testApp } from './helpers';

let t: Awaited<ReturnType<typeof testApp>>;
let full: Awaited<ReturnType<typeof signInFully>>;
beforeAll(async () => {
  t = await testApp();
  full = await signInFully(t);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const concrete = (route: string) => route.replace(':batchId', '00000000-0000-4000-8000-000000000000').replace(/:id\b/, '1');

describe('every route is behind sign-in', () => {
  it('has routes to check', () => expect(t.app.routeList.length).toBeGreaterThan(15));

  it('answers a stranger with 401 everywhere except the public list', async () => {
    const open: string[] = [];
    for (const route of t.app.routeList) {
      if (route in PUBLIC_ROUTES) continue;
      const [method, url] = route.split(' ') as [string, string];
      const res = await call(t.app, { method, url: concrete(url), body: method === 'GET' ? undefined : {} });
      if (res.status !== 401) open.push(`${route} → ${res.status}`);
    }
    expect(open).toEqual([]);
  });

  it('lets a password-only session reach nothing but finishing sign-in', async () => {
    const partial = (await call(t.app, { url: '/api/auth/login', body: OWNER })).cookie!;
    const open: string[] = [];
    for (const route of t.app.routeList) {
      if (route in PUBLIC_ROUTES || PARTIAL_ROUTES.includes(route)) continue;
      const [method, url] = route.split(' ') as [string, string];
      const res = await call(t.app, { method, url: concrete(url), body: method === 'GET' ? undefined : {}, cookie: partial });
      if (res.status !== 401 && res.status !== 403) open.push(`${route} → ${res.status}`);
    }
    expect(open).toEqual([]);
  });

  it('serves the health check without signing in', async () => {
    const res = await call(t.app, { url: '/healthz' });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
  });
});

describe('cross-site requests', () => {
  it('refuses a signed-in POST without the app header', async () => {
    const res = await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'X' }, cookie: full.cookie, csrf: false });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ error: { code: 'csrf' } });
  });
  it('refuses a POST whose Origin is another site, even with the header', async () => {
    const res = await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'X' }, cookie: full.cookie, headers: { origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });
  it('allows the same origin', async () => {
    const res = await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'Ash' }, cookie: full.cookie, headers: { origin: 'http://localhost:80', host: 'localhost:80' } });
    expect(res.status).toBe(200);
  });
  it('refuses a login form posted from another site', async () => {
    expect((await call(t.app, { url: '/api/auth/login', body: OWNER, csrf: false })).status).toBe(403);
  });
});

describe('security headers', () => {
  it('are on every answer: API, errors and health', async () => {
    for (const res of [await call(t.app, { url: '/api/auth/status' }), await call(t.app, { url: '/api/nope' }), await call(t.app, { url: '/healthz' })]) {
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(res.headers['content-security-policy']).not.toContain('googleapis');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('same-origin');
    }
  });
  it('keeps API answers out of caches', async () => {
    expect((await call(t.app, { url: '/api/bootstrap', cookie: full.cookie })).headers['cache-control']).toBe('no-store');
  });
});

describe('API tokens', () => {
  it('need a recent code to create, work within their scopes, and stop working when revoked', async () => {
    // a session older than 10 minutes must confirm first
    t.clock.advance(11 * 60_000);
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    const early = await call(t.app, { url: '/api/tokens', body: { name: 'iPhone Shortcut', scopes: ['read'] }, cookie: full.cookie });
    expect(early.json).toMatchObject({ error: { code: 'reauth' } });
    expect((await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, full.secret) }, cookie: full.cookie })).status).toBe(200);

    const made = await call(t.app, { url: '/api/tokens', body: { name: 'iPhone Shortcut', scopes: ['read'] }, cookie: full.cookie });
    expect(made.status).toBe(200);
    const token = String(made.json.token);
    expect(token).toMatch(/^at_[A-Za-z0-9_-]{43}$/);
    const bearer = { authorization: `Bearer ${token}` };

    const check = await call(t.app, { url: '/api/token/check', headers: bearer });
    expect(check.json).toMatchObject({ ok: true, via: 'token', scopes: ['read'] });
    // tokens can't reach session-only routes or other scopes
    expect((await call(t.app, { url: '/api/bootstrap', headers: bearer })).status).toBe(403);
    expect((await call(t.app, { url: '/api/backups/1/download', headers: bearer })).status).toBe(403);
    // and a token needs no CSRF header (it's never a cookie)
    expect((await call(t.app, { url: '/api/tokens', body: { name: 'x', scopes: ['read'] }, headers: bearer, csrf: false })).status).toBe(403);

    const list = await call(t.app, { url: '/api/tokens', cookie: full.cookie });
    const info = (list.json.tokens as { id: number; prefix: string; lastUsedAt: string | null }[])[0]!;
    expect(info.prefix).toBe(token.slice(0, 10));
    expect(info.lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list.json)).not.toContain(token);

    expect((await call(t.app, { method: 'DELETE', url: `/api/tokens/${info.id}`, cookie: full.cookie })).status).toBe(200);
    const after = await call(t.app, { url: '/api/token/check', headers: bearer });
    expect(after.status).toBe(401);
    expect(after.json).toMatchObject({ error: { code: 'bad_token' } });
  });
});
