// Phase 8 #9: Settings → Status shows what needs you (backups, each background
// job, calendar connections, failed deliveries) from what the server records,
// for your account only, and says when it's all working.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StatusItem, SystemStatus } from '../shared/api';
import { createSnapshot } from '../server/backup/snapshot';
import { JOBS } from '../server/jobs/index';
import { runJob } from '../server/jobs/runner';
import { call, signInFully, testApp } from './helpers';

let t: Awaited<ReturnType<typeof testApp>>;
let cookie: string;
beforeAll(async () => {
  t = await testApp();
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const status = async () => (await call(t.app, { url: '/api/status', cookie })).json as unknown as SystemStatus;
const item = (s: SystemStatus, id: string) => s.items.find((i) => i.id === id) as StatusItem;

describe('status', () => {
  it('is yours only: signed out, nothing', async () => {
    expect((await call(t.app, { url: '/api/status' })).status).toBe(401);
  });

  it('before anything has run: no backup and jobs that haven’t run need you; off-site isn’t set up', async () => {
    const s = await status();
    expect(item(s, 'backups').state).toBe('attention');
    expect(item(s, 'job:routines')).toMatchObject({ state: 'attention', detail: expect.stringMatching(/^Hasn’t run yet/) });
    expect(item(s, 'offsite')).toMatchObject({ state: 'off', detail: expect.stringMatching(/only in this server’s database/) });
    // jobs for things this server doesn't have (Google, off-site) aren't listed
    expect(s.items.some((i) => i.id === 'job:google' || i.id === 'job:offsite-backup')).toBe(false);
    expect(s.attention).toBe(s.items.filter((i) => i.state === 'attention').length);
  });

  it('once backups and jobs have run, they’re working', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true, now: t.clock.now() });
    const ctx = { db: t.db, config: t.config, now: () => new Date() };
    for (const job of JOBS) await runJob(ctx, job);
    const s = await status();
    expect(item(s, 'backups').state).toBe('ok');
    for (const id of ['job:routines', 'job:notify', 'job:backup', 'job:cleanup', 'job:purge-trash', 'job:ics']) expect(item(s, id).state, id).toBe('ok');
    expect(s.attention).toBe(0);
  });

  it('a job whose last run failed needs you, with what it said; one cut off long ago too', async () => {
    await t.db.query(`UPDATE job_runs SET status = 'failed', error = 'storage unavailable' WHERE id = (SELECT max(id) FROM job_runs WHERE job = 'cleanup')`);
    await t.db.query(`UPDATE job_runs SET status = 'running', finished_at = NULL, started_at = now() - interval '2 hours' WHERE id = (SELECT max(id) FROM job_runs WHERE job = 'purge-trash')`);
    const s = await status();
    expect(item(s, 'job:cleanup')).toMatchObject({ state: 'attention', detail: expect.stringContaining('storage unavailable') });
    expect(item(s, 'job:purge-trash')).toMatchObject({ state: 'attention', detail: expect.stringMatching(/over an hour/) });
  });

  it('a Google account to reconnect, a subscription that can’t refresh and failed deliveries need you; another account’s don’t show', async () => {
    await t.db.query(`INSERT INTO calendar_accounts (user_id, account_email, status) VALUES (1, 'me@example.com', 'needs_reauth')`);
    await t.db.query(`INSERT INTO calendars (user_id, source, name, selected, sync_error) VALUES (1, 'ics', 'School term dates', true, 'The address answered 404.')`);
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('someone@example.com', 'x') RETURNING id`))!.id;
    await t.db.query(`INSERT INTO calendars (user_id, source, name, selected, sync_error) VALUES ($1, 'ics', 'Their feed', true, 'Their error')`, [other]);
    const n = (await t.db.one<{ id: number }>(
      `INSERT INTO notifications (user_id, dedupe_key, category, title, channels, fire_at) VALUES (1, 'status-test', 'reminder', 'Call the plumber', ARRAY['push'], now()) RETURNING id`))!.id;
    await t.db.query(`INSERT INTO deliveries (notification_id, channel, state, last_error) VALUES ($1, 'push', 'failed', 'The push service answered 500.')`, [n]);
    const s = await status();
    expect(s.items.find((i) => i.title === 'Google Calendar (me@example.com)')).toMatchObject({ state: 'attention', detail: expect.stringMatching(/connect again/), link: '/settings/calendar' });
    expect(s.items.find((i) => i.title === 'Subscription: School term dates')).toMatchObject({ state: 'attention', detail: expect.stringContaining('404') });
    expect(item(s, 'delivery:push')).toMatchObject({ state: 'attention', detail: expect.stringMatching(/^1 couldn’t be delivered in the last day: The push service answered 500/) });
    expect(JSON.stringify(s)).not.toContain('Their');
  });

  it('with JOBS=off, says nothing in the background runs', async () => {
    const off = await testApp({ db: t.db, clock: t.clock, config: { ...t.config, jobs: false } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = (await call(off.app, { url: '/api/status', cookie })).json as unknown as SystemStatus;
    expect(item(s, 'jobs')).toMatchObject({ state: 'attention', title: 'Background jobs are off' });
    vi.restoreAllMocks();
    await off.app.close();
  });
});
