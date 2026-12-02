// Notifications: the history (the bell), reading, acting from a notification
// (done, snooze), your settings, Discord, push subscriptions, and test sends.
// Every route is yours only (requireUser first).

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { badRequest, notFound, parse } from '../http';
import { requireRecentMfa, requireUser } from '../auth/guard';
import { type DeliveryView, type NotificationView, NotifySettingsSchema } from '../../shared/notify';
import { runOps } from '../ops/run';
import { record } from '../activity/record';
import { userTime } from '../routines/engine';
import { discordSealer, loadDiscord, loadNotifySettings, saveDiscord, saveNotifySettings, vapidKeys } from '../notify/settings';
import { isDiscordWebhook, maskWebhook } from '../notify/discord';
import { pushEndpointAllowed, subscriptionKeys, type FetchFn } from '../notify/webpush';
import { dispatchUser } from '../notify/engine';

/** How the server reaches push services and Discord (tests swap it). */
export let notifyFetch: FetchFn = (url, init) => fetch(url, { ...init, body: init.body === undefined || typeof init.body === 'string' ? init.body : new Uint8Array(init.body) });
export function setNotifyFetch(f: FetchFn) { notifyFetch = f; }

type Row = { id: number; category: string; title: string; body: string; link: string; fire_at: string; state: string; note: string | null; read_at: string | null; acted_at: string | null; subject_ids: number[] };

async function views(ctx: AppCtx, userId: number, where: string, params: unknown[]): Promise<NotificationView[]> {
  const rows = await ctx.db.query<Row>(
    `SELECT id, category, title, body, link, fire_at, state, note, read_at, acted_at, subject_ids FROM notifications
      WHERE user_id = $1 AND (${where}) ORDER BY fire_at DESC, id DESC LIMIT 60`, [userId, ...params]);
  if (!rows.length) return [];
  const ds = await ctx.db.query<{ notification_id: number; channel: string; target: string; state: string; last_error: string | null; sent_at: string | null; attempts: number }>(
    `SELECT notification_id, channel, target, state, last_error, sent_at, attempts FROM deliveries WHERE notification_id = ANY($1::bigint[]) ORDER BY id`, [rows.map((r) => r.id)]);
  return rows.map((r) => ({
    id: Number(r.id), category: r.category as NotificationView['category'], title: r.title, body: r.body, link: r.link, fireAt: r.fire_at,
    state: r.state as NotificationView['state'], note: r.note, readAt: r.read_at, actedAt: r.acted_at, subjectIds: r.subject_ids.map(Number),
    deliveries: ds.filter((d) => Number(d.notification_id) === Number(r.id)).map((d): DeliveryView => ({
      channel: d.channel as DeliveryView['channel'], target: d.target, state: d.state as DeliveryView['state'], error: d.last_error, at: d.sent_at, attempts: Number(d.attempts),
    })),
  }));
}

export function registerNotify(app: FastifyInstance, ctx: AppCtx) {
  const deps = () => ({ db: ctx.db, config: ctx.config, fetch: notifyFetch, now: ctx.now });

  // the history: what was sent (or held, or not sent, and why), newest first; and what's coming in the next day
  app.get('/api/notifications', async (req) => {
    const { user } = requireUser(req);
    const q = parse(z.object({ before: z.coerce.number().int().positive().optional() }), req.query);
    const now = ctx.now().toISOString();
    const list = await views(ctx, user.id, `state <> 'pending' AND fire_at <= $2${q.before ? ' AND id < $3' : ''}`, q.before ? [now, q.before] : [now]);
    const upcoming = q.before ? [] : (await views(ctx, user.id, `state = 'pending' AND fire_at > $2 AND fire_at <= $2::timestamptz + interval '1 day'`, [now])).reverse();
    const counts = await ctx.db.one<{ unread: string; failing: string }>(
      `SELECT (SELECT count(*) FROM notifications WHERE user_id = $1 AND state = 'sent' AND read_at IS NULL AND fire_at > $2::timestamptz - interval '3 days') AS unread,
              (SELECT count(*) FROM deliveries d JOIN notifications n ON n.id = d.notification_id
                WHERE n.user_id = $1 AND d.state IN ('failed','gone') AND n.fire_at > $2::timestamptz - interval '7 days') AS failing`, [user.id, now]);
    return { notifications: list, upcoming, unread: Number(counts?.unread ?? 0), failing: Number(counts?.failing ?? 0) };
  });

  app.post('/api/notifications/read', async (req) => {
    const { user } = requireUser(req);
    const b = parse(z.object({ ids: z.array(z.number().int().positive()).max(200).optional() }), req.body);
    if (b.ids) await ctx.db.query(`UPDATE notifications SET read_at = coalesce(read_at, $3) WHERE user_id = $1 AND id = ANY($2::bigint[])`, [user.id, b.ids, ctx.now().toISOString()]);
    else await ctx.db.query(`UPDATE notifications SET read_at = $2 WHERE user_id = $1 AND read_at IS NULL AND state = 'sent'`, [user.id, ctx.now().toISOString()]);
    return { ok: true };
  });

  // acting from a notification (the bell, or a push's buttons): done, or snooze
  app.post('/api/notifications/:id/act', async (req) => {
    const { user } = requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const b = parse(z.object({ action: z.enum(['done', 'snooze']), minutes: z.number().int().min(5).max(1440).optional() }), req.body);
    const n = await ctx.db.one<{ id: number; dedupe_key: string; category: string; title: string; body: string; link: string; subject_ids: number[]; channels: string[]; priority: string }>(
      `SELECT id, dedupe_key, category, title, body, link, subject_ids, channels, priority FROM notifications WHERE id = $1 AND user_id = $2`, [id, user.id]);
    if (!n) throw notFound('That notification');
    const now = ctx.now();
    if (b.action === 'done') {
      const ids = n.subject_ids.map(Number);
      if (ids.length !== 1) throw badRequest('Open it to tick off each one.');
      const t = await ctx.db.one<{ kind: string; routine_id: number | null; occurrence_key: string | null }>(`SELECT kind, routine_id, occurrence_key FROM tasks WHERE id = $1 AND user_id = $2`, [ids[0], user.id]);
      if (!t) throw notFound('That task');
      const op = t.kind === 'occurrence'
        ? { id: randomUUID(), type: 'occurrence.act', occurrence: { routineRef: Number(t.routine_id), key: t.occurrence_key }, action: 'done' }
        : { id: randomUUID(), type: 'task.update', ref: ids[0], changes: { status: 'done' }, base: {} };
      const [r] = await runOps(ctx.db, user.id, [op], { now: ctx.now });
      if (!r?.ok) throw badRequest(r?.error?.message ?? 'That couldn’t be done just now.');
    } else {
      const minutes = b.minutes ?? 60;
      const count = await ctx.db.one<{ n: string }>(`SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND parent_id = $2 AND category = 'snooze'`, [user.id, id]);
      await ctx.db.query(
        `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, subject_ids, channels, fire_at, stale_after, parent_id)
         VALUES ($1, $2, 'snooze', false, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [user.id, `snooze:${id}:${Number(count?.n ?? 0) + 1}`, n.priority, n.title, n.body, n.link, n.subject_ids, n.channels,
          new Date(now.getTime() + minutes * 60_000).toISOString(), new Date(now.getTime() + (minutes + 120) * 60_000).toISOString(), id]);
    }
    await ctx.db.query(`UPDATE notifications SET acted_at = $2, read_at = coalesce(read_at, $2) WHERE id = $1`, [id, now.toISOString()]);
    return { ok: true };
  });

  app.get('/api/notify/settings', async (req) => {
    const { user } = requireUser(req);
    const [settings, discord, keys, subs] = await Promise.all([
      loadNotifySettings(ctx.db, user.id), loadDiscord(ctx.db, user.id), vapidKeys(ctx.db, ctx.config),
      ctx.db.query<{ id: number; endpoint: string; user_agent: string; created_at: string; last_success_at: string | null; last_failure_at: string | null; last_error: string | null; disabled_at: string | null; disabled_reason: string | null }>(
        `SELECT id, endpoint, user_agent, created_at, last_success_at, last_failure_at, last_error, disabled_at, disabled_reason FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC`, [user.id]),
    ]);
    return {
      settings,
      discord: discord ? { configured: true, label: discord.label, status: discord.status, lastError: discord.lastError, lastSuccessAt: discord.lastSuccessAt } : { configured: false },
      push: {
        publicKey: keys.publicKey, ready: !!ctx.config.publicUrl || !ctx.config.production,
        subscriptions: subs.map((x) => ({ id: Number(x.id), endpoint: x.endpoint, userAgent: x.user_agent, createdAt: x.created_at, lastSuccessAt: x.last_success_at,
          lastFailureAt: x.last_failure_at, lastError: x.last_error, disabledAt: x.disabled_at, disabledReason: x.disabled_reason })),
      },
    };
  });

  app.put('/api/notify/settings', async (req) => {
    const { user } = requireUser(req);
    const settings = parse(NotifySettingsSchema, req.body);
    await saveNotifySettings(ctx.db, user.id, settings);
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: randomUUID(), entity: 'notify_settings', entityId: user.id, action: 'updated' });
    return { settings };
  });

  app.put('/api/notify/discord', async (req) => {
    const { user } = requireUser(req);
    const { url } = parse(z.object({ url: z.string().trim().max(500).nullable() }), req.body);
    if (url === null) { await saveDiscord(ctx.db, user.id, null); return { discord: { configured: false } }; }
    // where your reminders go is set with a recent code: a stolen session can't send them elsewhere
    requireRecentMfa(req);
    if (!isDiscordWebhook(url)) {
      const msg = 'That isn’t a Discord webhook address. In Discord: channel settings → Integrations → Webhooks → Copy Webhook URL.';
      throw badRequest(msg, { url: msg });
    }
    await saveDiscord(ctx.db, user.id, { sealed: discordSealer(ctx.config).seal(url), status: 'untested', lastError: null, lastSuccessAt: null, label: maskWebhook(url) });
    return { discord: { configured: true, label: maskWebhook(url), status: 'untested' } };
  });

  // send one now, to see a channel working (the result shows in the history)
  app.post('/api/notify/test', async (req) => {
    const { user } = requireUser(req);
    const { channel } = parse(z.object({ channel: z.enum(['bell', 'push', 'discord']) }), req.body);
    const now = ctx.now();
    const row = await ctx.db.one<{ id: number }>(
      `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
       VALUES ($1, $2, 'system', false, 'high', 'A test from Ash Tasks', 'If you can read this, it works.', '/settings/notifications', $3, $4) RETURNING id`,
      [user.id, `test:${randomUUID()}`, channel === 'bell' ? ['bell'] : ['bell', channel], now.toISOString()]);
    const settings = await loadNotifySettings(ctx.db, user.id);
    // a test ignores quiet hours (you're asking for it now)
    await dispatchUser(deps(), user.id, { ...settings, quiet: { ...settings.quiet, on: false }, bundleMin: 0 }, await userTime(ctx.db, user.id));
    const [view] = await views(ctx, user.id, 'id = $2', [row!.id]);
    return { notification: view };
  });

  // push on this device: with a recent code, tied to this session (signing out or revoking it turns push off)
  app.post('/api/push/subscriptions', async (req) => {
    const { user, session } = requireRecentMfa(req);
    const b = parse(z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(80).max(120), auth: z.string().min(16).max(40) }) }), req.body);
    if (!pushEndpointAllowed(b.endpoint)) throw badRequest('That push service isn’t one this app sends to.');
    const keys = subscriptionKeys(b.keys.p256dh, b.keys.auth);
    if (!keys) throw badRequest('This browser sent push keys that can’t be used. Turn push off and on again here.');
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300);
    await ctx.db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, session_id) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, endpoint) DO UPDATE SET p256dh = $3, auth = $4, user_agent = $5, session_id = $6, disabled_at = NULL, disabled_reason = NULL, last_error = NULL`,
      [user.id, b.endpoint, keys.p256dh, keys.auth, ua, session.id]);
    return { ok: true };
  });

  app.post('/api/push/subscriptions/remove', async (req) => {
    const { user } = requireUser(req);
    const b = parse(z.object({ endpoint: z.string().max(1000).optional(), id: z.number().int().positive().optional() }), req.body);
    await ctx.db.query(`UPDATE push_subscriptions SET disabled_at = coalesce(disabled_at, $4), disabled_reason = coalesce(disabled_reason, 'removed')
                         WHERE user_id = $1 AND (endpoint = $2 OR id = $3)`, [user.id, b.endpoint ?? '', b.id ?? 0, ctx.now().toISOString()]);
    return { ok: true };
  });
}
