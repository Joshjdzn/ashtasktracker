// Routines on the server, on a fake clock: your communication schedule end to
// end, the materialiser minute by minute (each step twice), downtime catch-up,
// the missed policies, edits, pauses, Away Mode, travel, goals, progress and
// timers, offline completion from two devices, and a restore. E-numbers refer
// to docs/recurrence.md §15 (the engine's own are in test/recurrence.test.ts).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import type { Routine, Task } from '../shared/tasks/model';
import { spec, type RuleSpec } from '../shared/recurrence/rule';
import { runOps } from '../server/ops/run';
import { materializeUser } from '../server/routines/engine';
import { runJob } from '../server/jobs/runner';
import { routinesJob } from '../server/jobs/index';
import { createSnapshot } from '../server/backup/snapshot';
import { restoreBackup } from '../server/backup/restore';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;
type T = Awaited<ReturnType<typeof testApp>>;

/** A fresh account on its own clock, with helpers for ops and the job. */
async function world(start = '2026-12-01T13:00:00Z') {
  const clock = new Clock(Date.parse(start));
  const t: T = await testApp({ clock });
  const userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  const run = async (...ops: NewOp[]): Promise<OpResult[]> => {
    const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
    for (const r of rs) if (!r.ok) throw new Error(`${r.error?.message}`);
    return rs;
  };
  const tick = () => materializeUser(t.db, userId, clock.now());
  const at = (iso: string) => { clock.t = Date.parse(iso); };
  const occ = async (routineId: number) => t.db.query<{ id: number; occurrence_key: string; status: string; completed_at: string | null; window_end: string | null; missed_count: number; progress_amount: number; carried_into_id: number | null; scheduled_date: string; scheduled_time: string | null; window_start: string }>(
    `SELECT id, occurrence_key, status, completed_at, window_start, window_end, missed_count, progress_amount::float8 AS progress_amount, carried_into_id, scheduled_date, to_char(scheduled_time, 'HH24:MI') AS scheduled_time
       FROM tasks WHERE routine_id = $1 AND deleted_at IS NULL ORDER BY window_start, occurrence_key`, [routineId]);
  const routine = async (title: string, rule: Partial<RuleSpec>, fields: Record<string, unknown> = {}) => {
    const key = randomUUID();
    const [r] = await run({ type: 'routine.create', key, ruleKey: randomUUID(), fields: { title, ...fields }, rule: spec({ startDate: '2026-12-01', ...rule }) });
    return r!.routines![0]!;
  };
  return { t, clock, userId, run, tick, at, occ, routine, close: async () => { await t.app.close(); await t.db.close(); } };
}

const msgTimes = [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening' }];

describe('your communication routines (S3)', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let texts: Routine, whatsapp: Routine, imessage: Routine, email: Routine;
  beforeAll(async () => {
    w = await world('2026-12-01T13:00:00Z'); // 8 AM in New York
    const [g] = await w.run({ type: 'group.create', key: randomUUID(), fields: { name: 'Messages' } });
    const groupId = g!.groups![0]!.id;
    const common = { preset: 'communication', necessity: 'must', missedPolicy: 'expire', groupId };
    texts = await w.routine('Texts', { freq: 'daily', times: msgTimes }, { ...common, channel: 'text' });
    whatsapp = await w.routine('WhatsApp', { freq: 'daily', times: msgTimes }, { ...common, channel: 'whatsapp' });
    imessage = await w.routine('iMessage', { freq: 'daily', times: msgTimes }, { ...common, channel: 'imessage' });
    email = await w.routine('Email', { freq: 'daily' }, { ...common, channel: 'email' });
  });
  afterAll(() => w.close());

  it('each platform has its own 10:00 occurrence, made ahead of its window; the evening one comes later', async () => {
    for (const r of [texts, whatsapp, imessage]) expect((await w.occ(Number(r.id))).map((o) => o.occurrence_key)).toEqual(['2026-12-01T10:00']);
    expect((await w.occ(Number(email.id))).map((o) => o.occurrence_key)).toEqual(['2026-12-01']);
  });

  it('ticking WhatsApp at 10:30 completes that platform only, and not the WhatsApp replies you owe', async () => {
    const [reply] = await w.run({ type: 'task.create', key: randomUUID(), fields: { title: 'Reply to Sam about Saturday', channel: 'whatsapp' } });
    w.at('2026-12-01T15:30:00Z');
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: whatsapp.id, key: '2026-12-01T10:00' }, action: 'done' });
    expect((await w.occ(Number(whatsapp.id)))[0]!.status).toBe('done');
    expect((await w.occ(Number(texts.id)))[0]!.status).toBe('open');
    const still = await w.t.db.one<{ status: string }>(`SELECT status FROM tasks WHERE id = $1`, [reply!.tasks![0]!.id]);
    expect(still!.status).toBe('inbox');
  });

  it('the morning session closes at 13:00: what wasn’t done is missed, and email is still open for the day', async () => {
    w.at('2026-12-01T18:01:00Z'); // 13:01 ET
    await w.tick();
    expect((await w.occ(Number(texts.id)))[0]).toMatchObject({ status: 'missed' });
    expect((await w.occ(Number(imessage.id)))[0]).toMatchObject({ status: 'missed' });
    expect((await w.occ(Number(whatsapp.id)))[0]).toMatchObject({ status: 'done' });
    expect((await w.occ(Number(email.id)))[0]).toMatchObject({ status: 'open' });
  });

  it('the evening session appears for 22:00, separate from the morning, and an 00:30 tick is on time (4 AM rollover)', async () => {
    w.at('2026-12-01T22:00:00Z'); await w.tick(); // 17:00 ET: within the lead time of 22:00
    expect((await w.occ(Number(texts.id))).map((o) => [o.occurrence_key, o.status])).toEqual([['2026-12-01T10:00', 'missed'], ['2026-12-01T22:00', 'open']]);
    w.at('2026-12-02T05:30:00Z'); // 00:30 ET the next calendar day
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: texts.id, key: '2026-12-01T22:00' }, action: 'done' });
    const evening = (await w.occ(Number(texts.id)))[1]!;
    expect(evening.status).toBe('done');
    expect(Date.parse(evening.completed_at!)).toBeLessThan(Date.parse(evening.window_end!));
  });

  it('after a week, nothing has piled up: at most one open per platform, and the history is kept', async () => {
    for (let h = 0; h < 7 * 24; h += 0.5) { w.clock.advance(30 * 60_000); await w.tick(); }
    for (const r of [texts, whatsapp, imessage, email]) {
      const rows = await w.occ(Number(r.id));
      const started = rows.filter((o) => o.status === 'open' && Date.parse(o.window_start) <= w.clock.t);
      expect(started.length).toBeLessThanOrEqual(1); // the current one; the next may already be made, ahead of its window
      expect(rows.filter((o) => o.status === 'open').length).toBeLessThanOrEqual(2);
      expect(rows.filter((o) => o.status === 'missed').length).toBeGreaterThan(5);
    }
    expect((await w.occ(Number(texts.id))).length).toBeGreaterThanOrEqual(15); // two a day, each recorded
  });
});

describe('the materialiser is idempotent, minute by minute', () => {
  it('10 simulated days, every minute, each step run twice, give identical rows; the job claims each minute once', async () => {
    const w = await world('2026-12-01T09:00:00Z');
    await w.routine('Messages', { freq: 'daily', times: msgTimes });
    await w.routine('Water the plants', { freq: 'daily', interval: 3 }, { missedPolicy: 'carry_one' });
    await w.routine('Rent', { freq: 'monthly', byMonthDay: [1], deadlineDays: 4, tz: 'America/New_York' }, { missedPolicy: 'carry_each' });
    await w.routine('Exercise', { mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3 }, { necessity: 'optional' });
    const snap = async () => JSON.stringify(await w.t.db.query(`SELECT routine_id, occurrence_key, status, window_start, window_end, missed_count, carried_into_id FROM tasks ORDER BY routine_id, occurrence_key`));
    for (let m = 0; m < 10 * 24 * 60; m++) {
      await w.tick();
      const first = m % 97 === 0 ? await snap() : null; // compare a sample of minutes in full; every minute runs twice
      await w.tick();
      if (first) expect(await snap()).toBe(first);
      w.clock.advance(60_000);
    }
    const rows = await w.t.db.query<{ n: number; k: number }>(`SELECT count(*)::int8 AS n, count(DISTINCT (routine_id, occurrence_key))::int8 AS k FROM tasks`);
    expect(rows[0]!.n).toBe(rows[0]!.k);
    // the job itself: one run per minute, a second claim of the same minute does nothing
    const ctx = { db: w.t.db, config: w.t.config, now: w.clock.now };
    expect(await runJob(ctx, routinesJob)).toBe('ran');
    expect(await runJob(ctx, routinesJob)).toBe('already_ran');
    await w.close();
  }, 600_000);

  it('E34 two instances at once: the job runs once per minute, and racing materialisers still leave one row per slot', async () => {
    const w = await world('2026-12-01T09:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    w.at('2026-12-04T15:00:00Z');
    const ctx = { db: w.t.db, config: w.t.config, now: w.clock.now };
    const outcomes = await Promise.all([runJob(ctx, routinesJob), runJob(ctx, routinesJob)]);
    expect(outcomes.filter((o) => o === 'ran')).toHaveLength(1);
    await Promise.all([w.tick(), w.tick(), w.tick()]);
    const keys = (await w.occ(Number(r.id))).map((o) => o.occurrence_key);
    expect(keys.length).toBe(new Set(keys).size);
    expect(keys).toContain('2026-12-04T10:00');
    await w.close();
  });

  it('E4: three days of downtime catch up as missed rows, no duplicates, and today is normal', async () => {
    const w = await world('2026-12-05T13:00:00Z'); // Saturday 8 AM
    const r = await w.routine('Messages', { startDate: '2026-12-05', freq: 'daily', times: msgTimes });
    await w.tick();
    w.at('2026-12-08T14:00:00Z'); // Tuesday 9 AM, after the server was down
    await w.tick(); await w.tick();
    const rows = await w.occ(Number(r.id));
    expect(rows.map((o) => o.occurrence_key)).toEqual([
      '2026-12-05T10:00', '2026-12-05T22:00', '2026-12-06T10:00', '2026-12-06T22:00', '2026-12-07T10:00', '2026-12-07T22:00', '2026-12-08T10:00']);
    expect(rows.slice(0, 6).every((o) => o.status === 'missed')).toBe(true);
    expect(rows[6]!.status).toBe('open');
    await w.close();
  });
});

describe('missed policies', () => {
  it('E24 keep the latest: missed twice leaves one open with missed_count 2, the missed ones chained to it', async () => {
    const w = await world('2026-12-01T09:00:00Z');
    const r = await w.routine('Water the plants', { freq: 'daily', interval: 2 }, { missedPolicy: 'carry_one' });
    for (const d of ['2026-12-03', '2026-12-05']) { w.at(`${d}T10:00:00Z`); await w.tick(); }
    const rows = await w.occ(Number(r.id));
    const open = rows.filter((o) => o.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0]!).toMatchObject({ occurrence_key: '2026-12-05', missed_count: 2 });
    expect(rows.filter((o) => o.status === 'missed').map((o) => o.carried_into_id)).toEqual([expect.any(Number), open[0]!.id]);
    await w.close();
  });
  it('E25 carry each forward: rent unpaid in December and January is two open rows, each due on its own date', async () => {
    const w = await world('2026-12-01T09:00:00Z');
    const r = await w.routine('Rent', { freq: 'monthly', byMonthDay: [1], deadlineDays: 4 }, { missedPolicy: 'carry_each', preset: 'bill' });
    w.at('2027-01-01T12:00:00Z'); await w.tick();
    w.at('2027-01-10T12:00:00Z'); await w.tick();
    const rows = await w.t.db.query<{ occurrence_key: string; status: string; deadline_date: string }>(`SELECT occurrence_key, status, deadline_date FROM tasks WHERE routine_id = $1 ORDER BY occurrence_key`, [r.id]);
    expect(rows).toEqual([{ occurrence_key: '2026-12-01', status: 'open', deadline_date: '2026-12-05' }, { occurrence_key: '2027-01-01', status: 'open', deadline_date: '2027-01-05' }]);
    await w.close();
  });
  it('shift the schedule: done three days late, the next is counted from then, and nothing in between is missed', async () => {
    const w = await world('2026-12-01T09:00:00Z');
    const r = await w.routine('Deep clean the bathroom', { freq: 'daily', interval: 3 }, { missedPolicy: 'shift' });
    w.at('2026-12-05T15:00:00Z'); await w.tick(); // 12/1's is overdue; nothing new opens
    expect((await w.occ(Number(r.id))).map((o) => [o.occurrence_key, o.status])).toEqual([['2026-12-01', 'open']]);
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-01' }, action: 'done' });
    w.at('2026-12-08T15:00:00Z'); await w.tick();
    const rows = await w.occ(Number(r.id));
    expect(rows.map((o) => [o.occurrence_key, o.status])).toEqual([['2026-12-01', 'done'], ['2026-12-08', 'open']]); // 12/5 + 3
    expect(rows.some((o) => o.status === 'missed')).toBe(false);
    await w.close();
  });
  it('grace: done within the grace period counts as late, not missed; after it, missed', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Take the pills', { freq: 'daily', times: [{ at: '09:00', after: 60 }], graceMin: 60 }, {});
    w.at('2026-12-02T13:00:00Z'); await w.tick(); // 8 AM day 2
    w.at('2026-12-02T15:30:00Z'); await w.tick(); // 10:30: window closed at 10:00, grace until 11:00
    expect((await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-02T09:00')!.status).toBe('open');
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-02T09:00' }, action: 'done' });
    const done = (await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-02T09:00')!;
    expect(done.status).toBe('done');
    expect(Date.parse(done.completed_at!)).toBeGreaterThan(Date.parse(done.window_end!)); // late
    w.at('2026-12-03T16:01:00Z'); await w.tick(); // day 3, 11:01
    expect((await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-03T09:00')!.status).toBe('missed');
    await w.close();
  });
});

describe('acting on occurrences', () => {
  it('E32 tomorrow’s done today: made and done now, and the job adds nothing later', async () => {
    const w = await world('2026-12-01T15:00:00Z');
    const r = await w.routine('Take out the trash', { freq: 'weekly', byWeekday: ['WE'] });
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-02' }, action: 'done' });
    w.at('2026-12-02T12:00:00Z'); await w.tick(); await w.tick();
    expect((await w.occ(Number(r.id))).map((o) => [o.occurrence_key, o.status])).toEqual([['2026-12-02', 'done']]);
    await w.close();
  });
  it('E33 two devices complete the same occurrence offline: one row, done once, both changes accepted', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    // both made offline before the server had the row; they arrive later, in either order
    const phone = { id: randomUUID(), type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-02T10:00' }, action: 'done', at: '2026-12-02T15:10:00.000Z' };
    const laptop = { id: randomUUID(), type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-02T10:00' }, action: 'done', at: '2026-12-02T15:20:00.000Z' };
    w.at('2026-12-02T20:00:00Z');
    const rs = [...await runOps(w.t.db, w.userId, [phone], { now: w.clock.now }), ...await runOps(w.t.db, w.userId, [laptop], { now: w.clock.now })];
    expect(rs.every((x) => x.ok)).toBe(true);
    await w.tick();
    const rows = (await w.occ(Number(r.id))).filter((o) => o.occurrence_key === '2026-12-02T10:00');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'done', completed_at: '2026-12-02T15:10:00.000Z' }); // the earlier, offline time, inside the window
    await w.close();
  });
  it('early and late: done before its window counts for its own slot; missed then “I did do it” is done late', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-01T22:00' }, action: 'done' }); // at 8 AM
    expect((await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-01T22:00')!.status).toBe('done');
    w.at('2026-12-01T18:30:00Z'); await w.tick();
    expect((await w.occ(Number(r.id)))[0]!.status).toBe('missed');
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-01T10:00' }, action: 'done' });
    const late = (await w.occ(Number(r.id)))[0]!;
    expect(late.status).toBe('done');
    expect(late.completed_at).toBe('2026-12-01T18:30:00.000Z');
    await w.close();
  });
  it('a key the schedule doesn’t have is refused in plain words', async () => {
    const w = await world();
    const r = await w.routine('Trash', { freq: 'weekly', byWeekday: ['WE'] });
    const [x] = await runOps(w.t.db, w.userId, [{ id: randomUUID(), type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-03' }, action: 'done' }], { now: w.clock.now });
    expect(x).toMatchObject({ ok: false, error: { message: 'That occurrence isn’t part of the schedule (any more).' } });
    await w.close();
  });
  it('E37 a deleted occurrence keeps its key: it isn’t made again, and Undo brings it back', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    const id = (await w.occ(Number(r.id)))[0]!.id;
    const [del] = await w.run({ type: 'task.delete', refs: [id] });
    await w.tick(); await w.tick();
    expect((await w.occ(Number(r.id))).map((o) => o.occurrence_key)).not.toContain('2026-12-01T10:00');
    await w.run({ type: 'undo', batchId: del!.batchId! });
    expect((await w.occ(Number(r.id))).map((o) => o.occurrence_key)).toContain('2026-12-01T10:00');
    await w.close();
  });
});

describe('editing routines and occurrences', () => {
  it('E18 “this and future” removes 22:00: tonight’s pending one is cancelled, or kept as a one-off task', async () => {
    const w = await world('2026-12-01T22:00:00Z'); // 17:00 ET: tonight’s 22:00 exists
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    const r2 = await w.routine('Messages too', { freq: 'daily', times: msgTimes });
    await w.run({ type: 'routine.reschedule', ref: r.id, ruleKey: randomUUID(), from: '2026-12-01', rule: spec({ startDate: '2026-12-01', freq: 'daily', times: [msgTimes[0]!] }) });
    expect((await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-01T22:00')!.status).toBe('canceled');
    await w.run({ type: 'routine.reschedule', ref: r2.id, ruleKey: randomUUID(), from: '2026-12-01', keepAsTasks: ['2026-12-01T22:00'], rule: spec({ startDate: '2026-12-01', freq: 'daily', times: [msgTimes[0]!] }) });
    const kept = await w.t.db.one<{ kind: string; routine_id: number | null; status: string }>(`SELECT kind, routine_id, status FROM tasks WHERE title = 'Messages too' AND to_char(scheduled_time, 'HH24:MI') = '22:00'`);
    expect(kept).toMatchObject({ kind: 'task', routine_id: null, status: 'open' });
    await w.close();
  });
  it('E19 moving 22:00 to 21:00 when tonight’s is already done: the done one stays, 21:00 starts tomorrow', async () => {
    const w = await world('2026-12-01T22:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    w.at('2026-12-02T03:10:00Z'); // 22:10 ET
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-01T22:00' }, action: 'done' });
    await w.run({ type: 'routine.reschedule', ref: r.id, ruleKey: randomUUID(), from: '2026-12-01', rule: spec({ startDate: '2026-12-01', freq: 'daily', times: [msgTimes[0]!, { at: '21:00', label: 'Evening' }] }) });
    w.at('2026-12-02T20:00:00Z'); await w.tick();
    // (made at 17:00, so this morning's 10:00 was never part of it: E35)
    expect((await w.occ(Number(r.id))).map((o) => [o.occurrence_key, o.status])).toEqual([
      ['2026-12-01T22:00', 'done'], ['2026-12-02T10:00', 'missed'], ['2026-12-02T21:00', 'open']]);
    await w.close();
  });
  it('E20 one occurrence moved to 15:00 keeps it when the routine moves to 11:00', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Stand-up', { freq: 'daily', times: [{ at: '10:00' }] });
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: '2026-12-01T10:00' }, action: 'edit', changes: { scheduledTime: '15:00' } });
    await w.run({ type: 'routine.reschedule', ref: r.id, ruleKey: randomUUID(), from: '2026-12-01', rule: spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '11:00' }] }) });
    const rows = await w.occ(Number(r.id));
    expect(rows.find((o) => o.occurrence_key === '2026-12-01T10:00')).toMatchObject({ status: 'open', scheduled_time: '15:00' });
    expect(rows.find((o) => o.occurrence_key === '2026-12-01T11:00')).toBeTruthy();
    await w.close();
  });
  it('history is preserved when the schedule changes: past rows keep their old version and status', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    w.at('2026-12-03T13:00:00Z'); await w.tick();
    const before = JSON.stringify((await w.occ(Number(r.id))).filter((o) => o.status !== 'open'));
    await w.run({ type: 'routine.reschedule', ref: r.id, ruleKey: randomUUID(), from: '2026-12-03', rule: spec({ startDate: '2026-12-03', freq: 'weekly', byWeekday: ['MO'], times: [{ at: '09:00' }] }) });
    expect(JSON.stringify((await w.occ(Number(r.id))).filter((o) => o.status !== 'open' && o.status !== 'canceled'))).toBe(before);
    await w.close();
  });
  it('concurrent edits: a stale change to the same routine field comes back as a conflict', async () => {
    const w = await world();
    const r = await w.routine('Weekly report', { freq: 'weekly', byWeekday: ['FR'] }, { preset: 'work' });
    await w.run({ type: 'routine.update', ref: r.id, changes: { title: 'Weekly report to Dana' }, base: { title: 'Weekly report' } });
    const [x] = await w.run({ type: 'routine.update', ref: r.id, changes: { title: 'Friday report', necessity: 'optional' }, base: { title: 'Weekly report', necessity: 'must' } });
    expect(x!.conflicts).toEqual([{ field: 'routine.title', mine: 'Friday report', theirs: 'Weekly report to Dana' }]);
    expect(x!.routines![0]).toMatchObject({ title: 'Weekly report to Dana', necessity: 'optional' });
    await w.close();
  });
  it('a temporary exception (E21) replaces the schedule for its dates, then the usual one resumes', async () => {
    const w = await world('2026-12-19T13:00:00Z');
    const r = await w.routine('Messages', { startDate: '2026-12-19', freq: 'daily', times: msgTimes });
    await w.run({ type: 'routine.exception', ref: r.id, ruleKey: randomUUID(), from: '2026-12-20', until: '2026-12-22', rule: spec({ startDate: '2026-12-20', freq: 'daily', times: [{ at: '12:00' }] }) });
    for (let i = 0; i < 4 * 24; i++) { w.clock.advance(3_600_000); await w.tick(); }
    expect((await w.occ(Number(r.id))).map((o) => o.occurrence_key)).toEqual([
      '2026-12-19T10:00', '2026-12-19T22:00', '2026-12-20T12:00', '2026-12-21T12:00', '2026-12-22T10:00', '2026-12-22T22:00', '2026-12-23T10:00']);
    await w.close();
  });
});

describe('pauses and Away Mode', () => {
  it('E23 pausing with an open occurrence closes it as skipped; resuming brings no backlog', async () => {
    const w = await world('2026-12-01T14:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    w.at('2026-12-01T15:30:00Z'); // 10:30, the morning window is open
    const [p] = await w.run({ type: 'pause.create', key: randomUUID(), routineRef: r.id, groupRef: null, fields: { startsOn: '2026-12-01', endsOn: '9999-12-31', reason: 'Sick' } });
    expect((await w.occ(Number(r.id)))[0]!.status).toBe('skipped');
    w.at('2026-12-04T15:00:00Z'); await w.tick();
    expect(await w.occ(Number(r.id))).toHaveLength(1);
    await w.run({ type: 'pause.update', ref: p!.pauses![0]!.id, changes: { endsOn: '2026-12-03' } }); // resume today, at 10:00
    w.at('2026-12-04T22:00:00Z'); await w.tick(); // 17:00: tonight's is made; this morning's (10:00, as you resumed) isn't a backlog
    expect((await w.occ(Number(r.id))).map((o) => [o.occurrence_key, o.status])).toEqual([['2026-12-01T10:00', 'skipped'], ['2026-12-04T22:00', 'open']]);
    await w.close();
  });
  it('Away Mode pauses everything except what you keep going (rent)', async () => {
    const w = await world('2026-12-10T13:00:00Z');
    const msgs = await w.routine('Messages', { startDate: '2026-12-10', freq: 'daily', times: msgTimes });
    const rent = await w.routine('Rent', { startDate: '2026-12-15', freq: 'monthly', byMonthDay: [15] }, { missedPolicy: 'carry_each' });
    await w.run({ type: 'pause.create', key: randomUUID(), routineRef: null, groupRef: null, fields: { startsOn: '2026-12-11', endsOn: '2026-12-20', reason: 'Away', exceptRoutines: [rent.id] } });
    for (let i = 0; i < 12; i++) { w.clock.advance(86_400_000); await w.tick(); }
    const m = (await w.occ(Number(msgs.id))).map((o) => o.occurrence_key);
    expect(m.some((k) => k >= '2026-12-11' && k < '2026-12-21')).toBe(false);
    expect((await w.occ(Number(rent.id))).map((o) => o.occurrence_key)).toEqual(['2026-12-15']);
    await w.close();
  });
});

describe('travel and the clock', () => {
  it('E16 you move from New York to London: today’s untouched floating 10:00 becomes 10:00 London; history stays in New York time', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    w.at('2026-12-02T13:00:00Z'); await w.tick();
    const yesterday = (await w.occ(Number(r.id))).find((o) => o.occurrence_key === '2026-12-01T10:00')!;
    w.at('2026-12-02T08:00:00Z'); // 08:00 London (before New York's 10:00 window opens)
    const cookie = await signIn(w);
    expect((await call(w.t.app, { method: 'PATCH', url: '/api/me/profile', body: { currentTz: 'Europe/London' }, cookie })).status).toBe(200);
    const rows = await w.occ(Number(r.id));
    expect(rows.find((o) => o.occurrence_key === '2026-12-02T10:00')!.window_start).toBe('2026-12-02T10:00:00.000Z'); // 10:00 London
    expect(rows.find((o) => o.occurrence_key === '2026-12-01T10:00')!.window_start).toBe(yesterday.window_start);
    await w.close();
  });
  it('daylight saving: a 02:30 routine across spring forward gets one occurrence a day, at 03:30 on the night itself', async () => {
    const w = await world('2026-03-07T04:00:00Z');
    const r = await w.routine('Late check', { startDate: '2026-03-07', freq: 'daily', times: [{ at: '02:30' }] });
    for (let i = 0; i < 3 * 24; i++) { w.clock.advance(3_600_000); await w.tick(); }
    const rows = await w.occ(Number(r.id));
    expect(rows.slice(0, 3).map((o) => [o.occurrence_key, o.window_start])).toEqual([
      ['2026-03-07T02:30', '2026-03-07T07:30:00.000Z'], ['2026-03-08T02:30', '2026-03-08T07:30:00.000Z'], ['2026-03-09T02:30', '2026-03-09T06:30:00.000Z']]);
    await w.close();
  });
  it('E36 changing the rollover from 04:00 to 02:00 leaves stored windows as they were', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Email', { freq: 'daily' });
    const before = (await w.occ(Number(r.id)))[0]!;
    const cookie = await signIn(w);
    expect((await call(w.t.app, { method: 'PATCH', url: '/api/me/profile', body: { dayRollover: '02:00' }, cookie })).status).toBe(200);
    expect((await w.occ(Number(r.id)))[0]).toEqual(before);
    await w.close();
  });
});

describe('goals, measures and timers (S9)', () => {
  it('exercise 3 times a week: “1 of 3” after one +1, done at the third, nothing more until next week; a short week is missed with its progress', async () => {
    const w = await world('2026-11-30T14:00:00Z'); // Monday
    const r = await w.routine('Exercise', { startDate: '2026-11-30', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3, stretch: 4 }, { necessity: 'optional', preset: 'habit' });
    const k = 'g:2026-11-30';
    const plus = () => w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: k }, action: 'progress', amount: 1 });
    await plus();
    expect((await w.occ(Number(r.id)))[0]).toMatchObject({ progress_amount: 1, status: 'open' });
    await plus(); await plus();
    expect((await w.occ(Number(r.id)))[0]).toMatchObject({ progress_amount: 3, status: 'done' });
    // next week: two, then the week ends (Monday 04:00)
    w.at('2026-12-07T14:00:00Z'); await w.tick();
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: 'g:2026-12-07' }, action: 'progress', amount: 2 });
    w.at('2026-12-14T09:01:00Z'); await w.tick(); // Monday 04:01 ET
    const rows = await w.occ(Number(r.id));
    expect(rows.find((o) => o.occurrence_key === 'g:2026-12-07')).toMatchObject({ status: 'missed', progress_amount: 2 });
    expect(rows.find((o) => o.occurrence_key === 'g:2026-12-14')).toMatchObject({ status: 'open' });
    await w.close();
  });
  it('progress late on Sunday night, before the 4 AM rollover, still counts for that week', async () => {
    const w = await world('2026-12-06T14:00:00Z'); // Sunday
    const r = await w.routine('Exercise', { startDate: '2026-11-30', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3 });
    w.at('2026-12-07T07:00:00Z'); // Monday 02:00 ET: still Sunday's logical day
    await w.tick();
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: r.id, key: 'g:2026-11-30' }, action: 'progress', amount: 1 });
    expect((await w.occ(Number(r.id))).find((o) => o.occurrence_key === 'g:2026-11-30')!.progress_amount).toBe(1);
    await w.close();
  });
  it('reading 30 minutes: a 20-minute timer plus 10 typed minutes completes it; 8 glasses counts up, a correction reopens it', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const reading = await w.routine('Reading', { freq: 'daily', times: [{ at: '21:00' }], measure: 'duration', target: 30 }, { necessity: 'optional' });
    const key = '2026-12-01T21:00';
    w.at('2026-12-02T02:00:00Z');
    const [s] = await w.run({ type: 'timer.start', taskRef: null, occurrence: { routineRef: reading.id, key } });
    expect(s!.timer).toMatchObject({ startedAt: '2026-12-02T02:00:00.000Z' });
    w.clock.advance(20 * 60_000);
    await w.run({ type: 'timer.stop' });
    expect((await w.occ(Number(reading.id)))[0]).toMatchObject({ progress_amount: 20, status: 'open' });
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: reading.id, key }, action: 'progress', amount: 10 });
    expect((await w.occ(Number(reading.id)))[0]).toMatchObject({ progress_amount: 30, status: 'done' });
    const sources = await w.t.db.query<{ source: string }>(`SELECT source FROM progress_entries ORDER BY id`);
    expect(sources.map((x) => x.source)).toEqual(['timer', 'manual']);

    const water = await w.routine('Water', { freq: 'daily', measure: 'quantity', target: 8, unit: 'glasses' }, { necessity: 'optional' });
    const wk = '2026-12-01';
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: water.id, key: wk }, action: 'progress', amount: 9 });
    expect((await w.occ(Number(water.id)))[0]).toMatchObject({ status: 'done', progress_amount: 9 });
    await w.run({ type: 'occurrence.act', occurrence: { routineRef: water.id, key: wk }, action: 'progress', amount: -2 });
    expect((await w.occ(Number(water.id)))[0]).toMatchObject({ status: 'open', progress_amount: 7 });
    await w.close();
  });
  it('timers on ordinary tasks: one runs at a time, and starting another stops the first', async () => {
    const w = await world();
    const [a, b] = await w.run({ type: 'task.create', key: randomUUID(), fields: { title: 'Assemble the desk' } }, { type: 'task.create', key: randomUUID(), fields: { title: 'Sort the mail' } });
    await w.run({ type: 'timer.start', taskRef: a!.tasks![0]!.id, occurrence: null });
    w.clock.advance(15 * 60_000);
    const [s] = await w.run({ type: 'timer.start', taskRef: b!.tasks![0]!.id, occurrence: null });
    expect(s!.timer!.taskId).toBe(b!.tasks![0]!.id);
    const entries = await w.t.db.query<{ ended_at: string | null }>(`SELECT ended_at FROM time_entries ORDER BY id`);
    expect(entries.map((e) => e.ended_at !== null)).toEqual([true, false]);
    await w.close();
  });
});

describe('sync, backups and restore', () => {
  it('routines travel in sync, and a restore is reconciled: the gap is caught up, nothing is duplicated', async () => {
    const w = await world('2026-12-01T13:00:00Z');
    const r = await w.routine('Messages', { freq: 'daily', times: msgTimes });
    await w.tick();
    await createSnapshot(w.t.db, w.t.config, 'manual', { force: true, now: w.clock.now() });
    const file = (await w.t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data;
    w.at('2026-12-03T13:00:00Z'); await w.tick();
    await restoreBackup(w.t.db, w.t.config, Buffer.from(file), w.userId);
    expect((await w.occ(Number(r.id))).map((o) => o.occurrence_key)).toEqual(['2026-12-01T10:00']);
    await w.tick(); await w.tick();
    const keys = (await w.occ(Number(r.id))).map((o) => o.occurrence_key);
    expect(keys).toEqual(['2026-12-01T10:00', '2026-12-01T22:00', '2026-12-02T10:00', '2026-12-02T22:00', '2026-12-03T10:00']);
    const cookie = await signIn(w);
    const ws = (await call(w.t.app, { url: '/api/sync', cookie })).json as unknown as { routines: Routine[]; tasks: Task[] };
    expect(ws.routines.map((x) => x.title)).toEqual(['Messages']);
    expect(ws.routines[0]!.rules[0]!.spec.times).toHaveLength(2);
    expect(ws.tasks.filter((x) => x.kind === 'occurrence').length).toBe(5);
    await w.close();
  });
});

/** A signed-in session cookie for this world's account. */
async function signIn(w: Awaited<ReturnType<typeof world>>): Promise<string> {
  return (await signInFully(w.t)).cookie;
}

describe('the database holds the line too', () => {
  it('an exception has an end, a slot is one row, a pause ends after it starts, one timer runs at a time', async () => {
    const w = await world();
    const r = await w.routine('Texts', { freq: 'daily', times: msgTimes });
    const fails = async (sql: string, params: unknown[]) => { await expect(w.t.db.query(sql, params)).rejects.toThrow(); };
    await fails(`INSERT INTO routine_rules (routine_id, layer, effective_from, spec) VALUES ($1, 'override', '2026-12-20', '{"mode":"schedule","startDate":"2026-12-20"}')`, [r.id]);
    await fails(`INSERT INTO routine_rules (routine_id, effective_from, spec) VALUES ($1, '2027-01-01', '{"freq":"daily"}')`, [r.id]);
    const row = (await w.occ(Number(r.id)))[0]!;
    await fails(`INSERT INTO tasks (user_id, kind, title, routine_id, occurrence_key) VALUES ($1, 'occurrence', 'again', $2, $3)`, [w.userId, r.id, row.occurrence_key]);
    await fails(`INSERT INTO routine_pauses (user_id, routine_id, starts_on, ends_on) VALUES ($1, $2, '2026-12-10', '2026-12-09')`, [w.userId, r.id]);
    await w.t.db.query(`INSERT INTO time_entries (user_id, task_id) VALUES ($1, $2)`, [w.userId, row.id]);
    await fails(`INSERT INTO time_entries (user_id, task_id) VALUES ($1, $2)`, [w.userId, row.id]);
    await w.close();
  });
});
