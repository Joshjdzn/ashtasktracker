// Reading routines (with their rule versions), groups, pauses and the running
// timer as the API sends them. Every query is scoped by user_id.

import type { Db } from '../db/db';
import type { Ref, Routine, RoutineGroup, RoutinePause, RuleVersionRecord, RunningTimer, Status } from '../../shared/tasks/model';
import type { RuleSpec } from '../../shared/recurrence/rule';
import { notFound } from '../http';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null ? null : Number(v));

export const ROUTINE_COLUMNS = `id, client_key, title, description, group_id, area_id, project_id, preset, status, priority, necessity, channel,
  missed_policy, template, estimate_min, last_completed_at, rank, created_at, updated_at, deleted_at, version, notify, person_id, prep_for, origin_date, creates, template_id, carry_cap`;

export function ruleRecord(r: Row): RuleVersionRecord {
  return {
    id: Number(r.id), key: str(r.client_key), layer: r.layer as 'base' | 'override', effectiveFrom: String(r.effective_from),
    effectiveUntil: str(r.effective_until), spec: (typeof r.spec === 'string' ? JSON.parse(r.spec) : r.spec) as RuleSpec,
  };
}

/** Routines matching a WHERE (on `routines`, $1 = user id), with their live rule versions. */
export async function loadRoutines(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Routine[]> {
  const rows = await db.query<Row>(`SELECT ${ROUTINE_COLUMNS} FROM routines WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  if (!rows.length) return [];
  const rules = await db.query<Row>(
    `SELECT id, client_key, routine_id, layer, effective_from, effective_until, spec FROM routine_rules
      WHERE routine_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY effective_from, id`, [rows.map((r) => Number(r.id))]);
  const lasts = await db.query<Row>(
    `SELECT DISTINCT ON (routine_id) routine_id, occurrence_key, scheduled_date, completed_at, status FROM tasks
      WHERE routine_id = ANY($1::bigint[]) AND occurrence_key LIKE 'n:%' ORDER BY routine_id, (substr(occurrence_key, 3))::int DESC`, [rows.map((r) => Number(r.id))]);
  const lastOf = new Map(lasts.map((x) => [Number(x.routine_id), { key: String(x.occurrence_key), date: String(x.scheduled_date), completedAt: str(x.completed_at), status: x.status as Status }]));
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), title: String(r.title), description: String(r.description),
    groupId: num(r.group_id), areaId: num(r.area_id), projectId: num(r.project_id), preset: r.preset as Routine['preset'],
    status: r.status as Routine['status'], priority: r.priority as Routine['priority'], necessity: r.necessity as Routine['necessity'],
    channel: (r.channel as Routine['channel']) ?? null, missedPolicy: r.missed_policy as Routine['missedPolicy'],
    template: (typeof r.template === 'string' ? JSON.parse(r.template) : r.template) as Routine['template'], estimateMin: num(r.estimate_min),
    notify: (r.notify as Routine['notify']) ?? null,
    personId: num(r.person_id), prepFor: num(r.prep_for), originDate: str(r.origin_date),
    creates: r.creates === 'project' ? 'project' : 'task', templateId: num(r.template_id), carryCap: num(r.carry_cap),
    rules: rules.filter((x) => Number(x.routine_id) === Number(r.id)).map(ruleRecord),
    lastCompletedAt: str(r.last_completed_at), lastOccurrence: lastOf.get(Number(r.id)) ?? null, rank: String(r.rank), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    deletedAt: str(r.deleted_at), version: Number(r.version),
  }));
}

export async function loadRoutine(db: Db, userId: number, id: number): Promise<Routine> {
  const [r] = await loadRoutines(db, userId, 'id = $2', [id]);
  if (!r) throw notFound('That routine');
  return r;
}

export async function loadGroups(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<RoutineGroup[]> {
  const rows = await db.query<Row>(`SELECT id, client_key, name, color, rank, deleted_at, updated_at FROM routine_groups WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  return rows.map((r) => ({ id: Number(r.id), key: str(r.client_key), name: String(r.name), color: str(r.color), rank: String(r.rank), deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at) }));
}

export async function loadPauses(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<RoutinePause[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, routine_id, group_id, starts_on, ends_on, reason, except_routines, deleted_at, updated_at FROM routine_pauses
      WHERE user_id = $1 AND (${where}) ORDER BY starts_on, id`, [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), routineId: num(r.routine_id), groupId: num(r.group_id), startsOn: String(r.starts_on), endsOn: String(r.ends_on),
    reason: String(r.reason), exceptRoutines: ((r.except_routines as unknown[]) ?? []).map(Number) as Ref[], deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadTimer(db: Db, userId: number): Promise<RunningTimer | null> {
  const r = await db.one<Row>(`SELECT id, task_id, started_at FROM time_entries WHERE user_id = $1 AND ended_at IS NULL`, [userId]);
  return r ? { id: Number(r.id), taskId: Number(r.task_id), startedAt: String(r.started_at) } : null;
}

type RefTable = 'routines' | 'routine_groups' | 'routine_pauses';
const WHAT: Record<RefTable, string> = { routines: 'That routine', routine_groups: 'That group', routine_pauses: 'That pause' };

/** A server id, or "k:<key>" for a row a device made, checked to belong to this user. */
export async function resolveRoutineRef(db: Db, userId: number, table: RefTable, ref: Ref): Promise<number> {
  const row = typeof ref === 'number'
    ? await db.one<{ id: number }>(`SELECT id FROM ${table} WHERE id = $1 AND user_id = $2`, [ref, userId])
    : await db.one<{ id: number }>(`SELECT id FROM ${table} WHERE client_key = $1 AND user_id = $2`, [ref.slice(2), userId]);
  if (!row) throw notFound(WHAT[table]);
  return row.id;
}
