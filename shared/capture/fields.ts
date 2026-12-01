// From a parsed line to the fields of a new task, once its project, area and
// people have ids (existing ones, or new ones made alongside it). Used by quick
// add on the device and by the capture API, so both make the same task.

import type { Ref, TaskChanges, TaskPerson } from '../tasks/model';
import type { ParsedCapture } from './parse';

export function fieldsFromCapture(p: ParsedCapture, refs: { project?: Ref | null; area?: Ref | null; people: TaskPerson[] }, defaults: TaskChanges = {}): TaskChanges {
  const f: TaskChanges = { ...defaults, title: p.title || defaults.title || 'Untitled' };
  if (p.scheduled) { f.scheduledDate = p.scheduled.date; f.scheduledTime = p.scheduled.time; }
  if (p.deadline) { f.deadlineDate = p.deadline.date; f.deadlineTime = p.deadline.time; }
  if (p.available) { f.availableDate = p.available.date; f.availableTime = p.available.time; }
  if (p.followUp) f.followUpDate = p.followUp.date;
  if (p.durationMin) f.durationMin = p.durationMin;
  if (p.estimateMin) f.estimateMin = p.estimateMin;
  if (p.priority) f.priority = p.priority;
  if (p.necessity) f.necessity = p.necessity;
  if (p.channel) f.channel = p.channel;
  if (p.tags.length) f.tags = [...new Set([...(defaults.tags ?? []), ...p.tags])];
  if (refs.project != null) { f.projectId = refs.project; if (!defaults.projectId || defaults.projectId !== refs.project) f.sectionId = null; }
  if (refs.area != null) f.areaId = refs.area;
  if (refs.people.length) f.people = [...(defaults.people ?? []), ...refs.people];
  if (p.someday) f.status = 'someday';
  else if (p.waiting) f.status = 'waiting';
  return f;
}
