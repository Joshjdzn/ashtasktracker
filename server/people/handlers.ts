// Notes (a dated log on a person, a task or a project), Nudge (you followed
// up: a note in both logs and the next follow-up date, one Undo; nothing is
// sent and no task is made) and area reviews. Every change goes through
// history, so it can be undone without overwriting a later edit.

import { badRequest } from '../http';
import type { Conflict, Op } from '../../shared/ops';
import { FOLLOWED_UP, type Ref } from '../../shared/tasks/model';
import { type Fields, record, sameValue } from '../activity/record';
import { writeWithHistory } from '../activity/undo';
import { createNote, noteLinks as links } from './notes';
import { loadAreas, loadNotes, loadTask, loadTasks, resolveRef } from '../tasks/load';
import { type Handlers, type OpCtx, type PeopleOpType, updateTask } from '../ops/handlers';

type O<K extends PeopleOpType> = Extract<Op, { type: K }>;
const notesOut = async (c: OpCtx, ids: number[]) => loadNotes(c.db, c.userId, 'id = ANY($2::bigint[])', [ids]);

export const PEOPLE_HANDLERS: Pick<Handlers, PeopleOpType> = {
  async 'note.create'(c, op) {
    const id = await createNote(c, op.key, op.fields);
    return { notes: await notesOut(c, [id]) };
  },

  async 'note.update'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'notes', op.ref);
    const [cur] = await notesOut(c, [id]);
    if (!cur || cur.deletedAt) throw badRequest('That note was deleted. Undo the delete to edit it.');
    const conflicts: Conflict[] = [];
    const apply: O<'note.update'>['changes'] = {};
    for (const [k, mine] of Object.entries(op.changes) as [keyof typeof op.changes, unknown][]) {
      if (mine === undefined) continue;
      const theirs = (cur as unknown as Record<string, unknown>)[k];
      if (sameValue(theirs, mine)) continue;
      if (k in op.base && !sameValue(op.base[k], theirs)) { conflicts.push({ field: `note.${k}`, mine, theirs }); continue; }
      (apply as Record<string, unknown>)[k] = mine;
    }
    const values: Fields = await links(c, apply);
    if (apply.body !== undefined) values.body = apply.body.trim();
    if (apply.kind !== undefined) values.kind = apply.kind;
    if (apply.notedAt !== undefined) values.noted_at = apply.notedAt;
    const after = { person: values.person_id === undefined ? cur.personId : values.person_id, task: values.task_id === undefined ? cur.taskId : values.task_id, project: values.project_id === undefined ? cur.projectId : values.project_id };
    if (after.person == null && after.task == null && after.project == null) throw badRequest('A note belongs to someone, a task or a project.');
    if (Object.keys(values).length) await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'note', id, values });
    return { notes: await notesOut(c, [id]), conflicts: conflicts.length ? conflicts : undefined };
  },

  async 'note.delete'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'notes', op.ref);
    const did = await c.db.query(`UPDATE notes SET deleted_at = $3 WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id`, [id, c.userId, c.now.toISOString()]);
    if (did.length) await record(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, entity: 'note', entityId: id, action: 'deleted' });
    return { notes: await notesOut(c, [id]) };
  },

  async 'task.followedUp'(c, op) {
    const taskId = await resolveRef(c.db, c.userId, 'tasks', op.taskRef);
    const task = await loadTask(c.db, c.userId, taskId);
    if (task.deletedAt) throw badRequest('That task is in the trash. Restore it first.');
    // with whom: who you named, else the person it waits on
    let person: Ref | null = op.personRef;
    if (person === null) person = task.people.find((p) => p.role === 'responsible' || p.role === 'waiting_on')?.personId ?? task.people.find((p) => p.role !== 'involved')?.personId ?? null;
    const noteId = await createNote(c, op.noteKey, { kind: 'follow_up', body: op.note?.trim() || FOLLOWED_UP, personId: person, taskId: task.id });
    const { conflicts } = await updateTask(c, taskId, { followUpDate: op.next }, {});
    return { notes: await notesOut(c, [noteId]), tasks: await loadTasks(c.db, c.userId, 'id = $2', [taskId]), conflicts: conflicts.length ? conflicts : undefined };
  },

  async 'area.reviewed'(c, op) {
    const id = await resolveRef(c.db, c.userId, 'areas', op.ref);
    await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'area', id, action: 'reviewed', values: { last_reviewed_at: c.now.toISOString() } });
    return { areas: await loadAreas(c.db, c.userId, 'id = $2', [id]) };
  },
};
