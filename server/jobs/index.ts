// The jobs that run in Phase 0. Later phases add theirs here (docs/plan.md).

import { createSnapshot } from '../backup/snapshot';
import { copyNewestOffsite } from '../backup/offsite';
import { type Job, dailyAt, everyHours } from './runner';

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
    const r = await copyNewestOffsite(db, config.offsite, now());
    if (!r.configured) return { status: 'skipped', detail: { configured: false } };
    return { status: r.uploaded ? 'ok' : 'skipped', detail: r };
  },
};

export const cleanupJob: Job = {
  name: 'cleanup',
  period: dailyAt('04:30'),
  async run({ db }) {
    const sessions = await db.query(`DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days' RETURNING id`);
    const attempts = await db.query(`DELETE FROM login_attempts WHERE at < now() - interval '30 days' RETURNING id`);
    const keys = await db.query(`DELETE FROM request_keys WHERE created_at < now() - interval '7 days' RETURNING key`);
    const runs = await db.query(`DELETE FROM job_runs WHERE started_at < now() - interval '90 days' RETURNING id`);
    return { status: 'ok', detail: { sessions: sessions.length, attempts: attempts.length, requestKeys: keys.length, jobRuns: runs.length } };
  },
};

export const PHASE0_JOBS: Job[] = [backupJob, offsiteJob, cleanupJob];
