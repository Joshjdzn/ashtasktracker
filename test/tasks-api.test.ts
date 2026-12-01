// Phase 1 on the server: operations (exactly once, conflict-safe, undoable),
// sync, search, history, archive, capture and account isolation. The data is a
// real-life week: moving apartments, a wardrobe to build, replies owed, errands.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Op, OpResult } from '../shared/ops';
import type { Task, WorkingSet } from '../shared/tasks/model';
import { runOps } from '../server/ops/run';
import { createSnapshot, exportTables } from '../server/backup/snapshot';
import { restoreBackup } from '../server/backup/restore';
import { call, signInFully, testApp } from './helpers';
import { parseBulk } from '../shared/capture/bulk';
import { fieldsFromCapture } from '../shared/capture/fields';

let t: Awaited<ReturnType<typeof testApp>>;
let cookie: string;
let userId: number;
beforeAll(async () => {
  t = await testApp();
  ({ cookie } = await signInFully(t));
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const id = () => randomUUID();
type OpIn = Op extends infer O ? (O extends { id: string } ? Omit<O, 'id'> & { id?: string } : never) : never;
async function send(...list: OpIn[]): Promise<OpResult[]> {
  const ops = list.map((o) => ({ id: id(), ...o }));
  const r = await call(t.app, { url: '/api/ops', body: { ops }, cookie });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.results as OpResult[];
}
const one = async (o: OpIn) => { const [r] = await send(o); expect(r!.ok, JSON.stringify(r!.error)).toBe(true); return r!; };
const taskOf = (r: OpResult) => r.tasks![0]!;
const sync = async (q = '') => (await call(t.app, { url: `/api/sync${q}`, cookie })).json as unknown as WorkingSet;

describe('creating tasks', () => {
  it('needs only a title, and lands in the Inbox', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Something I thought of' } }));
    expect(task).toMatchObject({ title: 'Something I thought of', status: 'inbox', priority: 'normal', tags: [], people: [] });
  });
  it('skips the Inbox when it already says where or when', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Pick up dry cleaning', scheduledDate: '2026-12-02', tags: ['errands'] } }));
    expect(task.status).toBe('open');
    expect(task.tags).toEqual(['errands']);
  });
  it('builds a whole offline session in one go: new project, new person, task, edits, checklist', async () => {
    const project = id(), person = id(), task = id(), item = id();
    const r = await send(
      { type: 'project.create', key: project, fields: { name: 'Move apartment', deadlineDate: '2027-02-28' } },
      { type: 'person.create', key: person, fields: { name: 'Sam', preferredChannel: 'whatsapp' } },
      { type: 'task.create', key: task, fields: { title: 'Book movers', projectId: `k:${project}`, people: [{ personId: `k:${person}`, role: 'responsible' }], deadlineDate: '2026-12-12' } },
      { type: 'task.update', ref: `k:${task}`, changes: { priority: 'high' }, base: { priority: 'normal' } },
      { type: 'checklist.add', taskRef: `k:${task}`, key: item, text: 'Get two quotes', rank: 'm' },
      { type: 'checklist.update', taskRef: `k:${task}`, ref: `k:${item}`, changes: { done: true }, base: { done: false } },
    );
    expect(r.every((x) => x.ok)).toBe(true);
    const final = r[5]!.tasks![0]!;
    expect(final).toMatchObject({ title: 'Book movers', priority: 'high', status: 'open', deadlineDate: '2026-12-12' });
    expect(final.checklist).toEqual([expect.objectContaining({ text: 'Get two quotes', done: true })]);
    expect(final.people[0]!.role).toBe('responsible');
  });
  it('applies an op once, however often it is sent, and never duplicates a task', async () => {
    const op = { id: id(), type: 'task.create' as const, key: id(), fields: { title: 'Return the Amazon package' } };
    const first = await call(t.app, { url: '/api/ops', body: { ops: [op, op] }, cookie });
    const again = await call(t.app, { url: '/api/ops', body: { ops: [op] }, cookie });
    const ids = [...(first.json.results as OpResult[]), ...(again.json.results as OpResult[])].map((r) => r.tasks![0]!.id);
    expect(new Set(ids).size).toBe(1);
    // same task key under a new op id: still one task
    await send({ type: 'task.create', key: op.key, fields: { title: 'Return the Amazon package' } });
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM tasks WHERE title = 'Return the Amazon package'`))!.n).toBe(1);
  });
  it('turns a refusal into a clear message the device drops, without stopping the rest', async () => {
    const r = await send(
      { type: 'task.update', ref: 999999, changes: { title: 'x' }, base: {} },
      { type: 'task.create', key: id(), fields: { title: 'Still saved' } },
    );
    expect(r[0]).toMatchObject({ ok: false, error: { message: 'That task wasn\'t found.', retry: false } });
    expect(r[1]!.ok).toBe(true);
  });
});

describe('editing safely from two devices', () => {
  it('applies a change made against what the server has', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Measure the bedroom', scheduledDate: '2026-12-02' } }));
    const r = await one({ type: 'task.update', ref: task.id, changes: { scheduledDate: '2026-12-03' }, base: { scheduledDate: '2026-12-02' } });
    expect(taskOf(r).scheduledDate).toBe('2026-12-03');
    expect(taskOf(r).timesPostponed).toBe(1);
  });
  it('refuses to overwrite a field changed elsewhere, but merges other fields', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Cancel the old internet', deadlineDate: '2026-12-15' } }));
    // phone: moves the deadline
    await one({ type: 'task.update', ref: task.id, changes: { deadlineDate: '2026-12-14' }, base: { deadlineDate: '2026-12-15' } });
    // laptop, still seeing the old deadline: changes the deadline and the priority
    const r = await one({ type: 'task.update', ref: task.id, changes: { deadlineDate: '2026-12-20', priority: 'high' }, base: { deadlineDate: '2026-12-15', priority: 'normal' } });
    expect(r.conflicts).toEqual([{ field: 'deadlineDate', mine: '2026-12-20', theirs: '2026-12-14' }]);
    expect(taskOf(r)).toMatchObject({ deadlineDate: '2026-12-14', priority: 'high' });
    // choosing "keep mine" sends it again against what the server has now
    const kept = await one({ type: 'task.update', ref: task.id, changes: { deadlineDate: '2026-12-20' }, base: { deadlineDate: '2026-12-14' } });
    expect(taskOf(kept).deadlineDate).toBe('2026-12-20');
  });
  it('treats two devices making the same change as no conflict', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Water the plants' } }));
    await one({ type: 'task.update', ref: task.id, changes: { status: 'done' }, base: { status: 'inbox' } });
    const r = await one({ type: 'task.update', ref: task.id, changes: { status: 'done' }, base: { status: 'inbox' } });
    expect(r.conflicts).toBeUndefined();
  });
});

describe('completing, undoing and history', () => {
  it('completes a task with its subtasks, and one Undo reopens them all', async () => {
    const parent = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Assemble the PAX wardrobe', scheduledDate: '2026-12-05' } }));
    const subs = await send(...['Frame', 'Doors', 'Shelves'].map((title) => ({ type: 'task.create' as const, key: id(), fields: { title, parentId: parent.id } })));
    const done = await one({ type: 'task.update', ref: parent.id, changes: { status: 'done' }, base: { status: 'open' }, completeSubtasks: true });
    expect(done.tasks!.map((x) => x.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(done.tasks![0]!.completedAt).not.toBeNull();
    const undo = await one({ type: 'undo', batchId: done.batchId! });
    expect(undo.undo).toEqual({ undone: 8, skipped: [] }); // status and completion time for each of the four
    const now = await t.db.query<{ status: string; completed_at: string | null }>(`SELECT status, completed_at FROM tasks WHERE id = ANY($1::bigint[])`, [[parent.id, ...subs.map((s) => s.tasks![0]!.id)]]);
    expect(now.every((x) => x.status !== 'done' && x.completed_at === null)).toBe(true);
  });
  it('bulk capture is one step to undo', async () => {
    const parent = id();
    const items = [{ key: parent, parentKey: null, fields: { title: 'Packing' } },
      ...['Kitchen boxes', 'Books', 'Bathroom', 'Label every box'].map((title) => ({ key: id(), parentKey: parent, fields: { title } }))];
    const r = await one({ type: 'task.bulkCreate', items });
    const packing = r.tasks!.find((x) => x.title === 'Packing')!;
    expect(r.tasks!.filter((x) => x.parentId === packing.id)).toHaveLength(4);
    const undo = await one({ type: 'undo', batchId: r.batchId! });
    expect(undo.undo!.undone).toBe(5);
    expect(undo.tasks!.every((x) => x.deletedAt !== null)).toBe(true);
  });
  it('bulk edits 50 tasks and undoes them in one step', async () => {
    const created = await one({ type: 'task.bulkCreate', items: Array.from({ length: 50 }, (_, i) => ({ key: id(), parentKey: null, fields: { title: `Errand ${i + 1}` } })) });
    const refs = created.tasks!.map((x) => x.id);
    const moved = await one({ type: 'task.bulkUpdate', refs, changes: { tags: ['errands'], scheduledDate: '2026-12-06' }, bases: {} });
    expect(moved.tasks!.every((x) => x.tags.includes('errands') && x.scheduledDate === '2026-12-06')).toBe(true);
    const undo = await one({ type: 'undo', batchId: moved.batchId! });
    expect(undo.tasks!.every((x) => x.tags.length === 0 && x.scheduledDate === null)).toBe(true);
  });
  it('never undoes over a later change, and records history', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Call the bank' } }));
    const first = await one({ type: 'task.update', ref: task.id, changes: { title: 'Call the bank about the mortgage', priority: 'high' }, base: { title: 'Call the bank', priority: 'normal' } });
    await one({ type: 'task.update', ref: task.id, changes: { title: 'Call the bank before Friday' }, base: { title: 'Call the bank about the mortgage' } });
    const undo = await one({ type: 'undo', batchId: first.batchId! });
    expect(undo.undo!.skipped).toEqual([{ entity: 'task', field: 'the title', reason: 'It was changed again afterwards, so that newer change was kept.' }]);
    expect(taskOf(undo)).toMatchObject({ title: 'Call the bank before Friday', priority: 'normal' });
    const h = await call(t.app, { url: `/api/tasks/${task.id}/history`, cookie });
    expect((h.json.history as { action: string }[]).map((x) => x.action)).toEqual(['updated', 'updated', 'updated', 'created']);
  });
  it('deletes a task with its subtasks into the trash, and restores them', async () => {
    const parent = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Build the desk' } }));
    await one({ type: 'task.create', key: id(), fields: { title: 'Find the screws', parentId: parent.id } });
    const del = await one({ type: 'task.delete', refs: [parent.id] });
    expect(del.removed).toHaveLength(2);
    const trash = await call(t.app, { url: '/api/archive?view=trash', cookie });
    expect((trash.json.tasks as Task[]).map((x) => x.title)).toEqual(expect.arrayContaining(['Build the desk', 'Find the screws']));
    await one({ type: 'undo', batchId: del.batchId! });
    expect((await t.db.query(`SELECT 1 FROM tasks WHERE title IN ('Build the desk','Find the screws') AND deleted_at IS NULL`)).length).toBe(2);
  });
  it('refuses a dependency loop in plain words', async () => {
    const [a, b] = (await send({ type: 'task.create', key: id(), fields: { title: 'Sign the lease' } }, { type: 'task.create', key: id(), fields: { title: 'Book movers' } })).map(taskOf);
    await one({ type: 'dependency.add', taskRef: b!.id, dependsOnRef: a!.id });
    const [loop] = await send({ type: 'dependency.add', taskRef: a!.id, dependsOnRef: b!.id });
    expect(loop).toMatchObject({ ok: false, error: { message: expect.stringMatching(/would make a loop/) } });
  });
});

describe('offline changes keep their own time', () => {
  it('records a completion at the time it happened on the device, within reason', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Take out the recycling' } }));
    const earlier = new Date(t.clock.now().getTime() - 2 * 3_600_000).toISOString();
    const done = await one({ type: 'task.update', ref: task.id, changes: { status: 'done' }, base: { status: 'inbox' }, at: earlier });
    expect(taskOf(done).completedAt).toBe(earlier);
    // a device clock in the future (or far in the past) isn't believed
    const other = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Fold laundry' } }));
    const future = await one({ type: 'task.update', ref: other.id, changes: { status: 'done' }, base: { status: 'inbox' }, at: '2099-01-01T00:00:00.000Z' });
    expect(taskOf(future).completedAt).toBe(t.clock.now().toISOString());
  });
  it('gives every record the key its device made it with', async () => {
    const key = id();
    const task = taskOf(await one({ type: 'task.create', key, fields: { title: 'Hang the mirror' } }));
    expect(task.key).toBe(key);
  });
});

describe('the archive', () => {
  it('pages through things finished at the same moment without skipping or repeating any', async () => {
    const parent = id();
    const made = await one({ type: 'task.bulkCreate', items: [{ key: parent, parentKey: null, fields: { title: 'Unpack every box' } },
      ...Array.from({ length: 70 }, (_, i) => ({ key: id(), parentKey: parent, fields: { title: `Box ${i + 1}` } }))] });
    const top = made.tasks!.find((x) => x.title === 'Unpack every box')!;
    await one({ type: 'task.update', ref: top.id, changes: { status: 'done' }, base: { status: 'inbox' }, completeSubtasks: true });
    const seen: string[] = [];
    let before: string | null = null;
    for (let page = 0; page < 10; page++) {
      const r = await call(t.app, { url: `/api/archive?view=done${before ? `&before=${encodeURIComponent(before)}` : ''}`, cookie });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      seen.push(...(r.json.tasks as Task[]).map((x) => String(x.id)));
      before = r.json.next as string | null;
      if (!before) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    for (const x of made.tasks!) expect(seen).toContain(String(x.id));
  });
});

describe('dates are stored as you said them, and resolved in your zone', () => {
  it('ends an untimed deadline at 23:59:59 local, and starts available-from at the day rollover', async () => {
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Renew registration', deadlineDate: '2026-12-31', availableDate: '2026-12-20' } }));
    const r = await t.db.one<{ d: string; a: string }>(`SELECT deadline_at AS d, available_at AS a FROM tasks WHERE id = $1`, [task.id]);
    expect(r).toEqual({ d: '2027-01-01T04:59:59.000Z', a: '2026-12-20T09:00:00.000Z' }); // 11:59:59 PM EST; 4 AM EST
  });
});

describe('sync', () => {
  it('sends the whole working set, then only what changed', async () => {
    const full = await sync();
    expect(full.full).toBe(true);
    expect(full.tasks.length).toBeGreaterThan(10);
    expect(full.people.find((p) => p.isSelf)).toBeTruthy();
    expect(full.nav.tabs).toEqual(['today', 'inbox', 'upcoming', 'routines']);
    // everything so far was changed over an hour ago (sync overlaps by a minute)
    await t.db.tx(async (x) => { await x.query(`SELECT set_config('ash.restoring', 'on', true)`); await x.query(`UPDATE tasks SET updated_at = updated_at - interval '1 hour'`); });
    const task = taskOf(await one({ type: 'task.create', key: id(), fields: { title: 'Text Sam the new address', channel: 'text' } }));
    const delta = await sync(`?since=${encodeURIComponent(full.cursor)}&epoch=${full.epoch}`);
    expect(delta.full).toBe(false);
    expect(delta.tasks.map((x) => x.id)).toContain(task.id);
    expect(delta.tasks.length).toBeLessThan(full.tasks.length);
  });
  it('tells devices to reload everything after a restore', async () => {
    const before = await sync();
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data;
    await restoreBackup(t.db, t.config, Buffer.from(file), userId);
    const after = await sync(`?since=${encodeURIComponent(before.cursor)}&epoch=${before.epoch}`);
    expect(after.full).toBe(true);
    expect(after.epoch).not.toBe(before.epoch);
  });
});

describe('search', () => {
  it('finds tasks with typos, and people and projects by name', async () => {
    await one({ type: 'task.create', key: id(), fields: { title: 'Renew passport', description: 'photos and the DS-82 form' } });
    const r = await call(t.app, { url: `/api/search?q=${encodeURIComponent('renew pasport')}`, cookie });
    expect((r.json.tasks as Task[])[0]!.title).toBe('Renew passport');
    expect(((await call(t.app, { url: '/api/search?q=form', cookie })).json.tasks as Task[]).map((x) => x.title)).toContain('Renew passport');
    expect(((await call(t.app, { url: '/api/search?q=move', cookie })).json.projects as { name: string }[])[0]!.name).toBe('Move apartment');
    expect(((await call(t.app, { url: '/api/search?q=sam', cookie })).json.people as { name: string }[])[0]!.name).toBe('Sam');
  });
});

describe('capture from outside (Shortcuts, Siri)', () => {
  it('parses the line like quick add, makes what it names, and is safe to retry', async () => {
    t.clock.advance(11 * 60_000);
    await t.db.query(`UPDATE sessions SET mfa_at = now()`);
    const made = await call(t.app, { url: '/api/tokens', body: { name: 'iPhone Shortcut', scopes: ['capture'] }, cookie });
    const headers = { authorization: `Bearer ${String(made.json.token)}`, 'idempotency-key': 'shortcut-1' };
    const r = await call(t.app, { url: '/api/capture', body: { text: 'Get the deposit back from @Landlord by dec 31 #home ^Admin' }, headers, csrf: false });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const task = r.json.task as Task;
    expect(task).toMatchObject({ title: 'Get the deposit back from Landlord', deadlineDate: '2026-12-31', tags: ['home'] });
    const again = await call(t.app, { url: '/api/capture', body: { text: 'Get the deposit back from @Landlord by dec 31 #home ^Admin' }, headers, csrf: false });
    expect((again.json.task as Task).id).toBe(task.id);
    expect((await t.db.query(`SELECT 1 FROM people WHERE name = 'Landlord'`)).length).toBe(1);
    // a capture token can't read or change anything else
    expect((await call(t.app, { url: '/api/sync', headers })).status).toBe(403);
    // revoked (Settings → API tokens): the Shortcut is refused from then on
    const id = ((await call(t.app, { url: '/api/tokens', cookie })).json.tokens as { id: number; name: string }[]).find((x) => x.name === 'iPhone Shortcut')!.id;
    expect((await call(t.app, { method: 'DELETE', url: `/api/tokens/${id}`, cookie })).status).toBe(200);
    const refused = await call(t.app, { url: '/api/capture', body: { text: 'Anything at all' }, headers: { authorization: headers.authorization }, csrf: false });
    expect(refused.status).toBe(401);
    expect((await t.db.query(`SELECT 1 FROM tasks WHERE title = 'Anything at all'`)).length).toBe(0);
  });
});

describe('accounts are separate', () => {
  it("can't read or touch another account's tasks", async () => {
    const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('other@example.com', 'x') RETURNING id`))!.id;
    const mine = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 LIMIT 1`, [userId]))!.id;
    const [r] = await runOps(t.db, other, [{ id: id(), type: 'task.update', ref: mine, changes: { title: 'hijacked' }, base: {} }], { now: () => new Date() });
    expect(r).toMatchObject({ ok: false, error: { message: 'That task wasn\'t found.' } });
    const [d] = await runOps(t.db, other, [{ id: id(), type: 'task.delete', refs: [mine] }], { now: () => new Date() });
    expect(d!.ok).toBe(false);
  });
});

describe('backups include everything', () => {
  it('restores tasks, projects, people, checklists and their links exactly', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const original = await exportTables(t.db);
    const file = (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data;
    await send({ type: 'task.create', key: id(), fields: { title: 'Made after the backup' } });
    await t.db.query(`UPDATE tasks SET title = 'changed' WHERE title = 'Book movers'`);
    await restoreBackup(t.db, t.config, Buffer.from(file), userId);
    const now = await exportTables(t.db);
    // the restore's own history entry is the one thing added (an earlier test's restore is in the backup)
    const before = new Set(original.activity_log!.map((e) => e.id));
    const restoreEntries = now.activity_log!.filter((e) => e.entity === 'backup' && e.action === 'restored' && !before.has(e.id));
    expect(restoreEntries).toHaveLength(1);
    for (const name of Object.keys(original)) {
      expect(name === 'activity_log' ? now.activity_log!.filter((e) => !restoreEntries.includes(e)) : now[name], name).toEqual(original[name]);
    }
    expect(original.tasks!.length).toBeGreaterThan(50);
    expect(original.checklist_items!.length).toBeGreaterThan(0);
  });
});

describe('Phase 1 criteria, as written in docs/plan.md', () => {
  it('#3: twelve pasted lines preview with their nesting, share "apply to all", save in one batch, undo in one step, and a replay adds nothing', async () => {
    const pasted = `Moving week:
- book the van
- buy boxes #packing
  - small ones for books
  - wardrobe boxes
- forward mail
* change the address with the bank
1. renters insurance by dec 12
2. cancel the gym
- return the old keys
- clean the oven
- final meter reading`;
    const ctx = { today: '2026-12-01', now: '10:00', weekStart: 1, projects: [], areas: [], people: [] };
    const { items } = parseBulk(pasted, '#move by sat', ctx);
    expect(items).toHaveLength(12);
    const title = (i: number | null) => (i === null ? null : items[i]!.parsed.title);
    expect(items.map((it) => [it.parsed.title, title(it.parent)])).toEqual([
      ['Moving week', null], ['Book the van', 'Moving week'], ['Buy boxes', 'Moving week'], ['Small ones for books', 'Buy boxes'], ['Wardrobe boxes', 'Buy boxes'],
      ['Forward mail', 'Moving week'], ['Change the address with the bank', 'Moving week'], ['Renters insurance', 'Moving week'], ['Cancel the gym', 'Moving week'],
      ['Return the old keys', 'Moving week'], ['Clean the oven', 'Moving week'], ['Final meter reading', 'Moving week'],
    ]);
    // apply to all: every line gets #move and Saturday's deadline, unless it says its own
    expect(items.every((it) => it.parsed.tags.includes('move'))).toBe(true);
    expect(items.find((it) => it.parsed.title === 'Renters insurance')!.parsed.deadline!.date).toBe('2026-12-12');
    expect(items.find((it) => it.parsed.title === 'Clean the oven')!.parsed.deadline!.date).toBe('2026-12-05');

    const keys = items.map(() => id());
    const save = { id: id(), type: 'task.bulkCreate' as const, items: items.map((it, i) => ({ key: keys[i]!, parentKey: it.parent === null ? null : keys[it.parent]!, fields: fieldsFromCapture(it.parsed, { people: [] }) })) };
    const count = async () => (await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM tasks WHERE idempotency_key = ANY($1::uuid[]) AND deleted_at IS NULL`, [keys]))!.n;
    const first = await call(t.app, { url: '/api/ops', body: { ops: [save] }, cookie });
    expect((first.json.results as OpResult[])[0]!.ok).toBe(true);
    expect(await count()).toBe(12);
    // replayed as is, and resent under a new op id: still twelve
    await call(t.app, { url: '/api/ops', body: { ops: [save] }, cookie });
    await call(t.app, { url: '/api/ops', body: { ops: [{ ...save, id: id() }] }, cookie });
    expect(await count()).toBe(12);
    await one({ type: 'undo', batchId: save.id });
    expect(await count()).toBe(0);
  });

  it('#6: an offline session (three new tasks, one finished, one edited) arrives exactly once, even sent twice', async () => {
    const [a, b, c] = [id(), id(), id()];
    const session = [
      { id: id(), type: 'task.create', key: a, fields: { title: 'Buy a doormat' } },
      { id: id(), type: 'task.create', key: b, fields: { title: 'Measure the windows' } },
      { id: id(), type: 'task.create', key: c, fields: { title: 'Call the gas company' } },
      { id: id(), type: 'task.update', ref: `k:${a}`, changes: { status: 'done' }, base: { status: 'inbox' } },
      { id: id(), type: 'task.update', ref: `k:${b}`, changes: { title: 'Measure the windows for curtains' }, base: { title: 'Measure the windows' } },
    ];
    const history = async () => (await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM activity_log WHERE batch_id = ANY($1::uuid[])`, [session.map((o) => o.id)]))!.n;
    const r1 = await call(t.app, { url: '/api/ops', body: { ops: session }, cookie });
    expect((r1.json.results as OpResult[]).every((r) => r.ok)).toBe(true);
    const after = await history();
    const r2 = await call(t.app, { url: '/api/ops', body: { ops: session }, cookie });
    expect(r2.json.results).toEqual(r1.json.results);
    expect(await history()).toBe(after);
    const rows = await t.db.query<{ title: string; status: string }>(`SELECT title, status FROM tasks WHERE idempotency_key = ANY($1::uuid[]) ORDER BY title`, [[a, b, c]]);
    expect(rows).toEqual([
      { title: 'Buy a doormat', status: 'done' },
      { title: 'Call the gas company', status: 'inbox' },
      { title: 'Measure the windows for curtains', status: 'inbox' },
    ]);
  });
});
