// What each operation does on the server. Every handler runs inside the op's
// transaction, records its history under the op's id (so Undo is one step),
// and returns the records it changed.

import type { Db } from '../db/db';
import { badRequest, HttpError } from '../http';
import type { Conflict, Op, OpResult } from '../../shared/ops';
import { type Ref, type Task, type TaskChanges, TERMINAL, type ViewOptions } from '../../shared/tasks/model';
import { DEFAULT_NAV } from '../../shared/tasks/model';
import { type CustomField, type FieldValue, checkValue } from '../../shared/fields';
import { rankBetween } from '../../shared/rank';
import { type Actor, type Fields, record, sameValue } from '../activity/record';
import { recordCreated, undoBatch, writeWithHistory } from '../activity/undo';
import { loadAreas, loadFields, loadNav, loadNotes, loadPeople, loadProjects, loadSettings, loadTask, loadTasks, loadTemplates, loadViews, resolveChecklist, resolveRef, resolveSection } from '../tasks/load';
import { SPECS, resolveInstants } from '../tasks/specs';
import { loadGroups, loadPauses, loadRoutines } from '../routines/load';
import { logReply } from '../people/notes';
import { pinLinks } from '../calendar/propagate';
import { loadBlocks, loadCalendars, loadEvents, loadLinks } from '../calendar/load';
import { loadSuggestionStates } from '../intel/load';

export interface OpCtx { db: Db; userId: number; batchId: string; actor: Actor; now: Date }
export type Result = Omit<OpResult, 'id' | 'ok'>;

// ── tasks: from the shape the device sends to database columns ────────────

const COLUMN: Partial<Record<keyof TaskChanges, string>> = {
  title: 'title', description: 'description', status: 'status', priority: 'priority', necessity: 'necessity', channel: 'channel',
  parentId: 'parent_id', projectId: 'project_id', sectionId: 'section_id', areaId: 'area_id',
  scheduledDate: 'scheduled_date', scheduledTime: 'scheduled_time', durationMin: 'duration_min',
  deadlineDate: 'deadline_date', deadlineTime: 'deadline_time', availableDate: 'available_date', availableTime: 'available_time',
  estimateMin: 'estimate_min', waitingFor: 'waiting_for', rank: 'rank', startDate: 'start_date', endDate: 'end_date',
  expectedBy: 'expected_by', followUpDate: 'follow_up_date', followUpEveryDays: 'follow_up_every_days', notify: 'notify', kind: 'kind',
};

/** A field's value in comparable form: references resolved to ids, lists sorted. */
async function norm(c: OpCtx, field: string, v: unknown): Promise<unknown> {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const r = (table: 'tasks' | 'projects' | 'areas') => resolveRef(c.db, c.userId, table, v as Ref).catch(() => `missing:${String(v)}`);
  switch (field) {
    case 'parentId': return r('tasks');
    case 'projectId': return r('projects');
    case 'areaId': return r('areas');
    case 'sectionId': return typeof v === 'number' ? v : (await c.db.one<{ id: number }>(`SELECT s.id FROM project_sections s JOIN projects p ON p.id = s.project_id WHERE s.client_key = $1 AND p.user_id = $2`, [String(v).slice(2), c.userId]))?.id ?? `missing:${String(v)}`;
    case 'tags': return [...new Set((v as string[]).map((t) => t.trim().toLowerCase()))].sort();
    case 'people': {
      const out: string[] = [];
      for (const p of v as { personId: Ref; role: string }[]) out.push(`${await resolveRef(c.db, c.userId, 'people', p.personId).catch(() => 'missing')}:${p.role}`);
      return [...new Set(out)].sort();
    }
    default: return v;
  }
}

/** A field reference ("12" or "k:<key>") as the field's id, with its definition (live fields only). */
async function fieldDef(c: OpCtx, key: string): Promise<CustomField> {
  const id = await resolveRef(c.db, c.userId, 'custom_fields', /^\d+$/.test(key) ? Number(key) : (key as Ref));
  const [f] = await loadFields(c.db, c.userId, 'id = $2 AND deleted_at IS NULL', [id]);
  if (!f) throw badRequest('That field was removed. Refresh and try again.');
  return f;
}

/** Custom field values to set: each field resolved to its id and each value checked against its type (null clears). */
export async function checkedFields(c: OpCtx, patch: Record<string, unknown>): Promise<Record<string, FieldValue | null>> {
  const out: Record<string, FieldValue | null> = {};
  for (const [key, v] of Object.entries(patch)) {
    const f = await fieldDef(c, key);
    if (v === null) { out[String(f.id)] = null; continue; }
    const r = checkValue(f, v);
    if (!r.ok) throw badRequest(r.message);
    out[String(f.id)] = r.value;
  }
  return out;
}

/** Column values for a set of task changes. */
async function columns(c: OpCtx, changes: TaskChanges, current: Task | null): Promise<Fields> {
  const out: Fields = {};
  for (const [field, value] of Object.entries(changes) as [keyof TaskChanges, unknown][]) {
    if (value === undefined) continue;
    if (field === 'tags') { out.tags = value; continue; }
    if (field === 'fields') { out.fields = value; continue; }
    if (field === 'people') {
      const list: { personId: number; role: string }[] = [];
      for (const p of value as { personId: Ref; role: string }[]) list.push({ personId: await resolveRef(c.db, c.userId, 'people', p.personId), role: p.role });
      out.people = list;
      continue;
    }
    const col = COLUMN[field];
    if (!col) continue;
    if (value === null) { out[col] = null; continue; }
    if (field === 'parentId') out.parent_id = await resolveRef(c.db, c.userId, 'tasks', value as Ref);
    else if (field === 'projectId') out.project_id = await resolveRef(c.db, c.userId, 'projects', value as Ref);
    else if (field === 'areaId') out.area_id = await resolveRef(c.db, c.userId, 'areas', value as Ref);
    else if (field === 'sectionId') {
      const projectId = changes.projectId !== undefined ? out.project_id : current?.projectId;
      if (projectId == null) throw badRequest('Choose the project first, then a section in it.');
      out.section_id = await resolveSection(c.db, Number(projectId), value as Ref);
    } else if (field === 'notify') out.notify = JSON.stringify(value);
    else out[col] = value;
  }
  // moving to another project leaves the old project's section behind
  if (changes.projectId !== undefined && changes.sectionId === undefined && current && current.projectId !== null) {
    const newProject = out.project_id ?? null;
    if (newProject !== current.projectId) out.section_id = null;
  }
  // a terminal status needs its completion time, and leaving one clears it
  if (changes.status) {
    const was = current?.status;
    if (TERMINAL.has(changes.status) && !(was && TERMINAL.has(was))) out.completed_at = c.now.toISOString();
    if (!TERMINAL.has(changes.status)) out.completed_at = null;
    if (changes.status === 'waiting' && was !== 'waiting') out.waiting_since = c.now.toISOString();
  }
  // an unset date takes its time with it
  if (changes.scheduledDate === null) out.scheduled_time = null;
  if (changes.deadlineDate === null) out.deadline_time = null;
  if (changes.availableDate === null) out.available_time = null;
  return out;
}

const hasContext = (f: TaskChanges) => !!(f.projectId || f.areaId || f.scheduledDate || f.deadlineDate || f.availableDate || f.parentId || f.people?.length);

export async function createTask(c: OpCtx, key: string, fields: TaskChanges, source: string): Promise<number> {
  const existing = await c.db.one<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND idempotency_key = $2`, [c.userId, key]);
  if (existing) return existing.id;
  if (!fields.title) throw badRequest('A task needs a title.');
  const status = fields.status ?? (hasContext(fields) ? 'open' : 'inbox');
  const values = fields.fields ? Object.fromEntries(Object.entries(await checkedFields(c, fields.fields)).filter(([, v]) => v !== null)) : null;
  const vals = await columns(c, { ...fields, fields: undefined, status }, null);
  const { tags, people, ...cols } = vals;
  if (!cols.rank) {
    // after the last one at its level: two forms, so an index answers each (IS NOT DISTINCT FROM read every task)
    const last = cols.parent_id == null
      ? await c.db.one<{ rank: string }>(`SELECT max(rank) AS rank FROM tasks WHERE user_id = $1 AND parent_id IS NULL`, [c.userId])
      : await c.db.one<{ rank: string }>(`SELECT max(rank) AS rank FROM tasks WHERE user_id = $1 AND parent_id = $2`, [c.userId, cols.parent_id]);
    cols.rank = rankBetween(last?.rank ?? null, null);
  }
  const names = Object.keys(cols);
  const row = await c.db.one<{ id: number }>(
    `INSERT INTO tasks (user_id, idempotency_key, source, ${names.join(', ')}) VALUES ($1, $2, $3, ${names.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING id`,
    [c.userId, key, source, ...names.map((n) => cols[n])],
  );
  const id = row!.id;
  if (tags) await SPECS.task!.virtual!.tags!.write(c.db, id, tags, c.userId);
  if (people) await SPECS.task!.virtual!.people!.write(c.db, id, people, c.userId);
  if (values && Object.keys(values).length) await SPECS.task!.virtual!.fields!.write(c.db, id, values, c.userId);
  await resolveInstants(c.db, id, c.userId, c.now);
  await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'task', id });
  return id;
}

export async function updateTask(c: OpCtx, id: number, changes: TaskChanges, base: Record<string, unknown>, opts: { completeSubtasks?: boolean; fromLink?: boolean } = {}): Promise<{ conflicts: Conflict[]; touched: number[] }> {
  const current = await loadTask(c.db, c.userId, id);
  if (current.deletedAt) throw badRequest('That task is in the trash. Restore it first.');
  if (changes.kind !== undefined && current.kind === 'occurrence') throw badRequest('A routine’s occurrence can’t become a milestone. Keep it as a task first.');
  const apply: TaskChanges = {};
  const conflicts: Conflict[] = [];
  // custom fields: a change names only the fields it sets, and each is checked for a conflict on its own
  if (changes.fields) {
    const patch = await checkedFields(c, changes.fields);
    const seen = base.fields && typeof base.fields === 'object' ? await canonValues(c, base.fields as Record<string, unknown>) : null;
    const merged: Record<string, FieldValue> = { ...current.fields };
    let changedAny = false;
    for (const [id, mine] of Object.entries(patch)) {
      const theirs = current.fields[id] ?? null;
      if (sameValue(theirs, mine)) continue;
      if (seen && !sameValue(seen[id] ?? null, theirs)) { conflicts.push({ field: `fields.${id}`, mine, theirs }); continue; }
      if (mine === null) delete merged[id]; else merged[id] = mine;
      changedAny = true;
    }
    if (changedAny) apply.fields = merged;
  }
  for (const [field, mine] of Object.entries(changes) as [keyof TaskChanges, unknown][]) {
    if (mine === undefined || field === 'fields') continue;
    const cur = await norm(c, field, (current as unknown as Record<string, unknown>)[field]);
    const want = await norm(c, field, mine);
    if (sameValue(cur, want)) continue;
    if (field in base && !sameValue(await norm(c, field, base[field]), cur)) {
      conflicts.push({ field, mine, theirs: (current as unknown as Record<string, unknown>)[field] });
      continue;
    }
    (apply as Record<string, unknown>)[field] = mine;
  }
  const touched = [id];
  if (Object.keys(apply).length) {
    const vals = await columns(c, apply, current);
    const later = (a: string | null | undefined, b: string | null) => typeof a === 'string' && b !== null && a > b;
    const postponed = later(apply.scheduledDate, current.scheduledDate) || later(apply.deadlineDate, current.deadlineDate);
    const action = apply.status && TERMINAL.has(apply.status) && !TERMINAL.has(current.status) ? 'completed'
      : apply.status && !TERMINAL.has(apply.status) && TERMINAL.has(current.status) ? 'reopened' : 'updated';
    try {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, action, values: vals, extraSql: postponed ? 'times_postponed = times_postponed + 1' : undefined });
    } catch (err) {
      throw friendly(err);
    }
    // a reply finished: "Replied" in the person's log, in the same batch (one Undo takes both back)
    if (action === 'completed' && apply.status === 'done') await logReply(c, current);
    // a date you set yourself: the appointments it's tied to never move it again (Phase 6)
    if (!opts.fromLink) await pinLinks(c, id, Object.keys(apply) as (keyof TaskChanges)[]);
    if (opts.completeSubtasks && apply.status && TERMINAL.has(apply.status)) {
      const subs = await c.db.query<{ id: number }>(`SELECT id FROM tasks WHERE parent_id = $1 AND user_id = $2 AND deleted_at IS NULL AND completed_at IS NULL`, [id, c.userId]);
      for (const s of subs) {
        await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: s.id, action: 'completed', values: { status: apply.status, completed_at: c.now.toISOString() } });
        touched.push(s.id);
      }
    }
  }
  return { conflicts, touched };
}

/** A map of values keyed by field references, keyed by ids instead (references that no longer resolve are dropped). */
async function canonValues(c: OpCtx, m: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    const id = await resolveRef(c.db, c.userId, 'custom_fields', /^\d+$/.test(k) ? Number(k) : (k as Ref)).catch(() => null);
    if (id !== null) out[String(id)] = v;
  }
  return out;
}

/** Database refusals in plain words. */
function friendly(err: unknown): unknown {
  const e = err as { code?: string; message?: string };
  if (e?.code === '23514' && /cycle|own subtask/.test(e.message ?? '')) return badRequest('That would make a loop: a task can’t wait for (or sit under) something that waits for it.');
  if (e?.code === '23514' && /tasks_span_check/.test(e.message ?? '')) return badRequest('The end can’t come before the start.');
  if (e?.code === '23514' || e?.code === '23503') return badRequest('That change doesn’t fit with the rest of the task.');
  return err;
}

async function softDeleteTasks(c: OpCtx, ids: number[]): Promise<number[]> {
  // a task's subtasks go with it
  const all = await c.db.query<{ id: number }>(
    `WITH RECURSIVE tree(id) AS (SELECT id FROM tasks WHERE id = ANY($1::bigint[]) AND user_id = $2
       UNION SELECT t.id FROM tasks t JOIN tree ON t.parent_id = tree.id WHERE t.user_id = $2)
     SELECT tree.id FROM tree JOIN tasks t ON t.id = tree.id WHERE t.deleted_at IS NULL`, [ids, c.userId]);
  for (const { id } of all) {
    await c.db.query(`UPDATE tasks SET deleted_at = $3 WHERE id = $1 AND user_id = $2`, [id, c.userId, c.now.toISOString()]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'task', entityId: id, action: 'deleted' });
  }
  return all.map((r) => r.id);
}

// ── the handlers ──────────────────────────────────────────────────────────

export type Handlers = { [K in Op['type']]: (c: OpCtx, op: Extract<Op, { type: K }>) => Promise<Result> };
/** The ops server/routines/handlers.ts answers. */
export type RoutineOpType = Extract<Op['type'], `routine.${string}` | `group.${string}` | `pause.${string}` | 'occurrence.act' | 'progress.add' | `timer.${string}` | 'time.add'>;
/** The ops server/people/handlers.ts answers: notes, Nudge, area reviews. */
export type PeopleOpType = Extract<Op['type'], `note.${string}` | 'task.followedUp' | 'area.reviewed'>;
/** The ops server/projects/handlers.ts answers: custom fields, templates, the weekly review, attachments. */
export type ToolOpType = Extract<Op['type'], `field.${string}` | `template.${string}` | 'review.save' | `attachment.${string}`>;
/** The ops server/calendar/handlers.ts answers: appointments, links, time blocks, calendars. */
export type CalendarOpType = Extract<Op['type'], `event.${string}` | `link.${string}` | `block.${string}` | 'calendar.update'>;
/** The ops server/intel/handlers.ts answers: approved proposals, decisions about suggestions. */
export type IntelOpType = Extract<Op['type'], 'proposal.apply' | 'suggestion.act'>;

export const taskResult = async (c: OpCtx, ids: number[]): Promise<Result> => ({ tasks: await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]) });

/** The custom-field references in a view's grouping, sorting or options, as ids. */
async function viewRefs(c: OpCtx, v: { groupBy?: string; sort?: string; options?: ViewOptions }): Promise<Fields> {
  const out: Fields = {};
  const field = async (k: string) => `field:${await resolveRef(c.db, c.userId, 'custom_fields', /^\d+$/.test(k) ? Number(k) : (k as Ref))}`;
  if (v.groupBy !== undefined) out.group_by = v.groupBy.startsWith('field:') ? await field(v.groupBy.slice(6)) : v.groupBy;
  if (v.sort !== undefined) out.sort = v.sort.startsWith('field:') ? await field(v.sort.slice(6)) : v.sort;
  if (v.options !== undefined) {
    const cardFields: number[] = [];
    for (const r of v.options.cardFields ?? []) cardFields.push(await resolveRef(c.db, c.userId, 'custom_fields', r));
    out.options = JSON.stringify({ ...v.options, ...(v.options.cardFields ? { cardFields } : {}) });
  }
  return out;
}

/** A project's custom field references, as ids. */
async function fieldIds(c: OpCtx, refs: Ref[]): Promise<number[]> {
  const out: number[] = [];
  for (const r of refs) { const id = await resolveRef(c.db, c.userId, 'custom_fields', r); if (!out.includes(id)) out.push(id); }
  return out;
}

export const TASK_HANDLERS: Omit<Handlers, RoutineOpType | PeopleOpType | ToolOpType | CalendarOpType | IntelOpType> = {
  async 'task.create'(c, op) {
    const id = await createTask(c, op.key, op.fields, 'quick_add');
    return taskResult(c, [id]);
  },
  async 'task.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'tasks', op.ref);
    const r = await updateTask(c, id, op.changes, op.base, { completeSubtasks: op.completeSubtasks });
    // a "Replied" note this made comes back with it
    const notes = op.changes.status === 'done' ? await loadNotes(c.db, c.userId, `task_id = $2 AND kind = 'replied' AND created_at = $3`, [id, c.now.toISOString()]) : [];
    return { ...(await taskResult(c, r.touched)), ...(notes.length ? { notes } : {}), conflicts: r.conflicts.length ? r.conflicts : undefined };
  },
  async 'task.bulkCreate'(c, op) {
    const byKey = new Map<string, number>();
    for (const item of op.items) {
      const parentId = item.parentKey ? byKey.get(item.parentKey) ?? await resolveRef(c.db, c.userId, 'tasks', `k:${item.parentKey}`) : undefined;
      const id = await createTask(c, item.key, { ...item.fields, ...(parentId ? { parentId } : {}) }, 'bulk');
      byKey.set(item.key, id);
    }
    return taskResult(c, [...byKey.values()]);
  },
  async 'task.bulkUpdate'(c, op) {
    const touched: number[] = [];
    const conflicts: Conflict[] = [];
    for (const ref of op.refs) {
      const id = await resolveRef(c.db, c.userId, 'tasks', ref);
      const r = await updateTask(c, id, op.changes, op.bases[String(ref)] ?? {});
      touched.push(...r.touched);
      conflicts.push(...r.conflicts.map((x) => ({ ...x, field: `${String(ref)}.${x.field}` })));
    }
    return { ...(await taskResult(c, touched)), conflicts: conflicts.length ? conflicts : undefined };
  },
  async 'task.updateEach'(c, op) {
    const touched: number[] = [];
    const conflicts: Conflict[] = [];
    for (const item of op.items) {
      const id = await resolveRef(c.db, c.userId, 'tasks', item.ref);
      const r = await updateTask(c, id, item.changes, item.base);
      touched.push(...r.touched);
      conflicts.push(...r.conflicts.map((x) => ({ ...x, field: `${String(item.ref)}.${x.field}` })));
    }
    return { ...(await taskResult(c, [...new Set(touched)])), conflicts: conflicts.length ? conflicts : undefined };
  },
  async 'task.delete'(c, op) {
    const ids: number[] = [];
    for (const ref of op.refs) ids.push(await resolveRef(c.db, c.userId, 'tasks', ref));
    const gone = await softDeleteTasks(c, ids);
    return { removed: gone.map(String), tasks: await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [gone]) };
  },
  async 'task.restore'(c, op) {
    const ids: number[] = [];
    for (const ref of op.refs) {
      const id = await resolveRef(c.db, c.userId, 'tasks', ref);
      const rows = await c.db.query(`UPDATE tasks SET deleted_at = NULL WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL RETURNING id`, [id, c.userId]);
      if (rows.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'task', entityId: id, action: 'restored' });
      ids.push(id);
    }
    return taskResult(c, ids);
  },
  async 'checklist.add'(c, op) {
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const existing = await c.db.one(`SELECT id FROM checklist_items WHERE task_id = $1 AND client_key = $2`, [taskId, op.key]);
    if (!existing) {
      const row = await c.db.one<{ id: number }>(`INSERT INTO checklist_items (task_id, client_key, text, rank) VALUES ($1, $2, $3, $4) RETURNING id`, [taskId, op.key, op.text, op.rank]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'checklist_item', id: row!.id });
    }
    return taskResult(c, [taskId]);
  },
  async 'checklist.update'(c, op) {
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const id = await resolveChecklist(c.db, taskId, op.ref);
    const cur = await c.db.one<{ text: string; done: boolean; rank: string }>(`SELECT text, done_at IS NOT NULL AS done, rank FROM checklist_items WHERE id = $1`, [id]);
    const values: Fields = {};
    const conflicts: Conflict[] = [];
    for (const [k, mine] of Object.entries(op.changes)) {
      const theirs = cur![k as 'text' | 'done' | 'rank'];
      if (sameValue(theirs, mine)) continue;
      if (k in op.base && !sameValue(op.base[k], theirs)) { conflicts.push({ field: `checklist.${k}`, mine, theirs }); continue; }
      if (k === 'done') values.done_at = mine ? c.now.toISOString() : null;
      else values[k] = mine;
    }
    if (Object.keys(values).length) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'checklist_item', id, values });
    return { ...(await taskResult(c, [taskId])), conflicts: conflicts.length ? conflicts : undefined };
  },
  async 'checklist.delete'(c, op) {
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const id = await resolveChecklist(c.db, taskId, op.ref);
    const rows = await c.db.query(`UPDATE checklist_items SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [id]);
    if (rows.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'checklist_item', entityId: id, action: 'deleted' });
    return taskResult(c, [taskId]);
  },
  async 'dependency.add'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const dep = await resolveRef(c.db, c.userId, 'tasks', op.dependsOnRef);
    if (id === dep) throw badRequest('A task can’t wait for itself.');
    const deps = (await loadTask(c.db, c.userId, id)).dependsOn.map(Number);
    if (!deps.includes(dep)) {
      try {
        await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, values: { depends_on: [...deps, dep] } });
      } catch (err) { throw friendly(err); }
    }
    return taskResult(c, [id]);
  },
  async 'dependency.remove'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const dep = await resolveRef(c.db, c.userId, 'tasks', op.dependsOnRef);
    const deps = (await loadTask(c.db, c.userId, id)).dependsOn.map(Number);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id, values: { depends_on: deps.filter((d) => d !== dep) } });
    return taskResult(c, [id]);
  },

  async 'project.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM projects WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      if (!op.fields.name) throw badRequest('A project needs a name.');
      const areaId = op.fields.areaId ? await resolveRef(c.db, c.userId, 'areas', op.fields.areaId) : null;
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM projects WHERE user_id = $1`, [c.userId]);
      row = await c.db.one<{ id: number }>(
        `INSERT INTO projects (user_id, client_key, name, area_id, outcome, start_date, deadline_date, status, rank, health, fields) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [c.userId, op.key, op.fields.name, areaId, op.fields.outcome ?? '', op.fields.startDate ?? null, op.fields.deadlineDate ?? null, op.fields.status ?? 'active',
          op.fields.rank ?? rankBetween(last?.rank ?? null, null), op.fields.health ? JSON.stringify(op.fields.health) : null, JSON.stringify(await fieldIds(c, op.fields.fieldIds ?? []))]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'project', id: row!.id });
    }
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [row!.id]) };
  },
  async 'project.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'projects', op.ref);
    const values: Fields = {};
    const conflicts: Conflict[] = [];
    const [cur] = await loadProjects(c.db, c.userId, 'id = $2', [id]);
    for (const [k, mine] of Object.entries(op.changes)) {
      const theirs = (cur as unknown as Record<string, unknown>)[k];
      if (k !== 'areaId' && k !== 'archived' && sameValue(theirs, mine)) continue;
      if (k in op.base && !sameValue(op.base[k], theirs)) { conflicts.push({ field: `project.${k}`, mine, theirs }); continue; }
      if (k === 'areaId') values.area_id = mine == null ? null : await resolveRef(c.db, c.userId, 'areas', mine as Ref);
      else if (k === 'deadlineDate') values.deadline_date = mine;
      else if (k === 'startDate') values.start_date = mine;
      else if (k === 'health') values.health = mine;
      else if (k === 'fieldIds') values.fields = await fieldIds(c, mine as Ref[]);
      else if (k === 'status') { values.status = mine; values.completed_at = mine === 'done' ? c.now.toISOString() : null; }
      else if (k === 'archived') { if (!!cur?.archivedAt !== mine) values.archived_at = mine ? c.now.toISOString() : null; }
      else values[k] = mine;
    }
    const tasks: number[] = [];
    if (Object.keys(values).length) {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'project', id, values });
      // a recurring project finished: its occurrence is done too, in the same step
      if (values.status === 'done') {
        const occ = await c.db.query<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND spawned_project_id = $2 AND completed_at IS NULL AND deleted_at IS NULL`, [c.userId, id]);
        for (const o of occ) {
          await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: o.id, action: 'completed', values: { status: 'done', completed_at: c.now.toISOString() } });
          tasks.push(o.id);
        }
      }
    }
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [id]), ...(tasks.length ? await taskResult(c, tasks) : {}), conflicts: conflicts.length ? conflicts : undefined };
  },
  async 'project.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'projects', op.ref);
    const tasks = await c.db.query<{ id: number }>(`SELECT id FROM tasks WHERE project_id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, c.userId]);
    const gone = await softDeleteTasks(c, tasks.map((t) => t.id));
    await c.db.query(`UPDATE projects SET deleted_at = now() WHERE id = $1 AND user_id = $2`, [id, c.userId]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'project', entityId: id, action: 'deleted' });
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [id]), removed: gone.map(String), tasks: await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [gone]) };
  },
  async 'section.create'(c, op) {
    const projectId = await resolveRef(c.db, c.userId, 'projects', op.projectRef);
    let row = await c.db.one<{ id: number }>(`SELECT id FROM project_sections WHERE project_id = $1 AND client_key = $2`, [projectId, op.key]);
    if (!row) {
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM project_sections WHERE project_id = $1`, [projectId]);
      row = await c.db.one<{ id: number }>(`INSERT INTO project_sections (project_id, client_key, name, rank) VALUES ($1, $2, $3, $4) RETURNING id`,
        [projectId, op.key, op.fields.name ?? 'Section', op.fields.rank ?? rankBetween(last?.rank ?? null, null)]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'section', id: row!.id });
    }
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [projectId]) };
  },
  async 'section.update'(c, op) {
    const projectId = await resolveRef(c.db, c.userId, 'projects', op.projectRef);
    const id = await resolveSection(c.db, projectId, op.ref);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'section', id, values: op.changes as Fields });
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [projectId]) };
  },
  async 'section.delete'(c, op) {
    const projectId = await resolveRef(c.db, c.userId, 'projects', op.projectRef);
    const id = await resolveSection(c.db, projectId, op.ref);
    const tasks = await c.db.query<{ id: number }>(`SELECT id FROM tasks WHERE section_id = $1 AND user_id = $2`, [id, c.userId]);
    for (const t of tasks) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: t.id, values: { section_id: null } });
    await c.db.query(`UPDATE project_sections SET deleted_at = now() WHERE id = $1`, [id]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'section', entityId: id, action: 'deleted' });
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [projectId]), ...(await taskResult(c, tasks.map((t) => t.id))) };
  },
  async 'area.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM areas WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM areas WHERE user_id = $1`, [c.userId]);
      row = await c.db.one<{ id: number }>(`INSERT INTO areas (user_id, client_key, name, color, rank, standard, review_every_days) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [c.userId, op.key, op.fields.name ?? 'Area', op.fields.color ?? '#9D89EF', op.fields.rank ?? rankBetween(last?.rank ?? null, null), op.fields.standard ?? '', op.fields.reviewEveryDays ?? null]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'area', id: row!.id });
    }
    return { areas: await loadAreas(c.db, c.userId, 'id = $2', [row!.id]) };
  },
  async 'area.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'areas', op.ref);
    const { archived, reviewEveryDays, ...rest } = op.changes;
    const values: Fields = { ...rest };
    if (archived !== undefined) values.archived_at = archived ? c.now.toISOString() : null;
    if (reviewEveryDays !== undefined) values.review_every_days = reviewEveryDays;
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'area', id, values });
    return { areas: await loadAreas(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'area.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'areas', op.ref);
    await c.db.query(`UPDATE areas SET deleted_at = now() WHERE id = $1 AND user_id = $2`, [id, c.userId]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'area', entityId: id, action: 'deleted' });
    return { areas: await loadAreas(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'person.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM people WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      row = await c.db.one<{ id: number }>(
        `INSERT INTO people (user_id, client_key, name, relationship, preferred_channel, category, notes, keep_in_touch_days, contacts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [c.userId, op.key, op.fields.name ?? 'Someone', op.fields.relationship ?? '', op.fields.preferredChannel ?? null, op.fields.category ?? null, op.fields.about ?? '', op.fields.keepInTouchDays ?? null,
          JSON.stringify(op.fields.contacts ?? [])]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'person', id: row!.id });
    }
    return { people: await loadPeople(c.db, c.userId, 'id = $2', [row!.id]) };
  },
  async 'person.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'people', op.ref);
    const values: Fields = {};
    if (op.changes.name !== undefined) values.name = op.changes.name;
    if (op.changes.relationship !== undefined) values.relationship = op.changes.relationship;
    if (op.changes.preferredChannel !== undefined) values.preferred_channel = op.changes.preferredChannel;
    if (op.changes.category !== undefined) values.category = op.changes.category;
    if (op.changes.about !== undefined) values.notes = op.changes.about;
    if (op.changes.keepInTouchDays !== undefined) values.keep_in_touch_days = op.changes.keepInTouchDays;
    if (op.changes.contacts !== undefined) values.contacts = op.changes.contacts;
    if (op.changes.archived !== undefined) values.archived_at = op.changes.archived ? c.now.toISOString() : null;
    if (values.archived_at !== undefined && (await c.db.one<{ self: boolean }>(`SELECT is_self AS self FROM people WHERE id = $1`, [id]))?.self) throw badRequest('You can’t archive yourself.');
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'person', id, values });
    return { people: await loadPeople(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'view.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM saved_views WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM saved_views WHERE user_id = $1`, [c.userId]);
      const refs = await viewRefs(c, { groupBy: op.fields.groupBy ?? 'none', sort: op.fields.sort ?? 'smart', options: op.fields.options ?? {} });
      const projectId = op.fields.projectId ? await resolveRef(c.db, c.userId, 'projects', op.fields.projectId) : null;
      row = await c.db.one<{ id: number }>(
        `INSERT INTO saved_views (user_id, client_key, name, query, group_by, sort, pinned, rank, layout, project_id, options) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [c.userId, op.key, op.fields.name ?? 'View', op.fields.query ?? '', refs.group_by, refs.sort, op.fields.pinned ?? !projectId, op.fields.rank ?? rankBetween(last?.rank ?? null, null),
          op.fields.layout ?? 'list', projectId, refs.options]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'view', id: row!.id });
    }
    return { views: await loadViews(c.db, c.userId, 'id = $2', [row!.id]) };
  },
  async 'view.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'saved_views', op.ref);
    const { groupBy, sort, options, projectId, ...rest } = op.changes;
    const values: Fields = { ...rest, ...(await viewRefs(c, { groupBy, sort, options })) };
    if (projectId !== undefined) values.project_id = projectId === null ? null : await resolveRef(c.db, c.userId, 'projects', projectId);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'view', id, values });
    return { views: await loadViews(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'view.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'saved_views', op.ref);
    await c.db.query(`UPDATE saved_views SET deleted_at = now() WHERE id = $1 AND user_id = $2`, [id, c.userId]);
    await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'view', entityId: id, action: 'deleted' });
    return { views: await loadViews(c.db, c.userId, 'id = $2', [id]) };
  },
  async 'nav.set'(c, op) {
    const nav = { ...DEFAULT_NAV, ...op.nav };
    await c.db.query(`INSERT INTO user_settings (user_id, key, value) VALUES ($1, 'nav', $2) ON CONFLICT (user_id, key) DO UPDATE SET value = $2, updated_at = now()`, [c.userId, JSON.stringify(nav)]);
    return { nav: await loadNav(c.db, c.userId) };
  },
  async 'setting.set'(c, op) {
    const { key } = op.setting;
    let value: unknown = op.setting.value;
    // your priorities name tasks: kept as their ids (a device's "k:" references resolved)
    if (op.setting.key === 'priorities' && op.setting.value) {
      const refs: number[] = [];
      for (const r of op.setting.value.refs) refs.push(await resolveRef(c.db, c.userId, 'tasks', r));
      value = { date: op.setting.value.date, refs };
    }
    if (value === null) await c.db.query(`DELETE FROM user_settings WHERE user_id = $1 AND key = $2`, [c.userId, key]);
    else await c.db.query(`INSERT INTO user_settings (user_id, key, value) VALUES ($1, $2, $3) ON CONFLICT (user_id, key) DO UPDATE SET value = $3, updated_at = now()`, [c.userId, key, JSON.stringify(value)]);
    const all = await loadSettings(c.db, c.userId);
    return { settings: { [key]: all[key] } };
  },
  async undo(c, op) {
    const r = await undoBatch(c.db, c.userId, op.batchId, c.actor, c.batchId);
    const ids = (kind: string) => r.touched.filter((x) => x.entity === kind).map((x) => x.id);
    const checklistTasks = ids('checklist_item').length
      ? (await c.db.query<{ task_id: number }>(`SELECT DISTINCT task_id FROM checklist_items WHERE id = ANY($1::bigint[])`, [ids('checklist_item')])).map((x) => Number(x.task_id)) : [];
    const progressTasks = ids('progress_entry').length
      ? (await c.db.query<{ task_id: number }>(`SELECT DISTINCT task_id FROM progress_entries WHERE id = ANY($1::bigint[])`, [ids('progress_entry')])).map((x) => Number(x.task_id)) : [];
    const files = ids('attachment').length
      ? await c.db.query<{ task_id: number | null; project_id: number | null }>(`SELECT task_id, project_id FROM attachments WHERE id = ANY($1::bigint[]) AND user_id = $2`, [ids('attachment'), c.userId]) : [];
    const taskIds = [...new Set([...ids('task'), ...checklistTasks, ...progressTasks, ...files.filter((f) => f.task_id != null).map((f) => Number(f.task_id))])];
    const projectIds = [...new Set([...ids('project'), ...files.filter((f) => f.project_id != null).map((f) => Number(f.project_id))])];
    const ruleRoutines = ids('routine_rule').length
      ? (await c.db.query<{ routine_id: number }>(`SELECT DISTINCT routine_id FROM routine_rules WHERE id = ANY($1::bigint[])`, [ids('routine_rule')])).map((x) => Number(x.routine_id)) : [];
    const routineIds = [...new Set([...ids('routine'), ...ruleRoutines])];
    return {
      routines: routineIds.length ? await loadRoutines(c.db, c.userId, 'id = ANY($2::bigint[])', [routineIds]) : undefined,
      groups: ids('routine_group').length ? await loadGroups(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('routine_group')]) : undefined,
      pauses: ids('pause').length ? await loadPauses(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('pause')]) : undefined,
      undo: { undone: r.undone, skipped: r.skipped },
      tasks: taskIds.length ? await loadTasks(c.db, c.userId, 'id = ANY($2::bigint[])', [taskIds]) : undefined,
      projects: projectIds.length ? await loadProjects(c.db, c.userId, 'id = ANY($2::bigint[])', [projectIds]) : undefined,
      areas: ids('area').length ? await loadAreas(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('area')]) : undefined,
      people: ids('person').length ? await loadPeople(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('person')]) : undefined,
      views: ids('view').length ? await loadViews(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('view')]) : undefined,
      fields: ids('custom_field').length ? await loadFields(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('custom_field')]) : undefined,
      templates: ids('template').length ? await loadTemplates(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('template')]) : undefined,
      events: ids('event').length ? await loadEvents(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('event')]) : undefined,
      links: ids('link').length ? await loadLinks(c.db, c.userId, 'l.id = ANY($2::bigint[])', [ids('link')]) : undefined,
      blocks: ids('block').length ? await loadBlocks(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('block')]) : undefined,
      calendars: ids('calendar').length ? await loadCalendars(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('calendar')]) : undefined,
      suggestionStates: ids('suggestion').length ? await loadSuggestionStates(c.db, c.userId, 'id = ANY($2::bigint[])', [ids('suggestion')]) : undefined,
    };
  },
};

export function isClientError(err: unknown): err is HttpError {
  return err instanceof HttpError && err.status >= 400 && err.status < 500;
}
