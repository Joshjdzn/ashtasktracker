// Reading tasks and the library (projects, areas, people, views) as the records
// the API sends: a task with its checklist, people, tags and dependencies.
// Every query is scoped by user_id.

import type { Db } from '../db/db';
import type { Area, Attachment, ChecklistItem, Contact, NavPrefs, Note, Person, Project, Ref, Review, Role, SavedView, SyncedSettings, Task, TaskPerson } from '../../shared/tasks/model';
import type { CustomField, FieldValue } from '../../shared/fields';
import type { Template } from '../../shared/templates/model';
import { DEFAULT_NAV, NO_SETTINGS, parseRef } from '../../shared/tasks/model';
import { notFound } from '../http';

type Row = Record<string, unknown>;
const hhmm = (v: unknown) => (typeof v === 'string' ? v.slice(0, 5) : null);
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null ? null : Number(v));

export const TASK_COLUMNS = `id, idempotency_key, title, description, status, priority, necessity, channel, parent_id, project_id, section_id, area_id,
  scheduled_date, scheduled_time, duration_min, deadline_date, deadline_time, available_date, available_time, start_date, end_date, estimate_min,
  waiting_for, waiting_since, expected_by, first_due_date, follow_up_date, follow_up_every_days, notify, rank, source, times_postponed, completed_at, created_at, updated_at, deleted_at, version,
  kind, routine_id, occurrence_key, slot_label, window_start, window_end, measure, target_amount, stretch_amount, unit,
  progress_amount, missed_count, detached, spawned_project_id, decided_at`;

const attachmentOf = (r: Row): Attachment => ({ id: Number(r.id), key: str(r.client_key), name: String(r.filename), mime: String(r.mime), size: Number(r.size_bytes), createdAt: String(r.created_at) });

/** Load tasks matching a WHERE clause (on `tasks`, with $1 = user id) with their children. */
export async function loadTasks(db: Db, userId: number, where: string, params: unknown[] = []): Promise<Task[]> {
  const rows = await db.query<Row>(`SELECT ${TASK_COLUMNS} FROM tasks WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const [checklist, people, tags, deps, tracked, values, files] = await Promise.all([
    db.query<Row>(`SELECT id, client_key, task_id, text, done_at, rank FROM checklist_items WHERE task_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY rank, id`, [ids]),
    db.query<Row>(`SELECT task_id, person_id, role FROM task_people WHERE task_id = ANY($1::bigint[]) ORDER BY created_at`, [ids]),
    db.query<Row>(`SELECT tt.task_id, t.name FROM task_tags tt JOIN tags t ON t.id = tt.tag_id WHERE tt.task_id = ANY($1::bigint[]) ORDER BY lower(t.name)`, [ids]),
    db.query<Row>(`SELECT task_id, depends_on_id FROM task_dependencies WHERE task_id = ANY($1::bigint[]) ORDER BY created_at`, [ids]),
    db.query<Row>(`SELECT task_id, round(sum(extract(epoch FROM (ended_at - started_at))) / 60)::int8 AS m FROM time_entries
                    WHERE task_id = ANY($1::bigint[]) AND ended_at IS NOT NULL GROUP BY task_id`, [ids]),
    db.query<Row>(`SELECT task_id, field_id, value FROM task_field_values WHERE task_id = ANY($1::bigint[])`, [ids]),
    db.query<Row>(`SELECT id, client_key, task_id, filename, mime, size_bytes, created_at FROM attachments WHERE task_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY created_at, id`, [ids]),
  ]);
  const fieldValues = new Map<number, Record<string, FieldValue>>();
  for (const v of values) {
    const k = Number(v.task_id);
    if (!fieldValues.has(k)) fieldValues.set(k, {});
    fieldValues.get(k)![String(Number(v.field_id))] = v.value as FieldValue;
  }
  const minutes = new Map(tracked.map((r) => [Number(r.task_id), Number(r.m)]));
  const group = <T>(list: Row[], key: string, map: (r: Row) => T) => {
    const m = new Map<number, T[]>();
    for (const r of list) {
      const k = Number(r[key]);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(map(r));
    }
    return m;
  };
  const cl = group<ChecklistItem>(checklist, 'task_id', (r) => ({ id: Number(r.id), key: str(r.client_key), text: String(r.text), done: r.done_at != null, rank: String(r.rank) }));
  const pp = group<TaskPerson>(people, 'task_id', (r) => ({ personId: Number(r.person_id), role: r.role as Role }));
  const tg = group<string>(tags, 'task_id', (r) => String(r.name));
  const dp = group<Ref>(deps, 'task_id', (r) => Number(r.depends_on_id));
  const at = group<Attachment>(files, 'task_id', attachmentOf);
  return rows.map((r) => {
    const id = Number(r.id);
    return {
      id, key: str(r.idempotency_key), title: String(r.title), description: String(r.description), status: r.status as Task['status'], priority: r.priority as Task['priority'],
      necessity: (r.necessity as Task['necessity']) ?? null, channel: (r.channel as Task['channel']) ?? null,
      parentId: r.parent_id == null ? null : Number(r.parent_id), projectId: r.project_id == null ? null : Number(r.project_id),
      sectionId: r.section_id == null ? null : Number(r.section_id), areaId: r.area_id == null ? null : Number(r.area_id),
      scheduledDate: str(r.scheduled_date), scheduledTime: hhmm(r.scheduled_time), durationMin: r.duration_min == null ? null : Number(r.duration_min),
      deadlineDate: str(r.deadline_date), deadlineTime: hhmm(r.deadline_time), availableDate: str(r.available_date), availableTime: hhmm(r.available_time),
      startDate: str(r.start_date), endDate: str(r.end_date),
      estimateMin: r.estimate_min == null ? null : Number(r.estimate_min), waitingFor: str(r.waiting_for),
      waitingSince: str(r.waiting_since), expectedBy: str(r.expected_by), firstDueDate: str(r.first_due_date), followUpDate: str(r.follow_up_date),
      followUpEveryDays: num(r.follow_up_every_days), trackedMin: minutes.get(id) ?? 0, notify: (r.notify as Task['notify']) ?? null,
      tags: tg.get(id) ?? [], people: pp.get(id) ?? [], checklist: cl.get(id) ?? [], dependsOn: dp.get(id) ?? [], fields: fieldValues.get(id) ?? {}, attachments: at.get(id) ?? [],
      rank: String(r.rank), source: String(r.source), timesPostponed: Number(r.times_postponed),
      completedAt: str(r.completed_at), createdAt: String(r.created_at), updatedAt: String(r.updated_at), deletedAt: str(r.deleted_at), version: Number(r.version),
      kind: r.kind === 'occurrence' ? 'occurrence' : r.kind === 'milestone' ? 'milestone' : 'task', routineId: r.routine_id == null ? null : Number(r.routine_id), occurrenceKey: str(r.occurrence_key),
      slotLabel: str(r.slot_label), windowStart: str(r.window_start), windowEnd: str(r.window_end), measure: (r.measure as Task['measure']) ?? 'check',
      target: num(r.target_amount), stretch: num(r.stretch_amount), unit: str(r.unit), progress: Number(r.progress_amount ?? 0),
      missedCount: Number(r.missed_count ?? 0), detached: Boolean(r.detached),
      spawnedProjectId: num(r.spawned_project_id), decidedAt: str(r.decided_at),
    };
  });
}

/** The small settings that travel with your data (overview layout, tomorrow's priorities, the last review, project health thresholds). */
export async function loadSettings(db: Db, userId: number): Promise<SyncedSettings> {
  const rows = await db.query<{ key: string; value: unknown }>(`SELECT key, value FROM user_settings WHERE user_id = $1 AND key IN ('overview', 'priorities', 'reviewedOn', 'projectHealth', 'availability', 'calendar')`, [userId]);
  const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null; // jsonb arrives parsed (pg and PGlite alike)
  return {
    ...NO_SETTINGS, overview: get('overview') as SyncedSettings['overview'], priorities: get('priorities') as SyncedSettings['priorities'], reviewedOn: get('reviewedOn') as string | null,
    projectHealth: get('projectHealth') as SyncedSettings['projectHealth'],
    availability: get('availability') as SyncedSettings['availability'], calendar: get('calendar') as SyncedSettings['calendar'],
  };
}

export async function loadTask(db: Db, userId: number, id: number): Promise<Task> {
  const [t] = await loadTasks(db, userId, 'id = $2', [id]);
  if (!t) throw notFound('That task');
  return t;
}

export async function loadProjects(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Project[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, name, area_id, status, outcome, start_date, deadline_date, rank, completed_at, archived_at, health, fields, template_id, template_version, deleted_at, updated_at FROM projects
      WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const [sections, files] = await Promise.all([
    db.query<Row>(`SELECT id, client_key, project_id, name, rank FROM project_sections WHERE project_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY rank, id`, [ids]),
    db.query<Row>(`SELECT id, client_key, project_id, filename, mime, size_bytes, created_at FROM attachments WHERE project_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY created_at, id`, [ids]),
  ]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), areaId: r.area_id == null ? null : Number(r.area_id), status: r.status as Project['status'],
    outcome: String(r.outcome), startDate: str(r.start_date), deadlineDate: str(r.deadline_date), rank: String(r.rank), completedAt: str(r.completed_at), archivedAt: str(r.archived_at),
    health: (r.health as Project['health']) ?? null, fieldIds: ((r.fields as number[] | null) ?? []).map(Number),
    templateId: num(r.template_id), templateVersion: num(r.template_version),
    attachments: files.filter((f) => Number(f.project_id) === Number(r.id)).map(attachmentOf),
    deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
    sections: sections.filter((s) => Number(s.project_id) === Number(r.id)).map((s) => ({ id: Number(s.id), key: str(s.client_key), name: String(s.name), rank: String(s.rank) })),
  }));
}

export async function loadAreas(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Area[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, name, color, rank, standard, review_every_days, last_reviewed_at, archived_at, deleted_at, updated_at FROM areas WHERE user_id = $1 AND (${where}) ORDER BY rank, id`,
    [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), color: String(r.color), rank: String(r.rank), standard: String(r.standard ?? ''),
    reviewEveryDays: num(r.review_every_days), lastReviewedAt: str(r.last_reviewed_at), archivedAt: str(r.archived_at), deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadPeople(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Person[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, name, is_self, relationship, preferred_channel, category, notes, keep_in_touch_days, contacts, archived_at, deleted_at, updated_at FROM people WHERE user_id = $1 AND (${where}) ORDER BY is_self DESC, lower(name)`,
    [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), isSelf: Boolean(r.is_self), relationship: String(r.relationship),
    preferredChannel: (r.preferred_channel as Person['preferredChannel']) ?? null, category: (r.category as Person['category']) ?? null, about: String(r.notes ?? ''),
    keepInTouchDays: num(r.keep_in_touch_days), contacts: (r.contacts as Contact[] | null) ?? [], archivedAt: str(r.archived_at), deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadNotes(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Note[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, person_id, task_id, project_id, kind, body, noted_at, created_at, updated_at, deleted_at FROM notes
      WHERE user_id = $1 AND (${where}) ORDER BY noted_at DESC, id DESC`, [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), personId: num(r.person_id), taskId: num(r.task_id), projectId: num(r.project_id), kind: r.kind as Note['kind'],
    body: String(r.body), notedAt: String(r.noted_at), createdAt: String(r.created_at), updatedAt: String(r.updated_at), deletedAt: str(r.deleted_at),
  }));
}

export async function loadViews(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<SavedView[]> {
  const rows = await db.query<Row>(`SELECT id, client_key, name, query, group_by, sort, pinned, rank, layout, project_id, options, deleted_at, updated_at FROM saved_views WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), query: String(r.query), groupBy: r.group_by as SavedView['groupBy'], sort: r.sort as SavedView['sort'],
    pinned: Boolean(r.pinned), rank: String(r.rank), layout: (r.layout as SavedView['layout']) ?? 'list', projectId: num(r.project_id), options: (r.options as SavedView['options']) ?? {},
    deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadFields(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<CustomField[]> {
  const rows = await db.query<Row>(`SELECT id, client_key, name, type, options, rank, deleted_at, updated_at FROM custom_fields WHERE user_id = $1 AND (${where}) ORDER BY rank, id`, [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), type: r.type as CustomField['type'], options: (r.options as CustomField['options']) ?? {},
    rank: String(r.rank), deletedAt: str(r.deleted_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadTemplates(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Template[]> {
  const rows = await db.query<Row>(
    `SELECT id, client_key, name, description, kind, payload, version, last_used_at, created_at, updated_at, deleted_at FROM templates WHERE user_id = $1 AND (${where}) ORDER BY lower(name), id`,
    [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), key: str(r.client_key), name: String(r.name), description: String(r.description), kind: 'project', payload: r.payload as Template['payload'],
    version: Number(r.version), lastUsedAt: str(r.last_used_at), createdAt: String(r.created_at), updatedAt: String(r.updated_at), deletedAt: str(r.deleted_at),
  }));
}

export async function loadReviews(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<Review[]> {
  const rows = await db.query<Row>(
    `SELECT id, kind, period_start, step, progress, started_at, completed_at, updated_at FROM reviews WHERE user_id = $1 AND (${where}) ORDER BY period_start DESC`, [userId, ...params]);
  return rows.map((r) => ({
    id: Number(r.id), kind: 'weekly', periodStart: String(r.period_start), step: String(r.step), progress: (r.progress as Review['progress']) ?? {},
    startedAt: String(r.started_at), completedAt: str(r.completed_at), updatedAt: String(r.updated_at),
  }));
}

export async function loadNav(db: Db, userId: number): Promise<NavPrefs> {
  const row = await db.one<{ value: NavPrefs }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'nav'`, [userId]);
  return row?.value ?? DEFAULT_NAV;
}

// ── references: a server id, or "k:<uuid>" for a row a device created ─────

type RefTable = 'tasks' | 'projects' | 'areas' | 'people' | 'saved_views' | 'notes' | 'custom_fields' | 'templates' | 'attachments' | 'calendars' | 'events' | 'time_blocks';
const KEY_COLUMN: Record<RefTable, string> = {
  tasks: 'idempotency_key', projects: 'client_key', areas: 'client_key', people: 'client_key', saved_views: 'client_key', notes: 'client_key',
  custom_fields: 'client_key', templates: 'client_key', attachments: 'client_key', calendars: 'client_key', events: 'client_key', time_blocks: 'client_key',
};
const WHAT: Record<RefTable, string> = {
  tasks: 'That task', projects: 'That project', areas: 'That area', people: 'That person', saved_views: 'That view', notes: 'That note',
  custom_fields: 'That field', templates: 'That template', attachments: 'That attachment', calendars: 'That calendar', events: 'That appointment', time_blocks: 'That time block',
};

/** A reference from an address, or 404 when it can't be one (never a malformed value sent on to the database). */
export function refFrom(s: string): Ref {
  const r = parseRef(s);
  if (r === null) throw notFound('That');
  return r;
}

/** The id a reference points to, checked to belong to this user. Deleted rows still resolve (so they can be restored). */
export async function resolveRef(db: Db, userId: number, table: RefTable, ref: Ref): Promise<number> {
  const row = typeof ref === 'number'
    ? await db.one<{ id: number }>(`SELECT id FROM ${table} WHERE id = $1 AND user_id = $2`, [ref, userId])
    : await db.one<{ id: number }>(`SELECT id FROM ${table} WHERE ${KEY_COLUMN[table]} = $1 AND user_id = $2`, [ref.slice(2), userId]);
  if (!row) throw notFound(WHAT[table]);
  return row.id;
}

export async function resolveSection(db: Db, projectId: number, ref: Ref): Promise<number> {
  const row = typeof ref === 'number'
    ? await db.one<{ id: number }>(`SELECT id FROM project_sections WHERE id = $1 AND project_id = $2`, [ref, projectId])
    : await db.one<{ id: number }>(`SELECT id FROM project_sections WHERE client_key = $1 AND project_id = $2`, [ref.slice(2), projectId]);
  if (!row) throw notFound('That section');
  return row.id;
}

export async function resolveChecklist(db: Db, taskId: number, ref: Ref): Promise<number> {
  const row = typeof ref === 'number'
    ? await db.one<{ id: number }>(`SELECT id FROM checklist_items WHERE id = $1 AND task_id = $2`, [ref, taskId])
    : await db.one<{ id: number }>(`SELECT id FROM checklist_items WHERE client_key = $1 AND task_id = $2`, [ref.slice(2), taskId]);
  if (!row) throw notFound('That checklist item');
  return row.id;
}
