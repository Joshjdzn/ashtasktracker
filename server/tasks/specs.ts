// How each kind of record is read, written and undone (server/activity/undo.ts).
// Field names are database columns; tags, people and dependencies of a task are
// "virtual" fields with their own read and write.

import type { Db } from '../db/db';
import { type EntitySpec, registerUndoable } from '../activity/undo';
import { resolve } from '../../shared/time/zone';
import { badRequest } from '../http';
import type { FieldValue } from '../../shared/fields';

const TIME = (c: string) => `to_char(${c}, 'HH24:MI')`;

async function readTags(db: Db, id: number): Promise<string[]> {
  return (await db.query<{ name: string }>(`SELECT t.name FROM task_tags tt JOIN tags t ON t.id = tt.tag_id WHERE tt.task_id = $1 ORDER BY lower(t.name)`, [id])).map((r) => r.name);
}
async function writeTags(db: Db, id: number, value: unknown, userId: number) {
  const names = [...new Map((value as string[]).map((n) => [n.trim().toLowerCase(), n.trim()])).values()].filter(Boolean);
  await db.query(`DELETE FROM task_tags WHERE task_id = $1`, [id]);
  for (const name of names) {
    await db.query(`INSERT INTO tags (user_id, name) VALUES ($1, $2) ON CONFLICT (user_id, lower(name)) DO NOTHING`, [userId, name]);
    await db.query(`INSERT INTO task_tags (task_id, tag_id) SELECT $1, id FROM tags WHERE user_id = $2 AND lower(name) = lower($3) ON CONFLICT DO NOTHING`, [id, userId, name]);
  }
}
async function readPeople(db: Db, id: number): Promise<{ personId: number; role: string }[]> {
  return (await db.query<{ person_id: number; role: string }>(`SELECT person_id, role FROM task_people WHERE task_id = $1 ORDER BY person_id, role`, [id]))
    .map((r) => ({ personId: Number(r.person_id), role: r.role }));
}
async function writePeople(db: Db, id: number, value: unknown, userId: number) {
  const list = value as { personId: number; role: string }[];
  await db.query(`DELETE FROM task_people WHERE task_id = $1`, [id]);
  for (const p of list) {
    const ok = await db.one(`SELECT 1 FROM people WHERE id = $1 AND user_id = $2`, [p.personId, userId]);
    if (!ok) throw badRequest('That person isn’t in your list.');
    await db.query(`INSERT INTO task_people (task_id, person_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, p.personId, p.role]);
  }
}
async function readDeps(db: Db, id: number): Promise<number[]> {
  return (await db.query<{ d: number }>(`SELECT depends_on_id AS d FROM task_dependencies WHERE task_id = $1 ORDER BY depends_on_id`, [id])).map((r) => Number(r.d));
}
async function writeDeps(db: Db, id: number, value: unknown, userId: number) {
  const want = new Set(value as number[]);
  const have = new Set(await readDeps(db, id));
  for (const d of have) if (!want.has(d)) await db.query(`DELETE FROM task_dependencies WHERE task_id = $1 AND depends_on_id = $2`, [id, d]);
  for (const d of want) {
    if (have.has(d)) continue;
    if (!(await db.one(`SELECT 1 FROM tasks WHERE id = $1 AND user_id = $2`, [d, userId]))) throw badRequest('That task isn’t yours.');
    await db.query(`INSERT INTO task_dependencies (task_id, depends_on_id) VALUES ($1, $2)`, [id, d]);
  }
}

async function readValues(db: Db, id: number): Promise<Record<string, FieldValue>> {
  const rows = await db.query<{ field_id: number; value: FieldValue }>(`SELECT field_id, value FROM task_field_values WHERE task_id = $1 ORDER BY field_id`, [id]);
  return Object.fromEntries(rows.map((r) => [String(Number(r.field_id)), r.value]));
}
/** A task's custom field values, whole (callers merge a change into the current values first). Each field must be yours. */
async function writeValues(db: Db, id: number, value: unknown, userId: number) {
  const want = (value ?? {}) as Record<string, unknown>;
  await db.query(`DELETE FROM task_field_values WHERE task_id = $1`, [id]);
  for (const [fieldId, v] of Object.entries(want)) {
    if (v === null || v === undefined) continue;
    if (!(await db.one(`SELECT 1 FROM custom_fields WHERE id = $1 AND user_id = $2`, [Number(fieldId), userId]))) throw badRequest('That field isn’t yours.');
    await db.query(`INSERT INTO task_field_values (task_id, field_id, value) VALUES ($1, $2, $3)`, [id, Number(fieldId), JSON.stringify(v)]);
  }
}

/** A follow-up is due at this time on its day (your time). */
export const FOLLOW_UP_TIME = '09:00';

/**
 * Keep a task's resolved instants in line with its civil dates, in the user's current zone,
 * and *waiting since* with its roles. `at` is when the change was made (a change sent later
 * from an offline device keeps its own time, so "since" isn't the moment it arrived).
 */
export async function resolveInstants(db: Db, id: number, userId: number, at: Date = new Date()) {
  const r = await db.one<{ sd: string | null; st: string | null; dd: string | null; dt: string | null; ad: string | null; at: string | null; fd: string | null; tz: string; roll: string }>(
    `SELECT t.scheduled_date AS sd, ${TIME('t.scheduled_time')} AS st, t.deadline_date AS dd, ${TIME('t.deadline_time')} AS dt,
            t.available_date AS ad, ${TIME('t.available_time')} AS at, t.follow_up_date AS fd, u.current_tz AS tz, ${TIME('u.day_rollover')} AS roll
       FROM tasks t JOIN users u ON u.id = t.user_id WHERE t.id = $1 AND t.user_id = $2`, [id, userId]);
  if (!r) return;
  const sAt = r.sd && r.st ? resolve(r.sd, r.st, r.tz).toISOString() : null;
  const dAt = r.dd ? (r.dt ? resolve(r.dd, r.dt, r.tz) : new Date(resolve(r.dd, '23:59', r.tz).getTime() + 59_000)).toISOString() : null;
  const aAt = r.ad ? resolve(r.ad, r.at ?? r.roll, r.tz).toISOString() : null;
  const fAt = r.fd ? resolve(r.fd, FOLLOW_UP_TIME, r.tz).toISOString() : null;
  await db.query(`UPDATE tasks SET scheduled_at = $3, deadline_at = $4, available_at = $5, next_follow_up_at = $6
                   WHERE id = $1 AND user_id = $2 AND (scheduled_at IS DISTINCT FROM $3::timestamptz OR deadline_at IS DISTINCT FROM $4::timestamptz
                     OR available_at IS DISTINCT FROM $5::timestamptz OR next_follow_up_at IS DISTINCT FROM $6::timestamptz)`,
    [id, userId, sAt, dAt, aAt, fAt]);
  // a commitment's first due date stays when the date moves (the ledger's "renegotiated")
  await db.query(`UPDATE tasks SET first_due_date = coalesce(deadline_date, expected_by) WHERE id = $1 AND user_id = $2 AND first_due_date IS NULL AND coalesce(deadline_date, expected_by) IS NOT NULL`, [id, userId]);
  // waiting since: from the moment it's delegated, owed to you, or marked waiting, until it isn't
  await db.query(
    `UPDATE tasks t SET waiting_since = CASE WHEN w.waiting THEN coalesce(t.waiting_since, $3::timestamptz) ELSE NULL END
       FROM (SELECT (status = 'waiting' OR EXISTS (SELECT 1 FROM task_people p WHERE p.task_id = $1 AND p.role IN ('responsible','waiting_on'))) AS waiting
               FROM tasks WHERE id = $1) w
      WHERE t.id = $1 AND t.user_id = $2 AND (t.waiting_since IS NULL) = w.waiting`, [id, userId, at.toISOString()]);
}

export const TASK_FIELDS: Record<string, { read: string; label: string; json?: boolean }> = {
  title: { read: 'title', label: 'the title' },
  description: { read: 'description', label: 'the notes' },
  status: { read: 'status', label: 'the status' },
  completed_at: { read: 'completed_at', label: 'when it was done' },
  priority: { read: 'priority', label: 'the priority' },
  necessity: { read: 'necessity', label: 'must or optional' },
  channel: { read: 'channel', label: 'the reply channel' },
  parent_id: { read: 'parent_id', label: 'the parent task' },
  project_id: { read: 'project_id', label: 'the project' },
  section_id: { read: 'section_id', label: 'the section' },
  area_id: { read: 'area_id', label: 'the area' },
  scheduled_date: { read: 'scheduled_date', label: 'the scheduled date' },
  scheduled_time: { read: TIME('scheduled_time'), label: 'the scheduled time' },
  duration_min: { read: 'duration_min', label: 'the length' },
  deadline_date: { read: 'deadline_date', label: 'the deadline' },
  deadline_time: { read: TIME('deadline_time'), label: 'the deadline time' },
  available_date: { read: 'available_date', label: 'the available-from date' },
  available_time: { read: TIME('available_time'), label: 'the available-from time' },
  start_date: { read: 'start_date', label: 'the start' },
  end_date: { read: 'end_date', label: 'the end' },
  decided_at: { read: 'decided_at', label: 'your answer' },
  estimate_min: { read: 'estimate_min', label: 'the estimate' },
  waiting_for: { read: 'waiting_for', label: 'what it’s waiting for' },
  waiting_since: { read: 'waiting_since', label: 'waiting since' },
  expected_by: { read: 'expected_by', label: 'when it’s expected' },
  follow_up_date: { read: 'follow_up_date', label: 'the follow-up date' },
  follow_up_every_days: { read: 'follow_up_every_days', label: 'how often to follow up' },
  notify: { read: 'notify', label: 'its reminders', json: true },
  rank: { read: 'rank', label: 'the order' },
  // routine occurrences
  progress_amount: { read: 'progress_amount', label: 'the progress' },
  window_start: { read: 'window_start', label: 'when it opens' },
  window_end: { read: 'window_end', label: 'when it closes' },
  detached: { read: 'detached', label: 'its own schedule' },
  kind: { read: 'kind', label: 'what it is' },
  routine_id: { read: 'routine_id', label: 'its routine' },
  occurrence_key: { read: 'occurrence_key', label: 'its place in the schedule' },
};

const owned = 'user_id = $2';
const viaRoutine = 'routine_id IN (SELECT id FROM routines WHERE user_id = $2)';
const viaTask = 'task_id IN (SELECT id FROM tasks WHERE user_id = $2)';
const viaProject = 'project_id IN (SELECT id FROM projects WHERE user_id = $2)';

export const SPECS: Record<string, EntitySpec> = {
  task: {
    table: 'tasks', owner: owned, label: 'task', fields: TASK_FIELDS, softDelete: true,
    virtual: {
      tags: { label: 'the tags', read: readTags, write: writeTags },
      people: { label: 'the people', read: readPeople, write: writePeople },
      depends_on: { label: 'what it waits for', read: readDeps, write: writeDeps },
      fields: { label: 'its fields', read: readValues, write: writeValues },
    },
    linked: [['status', 'completed_at', 'progress_amount'], ['scheduled_date', 'scheduled_time', 'window_start', 'window_end', 'detached'], ['deadline_date', 'deadline_time'],
      ['available_date', 'available_time'], ['project_id', 'section_id'], ['kind', 'routine_id', 'occurrence_key']],
    afterWrite: resolveInstants,
  },
  checklist_item: {
    table: 'checklist_items', owner: viaTask, label: 'checklist item', softDelete: true,
    fields: { text: { read: 'text', label: 'the text' }, done_at: { read: 'done_at', label: 'the tick' }, rank: { read: 'rank', label: 'the order' } },
  },
  project: {
    table: 'projects', owner: owned, label: 'project', softDelete: true,
    fields: {
      name: { read: 'name', label: 'the name' }, area_id: { read: 'area_id', label: 'the area' }, status: { read: 'status', label: 'the status' },
      outcome: { read: 'outcome', label: 'the outcome' }, deadline_date: { read: 'deadline_date', label: 'the deadline' }, rank: { read: 'rank', label: 'the order' },
      completed_at: { read: 'completed_at', label: 'when it was done' }, archived_at: { read: 'archived_at', label: 'archiving' },
      start_date: { read: 'start_date', label: 'the start' }, health: { read: 'health', label: 'when it needs attention', json: true },
      fields: { read: 'fields', label: 'the fields it shows', json: true },
    },
    linked: [['status', 'completed_at']],
  },
  section: {
    table: 'project_sections', owner: viaProject, label: 'section', softDelete: true,
    fields: { name: { read: 'name', label: 'the name' }, rank: { read: 'rank', label: 'the order' } },
  },
  area: {
    table: 'areas', owner: owned, label: 'area', softDelete: true,
    fields: {
      name: { read: 'name', label: 'the name' }, color: { read: 'color', label: 'the colour' }, rank: { read: 'rank', label: 'the order' }, archived_at: { read: 'archived_at', label: 'archiving' },
      standard: { read: 'standard', label: 'what good looks like' }, review_every_days: { read: 'review_every_days', label: 'how often to review it' },
      last_reviewed_at: { read: 'last_reviewed_at', label: 'the last review' },
    },
  },
  person: {
    table: 'people', owner: owned, label: 'person', softDelete: true,
    fields: {
      name: { read: 'name', label: 'the name' }, relationship: { read: 'relationship', label: 'the relationship' }, preferred_channel: { read: 'preferred_channel', label: 'the preferred channel' },
      category: { read: 'category', label: 'the category' }, notes: { read: 'notes', label: 'about them' }, keep_in_touch_days: { read: 'keep_in_touch_days', label: 'keeping in touch' },
      archived_at: { read: 'archived_at', label: 'archiving' }, contacts: { read: 'contacts', label: 'their contact details', json: true },
    },
  },
  note: {
    table: 'notes', owner: owned, label: 'note', softDelete: true,
    fields: {
      body: { read: 'body', label: 'the note' }, kind: { read: 'kind', label: 'the kind' }, noted_at: { read: 'noted_at', label: 'the date' },
      person_id: { read: 'person_id', label: 'the person' }, task_id: { read: 'task_id', label: 'the task' }, project_id: { read: 'project_id', label: 'the project' },
    },
  },
  routine: {
    table: 'routines', owner: owned, label: 'routine', softDelete: true,
    fields: {
      title: { read: 'title', label: 'the name' }, description: { read: 'description', label: 'the notes' }, group_id: { read: 'group_id', label: 'the group' },
      area_id: { read: 'area_id', label: 'the area' }, project_id: { read: 'project_id', label: 'the project' }, preset: { read: 'preset', label: 'the kind' },
      status: { read: 'status', label: 'whether it runs' }, priority: { read: 'priority', label: 'the priority' }, necessity: { read: 'necessity', label: 'must or optional' },
      channel: { read: 'channel', label: 'the channel' }, missed_policy: { read: 'missed_policy', label: 'what happens when it’s missed' },
      template: { read: 'template', label: 'what each one includes', json: true }, estimate_min: { read: 'estimate_min', label: 'the estimate' }, rank: { read: 'rank', label: 'the order' },
      materialized_through: { read: 'materialized_through', label: 'how far it’s been planned' },
      person_id: { read: 'person_id', label: 'whose date it is' }, prep_for: { read: 'prep_for', label: 'what it prepares for' }, origin_date: { read: 'origin_date', label: 'the original date' },
      notify: { read: 'notify', label: 'its reminders', json: true }, creates: { read: 'creates', label: 'what it makes' },
      template_id: { read: 'template_id', label: 'its template' }, carry_cap: { read: 'carry_cap', label: 'how many can stay open' },
    },
  },
  routine_rule: {
    table: 'routine_rules', owner: viaRoutine, label: 'schedule', softDelete: true,
    fields: { effective_until: { read: 'effective_until', label: 'when that schedule ends' }, effective_from: { read: 'effective_from', label: 'when that schedule starts' } },
  },
  routine_group: {
    table: 'routine_groups', owner: owned, label: 'group', softDelete: true,
    fields: { name: { read: 'name', label: 'the name' }, color: { read: 'color', label: 'the colour' }, rank: { read: 'rank', label: 'the order' } },
  },
  pause: {
    table: 'routine_pauses', owner: owned, label: 'pause', softDelete: true,
    fields: { starts_on: { read: 'starts_on', label: 'the start' }, ends_on: { read: 'ends_on', label: 'the end' }, reason: { read: 'reason', label: 'the reason' }, except_routines: { read: 'except_routines', label: 'what keeps going' } },
  },
  progress_entry: {
    table: 'progress_entries', owner: 'task_id IN (SELECT id FROM tasks WHERE user_id = $2)', label: 'progress', softDelete: true,
    fields: { amount: { read: 'amount', label: 'the amount' } },
  },
  view: {
    table: 'saved_views', owner: owned, label: 'view', softDelete: true,
    fields: {
      name: { read: 'name', label: 'the name' }, query: { read: 'query', label: 'the filter' }, group_by: { read: 'group_by', label: 'the grouping' },
      sort: { read: 'sort', label: 'the order' }, pinned: { read: 'pinned', label: 'pinning' }, rank: { read: 'rank', label: 'the order' },
      layout: { read: 'layout', label: 'the layout' }, project_id: { read: 'project_id', label: 'the project' }, options: { read: 'options', label: 'its settings', json: true },
    },
  },
  custom_field: {
    table: 'custom_fields', owner: owned, label: 'field', softDelete: true,
    fields: { name: { read: 'name', label: 'the name' }, options: { read: 'options', label: 'its choices', json: true }, rank: { read: 'rank', label: 'the order' } },
  },
  template: {
    table: 'templates', owner: owned, label: 'template', softDelete: true,
    fields: {
      name: { read: 'name', label: 'the name' }, description: { read: 'description', label: 'the description' },
      payload: { read: 'payload', label: 'its steps', json: true }, version: { read: 'version', label: 'the version' },
    },
    linked: [['payload', 'version']],
  },
  attachment: {
    table: 'attachments', owner: owned, label: 'attachment', softDelete: true,
    fields: { filename: { read: 'filename', label: 'the name' } },
  },
};

for (const [name, spec] of Object.entries(SPECS)) registerUndoable(name, spec);
