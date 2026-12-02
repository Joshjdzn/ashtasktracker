// The background jobs, each idempotent under its advisory lock (server/jobs/runner.ts).

import { syncIcsAll } from '../calendar/ics';
import { createSnapshot } from '../backup/snapshot';
import { copyNewestOffsite } from '../backup/offsite';
import { collectBlobs, copyBlobsOffsite, fetchMissingBlobs } from '../backup/blobs';
import { cleanOffsite } from '../backup/offsite-cleanup';
import { backupOp } from '../backup/snapshot';
import { type Job, dailyAt, everyHours, everyMinute } from './runner';
import { materializeUser } from '../routines/engine';
import { notifyUser } from '../notify/engine';
import { notifyFetch } from '../routes/notify';
import { syncAll } from '../calendar/sync';
import { sealer } from '../crypto/seal';

export const backupJob: Job = {
  name: 'backup',
  period: everyHours(3),
  async run({ db, config, now }) {
    const r = await createSnapshot(db, config, 'scheduled', { now: now() });
    return { status: r.skipped ? 'skipped' : 'ok', detail: r.skipped ? { unchanged: true } : { id: r.id } };
  },
};

export const offsiteJob: Job = {
  name: 'offsite-backup',
  period: dailyAt('03:17'),
  async run({ db, config, now }) {
    if (!config.offsite) return { status: 'skipped', detail: { configured: false } };
    const { r, files, back } = await backupOp(db, 'offsite_upload', async () => {
      const r = await copyNewestOffsite(db, config.offsite, now());
      // attachment files go off-site on their own, once each; any missing here (after a restore) come back
      const files = await copyBlobsOffsite(db, config, now());
      const back = await fetchMissingBlobs(db, config, now());
      return { r, files, back };
    });
    // then retention: old snapshots, and files nothing kept needs (R33); a failure here never undoes the copy above
    const clean = await cleanOffsite(db, config, now())
      .catch((err: Error) => ({ outcome: 'failed' as const, reason: err.message.slice(0, 300), counts: {} as Record<string, number> }));
    return {
      status: (r.configured && r.uploaded) || files || back.fetched || clean.counts.filesDeleted || clean.counts.snapshotsDeleted ? 'ok' : 'skipped',
      detail: { ...r, files, fetched: back.fetched, missing: back.missing, cleanup: { outcome: clean.outcome, reason: clean.reason, counts: clean.counts } },
    };
  },
};

export const cleanupJob: Job = {
  name: 'cleanup',
  period: dailyAt('04:30'),
  async run({ db }) {
    const sessions = await db.query(`DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days' RETURNING id`);
    const attempts = await db.query(`DELETE FROM login_attempts WHERE at < now() - interval '30 days' RETURNING id`);
    const keys = await db.query(`DELETE FROM request_keys WHERE created_at < now() - interval '7 days' RETURNING key`);
    const runs = await db.query(`DELETE FROM job_runs WHERE started_at < now() - interval '90 days' OR (job IN ('routines', 'notify') AND started_at < now() - interval '2 days') RETURNING id`);
    // the notification history keeps 90 days
    await db.query(`DELETE FROM notifications WHERE fire_at < now() - interval '90 days'`);
    // passkey challenges are good for minutes; a day later they're only clutter
    await db.query(`DELETE FROM webauthn_challenges WHERE expires_at < now() - interval '1 day'`);
    // events a subscribed calendar dropped (kept as cancelled), after 30 days, unless a task is tied to them
    const dropped = await db.query(
      `DELETE FROM events e USING calendars c
        WHERE c.id = e.calendar_id AND c.source = 'ics' AND e.status = 'cancelled' AND e.updated_at < now() - interval '30 days'
          AND NOT EXISTS (SELECT 1 FROM task_event_links l WHERE l.event_id = e.id) RETURNING e.id`);
    return { status: 'ok', detail: { sessions: sessions.length, attempts: attempts.length, requestKeys: keys.length, jobRuns: runs.length, droppedEvents: dropped.length } };
  },
};

/** Trash keeps things for 30 days; after that they're gone for good (backups still have them). */
export const TRASH_DAYS = 30;
export const purgeTrashJob: Job = {
  name: 'purge-trash',
  period: dailyAt('04:45'),
  async run({ db }) {
    const counts: Record<string, number> = {};
    for (const table of ['tasks', 'projects', 'areas', 'people', 'saved_views', 'routines', 'routine_groups', 'routine_pauses']) {
      const rows = await db.query(`DELETE FROM ${table} WHERE deleted_at < now() - make_interval(days => ${TRASH_DAYS}) RETURNING id`);
      counts[table] = rows.length;
    }
    for (const table of ['checklist_items', 'project_sections', 'routine_rules', 'progress_entries', 'notes', 'custom_fields', 'templates', 'attachments']) {
      const rows = await db.query(`DELETE FROM ${table} WHERE deleted_at < now() - make_interval(days => ${TRASH_DAYS}) RETURNING id`);
      counts[table] = rows.length;
    }
    // a note whose person, task and project are all gone has nothing left to belong to
    counts.orphan_notes = (await db.query(`DELETE FROM notes WHERE person_id IS NULL AND task_id IS NULL AND project_id IS NULL RETURNING id`)).length;
    // attachment content no attachment names, once no kept backup could need it
    counts.files = await collectBlobs(db);
    if (Object.values(counts).some((n) => n > 0)) {
      await db.query(`INSERT INTO activity_log (user_id, actor, batch_id, entity, action, after) VALUES (NULL, 'job', gen_random_uuid(), 'trash', 'purged', $1)`, [JSON.stringify(counts)]);
    }
    return { status: 'ok', detail: counts };
  },
};

/**
 * Routines, every minute (docs/recurrence.md §11): occurrences due within the
 * lead time are made, closed ones get their missed policy. Idempotent: a run
 * for the same minute (another process, a retry) changes nothing.
 */
export const routinesJob: Job = {
  name: 'routines',
  period: everyMinute(),
  async run({ db, now }) {
    const users = await db.query<{ id: number }>(`SELECT DISTINCT user_id AS id FROM routines WHERE deleted_at IS NULL AND status = 'active'`);
    let inserted = 0, missed = 0;
    for (const u of users) { const r = await materializeUser(db, u.id, now()); inserted += r.inserted; missed += r.missed; }
    return { status: 'ok', detail: { inserted, missed } };
  },
};

/**
 * Notifications, every minute (server/notify/engine.ts): plan what's wanted in
 * the next 48 hours, then send what's due. Idempotent (dedupe keys; deliveries
 * are claimed before sending), so a repeated minute sends nothing twice.
 */
export const notifyJob: Job = {
  name: 'notify',
  period: everyMinute(),
  async run({ db, config, now }) {
    const users = await db.query<{ id: number }>(`SELECT id FROM users`);
    const totals = { created: 0, canceled: 0, sent: 0, failed: 0 };
    for (const u of users) {
      const r = await notifyUser({ db, config, now, fetch: notifyFetch }, u.id);
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += r[k];
    }
    return { status: 'ok', detail: totals };
  },
};

/**
 * Google Calendar, every minute (server/calendar/sync.ts): each connected account's calendars when they're due
 * (pushed to us, or not checked for 10 minutes), series further ahead, and time blocks out. Idempotent: an unchanged
 * event isn't written, and a block is found by its marker before one is made.
 */
export const googleJob: Job = {
  name: 'google',
  period: everyMinute(),
  async run({ db, config, now, fetch: f }) {
    if (!config.google) return { status: 'skipped', detail: { configured: false } };
    const r = await syncAll({ db, config, now, fetch: f ?? ((...a) => fetch(...a)), seal: sealer(config.sessionSecret, 'stored-secrets') });
    return { status: r.changed ? 'ok' : 'skipped', detail: r };
  },
};

/**
 * Calendar subscriptions (ICS addresses): each refreshed hourly (or when you ask), from public https addresses only;
 * unchanged events aren't written, and tasks tied to changed ones follow their links.
 */
export const icsJob: Job = {
  name: 'ics',
  period: everyMinute(),
  async run({ db, config, now, net }) {
    const r = await syncIcsAll({ db, now, net, seal: sealer(config.sessionSecret, 'stored-secrets') });
    return { status: r.calendars ? 'ok' : 'skipped', detail: r };
  },
};

export const JOBS: Job[] = [routinesJob, notifyJob, backupJob, offsiteJob, cleanupJob, purgeTrashJob, googleJob, icsJob];
