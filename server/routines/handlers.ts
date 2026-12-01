// What routine, pause, occurrence, progress and timer ops do on the server.
// Each runs in its op's transaction, records history under the op's id (one
// Undo), and returns what it changed. Schedule edits never touch the past:
// done, skipped and missed occurrences stay exactly as they were.

import { randomUUID } from 'node:crypto';
import { badRequest, notFound } from '../http';
import type { Op } from '../../shared/ops';
import { TERMINAL, type Ref, type Routine } from '../../shared/tasks/model';
import { PROJECT_POLICIES, type RuleSpec, normalizeSpec } from '../../shared/recurrence/rule';
import { plan, planNext } from '../../shared/recurrence/plan';
import { addDays, type CivilDate } from '../../shared/time/civil';
import { dayBounds, logicalDate } from '../../shared/time/logicalday';
import { civilOf, resolve } from '../../shared/time/zone';
import { rankBetween } from '../../shared/rank';
import { type Fields, record } from '../activity/record';
import { recordCreated, writeWithHistory } from '../activity/undo';
import { loadTask, loadTasks, resolveRef } from '../tasks/load';
import { type Handlers, type OpCtx, type Result, type RoutineOpType, updateTask } from '../ops/handlers';
import { ctxOf, insertOccurrence, materializeRoutine, pausesFor, type UserTime, userTime, versionsOf } from './engine';
import { loadGroups, loadPauses, loadRoutine, loadRoutines, loadTimer, resolveRoutineRef } from './load';

type O<K extends RoutineOpType> = Extract<Op, { type: K }>;

const COLUMN: Record<string, string> = {
  title: 'title', description: 'description', groupId: 'group_id', areaId: 'area_id', projectId: 'project_id', preset: 'preset', status: 'status',
  priority: 'priority', necessity: 'necessity', channel: 'channel', missedPolicy: 'missed_policy', template: 'template', estimateMin: 'estimate_min', rank: 'rank', notify: 'notify',
  personId: 'person_id', prepFor: 'prep_for', originDate: 'origin_date', creates: 'creates', templateId: 'template_id', carryCap: 'carry_cap',
};

/** Routine changes as column values, references resolved (and checked to be yours). */
async function routineColumns(c: OpCtx, changes: O<'routine.update'>['changes']): Promise<Fields> {
  const out: Fields = {};
  for (const [k, v] of Object.entries(changes)) {
    if (v === undefined || !COLUMN[k]) continue;
    if (v === null) { out[COLUMN[k]] = null; continue; }
    if (k === 'groupId') out.group_id = await resolveRoutineRef(c.db, c.userId, 'routine_groups', v as Ref);
    else if (k === 'areaId') out.area_id = await resolveRef(c.db, c.userId, 'areas', v as Ref);
    else if (k === 'projectId') out.project_id = await resolveRef(c.db, c.userId, 'projects', v as Ref);
    else if (k === 'personId') out.person_id = await resolveRef(c.db, c.userId, 'people', v as Ref);
    else if (k === 'prepFor') out.prep_for = await resolveRoutineRef(c.db, c.userId, 'routines', v as Ref);
    else if (k === 'templateId') out.template_id = await resolveRef(c.db, c.userId, 'templates', v as Ref);
    else if (k === 'template') {
      const t = v as NonNullable<O<'routine.update'>['changes']['template']>;
      const people = [];
      for (const p of t.people ?? []) people.push({ personId: await resolveRef(c.db, c.userId, 'people', p.personId), role: p.role });
      out.template = JSON.stringify({ ...t, ...(t.people ? { people } : {}) });
    } else if (k === 'notify') out.notify = JSON.stringify(v);
    else out[COLUMN[k]] = v;
  }
  return out;
}

const routinesOut = async (c: OpCtx, ids: number[]) => loadRoutines(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]);

/** A recurring project needs a template, and a policy that fits projects (they're never merged, so not "keep the latest"). */
function checkCreates(r: { creates?: string; templateId?: unknown; missedPolicy?: string }) {
  if (r.creates !== 'project') return;
  if (r.templateId == null) throw badRequest('Choose the template each project is made from.');
  if (r.missedPolicy && !(PROJECT_POLICIES as readonly string[]).includes(r.missedPolicy)) throw badRequest('A recurring project can ask you, carry each forward, shift the schedule or expire (archive), but not keep only the latest.');
}
const occurrencesOf = async (c: OpCtx, routineId: number) => loadTasks(c.db, c.userId, `routine_id = $2 AND (completed_at IS NULL OR completed_at > now() - interval '2 days')`, [routineId]);

async function insertRule(c: OpCtx, routineId: number, key: string, layer: 'base' | 'override', from: CivilDate, until: CivilDate | null, spec: RuleSpec): Promise<number> {
  const row = await c.db.one<{ id: number }>(
    `INSERT INTO routine_rules (routine_id, client_key, layer, effective_from, effective_until, spec) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (routine_id, client_key) DO NOTHING RETURNING id`,
    [routineId, key, layer, from, until, JSON.stringify(normalizeSpec(spec))]);
  if (!row) return (await c.db.one<{ id: number }>(`SELECT id FROM routine_rules WHERE routine_id = $1 AND client_key = $2`, [routineId, key]))!.id;
  await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine_rule', id: row.id });
  return row.id;
}

/** From this point, slots that open from now on are made (none from earlier: no backlog). */
async function restartFrom(c: OpCtx, routineId: number, u: UserTime, date: CivilDate, jump = false) {
  // Usually only back: slots before `date` that weren't made yet still come in the
  // usual way. A routine you start again jumps forward (no backlog from while it was ended).
  const cur = await c.db.one<{ t: string | null }>(`SELECT materialized_through AS t FROM routines WHERE id = $1`, [routineId]);
  const want = Math.max(c.now.getTime(), dayBounds(date, u.zone, u.rollover).start.getTime());
  const start = cur?.t && !jump ? Math.min(Date.parse(cur.t), want) : want;
  await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine', id: routineId, values: { materialized_through: new Date(start).toISOString() } });
}

/**
 * After a schedule change: pending occurrences from `from` on (open, not
 * edited on their own) follow the new schedule. One whose slot still exists
 * takes its new window; one whose slot is gone is cancelled, or kept as an
 * ordinary task if you asked. Done, skipped and missed ones aren't touched.
 */
async function reconcile(c: OpCtx, r: Routine, u: UserTime, from: CivilDate, until: CivilDate | null, keepAsTasks: string[] = []): Promise<number[]> {
  const rows = await c.db.query<{ id: number; occurrence_key: string; scheduled_date: string }>(
    `SELECT id, occurrence_key, scheduled_date FROM tasks
      WHERE routine_id = $1 AND user_id = $2 AND completed_at IS NULL AND deleted_at IS NULL AND NOT detached AND kind = 'occurrence'`, [r.id, c.userId]);
  const inRange = rows.filter((x) => {
    const d = x.occurrence_key.startsWith('g:') ? x.occurrence_key.slice(2) : x.occurrence_key.startsWith('n:') ? x.scheduled_date : x.occurrence_key.slice(0, 10);
    return d >= from && (!until || d < until);
  });
  if (!inRange.length) return [];
  const pauses = pausesFor(r, await loadPauses(c.db, c.userId, 'deleted_at IS NULL'));
  const planned = new Map(plan(versionsOf(r), pauses, addDays(from, -1), addDays(until ?? from, 400), ctxOf(u)).map((p) => [p.slot.key, p]));
  const touched: number[] = [];
  for (const row of inRange) {
    if (row.occurrence_key.startsWith('n:')) continue;
    const p = planned.get(row.occurrence_key);
    if (p) {
      const s = p.slot.version.spec;
      const shown = p.window.at ? civilOf(p.window.at, u.zone) : null;
      await writeWithHistory(c.db, {
        userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: row.id, values: {
          window_start: p.window.start.toISOString(), window_end: p.window.end?.toISOString() ?? null, scheduled_date: shown?.date ?? p.slot.date,
          scheduled_time: shown?.time ?? null, deadline_date: p.window.deadlineDate,
        },
      });
      await c.db.query(`UPDATE tasks SET rule_id = $2, measure = $3, target_amount = $4, stretch_amount = $5, unit = $6, slot_label = $7 WHERE id = $1`,
        [row.id, typeof p.slot.version.id === 'number' ? p.slot.version.id : null, s.measure, s.target, s.stretch, s.unit, p.slot.label]);
    } else if (keepAsTasks.includes(row.occurrence_key)) {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: row.id, values: { kind: 'task', routine_id: null, occurrence_key: null } });
    } else {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: row.id, action: 'completed', values: { status: 'canceled', completed_at: c.now.toISOString() } });
    }
    touched.push(row.id);
  }
  return touched;
}

/** The occurrence a key names, made now if it doesn't exist yet (acting on one early, or offline). */
export async function occurrenceRow(c: OpCtx, routineRef: Ref, key: string): Promise<{ id: number; routine: Routine; u: UserTime }> {
  const routineId = await resolveRoutineRef(c.db, c.userId, 'routines', routineRef);
  const routine = await loadRoutine(c.db, c.userId, routineId);
  const u = await userTime(c.db, c.userId);
  const found = await c.db.one<{ id: number }>(`SELECT id FROM tasks WHERE routine_id = $1 AND occurrence_key = $2`, [routineId, key]);
  if (found) return { id: found.id, routine, u };
  if (routine.deletedAt) throw notFound('That routine');
  const versions = versionsOf(routine);
  const pauses = pausesFor(routine, await loadPauses(c.db, c.userId, 'deleted_at IS NULL'));
  const ctx = ctxOf(u);
  let p;
  if (key.startsWith('n:')) {
    const last = await c.db.one<{ k: string; d: string; c: string | null; s: string }>(
      `SELECT occurrence_key AS k, scheduled_date AS d, completed_at AS c, status AS s FROM tasks
        WHERE routine_id = $1 AND occurrence_key LIKE 'n:%' ORDER BY (substr(occurrence_key, 3))::int DESC LIMIT 1`, [routineId]);
    const today = logicalDate(c.now, u.zone, u.rollover);
    const base = versions.filter((v) => v.layer === 'base').sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    if (base) {
      const next = planNext(base, last ? { seq: Number(last.k.slice(2)), dueDate: last.d, doneOn: last.c && last.s !== 'missed' ? logicalDate(new Date(last.c), u.zone, u.rollover) : null } : null, today, ctx);
      if (next.slot.key === key) p = next;
    }
  } else {
    const d = key.startsWith('g:') ? key.slice(2) : key.slice(0, 10);
    p = plan(versions, pauses, addDays(d, -1), addDays(d, 2), ctx).find((x) => x.slot.key === key);
  }
  if (!p) throw badRequest('That occurrence isn’t part of the schedule (any more).');
  await insertOccurrence(c.db, c.userId, routine, p, u, c.now);
  const row = await c.db.one<{ id: number }>(`SELECT id FROM tasks WHERE routine_id = $1 AND occurrence_key = $2`, [routineId, key]);
  return { id: row!.id, routine, u };
}

/** Progress on a measured task: the sum of its entries; the target completes it, dropping below reopens it. */
async function addProgress(c: OpCtx, taskId: number, amount: number, source: 'manual' | 'timer', note = ''): Promise<void> {
  const t = await loadTask(c.db, c.userId, taskId);
  if (t.measure === 'check' || !t.target) throw badRequest('This one is just ticked off; it doesn’t count anything.');
  const row = await c.db.one<{ id: number }>(`INSERT INTO progress_entries (task_id, amount, at, source, note) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [taskId, amount, c.now.toISOString(), source, note]);
  await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'progress_entry', id: row!.id });
  const sum = await c.db.one<{ s: string | null }>(`SELECT sum(amount) AS s FROM progress_entries WHERE task_id = $1 AND deleted_at IS NULL`, [taskId]);
  const total = Math.max(0, Number(sum?.s ?? 0));
  const values: Fields = { progress_amount: total };
  if (total >= t.target && !TERMINAL.has(t.status)) { values.status = 'done'; values.completed_at = c.now.toISOString(); }
  else if (total < t.target && t.status === 'done') { values.status = 'open'; values.completed_at = null; }
  await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: taskId, action: values.status === 'done' ? 'completed' : values.status === 'open' ? 'reopened' : 'updated', values });
  if (values.status === 'done' && t.routineId != null) await c.db.query(`UPDATE routines SET last_completed_at = $2 WHERE id = $1`, [t.routineId, c.now.toISOString()]);
}

/**
 * Done (or skipped) on an occurrence: for a "shift the schedule" routine done
 * late, the schedule restarts from that day; for an after-completion one, the
 * next is planned. Either way, the next appears straight away.
 */
async function afterFinishing(c: OpCtx, id: number, routine: Routine, u: UserTime) {
  const t = await loadTask(c.db, c.userId, id);
  const today = logicalDate(c.now, u.zone, u.rollover);
  const late = !!t.windowEnd && c.now.getTime() > Date.parse(t.windowEnd);
  if (routine.missedPolicy === 'shift' && late && t.status === 'done') {
    const versions = versionsOf(routine);
    const cur = versions.filter((v) => v.layer === 'base' && v.effectiveFrom <= today && (!v.effectiveUntil || today < v.effectiveUntil)).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    if (cur && cur.spec.mode === 'schedule' && cur.effectiveFrom < today) {
      // the interval counts from today, the day it was actually done; nothing between is ever recorded as missed
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine_rule', id: Number(cur.id), values: { effective_until: today } });
      await insertRule(c, Number(routine.id), randomUUID(), 'base', today, null, { ...cur.spec, startDate: today, count: null });
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine', id: Number(routine.id), values: { materialized_through: dayBounds(today, u.zone, u.rollover).end.toISOString() } });
    }
  }
  await materializeRoutine(c.db, c.userId, Number(routine.id), c.now, u);
}

/** The timer running now (locked), if any. */
const runningTimer = (c: OpCtx) => c.db.one<{ id: number; task_id: number; started_at: string }>(`SELECT id, task_id, started_at FROM time_entries WHERE user_id = $1 AND ended_at IS NULL FOR UPDATE`, [c.userId]);

async function finishTimer(c: OpCtx): Promise<number | null> {
  const running = await runningTimer(c);
  if (!running) return null;
  // a change made before this timer started (an offline device catching up) doesn't stop it
  if (Date.parse(running.started_at) > c.now.getTime()) return null;
  const end = new Date(Math.max(c.now.getTime(), Date.parse(running.started_at)));
  await c.db.query(`UPDATE time_entries SET ended_at = $2 WHERE id = $1`, [running.id, end.toISOString()]);
  const minutes = Math.round((end.getTime() - Date.parse(running.started_at)) / 60_000);
  const t = await loadTask(c.db, c.userId, Number(running.task_id));
  if (t.measure === 'duration' && minutes > 0 && !t.deletedAt) await addProgress(c, Number(running.task_id), minutes, 'timer');
  return Number(running.task_id);
}

const withOccurrences = async (c: OpCtx, routineIds: number[], extraTasks: number[] = []): Promise<Result> => {
  const routines = await routinesOut(c, routineIds);
  const tasks = (await Promise.all(routineIds.map((id) => occurrencesOf(c, id)))).flat();
  const more = extraTasks.filter((id) => !tasks.some((t) => t.id === id));
  return { routines, tasks: [...tasks, ...(more.length ? await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [more]) : [])] };
};

export const ROUTINE_HANDLERS: Pick<Handlers, RoutineOpType> = {
  async 'routine.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM routines WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      if (!op.fields.title) throw badRequest('A routine needs a name.');
      // a recurring project asks by default when one is left unfinished
      const fields = { ...op.fields, missedPolicy: op.fields.missedPolicy ?? (op.fields.creates === 'project' ? 'ask' as const : undefined) };
      checkCreates(fields);
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM routines WHERE user_id = $1`, [c.userId]);
      // created when you made it (on a device that was offline, that's earlier): the first run counts from then
      row = await c.db.one<{ id: number }>(`INSERT INTO routines (user_id, client_key, title, rank, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [c.userId, op.key, op.fields.title, op.fields.rank ?? rankBetween(last?.rank ?? null, null), c.now.toISOString()]);
      const cols = await routineColumns(c, { ...fields, rank: undefined, title: undefined });
      if (Object.keys(cols).length) await c.db.query(`UPDATE routines SET ${Object.keys(cols).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [row!.id, ...Object.values(cols)]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine', id: row!.id });
      await insertRule(c, row!.id, op.ruleKey, 'base', op.rule.startDate, null, op.rule);
    }
    const u = await userTime(c.db, c.userId);
    await materializeRoutine(c.db, c.userId, row!.id, c.now, u);
    return withOccurrences(c, [row!.id]);
  },

  async 'routine.update'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routines', op.ref);
    const cur = await loadRoutine(c.db, c.userId, id);
    if (cur.deletedAt) throw badRequest('That routine was deleted. Restore it first.');
    const apply: typeof op.changes = {};
    const conflicts: { field: string; mine: unknown; theirs: unknown }[] = [];
    for (const [k, mine] of Object.entries(op.changes) as [keyof typeof op.changes, unknown][]) {
      if (mine === undefined) continue;
      const theirs = (cur as unknown as Record<string, unknown>)[k];
      if (k in op.base && JSON.stringify(op.base[k]) !== JSON.stringify(theirs) && JSON.stringify(mine) !== JSON.stringify(theirs)) { conflicts.push({ field: `routine.${k}`, mine, theirs }); continue; }
      (apply as Record<string, unknown>)[k] = mine;
    }
    checkCreates({ creates: apply.creates ?? cur.creates, templateId: apply.templateId !== undefined ? apply.templateId : cur.templateId, missedPolicy: apply.missedPolicy ?? cur.missedPolicy });
    const values = await routineColumns(c, apply);
    const touched: number[] = [];
    if (Object.keys(values).length) {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine', id, values });
      // what's still to come follows the routine (what's past keeps what it was)
      const carry: Fields = {};
      for (const k of ['title', 'priority', 'necessity', 'channel', 'area_id', 'project_id']) if (k in values) carry[k] = values[k];
      const future = await c.db.query<{ id: number }>(
        `SELECT id FROM tasks WHERE routine_id = $1 AND completed_at IS NULL AND deleted_at IS NULL AND NOT detached AND (window_end IS NULL OR window_end > $2)`, [id, c.now.toISOString()]);
      if (Object.keys(carry).length) for (const f of future) { await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: f.id, values: carry }); touched.push(f.id); }
      if (values.status === 'ended') {
        for (const f of future) {
          await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: f.id, action: 'completed', values: { status: 'canceled', completed_at: c.now.toISOString() } });
        }
      }
      const u = await userTime(c.db, c.userId);
      // started again after ending: from now on, with no backlog for the time it was ended
      if (values.status === 'active' && cur.status === 'ended') await restartFrom(c, id, u, logicalDate(c.now, u.zone, u.rollover), true);
      if (values.status === 'active' || values.missed_policy) await materializeRoutine(c.db, c.userId, id, c.now, u);
    }
    return { ...(await withOccurrences(c, [id], touched)), conflicts: conflicts.length ? conflicts : undefined };
  },

  async 'routine.reschedule'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routines', op.ref);
    const r = await loadRoutine(c.db, c.userId, id);
    const D = op.from;
    for (const v of r.rules.filter((x) => x.layer === 'base')) {
      if (v.effectiveFrom >= D) {
        await c.db.query(`UPDATE routine_rules SET deleted_at = now() WHERE id = $1`, [v.id]);
        await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine_rule', entityId: Number(v.id), action: 'deleted' });
      } else if (!v.effectiveUntil || v.effectiveUntil > D) {
        await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine_rule', id: Number(v.id), values: { effective_until: D } });
      }
    }
    await insertRule(c, id, op.ruleKey, 'base', D, null, op.rule);
    const fresh = await loadRoutine(c.db, c.userId, id);
    const u = await userTime(c.db, c.userId);
    const touched = await reconcile(c, fresh, u, D, null, op.keepAsTasks);
    await restartFrom(c, id, u, D);
    await materializeRoutine(c.db, c.userId, id, c.now, u);
    return withOccurrences(c, [id], touched);
  },

  async 'routine.exception'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routines', op.ref);
    if (op.until <= op.from) throw badRequest('The exception ends before it starts.');
    await insertRule(c, id, op.ruleKey, 'override', op.from, op.until, op.rule);
    const r = await loadRoutine(c.db, c.userId, id);
    const u = await userTime(c.db, c.userId);
    const touched = await reconcile(c, r, u, op.from, op.until);
    await restartFrom(c, id, u, op.from);
    await materializeRoutine(c.db, c.userId, id, c.now, u);
    return withOccurrences(c, [id], touched);
  },

  async 'routine.exceptionRemove'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routines', op.ref);
    const v = typeof op.versionRef === 'number'
      ? await c.db.one<{ id: number; f: string; u: string }>(`SELECT id, effective_from AS f, effective_until AS u FROM routine_rules WHERE id = $1 AND routine_id = $2 AND layer = 'override'`, [op.versionRef, id])
      : await c.db.one<{ id: number; f: string; u: string }>(`SELECT id, effective_from AS f, effective_until AS u FROM routine_rules WHERE client_key = $1 AND routine_id = $2 AND layer = 'override'`, [op.versionRef.slice(2), id]);
    if (!v) throw notFound('That exception');
    await c.db.query(`UPDATE routine_rules SET deleted_at = now() WHERE id = $1`, [v.id]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine_rule', entityId: v.id, action: 'deleted' });
    const r = await loadRoutine(c.db, c.userId, id);
    const u = await userTime(c.db, c.userId);
    const touched = await reconcile(c, r, u, String(v.f), String(v.u));
    await restartFrom(c, id, u, String(v.f) > logicalDate(c.now, u.zone, u.rollover) ? String(v.f) : logicalDate(c.now, u.zone, u.rollover));
    await materializeRoutine(c.db, c.userId, id, c.now, u);
    return withOccurrences(c, [id], touched);
  },

  async 'routine.delete'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routines', op.ref);
    // an important date's prep routine (buy a gift) goes with it, in the same Undo
    const preps = await c.db.query<{ id: number }>(`SELECT id FROM routines WHERE user_id = $1 AND prep_for = $2 AND deleted_at IS NULL`, [c.userId, id]);
    const ids = [id, ...preps.map((p) => Number(p.id))];
    const gone: number[] = [];
    for (const rid of ids) {
      const did = await c.db.query(`UPDATE routines SET deleted_at = now() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id`, [rid, c.userId]);
      if (did.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine', entityId: rid, action: 'deleted' });
      // what's still open goes with it; history (done, skipped, missed) stays
      const open = await c.db.query<{ id: number }>(`UPDATE tasks SET deleted_at = now() WHERE routine_id = $1 AND completed_at IS NULL AND deleted_at IS NULL RETURNING id`, [rid]);
      for (const o of open) { await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'task', entityId: o.id, action: 'deleted' }); gone.push(o.id); }
    }
    return { routines: await routinesOut(c, ids), tasks: gone.length ? await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [gone]) : undefined };
  },

  async 'group.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM routine_groups WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM routine_groups WHERE user_id = $1`, [c.userId]);
      row = await c.db.one<{ id: number }>(`INSERT INTO routine_groups (user_id, client_key, name, color, rank) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [c.userId, op.key, op.fields.name ?? 'Routines', op.fields.color ?? null, op.fields.rank ?? rankBetween(last?.rank ?? null, null)]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine_group', id: row!.id });
    }
    return { groups: await loadGroups(c.db, c.userId, 'id = $2', [row!.id]) };
  },
  async 'group.update'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routine_groups', op.ref);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'routine_group', id, values: op.changes as Fields });
    return { groups: await loadGroups(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'group.delete'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routine_groups', op.ref);
    await c.db.query(`UPDATE routine_groups SET deleted_at = now() WHERE id = $1`, [id]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'routine_group', entityId: id, action: 'deleted' });
    return { groups: await loadGroups(c.db, c.userId, 'id = $2', [id]) };
  },

  async 'pause.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM routine_pauses WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    const affected: number[] = [];
    let touched: number[] = [];
    if (!row) {
      if (op.fields.endsOn < op.fields.startsOn) throw badRequest('The pause ends before it starts.');
      const routineId = op.routineRef ? await resolveRoutineRef(c.db, c.userId, 'routines', op.routineRef) : null;
      const groupId = op.groupRef ? await resolveRoutineRef(c.db, c.userId, 'routine_groups', op.groupRef) : null;
      const except: number[] = [];
      for (const x of op.fields.exceptRoutines ?? []) except.push(await resolveRoutineRef(c.db, c.userId, 'routines', x));
      row = await c.db.one<{ id: number }>(
        `INSERT INTO routine_pauses (user_id, client_key, routine_id, group_id, starts_on, ends_on, reason, except_routines) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [c.userId, op.key, routineId, groupId, op.fields.startsOn, op.fields.endsOn, op.fields.reason ?? '', except]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'pause', id: row!.id });
      // occurrences in the pause that expire anyway close as skipped (paused time isn't counted against you)
      const which = routineId ? [routineId]
        : (await c.db.query<{ id: number }>(`SELECT id FROM routines WHERE user_id = $1 AND deleted_at IS NULL AND ($2::bigint IS NULL OR group_id = $2) AND NOT (id = ANY($3::bigint[]))`, [c.userId, groupId, except])).map((x) => x.id);
      affected.push(...which);
      const open = await c.db.query<{ id: number }>(
        `SELECT t.id FROM tasks t JOIN routines r ON r.id = t.routine_id
          WHERE t.routine_id = ANY($1::bigint[]) AND t.completed_at IS NULL AND t.deleted_at IS NULL AND r.missed_policy = 'expire'
            AND t.scheduled_date BETWEEN $2 AND $3`, [which, op.fields.startsOn, op.fields.endsOn]);
      for (const o of open) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: o.id, action: 'completed', values: { status: 'skipped', completed_at: c.now.toISOString() } });
      touched = open.map((o) => o.id);
    }
    return { pauses: await loadPauses(c.db, c.userId, 'id = $2', [row!.id]), ...(touched.length ? { tasks: await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [touched]) } : {}) };
  },
  async 'pause.update'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routine_pauses', op.ref);
    const values: Fields = {};
    if (op.changes.startsOn) values.starts_on = op.changes.startsOn;
    if (op.changes.endsOn) values.ends_on = op.changes.endsOn;
    if (op.changes.reason !== undefined) values.reason = op.changes.reason;
    if (op.changes.exceptRoutines) {
      const except: number[] = [];
      for (const x of op.changes.exceptRoutines) except.push(await resolveRoutineRef(c.db, c.userId, 'routines', x));
      values.except_routines = except;
    }
    try {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'pause', id, values });
    } catch (err) {
      if ((err as { code?: string }).code === '23514') throw badRequest('The pause ends before it starts.');
      throw err;
    }
    await resumeRoutines(c, id);
    return { pauses: await loadPauses(c.db, c.userId, 'id = $2', [id]), routines: await loadRoutines(c.db, c.userId, 'deleted_at IS NULL') };
  },
  async 'pause.delete'(c, op) {
    const id = await resolveRoutineRef(c.db, c.userId, 'routine_pauses', op.ref);
    await c.db.query(`UPDATE routine_pauses SET deleted_at = now() WHERE id = $1`, [id]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'pause', entityId: id, action: 'deleted' });
    await resumeRoutines(c, id);
    return { pauses: await loadPauses(c.db, c.userId, 'id = $2', [id]) };
  },

  async 'occurrence.act'(c, op) {
    const { id, routine, u } = await occurrenceRow(c, op.occurrence.routineRef, op.occurrence.key);
    const t = await loadTask(c.db, c.userId, id);
    if (t.deletedAt) throw badRequest('That occurrence was removed.');
    switch (op.action) {
      case 'done': {
        if (t.status === 'done') break;
        // "I did do it" after it was missed counts as done late, now
        if (t.status === 'missed' || t.status === 'skipped') {
          await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, action: 'completed', values: { status: 'done', completed_at: c.now.toISOString() } });
        } else await updateTask(c, id, { status: 'done' }, {});
        await c.db.query(`UPDATE routines SET last_completed_at = $2 WHERE id = $1`, [routine.id, c.now.toISOString()]);
        await afterFinishing(c, id, routine, u);
        break;
      }
      case 'skip':
        if (!TERMINAL.has(t.status)) await updateTask(c, id, { status: 'skipped' }, {});
        await afterFinishing(c, id, routine, u);
        break;
      case 'reopen':
        if (TERMINAL.has(t.status)) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, action: 'reopened', values: { status: 'open', completed_at: null } });
        break;
      case 'progress':
        if (!op.amount) throw badRequest('Say how much.');
        await addProgress(c, id, op.amount, 'manual');
        if ((await loadTask(c.db, c.userId, id)).status === 'done') await afterFinishing(c, id, routine, u);
        break;
      case 'keep':
      case 'edit': {
        const ch = op.changes ?? {};
        // keep: you answered an *ask* routine's question (keep it open), with a new date if you gave one
        const values: Fields = op.action === 'keep' ? { decided_at: c.now.toISOString(), ...(Object.keys(ch).length ? { detached: true } : {}) } : { detached: true };
        if (ch.title) values.title = ch.title;
        if (ch.description !== undefined) values.description = ch.description;
        if (ch.scheduledDate || ch.scheduledTime) {
          // moving this one occurrence: its window moves with it; its key stays the original slot
          const date = ch.scheduledDate ?? t.scheduledDate ?? logicalDate(c.now, u.zone, u.rollover);
          const time = ch.scheduledTime ?? t.scheduledTime;
          const was = t.scheduledDate ? resolve(t.scheduledDate, t.scheduledTime ?? u.rollover, u.zone).getTime() : Date.parse(t.windowStart ?? c.now.toISOString());
          const now = resolve(date, time ?? u.rollover, u.zone).getTime();
          const delta = now - was;
          values.scheduled_date = date;
          values.scheduled_time = time;
          if (t.windowStart) values.window_start = new Date(Date.parse(t.windowStart) + delta).toISOString();
          if (t.windowEnd) values.window_end = new Date(Date.parse(t.windowEnd) + delta).toISOString();
        }
        await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, values });
        break;
      }
    }
    return withOccurrences(c, [Number(routine.id)], [id]);
  },

  async 'progress.add'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    await addProgress(c, id, op.amount, 'manual', op.note ?? '');
    const t = await loadTask(c.db, c.userId, id);
    if (t.status === 'done' && t.routineId != null) {
      const routine = await loadRoutine(c.db, c.userId, Number(t.routineId));
      await afterFinishing(c, id, routine, await userTime(c.db, c.userId));
      return withOccurrences(c, [Number(t.routineId)], [id]);
    }
    return { tasks: [t] };
  },

  async 'timer.start'(c, op) {
    // the later start wins: one sent late, after another device started a timer since, changes nothing
    const current = await runningTimer(c);
    if (current && Date.parse(current.started_at) > c.now.getTime()) return { timer: await loadTimer(c.db, c.userId) };
    const stopped = await finishTimer(c);
    let taskId: number;
    if (op.occurrence) taskId = (await occurrenceRow(c, op.occurrence.routineRef, op.occurrence.key)).id;
    else if (op.taskRef !== null) taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    else throw badRequest('Choose what to time.');
    await c.db.query(`INSERT INTO time_entries (user_id, task_id, started_at) VALUES ($1, $2, $3)`, [c.userId, taskId, c.now.toISOString()]);
    const ids = [taskId, ...(stopped ? [stopped] : [])];
    return { timer: await loadTimer(c.db, c.userId), tasks: await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]) };
  },
  async 'timer.stop'(c, op) {
    if (op.taskRef != null) {
      const current = await runningTimer(c);
      const meant = await resolveRef(c.db, c.userId, 'tasks', op.taskRef).catch(() => null);
      if (!current || Number(current.task_id) !== meant) return { timer: await loadTimer(c.db, c.userId) };
    }
    const stopped = await finishTimer(c);
    return { timer: await loadTimer(c.db, c.userId), ...(stopped ? { tasks: await loadTasks(c.db, c.userId, 'id = $2', [stopped]) } : {}) };
  },
  async 'time.add'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const t = await loadTask(c.db, c.userId, id);
    if (op.minutes < 0 && t.trackedMin + op.minutes < 0) throw badRequest(`Only ${t.trackedMin} minutes are recorded on it.`);
    const end = c.now, start = new Date(c.now.getTime() - Math.abs(op.minutes) * 60_000);
    if (op.minutes > 0) {
      await c.db.query(`INSERT INTO time_entries (user_id, task_id, started_at, ended_at, source, note) VALUES ($1, $2, $3, $4, 'manual', $5)`, [c.userId, id, start.toISOString(), end.toISOString(), op.note ?? '']);
    } else {
      // a correction takes minutes off the latest entries, newest first (none goes below zero)
      let left = -op.minutes;
      const entries = await c.db.query<{ id: number; started_at: string; ended_at: string }>(
        `SELECT id, started_at, ended_at FROM time_entries WHERE task_id = $1 AND user_id = $2 AND ended_at IS NOT NULL ORDER BY ended_at DESC`, [id, c.userId]);
      for (const e of entries) {
        if (left <= 0) break;
        const len = (Date.parse(e.ended_at) - Date.parse(e.started_at)) / 60_000;
        const cut = Math.min(len, left);
        await c.db.query(`UPDATE time_entries SET ended_at = ended_at - make_interval(secs => $2) WHERE id = $1`, [e.id, cut * 60]);
        left -= cut;
      }
    }
    if (t.measure === 'duration' && t.target && !t.deletedAt) await addProgress(c, id, op.minutes, 'manual');
    return { tasks: await loadTasks(c.db, c.userId, 'id = $2', [id]) };
  },
};

/** A pause shortened or removed: routines it covered pick up again from now (no backlog for the paused time). */
async function resumeRoutines(c: OpCtx, pauseId: number) {
  const p = await c.db.one<{ routine_id: number | null; group_id: number | null }>(`SELECT routine_id, group_id FROM routine_pauses WHERE id = $1`, [pauseId]);
  if (!p) return;
  const ids = p.routine_id ? [p.routine_id]
    : (await c.db.query<{ id: number }>(`SELECT id FROM routines WHERE user_id = $1 AND deleted_at IS NULL AND ($2::bigint IS NULL OR group_id = $2)`, [c.userId, p.group_id])).map((x) => x.id);
  const u = await userTime(c.db, c.userId);
  for (const id of ids) {
    await c.db.query(`UPDATE routines SET materialized_through = least(materialized_through, $2) WHERE id = $1`, [id, c.now.toISOString()]);
    await materializeRoutine(c.db, c.userId, id, c.now, u);
  }
}

