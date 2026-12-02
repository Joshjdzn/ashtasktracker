// Phase 0 acceptance 11: one run per job and period, a failed run retried after
// 15 minutes, and (on real PostgreSQL) a second process skipping a period the
// first already claimed.

import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dailyAt, everyHours, runJob, type Job, type JobCtx } from '../server/jobs/runner';
import { Clock, TEST_URL, freshDb, testConfig } from './helpers';
import type { Db } from '../server/db/db';

let db: Db & { schema?: string };
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db.close(); });

const ctxAt = (iso: string): JobCtx => ({ db, config: testConfig(), now: new Clock(Date.parse(iso)).now });

describe('periods', () => {
  it('divide the day in the configured zone', () => {
    const c = ctxAt('2026-12-01T15:00:00Z'); // 10:00 ET
    expect(everyHours(3)(c.now(), c)).toBe('2026-12-01T09');
    expect(dailyAt('03:17')(c.now(), c)).toBe('2026-12-01');
    const early = ctxAt('2026-12-01T07:00:00Z'); // 02:00 ET: before 03:17, so still yesterday's run
    expect(dailyAt('03:17')(early.now(), early)).toBe('2026-11-30');
  });
});

describe('running', () => {
  it('runs once per period, however many times it is asked', async () => {
    let runs = 0;
    const job: Job = { name: 'count', period: everyHours(3), run: async () => { runs++; } };
    const c = ctxAt('2026-12-01T15:00:00Z');
    expect(await runJob(c, job)).toBe('ran');
    expect(await runJob(c, job)).toBe('already_ran');
    expect(await runJob(ctxAt('2026-12-01T16:59:00Z'), job)).toBe('already_ran'); // same 3-hour period
    expect(await runJob(ctxAt('2026-12-01T17:00:00Z'), job)).toBe('ran'); // next period (12:00 ET)
    expect(runs).toBe(2);
  });

  it('records a failure and retries it only after 15 minutes', async () => {
    let calls = 0;
    const job: Job = { name: 'flaky', period: everyHours(3), run: async () => { calls++; if (calls === 1) throw new Error('storage down'); } };
    const c = ctxAt('2026-12-01T15:00:00Z');
    const quiet = console.error;
    console.error = () => undefined;
    try {
      expect(await runJob(c, job)).toBe('failed');
    } finally {
      console.error = quiet;
    }
    expect(await db.one(`SELECT status, error FROM job_runs WHERE job = 'flaky'`)).toEqual({ status: 'failed', error: 'storage down' });
    expect(await runJob(c, job)).toBe('already_ran');
    await db.query(`UPDATE job_runs SET started_at = started_at - interval '16 minutes' WHERE job = 'flaky'`);
    expect(await runJob(c, job)).toBe('ran');
    expect((await db.one<{ status: string }>(`SELECT status FROM job_runs WHERE job = 'flaky'`))?.status).toBe('ok');
  });

  it('picks up a run a restart cut off, once; a finished one stays finished', async () => {
    let runs = 0;
    const job: Job = { name: 'nightly', period: dailyAt('03:17'), run: async () => { runs++; } };
    const c = ctxAt('2026-12-01T15:00:00Z');
    // the process stopped mid-run: the row still says running, and no one holds the job's lock
    await db.query(`INSERT INTO job_runs (job, run_key, status, started_at) VALUES ('nightly', '2026-12-01', 'running', now() - interval '2 minutes')`);
    expect(await runJob(c, job)).toBe('ran');
    expect(runs).toBe(1);
    expect((await db.one<{ status: string }>(`SELECT status FROM job_runs WHERE job = 'nightly'`))?.status).toBe('ok');
    expect(await runJob(c, job)).toBe('already_ran');
    expect(runs).toBe(1);
  });
});

describe.runIf(TEST_URL)('across processes (PostgreSQL)', () => {
  it('lets only one process run a period: the other skips it', async () => {
    const run = (label: string) => new Promise<string>((resolve, reject) => {
      const p = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/run-slow-job.ts'], {
        env: { ...process.env, TEST_DATABASE_URL: TEST_URL!, TEST_SCHEMA: db.schema!, LABEL: label }, stdio: ['ignore', 'pipe', 'inherit'],
      });
      let out = '';
      p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
      p.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}: ${out}`))));
    });
    const results = await Promise.all([run('a'), run('b')]);
    expect(results.filter((r) => r === 'ran')).toHaveLength(1);
    expect(results.filter((r) => r === 'locked' || r === 'already_ran')).toHaveLength(1);
    const rows = await db.query(`SELECT 1 FROM job_runs WHERE job = 'slow'`);
    expect(rows).toHaveLength(1);
  });
});
