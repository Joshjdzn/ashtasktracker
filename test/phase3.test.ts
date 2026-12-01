// Phase 3's start, on the server: recorded time (timer and by hand), timers
// across devices (a later start wins; a late stop never ends someone else's
// timer), the settings that travel with your data (Overview layout, tomorrow's
// priorities, the last review), and people: the "for" role, follow-up dates
// and their reminders' instant, waiting since, and Waiting On's categories.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import type { Task } from '../shared/tasks/model';
import { NOT_AN_OCCURRENCE } from '../shared/tasks/model';
import { BUCKET_LABEL, bucketOf, waitingModel } from '../shared/tasks/commitments';
import { runOps } from '../server/ops/run';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
const clock = new Clock(Date.parse('2026-12-01T15:00:00Z')); // 10:00 in New York
beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

async function run(...ops: (NewOp & { at?: string })[]): Promise<OpResult[]> {
  return runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
}
async function task(title: string, fields: Record<string, unknown> = {}): Promise<Task> {
  const [r] = await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } });
  expect(r!.ok, JSON.stringify(r)).toBe(true);
  return r!.tasks![0]!;
}
const fresh = async (id: unknown) => (await run({ type: 'task.update', ref: id as number, changes: {}, base: {} }))[0]!.tasks![0]!;

describe('recorded time', () => {
  it('the timer and time added by hand add up on the task; a correction takes minutes off; it never goes below zero', async () => {
    const desk = await task('Assemble the desk', { estimateMin: 90 });
    await run({ type: 'timer.start', taskRef: desk.id, occurrence: null });
    clock.advance(40 * 60_000);
    const [stop] = await run({ type: 'timer.stop', taskRef: desk.id });
    expect(stop!.tasks![0]!.trackedMin).toBe(40);
    const [add] = await run({ type: 'time.add', taskRef: desk.id, minutes: 25 });
    expect(add!.tasks![0]!.trackedMin).toBe(65);
    const [fix] = await run({ type: 'time.add', taskRef: desk.id, minutes: -30 });
    expect(fix!.tasks![0]!.trackedMin).toBe(35);
    const [tooMuch] = await run({ type: 'time.add', taskRef: desk.id, minutes: -60 });
    expect(tooMuch).toMatchObject({ ok: false, error: { message: 'Only 35 minutes are recorded on it.' } });
  });
});

describe('timers across devices', () => {
  it('a later start wins, and a stop sent late (offline) never ends a timer started after it', async () => {
    const a = await task('Write the report'), b = await task('Call the bank');
    const t0 = clock.t;
    const iso = (min: number) => new Date(t0 + min * 60_000).toISOString();
    clock.t = t0 + 60 * 60_000; // the server hears about all of this an hour later
    // phone: started A at :00 (offline). laptop: started B at :20 (online, arrives first)
    await run({ type: 'timer.start', taskRef: b.id, occurrence: null, at: iso(20) });
    const [late] = await run({ type: 'timer.start', taskRef: a.id, occurrence: null, at: iso(0) });
    expect(late!.ok).toBe(true);
    expect(late!.timer!.taskId).toBe(b.id); // B's timer is still the one running
    // the phone's stop of A at :10 also arrives late: B keeps running
    const [stale] = await run({ type: 'timer.stop', taskRef: a.id, at: iso(10) });
    expect(stale!.timer!.taskId).toBe(b.id);
    // stopping B for real at :50 records 30 minutes on B
    const [stop] = await run({ type: 'timer.stop', taskRef: b.id, at: iso(50) });
    expect(stop!.timer).toBeNull();
    expect((await fresh(b.id)).trackedMin).toBe(30);
    expect((await fresh(a.id)).trackedMin).toBe(0);
  });
});

describe('settings that travel with your data', () => {
  it('Overview layout, tomorrow’s priorities (a device’s new task included) and the last review come back in sync; null clears', async () => {
    const key = randomUUID();
    const rs = await run(
      { type: 'task.create', key, fields: { title: 'Send the contract' } },
      { type: 'setting.set', setting: { key: 'overview', value: { order: ['routines', 'capture'], hidden: ['wins'] } } },
      { type: 'setting.set', setting: { key: 'priorities', value: { date: '2026-12-02', refs: [`k:${key}`] } } },
      { type: 'setting.set', setting: { key: 'reviewedOn', value: '2026-12-01' } },
    );
    expect(rs.every((r) => r.ok), JSON.stringify(rs)).toBe(true);
    const { cookie } = await signInFully(t);
    const ws = (await call(t.app, { url: '/api/sync', cookie })).json as { settings: { overview: unknown; priorities: { refs: number[] }; reviewedOn: string } };
    expect(ws.settings.overview).toEqual({ order: ['routines', 'capture'], hidden: ['wins'] });
    expect(ws.settings.priorities.refs).toEqual([rs[0]!.tasks![0]!.id]);
    expect(ws.settings.reviewedOn).toBe('2026-12-01');
    const [cleared] = await run({ type: 'setting.set', setting: { key: 'overview', value: null } });
    expect(cleared!.settings).toEqual({ overview: null });
    const [bad] = await run({ type: 'setting.set', setting: { key: 'overview', value: { order: ['nonsense'], hidden: [] } } } as never);
    expect(bad!.ok).toBe(false);
  });
});

describe('people, hand-offs and follow-ups', () => {
  it('“for” is a role; handing off sets waiting since; a follow-up date resolves to 09:00 your time; taking the hand-off back clears it', async () => {
    const [mom] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Mom' } });
    const [sam] = await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Sam' } });
    const momId = mom!.people![0]!.id, samId = sam!.people![0]!.id;
    const gift = await task('Buy a gift', { people: [{ personId: momId, role: 'for' }] });
    expect(gift.people).toEqual([{ personId: momId, role: 'for' }]);
    expect(gift.waitingSince).toBeNull();
    const van = await task('Book the van');
    const [handed] = await run({ type: 'task.update', ref: van.id, changes: { people: [{ personId: samId, role: 'responsible' }], followUpDate: '2026-12-03', followUpEveryDays: 2 }, base: {} });
    const v = handed!.tasks![0]!;
    expect(v.waitingSince).not.toBeNull();
    expect(v.followUpDate).toBe('2026-12-03');
    const at = await t.db.one<{ at: string }>(`SELECT next_follow_up_at AS at FROM tasks WHERE id = $1`, [van.id]);
    expect(new Date(at!.at).toISOString()).toBe('2026-12-03T14:00:00.000Z'); // 09:00 New York
    const [back] = await run({ type: 'task.update', ref: van.id, changes: { people: [] }, base: {} });
    expect(back!.tasks![0]!.waitingSince).toBeNull();
    // handed off on a phone offline yesterday evening, sent this morning: waiting since yesterday evening
    const [late] = await run({ type: 'task.update', ref: van.id, changes: { people: [{ personId: samId, role: 'responsible' }] }, base: {}, at: '2026-11-30T23:30:00.000Z' });
    expect(new Date(late!.tasks![0]!.waitingSince!).toISOString()).toBe('2026-11-30T23:30:00.000Z');
  });
});

describe('Waiting On, from the roles (pure)', () => {
  const SELF = 100, SAM = 2, DANA = 4;
  let n = 0;
  const mk = (p: Partial<Task> & { title: string }): Task => ({
    id: ++n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: null, sectionId: null, areaId: null,
    scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null, estimateMin: null,
    waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null, tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [],
    rank: 'm', source: 'manual', timesPostponed: 0, completedAt: null, createdAt: `2026-11-${String(10 + n).padStart(2, '0')}T12:00:00Z`, updatedAt: '2026-11-20T12:00:00Z',
    deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, ...p,
  });
  it('each task is in one place for each person, and Waiting On puts follow-ups due first', () => {
    const promise = mk({ title: 'Photos for Dana', people: [{ personId: DANA, role: 'promised_to' }, { personId: DANA, role: 'requester' }] });
    const handed = mk({ title: 'Sam books the van', people: [{ personId: SAM, role: 'responsible' }], followUpDate: '2026-12-01' });
    const owed = mk({ title: 'Sam owes me $20', people: [{ personId: SAM, role: 'waiting_on' }], expectedBy: '2026-12-05' });
    const talk = mk({ title: 'The contract with Dana', people: [{ personId: DANA, role: 'involved' }], followUpDate: '2026-12-07' });
    const parcel = mk({ title: 'The parcel', status: 'waiting' });
    const mine = mk({ title: 'Me only', people: [{ personId: SELF, role: 'involved' }] });
    expect(bucketOf(promise, DANA, SELF)).toBe('promised'); // promised beats asked: shown once
    expect(bucketOf(handed, SAM, SELF)).toBe('delegated');
    expect(bucketOf(owed, SAM, SELF)).toBe('owed');
    expect(bucketOf(talk, DANA, SELF)).toBe('followup');
    expect(bucketOf(mine, null, SELF)).toBeNull();
    const m = waitingModel([promise, handed, owed, talk, parcel, mine], SELF, '2026-12-01');
    expect(m.due.map((x) => x.title)).toEqual(['Sam books the van']);
    expect(m.owed.map((x) => x.title)).toEqual(['Sam owes me $20']);
    expect(m.followup.map((x) => x.title)).toEqual(['The contract with Dana']);
    expect(m.things.map((x) => x.title)).toEqual(['The parcel']);
    expect(m.delegated).toEqual([]);
    expect(BUCKET_LABEL.delegated).toBe('You handed it off');
  });
});
