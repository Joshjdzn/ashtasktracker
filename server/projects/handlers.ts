// Custom fields, templates (and making a project from one), the weekly
// review's progress, and deleting or restoring an attachment. Every change
// but the review's progress goes through history, so Undo works and never
// overwrites a later edit. A template's every version is kept, so a project
// can always say exactly which one made it.

import { badRequest } from '../http';
import type { Conflict, Op } from '../../shared/ops';
import type { Ref } from '../../shared/tasks/model';
import { type FieldValue, checkValue } from '../../shared/fields';
import { type TemplatePayload, TemplatePayloadSchema } from '../../shared/templates/model';
import { planProject } from '../../shared/templates/plan';
import { rankBetween } from '../../shared/rank';
import { type Fields, record, sameValue } from '../activity/record';
import { recordCreated, writeWithHistory } from '../activity/undo';
import { loadFields, loadProjects, loadReviews, loadTasks, loadTemplates, resolveRef } from '../tasks/load';
import { type Handlers, type OpCtx, type ToolOpType, taskResult } from '../ops/handlers';
import { instantiate } from './instantiate';

type O<K extends ToolOpType> = Extract<Op, { type: K }>;

const asRef = (k: string): Ref => (/^\d+$/.test(k) ? Number(k) : (k as Ref));

/** A template's references (area, people, fields) as ids, checked to be yours. */
async function resolvePayload(c: OpCtx, p: TemplatePayload): Promise<TemplatePayload> {
  const field = (k: string) => resolveRef(c.db, c.userId, 'custom_fields', asRef(k));
  const out: TemplatePayload = { ...p, areaId: p.areaId == null ? null : await resolveRef(c.db, c.userId, 'areas', p.areaId) };
  out.fieldIds = [];
  for (const r of p.fieldIds) out.fieldIds.push(await resolveRef(c.db, c.userId, 'custom_fields', r));
  out.items = [];
  for (const i of p.items) {
    const people = [];
    for (const x of i.people) people.push({ personId: await resolveRef(c.db, c.userId, 'people', x.personId), role: x.role });
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(i.fields)) {
      const id = await field(k);
      const [f] = await loadFields(c.db, c.userId, 'id = $2', [id]);
      const r = checkValue(f!, v);
      if (!r.ok) throw badRequest(`${i.title}: ${r.message}`);
      fields[String(id)] = r.value;
    }
    out.items.push({ ...i, people, fields });
  }
  return TemplatePayloadSchema.parse(out);
}

const fieldsOut = async (c: OpCtx, ids: number[]) => loadFields(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]);
const templatesOut = async (c: OpCtx, ids: number[]) => loadTemplates(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]);

function duplicateName(err: unknown, name: string): unknown {
  return (err as { code?: string })?.code === '23505' ? badRequest(`You already have a field called “${name}”.`) : err;
}

export const TOOL_HANDLERS: Pick<Handlers, ToolOpType> = {
  async 'field.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM custom_fields WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      const last = await c.db.one<{ rank: string | null }>(`SELECT max(rank) AS rank FROM custom_fields WHERE user_id = $1`, [c.userId]);
      try {
        row = await c.db.one<{ id: number }>(`INSERT INTO custom_fields (user_id, client_key, name, type, options, rank) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [c.userId, op.key, op.fields.name, op.fields.type, JSON.stringify(op.fields.options ?? {}), op.fields.rank ?? rankBetween(last?.rank ?? null, null)]);
      } catch (err) { throw duplicateName(err, op.fields.name); }
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'custom_field', id: row!.id });
    }
    return { fields: await fieldsOut(c, [row!.id]) };
  },

  async 'field.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'custom_fields', op.ref);
    const [cur] = await fieldsOut(c, [id]);
    if (!cur || cur.deletedAt) throw badRequest('That field was removed.');
    const values: Fields = {};
    if (op.changes.name !== undefined) values.name = op.changes.name;
    if (op.changes.rank !== undefined) values.rank = op.changes.rank;
    if (op.changes.options !== undefined) values.options = op.changes.options;
    try {
      await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'custom_field', id, values });
    } catch (err) { throw duplicateName(err, op.changes.name ?? cur.name); }
    // a choice taken away: values that named it no longer fit, and go (in the same step, so Undo brings them back)
    const touched: number[] = [];
    if (op.changes.options) {
      const def = { ...cur, options: op.changes.options };
      const rows = await c.db.query<{ task_id: number; value: FieldValue }>(
        `SELECT v.task_id, v.value FROM task_field_values v JOIN tasks t ON t.id = v.task_id WHERE v.field_id = $1 AND t.user_id = $2`, [id, c.userId]);
      for (const r of rows) {
        const fit = checkValue(def, r.value);
        if (fit.ok && sameValue(fit.value, r.value)) continue;
        const [t] = await loadTasks(c.db, c.userId, 'id = $2', [Number(r.task_id)]);
        const next = { ...t!.fields };
        if (fit.ok) next[String(id)] = fit.value; else delete next[String(id)];
        await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'task', id: Number(r.task_id), values: { fields: next } });
        touched.push(Number(r.task_id));
      }
    }
    return { fields: await fieldsOut(c, [id]), ...(touched.length ? await taskResult(c, touched) : {}) };
  },

  async 'field.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'custom_fields', op.ref);
    const rows = await c.db.query(`UPDATE custom_fields SET deleted_at = $3 WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id`, [id, c.userId, c.now.toISOString()]);
    if (rows.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'custom_field', entityId: id, action: 'deleted' });
    return { fields: await fieldsOut(c, [id]) };
  },

  async 'template.create'(c, op) {
    let row = await c.db.one<{ id: number }>(`SELECT id FROM templates WHERE user_id = $1 AND client_key = $2`, [c.userId, op.key]);
    if (!row) {
      const payload = await resolvePayload(c, op.fields.payload);
      row = await c.db.one<{ id: number }>(`INSERT INTO templates (user_id, client_key, name, description, payload, version) VALUES ($1, $2, $3, $4, $5, 1) RETURNING id`,
        [c.userId, op.key, op.fields.name, op.fields.description ?? '', JSON.stringify(payload)]);
      await c.db.query(`INSERT INTO template_versions (template_id, version, payload, created_at) VALUES ($1, 1, $2, $3)`, [row!.id, JSON.stringify(payload), c.now.toISOString()]);
      await recordCreated(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'template', id: row!.id });
    }
    return { templates: await templatesOut(c, [row!.id]) };
  },

  async 'template.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'templates', op.ref);
    const [cur] = await templatesOut(c, [id]);
    if (!cur || cur.deletedAt) throw badRequest('That template was deleted. Undo the delete to change it.');
    const values: Fields = {};
    const conflicts: Conflict[] = [];
    for (const [k, mine] of Object.entries(op.changes) as [keyof O<'template.update'>['changes'], unknown][]) {
      if (mine === undefined) continue;
      const theirs = k === 'payload' ? cur.version : (cur as unknown as Record<string, unknown>)[k];
      // a payload edit carries the version you started from: someone else's newer version isn't overwritten
      const seen = k === 'payload' ? op.base.version : op.base[k];
      if (k in op.base || (k === 'payload' && 'version' in op.base)) {
        if (seen !== undefined && !sameValue(seen, theirs)) { conflicts.push({ field: `template.${k}`, mine, theirs: k === 'payload' ? cur.payload : theirs }); continue; }
      }
      if (k === 'payload') {
        const payload = await resolvePayload(c, mine as TemplatePayload);
        if (sameValue(payload, cur.payload)) continue;
        const v = await c.db.one<{ n: number }>(`SELECT coalesce(max(version), 0) + 1 AS n FROM template_versions WHERE template_id = $1`, [id]);
        await c.db.query(`INSERT INTO template_versions (template_id, version, payload, created_at) VALUES ($1, $2, $3, $4)`, [id, v!.n, JSON.stringify(payload), c.now.toISOString()]);
        values.payload = payload; values.version = v!.n;
      } else values[k] = mine;
    }
    if (Object.keys(values).length) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'template', id, values });
    return { templates: await templatesOut(c, [id]), conflicts: conflicts.length ? conflicts : undefined };
  },

  async 'template.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'templates', op.ref);
    const rows = await c.db.query(`UPDATE templates SET deleted_at = $3 WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id`, [id, c.userId, c.now.toISOString()]);
    if (rows.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'template', entityId: id, action: 'deleted' });
    return { templates: await templatesOut(c, [id]) };
  },

  async 'template.instantiate'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'templates', op.templateRef);
    const [t] = await templatesOut(c, [id]);
    if (!t || t.deletedAt) throw badRequest('That template was deleted.');
    // the version you previewed (an offline edit's version may not exist yet: then the latest)
    const v = await c.db.one<{ payload: TemplatePayload; version: number }>(`SELECT payload, version FROM template_versions WHERE template_id = $1 AND version = $2`, [id, op.version]);
    const payload = v ? TemplatePayloadSchema.parse(v.payload) : t.payload;
    const input = { ...op.input };
    if (input.areaId) input.areaId = await resolveRef(c.db, c.userId, 'areas', input.areaId);
    for (const [k, o] of Object.entries(input.overrides)) {
      if (!o.people) continue;
      const people = [];
      for (const p of o.people) people.push({ personId: await resolveRef(c.db, c.userId, 'people', p.personId), role: p.role });
      input.overrides = { ...input.overrides, [k]: { ...o, people } };
    }
    const made = await instantiate(c, planProject(payload, input, op.key), { templateId: id, version: v ? v.version : t.version });
    return { projects: await loadProjects(c.db, c.userId, 'id = $2', [made.projectId]), ...(await taskResult(c, made.taskIds)), templates: await templatesOut(c, [id]) };
  },

  async 'review.save'(c, op) {
    const priorities: number[] = [];
    for (const r of op.progress?.priorities ?? []) priorities.push(await resolveRef(c.db, c.userId, 'tasks', r));
    const cur = await c.db.one<{ progress: Record<string, unknown> }>(`SELECT progress FROM reviews WHERE user_id = $1 AND kind = $2 AND period_start = $3`, [c.userId, op.kind, op.period]);
    const progress = { ...(cur?.progress ?? {}), ...(op.progress ?? {}), ...(op.progress?.priorities ? { priorities } : {}) };
    await c.db.query(
      `INSERT INTO reviews (user_id, kind, period_start, step, progress, started_at, completed_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, kind, period_start) DO UPDATE SET step = coalesce($8, reviews.step), progress = $5,
         completed_at = CASE WHEN $9::boolean IS NULL THEN reviews.completed_at WHEN $9 THEN coalesce(reviews.completed_at, $6) ELSE NULL END`,
      [c.userId, op.kind, op.period, op.step ?? '', JSON.stringify(progress), c.now.toISOString(), op.completed ? c.now.toISOString() : null, op.step ?? null, op.completed ?? null]);
    return { reviews: await loadReviews(c.db, c.userId, 'kind = $2 AND period_start = $3', [op.kind, op.period]) };
  },

  async 'attachment.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'attachments', op.ref);
    const row = await c.db.one<{ task_id: number | null; project_id: number | null }>(
      `UPDATE attachments SET deleted_at = $3 WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING task_id, project_id`, [id, c.userId, c.now.toISOString()]);
    if (row) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'attachment', entityId: id, action: 'deleted' });
    return ownerOf(c, id);
  },

  async 'attachment.restore'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'attachments', op.ref);
    const row = await c.db.one(`UPDATE attachments SET deleted_at = NULL WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL RETURNING id`, [id, c.userId]);
    if (row) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'attachment', entityId: id, action: 'restored' });
    return ownerOf(c, id);
  },
};

/** The task or project an attachment is on, as the device keeps it. */
async function ownerOf(c: OpCtx, id: number) {
  const a = await c.db.one<{ task_id: number | null; project_id: number | null }>(`SELECT task_id, project_id FROM attachments WHERE id = $1 AND user_id = $2`, [id, c.userId]);
  if (a?.task_id) return taskResult(c, [Number(a.task_id)]);
  if (a?.project_id) return { projects: await loadProjects(c.db, c.userId, 'id = $2', [Number(a.project_id)]) };
  return {};
}
