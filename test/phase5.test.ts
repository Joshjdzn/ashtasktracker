// Phase 5: custom fields, task spans, several tasks moved as one step,
// templates (from a project and from scratch, previewed and made), recurring
// projects through the routine engine, the weekly review, attachments, the
// full commitment history, contact details and project health thresholds.
// Pure rules are tested without a database where they can be.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { OpResult, OpSchema } from '../shared/ops';
import type { Project, Routine, Task } from '../shared/tasks/model';
import { NOT_AN_OCCURRENCE } from '../shared/tasks/model';
import { checkValue, compareValues, formatValue, valueMatches } from '../shared/fields';
import { groupTasks, matchesQuery, parseQuery, sortTasks } from '../shared/tasks/filter';
import { DEFAULT_HEALTH, healthOf, projectFlags } from '../shared/tasks/projects';
import { TemplatePayloadSchema, type TemplatePayloadInput } from '../shared/templates/model';
import { describeRel, planProject, resolveRel, templateFromProject } from '../shared/templates/plan';
import { derivedKey } from '../shared/keys';
import { changesForMove, fixedColumns, planMove, rankAt } from '../shared/tasks/board';
import { dependentsOf, moveConflicts, place, shiftDates, slipReasons, timelineRange } from '../shared/tasks/timeline';
import { spec } from '../shared/recurrence/rule';
import { questions } from '../shared/recurrence/ask';
import { STEPS, hasContent, weeklyReview } from '../shared/review/weekly';
import { appLinks, draftMessage } from '../shared/people/contact';
import { loadRoutines } from '../server/routines/load';
import { runOps } from '../server/ops/run';
import { loadProjects, loadTasks, loadTemplates } from '../server/tasks/load';
import { materializeUser } from '../server/routines/engine';
import { Clock, call, signInFully, testApp } from './helpers';

type OpIn = z.input<typeof OpSchema>;
type NewOp = OpIn extends infer O ? (O extends { id: string } ? Omit<O, 'id'> : never) : never;

let t: Awaited<ReturnType<typeof testApp>>;
let userId: number;
let cookie: string;
const clock = new Clock(Date.parse('2026-12-01T15:00:00Z')); // Tuesday 10:00 in New York
const at = (iso: string) => { clock.t = Date.parse(iso); };
beforeAll(async () => {
  t = await testApp({ clock });
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users`))!.id;
  ({ cookie } = await signInFully(t));
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

async function run(...ops: (NewOp & { at?: string })[]): Promise<OpResult[]> {
  const rs = await runOps(t.db, userId, ops.map((o) => ({ id: randomUUID(), ...o })), { now: clock.now });
  for (const r of rs) if (!r.ok) throw new Error(JSON.stringify(r.error));
  return rs;
}
async function refused(op: NewOp): Promise<string> {
  const [r] = await runOps(t.db, userId, [{ id: randomUUID(), ...op }], { now: clock.now });
  if (r!.ok) throw new Error('expected a refusal');
  return r!.error!.message;
}
const undo = (r: OpResult) => run({ type: 'undo', batchId: r.batchId! });
const task = async (title: string, fields: Record<string, unknown> = {}) => (await run({ type: 'task.create', key: randomUUID(), fields: { title, ...fields } }))[0]!.tasks![0]!;
const fresh = async (id: unknown) => (await loadTasks(t.db, userId, 'id = $2', [id]))[0]!;
const project = async (name: string, fields: Record<string, unknown> = {}) => (await run({ type: 'project.create', key: randomUUID(), fields: { name, ...fields } }))[0]!.projects![0]!;
const field = async (name: string, type: string, options: Record<string, unknown> = {}) =>
  (await run({ type: 'field.create', key: randomUUID(), fields: { name, type, options } as never }))[0]!.fields![0]!;

// ── custom fields ─────────────────────────────────────────────────────────

describe('custom fields', () => {
  it('each type is checked; a value names only the fields it sets; Undo puts back just that', async () => {
    const amount = await field('Amount', 'currency', { currency: 'USD' });
    const room = await field('Room', 'select', { choices: [{ id: 'k1', label: 'Kitchen', color: null }, { id: 'b1', label: 'Bath', color: null }] });
    const paid = await field('Paid', 'checkbox');
    const link = await field('Supplier', 'url');
    expect(await refused({ type: 'field.create', key: randomUUID(), fields: { name: 'amount', type: 'text' } })).toMatch(/already have a field called/);
    const tap = await task('Replace the kitchen tap', { fields: { [String(amount.id)]: 89.999, [String(room.id)]: 'k1' } });
    expect(tap.fields).toEqual({ [String(amount.id)]: 90, [String(room.id)]: 'k1' });
    // a value that doesn't fit its field is refused, with why
    expect(await refused({ type: 'task.update', ref: tap.id, changes: { fields: { [String(room.id)]: 'garage' } }, base: {} })).toMatch(/Pick one of Room/);
    expect(await refused({ type: 'task.update', ref: tap.id, changes: { fields: { [String(link.id)]: 'javascript:alert(1)' } }, base: {} })).toMatch(/web link/);
    expect(await refused({ type: 'task.update', ref: tap.id, changes: { fields: { [String(paid.id)]: 'yes' } }, base: {} })).toMatch(/ticked or not/);
    // setting one field leaves the others alone
    const [r] = await run({ type: 'task.update', ref: tap.id, changes: { fields: { [String(paid.id)]: true } }, base: { fields: tap.fields } });
    expect((await fresh(tap.id)).fields).toEqual({ [String(amount.id)]: 90, [String(room.id)]: 'k1', [String(paid.id)]: true });
    await undo(r!);
    expect((await fresh(tap.id)).fields).toEqual({ [String(amount.id)]: 90, [String(room.id)]: 'k1' });
  });

  it('two devices set different fields at once: both land; the same field changed meanwhile comes back as a conflict', async () => {
    const cost = await field('Cost', 'number');
    const where = await field('Where', 'text');
    const tk = await task('Buy a rug', { fields: { [String(cost.id)]: 100 } });
    const seen = tk.fields;
    await run({ type: 'task.update', ref: tk.id, changes: { fields: { [String(where.id)]: 'IKEA' } }, base: { fields: seen } });
    const [r] = await run({ type: 'task.update', ref: tk.id, changes: { fields: { [String(cost.id)]: 120 } }, base: { fields: seen } });
    expect(r!.conflicts).toBeUndefined();
    expect((await fresh(tk.id)).fields).toEqual({ [String(cost.id)]: 120, [String(where.id)]: 'IKEA' });
    const [late] = await run({ type: 'task.update', ref: tk.id, changes: { fields: { [String(cost.id)]: 150 } }, base: { fields: seen } });
    expect(late!.conflicts).toEqual([{ field: `fields.${cost.id}`, mine: 150, theirs: 120 }]);
  });

  it('taking a choice away clears the values that named it, in one step Undo reverses', async () => {
    const status = await field('Stage', 'select', { choices: [{ id: 'q', label: 'Quote', color: null }, { id: 'o', label: 'Ordered', color: null }] });
    const tk = await task('Sofa', { fields: { [String(status.id)]: 'q' } });
    const [r] = await run({ type: 'field.update', ref: status.id, changes: { options: { choices: [{ id: 'o', label: 'Ordered', color: null }] } } });
    expect((await fresh(tk.id)).fields[String(status.id)]).toBeUndefined();
    await undo(r!);
    expect((await fresh(tk.id)).fields[String(status.id)]).toBe('q');
  });

  it('filters, sorts and groups by a field (pure)', () => {
    const f = { id: 7, key: null, name: 'Amount', type: 'currency' as const, options: { currency: 'USD' }, rank: 'm', deletedAt: null, updatedAt: '' };
    const room = { id: 8, key: null, name: 'Room', type: 'select' as const, options: { choices: [{ id: 'k', label: 'Kitchen', color: null }, { id: 'b', label: 'Bath', color: null }] }, rank: 'm', deletedAt: null, updatedAt: '' };
    expect(checkValue(f, 'ten').ok).toBe(false);
    expect(formatValue(f, 1250, 'en-US')).toBe('$1,250.00');
    expect(valueMatches(f, 150, '>', '100')).toBe(true);
    expect(valueMatches(f, 50, '>', '$100')).toBe(false);
    expect(valueMatches(room, 'k', '=', 'kitchen')).toBe(true);
    expect(valueMatches(room, undefined, undefined, undefined)).toBe(false);
    expect(compareValues(f, undefined, 3)).toBe(1); // empty last
    const tasks = [mk({ title: 'Tap', fields: { 7: 90, 8: 'k' } }), mk({ title: 'Rug', fields: { 7: 300 } }), mk({ title: 'Mirror', fields: { 8: 'b' } })];
    const ctx = filterCtx([f, room]);
    expect(tasks.filter((x) => matchesQuery(x, parseQuery('field:Amount>100'), ctx)).map((x) => x.title)).toEqual(['Rug']);
    expect(tasks.filter((x) => matchesQuery(x, parseQuery('-field:Amount'), ctx)).map((x) => x.title)).toEqual(['Mirror']);
    expect(tasks.filter((x) => matchesQuery(x, parseQuery('field:Room=Kitchen tap'), ctx)).map((x) => x.title)).toEqual(['Tap']);
    expect(sortTasks(tasks, 'field:7', ctx).map((x) => x.title)).toEqual(['Tap', 'Rug', 'Mirror']);
    expect(groupTasks(tasks, 'field:8', ctx).map((g) => `${g.label}: ${g.tasks.map((x) => x.title).join(', ')}`)).toEqual(['Bath: Mirror', 'Kitchen: Tap', 'No Room: Rug']);
  });
});

// ── spans and moves ───────────────────────────────────────────────────────

describe('a task’s span, and several tasks moved as one step', () => {
  it('an end before the start is refused; a Board move of three cards is one Undo', async () => {
    expect(await refused({ type: 'task.create', key: randomUUID(), fields: { title: 'Paint', startDate: '2026-12-05', endDate: '2026-12-03' } })).toMatch(/end can’t come before the start/);
    const p = await project('Furnish the studio', {});
    await run({ type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'To buy' } });
    await run({ type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'Bought' } });
    const [proj] = await loadProjects(t.db, userId, 'id = $2', [p.id]);
    const [toBuy, bought] = proj!.sections;
    const cards = [];
    for (const title of ['Monitors', 'Desk', 'Cables']) cards.push(await task(title, { projectId: p.id, sectionId: toBuy!.id, startDate: '2026-12-02', endDate: '2026-12-04' }));
    const [move] = await run({ type: 'task.updateEach', items: cards.map((c, i) => ({ ref: c.id, changes: { sectionId: bought!.id, rank: `z${i}` }, base: { sectionId: toBuy!.id } })) });
    for (const c of cards) expect((await fresh(c.id)).sectionId).toBe(bought!.id);
    await undo(move!);
    for (const c of cards) expect((await fresh(c.id)).sectionId).toBe(toBuy!.id);
  });
});

// ── templates ─────────────────────────────────────────────────────────────

const studio: TemplatePayloadInput = {
  name: 'Build the {{room}} studio',
  outcome: 'Recording by {{deadline}}',
  deadline: { from: 'start', months: 1, days: -1 },
  variables: [{ name: 'room', label: 'Which room', default: 'spare' }],
  sections: [{ key: 'plan', name: 'Plan' }, { key: 'build', name: 'Build' }],
  items: [
    { key: 'measure', sectionKey: 'plan', title: 'Measure the {{room}} room', scheduled: { from: 'start', days: 0, months: 0, time: '09:00' }, estimateMin: 30, priority: 'high' },
    { key: 'order', sectionKey: 'plan', title: 'Order panels', deadline: { from: 'start', days: 3, months: 0, time: null }, dependsOn: ['measure'], checklist: ['Acoustic foam', 'Bass traps'] },
    { key: 'hang', sectionKey: 'build', title: 'Hang the panels', start: { from: 'start', days: 7, months: 0, time: null }, end: { from: 'start', days: 9, months: 0, time: null }, dependsOn: ['order'] },
    { key: 'hang-left', parentKey: 'hang', title: 'Left wall' },
    { key: 'paint', sectionKey: 'build', title: 'Paint first', optional: true },
    { key: 'ready', kind: 'milestone', title: 'Studio ready', deadline: { from: 'deadline', days: -2, months: 0, time: null }, dependsOn: ['hang'] },
  ],
};

describe('templates (pure)', () => {
  it('relative dates: months first, so the 31st stays at the month’s end; from the deadline, backwards', () => {
    expect(resolveRel({ from: 'start', months: 1, days: 0, time: null }, '2027-01-31', null)!.date).toBe('2027-02-28');
    expect(resolveRel({ from: 'start', months: 1, days: 0, time: null }, '2028-01-31', null)!.date).toBe('2028-02-29');
    expect(resolveRel({ from: 'start', months: 1, days: -1, time: null }, '2027-02-01', null)!.date).toBe('2027-02-28');
    expect(resolveRel({ from: 'deadline', months: 0, days: -2, time: null }, '2027-02-01', '2027-02-28')!.date).toBe('2027-02-26');
    expect(resolveRel({ from: 'deadline', months: 0, days: -2, time: null }, '2027-02-01', null)).toBeNull();
    expect(describeRel({ from: 'deadline', months: 0, days: -2, time: '09:00' })).toBe('2 days before the deadline, 09:00');
    expect(describeRel({ from: 'start', months: 1, days: 0, time: null })).toBe('1 month after the start');
    expect(describeRel({ from: 'start', months: 1, days: -1, time: null })).toBe('1 month after the start, less 1 day');
  });

  it('a plan: variables, dates, sections, subtasks, dependencies, and what you leave out', () => {
    const tpl = TemplatePayloadSchema.parse(studio);
    const p = planProject(tpl, { start: '2027-01-31', variables: { room: 'garage' }, overrides: { paint: { exclude: true }, order: { title: 'Order foam panels' } } }, 'b9b0a1c2-0000-4000-8000-000000000001');
    expect(p.name).toBe('Build the garage studio');
    expect(p.deadlineDate).toBe('2027-02-27'); // a month on from the 31st is the 28th, then a day back
    expect(p.outcome).toBe('Recording by 2/27/2027');
    const by = new Map(p.tasks.map((x) => [x.itemKey, x]));
    expect(by.get('measure')!.fields).toMatchObject({ title: 'Measure the garage room', scheduledDate: '2027-01-31', scheduledTime: '09:00', estimateMin: 30, priority: 'high' });
    expect(by.get('order')!.fields.title).toBe('Order foam panels');
    expect(by.get('ready')!.fields).toMatchObject({ kind: 'milestone', deadlineDate: '2027-02-25' });
    expect(by.get('hang')!.fields).toMatchObject({ startDate: '2027-02-07', endDate: '2027-02-09' });
    expect(by.get('hang-left')!.parentKey).toBe(by.get('hang')!.key);
    expect(by.get('hang-left')!.sectionKey).toBe(by.get('hang')!.sectionKey); // a subtask sits in its parent's section
    expect(by.has('paint')).toBe(false);
    expect(by.get('hang')!.dependsOn).toEqual([by.get('order')!.key]);
    // the same inputs make the same keys (so making it twice makes it once)
    expect(planProject(tpl, { start: '2027-01-31', variables: {}, overrides: {} }, 'b9b0a1c2-0000-4000-8000-000000000001').tasks[0]!.key).toBe(by.get('measure')!.key);
    expect(derivedKey('a', 'b')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('a loop of dependencies or a missing parent is refused; a step dated from a deadline the project lacks gets no date, and says why', () => {
    const bad = (items: TemplatePayloadInput['items'], extra: Partial<TemplatePayloadInput> = {}) => TemplatePayloadSchema.safeParse({ name: 'x', ...extra, items }).error?.issues[0]?.message;
    expect(bad([{ key: 'a', title: 'A', dependsOn: ['b'] }, { key: 'b', title: 'B', dependsOn: ['a'] }])).toMatch(/loop/);
    expect(bad([{ key: 'a', title: 'A', parentKey: 'z' }])).toMatch(/under a step that isn’t/);
    const loose = planProject(TemplatePayloadSchema.parse({ name: 'x', items: [{ key: 'a', title: 'Pay', deadline: { from: 'deadline', days: -1, months: 0, time: null } }] }), { start: '2027-01-04', variables: {}, overrides: {} }, randomUUID());
    expect(loose.tasks[0]!.fields.deadlineDate).toBeNull();
    expect(loose.warnings).toEqual(['“Pay” has no deadline: it’s set from the deadline, and this project has none.']);
  });
});

describe('templates', () => {
  it('made from scratch: the project, sections, subtasks, checklist, milestone, dependencies, people, fields and reminders; once, however often; one Undo', async () => {
    const sam = (await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Sam the electrician' } }))[0]!.people![0]!;
    const budget = await field('Budget', 'currency', { currency: 'USD' });
    const payload = { ...studio, fieldIds: [budget.id], items: studio.items!.map((i) => (i.key === 'order' ? { ...i, people: [{ personId: sam.id, role: 'responsible' as const }], fields: { [String(budget.id)]: 400 }, notify: { mode: 'custom' as const, reminders: [{ anchor: 'deadline' as const, offsetMin: -1440 }], escalate: false } } : i)) };
    const [made] = await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Home studio', payload } });
    const tpl = made!.templates![0]!;
    expect(tpl.version).toBe(1);
    const key = randomUUID();
    const op = { type: 'template.instantiate' as const, key, templateRef: tpl.id, version: 1, input: { start: '2027-01-04', variables: { room: 'spare' }, overrides: { paint: { exclude: true } } } };
    const [r] = await run(op);
    await run(op); // again: nothing new
    const p = r!.projects![0]!;
    expect(p).toMatchObject({ name: 'Build the spare studio', startDate: '2027-01-04', deadlineDate: '2027-02-03', templateId: tpl.id, templateVersion: 1, fieldIds: [budget.id] });
    expect(p.sections.map((s) => s.name)).toEqual(['Plan', 'Build']);
    const tasks = await loadTasks(t.db, userId, 'project_id = $2 AND deleted_at IS NULL', [p.id]);
    expect(tasks.map((x) => x.title).sort()).toEqual(['Hang the panels', 'Left wall', 'Measure the spare room', 'Order panels', 'Studio ready']);
    const by = new Map(tasks.map((x) => [x.title, x]));
    const order = by.get('Order panels')!;
    expect(order.checklist.map((c) => c.text)).toEqual(['Acoustic foam', 'Bass traps']);
    expect(order.people).toEqual([{ personId: sam.id, role: 'responsible' }]);
    expect(order.fields).toEqual({ [String(budget.id)]: 400 });
    expect(order.notify).toMatchObject({ mode: 'custom' });
    expect(order.dependsOn).toEqual([by.get('Measure the spare room')!.id]);
    expect(by.get('Left wall')!.parentId).toBe(by.get('Hang the panels')!.id);
    expect(by.get('Studio ready')!.kind).toBe('milestone');
    expect(by.get('Measure the spare room')!.scheduledTime).toBe('09:00');
    // one Undo takes the whole project back
    const [u] = await undo(r!);
    const left = await loadTasks(t.db, userId, 'project_id = $2 AND deleted_at IS NULL', [p.id]);
    expect({ left: left.map((x) => x.title), skipped: u!.undo!.skipped }).toEqual({ left: [], skipped: [] });
    expect((await loadProjects(t.db, userId, 'id = $2', [p.id]))[0]!.deletedAt).not.toBeNull();
  });

  it('a template from a project makes the same structure again; editing the template never changes a project it already made', async () => {
    const p = await project('Trip to Lisbon', { startDate: '2027-03-01', deadlineDate: '2027-03-10' });
    await run({ type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'Before' } });
    const [proj] = await loadProjects(t.db, userId, 'id = $2', [p.id]);
    const passport = await task('Check passport', { projectId: p.id, sectionId: proj!.sections[0]!.id, deadlineDate: '2027-03-03' });
    const pack = await task('Pack', { projectId: p.id, deadlineDate: '2027-03-09' });
    await run({ type: 'dependency.add', taskRef: pack.id, dependsOnRef: passport.id });
    await run({ type: 'checklist.add', taskRef: pack.id, key: randomUUID(), text: 'Chargers', rank: 'm' });
    const tasks = await loadTasks(t.db, userId, 'project_id = $2', [p.id]);
    const payload = templateFromProject((await loadProjects(t.db, userId, 'id = $2', [p.id]))[0]!, tasks, { anchor: '2027-03-01' });
    const [c] = await run({ type: 'template.create', key: randomUUID(), fields: { name: 'A trip', payload } });
    const tpl = c!.templates![0]!;
    const [made] = await run({ type: 'template.instantiate', key: randomUUID(), templateRef: tpl.id, version: 1, input: { start: '2027-06-07', variables: {}, overrides: {} } });
    const copy = made!.projects![0]!;
    const copied = await loadTasks(t.db, userId, 'project_id = $2', [copy.id]);
    expect(copy.deadlineDate).toBe('2027-06-16');
    expect(copied.map((x) => `${x.title} ${x.deadlineDate}`).sort()).toEqual(['Check passport 2027-06-09', 'Pack 2027-06-15']);
    expect(copied.find((x) => x.title === 'Pack')!.dependsOn).toEqual([copied.find((x) => x.title === 'Check passport')!.id]);
    expect(copied.find((x) => x.title === 'Pack')!.checklist.map((i) => i.text)).toEqual(['Chargers']);
    expect(copied.find((x) => x.title === 'Check passport')!.sectionId).toBe(copy.sections[0]!.id);
    // version 2 adds a step: the project made from version 1 is untouched; version 1 can still be made exactly
    const v2 = { ...tpl.payload, items: [...tpl.payload.items, { ...tpl.payload.items[0]!, key: 'visa', title: 'Visa', dependsOn: [], parentKey: null }] };
    const [u] = await run({ type: 'template.update', ref: tpl.id, changes: { payload: v2 }, base: { version: 1 } });
    expect(u!.templates![0]!.version).toBe(2);
    expect((await loadTasks(t.db, userId, 'project_id = $2', [copy.id])).length).toBe(2);
    const [again] = await run({ type: 'template.instantiate', key: randomUUID(), templateRef: tpl.id, version: 1, input: { start: '2027-09-06', variables: {}, overrides: {} } });
    expect(again!.projects![0]!.templateVersion).toBe(1);
    expect((await loadTasks(t.db, userId, 'project_id = $2', [again!.projects![0]!.id])).length).toBe(2);
    // a stale edit (from version 1, after version 2) comes back as a conflict, not an overwrite
    const [stale] = await run({ type: 'template.update', ref: tpl.id, changes: { payload: tpl.payload }, base: { version: 1 } });
    expect(stale!.conflicts?.[0]?.field).toBe('template.payload');
    expect((await loadTemplates(t.db, userId, 'id = $2', [tpl.id]))[0]!.version).toBe(2);
  });

  it('a timed step resolves in your zone across a daylight-saving change', async () => {
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Clocks', payload: { name: 'Clocks change', items: [
      { key: 'a', title: 'Before', scheduled: { from: 'start', days: 0, months: 0, time: '09:00' } },
      { key: 'b', title: 'After', scheduled: { from: 'start', days: 2, months: 0, time: '09:00' } },
    ] } } }))[0]!.templates![0]!;
    const [m] = await run({ type: 'template.instantiate', key: randomUUID(), templateRef: tpl.id, version: 1, input: { start: '2027-03-13', variables: {}, overrides: {} } });
    const rows = await t.db.query<{ title: string; at: string }>(`SELECT title, scheduled_at AS at FROM tasks WHERE project_id = $1 ORDER BY scheduled_at`, [m!.projects![0]!.id]);
    // New York: 9:00 EST is 14:00Z; after the change, 9:00 EDT is 13:00Z
    expect(rows.map((r) => `${r.title} ${new Date(r.at).toISOString()}`)).toEqual(['Before 2027-03-13T14:00:00.000Z', 'After 2027-03-15T13:00:00.000Z']);
  });
});

// ── recurring projects ────────────────────────────────────────────────────

describe('recurring projects', () => {
  const finances: TemplatePayloadInput = { name: 'Monthly finances: {{month}} {{year}}', items: [
    { key: 'statements', title: 'Download statements', scheduled: { from: 'start', days: 2, months: 0, time: null } },
    { key: 'reconcile', title: 'Reconcile accounts', deadline: { from: 'deadline', days: -3, months: 0, time: null }, dependsOn: ['statements'] },
    { key: 'budget', title: 'Set next month’s budget', deadline: { from: 'deadline', days: 0, months: 0, time: null }, dependsOn: ['reconcile'] },
  ] };
  const monthly = (startDate: string) => spec({ startDate, freq: 'monthly', byMonthDay: [1] });
  const projectsOf = async (routineId: number) => t.db.query<{ name: string; occ: string; tv: number; status: string; archived: string | null; deadline: string }>(
    `SELECT p.name, o.occurrence_key AS occ, p.template_version AS tv, p.status, p.archived_at AS archived, to_char(p.deadline_date, 'YYYY-MM-DD') AS deadline
       FROM tasks o JOIN projects p ON p.id = o.spawned_project_id WHERE o.routine_id = $1 ORDER BY o.occurrence_key`, [routineId]);

  it('one project per month, however often the job runs; dated within the month; a template change only reaches later months', async () => {
    at('2026-12-01T15:00:00Z');
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Monthly finances', payload: finances } }))[0]!.templates![0]!;
    const [r] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: monthly('2026-12-01'), fields: { title: 'Monthly finances', creates: 'project', templateId: tpl.id, preset: 'admin' } });
    const routine = r!.routines![0]!;
    expect(routine).toMatchObject({ creates: 'project', missedPolicy: 'ask' });
    await materializeUser(t.db, userId, clock.now());
    await materializeUser(t.db, userId, clock.now());
    let made = await projectsOf(Number(routine.id));
    expect(made.map((m) => `${m.name} v${m.tv} due ${m.deadline}`)).toEqual(['Monthly finances: December 2026 v1 due 2026-12-31']);
    const dec = (await loadTasks(t.db, userId, 'project_id = (SELECT spawned_project_id FROM tasks WHERE routine_id = $2 LIMIT 1)', [routine.id]));
    expect(dec.map((x) => `${x.title} ${x.scheduledDate ?? x.deadlineDate}`).sort()).toEqual(['Download statements 2026-12-03', 'Reconcile accounts 2026-12-28', 'Set next month’s budget 2026-12-31']);
    expect(dec.find((x) => x.title === 'Set next month’s budget')!.dependsOn).toEqual([dec.find((x) => x.title === 'Reconcile accounts')!.id]);
    // the template gains a step; January has it, December doesn't
    await run({ type: 'template.update', ref: tpl.id, changes: { payload: { ...finances, items: [...finances.items!, { key: 'receipts', title: 'File receipts' }] } }, base: { version: 1 } });
    at('2027-01-01T12:00:00Z');
    await Promise.all([materializeUser(t.db, userId, clock.now()), materializeUser(t.db, userId, clock.now())].map((p) => p.catch(() => null)));
    await materializeUser(t.db, userId, clock.now());
    made = await projectsOf(Number(routine.id));
    expect(made.map((m) => `${m.name} v${m.tv}`)).toEqual(['Monthly finances: December 2026 v1', 'Monthly finances: January 2027 v2']);
    expect((await t.db.query(`SELECT 1 FROM tasks WHERE title = 'File receipts' AND project_id IN (SELECT spawned_project_id FROM tasks WHERE routine_id = $1)`, [routine.id])).length).toBe(1);
    // ask (the default): December is unfinished, so its occurrence stays open (you're asked), January was made anyway
    const open = await t.db.query<{ k: string }>(`SELECT occurrence_key AS k FROM tasks WHERE routine_id = $1 AND completed_at IS NULL ORDER BY 1`, [routine.id]);
    expect(open.map((o) => o.k)).toEqual(['2026-12-01', '2027-01-01']);
    // finishing December's project finishes its occurrence, in the same step
    const decId = (await t.db.one<{ id: number }>(`SELECT spawned_project_id AS id FROM tasks WHERE routine_id = $1 AND occurrence_key = '2026-12-01'`, [routine.id]))!.id;
    await run({ type: 'project.update', ref: decId, changes: { status: 'done' }, base: {} });
    expect((await t.db.one<{ s: string }>(`SELECT status AS s FROM tasks WHERE routine_id = $1 AND occurrence_key = '2026-12-01'`, [routine.id]))!.s).toBe('done');
  });

  it('overlapping windows: each occurrence has its own project, once, however often the job runs', async () => {
    at('2027-06-01T15:00:00Z');
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Prep', payload: { name: 'Prep for {{date}}', items: [{ key: 'a', title: 'Shop', deadline: { from: 'start', days: 0, months: 0, time: null } }] } } }))[0]!.templates![0]!;
    // every 3 days, each open from 5 days before: windows overlap
    const r = (await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: spec({ startDate: '2027-06-03', freq: 'daily', interval: 3, untimedWindow: 'flex', windowBeforeDays: 5, windowAfterDays: 0 }),
      fields: { title: 'Prep', creates: 'project', templateId: tpl.id, missedPolicy: 'carry_each' } }))[0]!.routines![0]!;
    for (const d of ['2027-06-01T15:00:00Z', '2027-06-02T15:00:00Z', '2027-06-03T15:00:00Z', '2027-06-04T15:00:00Z']) {
      at(d);
      await materializeUser(t.db, userId, clock.now());
      await materializeUser(t.db, userId, clock.now());
    }
    const rows = await t.db.query<{ k: string; n: number }>(
      `SELECT o.occurrence_key AS k, count(p.id)::int AS n FROM tasks o LEFT JOIN projects p ON p.id = o.spawned_project_id WHERE o.routine_id = $1 GROUP BY 1 ORDER BY 1`, [r.id]);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((x) => x.n === 1)).toBe(true);
    const names = await t.db.query<{ name: string }>(`SELECT name FROM projects WHERE template_id = $1 ORDER BY name`, [tpl.id]);
    expect(new Set(names.map((x) => x.name)).size).toBe(names.length);
  });

  it('after completion: the next project comes a set time after the last one is finished, once', async () => {
    at('2027-05-03T15:00:00Z');
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Car service', payload: { name: 'Car service {{date}}', items: [{ key: 'book', title: 'Book the garage' }, { key: 'go', title: 'Drop the car off', dependsOn: ['book'] }] } } }))[0]!.templates![0]!;
    const routine = (await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: spec({ startDate: '2027-05-03', mode: 'after_completion', freq: null, afterInterval: 14, afterUnit: 'day' }),
      fields: { title: 'Car service', creates: 'project', templateId: tpl.id } }))[0]!.routines![0]!;
    await materializeUser(t.db, userId, clock.now());
    await materializeUser(t.db, userId, clock.now());
    let made = await projectsOf(Number(routine.id));
    expect(made.map((m) => m.occ)).toEqual(['n:1']); // after-completion times are numbered
    // nothing more comes while it's unfinished, however long it takes
    at('2027-05-20T15:00:00Z');
    await materializeUser(t.db, userId, clock.now());
    expect((await projectsOf(Number(routine.id))).length).toBe(1);
    // finished on the 20th: the next is two weeks later, made once
    await run({ type: 'project.update', ref: (await t.db.one<{ id: number }>(`SELECT spawned_project_id AS id FROM tasks WHERE routine_id = $1`, [routine.id]))!.id, changes: { status: 'done' }, base: {} });
    at('2027-06-03T15:00:00Z');
    await materializeUser(t.db, userId, clock.now());
    await materializeUser(t.db, userId, clock.now());
    made = await projectsOf(Number(routine.id));
    expect(made.map((m) => `${m.occ} ${m.status}`)).toEqual(['n:1 done', 'n:2 active']);
    const second = (await loadTasks(t.db, userId, 'routine_id = $2 AND occurrence_key = $3', [routine.id, 'n:2']))[0]!;
    expect(second.scheduledDate ?? second.deadlineDate).toBe('2027-06-03');
    const june = await loadTasks(t.db, userId, 'project_id = $2', [second.spawnedProjectId]);
    expect(june.find((x) => x.title === 'Drop the car off')!.dependsOn).toEqual([june.find((x) => x.title === 'Book the garage')!.id]);
  });

  it('expire archives an unfinished month (kept whole, restorable); shift makes nothing new until it’s done; keep-the-latest isn’t offered', async () => {
    at('2027-02-01T15:00:00Z');
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Bills', payload: { name: 'Bills {{month}}', items: [{ key: 'pay', title: 'Pay bills' }] } } }))[0]!.templates![0]!;
    expect(await refused({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: monthly('2027-02-01'), fields: { title: 'x', creates: 'project', templateId: tpl.id, missedPolicy: 'carry_one' } })).toMatch(/not keep only the latest/);
    expect(await refused({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: monthly('2027-02-01'), fields: { title: 'x', creates: 'project' } })).toMatch(/Choose the template/);
    const exp = (await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: monthly('2027-02-01'), fields: { title: 'Bills (expire)', creates: 'project', templateId: tpl.id, missedPolicy: 'expire' } }))[0]!.routines![0]!;
    const shift = (await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: monthly('2027-02-01'), fields: { title: 'Bills (shift)', creates: 'project', templateId: tpl.id, missedPolicy: 'shift' } }))[0]!.routines![0]!;
    await materializeUser(t.db, userId, clock.now());
    at('2027-03-01T15:00:00Z');
    await materializeUser(t.db, userId, clock.now());
    const e = await projectsOf(Number(exp.id));
    expect(e.map((m) => `${m.name} ${m.archived ? 'archived' : 'open'}`)).toEqual(['Bills February archived', 'Bills March open']);
    expect(await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE title = 'Pay bills' AND status = 'open' AND project_id IN (SELECT spawned_project_id FROM tasks WHERE routine_id = $1)`, [exp.id])).toEqual({ n: 2 });
    const s = await projectsOf(Number(shift.id));
    expect(s.map((m) => m.name)).toEqual(['Bills February']);
  });
});

describe('the ask policy', () => {
  it('an occurrence whose time ended undone is asked about, nothing more; keeping it answers, and the next one still comes', async () => {
    at('2027-04-05T13:00:00Z'); // a Monday, 9:00 in New York
    const [r] = await run({ type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), rule: spec({ startDate: '2027-04-05', freq: 'daily' }), fields: { title: 'Water the seedlings', missedPolicy: 'ask', preset: 'chore' } });
    const routine = r!.routines![0]!;
    await materializeUser(t.db, userId, clock.now());
    at('2027-04-06T13:00:00Z');
    await materializeUser(t.db, userId, clock.now());
    const occ = await loadTasks(t.db, userId, 'routine_id = $2', [routine.id]);
    const monday = occ.find((x) => x.occurrenceKey === '2027-04-05')!;
    expect(monday.status).toBe('open'); // not missed, not moved: you're asked
    const [fresh1] = await loadRoutinesNow(routine.id);
    expect(questions([fresh1!], occ, clock.now()).map((q) => q.task.occurrenceKey)).toEqual(['2027-04-05']);
    await run({ type: 'occurrence.act', occurrence: { routineRef: routine.id, key: '2027-04-05' }, action: 'keep', changes: { scheduledDate: '2027-04-06' } });
    const after = await loadTasks(t.db, userId, 'routine_id = $2', [routine.id]);
    expect(after.find((x) => x.occurrenceKey === '2027-04-05')).toMatchObject({ status: 'open', scheduledDate: '2027-04-06' });
    expect(questions([fresh1!], after, clock.now())).toEqual([]);
    expect(after.some((x) => x.occurrenceKey === '2027-04-06')).toBe(true);
  });

  it('carry each forward with a limit: past it, the oldest is asked about (pure)', () => {
    const r = routineFixture({ id: 3, missedPolicy: 'carry_each', carryCap: 2, title: 'Pay the invoices' });
    const occ = (k: string) => mk({ title: 'Pay', kind: 'occurrence', routineId: 3, occurrenceKey: k, windowStart: `${k}T09:00:00Z`, windowEnd: `${k}T23:00:00Z` });
    const list = [occ('2027-04-01'), occ('2027-04-02'), occ('2027-04-03')];
    expect(questions([r], list, new Date('2027-04-04T12:00:00Z')).map((q) => `${q.why} ${q.task.occurrenceKey} ${q.open}`)).toEqual(['cap 2027-04-01 3']);
  });
});

// ── offline: the device's guess is what the server makes ─────────────────

describe('offline, the device makes what the server makes', () => {
  it('fields, a template made and used offline with changes, a Board move of several cards, a saved view: the same rows, matched by key, no duplicates', async () => {
    const { project, emptyData, find: findIn } = await import('../client/src/store/local');
    const AT = '2026-12-01T15:00:00.000Z';
    const f = randomUUID(), tk = randomUUID(), pk = randomUUID(), vk = randomUUID();
    const payload = {
      name: 'Trip to {{destination}}', deadline: { from: 'start' as const, months: 0, days: 9, time: null }, variables: [{ name: 'destination', label: 'Where', default: 'Lisbon' }],
      sections: [{ key: 'before', name: 'Before' }], fieldIds: [`k:${f}`],
      items: [
        { key: 'pass', sectionKey: 'before', title: 'Check passport', deadline: { from: 'start', months: 0, days: 2, time: null }, fields: { [`k:${f}`]: 'yes' } },
        { key: 'pack', title: 'Pack', deadline: { from: 'deadline', months: 0, days: -1, time: null }, dependsOn: ['pass'], checklist: ['Chargers', 'Adapters'] },
        { key: 'socks', parentKey: 'pack', title: 'Socks' },
        { key: 'snacks', title: 'Snacks', optional: true },
      ],
    };
    const ops = [
      { id: randomUUID(), at: AT, type: 'field.create' as const, key: f, fields: { name: 'Booked', type: 'text' as const } },
      { id: randomUUID(), at: AT, type: 'template.create' as const, key: tk, fields: { name: 'A trip', payload: payload as never } },
      { id: randomUUID(), at: AT, type: 'template.instantiate' as const, key: pk, templateRef: `k:${tk}` as const, version: 1, input: { start: '2027-05-03', variables: { destination: 'Porto' }, overrides: { snacks: { exclude: true }, pass: { title: 'Renew passport' } } } },
    ];
    const local1 = project(emptyData(), ops.map((op) => ({ op, at: AT })));
    const made = [...local1.tasks.values()];
    const k = (title: string) => made.find((x) => x.title === title)!.key!;
    const more = [
      { id: randomUUID(), at: AT, type: 'task.updateEach' as const, items: [
        { ref: `k:${k('Renew passport')}` as const, changes: { sectionId: null, rank: 'y1' }, base: {} },
        { ref: `k:${k('Pack')}` as const, changes: { sectionId: `k:${[...local1.projects.values()][0]!.sections[0]!.key}` as const, rank: 'y2' }, base: {} },
      ] },
      { id: randomUUID(), at: AT, type: 'view.create' as const, key: vk, fields: { name: 'Trip board', layout: 'board' as const, projectId: `k:${pk}` as const, groupBy: 'section' as const, sort: 'manual' as const } },
    ];
    const all = [...ops, ...more];
    const local = project(emptyData(), all.map((op) => ({ op, at: AT })));
    const results = await runOps(t.db, userId, all, { now: () => new Date(AT) });
    expect(results.every((r) => r.ok), JSON.stringify(results.find((r) => !r.ok))).toBe(true);
    await runOps(t.db, userId, [{ ...ops[2]!, id: randomUUID() }], { now: () => new Date(AT) }); // sent again: nothing new
    const serverProject = (await loadProjects(t.db, userId, 'client_key = $2', [pk]))[0]!;
    const serverTasks = await loadTasks(t.db, userId, 'project_id = $2', [serverProject.id]);
    const localProject = findIn(local, local.projects, `k:${pk}`)!;
    const localTasks = [...local.tasks.values()].filter((x) => String(x.projectId) === `k:${pk}`);
    const sectionName = (sections: { id: unknown; key: string | null; name: string }[], ref: unknown) => sections.find((x) => String(x.id) === String(ref) || `k:${x.key}` === String(ref))?.name ?? null;
    const shape = (tasks: Task[], sections: { id: unknown; key: string | null; name: string }[]) => {
      const byId = new Map(tasks.map((x) => [String(x.id), x.key]));
      return tasks.map((x) => ({
        key: x.key, title: x.title, deadline: x.deadlineDate, section: sectionName(sections, x.sectionId), parent: x.parentId == null ? null : byId.get(String(x.parentId)) ?? String(x.parentId).slice(2),
        dependsOn: x.dependsOn.map((d) => byId.get(String(d)) ?? String(d).slice(2)), checklist: x.checklist.map((c) => [c.key, c.text]), values: Object.values(x.fields), rank: x.rank,
      })).sort((p, q) => p.key!.localeCompare(q.key!));
    };
    expect(shape(localTasks, localProject.sections)).toEqual(shape(serverTasks, serverProject.sections));
    expect([localProject.name, localProject.deadlineDate, localProject.sections.map((x) => [x.key, x.name])]).toEqual([serverProject.name, serverProject.deadlineDate, serverProject.sections.map((x) => [x.key, x.name])]);
    expect(serverProject.name).toBe('Trip to Porto');
    expect(serverTasks.map((x) => x.title).sort()).toEqual(['Pack', 'Renew passport', 'Socks']);
  });
});

// ── concurrency: two devices on one Board ─────────────────────────────────

describe('two devices on one Board', () => {
  it('different cards moved at once both land; the same card moved to two places comes back as a conflict, never overwritten', async () => {
    const p = await project('Kitchen refit');
    await run({ type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'Doing' } }, { type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'Done' } });
    const [doing, donesec] = (await loadProjects(t.db, userId, 'id = $2', [p.id]))[0]!.sections;
    const a = await task('Tiles', { projectId: p.id }), b = await task('Taps', { projectId: p.id });
    // two devices, each with what it saw: A moves Tiles, B moves Taps, at the same time
    const [ra, rb] = await Promise.all([
      runOps(t.db, userId, [{ id: randomUUID(), type: 'task.update', ref: a.id, changes: { sectionId: doing!.id }, base: { sectionId: null } }], { now: clock.now }),
      runOps(t.db, userId, [{ id: randomUUID(), type: 'task.update', ref: b.id, changes: { sectionId: donesec!.id }, base: { sectionId: null } }], { now: clock.now }),
    ]);
    expect([ra![0]!.ok, rb![0]!.ok]).toEqual([true, true]);
    expect([(await fresh(a.id)).sectionId, (await fresh(b.id)).sectionId]).toEqual([doing!.id, donesec!.id]);
    // both move Tiles (each from where it saw it): the second is a conflict
    await run({ type: 'task.update', ref: a.id, changes: { sectionId: donesec!.id }, base: { sectionId: doing!.id } });
    const [late] = await run({ type: 'task.update', ref: a.id, changes: { sectionId: null }, base: { sectionId: doing!.id } });
    expect(late!.conflicts?.[0]).toMatchObject({ field: 'sectionId', theirs: donesec!.id });
    expect((await fresh(a.id)).sectionId).toBe(donesec!.id);
  });

  it('a dependency loop is refused, in a project made from a template too', async () => {
    const tpl = (await run({ type: 'template.create', key: randomUUID(), fields: { name: 'Chain', payload: { name: 'Chain', items: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B', dependsOn: ['a'] }] } } }))[0]!.templates![0]!;
    const [m] = await run({ type: 'template.instantiate', key: randomUUID(), templateRef: tpl.id, version: 1, input: { start: '2027-01-04', variables: {}, overrides: {} } });
    const ts = m!.tasks!;
    const A = ts.find((x) => x.title === 'A')!, B = ts.find((x) => x.title === 'B')!;
    expect(await refused({ type: 'dependency.add', taskRef: A.id, dependsOnRef: B.id })).toMatch(/loop/);
  });
});

// ── the weekly review ─────────────────────────────────────────────────────

describe('the weekly review’s content (pure)', () => {
  it('a realistic week: what got done, what slipped, what’s due, routines and goals; empty steps skipped', () => {
    const today = '2026-12-06'; // a Sunday; the week starts Monday 11/30
    const c = { today, zone: 'America/New_York', rollover: '04:00', weekStart: 1, selfId: 100 };
    const studio = proj({ id: 7, name: 'Studio', deadlineDate: '2026-12-10', updatedAt: '2026-12-05T12:00:00Z' });
    const tasks = [
      mk({ title: 'Paid rent', status: 'done', completedAt: '2026-12-01T15:00:00Z', projectId: null }),
      mk({ title: 'Done long ago', status: 'done', completedAt: '2026-11-20T15:00:00Z', projectId: null }),
      mk({ title: 'Insurance claim', deadlineDate: '2026-12-03', projectId: null }),
      mk({ title: 'Call the bank', scheduledDate: '2026-12-02', projectId: null }),
      mk({ title: 'Order panels', projectId: 7, deadlineDate: '2026-12-09' }),
      mk({ title: 'Lena owes the quote', projectId: null, people: [{ personId: 4, role: 'waiting_on' }], waitingSince: '2026-11-15T12:00:00Z', expectedBy: '2026-12-20' }),
      mk({ title: 'Promised Mom the photos', projectId: null, people: [{ personId: 5, role: 'promised_to' }], deadlineDate: '2026-12-08' }),
      mk({ title: 'An idea', status: 'inbox', projectId: null }),
      mk({ title: 'Gym', kind: 'occurrence', routineId: 30, occurrenceKey: 'g:2026-11-30', projectId: null, target: 4, progress: 3, measure: 'count', unit: 'sessions' }),
      mk({ title: 'Texts', kind: 'occurrence', routineId: 31, occurrenceKey: '2026-12-04T10:00', scheduledDate: '2026-12-04', projectId: null, status: 'done', completedAt: '2026-12-04T15:10:00Z' }),
      mk({ title: 'Texts', kind: 'occurrence', routineId: 31, occurrenceKey: '2026-12-05T10:00', scheduledDate: '2026-12-05', projectId: null, status: 'missed', completedAt: '2026-12-05T18:00:00Z' }),
    ];
    const routines = [routineFixture({ id: 30, title: 'Gym' }), routineFixture({ id: 31, title: 'Texts' }), routineFixture({ id: 32, title: 'Quiet one' })];
    const w = weeklyReview({ tasks, projects: [studio], areas: [], routines }, c);
    expect(w.period).toBe('2026-11-30');
    expect(w.done.map((t) => t.title)).toEqual(['Paid rent']);
    expect(w.overdue.map((t) => t.title)).toEqual(['Insurance claim']);
    expect(w.carried.map((t) => t.title)).toEqual(['Call the bank']);
    expect(w.deadlines.map((t) => t.title)).toEqual(['Promised Mom the photos', 'Order panels']);
    expect(w.inbox.map((t) => t.title)).toEqual(['An idea']);
    expect(w.waiting.long.map((t) => t.title)).toEqual(['Lena owes the quote']);
    expect(w.promises.map((x) => x.task.title)).toEqual(['Promised Mom the photos']);
    expect(w.projects.map((p) => `${p.project.name}: ${p.flags.map((f) => f.rule).join(',')}`)).toEqual(['Studio: at_risk']);
    expect(w.routines.map((r) => `${r.routine.title} ${r.done}/${r.missed} ${r.goal ? `${r.goal.progress} of ${r.goal.target}` : ''}`.trim())).toEqual(['Gym 0/0 3 of 4', 'Texts 1/1']);
    expect(STEPS.filter((s) => hasContent(w, s))).toEqual(['summary', 'done', 'inbox', 'overdue', 'deadlines', 'projects', 'waiting', 'promises', 'routines', 'priorities', 'mind']);
    expect(hasContent(w, 'suggestions', 0, 0, 2)).toBe(true);
  });
});

describe('the weekly review', () => {
  it('keeps your place, so another device resumes at the same step; picks are kept; done is recorded', async () => {
    const a1 = await task('Book the movers');
    await run({ type: 'review.save', kind: 'weekly', period: '2026-11-30', step: 'overdue', progress: { seen: ['done', 'overdue'] } });
    await run({ type: 'review.save', kind: 'weekly', period: '2026-11-30', step: 'next', progress: { priorities: [a1.id] } });
    const other = await call(t.app, { url: '/api/sync', cookie });
    const r = (other.json.reviews as { periodStart: string; step: string; progress: { seen: string[]; priorities: number[] }; completedAt: string | null }[]).find((x) => x.periodStart === '2026-11-30')!;
    expect(r).toMatchObject({ step: 'next', progress: { seen: ['done', 'overdue'], priorities: [a1.id] }, completedAt: null });
    await run({ type: 'review.save', kind: 'weekly', period: '2026-11-30', completed: true });
    const done = (await call(t.app, { url: '/api/sync', cookie })).json.reviews as { periodStart: string; completedAt: string | null; step: string }[];
    expect(done.find((x) => x.periodStart === '2026-11-30')).toMatchObject({ step: 'next' });
    expect(done.find((x) => x.periodStart === '2026-11-30')!.completedAt).not.toBeNull();
  });
});

// ── attachments ───────────────────────────────────────────────────────────

describe('attachments', () => {
  const upload = (q: string, body: Buffer, type = 'application/pdf', c = cookie) => t.app.inject({
    method: 'POST', url: `/api/attachments?${q}`, payload: body,
    headers: { 'content-type': 'application/octet-stream', 'x-file-type': type, 'x-ash-tasks': '1', ...(c ? { cookie: `ash_tasks_session=${c}` } : {}) },
  });

  it('an attachment or a section changed since the last sync brings its task or project down, and nothing else', async () => {
    const a = await task('Frame the print'), b = await task('Hang the shelf');
    const p = await project('Hallway');
    const [sec] = await run({ type: 'section.create', projectRef: p.id, key: randomUUID(), fields: { name: 'Walls' } });
    const other = await project('Garden');
    // everything so far is older than the sync's overlap (with the touch trigger set aside, as a restore does)
    const age = (sql: string, params: unknown[] = []) => t.db.tx(async (x) => { await x.query(`SELECT set_config('ash.restoring', 'on', true)`); await x.query(sql, params); });
    for (const table of ['tasks', 'projects', 'attachments']) await age(`UPDATE ${table} SET updated_at = now() - interval '10 minutes' WHERE user_id = 1`);
    await age(`UPDATE project_sections SET updated_at = now() - interval '10 minutes'`);
    const full = await call(t.app, { url: '/api/sync', cookie });
    const since = `/api/sync?since=${encodeURIComponent(String(full.json.cursor))}&epoch=${String(full.json.epoch)}`;
    expect(((await call(t.app, { url: since, cookie })).json.tasks as Task[]).map((x) => x.title)).not.toContain('Frame the print');

    expect((await upload(`task=${a.id}&name=print.pdf&key=${randomUUID()}`, Buffer.from('%PDF-1.4 print'))).statusCode).toBe(200);
    await age(`UPDATE tasks SET updated_at = now() - interval '10 minutes' WHERE id = $1`, [a.id]);
    const sectionId = (sec!.projects![0]!.sections ?? []).find((x) => x.name === 'Walls')!.id;
    await run({ type: 'section.update', projectRef: p.id, ref: sectionId, changes: { name: 'Walls and doors' } });
    await age(`UPDATE projects SET updated_at = now() - interval '10 minutes' WHERE id = $1`, [p.id]);

    const inc = (await call(t.app, { url: since, cookie })).json;
    const titles = (inc.tasks as Task[]).map((x) => x.title);
    expect(titles).toContain('Frame the print');
    expect(titles).not.toContain(b.title);
    expect((inc.tasks as Task[]).find((x) => x.title === 'Frame the print')!.attachments.map((x) => x.name)).toEqual(['print.pdf']);
    const names = (inc.projects as Project[]).map((x) => x.name);
    expect(names).toContain('Hallway');
    expect(names).not.toContain(other.name);
  });

  it('upload to a task, open it signed in only, as a download under a sandbox; the same file twice is stored once', async () => {
    const lease = await task('Sign the lease');
    const pdf = Buffer.from('%PDF-1.4 the lease');
    const res = await upload(`task=${lease.id}&name=${encodeURIComponent('../Lease (final).pdf')}&key=${randomUUID()}`, pdf);
    expect(res.statusCode).toBe(200);
    const att = (res.json().tasks as Task[])[0]!.attachments[0]!;
    expect(att).toMatchObject({ name: 'Lease (final).pdf', mime: 'application/pdf', size: pdf.length });
    const got = await t.app.inject({ method: 'GET', url: `/api/attachments/${att.id}`, headers: { cookie: `ash_tasks_session=${cookie}` } });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(pdf)).toBe(true);
    expect(got.headers['content-type']).toBe('application/octet-stream');
    expect(got.headers['content-disposition']).toMatch(/^attachment; filename="Lease \(final\).pdf"/);
    expect(got.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
    expect(got.headers['cache-control']).toBe('private, no-store');
    // no session: nothing (there are no public links)
    expect((await t.app.inject({ method: 'GET', url: `/api/attachments/${att.id}` })).statusCode).toBe(401);
    // an image may be shown inline; HTML never is
    const html = await upload(`task=${lease.id}&name=page.html&key=${randomUUID()}`, Buffer.from('<script>alert(1)</script>'), 'text/html');
    const htmlAtt = (html.json().tasks as Task[])[0]!.attachments.find((a) => a.name === 'page.html')!;
    const asked = await t.app.inject({ method: 'GET', url: `/api/attachments/${htmlAtt.id}?inline=1`, headers: { cookie: `ash_tasks_session=${cookie}` } });
    expect(asked.headers['content-type']).toBe('application/octet-stream');
    expect(asked.headers['content-disposition']).toMatch(/^attachment/);
    // the same content again is stored once
    await upload(`task=${lease.id}&name=copy.pdf&key=${randomUUID()}`, pdf);
    expect(await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM blobs WHERE user_id = $1 AND size_bytes = $2`, [userId, pdf.length])).toEqual({ n: 1 });
  });

  it('too large, empty, or not yours is refused; deleting is undoable', async () => {
    const tk = await task('Insurance');
    expect((await upload(`task=${tk.id}&name=empty.txt&key=${randomUUID()}`, Buffer.alloc(0))).statusCode).toBe(400);
    expect((await upload(`task=999999&name=a.txt&key=${randomUUID()}`, Buffer.from('x'))).statusCode).toBe(404);
    const big = await upload(`task=${tk.id}&name=big.bin&key=${randomUUID()}`, Buffer.alloc(25 * 1024 * 1024 + 1));
    expect([413]).toContain(big.statusCode);
    const res = await upload(`task=${tk.id}&name=policy.pdf&key=${randomUUID()}`, Buffer.from('policy'));
    const att = (res.json().tasks as Task[])[0]!.attachments[0]!;
    const [del] = await run({ type: 'attachment.delete', ref: att.id });
    expect(del!.tasks![0]!.attachments).toEqual([]);
    expect((await t.app.inject({ method: 'GET', url: `/api/attachments/${att.id}`, headers: { cookie: `ash_tasks_session=${cookie}` } })).statusCode).toBe(404);
    const [back] = await undo(del!);
    expect(back!.tasks![0]!.attachments.map((a) => a.name)).toEqual(['policy.pdf']);
  });

  it('a backup carries the rows; the content outlives it; files go off-site once, encrypted, and come back after a restore elsewhere', async () => {
    const { createSnapshot } = await import('../server/backup/snapshot');
    const { collectBlobs, copyBlobsOffsite, fetchMissingBlobs } = await import('../server/backup/blobs');
    const tk = await task('Floor plan');
    const plan = Buffer.from('floor plan bytes');
    const res = await upload(`task=${tk.id}&name=plan.png&key=${randomUUID()}`, plan, 'image/png');
    const att = (res.json().tasks as Task[])[0]!.attachments[0]!;
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    // deleted and purged after the snapshot: the content is still kept, since that snapshot names it
    await t.db.query(`DELETE FROM attachments WHERE id = $1`, [att.id]);
    await t.db.query(`UPDATE blobs SET created_at = now() - interval '2 days' WHERE user_id = $1`, [userId]);
    await collectBlobs(t.db);
    expect(await t.db.one(`SELECT 1 AS ok FROM blobs WHERE user_id = $1 AND size_bytes = $2`, [userId, plan.length])).toEqual({ ok: 1 });
    // off-site: each file once, encrypted, under a name that doesn't give its hash away
    const store = new Map<string, Buffer>();
    const fake = (async (url: string, init: RequestInit) => {
      const k = new URL(url).pathname;
      if (init.method === 'PUT') { store.set(k, Buffer.from(init.body as Uint8Array)); return new Response('', { status: 200 }); }
      const b = store.get(k);
      return b ? new Response(new Uint8Array(b), { status: 200 }) : new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const config = { ...t.config, offsite: { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'b', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'ash', retentionDays: 90, cleanup: 'on' as const } };
    const uploaded = await copyBlobsOffsite(t.db, config, clock.now(), fake);
    expect(uploaded).toBeGreaterThan(0);
    expect(await copyBlobsOffsite(t.db, config, clock.now(), fake)).toBe(0);
    const sha = (await t.db.one<{ s: string }>(`SELECT sha256 AS s FROM blobs WHERE user_id = $1 AND size_bytes = $2`, [userId, plan.length]))!.s;
    expect([...store.keys()].some((k) => k.includes(sha))).toBe(false);
    expect([...store.values()].every((b) => b.subarray(0, 4).toString() === 'ATB1' && !b.includes(plan))).toBe(true);
    // a restore into a database without the content: it's fetched back
    await t.db.query(`INSERT INTO attachments (user_id, client_key, task_id, filename, mime, size_bytes, sha256) VALUES ($1, $2, $3, 'plan.png', 'image/png', $4, $5)`, [userId, randomUUID(), tk.id, plan.length, sha]);
    await t.db.query(`DELETE FROM blobs WHERE user_id = $1 AND sha256 = $2`, [userId, sha]);
    expect(await fetchMissingBlobs(t.db, config, clock.now(), fake)).toEqual({ fetched: 1, missing: 0 });
    expect(Buffer.from((await t.db.one<{ b: Buffer }>(`SELECT bytes AS b FROM blobs WHERE user_id = $1 AND sha256 = $2`, [userId, sha]))!.b).equals(plan)).toBe(true);
  });
});

// ── commitments, people, thresholds, views ────────────────────────────────

describe('everything kept and cancelled, from the server', () => {
  it('a page at a time, newest first, by words, person, side and kept or cancelled', async () => {
    const dana = (await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Dana' } }))[0]!.people![0]!;
    const lee = (await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Lee' } }))[0]!.people![0]!;
    for (let i = 0; i < 65; i++) {
      at(`2026-10-${String(1 + Math.floor(i / 50)).padStart(2, '0')}T${String(10 + (i % 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`);
      const tk = await task(`Promise ${i} to Dana`, { people: [{ personId: dana.id, role: 'promised_to' }] });
      await run({ type: 'task.update', ref: tk.id, changes: { status: i % 5 === 0 ? 'canceled' : 'done' }, base: {} });
    }
    const owed = await task('Lee owes me the drill', { people: [{ personId: lee.id, role: 'waiting_on' }] });
    await run({ type: 'task.update', ref: owed.id, changes: { status: 'done' }, base: {} });
    at('2026-12-01T15:00:00Z');
    const page1 = await call(t.app, { url: '/api/commitments/history', cookie });
    expect((page1.json.tasks as Task[]).length).toBe(60);
    const page2 = await call(t.app, { url: `/api/commitments/history?before=${encodeURIComponent(String(page1.json.next))}`, cookie });
    expect((page2.json.tasks as Task[]).length).toBeGreaterThanOrEqual(6);
    expect(page2.json.next).toBeNull();
    const all = [...(page1.json.tasks as Task[]), ...(page2.json.tasks as Task[])];
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length);
    const byWord = await call(t.app, { url: '/api/commitments/history?q=drill', cookie });
    expect((byWord.json.tasks as Task[]).map((x) => x.title)).toEqual(['Lee owes me the drill']);
    const theirs = await call(t.app, { url: `/api/commitments/history?side=theirs&person=${lee.id}`, cookie });
    expect((theirs.json.tasks as Task[]).map((x) => x.title)).toEqual(['Lee owes me the drill']);
    const cancelled = await call(t.app, { url: `/api/commitments/history?state=cancelled&person=${dana.id}`, cookie });
    expect((cancelled.json.tasks as Task[]).length).toBe(13);
  });
});

describe('contact details, thresholds and board views', () => {
  it('a person’s phones, emails and links are checked and undoable', async () => {
    const p = (await run({ type: 'person.create', key: randomUUID(), fields: { name: 'Mr. Ortiz', contacts: [{ kind: 'phone', value: '+1 (555) 010-0100', label: 'Mobile' }] } }))[0]!.people![0]!;
    expect(p.contacts).toEqual([{ kind: 'phone', value: '+1 (555) 010-0100', label: 'Mobile' }]);
    expect(await refused({ type: 'person.update', ref: p.id, changes: { contacts: [{ kind: 'email', value: 'not an email', label: '' }] }, base: {} })).toMatch(/email address/);
    expect(await refused({ type: 'person.update', ref: p.id, changes: { contacts: [{ kind: 'link', value: 'javascript:alert(1)', label: '' }] }, base: {} })).toMatch(/web link/);
    const [u] = await run({ type: 'person.update', ref: p.id, changes: { contacts: [...p.contacts, { kind: 'email', value: 'ortiz@example.com', label: 'Work' }] }, base: {} });
    expect(u!.people![0]!.contacts).toHaveLength(2);
    const [back] = await undo(u!);
    expect(back!.people![0]!.contacts).toHaveLength(1);
  });

  it('a drafted follow-up opens in their app, their preferred way first; nothing is sent (pure)', () => {
    const t = mk({ title: 'Book the van', people: [{ personId: 3, role: 'waiting_on' }] });
    const draft = draftMessage(t, 'Sam Ortiz', 'Fri');
    expect(draft).toBe('Hi Sam, just checking in on “Book the van” (we said Fri). Any news?');
    // a title that names them, or asks them, reads as a question to them
    const owes = (title: string) => mk({ title, people: [{ personId: 3, role: 'waiting_on' }] });
    expect(draftMessage(owes('Sam to send the mic stand'), 'Sam Ortiz', 'yesterday')).toBe('Hi Sam, just checking in: are you still able to send the mic stand (we said yesterday)? Let me know if you need anything from me.');
    expect(draftMessage(owes('Ask Sam to book the van'), 'Sam Ortiz')).toBe('Hi Sam, just checking in: are you still able to book the van? Let me know if you need anything from me.');
    expect(draftMessage(owes('Kenji owes me $40 for the movers'), 'Kenji', 'Fri')).toBe('Hi Kenji, just checking in about $40 for the movers (we said Fri). Any news?');
    expect(draftMessage(mk({ title: 'Paint the fence', people: [{ personId: 3, role: 'responsible' }] }), 'Rafa')).toBe('Hi Rafa, how’s “Paint the fence” going? Let me know if you need anything from me.');
    const sam = { contacts: [{ kind: 'phone' as const, value: '+1 (555) 010-0100', label: 'Mobile' }, { kind: 'email' as const, value: 'sam@example.com', label: '' }], preferredChannel: 'whatsapp' as const };
    const links = appLinks(sam, 'See you & thanks?');
    expect(links.map((l) => l.kind)).toEqual(['whatsapp', 'text', 'email', 'call']);
    expect(links[0]!.href).toBe('https://wa.me/15550100100?text=See%20you%20%26%20thanks%3F');
    expect(links.find((l) => l.kind === 'text')!.href).toBe('sms:+15550100100?&body=See%20you%20%26%20thanks%3F');
    expect(links.find((l) => l.kind === 'email')!.href).toMatch(/^mailto:sam%40example\.com\?subject=Following%20up&body=/);
    expect(appLinks({ contacts: [], preferredChannel: null }, 'x')).toEqual([]);
  });

  it('health: your thresholds, a project’s own, and a rule switched off (pure)', () => {
    const quiet = mk({ title: 'Sand the floor', updatedAt: '2026-11-20T12:00:00Z', createdAt: '2026-11-20T12:00:00Z' });
    const c = { today: '2026-12-01', zone: 'America/New_York', rollover: '04:00', selfId: 100 };
    const p0 = proj({ updatedAt: '2026-11-20T12:00:00Z' });
    expect(healthOf(p0, null)).toEqual({ ...DEFAULT_HEALTH, off: [] });
    expect(projectFlags(p0, [quiet], c).map((f) => f.rule)).toEqual([]); // 11 quiet days: fine at 14
    expect(projectFlags(p0, [quiet], { ...c, health: { ...DEFAULT_HEALTH, stallDays: 10 } }).map((f) => f.rule)).toEqual(['stalled']);
    expect(projectFlags(proj({ updatedAt: '2026-11-20T12:00:00Z', health: { stallDays: 30 } }), [quiet], { ...c, health: { ...DEFAULT_HEALTH, stallDays: 10 } }).map((f) => f.rule)).toEqual([]);
    expect(projectFlags(proj({ updatedAt: '2026-11-20T12:00:00Z', health: { off: ['stalled'] } }), [quiet], { ...c, health: { ...DEFAULT_HEALTH, stallDays: 1 } }).map((f) => f.rule)).toEqual([]);
  });

  it('a board saved on a project, grouped by a field made offline (its reference becomes the field’s id)', async () => {
    const p = await project('Kitchen');
    const fkey = randomUUID();
    const [, v] = await run(
      { type: 'field.create', key: fkey, fields: { name: 'Trade', type: 'select', options: { choices: [{ id: 'pl', label: 'Plumber', color: null }] } } },
      { type: 'view.create', key: randomUUID(), fields: { name: 'By trade', layout: 'board', projectId: p.id, groupBy: `field:k:${fkey}`, sort: 'manual', options: { cardFields: [`k:${fkey}`], zoom: 'week' } } },
    );
    const view = v!.views![0]!;
    const fieldId = (await t.db.one<{ id: number }>(`SELECT id FROM custom_fields WHERE client_key = $1`, [fkey]))!.id;
    expect(view).toMatchObject({ layout: 'board', projectId: p.id, groupBy: `field:${fieldId}`, sort: 'manual', pinned: false, options: { cardFields: [fieldId], zoom: 'week' } });
  });
});

// ── the Board and the Timeline (pure) ─────────────────────────────────────

describe('the Board (pure)', () => {
  const room = { id: 8, key: null, name: 'Room', type: 'select' as const, options: { choices: [{ id: 'k', label: 'Kitchen', color: null }, { id: 'b', label: 'Bath', color: null }] }, rank: 'm', deletedAt: null, updatedAt: '' };
  const tags = { id: 9, key: null, name: 'Trades', type: 'multi_select' as const, options: { choices: [{ id: 'pl', label: 'Plumber', color: null }, { id: 'el', label: 'Electrician', color: null }] }, rank: 'm', deletedAt: null, updatedAt: '' };
  const c = { fields: [room, tags], selfId: 100 };
  it('a move between columns is a change to the task itself', () => {
    const t = mk({ title: 'Tap', status: 'waiting', people: [{ personId: 5, role: 'responsible' }, { personId: 6, role: 'requester' }], fields: { 9: ['pl'] } });
    expect(changesForMove(t, 'section', '3', '4', c)).toEqual({ sectionId: 4 });
    expect(changesForMove(t, 'section', '3', '~', c)).toEqual({ sectionId: null });
    expect(changesForMove(t, 'status', 'waiting', 'doing', c)).toEqual({ status: 'in_progress' });
    expect(changesForMove(t, 'status', 'waiting', 'todo', c)).toEqual({ status: 'open' });
    expect(changesForMove(t, 'priority', '2', '0', c)).toEqual({ priority: 'urgent' });
    // handed to someone else: the delegate changes, the person who asked stays
    expect(changesForMove(t, 'person', '5', '7', c)).toEqual({ people: [{ personId: 6, role: 'requester' }, { personId: 7, role: 'responsible' }] });
    expect(changesForMove(t, 'person', '5', '~', c)).toEqual({ people: [{ personId: 6, role: 'requester' }] });
    expect(changesForMove(t, 'field:8', '~', 'k', c)).toEqual({ fields: { 8: 'k' } });
    // one of several choices: from that column's choice to this one's, the rest kept
    expect(changesForMove({ ...t, fields: { 9: ['pl', 'el'] } }, 'field:9', 'pl', 'el', c)).toEqual({ fields: { 9: ['el'] } });
    expect(changesForMove(t, 'field:9', 'pl', '~', c)).toEqual({ fields: { 9: null } });
  });
  it('a card’s place in a column is a rank between its new neighbours', () => {
    const col = [mk({ title: 'a', rank: 'b' }), mk({ title: 'b', rank: 'd' })];
    expect(rankAt(col, 0) < 'b').toBe(true);
    const mid = rankAt(col, 1);
    expect(mid > 'b' && mid < 'd').toBe(true);
    expect(rankAt(col, 2) > 'd').toBe(true);
    expect(fixedColumns('field:8', { fields: [room], sections: [] }).map((x) => x.label)).toEqual(['Kitchen', 'Bath', 'No Room']);
  });
  it('the List moves rows with the Board’s rules, so an order made in one is the order in the other (R28)', () => {
    const a = mk({ title: 'Book movers', sectionId: 3, rank: 'b' }), b = mk({ title: 'Pack books', sectionId: 3, rank: 'd' }), c2 = mk({ title: 'Label boxes', sectionId: 3, rank: 'f' });
    const x = mk({ title: 'Change address', sectionId: 4, rank: 'c' });
    // the List shows no section first; the Board shows it last: the same groups either way
    const list = [{ key: '~', label: 'No section', cards: [] }, { key: '3', label: 'Before', cards: [a, b, c2] }, { key: '4', label: 'Moving day', cards: [x] }];
    const board = [list[1]!, list[2]!, list[0]!];
    // Label boxes to the top of its own section: only its rank changes
    const up = planMove(list, [c2], '3', '3', 0, 'section', c)!;
    expect(up.items[0]!.changes).toEqual({ rank: expect.any(String) });
    expect(up.items[0]!.changes.rank! < 'b').toBe(true);
    expect(planMove(board, [c2], '3', '3', 0, 'section', c)).toEqual(up);
    // Change address between Book movers and Pack books, from another section
    const across = planMove(list, [x], '4', '3', 1, 'section', c)!;
    expect(across).toMatchObject({ at: 1, size: 4, label: 'Before', items: [{ changes: { sectionId: 3 } }] });
    expect(across.items[0]!.changes.rank! > 'b' && across.items[0]!.changes.rank! < 'd').toBe(true);
    // two selected rows keep their order, together
    const both = planMove(list, [a, b], '3', '4', 1, 'section', c)!;
    expect(both.items.map((i) => i.changes.sectionId)).toEqual([4, 4]);
    expect(both.items[0]!.changes.rank! > 'c' && both.items[0]!.changes.rank! < both.items[1]!.changes.rank!).toBe(true);
    expect(planMove(list, [a], '3', 'nowhere', 0, 'section', c)).toBeNull();
  });
});

describe('the Timeline (pure)', () => {
  const today = '2026-12-01';
  it('places only the dates a task has; a task with none is left off', () => {
    expect(place(mk({ title: 'Paint', startDate: '2026-12-03', endDate: '2026-12-05' }))).toMatchObject({ bar: { from: '2026-12-03', to: '2026-12-05' }, dot: null, flag: null });
    expect(place(mk({ title: 'Call', scheduledDate: '2026-12-02', deadlineDate: '2026-12-04' }))).toMatchObject({ bar: null, dot: '2026-12-02', flag: '2026-12-04' });
    expect(place(mk({ title: 'Ready', kind: 'milestone', deadlineDate: '2026-12-20' }))).toMatchObject({ diamond: '2026-12-20' });
    expect(place(mk({ title: 'Someday, maybe' }))).toBeNull();
  });
  it('says why something is likely to slip', () => {
    const order = mk({ title: 'Order panels', deadlineDate: '2026-11-29' });
    const hang = mk({ title: 'Hang panels', startDate: '2026-12-05', endDate: '2026-12-08', deadlineDate: '2026-12-06', dependsOn: [order.id] });
    const wire = mk({ title: 'Wire the desk', scheduledDate: '2026-12-07', dependsOn: [hang.id] });
    const byId = new Map([order, hang, wire].map((x) => [x.id, x]));
    expect(slipReasons(order, byId, today).map((r) => r.why)).toEqual(['overdue']);
    expect(slipReasons(hang, byId, today, { deadlineDate: '2026-12-07' }).map((r) => r.why)).toEqual(['after_deadline', 'after_project', 'waits_on_overdue']);
    expect(slipReasons(wire, byId, today)).toEqual([{ why: 'waits_on_later', on: hang, date: '2026-12-08' }]);
    expect(slipReasons({ ...wire, status: 'done', completedAt: '2026-12-01T10:00:00Z' }, byId, today)).toEqual([]);
  });
  it('a move names what waits for it and would start too early; shifting moves only the dates a task has', () => {
    const a = mk({ title: 'A', scheduledDate: '2026-12-02' });
    const b = mk({ title: 'B', scheduledDate: '2026-12-04', dependsOn: [a.id] });
    const cc = mk({ title: 'C', deadlineDate: '2026-12-10', dependsOn: [b.id] });
    expect(moveConflicts(a, shiftDates(a, 1), [a, b, cc])).toEqual([]);
    expect(moveConflicts(a, shiftDates(a, 3), [a, b, cc]).map((x) => x.title)).toEqual(['B']);
    expect(dependentsOf([a.id], [a, b, cc]).map((x) => x.title)).toEqual(['B', 'C']);
    expect(shiftDates(cc, -2)).toEqual({ deadlineDate: '2026-12-08' });
    const r = timelineRange([place(a)!, place(cc)!], today);
    expect(r.from <= '2026-11-28' && r.to >= '2026-12-14').toBe(true);
  });
});

describe('references on the device', () => {
  it('a project named by its server id is found (the device keys its records by strings)', async () => {
    const { fromLists } = await import('../client/src/store/local');
    const { projectById, taskById } = await import('../client/src/store/select');
    const d = fromLists({ tasks: [mk({ title: 'x', id: 41 })], projects: [proj({ id: 12, key: 'f1e2d3c4-0000-4000-8000-000000000001' })], areas: [], people: [], views: [], tags: [], nav: { order: [], hidden: [], tabs: [] } });
    expect(projectById(d).get(12)?.name).toBe('Studio');
    expect(projectById(d).get('k:f1e2d3c4-0000-4000-8000-000000000001')?.name).toBe('Studio');
    expect(taskById(d).get(41)?.title).toBe('x');
  });
});

// ── a backup restore ──────────────────────────────────────────────────────

describe('a backup restore', () => {
  it('brings back fields and values, templates with their versions, project views, recurring routines, reviews and attachments (with their content)', async () => {
    const { createSnapshot } = await import('../server/backup/snapshot');
    const { restoreBackup } = await import('../server/backup/restore');
    const tk = await task('Restore me', { fields: {} });
    await t.app.inject({ method: 'POST', url: `/api/attachments?task=${tk.id}&name=receipt.pdf&key=${randomUUID()}`, payload: Buffer.from('%PDF receipt'),
      headers: { 'content-type': 'application/octet-stream', 'x-file-type': 'application/pdf', 'x-ash-tasks': '1', cookie: `ash_tasks_session=${cookie}` } });
    const before = await call(t.app, { url: '/api/sync', cookie });
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = Buffer.from((await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data);
    // after the backup: a field, a template and the attachment change
    await run({ type: 'field.create', key: randomUUID(), fields: { name: 'After the backup', type: 'text' } });
    const tpl = (before.json.templates as { id: number; version: number; payload: unknown }[])[0]!;
    await run({ type: 'template.update', ref: tpl.id, changes: { name: 'Renamed after' }, base: {} });
    const att = (before.json.tasks as Task[]).find((x) => x.title === 'Restore me')!.attachments[0]!;
    await run({ type: 'attachment.delete', ref: att.id });
    await restoreBackup(t.db, t.config, file, userId);
    const after = await call(t.app, { url: '/api/sync', cookie });
    const pick = (ws: Record<string, unknown>) => ({
      fields: (ws.fields as { name: string; type: string }[]).map((f) => `${f.name}:${f.type}`).sort(),
      templates: (ws.templates as { name: string; version: number }[]).map((x) => `${x.name} v${x.version}`).sort(),
      views: (ws.views as { name: string; layout: string; projectId: number | null }[]).map((v) => `${v.name}|${v.layout}|${v.projectId ? 'project' : ''}`).sort(),
      routines: (ws.routines as { title: string; creates: string; missedPolicy: string }[]).map((r) => `${r.title}|${r.creates}|${r.missedPolicy}`).sort(),
      reviews: (ws.reviews as { periodStart: string; step: string }[]).map((r) => `${r.periodStart}|${r.step}`).sort(),
      values: (ws.tasks as Task[]).filter((x) => Object.keys(x.fields).length).map((x) => `${x.title}|${JSON.stringify(x.fields)}`).sort(),
      files: (ws.tasks as Task[]).flatMap((x) => x.attachments.map((f) => `${x.title}|${f.name}|${f.size}`)).sort(),
      projects: (ws.projects as Project[]).map((x) => `${x.name}|${x.templateVersion ?? ''}|${x.fieldIds.length}|${x.startDate ?? ''}`).sort(),
    });
    expect(pick(after.json)).toEqual(pick(before.json));
    // the content is still there to open
    const got = await t.app.inject({ method: 'GET', url: `/api/attachments/${att.id}`, headers: { cookie: `ash_tasks_session=${cookie}` } });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.toString()).toBe('%PDF receipt');
    // and a template's versions came back with it
    expect((await t.db.query(`SELECT version FROM template_versions WHERE template_id = $1`, [tpl.id])).length).toBeGreaterThanOrEqual(tpl.version);
  });
});

// ── pure helpers ──────────────────────────────────────────────────────────

const loadRoutinesNow = (id: unknown) => loadRoutines(t.db, userId, 'id = $2', [id]);
const routineFixture = (p: Partial<Routine>): Routine => ({
  id: 1, key: null, title: 'Routine', description: '', groupId: null, areaId: null, projectId: null, preset: 'custom', status: 'active', priority: 'normal', necessity: 'must',
  channel: null, missedPolicy: 'expire', template: {}, estimateMin: null, rules: [], lastCompletedAt: null, notify: null, personId: null, prepFor: null, originDate: null,
  creates: 'task', templateId: null, carryCap: null, lastOccurrence: null, rank: 'm', createdAt: '2027-04-01T00:00:00Z', updatedAt: '2027-04-01T00:00:00Z', deletedAt: null, version: 1, ...p,
});

let n = 0;
function mk(p: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: 1, sectionId: null, areaId: null,
    scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null,
    estimateMin: null, waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null,
    tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [], rank: `m${String(n).padStart(3, '0')}`, source: 'manual',
    timesPostponed: 0, completedAt: null, createdAt: '2026-11-28T12:00:00Z', updatedAt: '2026-11-28T12:00:00Z', deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, kind: 'task', ...p,
  };
}
function filterCtx(fields: Parameters<typeof matchesQuery>[2]['fields']) {
  return {
    now: new Date('2026-12-01T15:00:00Z'), today: '2026-12-01', tz: 'America/New_York', rollover: '04:00', selfId: 100, weekStart: 1,
    areas: new Map(), projects: new Map(), people: new Map(), tasksById: new Map(), fields,
  };
}
export const proj = (p: Partial<Project> = {}): Project => ({
  id: 1, key: null, name: 'Studio', areaId: null, status: 'active', outcome: '', startDate: null, deadlineDate: null, rank: 'm', sections: [], completedAt: null, archivedAt: null,
  health: null, fieldIds: [], templateId: null, templateVersion: null, attachments: [], deletedAt: null, updatedAt: '2026-11-28T12:00:00Z', ...p,
});
