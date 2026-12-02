// Test helpers: a fresh database per test file (PGlite in memory, or an isolated
// schema on the PostgreSQL in TEST_DATABASE_URL), a config, a controllable
// clock, and sign-in helpers that go through the real endpoints.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../server/app';
import type { IcsNet } from '../server/calendar/ics';
import { type Config, loadConfig } from '../server/config';
import { type Db, openPglite, openPostgres } from '../server/db/db';
import { migrate } from '../server/db/migrate';
import { ensureOwner } from '../server/owner';
import { base32Decode, hotp, stepAt } from '../server/auth/totp';
import { CSRF_HEADER, SESSION_COOKIE } from '../shared/api';
import type { AiProvider } from '../server/ai/provider';

export const TEST_URL = process.env.TEST_DATABASE_URL?.trim() || null;
export const OWNER = { email: 'owner@example.com', password: 'correct horse battery staple' };
export const TEST_BACKUP_KEY = Buffer.alloc(32, 7).toString('base64');

export async function freshDb(): Promise<Db & { schema?: string }> {
  if (!TEST_URL) {
    const db = await openPglite();
    await migrate(db);
    return db;
  }
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const admin = await openPostgres(TEST_URL, { max: 1 });
  // extensions belong to the database, not a schema: keep them in public, which
  // every test schema can see, so dropping a test schema never takes them along
  await admin.exec(`CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public`);
  await admin.exec(`CREATE SCHEMA ${schema}`);
  await admin.close();
  const db = await openPostgres(TEST_URL, { searchPath: `${schema},public` });
  await migrate(db);
  const close = db.close.bind(db);
  return Object.assign(db, {
    schema,
    close: async () => {
      await close();
      const a = await openPostgres(TEST_URL, { max: 1 });
      await a.exec(`DROP SCHEMA ${schema} CASCADE`);
      await a.close();
    },
  });
}

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test', SESSION_SECRET: 's'.repeat(48), BACKUP_ENCRYPTION_KEY: TEST_BACKUP_KEY,
    OWNER_EMAIL: OWNER.email, OWNER_PASSWORD: OWNER.password, STATIC_DIR: '', DEFAULT_TZ: 'America/New_York', ...env,
  });
}

export class Clock {
  constructor(public t = Date.parse('2026-12-01T15:00:00Z')) {}
  now = () => new Date(this.t);
  advance(ms: number) { this.t += ms; }
}

export async function testApp(opts: { db?: Db; config?: Config; clock?: Clock; fetch?: typeof fetch; net?: IcsNet; ai?: AiProvider | null } = {}) {
  const db = opts.db ?? (await freshDb());
  const config = opts.config ?? testConfig();
  const clock = opts.clock ?? new Clock();
  await ensureOwner(db, config);
  const app = await buildApp({ db, config, now: clock.now, fetch: opts.fetch, net: opts.net, ai: opts.ai ?? null });
  return { app, db, config, clock };
}

type InjectOpts = { method?: string; url: string; body?: unknown; cookie?: string; headers?: Record<string, string>; csrf?: boolean };

/** Call the API like the client does (JSON, the CSRF header, the session cookie). */
export async function call(app: FastifyInstance, o: InjectOpts) {
  const method = (o.method ?? (o.body !== undefined ? 'POST' : 'GET')) as 'GET';
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.csrf !== false && method !== 'GET') headers[CSRF_HEADER] = '1';
  if (o.cookie) headers.cookie = `${SESSION_COOKIE}=${o.cookie}`;
  const res = await app.inject({ method, url: o.url, headers, ...(o.body !== undefined ? { payload: o.body as object } : {}) });
  let json: Record<string, unknown> = {};
  try { json = res.json(); } catch { /* not JSON */ }
  const setCookie = [res.headers['set-cookie']].flat().find((c) => c?.startsWith(`${SESSION_COOKIE}=`));
  const cookie = setCookie ? decodeURIComponent(setCookie.split(';')[0]!.split('=').slice(1).join('=')) : undefined;
  return { status: res.statusCode, json, headers: res.headers, cookie, raw: res };
}

export const codeAt = (secretBase32: string, ms: number) => hotp(base32Decode(secretBase32), stepAt(ms));

/** Sign in and enrol two-step verification: a fully signed-in session. */
export async function signInFully(t: Awaited<ReturnType<typeof testApp>>) {
  const login = await call(t.app, { url: '/api/auth/login', body: OWNER });
  if (login.status !== 200 || !login.cookie) throw new Error(`login failed: ${login.status} ${JSON.stringify(login.json)}`);
  const cookie = login.cookie;
  const start = await call(t.app, { url: '/api/auth/enrol/start', body: {}, cookie });
  const secret = String(start.json.secret);
  const confirm = await call(t.app, { url: '/api/auth/enrol/confirm', body: { code: codeAt(secret, t.clock.t) }, cookie });
  if (confirm.status !== 200 || !confirm.cookie) throw new Error(`enrolment failed: ${JSON.stringify(confirm.json)}`);
  // finishing sign-in replaces the password-only session with a new one
  return { cookie: confirm.cookie, secret, recoveryCodes: confirm.json.recoveryCodes as string[] };
}

/** A later TOTP code (codes can't be reused, so move the clock to the next step). */
export function nextCode(t: { clock: Clock }, secret: string): string {
  t.clock.advance(30_000);
  return codeAt(secret, t.clock.t);
}
