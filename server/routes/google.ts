// Connecting Google Calendar (OAuth 2.0 with PKCE, the fewest scopes that
// work), syncing now, disconnecting (access revoked), and the address Google
// pushes changes to. Connecting needs a recent second factor, like other
// sensitive settings. Tokens are sealed and never sent to a device.

import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { badRequest, parse } from '../http';
import { requireRecentMfa, requireUser } from '../auth/guard';
import { SCOPES, GoogleClient, revoke } from '../calendar/google';
import { ensureWriteCalendar, onPush, refreshCalendars, syncAccount, type SyncDeps } from '../calendar/sync';
import { loadCalendars, loadGoogleStatus } from '../calendar/load';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Where Google sends you back: your address (PUBLIC_URL), or this server's own when it has none (local use). */
const redirectUri = (ctx: AppCtx, req: FastifyRequest) => `${(ctx.config.publicUrl ?? `${req.protocol}://${req.headers.host}`).replace(/\/+$/, '')}/api/google/callback`;

export function registerGoogle(app: FastifyInstance, ctx: AppCtx) {
  const deps = (): SyncDeps => ({ db: ctx.db, config: ctx.config, seal: ctx.seal, fetch: ctx.fetch, now: ctx.now });
  const google = () => {
    if (!ctx.config.google) throw badRequest('Google Calendar isn’t set up on this server yet: it needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (docs/production.md §11).');
    return ctx.config.google;
  };

  /** Start connecting: where to send you to sign in to Google. */
  app.post('/api/google/connect', async (req) => {
    const { user } = requireRecentMfa(req);
    const g = google();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    await ctx.db.query(`DELETE FROM oauth_states WHERE created_at < now() - interval '10 minutes' OR used_at IS NOT NULL`);
    await ctx.db.query(`INSERT INTO oauth_states (state_hash, user_id, verifier_sealed) VALUES ($1, $2, $3)`, [sha(state), user.id, ctx.seal.seal(verifier)]);
    const url = `${g.authUrl}?${new URLSearchParams({
      client_id: g.clientId, redirect_uri: redirectUri(ctx, req), response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent',
      include_granted_scopes: 'true', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString()}`;
    return { url };
  });

  /** Back from Google: the state checked (yours, unused, ten minutes at most), the code exchanged, the account and its calendars saved. */
  app.get('/api/google/callback', async (req, reply) => {
    const userId = requireUser(req).user.id;
    const q = parse(z.object({ code: z.string().max(4000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional(), scope: z.string().max(4000).optional() }), req.query);
    const back = (result: string) => reply.redirect(`/settings/calendar?google=${result}`);
    if (!q.state) return back('failed');
    const st = await ctx.db.one<{ verifier_sealed: string }>(
      `UPDATE oauth_states SET used_at = now() WHERE state_hash = $1 AND user_id = $2 AND used_at IS NULL AND created_at > now() - interval '10 minutes' RETURNING verifier_sealed`,
      [sha(q.state), userId]);
    if (!st) return back('expired');
    if (q.error || !q.code) return back(q.error === 'access_denied' ? 'denied' : 'failed');
    const g = google();
    const res = await ctx.fetch(g.tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(30_000),
      body: new URLSearchParams({ code: q.code, client_id: g.clientId, client_secret: g.clientSecret, redirect_uri: redirectUri(ctx, req), grant_type: 'authorization_code', code_verifier: ctx.seal.unseal(st.verifier_sealed) }).toString(),
    }).catch(() => null);
    if (!res?.ok) return back('failed');
    const tok = await res.json() as { access_token: string; expires_in: number; refresh_token?: string; scope?: string };
    const scopes = (tok.scope ?? '').split(/\s+/).filter(Boolean);
    // reading is the point: without the calendar list and events, there's nothing to do
    if (!scopes.some((s) => s.endsWith('calendar.calendarlist.readonly')) || !scopes.some((s) => s.endsWith('calendar.events.readonly'))) {
      await revoke(g, tok.refresh_token ?? tok.access_token, ctx.fetch);
      return back('scopes');
    }
    const expires = new Date(ctx.now().getTime() + tok.expires_in * 1000).toISOString();
    // whose account: its primary calendar's id is its address
    const probe = new GoogleClient(ctx.db, g, ctx.seal, { id: 0, userId, email: '', accessToken: tok.access_token, accessExpiresAt: expires, refreshToken: tok.refresh_token ?? null, scopes }, ctx.fetch, ctx.now);
    const list = await probe.listCalendars().catch(() => null);
    const email = list?.find((c) => c.primary)?.id;
    if (!list || !email) return back('failed');
    const acc = await ctx.db.one<{ id: number }>(
      `INSERT INTO calendar_accounts (user_id, provider, account_email, refresh_token_sealed, access_token_sealed, access_expires_at, scopes, status, failures, next_attempt_at, last_error, listed_at)
       VALUES ($1, 'google', $2, $3, $4, $5, $6, 'connected', 0, NULL, NULL, NULL)
       ON CONFLICT (user_id, provider, account_email) DO UPDATE SET refresh_token_sealed = coalesce($3, calendar_accounts.refresh_token_sealed), access_token_sealed = $4,
         access_expires_at = $5, scopes = $6, status = 'connected', failures = 0, next_attempt_at = NULL, last_error = NULL RETURNING id`,
      [userId, email, tok.refresh_token ? ctx.seal.seal(tok.refresh_token) : null, ctx.seal.seal(tok.access_token), expires, scopes]);
    probe.account.id = acc!.id;
    probe.account.email = email;
    await refreshCalendars(deps(), probe, userId, email);
    await ensureWriteCalendar(deps(), probe, userId, email, list);
    await ctx.db.query(`UPDATE calendars SET dirty_at = now() WHERE user_id = $1 AND source = 'google' AND account_email = $2 AND selected`, [userId, email]);
    return back('connected');
  });

  /** Sync now (after connecting, or from Settings): every chosen calendar, in full if it's never been synced. */
  app.post('/api/google/sync', async (req) => {
    const userId = requireUser(req).user.id;
    const acc = await ctx.db.one<{ id: number }>(`SELECT id FROM calendar_accounts WHERE user_id = $1 AND status <> 'disconnected' ORDER BY updated_at DESC LIMIT 1`, [userId]);
    if (!acc) throw badRequest('Google Calendar isn’t connected.');
    const r = await syncAccount(deps(), Number(acc.id), { force: true });
    return { result: r, google: await loadGoogleStatus(ctx.db, userId), calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL') };
  });

  /** Disconnect: access revoked at Google, the tokens deleted here, its calendars hidden (their events kept, so tasks tied to them stay). */
  app.post('/api/google/disconnect', async (req) => {
    const userId = requireUser(req).user.id;
    const accs = await ctx.db.query<{ id: number; account_email: string; refresh_token_sealed: string | null; access_token_sealed: string | null }>(
      `SELECT id, account_email, refresh_token_sealed, access_token_sealed FROM calendar_accounts WHERE user_id = $1 AND status <> 'disconnected'`, [userId]);
    for (const a of accs) {
      const sealed = a.refresh_token_sealed ?? a.access_token_sealed;
      if (sealed && ctx.config.google) { try { await revoke(ctx.config.google, ctx.seal.unseal(sealed), ctx.fetch); } catch { /* gone here regardless */ } }
      await ctx.db.query(`UPDATE calendar_accounts SET status = 'disconnected', refresh_token_sealed = NULL, access_token_sealed = NULL, access_expires_at = NULL WHERE id = $1`, [a.id]);
      await ctx.db.query(`UPDATE calendars SET deleted_at = now(), sync_token = NULL, watch_channel_id = NULL, watch_token_hash = NULL, watch_resource_id = NULL, watch_expires_at = NULL
                           WHERE user_id = $1 AND source = 'google' AND account_email = $2`, [userId, a.account_email]);
      await ctx.db.query(`UPDATE time_blocks SET remote_state = 'none', remote_error = NULL WHERE user_id = $1 AND remote_state <> 'none'`, [userId]);
    }
    return { google: null, calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL OR source = \'google\'') };
  });

  /** Google pushes "something changed" here; the channel's own token is checked, and the calendar syncs on the next run. */
  app.post('/hooks/google/calendar', async (req, reply) => {
    const h = (k: string) => { const v = req.headers[k]; return typeof v === 'string' ? v : undefined; };
    await onPush(ctx.db, { channelId: h('x-goog-channel-id'), token: h('x-goog-channel-token'), resourceId: h('x-goog-resource-id') });
    // always 200: Google retries anything else, and an unknown channel tells it nothing
    return reply.code(200).send();
  });
}
