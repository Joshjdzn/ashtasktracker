// What needs you, in one place (Settings → Status): backups and their off-site
// copies, each background job, calendar connections, notifications that couldn't
// be delivered, and AI requests that failed. Everything here is read from what the
// server already records (job_runs, backups, calendar_accounts, calendars,
// deliveries, push_subscriptions, ai_requests); nothing is sent anywhere, so no
// outside monitoring service is needed (docs/operations.md).
//
// Errors shown are the ones recorded with each thing (the provider's message);
// they are shown only to you, never logged here.

import type { Config } from './config';
import type { Db } from './db/db';
import { SCHEMA_VERSION } from './db/migrate';
import type { StatusItem, SystemStatus } from '../shared/api';
import { loadDiscord } from './notify/settings';

interface JobInfo { name: string; label: string; what: string; lateAfterMin: number; needs?: (c: Config) => boolean }
/** The jobs in server/jobs/index.ts, with how long after its period a run is late. */
const JOBS: JobInfo[] = [
  { name: 'routines', label: 'Routines', what: 'makes each routine’s next occurrences', lateAfterMin: 15 },
  { name: 'notify', label: 'Reminders', what: 'sends reminders and notices', lateAfterMin: 15 },
  { name: 'backup', label: 'Backups', what: 'takes an encrypted backup every three hours', lateAfterMin: 6 * 60 },
  { name: 'offsite-backup', label: 'Off-site copy', what: 'copies the newest backup and attachments to your bucket each night', lateAfterMin: 30 * 60, needs: (c) => !!c.offsite },
  { name: 'cleanup', label: 'Cleanup', what: 'clears old sign-in records, expired links and old backups each night', lateAfterMin: 30 * 60 },
  { name: 'purge-trash', label: 'Trash', what: 'empties what’s been in the trash for 30 days, each night', lateAfterMin: 30 * 60 },
  { name: 'google', label: 'Google Calendar', what: 'syncs your Google calendars', lateAfterMin: 15, needs: (c) => !!c.google },
  { name: 'ics', label: 'Calendar subscriptions', what: 'refreshes calendars you subscribed to', lateAfterMin: 15 },
];

const short = (s: string | null | undefined, n = 240) => (s ? (s.length > n ? `${s.slice(0, n - 1)}…` : s) : '');

export async function systemStatus(db: Db, config: Config, userId: number, now: Date): Promise<SystemStatus> {
  const items: StatusItem[] = [];
  const minutesSince = (iso: string | null) => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Infinity);

  // ── backups ──
  const backup = await db.one<{ at: string | null; n: number }>(`SELECT max(created_at) AS at, count(*)::int AS n FROM backups`);
  items.push(backup?.at
    ? { id: 'backups', group: 'Backups', state: 'ok', title: 'Backups', detail: `${backup.n} encrypted backups kept. A new one is made every three hours when something changed.`, at: backup.at, link: '/settings/backups' }
    : { id: 'backups', group: 'Backups', state: 'attention', title: 'Backups', detail: 'No backup has been made yet. One is made when the server starts and every three hours.', at: null, link: '/settings/backups' });
  if (config.offsite) {
    const off = await db.one<{ at: string | null; error: string | null }>(
      `SELECT max(offsite_at) AS at, (SELECT offsite_error FROM backups WHERE offsite_error IS NOT NULL AND offsite_at IS NULL ORDER BY created_at DESC LIMIT 1) AS error FROM backups`);
    const late = minutesSince(off?.at ?? null) > 48 * 60;
    items.push({
      id: 'offsite', group: 'Backups', state: late || off?.error ? 'attention' : 'ok', title: 'Off-site copies',
      detail: !off?.at ? `No copy has reached your bucket yet.${off?.error ? ` The last try said: ${short(off.error)}` : ''}`
        : late ? `The newest copy in your bucket is more than two days old.${off.error ? ` The last try said: ${short(off.error)}` : ''}`
          : off.error ? `Copies are reaching your bucket, but the last try failed: ${short(off.error)}` : 'The newest backup is in your bucket.',
      at: off?.at ?? null, link: '/settings/backups',
    });
  } else {
    items.push({ id: 'offsite', group: 'Backups', state: 'off', title: 'Off-site copies',
      detail: 'Not set up: backups are kept only in this server’s database, so losing the database would lose them too. docs/production.md §6 sets up a bucket.', at: null, link: '/settings/backups' });
  }

  // ── background jobs ──
  if (!config.jobs) {
    items.push({ id: 'jobs', group: 'Background jobs', state: 'attention', title: 'Background jobs are off', detail: 'This server was started with JOBS=off: no backups, reminders, routines or calendar syncs run until it’s turned back on.', at: null, link: null });
  } else {
    // ages by the database's clock, which stamped the runs
    const runs = await db.query<{ job: string; status: string; started_at: string; error: string | null; last_ok: string | null; started_min: number; ok_min: number | null }>(
      `SELECT job, status, started_at, error, last_ok, extract(epoch FROM now() - started_at) / 60 AS started_min, extract(epoch FROM now() - last_ok) / 60 AS ok_min
         FROM (SELECT DISTINCT ON (job) job, status, started_at, error,
                      (SELECT max(finished_at) FROM job_runs o WHERE o.job = r.job AND o.status IN ('ok', 'skipped')) AS last_ok
                 FROM job_runs r ORDER BY job, started_at DESC) x`);
    for (const j of JOBS) {
      if (j.needs && !j.needs(config)) continue;
      const r = runs.find((x) => x.job === j.name);
      const base = { id: `job:${j.name}`, group: 'Background jobs' as const, title: j.label, link: null };
      if (!r) { items.push({ ...base, state: 'attention', detail: `Hasn’t run yet. It ${j.what}.`, at: null }); continue; }
      if (r.status === 'failed') { items.push({ ...base, state: 'attention', detail: `The last run didn’t finish: ${short(r.error)}. It’s tried again after 15 minutes.`, at: r.started_at }); continue; }
      if (r.status === 'running' && Number(r.started_min) > 60) { items.push({ ...base, state: 'attention', detail: 'A run has been going for over an hour. It’s picked up again after the server restarts.', at: r.started_at }); continue; }
      const late = r.ok_min === null || Number(r.ok_min) > j.lateAfterMin;
      items.push({ ...base, state: late ? 'attention' : 'ok', detail: late ? `Hasn’t finished a run lately. It ${j.what}.` : `It ${j.what}.`, at: r.last_ok });
    }
  }

  // ── connections ──
  const accounts = await db.query<{ id: number; account_email: string; status: string; last_error: string | null; last_error_at: string | null }>(
    `SELECT id, account_email, status, last_error, last_error_at FROM calendar_accounts WHERE user_id = $1 AND status <> 'disconnected' ORDER BY id`, [userId]);
  for (const a of accounts) {
    items.push({
      id: `google:${a.id}`, group: 'Connections', title: `Google Calendar (${a.account_email})`, link: '/settings/calendar', at: a.last_error_at,
      state: a.status === 'connected' ? 'ok' : 'attention',
      detail: a.status === 'needs_reauth' ? 'Google asks you to connect again: open Settings → Calendar and choose Connect.'
        : a.status === 'error' ? `Syncing stopped: ${short(a.last_error)}` : 'Connected.',
    });
  }
  const calendars = await db.query<{ id: number; name: string; source: string; sync_error: string | null; synced_at: string | null }>(
    `SELECT id, name, source, sync_error, synced_at FROM calendars WHERE user_id = $1 AND deleted_at IS NULL AND source <> 'local' AND (sync_error IS NOT NULL OR source = 'ics') ORDER BY id`, [userId]);
  for (const c of calendars) {
    items.push({
      id: `calendar:${c.id}`, group: 'Connections', title: c.source === 'ics' ? `Subscription: ${c.name}` : `Calendar: ${c.name}`, link: '/settings/calendar', at: c.synced_at,
      state: c.sync_error ? 'attention' : 'ok', detail: c.sync_error ? `Couldn’t refresh: ${short(c.sync_error)}` : 'Refreshing.',
    });
  }

  // ── notifications ──
  const failed = await db.query<{ channel: string; n: number; last: string | null; error: string | null }>(
    `SELECT d.channel, count(*)::int AS n, max(d.created_at) AS last,
            (SELECT x.last_error FROM deliveries x JOIN notifications y ON y.id = x.notification_id
              WHERE y.user_id = $1 AND x.channel = d.channel AND x.state IN ('failed', 'gone') ORDER BY x.created_at DESC LIMIT 1) AS error
       FROM deliveries d JOIN notifications n ON n.id = d.notification_id
      WHERE n.user_id = $1 AND d.state IN ('failed', 'gone') AND d.created_at > $2::timestamptz - interval '1 day'
      GROUP BY d.channel ORDER BY d.channel`, [userId, now.toISOString()]);
  for (const f of failed) {
    items.push({ id: `delivery:${f.channel}`, group: 'Notifications', state: 'attention', title: f.channel === 'push' ? 'Push notifications' : f.channel === 'discord' ? 'Discord' : f.channel,
      detail: `${f.n} couldn’t be delivered in the last day${f.error ? `: ${short(f.error)}` : ''}.`, at: f.last, link: '/settings/notifications' });
  }
  const discord = await loadDiscord(db, userId);
  if (discord) {
    items.push({ id: 'discord', group: 'Notifications', title: 'Discord', link: '/settings/notifications', at: discord.lastSuccessAt ?? null,
      state: discord.status === 'broken' ? 'attention' : 'ok',
      detail: discord.status === 'broken' ? `Discord stopped accepting messages${discord.lastError ? ` (${short(discord.lastError, 120)})` : ''}. Make a new webhook in Discord and set it again.` : 'Connected.' });
  }
  const stopped = await db.query<{ n: number; last: string | null; reason: string | null }>(
    `SELECT count(*)::int AS n, max(disabled_at) AS last, (array_agg(disabled_reason ORDER BY disabled_at DESC))[1] AS reason
       FROM push_subscriptions WHERE user_id = $1 AND disabled_at > $2::timestamptz - interval '7 days' AND disabled_reason NOT IN ('signed out', 'removed')`, [userId, now.toISOString()]);
  if (stopped[0] && stopped[0].n > 0) {
    items.push({ id: 'push-stopped', group: 'Notifications', state: 'attention', title: 'Push on a device stopped',
      detail: `${stopped[0].n === 1 ? 'A device' : `${stopped[0].n} devices`} stopped taking push notifications this week${stopped[0].reason ? ` (${stopped[0].reason})` : ''}. Turn push on again there.`, at: stopped[0].last, link: '/settings/notifications' });
  }

  // ── AI (only when the server has it set up) ──
  if (config.ai) {
    const ai = await db.one<{ n: number; failed: number; last: string | null }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE status <> 'ok')::int AS failed, max(created_at) FILTER (WHERE status <> 'ok') AS last
         FROM ai_requests WHERE user_id = $1 AND created_at > $2::timestamptz - interval '1 day'`, [userId, now.toISOString()]);
    items.push({ id: 'ai', group: 'AI', state: ai && ai.failed > 0 ? 'attention' : 'ok', title: 'AI requests', link: '/settings/ai', at: ai?.last ?? null,
      detail: ai && ai.failed > 0 ? `${ai.failed} of ${ai.n} requests in the last day didn’t get an answer (the rules answered instead).` : `${ai?.n ?? 0} requests in the last day.` });
  }

  return { checkedAt: now.toISOString(), version: config.version, schemaVersion: SCHEMA_VERSION, attention: items.filter((i) => i.state === 'attention').length, items };
}
