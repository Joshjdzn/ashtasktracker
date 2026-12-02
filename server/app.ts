// buildApp(): the Fastify app with its guards, every route, and (in production)
// the built client. No listening and no jobs here, so tests can build an app on
// a fresh database and call it with app.inject().
//
// Hooks, in order, for every request:
//   1. security headers (onSend) on every answer
//   2. CSRF: a state-changing /api/ request made with the session cookie must
//      carry the x-ash-tasks header, and any Origin must be this site
//   3. auth: the session cookie, or a Bearer API token → req.auth
// Every route then calls a guard (server/auth/guard.ts), except PUBLIC_ROUTES.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { CSRF_HEADER } from '../shared/api';
import { errorSummary, routeOf } from './log';
import type { Config } from './config';
import type { Db } from './db/db';
import { HttpError } from './http';
import { sessionCookieName, setSessionCookie } from './routes/auth';
import { lookupSession } from './auth/sessions';
import { verifyToken } from './auth/tokens';
import { sealer, type Sealer } from './crypto/seal';
import type { IcsNet } from './calendar/ics';
import { registerAuth } from './routes/auth';
import { registerMe } from './routes/me';
import { registerTokens } from './routes/tokens';
import { registerBackups } from './routes/backups';
import { registerData } from './routes/data';
import { registerAttachments } from './routes/attachments';
import { registerGoogle } from './routes/google';
import { registerCalendar } from './routes/calendar';
import { registerNotify } from './routes/notify';
import { registerAi } from './routes/ai';
import { registerInsights } from './routes/insights';
import { registerExport } from './routes/export';
import { registerStatus } from './routes/status';
import { registerPasskeys } from './routes/passkeys';
import { anthropicProvider, type AiProvider } from './ai/provider';

export interface AppCtx {
  db: Db;
  config: Config;
  now: () => Date;
  seal: Sealer;
  /** Whether cookies set on this request should be Secure. */
  secureCookies: (req: FastifyRequest) => boolean;
  /** outbound HTTP (Google, calendar subscriptions): the real fetch, or a stand-in in tests */
  fetch: typeof fetch;
  /** fetching addresses you type in (calendar subscriptions): the system's DNS and a pinned socket, or stand-ins in tests */
  net?: IcsNet;
  /** an AI provider (Phase 7), when one is configured: the real one, or a stand-in in tests */
  ai?: AiProvider | null;
}

/** Routes anyone may call, each with its reason. Everything else must call a guard. */
export const PUBLIC_ROUTES: Record<string, string> = {
  'GET /healthz': 'Railway checks it before sending traffic',
  'GET /api/auth/status': 'the sign-in page asks which step to show',
  'POST /api/auth/login': 'signing in',
  'POST /api/auth/logout': 'signing out works even with an expired session',
  'POST /api/auth/passkey/options': 'starting to sign in with a passkey (to confirm it’s you, it needs your session: server/routes/passkeys.ts); each challenge is stored, single-use and expires in minutes, and how many anyone can ask for is limited',
  'POST /api/auth/passkey': 'signing in with a passkey: only a valid signature from a passkey you added, over a challenge this server issued, signs in (throttled like a password)',
  'GET /ics/:file': 'your private calendar feed, for other calendar apps; it answers only to the secret in its address (only its hash is kept), and shows nothing without it',
  'POST /hooks/google/calendar': 'Google pushes "a calendar changed" here; each push is checked against its channel’s secret token (server/calendar/sync.ts onPush), and only marks that calendar for the next sync',
};

/** Routes a partial session (password only) may call: finishing sign-in. */
export const PARTIAL_ROUTES = ['POST /api/auth/verify', 'POST /api/auth/enrol/start', 'POST /api/auth/enrol/confirm'];

/** Whether a request is for the API: by the route it matched, or its decoded path. */
function apiPath(req: FastifyRequest): boolean {
  const route = req.routeOptions?.url;
  if (route) return route.startsWith('/api/');
  let path = req.url.split('?')[0] ?? '';
  try { path = decodeURIComponent(path); } catch { /* left as sent */ }
  return path.startsWith('/api/');
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "font-src 'self'", "connect-src 'self'", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export async function buildApp(opts: { db: Db; config: Config; now?: () => Date; logger?: boolean; fetch?: typeof fetch; net?: IcsNet; ai?: AiProvider | null }): Promise<FastifyInstance & { routeList: string[] }> {
  const { db, config } = opts;
  const hops = config.trustProxyHops;
  // believe X-Forwarded-For from the proxies in front (Railway: one), never an address the caller wrote in it
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: (_addr: string, hop: number) => hop < hops, bodyLimit: 1024 * 1024 }) as unknown as FastifyInstance & { routeList: string[] };
  const ctx: AppCtx = {
    db, config, now: opts.now ?? (() => new Date()), seal: sealer(config.sessionSecret, 'stored-secrets'),
    secureCookies: (req) => config.production || req.protocol === 'https',
    fetch: opts.fetch ?? ((...a) => fetch(...a)),
    net: opts.net,
    ai: opts.ai !== undefined ? opts.ai : config.ai ? anthropicProvider(config.ai) : null,
  };

  const routeList: string[] = [];
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && r.url !== '*' && !r.url.startsWith('/assets')) routeList.push(`${m} ${r.url}`);
  });
  app.routeList = routeList;

  await app.register(cookie);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  app.decorateRequest('auth', null);

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    // an attachment is served sandboxed: whatever it is, it can't run scripts, load anything or be framed
    if (reply.hasHeader('x-attachment')) {
      reply.header('content-security-policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      reply.removeHeader('x-attachment');
    }
    if (config.production) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (apiPath(req) && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });

  app.addHook('onRequest', async (req, reply) => {
    // the route as matched (the router decodes %61pi to api), or the decoded path when nothing matched
    if (!apiPath(req)) return;
    const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1]?.trim();
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (unsafe && !bearer) {
      if (req.headers[CSRF_HEADER] !== '1') throw new HttpError(403, 'This request was blocked because it didn’t come from the app.', undefined, 'csrf');
      const origin = req.headers.origin;
      if (origin && !sameSite(origin, req, config)) throw new HttpError(403, 'This request came from another site and was blocked.', undefined, 'csrf');
    }
    if (bearer) {
      const t = await verifyToken(db, bearer);
      if (!t) throw new HttpError(401, 'That API token isn’t valid (it may have been revoked).', undefined, 'bad_token');
      req.auth = { kind: 'token', tokenId: t.id, userId: t.userId, scopes: t.scopes };
      return;
    }
    const token = req.cookies[sessionCookieName(ctx.secureCookies(req))];
    const found = token ? await lookupSession(db, token) : null;
    req.auth = found ? { kind: 'session', session: found.session, user: found.user, token: token! } : null;
    // the session slid forward: re-send the cookie so the browser keeps it as long
    if (found?.slid) setSessionCookie(reply, token!, ctx.secureCookies(req), found.session.trusted, found.user.trusted_days);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      if (err.headers) for (const [k, v] of Object.entries(err.headers)) void reply.header(k, v);
      return reply.status(err.status).send({ error: { message: err.message, fields: err.fields, code: err.code } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      const message = e.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 'That’s too large to send.' : 'That request couldn’t be read.';
      return reply.status(e.statusCode).send({ error: { message, code: e.code } });
    }
    console.error(`[api] ${routeOf(req)} failed: ${errorSummary(err)}`);
    return reply.status(500).send({ error: { message: 'Something went wrong on the server. Try again in a moment.', code: 'server_error' } });
  });

  app.get('/healthz', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { ok: true, version: config.version };
    } catch (err) {
      console.error(`[health] database check failed: ${errorSummary(err)}`);
      return reply.status(503).send({ ok: false });
    }
  });

  registerAuth(app, ctx);
  registerMe(app, ctx);
  registerTokens(app, ctx);
  registerBackups(app, ctx);
  registerData(app, ctx);
  registerAttachments(app, ctx);
  registerGoogle(app, ctx);
  registerCalendar(app, ctx);
  registerAi(app, ctx);
  registerInsights(app, ctx);
  registerExport(app, ctx);
  registerStatus(app, ctx);
  registerPasskeys(app, ctx);
  registerNotify(app, ctx);

  // the built client (production); in development Vite serves it and proxies /api here
  const staticDir = config.staticDir;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: staticDir, index: false, wildcard: false,
      setHeaders(res, path) {
        if (/[\\/]assets[\\/]/.test(path)) void res.header('cache-control', 'public, max-age=31536000, immutable');
        else void res.header('cache-control', 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.method !== 'GET' || !staticDir) {
      return reply.status(404).send({ error: { message: 'Not found.', code: 'not_found' } });
    }
    // every other GET is a page of the app: send the shell and let the client route it
    return reply.header('cache-control', 'no-cache').sendFile('index.html', staticDir);
  });

  return app;
}

function sameSite(origin: string, req: FastifyRequest, config: Config): boolean {
  try {
    const o = new URL(origin);
    if (config.publicUrl && o.host === new URL(config.publicUrl).host) return true;
    // parse the request's host with the origin's scheme, so default ports compare equal (":80" vs none);
    // req.host follows X-Forwarded-Host behind Railway's proxy
    return o.host === new URL(`${o.protocol}//${req.host}`).host;
  } catch {
    return false;
  }
}
