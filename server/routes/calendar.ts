// The calendar's routes beyond ops: the events in a range further out than a
// device keeps (a month back to six months ahead, server/calendar/load.ts
// EVENT_WINDOW), your private ICS feed (made with a recent second factor; the
// address has a secret in it and only its hash is kept), and subscriptions to
// other calendars' ICS addresses. Changes to events go through ops.

import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { badRequest, notFound, parse } from '../http';
import { requireRecentMfa, requireScope, requireUser } from '../auth/guard';
import { IcsError, buildFeed, fetchIcs, icsAddress, syncOneIcs } from '../calendar/ics';
import { isRealDate } from '../../shared/time/civil';
import { resolve } from '../../shared/time/zone';
import { loadCalendars, loadEvents } from '../calendar/load';

const date = z.string().refine(isRealDate, 'Use a date like 2026-12-01.');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const base = (ctx: AppCtx, req: FastifyRequest) => (ctx.config.publicUrl ?? `${req.protocol}://${req.headers.host}`).replace(/\/+$/, '');

export function registerCalendar(app: FastifyInstance, ctx: AppCtx) {
  /** Events in [from, to) where you are: at most about three months at a time. */
  app.get('/api/calendar/events', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({ from: date, to: date }), req.query);
    if (q.to <= q.from) throw badRequest('The end has to be after the start.');
    const tz = (await ctx.db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [userId]))!.tz;
    const a = resolve(q.from, '00:00', tz), b = resolve(q.to, '00:00', tz);
    if (b.getTime() - a.getTime() > 100 * 86_400_000) throw badRequest('Ask for about three months at most.');
    const events = await loadEvents(ctx.db, userId,
      `deleted_at IS NULL AND ((all_day AND start_date < $3::date AND end_date > $2::date) OR (NOT all_day AND start_at < $5 AND end_at > $4))`,
      [q.from, q.to, a.toISOString(), b.toISOString()]);
    return { events };
  });

  // ── your private feed ──

  app.get('/api/calendar/feed', async (req) => {
    const userId = requireUser(req).user.id;
    const f = await ctx.db.one<{ created_at: string; last_used_at: string | null }>(`SELECT created_at, last_used_at FROM calendar_feeds WHERE user_id = $1`, [userId]);
    return { active: !!f, createdAt: f?.created_at ?? null, lastUsedAt: f?.last_used_at ?? null };
  });

  /** A new address (shown once); any older one stops working. */
  app.post('/api/calendar/feed', async (req) => {
    const userId = requireRecentMfa(req).user.id;
    const token = randomBytes(32).toString('base64url');
    await ctx.db.query(`INSERT INTO calendar_feeds (user_id, token_hash) VALUES ($1, $2)
                        ON CONFLICT (user_id) DO UPDATE SET token_hash = $2, created_at = now(), last_used_at = NULL`, [userId, sha(token)]);
    return { url: `${base(ctx, req)}/ics/${token}.ics`, active: true };
  });

  app.delete('/api/calendar/feed', async (req) => {
    const userId = requireUser(req).user.id;
    await ctx.db.query(`DELETE FROM calendar_feeds WHERE user_id = $1`, [userId]);
    return { active: false };
  });

  /** The feed itself, for other calendar apps: only to its secret. */
  app.get('/ics/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const token = /^([A-Za-z0-9_-]{43})\.ics$/.exec(file)?.[1];
    const f = token ? await ctx.db.one<{ user_id: number; last_used_at: string | null }>(`SELECT user_id, last_used_at FROM calendar_feeds WHERE token_hash = $1`, [sha(token)]) : null;
    if (!f) throw notFound('There’s no calendar at this address. Make a new one in Settings → Calendar.');
    const now = ctx.now();
    if (!f.last_used_at || Date.parse(f.last_used_at) < now.getTime() - 3_600_000) await ctx.db.query(`UPDATE calendar_feeds SET last_used_at = $2 WHERE user_id = $1`, [f.user_id, now.toISOString()]);
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('cache-control', 'private, max-age=300')
      .header('content-disposition', 'inline; filename="ash-tasks.ics"').send(await buildFeed(ctx.db, Number(f.user_id), now));
  });

  // ── subscriptions to other calendars ──

  const deps = () => ({ db: ctx.db, seal: ctx.seal, net: ctx.net, now: ctx.now });
  const ownSub = async (userId: number, id: string) => {
    const cal = await ctx.db.one<{ id: number; user_id: number; ics_url_sealed: string }>(
      `SELECT id, user_id, ics_url_sealed FROM calendars WHERE id = $1 AND user_id = $2 AND source = 'ics' AND deleted_at IS NULL`, [Number(id) || 0, userId]);
    if (!cal) throw notFound('That subscription was removed.');
    return cal;
  };

  /** Subscribe: the address is checked (and fetched once, so you know it works) before it's saved. */
  app.post('/api/calendar/subscriptions', async (req) => {
    const userId = requireUser(req).user.id;
    const b = parse(z.object({ name: z.string().trim().min(1, 'Give it a name.').max(200), url: z.string().trim().min(8, 'Paste the calendar’s address.').max(2000) }), req.body);
    // the limit first, so nothing is fetched for a subscription that couldn't be kept
    const count = await ctx.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM calendars WHERE user_id = $1 AND source = 'ics' AND deleted_at IS NULL`, [userId]);
    if (Number(count!.n) >= 20) throw badRequest('That’s 20 subscriptions already; remove one first.');
    let url: string;
    try {
      url = icsAddress(b.url).href;
      await fetchIcs(url, ctx.net);
    } catch (err) {
      if (err instanceof IcsError) throw badRequest(err.message, { url: err.message });
      throw err;
    }
    const row = await ctx.db.one<{ id: number; user_id: number; ics_url_sealed: string }>(
      `INSERT INTO calendars (user_id, source, name, ics_url_sealed, selected, shown, counts_as_busy, tz)
       VALUES ($1, 'ics', $2, $3, true, true, true, (SELECT current_tz FROM users WHERE id = $1)) RETURNING id, user_id, ics_url_sealed`, [userId, b.name, ctx.seal.seal(url)]);
    const r = await syncOneIcs(deps(), row!);
    return { result: r, calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL') };
  });

  app.post('/api/calendar/subscriptions/:id/refresh', async (req) => {
    const userId = requireUser(req).user.id;
    const cal = await ownSub(userId, (req.params as { id: string }).id);
    // at most once a minute per subscription: the server fetches it for you, not for anyone pressing the button
    const last = await ctx.db.one<{ synced_at: string | null; sync_error: string | null }>(`SELECT synced_at, sync_error FROM calendars WHERE id = $1`, [cal.id]);
    if (last?.synced_at && ctx.now().getTime() - Date.parse(last.synced_at) < 60_000) {
      // just refreshed: the answer from then
      return { result: { changed: 0, error: last.sync_error }, calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL') };
    }
    const r = await syncOneIcs(deps(), cal);
    return { result: r, calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL') };
  });

  /** Unsubscribe: the calendar and its events go from your views; events your tasks are tied to are kept for them. */
  app.delete('/api/calendar/subscriptions/:id', async (req) => {
    const userId = requireUser(req).user.id;
    const cal = await ownSub(userId, (req.params as { id: string }).id);
    await ctx.db.query(`UPDATE calendars SET deleted_at = now(), selected = false, ics_url_sealed = NULL WHERE id = $1`, [cal.id]);
    return { calendars: await loadCalendars(ctx.db, userId, 'deleted_at IS NULL OR id = $2', [cal.id]) };
  });
}
