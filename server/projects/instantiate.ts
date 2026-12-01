// Making a project from a template's plan (shared/templates/plan.ts): the
// project, its sections, tasks, checklists, field values and dependencies, in
// the caller's transaction and batch, so one Undo takes the whole project back.
//
// Idempotent: every row's key comes from the plan (derived from the project's
// key), so a retried op, a second job run, or a device that made it offline
// first all land on the same rows. Whatever no longer fits (a person or field
// since removed, a value a field no longer accepts) is left off, not failed on.

import type { Db } from '../db/db';
import { checkValue } from '../../shared/fields';
import { rankBetween } from '../../shared/rank';
import type { TaskChanges } from '../../shared/tasks/model';
import type { PlannedProject, PlannedTask } from '../../shared/templates/plan';
import { recordCreated, writeWithHistory } from '../activity/undo';
import { loadFields } from '../tasks/load';
import { type OpCtx, createTask } from '../ops/handlers';

export interface Made { projectId: number; taskIds: number[]; created: boolean }

/** Parents before the steps under them (a template from scratch can list them in any order). */
function parentsFirst(tasks: PlannedTask[]): PlannedTask[] {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const out: PlannedTask[] = [];
  const placed = new Set<string>();
  const place = (t: PlannedTask, depth = 0) => {
    if (placed.has(t.key) || depth > tasks.length) return;
    const parent = t.parentKey ? byKey.get(t.parentKey) : undefined;
    if (parent) place(parent, depth + 1);
    placed.add(t.key);
    out.push(t);
  };
  for (const t of tasks) place(t);
  return out;
}

export async function instantiate(c: OpCtx, plan: PlannedProject, from: { templateId: number | null; version: number | null }): Promise<Made> {
  const existing = await c.db.one<{ id: number }>(`SELECT id FROM projects WHERE user_id = $1 AND client_key = $2`, [c.userId, plan.key]);
  if (existing) {
    const ids = await c.db.query<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND project_id = $2`, [c.userId, existing.id]);
    return { projectId: existing.id, taskIds: ids.map((r) => Number(r.id)), created: false };
  }
  const db: Db = c.db;
  const areaId = plan.areaId != null && typeof plan.areaId === 'number'
    ? (await db.one<{ id: number }>(`SELECT id FROM areas WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [plan.areaId, c.userId]))?.id ?? null : null;
  const live = new Map((await loadFields(db, c.userId, 'deleted_at IS NULL')).map((f) => [String(f.id), f]));
  const shown = plan.fieldIds.map(String).filter((id) => live.has(id)).map(Number);
  const last = await db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM projects WHERE user_id = $1`, [c.userId]);
  const project = await db.one<{ id: number }>(
    `INSERT INTO projects (user_id, client_key, name, area_id, outcome, start_date, deadline_date, status, rank, fields, template_id, template_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10, $11) RETURNING id`,
    [c.userId, plan.key, plan.name.slice(0, 200), areaId, plan.outcome.slice(0, 2000), plan.startDate, plan.deadlineDate, rankBetween(last?.rank ?? null, null),
      JSON.stringify(shown), from.templateId, from.version]);
  const projectId = project!.id;
  await recordCreated(db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'project', id: projectId });

  const sectionId = new Map<string, number>();
  for (const s of plan.sections) {
    const row = await db.one<{ id: number }>(`INSERT INTO project_sections (project_id, client_key, name, rank) VALUES ($1, $2, $3, $4) RETURNING id`, [projectId, s.key, s.name.slice(0, 120), s.rank]);
    sectionId.set(s.key, row!.id);
    await recordCreated(db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'section', id: row!.id });
  }

  const people = new Set((await db.query<{ id: number }>(`SELECT id FROM people WHERE user_id = $1 AND deleted_at IS NULL`, [c.userId])).map((r) => Number(r.id)));
  const taskId = new Map<string, number>();
  for (const t of parentsFirst(plan.tasks)) {
    const values: Record<string, unknown> = {};
    for (const [id, v] of Object.entries(t.fields.fields ?? {})) {
      const f = live.get(String(id));
      if (!f || v === null) continue;
      const r = checkValue(f, v);
      if (r.ok) values[id] = r.value;
    }
    const fields: TaskChanges = {
      ...t.fields,
      projectId,
      sectionId: t.sectionKey ? sectionId.get(t.sectionKey) ?? null : null,
      parentId: t.parentKey ? taskId.get(t.parentKey) ?? null : null,
      people: (t.fields.people ?? []).filter((p) => typeof p.personId === 'number' && people.has(p.personId)),
      fields: Object.keys(values).length ? (values as TaskChanges['fields']) : undefined,
      status: 'open',
    };
    if (fields.sectionId == null) delete fields.sectionId;
    if (fields.parentId == null) delete fields.parentId;
    const id = await createTask(c, t.key, fields, 'template');
    taskId.set(t.key, id);
    for (const item of t.checklist) {
      const row = await db.one<{ id: number }>(`INSERT INTO checklist_items (task_id, client_key, text, rank) VALUES ($1, $2, $3, $4) ON CONFLICT (task_id, client_key) DO NOTHING RETURNING id`,
        [id, item.key, item.text.slice(0, 500), item.rank]);
      if (row) await recordCreated(db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'checklist_item', id: row.id });
    }
  }
  // dependencies, once every task exists (recorded as changes, so Undo unwinds them before the tasks)
  for (const t of plan.tasks) {
    const deps = t.dependsOn.map((k) => taskId.get(k)).filter((x): x is number => x !== undefined);
    if (deps.length) await writeWithHistory(db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: taskId.get(t.key)!, values: { depends_on: deps } });
  }
  if (from.templateId) await db.query(`UPDATE templates SET last_used_at = $3 WHERE id = $1 AND user_id = $2`, [from.templateId, c.userId, c.now.toISOString()]);
  return { projectId, taskIds: [...taskId.values()], created: true };
}
