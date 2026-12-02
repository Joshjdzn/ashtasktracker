// Background jobs, keyed by period. Each job says which period "now" falls in
// ("2026-12-01T09" for every 3 hours, "2026-12-01" for nightly), and runs at most
// once per period: a row in job_runs (job, run_key) is claimed first, under the
// job's advisory lock. A second process or an overlapping tick finds the row and
// skips. A failed run may be retried after 15 minutes. A run a restart or a crash
// cut off is picked up again at the next tick: its row still says 'running', and
// while this process holds the job's lock no other process can be running it, so
// the row can only belong to one that stopped (every job is idempotent).

import type { IcsNet } from '../calendar/ics';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { addDays } from '../../shared/time/civil';
import { civilOf } from '../../shared/time/zone';
import { errorSummary } from '../log';

export interface JobCtx {
  db: Db;
  config: Config;
  now: () => Date;
  /** outbound HTTP (Google, calendar subscriptions): the real fetch, or a stand-in in tests */
  fetch?: typeof fetch;
  /** fetching addresses you type in (calendar subscriptions): stand-ins in tests */
  net?: IcsNet;
}

export type JobOutcome = { status: 'ok' | 'skipped'; detail?: Record<string, unknown> } | void;

export interface Job {
  name: string;
  /** The period `now` belongs to, or null when the job shouldn't run yet. */
  period(now: Date, ctx: JobCtx): string | null;
  run(ctx: JobCtx): Promise<JobOutcome>;
}

/** Every `hours` hours, in the configured zone: "2026-12-01T09". */
export const everyHours = (hours: number) => (now: Date, ctx: JobCtx) => {
  const { date, time } = civilOf(now, ctx.config.defaultTz);
  const slot = Math.floor(Number(time.slice(0, 2)) / hours) * hours;
  return `${date}T${String(slot).padStart(2, '0')}`;
};

/** Every minute: "2026-12-01T15:04" (UTC). */
export const everyMinute = () => (now: Date) => now.toISOString().slice(0, 16);

/** Once a day, from `at` (HH:MM) in the configured zone: "2026-12-01". */
export const dailyAt = (at: string) => (now: Date, ctx: JobCtx) => {
  const { date, time } = civilOf(now, ctx.config.defaultTz);
  return time >= at ? date : `${addDays(date, -1)}`;
};

const running = new Set<string>();

export type RunResult = 'ran' | 'failed' | 'already_ran' | 'locked' | 'busy' | 'not_due';

export async function runJob(ctx: JobCtx, job: Job): Promise<RunResult> {
  const key = job.period(ctx.now(), ctx);
  if (!key) return 'not_due';
  if (running.has(job.name)) return 'busy';
  running.add(job.name);
  try {
    const out = await ctx.db.withLock(`job:${job.name}`, async (db) => {
      const claimed = await db.one<{ id: number }>(
        `INSERT INTO job_runs (job, run_key) VALUES ($1, $2)
         ON CONFLICT (job, run_key) DO UPDATE SET status = 'running', started_at = now(), finished_at = NULL, error = NULL
           WHERE job_runs.status = 'running' OR (job_runs.status = 'failed' AND job_runs.started_at < now() - interval '15 minutes')
         RETURNING id`,
        [job.name, key],
      );
      if (!claimed) return 'already_ran' as const;
      try {
        const result = await job.run({ ...ctx, db });
        await db.query(`UPDATE job_runs SET status = $2, finished_at = now(), detail = $3 WHERE id = $1`,
          [claimed.id, result?.status ?? 'ok', JSON.stringify(result?.detail ?? {})]);
        return 'ran' as const;
      } catch (err) {
        console.error(`[jobs] ${job.name} (${key}) failed: ${errorSummary(err)}`);
        await db.query(`UPDATE job_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
          [claimed.id, String((err as Error)?.message ?? err).slice(0, 2000)]);
        return 'failed' as const;
      }
    });
    return out.acquired ? out.value : 'locked';
  } finally {
    running.delete(job.name);
  }
}

/** Run every due job now and then once a minute. Returns a stop function. */
export function startJobs(ctx: JobCtx, jobs: Job[]): () => void {
  let stopped = false;
  const tick = async () => {
    for (const job of jobs) {
      if (stopped) return;
      await runJob(ctx, job).catch((err: unknown) => console.error(`[jobs] ${job.name} could not start: ${errorSummary(err)}`));
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
