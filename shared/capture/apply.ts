// What you kept from captured text, as the operations that make it: new
// people and projects first, then tasks (parents before their subtasks),
// appointments, routines, and checklists. All of it goes in one approved
// proposal (proposal.apply), so it's one change and one Undo, offline too.

import type { ApplyableOp } from '../ops';
import type { Ref, Role } from '../tasks/model';
import { addDays } from '../time/civil';
import { resolve } from '../time/zone';
import { ranksBetween } from '../rank';
import type { Extraction, Proposal } from './extract';

export interface ApplyContext { tz: string; newKey: () => string }

const refOf = (key: string, made: Map<string, Ref>): Ref | null => {
  if (key === 'self') return null;
  if (made.has(key)) return made.get(key)!;
  if (key.startsWith('p:')) { const id = key.slice(2); return (/^\d+$/.test(id) ? Number(id) : id) as Ref; }
  return null;
};

/** The operations for the selected proposals, and a line saying what they make. */
export function captureOps(ex: Extraction, c: ApplyContext): { ops: ApplyableOp[]; summary: string } {
  const keep = ex.proposals.filter((p) => p.selected);
  const ops: ApplyableOp[] = [];
  const made = new Map<string, Ref>();
  const id = () => c.newKey();
  // the people and projects they name that don't exist yet
  for (const person of ex.people) {
    if (person.id != null || person.key === 'self' || !keep.some((p) => p.person?.key === person.key)) continue;
    const key = id();
    ops.push({ id: id(), type: 'person.create', key, fields: { name: person.name } });
    made.set(person.key, `k:${key}`);
  }
  for (const project of ex.projects) {
    if (project.id != null || !keep.some((p) => p.project?.key === project.key)) continue;
    const key = id();
    ops.push({ id: id(), type: 'project.create', key, fields: { name: project.name, status: 'active' } });
    made.set(project.key, `k:${key}`);
  }
  // parents before their subtasks
  const order = [...keep].sort((a, b) => Number(!!a.parent && keep.some((x) => x.id === a.parent)) - Number(!!b.parent && keep.some((x) => x.id === b.parent)));
  const taskKeys = new Map<string, string>();
  let tasks = 0, appts = 0, routines = 0;
  for (const p of order) {
    const person = p.person ? refOf(p.person.key, made) : null;
    const project = p.project ? refOf(p.project.key, made) : null;
    const description = `From captured text: “${p.quote.length > 480 ? `${p.quote.slice(0, 478)}…` : p.quote}”`;
    if (p.kind === 'appointment' && p.appointment) {
      const a = p.appointment;
      const fields = a.time
        ? { title: p.title.value, allDay: false, startAt: resolve(a.date, a.time, c.tz).toISOString(), endAt: new Date(resolve(a.date, a.time, c.tz).getTime() + a.minutes * 60_000).toISOString(), tz: c.tz, description }
        : { title: p.title.value, allDay: true, startDate: a.date, endDate: addDays(a.date, 1), tz: c.tz, description };
      ops.push({ id: id(), type: 'event.create', key: id(), fields });
      appts++;
      continue;
    }
    if (p.kind === 'routine' && p.routine) {
      ops.push({ id: id(), type: 'routine.create', key: id(), ruleKey: id(), rule: p.routine.spec, fields: { title: p.title.value, description, ...(project != null ? { projectId: project } : {}) } });
      routines++;
      continue;
    }
    const role: Role | null = p.person?.role ?? null;
    const waiting = p.kind === 'waiting' || p.kind === 'delegated';
    const key = id();
    taskKeys.set(p.id, key);
    const parent = p.parent && taskKeys.has(p.parent) ? `k:${taskKeys.get(p.parent)!}` as Ref : null;
    const dated = !!(p.deadline || p.scheduled || p.followUp);
    ops.push({ id: id(), type: 'task.create', key, fields: {
      title: p.title.value, description,
      status: waiting ? 'waiting' : dated || project != null || parent ? 'open' : 'inbox',
      ...(waiting ? { expectedBy: p.deadline?.value.date ?? null } : { deadlineDate: p.deadline?.value.date ?? null, deadlineTime: p.deadline?.value.time ?? null }),
      ...(p.scheduled && !waiting ? { scheduledDate: p.scheduled.value.date, scheduledTime: p.scheduled.value.time } : {}),
      ...(p.followUp ? { followUpDate: p.followUp.value } : {}),
      ...(p.priority ? { priority: p.priority } : {}),
      ...(project != null ? { projectId: project } : {}),
      ...(parent ? { parentId: parent } : {}),
      ...(person != null && role ? { people: [{ personId: person, role }] } : {}),
    } });
    tasks++;
    const ranks = ranksBetween(null, null, p.checklist.length);
    p.checklist.forEach((text, i) => ops.push({ id: id(), type: 'checklist.add', taskRef: `k:${key}`, key: id(), text: text.slice(0, 500), rank: ranks[i]! }));
  }
  const people = ops.filter((o) => o.type === 'person.create').length, projects = ops.filter((o) => o.type === 'project.create').length;
  const parts = [tasks && `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`, appts && `${appts} ${appts === 1 ? 'appointment' : 'appointments'}`, routines && `${routines} ${routines === 1 ? 'routine' : 'routines'}`,
    people && `${people} new ${people === 1 ? 'person' : 'people'}`, projects && `${projects} new ${projects === 1 ? 'project' : 'projects'}`].filter(Boolean) as string[];
  return { ops, summary: parts.length ? `Added ${parts.join(', ')} from captured text` : 'Nothing selected' };
}

/** Put every kept top-level task in the offered project (or take them out again). */
export function withOfferedProject(ex: Extraction, on: boolean): Extraction {
  const pr = ex.offeredProject;
  if (!pr) return ex;
  const projects = on ? [...ex.projects.filter((x) => x.key !== pr.key), pr] : ex.projects.filter((x) => x.key !== pr.key);
  return { ...ex, projects, proposals: ex.proposals.map((p) => (p.parent || p.kind === 'appointment' ? p : on ? { ...p, project: { key: pr.key, stated: false } } : p.project?.key === pr.key ? { ...p, project: null } : p)) };
}

/** Settle a flag by choosing one of its options: a date for an ambiguous date, a person for an ambiguous name or "he". */
export function choose(ex: Extraction, proposalId: string, flagIndex: number, value: string): Extraction {
  return {
    ...ex,
    proposals: ex.proposals.map((p) => {
      if (p.id !== proposalId) return p;
      const f = p.flags[flagIndex];
      if (!f) return p;
      const flags = p.flags.filter((_, i) => i !== flagIndex);
      if (f.kind === 'ambiguous_date') {
        const when = { value: { date: value, time: null }, stated: false };
        if (p.kind === 'appointment' && p.appointment) return { ...p, flags, appointment: { ...p.appointment, date: value } };
        return /\b(?:by|before|due)\b/i.test(p.quote) || p.kind === 'waiting' ? { ...p, flags, deadline: when } : { ...p, flags, scheduled: when };
      }
      if (f.kind === 'ambiguous_person' || f.kind === 'pronoun') {
        const role = p.role ?? (p.kind === 'waiting' ? 'waiting_on' : p.kind === 'request' ? 'requester' : p.kind === 'promise' ? 'promised_to' : p.kind === 'delegated' ? 'responsible' : 'involved');
        return { ...p, flags, person: { key: value, role, stated: false } };
      }
      return p;
    }),
    people: ex.people,
  };
}

export type { Proposal };
