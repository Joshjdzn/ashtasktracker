// Phase 7, insights (criterion 6): on a seeded history, every figure matches
// one worked out by hand; each section says how it's counted; each table saves
// as CSV; there are no scores or streaks. And the route works out the same.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insights, toCsv } from '../shared/intel/insights';
import { mkArea, mkPerson, mkProject, mkRoutine, mkTask } from './factories';
import { Clock, call, signInFully, testApp } from './helpers';
import { runOps } from '../server/ops/run';

const NY = 'America/New_York';
const sam = mkPerson({ name: 'Sam' }), dana = mkPerson({ name: 'Dana' }), me = mkPerson({ name: 'Me', isSelf: true });
const home = mkArea({ name: 'Home' });
const P = mkProject({ name: 'Porch', areaId: home.id, status: 'done', completedAt: '2026-11-28T18:00:00Z' });
const Q = mkProject({ name: 'Quilt', updatedAt: '2026-10-01T12:00:00Z' });
const R = mkRoutine({ title: 'Water the plants' });
const done = (d: string) => ({ status: 'done' as const, completedAt: `${d}T18:00:00Z` });
const occ = (d: string, status: 'done' | 'missed' | 'skipped', late = false) => mkTask({ title: 'Water the plants', kind: 'occurrence', routineId: R.id, scheduledDate: d, status,
  windowEnd: `${d}T20:00:00Z`, completedAt: status === 'skipped' ? null : `${d}T${late ? '22' : '18'}:00:00Z` });

const A = mkTask({ title: 'Fix the porch step', projectId: P.id, necessity: 'must', deadlineDate: '2026-11-25', estimateMin: 60, trackedMin: 90, ...done('2026-11-24') });
const B = mkTask({ title: 'Sort the photos', estimateMin: 30, trackedMin: 30, ...done('2026-11-26') });
const C = mkTask({ title: 'Send Sam the plans', deadlineDate: '2026-11-30', firstDueDate: '2026-11-28', people: [{ personId: sam.id, role: 'promised_to' }], ...done('2026-12-01') });
const D = mkTask({ title: 'Renew the permit', deadlineDate: '2026-11-29', necessity: 'must' });
const E = mkTask({ title: 'File the receipts', deadlineDate: '2026-11-10' });
const F = mkTask({ title: 'Clean the garage', scheduledDate: '2026-11-30', timesPostponed: 4 });
const G = mkTask({ title: 'Call the bank', scheduledDate: '2026-11-24', ...done('2026-11-24') });
const H = mkTask({ title: 'Book the vet', scheduledDate: '2026-11-25', timesPostponed: 1 });
const W1 = mkTask({ title: 'Quote from Dana', people: [{ personId: dana.id, role: 'waiting_on' }], waitingSince: '2026-11-20T15:00:00Z', ...done('2026-11-27') });
const W2 = mkTask({ title: 'Deposit back', status: 'waiting', people: [{ personId: dana.id, role: 'waiting_on' }], waitingSince: '2026-11-25T15:00:00Z' });
const Qt = mkTask({ title: 'Choose fabric', projectId: Q.id, createdAt: '2026-10-01T12:00:00Z', updatedAt: '2026-10-01T12:00:00Z' });

const sections = insights({
  today: '2026-12-02', zone: NY, rollover: '04:00', weekStart: 1, weeks: 2, selfId: me.id, health: null,
  tasks: [A, B, C, D, E, F, G, H, W1, W2, Qt, occ('2026-11-24', 'done'), occ('2026-11-25', 'done', true), occ('2026-11-26', 'missed'), occ('2026-11-27', 'skipped')],
  timeEntries: [{ taskId: A.id, startedAt: '2026-11-24T15:00:00Z', endedAt: '2026-11-24T16:30:00Z' }, { taskId: B.id, startedAt: '2026-11-30T15:00:00Z', endedAt: '2026-11-30T15:30:00Z' }],
  projects: [P, Q], areas: [home], routines: [R],
});
const s = (id: string) => sections.find((x) => x.id === id)!;

describe('insights match figures worked out by hand', () => {
  it('finished, week by week, beside the weight of the work', () => {
    expect(s('completed').table.rows).toEqual([['2026-11-23', 4, 1, '1 of 1', 1.5], ['2026-11-30', 1, 1, '0 of 1', 0]]);
    expect(s('completed').summary).toBe('5 finished in 2 weeks; 2 of them must-dos or promises.');
  });
  it('planned and done', () => {
    expect(s('planned').table.rows).toEqual([['2026-11-23', 2, 1, '50%', 1], ['2026-11-30', 1, 0, '0%', 1]]);
  });
  it('routines, with skipped ones not counted against the share, and no streaks', () => {
    expect(s('routines').table.rows).toEqual([['Water the plants', 4, 1, 1, 1, 1, '67%']]);
  });
  it('time by area and project, and estimated against recorded', () => {
    expect(s('time').table.rows).toEqual([['Home', 'Porch', 1.5, '75%'], ['No area', 'No project', 0.5, '25%']]);
    expect(s('estimates').summary).toBe('Across 2 tasks, 2 hours recorded for 1.5 estimated (133%).');
    expect(s('estimates').table.rows).toEqual([['Fix the porch step', 60, 90, 30], ['Sort the photos', 30, 30, 0]]);
  });
  it('overdue by how long, promises kept, waiting time, projects, things moved again and again', () => {
    expect(s('overdue').table.rows).toEqual([['1–3 days', 1, 1], ['4–7 days', 0, 0], ['8–30 days', 1, 0], ['Over 30 days', 0, 0]]);
    expect(s('commitments').table.rows).toEqual([['2026-11-23', 0, 0, 0, 0, 0], ['2026-11-30', 1, 0, 1, 1, 0]]);
    expect(s('waiting').table.rows).toEqual([['Came back', 1, 7, 7], ['Still waiting', 1, 7, 7]]);
    expect(s('projects').table.rows).toEqual([['Porch', 'Finished', '2026-11-28'], ['Quilt', 'Stalled', 'quiet 62 days']]);
    expect(s('moved').table.rows).toEqual([['Clean the garage', 4, '2026-11-30']]);
  });
  it('each section says how it’s counted; none has a score, grade or streak', () => {
    expect(sections).toHaveLength(10);
    for (const x of sections) {
      expect(x.how.length, x.id).toBeGreaterThan(60);
      expect(`${x.title} ${x.summary} ${x.table.columns.join(' ')}`).not.toMatch(/score|grade|streak|productivity/i);
    }
  });
  it('each table saves as CSV, quoting what needs it', () => {
    expect(toCsv({ columns: ['Task', 'Times moved'], rows: [['Clean the garage, again', 4], ['Say "hi"', 1]] })).toBe('Task,Times moved\r\n"Clean the garage, again",4\r\n"Say ""hi""",1');
  });
  it('a title a spreadsheet would run as a formula is saved as text', () => {
    expect(toCsv({ columns: ['Task', 'Times moved'], rows: [['=HYPERLINK("http://x","y")', 3], ['@SUM(A1)', 1], ['-1 call', 2]] }))
      .toBe('Task,Times moved\r\n"\'=HYPERLINK(""http://x"",""y"")",3\r\n\'@SUM(A1),1\r\n\'-1 call,2');
  });
});

describe('the insights route', () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  beforeAll(async () => {
    t = await testApp({ clock: new Clock(Date.parse('2026-12-02T14:00:00Z')) });
    ({ cookie } = await signInFully(t));
    const userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
    await runOps(t.db, userId, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Write the report', estimateMin: 60 } }], { now: t.clock.now });
  });
  afterAll(async () => { await t.app.close(); await t.db.close(); });

  it('answers for your own history, with every section', async () => {
    const r = await call(t.app, { method: 'GET', url: '/api/insights?weeks=4', cookie });
    expect(r.status).toBe(200);
    const body = r.json as { from: string; sections: { id: string }[] };
    expect(body.from).toBe('2026-11-09');
    expect(body.sections.map((x) => x.id)).toEqual(['completed', 'planned', 'routines', 'time', 'estimates', 'overdue', 'commitments', 'waiting', 'projects', 'moved']);
  });
});
