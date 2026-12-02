// The device's copy: changes show at once (applied locally), the server's answer
// replaces the guess, rows made offline are matched by their key, and Undo can
// be shown before the server confirms it. The mirror test runs the same week
// through the device and the server and checks they agree.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Op, OpResult } from '../shared/ops';
import type { Ref, Task, WorkingSet } from '../shared/tasks/model';
import { type Data, type Entry, emptyData, find, fromLists, merge, previewUndo, project } from '../client/src/store/local';
import { runOps } from '../server/ops/run';
import { loadAreas, loadPeople, loadProjects, loadTasks, loadViews } from '../server/tasks/load';
import { loadGroups, loadPauses, loadRoutines } from '../server/routines/load';
import { loadBlocks, loadCalendars, loadEvents, loadLinks } from '../server/calendar/load';
import { spec } from '../shared/recurrence/rule';
import { testApp } from './helpers';

const AT = '2026-12-01T15:00:00.000Z';
const id = () => randomUUID();
type NewOp = Op extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;
const op = (o: NewOp): Op => ({ id: id(), ...o } as Op);
const entry = (o: Op): Entry => ({ op: o, at: AT });
const view = (base: Data, ...ops: Op[]) => project(base, ops.map(entry));
const tasks = (d: Data) => [...d.tasks.values()].filter((t) => !t.deletedAt);
const byTitle = (d: Data, title: string) => tasks(d).find((t) => t.title === title)!;

describe('changes show at once', () => {
  it('a new task appears with a local id, in the Inbox unless it says where or when', () => {
    const a = id(), b = id();
    const d = view(emptyData(),
      op({ type: 'task.create', key: a, fields: { title: 'Look into a standing desk' } }),
      op({ type: 'task.create', key: b, fields: { title: 'Dentist cleaning', scheduledDate: '2026-12-03', scheduledTime: '14:30' } }));
    expect(byTitle(d, 'Look into a standing desk')).toMatchObject({ id: `k:${a}`, key: a, status: 'inbox' });
    expect(byTitle(d, 'Dentist cleaning')).toMatchObject({ status: 'open', scheduledTime: '14:30' });
  });
  it('the same create twice is one task', () => {
    const create = op({ type: 'task.create', key: id(), fields: { title: 'Return the package' } });
    expect(tasks(view(emptyData(), create, create))).toHaveLength(1);
  });
  it('nests a pasted list, and ranks keep their order', () => {
    const parent = id(), kids = [id(), id(), id()];
    const d = view(emptyData(), op({ type: 'task.bulkCreate', items: [
      { key: parent, parentKey: null, fields: { title: 'Build the frame' } },
      ...['Side panels', 'Back panel', 'Shelf pins'].map((title, i) => ({ key: kids[i]!, parentKey: parent, fields: { title } })),
    ] }));
    const children = tasks(d).filter((t) => t.parentId === `k:${parent}`).sort((x, y) => (x.rank < y.rank ? -1 : 1));
    expect(children.map((t) => t.title)).toEqual(['Side panels', 'Back panel', 'Shelf pins']);
  });
  it('completing a task with subtasks completes them; deleting takes them along', () => {
    const p = id(), c = id();
    const base = view(emptyData(), op({ type: 'task.bulkCreate', items: [{ key: p, parentKey: null, fields: { title: 'Packing' } }, { key: c, parentKey: p, fields: { title: 'Books' } }] }));
    const done = view(base, op({ type: 'task.update', ref: `k:${p}`, changes: { status: 'done' }, base: {}, completeSubtasks: true }));
    expect(tasks(done).map((t) => [t.title, t.status, t.completedAt])).toEqual([['Packing', 'done', AT], ['Books', 'done', AT]]);
    const gone = view(base, op({ type: 'task.delete', refs: [`k:${p}`] }));
    expect(tasks(gone)).toHaveLength(0);
  });
  it('moving to another project leaves the old section; clearing a date clears its time', () => {
    const t = { ...view(emptyData(), op({ type: 'task.create', key: id(), fields: { title: 'X', projectId: 1, sectionId: 5, scheduledDate: '2026-12-02', scheduledTime: '09:00' } })) };
    const ref = tasks(t)[0]!.id;
    const d = view(t, op({ type: 'task.update', ref, changes: { projectId: 2, scheduledDate: null }, base: {} }));
    expect(tasks(d)[0]).toMatchObject({ projectId: 2, sectionId: null, scheduledDate: null, scheduledTime: null });
  });
  it('moving a date later counts as postponing', () => {
    const d0 = view(emptyData(), op({ type: 'task.create', key: id(), fields: { title: 'Measure the bedroom', scheduledDate: '2026-12-02' } }));
    const d1 = view(d0, op({ type: 'task.update', ref: tasks(d0)[0]!.id, changes: { scheduledDate: '2026-12-04' }, base: {} }));
    expect(tasks(d1)[0]!.timesPostponed).toBe(1);
  });
});

describe('the server’s answer replaces the guess', () => {
  it('matches a row made offline to the server’s copy by key, and later changes follow it', () => {
    const key = id();
    const create = op({ type: 'task.create', key, fields: { title: 'Cancel the old internet' } });
    const edit = op({ type: 'task.update', ref: `k:${key}`, changes: { priority: 'high' }, base: {} });
    const server: Task = { ...view(emptyData(), create).tasks.get(`k:${key}`)!, id: 41, version: 1 };
    // the create is confirmed; the edit is still waiting
    const confirmed = merge(emptyData(), { tasks: [server] });
    const d = project(confirmed, [entry(edit)]);
    expect(tasks(d)).toHaveLength(1);
    expect(tasks(d)[0]).toMatchObject({ id: 41, priority: 'high' });
    expect(find(d, d.tasks, `k:${key}`)?.id).toBe(41);
  });
  it('never lets an older copy replace a newer one', () => {
    const t = { ...view(emptyData(), op({ type: 'task.create', key: id(), fields: { title: 'Old' } })).tasks.values().next().value!, id: 7 } as Task;
    const newer = merge(emptyData(), { tasks: [{ ...t, title: 'New', version: 3 }] });
    expect(merge(newer, { tasks: [{ ...t, title: 'Old', version: 2 }] }).tasks.get('7')!.title).toBe('New');
  });
  it('a refused change disappears once it leaves the outbox', () => {
    const d = fromLists({ tasks: [], projects: [], areas: [], people: [], views: [], tags: [], nav: { order: [], hidden: [], tabs: [] } });
    expect(tasks(project(d, []))).toHaveLength(0);
  });
});

describe('Undo shows at once', () => {
  it('reverses an edit, a completion with subtasks, a delete and a bulk capture', () => {
    const p = id(), c = id();
    const before = view(emptyData(), op({ type: 'task.bulkCreate', items: [{ key: p, parentKey: null, fields: { title: 'Wardrobe', deadlineDate: '2026-12-10' } }, { key: c, parentKey: p, fields: { title: 'Doors' } }] }));
    const cases: Op[] = [
      op({ type: 'task.update', ref: `k:${p}`, changes: { title: 'PAX wardrobe', deadlineDate: '2026-12-12', tags: ['ikea'] }, base: {} }),
      op({ type: 'task.update', ref: `k:${p}`, changes: { status: 'done' }, base: {}, completeSubtasks: true }),
      op({ type: 'task.delete', refs: [`k:${p}`] }),
    ];
    for (const o of cases) {
      const after = view(before, o);
      const undone = project(after, [{ op: op({ type: 'undo', batchId: o.id }), at: AT, preview: previewUndo(before, o) }]);
      const shape = (d: Data) => tasks(d).map((t) => ({ title: t.title, status: t.status, deadlineDate: t.deadlineDate, tags: t.tags, deleted: !!t.deletedAt }));
      expect(shape(undone)).toEqual(shape(before));
    }
    const bulk = op({ type: 'task.bulkCreate', items: [{ key: id(), parentKey: null, fields: { title: 'Errand 1' } }, { key: id(), parentKey: null, fields: { title: 'Errand 2' } }] });
    const added = view(before, bulk);
    expect(tasks(project(added, [{ op: op({ type: 'undo', batchId: bulk.id }), at: AT, preview: previewUndo(before, bulk) }]))).toHaveLength(2);
  });
});

// ── the mirror: the same week, on the device and on the server ────────────

describe('the device’s guess matches what the server does', () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let userId: number;
  beforeAll(async () => {
    t = await testApp();
    userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it('for a moving week of offline changes', async () => {
    const move = id(), packing = id(), sam = id(), boxes = id(), books = id(), rent = id(), item = id(), mail = id();
    const ops: Op[] = [
      op({ type: 'project.create', key: move, fields: { name: 'Move apartment', deadlineDate: '2027-01-31' } }),
      op({ type: 'section.create', projectRef: `k:${move}`, key: packing, fields: { name: 'Packing' } }),
      op({ type: 'person.create', key: sam, fields: { name: 'Sam' } }),
      op({ type: 'task.bulkCreate', items: [
        { key: boxes, parentKey: null, fields: { title: 'Kitchen boxes', projectId: `k:${move}`, sectionId: `k:${packing}`, deadlineDate: '2026-12-04', tags: ['packing'] } },
        { key: books, parentKey: boxes, fields: { title: 'Wrap the glasses', projectId: `k:${move}`, tags: ['packing'] } },
      ] }),
      op({ type: 'task.create', key: rent, fields: { title: 'Pay rent', deadlineDate: '2026-12-01', deadlineTime: '17:00', priority: 'high', people: [{ personId: `k:${sam}`, role: 'promised_to' }] } }),
      op({ type: 'task.create', key: mail, fields: { title: 'Forward mail', scheduledDate: '2026-12-02', scheduledTime: '10:00' } }),
      op({ type: 'checklist.add', taskRef: `k:${boxes}`, key: item, text: 'Get tape', rank: 'm' }),
      op({ type: 'checklist.update', taskRef: `k:${boxes}`, ref: `k:${item}`, changes: { done: true }, base: { done: false } }),
      op({ type: 'dependency.add', taskRef: `k:${rent}`, dependsOnRef: `k:${mail}` }),
      op({ type: 'task.update', ref: `k:${mail}`, changes: { scheduledDate: '2026-12-05', status: 'someday' }, base: {} }),
      op({ type: 'task.update', ref: `k:${boxes}`, changes: { status: 'done' }, base: {}, completeSubtasks: true }),
      op({ type: 'task.update', ref: `k:${rent}`, changes: { deadlineDate: null }, base: {} }),
      op({ type: 'section.update', projectRef: `k:${move}`, ref: `k:${packing}`, changes: { name: 'Boxes' } }),
      op({ type: 'task.delete', refs: [`k:${books}`] }),
    ];
    // the device, offline: everything applied locally, nothing confirmed
    const local = project(emptyData(), ops.map(entry));
    // the server: the same ops, in order
    const results: OpResult[] = await runOps(t.db, userId, ops.map((o) => ({ ...o, at: AT })), { now: () => new Date(AT) });
    expect(results.every((r) => r.ok), JSON.stringify(results.find((r) => !r.ok))).toBe(true);
    const ws: WorkingSet = {
      tasks: await loadTasks(t.db, userId, 'true'), projects: await loadProjects(t.db, userId), areas: await loadAreas(t.db, userId),
      people: await loadPeople(t.db, userId), notes: [], views: await loadViews(t.db, userId), tags: [], nav: { order: [], hidden: [], tabs: [] }, cursor: '', epoch: '', full: true,
      routines: [], groups: [], pauses: [], timer: null, settings: { overview: null, priorities: null, reviewedOn: null, projectHealth: null, availability: null, calendar: null }, fields: [], templates: [], reviews: [],
      calendars: [], events: [], links: [], blocks: [], google: null, suggestionStates: [],
    };
    const server = fromLists(ws);
    // compare by key, with references as keys too (ids differ, that's expected)
    const keyOf = (d: Data, map: Map<string, { id: Ref; key: string | null }>, ref: Ref | null) => (ref == null ? null : find(d, map, ref)?.key ?? `missing:${String(ref)}`);
    const sectionName = (d: Data, ref: Ref | null) => (ref == null ? null : [...d.projects.values()].flatMap((p) => p.sections).find((s) => String(s.id) === String(ref) || s.key === String(ref).slice(2))?.name ?? null);
    const shape = (d: Data) => [...d.tasks.values()].map((x) => ({
      key: x.key, title: x.title, status: x.status, priority: x.priority, deleted: !!x.deletedAt, completed: x.completedAt,
      scheduled: [x.scheduledDate, x.scheduledTime], deadline: [x.deadlineDate, x.deadlineTime], tags: x.tags,
      project: keyOf(d, d.projects, x.projectId), section: sectionName(d, x.sectionId), parent: keyOf(d, d.tasks, x.parentId),
      people: x.people.map((p) => [keyOf(d, d.people, p.personId), p.role]), checklist: x.checklist.map((c) => [c.text, c.done]),
      dependsOn: x.dependsOn.map((r) => keyOf(d, d.tasks, r)), postponed: x.timesPostponed,
    })).sort((a, b) => a.key!.localeCompare(b.key!));
    expect(shape(local)).toEqual(shape(server));
    expect([...local.projects.values()].map((p) => [p.key, p.name, p.deadlineDate, p.sections.map((s) => s.name)]))
      .toEqual([...server.projects.values()].map((p) => [p.key, p.name, p.deadlineDate, p.sections.map((s) => s.name)]));
  });

  it('for a dentist appointment and the tasks tied to it, offline: dated from it, one set by hand stays put, moved when it moves, a question answered', async () => {
    const ctx = { zone: 'America/New_York', rollover: '04:00', weekStart: 1 };
    const docs = id(), leave = id(), book = id(), dentist = id(), l1 = id(), l2 = id(), l3 = id(), blk = id();
    const ops: Op[] = [
      op({ type: 'task.create', key: docs, fields: { title: 'Prepare the insurance documents' } }),
      op({ type: 'task.create', key: leave, fields: { title: 'Leave for the dentist' } }),
      op({ type: 'task.create', key: book, fields: { title: 'Book the next check-up' } }),
      op({ type: 'event.create', key: dentist, fields: { title: 'Dentist', startAt: '2027-03-15T14:00:00.000Z', endAt: '2027-03-15T15:00:00.000Z', tz: 'America/New_York' } }),
      op({ type: 'link.create', key: l1, taskRef: `k:${docs}`, eventRef: `k:${dentist}`, fields: { relation: 'prep', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], onMove: 'ask' }, apply: true }),
      op({ type: 'link.create', key: l2, taskRef: `k:${leave}`, eventRef: `k:${dentist}`, fields: { relation: 'prep', offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'], onMove: 'auto' }, apply: true }),
      op({ type: 'link.create', key: l3, taskRef: `k:${book}`, eventRef: `k:${dentist}`, fields: { relation: 'followup', offset: { kind: 'local', days: 1, time: '09:00' }, moves: ['scheduled'], onMove: 'auto' }, apply: true }),
      op({ type: 'task.update', ref: `k:${book}`, changes: { scheduledDate: '2027-03-20' }, base: {} }), // set by hand: stays put
      op({ type: 'block.create', key: blk, taskRef: `k:${docs}`, fields: { startAt: '2027-03-12T15:00:00.000Z', endAt: '2027-03-12T16:00:00.000Z' } }),
      op({ type: 'event.update', ref: `k:${dentist}`, changes: { startAt: '2027-03-17T19:00:00.000Z', endAt: '2027-03-17T20:00:00.000Z' }, base: {} }),
      op({ type: 'block.update', ref: `k:${blk}`, changes: { startAt: '2027-03-13T15:00:00.000Z', endAt: '2027-03-13T16:30:00.000Z' }, base: {} }),
      op({ type: 'link.decide', ref: `k:${l1}`, action: 'move' }),
    ];
    const local = project(emptyData(), ops.map(entry), ctx);
    const results: OpResult[] = await runOps(t.db, userId, ops.map((o) => ({ ...o, at: AT })), { now: () => new Date(AT) });
    expect(results.every((r) => r.ok), JSON.stringify(results.find((r) => !r.ok))).toBe(true);
    const ws: WorkingSet = {
      tasks: await loadTasks(t.db, userId, 'true'), projects: [], areas: [], people: [], notes: [], views: [], tags: [], nav: { order: [], hidden: [], tabs: [] }, cursor: '', epoch: '', full: true,
      routines: [], groups: [], pauses: [], timer: null, settings: { overview: null, priorities: null, reviewedOn: null, projectHealth: null, availability: null, calendar: null }, fields: [], templates: [], reviews: [],
      calendars: await loadCalendars(t.db, userId), events: await loadEvents(t.db, userId), links: await loadLinks(t.db, userId), blocks: await loadBlocks(t.db, userId), google: null, suggestionStates: [],
    };
    const server = fromLists(ws);
    const keyOf = (d: Data, ref: Ref) => find(d, d.tasks, ref)?.key;
    const shape = (d: Data) => ({
      tasks: [...d.tasks.values()].filter((x) => ([docs, leave, book] as string[]).includes(x.key!)).map((x) => [x.title, x.status, x.scheduledDate, x.scheduledTime, x.deadlineDate, x.deadlineTime]).sort(),
      links: [...d.links.values()].map((l) => [keyOf(d, l.taskId), l.appliedStart, !!l.pinnedAt, !!l.decidedAt, !!l.deletedAt]).sort(),
      events: [...d.events.values()].map((e) => [e.key, e.title, e.startAt, e.endAt, e.isAppointment]),
      blocks: [...d.blocks.values()].map((b) => [b.key, keyOf(d, b.taskId), b.startAt, b.endAt]),
    });
    expect(shape(local)).toEqual(shape(server));
    // and what that is: the trip there moved with it; the documents moved when you said; the check-up you set stayed
    expect(shape(local).tasks).toEqual([
      ['Book the next check-up', 'inbox', '2027-03-20', '09:00', null, null], // you changed its day; its time stays
      ['Leave for the dentist', 'inbox', '2027-03-17', '14:30', null, null],
      ['Prepare the insurance documents', 'inbox', null, null, '2027-03-15', null],
    ]);
  });

  it('for a day of routines, offline', async () => {
    const ctx = { zone: 'America/New_York', rollover: '04:00', weekStart: 1 };
    const g = id(), texts = id(), whatsapp = id(), water = id(), gym = id(), reading = id();
    const twice = spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening' }] });
    const occ = (routine: string, key: string) => ({ routineRef: `k:${routine}` as Ref, key });
    const ops: Op[] = [
      op({ type: 'group.create', key: g, fields: { name: 'Messages' } }),
      op({ type: 'routine.create', key: texts, ruleKey: id(), fields: { title: 'Texts', groupId: `k:${g}`, channel: 'text', preset: 'communication' }, rule: twice }),
      op({ type: 'routine.create', key: whatsapp, ruleKey: id(), fields: { title: 'WhatsApp', groupId: `k:${g}`, channel: 'whatsapp', preset: 'communication' }, rule: twice }),
      op({ type: 'routine.create', key: water, ruleKey: id(), fields: { title: 'Water', necessity: 'optional' }, rule: spec({ startDate: '2026-12-01', freq: 'daily', measure: 'quantity', target: 8, unit: 'glasses' }) }),
      op({ type: 'routine.create', key: gym, ruleKey: id(), fields: { title: 'Gym', preset: 'habit' }, rule: spec({ startDate: '2026-12-01', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3 }) }),
      op({ type: 'routine.create', key: reading, ruleKey: id(), fields: { title: 'Reading' }, rule: spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '21:00' }], measure: 'duration', target: 30 }) }),
      op({ type: 'occurrence.act', occurrence: occ(texts, '2026-12-01T10:00'), action: 'done' }),
      op({ type: 'occurrence.act', occurrence: occ(whatsapp, '2026-12-01T22:00'), action: 'done' }), // tonight's, early
      op({ type: 'occurrence.act', occurrence: occ(whatsapp, '2026-12-01T10:00'), action: 'edit', changes: { scheduledTime: '11:00' } }), // just this one
      op({ type: 'occurrence.act', occurrence: occ(water, '2026-12-01'), action: 'progress', amount: 9 }),
      op({ type: 'occurrence.act', occurrence: occ(water, '2026-12-01'), action: 'progress', amount: -2 }),
      op({ type: 'occurrence.act', occurrence: occ(gym, 'g:2026-11-30'), action: 'progress', amount: 1 }),
      op({ type: 'occurrence.act', occurrence: occ(texts, '2026-12-02T10:00'), action: 'skip' }), // tomorrow's
      op({ type: 'routine.update', ref: `k:${whatsapp}`, changes: { necessity: 'optional' }, base: { necessity: 'must' } }),
      op({ type: 'pause.create', key: id(), routineRef: `k:${reading}`, groupRef: null, fields: { startsOn: '2026-12-03', endsOn: '2026-12-05', reason: 'Away' } }),
    ];
    const local = project(emptyData(), ops.map(entry), ctx);
    const results: OpResult[] = await runOps(t.db, userId, ops.map((o) => ({ ...o, at: AT })), { now: () => new Date(AT) });
    expect(results.every((r) => r.ok), JSON.stringify(results.find((r) => !r.ok))).toBe(true);
    const server = fromLists({
      tasks: await loadTasks(t.db, userId, "kind = 'occurrence'"), projects: [], areas: [], people: [], views: [], tags: [], nav: { order: [], hidden: [], tabs: [] },
      routines: await loadRoutines(t.db, userId), groups: await loadGroups(t.db, userId), pauses: await loadPauses(t.db, userId), timer: null,
    });
    const routineTitle = (d: Data, ref: Ref | null) => (ref == null ? null : find(d, d.routines, ref)?.title ?? 'missing');
    const shape = (x: Task, d: Data) => ({
      routine: routineTitle(d, x.routineId), key: x.occurrenceKey, status: x.status, progress: x.progress, completed: x.completedAt, label: x.slotLabel,
      when: [x.scheduledDate, x.scheduledTime], window: [x.windowStart, x.windowEnd], deadline: x.deadlineDate, measure: [x.measure, x.target, x.unit], detached: x.detached,
      necessity: x.necessity, channel: x.channel,
    });
    // every occurrence the device made matches the server's row for the same routine and key
    const mine = [...local.tasks.values()].filter((x) => x.kind === 'occurrence');
    expect(mine).toHaveLength(6);
    for (const x of mine) {
      const theirs = [...server.tasks.values()].find((y) => y.occurrenceKey === x.occurrenceKey && routineTitle(server, y.routineId) === routineTitle(local, x.routineId));
      expect(theirs, `${routineTitle(local, x.routineId)} ${x.occurrenceKey}`).toBeDefined();
      // necessity is copied when an occurrence is made, so WhatsApp's two (made before the change) say must on both sides
      expect(shape(x, local)).toEqual(shape(theirs!, server));
    }
    const routines = (d: Data) => [...d.routines.values()].map((r) => ({ title: r.title, necessity: r.necessity, group: r.groupId == null ? null : find(d, d.groups, r.groupId)?.name, rules: r.rules.length }))
      .sort((a, b) => a.title.localeCompare(b.title));
    expect(routines(local)).toEqual(routines(server));
    expect([...local.pauses.values()].map((p) => [routineTitle(local, p.routineId), p.startsOn, p.endsOn])).toEqual([...server.pauses.values()].map((p) => [routineTitle(server, p.routineId), p.startsOn, p.endsOn]));
  });
});

