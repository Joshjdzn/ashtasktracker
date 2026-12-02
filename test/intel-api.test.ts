// Phase 7 on the server: a proposal you approved is made as one batch (one
// Undo) and only from creating and editing operations, within your own
// account; your decisions about suggestions are one row each (two devices at
// once make one), sync to your devices, undo, survive a restore without
// coming back, and the daily suggestions notice is planned once a day at most.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema, SuggestionRef } from '../shared/ops';
import { DEFAULT_NOTIFY } from '../shared/notify';
import { runOps } from '../server/ops/run';
import { loadTasks } from '../server/tasks/load';
import { createSnapshot } from '../server/backup/snapshot';
import { restoreBackup } from '../server/backup/restore';
import { notifyUser } from '../server/notify/engine';
import { saveNotifySettings } from '../server/notify/settings';
import type { FetchFn } from '../server/notify/webpush';
import { loadWorld } from '../server/intel/world';
import { detect, shown } from '../shared/intel/detect';
import { briefing, briefingText } from '../shared/intel/briefing';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
let cookie: string;
const clock = new Clock(Date.parse('2026-12-02T14:00:00Z')); // Wednesday 9:00 in New York
beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  ({ cookie } = await signInFully(t));
  await t.db.query(`UPDATE users SET current_tz = 'America/New_York', home_tz = 'America/New_York' WHERE id = $1`, [userId]);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

async function run(...ops: NewOp[]): Promise<OpResult[]> {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
async function refused(op: NewOp, as = userId): Promise<{ message: string; code?: string }> {
  const [r] = await runOps(t.db, as, [{ id: randomUUID(), ...op }], { now: clock.now });
  if (r!.ok) throw new Error('expected a refusal');
  return r!.error!;
}
const task = async (title: string, fields: Record<string, unknown> = {}) => (await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }))[0]!.tasks![0]!;
const count = async (sql: string, params: unknown[] = []) => Number((await t.db.one<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, params))!.n);
const sub = <T extends object>(o: T) => ({ id: randomUUID(), ...o });

describe('a proposal you approve: one batch, one Undo, creating and editing only', () => {
  it('makes a person, a project, tasks that name them, a checklist and a dependency, as one change; one Undo takes it all back', async () => {
    const person = randomUUID(), proj = randomUUID(), a = randomUUID(), b = randomUUID();
    const [r] = await run({
      type: 'proposal.apply', source: 'capture', label: 'From a message: 2 tasks',
      ops: [
        sub({ type: 'person.create', key: person, fields: { name: 'Dana Whitfield' } }),
        sub({ type: 'project.create', key: proj, fields: { name: 'Garage clear-out' } }),
        sub({ type: 'task.create', key: a, fields: { title: 'Book the skip', projectId: `k:${proj}`, deadlineDate: '2026-12-05', people: [{ personId: `k:${person}`, role: 'promised_to' }] } }),
        sub({ type: 'task.create', key: b, fields: { title: 'Sort the shelves', projectId: `k:${proj}` } }),
        sub({ type: 'checklist.add', taskRef: `k:${b}`, key: randomUUID(), text: 'Paint tins', rank: 'm' }),
        sub({ type: 'dependency.add', taskRef: `k:${b}`, dependsOnRef: `k:${a}` }),
      ],
    });
    expect(r!.tasks!.map((x) => x.title)).toEqual(expect.arrayContaining(['Book the skip', 'Sort the shelves']));
    expect(r!.people!.map((x) => x.name)).toEqual(['Dana Whitfield']);
    const made = await loadTasks(t.db, userId, `idempotency_key = ANY($2::uuid[])`, [[a, b]]);
    expect(made.find((x) => x.title === 'Sort the shelves')!.checklist.map((c) => c.text)).toEqual(['Paint tins']);
    expect(made.find((x) => x.title === 'Sort the shelves')!.dependsOn).toHaveLength(1);
    const batches = await t.db.query<{ batch_id: string }>(`SELECT DISTINCT batch_id FROM activity_log WHERE user_id = $1 AND batch_id = $2`, [userId, r!.batchId]);
    expect(batches).toHaveLength(1);

    const [u] = await run({ type: 'undo', batchId: r!.batchId! });
    expect(u!.undo!.skipped).toEqual([]);
    expect(await count(`tasks WHERE idempotency_key = ANY($1::uuid[]) AND deleted_at IS NULL`, [[a, b]])).toBe(0);
    expect(await count(`people WHERE client_key = $1 AND deleted_at IS NULL`, [person])).toBe(0);
    expect(await count(`projects WHERE client_key = $1 AND deleted_at IS NULL`, [proj])).toBe(0);
  });

  it('refuses anything that deletes, undoes, changes settings or reaches outside your account, and makes nothing of it', async () => {
    const mine = await task('Keep me');
    for (const bad of [
      sub({ type: 'task.delete', refs: [mine.id] }),
      sub({ type: 'setting.set', setting: { key: 'reviewedOn', value: '2026-12-02' } }),
      sub({ type: 'undo', batchId: randomUUID() }),
      sub({ type: 'attachment.delete', ref: 1 }),
    ]) {
      expect((await refused({ type: 'proposal.apply', source: 'assistant', label: 'Bad', ops: [bad] } as NewOp)).code).toBe('invalid');
    }
    // a stranger's task, named by its id, between two good steps: nothing of the proposal is made
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('stranger@example.com', 'x') RETURNING id`))!.id;
    const theirs = (await runOps(t.db, other, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Their secret' } }], { now: clock.now }))[0]!.tasks![0]!;
    const k = randomUUID();
    const e = await refused({ type: 'proposal.apply', source: 'assistant', label: 'Sneaky', ops: [
      sub({ type: 'task.create', key: k, fields: { title: 'Made first' } }),
      sub({ type: 'task.update', ref: theirs.id, changes: { title: 'Mine now' }, base: {} }),
    ] } as NewOp);
    expect(e.message).toBe("That task wasn't found.");
    expect(await count(`tasks WHERE idempotency_key = $1`, [k])).toBe(0);
    expect((await loadTasks(t.db, other, 'id = $2', [theirs.id]))[0]!.title).toBe('Their secret');
  });
});

describe('your decisions about suggestions', () => {
  let ref: SuggestionRef;
  let promise: { id: number | string };
  beforeAll(async () => {
    const sam = (await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Sam' } }))[0]!.people![0]!;
    promise = await task('Send Sam the photos', { deadlineDate: '2026-11-30', people: [{ personId: sam.id, role: 'promised_to' }] });
    const { w, states } = await loadWorld(t.db, userId, clock.now());
    const s = shown(detect(w), states, w.day.today).find((x) => x.kind === 'commitment_overdue')!;
    expect(s.title).toBe('Your promise to Sam is overdue: “Send Sam the photos”');
    ref = { kind: s.kind, subjects: s.subjects, fingerprint: s.fingerprint };
  });

  it('dismissed from two devices at once is one row; it syncs; Undo brings it back', async () => {
    const [a, b] = await Promise.all([
      runOps(t.db, userId, [{ id: randomUUID(), type: 'suggestion.act', suggestion: ref, action: 'dismiss', feedback: 'handled' }], { now: clock.now }),
      runOps(t.db, userId, [{ id: randomUUID(), type: 'suggestion.act', suggestion: ref, action: 'dismiss' }], { now: clock.now }),
    ]);
    expect(a[0]!.ok && b[0]!.ok).toBe(true);
    expect(await count(`suggestion_states WHERE user_id = $1`, [userId])).toBe(1);
    const sync = (await call(t.app, { method: 'GET', url: '/api/sync', cookie })).json as { suggestionStates: { key: string; state: string; feedback: string | null }[] };
    expect(sync.suggestionStates).toEqual([expect.objectContaining({ key: `commitment_overdue|task:${String(promise.id)}`, state: 'dismissed', feedback: 'handled' })]);
    // set aside on the server too: the agenda doesn't mention it
    const { w, states } = await loadWorld(t.db, userId, clock.now());
    expect(shown(detect(w), states, w.day.today).some((x) => x.kind === 'commitment_overdue')).toBe(false);
    // the second to arrive changed nothing, or only added the feedback: undo whatever each did, latest first
    const logged = await t.db.query<{ batch_id: string }>(`SELECT batch_id FROM activity_log WHERE user_id = $1 AND entity = 'suggestion' AND batch_id = ANY($2::uuid[]) GROUP BY batch_id ORDER BY max(id) DESC`,
      [userId, [a[0]!.batchId!, b[0]!.batchId!]]);
    expect(logged.length).toBeGreaterThanOrEqual(1);
    let last: OpResult | undefined;
    for (const l of logged) [last] = await run({ type: 'undo', batchId: l.batch_id });
    expect(last!.suggestionStates![0]!.state).toBe('open');
  });

  it('snoozed until a day; brought back; rated; a stranger’s subject is refused', async () => {
    const [s] = await run({ type: 'suggestion.act', suggestion: ref, action: 'snooze', until: '2026-12-05' });
    expect(s!.suggestionStates![0]).toMatchObject({ state: 'snoozed', until: '2026-12-05' });
    expect((await refused({ type: 'suggestion.act', suggestion: ref, action: 'snooze' })).message).toBe('Pick a day to bring it back.');
    const [o] = await run({ type: 'suggestion.act', suggestion: ref, action: 'reopen' });
    expect(o!.suggestionStates![0]).toMatchObject({ state: 'open', until: null });
    const [f] = await run({ type: 'suggestion.act', suggestion: ref, action: 'feedback', feedback: 'useful' });
    expect(f!.suggestionStates![0]).toMatchObject({ state: 'open', feedback: 'useful' });
    const theirs = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE title = 'Their secret'`))!.id;
    expect((await refused({ type: 'suggestion.act', suggestion: { ...ref, subjects: [`task:${theirs}`] }, action: 'dismiss' })).message).toBe("That task wasn't found.");
  });

  it('accepting runs its action and records it, as one Undo; a device’s new task is named by its key until it has an id', async () => {
    const [r] = await run({ type: 'proposal.apply', source: 'suggestion', label: 'New date: tomorrow', suggestion: ref,
      ops: [sub({ type: 'task.update', ref: promise.id, changes: { deadlineDate: '2026-12-03' }, base: { deadlineDate: '2026-11-30' } })] });
    expect(r!.suggestionStates![0]).toMatchObject({ state: 'accepted', fingerprint: 'due=2026-11-30' });
    expect(r!.tasks![0]!.deadlineDate).toBe('2026-12-03');
    await run({ type: 'undo', batchId: r!.batchId! });
    expect((await loadTasks(t.db, userId, 'id = $2', [promise.id]))[0]!.deadlineDate).toBe('2026-11-30');
    expect((await t.db.one<{ state: string }>(`SELECT state FROM suggestion_states WHERE user_id = $1`, [userId]))!.state).toBe('open');

    const key = randomUUID();
    await run({ type: 'task.create', key, fields: { title: 'Renew passport' } });
    const [d] = await run({ type: 'suggestion.act', suggestion: { kind: 'duplicate', subjects: [`task:k:${key}`, `task:${String(promise.id)}`], fingerprint: 'x' }, action: 'dismiss' });
    const id = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE idempotency_key = $1`, [key]))!.id;
    expect(d!.suggestionStates![0]!.key).toBe(`duplicate|task:${id}|task:${String(promise.id)}`);
  });

  it('a restore keeps what you decided: nothing comes back, and nothing is doubled', async () => {
    await run({ type: 'suggestion.act', suggestion: ref, action: 'dismiss' });
    const snap = await createSnapshot(t.db, t.config, 'manual', { force: true, now: clock.now() });
    const rows = await count(`suggestion_states WHERE user_id = $1`, [userId]);
    const file = (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups WHERE id = $1`, [snap.id]))!.data;
    await restoreBackup(t.db, t.config, Buffer.from(file), userId);
    expect(await count(`suggestion_states WHERE user_id = $1`, [userId])).toBe(rows);
    const { w, states } = await loadWorld(t.db, userId, clock.now());
    expect(shown(detect(w), states, w.day.today).some((x) => x.kind === 'commitment_overdue')).toBe(false);
    // after the restore, a decision still updates the same row
    await run({ type: 'suggestion.act', suggestion: ref, action: 'reopen' });
    expect(await count(`suggestion_states WHERE user_id = $1`, [userId])).toBe(rows);
  });
});

describe('the morning agenda and the daily suggestions notice', () => {
  const fetchFn: FetchFn = async () => ({ status: 201, headers: { get: () => null }, text: async () => '' });
  const deps = () => ({ db: t.db, config: t.config, fetch: fetchFn, now: clock.now });

  it('the agenda says what the briefing says', async () => {
    const { w, states } = await loadWorld(t.db, userId, clock.now());
    const b = briefing(w, states);
    expect(b.first.length).toBeLessThanOrEqual(3);
    expect(b.suggestions.length).toBeLessThanOrEqual(3);
    await saveNotifySettings(t.db, userId, { ...DEFAULT_NOTIFY, agenda: { on: true, at: '09:00' }, review: { on: false, at: '21:00' }, suggestions: { on: false, at: '13:00' } });
    clock.t = Date.parse('2026-12-02T14:00:30Z');
    await notifyUser(deps(), userId);
    const agenda = await t.db.one<{ body: string }>(`SELECT body FROM notifications WHERE dedupe_key = 'agenda:2026-12-02'`);
    expect(agenda!.body).toBe(briefingText(briefing((await loadWorld(t.db, userId, clock.now())).w, (await loadWorld(t.db, userId, clock.now())).states)));
  });

  it('urgent suggestions: one notice a day at most, however often (and however concurrently) the job runs', async () => {
    await saveNotifySettings(t.db, userId, { ...DEFAULT_NOTIFY, agenda: { on: false, at: '09:00' }, review: { on: false, at: '21:00' }, suggestions: { on: true, at: '13:00' } });
    clock.t = Date.parse('2026-12-02T17:30:00Z'); // 12:30: not yet
    await notifyUser(deps(), userId);
    expect(await count(`notifications WHERE dedupe_key = 'suggest:2026-12-02'`)).toBe(0);
    clock.t = Date.parse('2026-12-02T18:05:00Z'); // 13:05
    await Promise.all([notifyUser(deps(), userId), notifyUser(deps(), userId)]);
    clock.t = Date.parse('2026-12-02T18:45:00Z');
    await notifyUser(deps(), userId);
    const rows = await t.db.query<{ title: string; category: string; channels: string[] }>(`SELECT title, category, channels FROM notifications WHERE dedupe_key = 'suggest:2026-12-02'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'suggestion', title: 'Your promise to Sam is overdue: “Send Sam the photos”', channels: ['bell'] });
    // dismissed, it isn't sent the next day
    await run({ type: 'suggestion.act', suggestion: ref(), action: 'dismiss' });
    clock.t = Date.parse('2026-12-03T18:05:00Z');
    await notifyUser(deps(), userId);
    expect(await count(`notifications WHERE dedupe_key = 'suggest:2026-12-03'`)).toBe(0);
  });

  const ref = (): SuggestionRef => ({ kind: 'commitment_overdue', subjects: [`task:${String(promiseId)}`], fingerprint: 'due=2026-11-30' });
  let promiseId = 0;
  beforeAll(async () => { promiseId = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE title = 'Send Sam the photos'`))!.id; });
});
