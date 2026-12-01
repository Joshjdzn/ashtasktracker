// Turning a template into a project: dates resolved from the start (or the
// deadline), variables filled in, your preview changes applied, and every row
// named by a key derived from the project's key. The preview, the device
// (offline), the server and the recurring-project engine all call planProject,
// so what you saw is what gets made, and making it twice makes it once.
//
// Nothing here guesses: a step dated from a deadline the project doesn't have
// gets no date (and the preview says so).

import { addDays, addMonths, daysBetween, parts } from '../time/civil';
import { derivedKey } from '../keys';
import { ranksBetween } from '../rank';
import { type Project, type Ref, type Task, type TaskChanges, TERMINAL } from '../tasks/model';
import type { FieldPatch } from '../tasks/model';
import type { FieldValue } from '../fields';
import { type InstanceInput, type RelDate, type TemplateItem, type TemplatePayload, type TemplatePayloadInput, BUILT_IN_VARIABLES } from './model';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const mdy = (d: string) => { const { y, m, d: day } = parts(d); return `${m}/${day}/${y}`; };

/** A relative date on a real start (and deadline): months first, then days. */
export function resolveRel(r: RelDate | null, start: string, deadline: string | null): { date: string; time: string | null } | null {
  if (!r) return null;
  const base = r.from === 'start' ? start : deadline;
  if (!base) return null;
  return { date: addDays(addMonths(base, r.months), r.days), time: r.time };
}

/** "3 days after the start", "on the deadline", "1 month after the start, less 1 day", "2 days before the deadline, 09:00" */
export function describeRel(r: RelDate): string {
  const anchor = r.from === 'start' ? 'the start' : 'the deadline';
  const span = (n: number, unit: string) => `${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? '' : 's'}`;
  let when: string;
  if (!r.months && !r.days) when = `on ${anchor}`;
  else if (!r.months) when = `${span(r.days, 'day')} ${r.days > 0 ? 'after' : 'before'} ${anchor}`;
  else {
    when = `${span(r.months, 'month')} ${r.months > 0 ? 'after' : 'before'} ${anchor}`;
    // months first, then days: "a month after the start, less a day" is the month's last day
    if (r.days) when += `, ${r.days > 0 ? 'plus' : 'less'} ${span(r.days, 'day')}`;
  }
  return r.time ? `${when}, ${r.time}` : when;
}

/** {{name}} (spaces allowed inside the braces) → its value; an unknown name is left as written. */
export function fillVariables(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (all, name: string) => (name in vars ? vars[name]! : all));
}

export interface Period { start: string; end: string }

/** The built-in variables for a start (and deadline, and a recurring project's period). */
export function builtInVariables(start: string, deadline: string | null, period?: Period): Record<(typeof BUILT_IN_VARIABLES)[number], string> {
  const { y, m } = parts(start);
  return {
    date: mdy(start), start: mdy(start), month: MONTHS[m - 1]!, year: String(y), quarter: `Q${Math.floor((m - 1) / 3) + 1}`,
    deadline: deadline ? mdy(deadline) : '', period_start: mdy(period?.start ?? start), period_end: period?.end ? mdy(period.end) : deadline ? mdy(deadline) : '',
  };
}

export interface PlannedSection { itemKey: string; key: string; name: string; rank: string }
export interface PlannedTask {
  itemKey: string;
  key: string;
  parentKey: string | null;
  sectionKey: string | null;
  /** the task's fields (its project, section and parent are added by whoever makes it) */
  fields: TaskChanges & { fields?: FieldPatch };
  checklist: { key: string; text: string; rank: string }[];
  dependsOn: string[];
  optional: boolean;
}
export interface PlannedProject {
  key: string;
  name: string;
  outcome: string;
  areaId: Ref | null;
  startDate: string;
  deadlineDate: string | null;
  fieldIds: Ref[];
  sections: PlannedSection[];
  tasks: PlannedTask[];
  /** items left out (by you, or under one you left out) */
  excluded: string[];
  /** what didn't fit, in words ("“Pay rent” is dated from the deadline, and there isn't one") */
  warnings: string[];
}

/** The project a template makes, with every row's key derived from the project's key. */
export function planProject(t: TemplatePayload, input: InstanceInput, projectKey: string, period?: Period): PlannedProject {
  const start = input.start;
  const deadline = input.deadline !== undefined ? input.deadline : resolveRel(t.deadline, start, null)?.date ?? null;
  const vars: Record<string, string> = {
    ...Object.fromEntries(t.variables.map((v) => [v.name, v.default])),
    ...builtInVariables(start, deadline, period),
    ...Object.fromEntries(Object.entries(input.variables).filter(([k]) => !(BUILT_IN_VARIABLES as readonly string[]).includes(k))),
  };
  const fill = (s: string) => fillVariables(s, vars);
  const warnings: string[] = [];
  const sectionRanks = ranksBetween(null, null, t.sections.length);
  const sections = t.sections.map((s, i) => ({ itemKey: s.key, key: derivedKey(projectKey, 'section', s.key), name: fill(s.name), rank: sectionRanks[i]! }));
  const sectionKey = new Map(sections.map((s) => [s.itemKey, s.key]));

  // what's left out: anything you excluded, and everything under it
  const byKey = new Map(t.items.map((i) => [i.key, i]));
  const excluded = new Set<string>();
  const out = (i: TemplateItem): boolean => {
    if (input.overrides[i.key]?.exclude) return true;
    return i.parentKey ? out(byKey.get(i.parentKey)!) : false;
  };
  for (const i of t.items) if (out(i)) excluded.add(i.key);
  const kept = t.items.filter((i) => !excluded.has(i.key));
  const keyOf = (k: string) => derivedKey(projectKey, 'task', k);
  const ranks = ranksBetween(null, null, kept.length);
  const rootSection = (i: TemplateItem): string | null => (i.parentKey ? rootSection(byKey.get(i.parentKey)!) : i.sectionKey);

  const tasks: PlannedTask[] = kept.map((i, n) => {
    const o = input.overrides[i.key] ?? {};
    const date = (r: RelDate | null, label: string) => {
      const v = resolveRel(r, start, deadline);
      if (r && !v) warnings.push(`“${fill(i.title)}” has no ${label}: it’s set from the deadline, and this project has none.`);
      return v;
    };
    const sched = date(i.scheduled, 'scheduled date');
    const due = date(i.deadline, 'deadline');
    const from = date(i.start, 'start');
    const to = date(i.end, 'end');
    const fields: PlannedTask['fields'] = {
      title: o.title ?? fill(i.title),
      description: fill(i.description),
      kind: i.kind,
      priority: i.priority,
      necessity: i.necessity,
      channel: i.channel,
      scheduledDate: o.scheduledDate !== undefined ? o.scheduledDate : sched?.date ?? null,
      scheduledTime: o.scheduledDate !== undefined ? (o.scheduledDate ? sched?.time ?? null : null) : sched?.time ?? null,
      deadlineDate: o.deadlineDate !== undefined ? o.deadlineDate : due?.date ?? null,
      deadlineTime: o.deadlineDate !== undefined ? (o.deadlineDate ? due?.time ?? null : null) : due?.time ?? null,
      startDate: o.startDate !== undefined ? o.startDate : from?.date ?? null,
      endDate: o.endDate !== undefined ? o.endDate : to?.date ?? null,
      estimateMin: i.estimateMin,
      tags: i.tags,
      people: o.people ?? i.people,
      notify: i.notify,
      rank: ranks[n]!,
    };
    if (fields.startDate && fields.endDate && fields.endDate < fields.startDate) {
      warnings.push(`“${fields.title}” ended before it started, so its end is left off.`);
      fields.endDate = null;
    }
    if (Object.keys(i.fields).length) fields.fields = i.fields as Record<string, FieldValue>;
    const checkRanks = ranksBetween(null, null, i.checklist.length);
    return {
      itemKey: i.key,
      key: keyOf(i.key),
      parentKey: i.parentKey ? keyOf(i.parentKey) : null,
      sectionKey: (() => { const s = rootSection(i); return s ? sectionKey.get(s) ?? null : null; })(),
      fields,
      checklist: i.checklist.map((text, c) => ({ key: derivedKey(projectKey, 'check', i.key, String(c)), text: fill(text), rank: checkRanks[c]! })),
      dependsOn: i.dependsOn.filter((d) => !excluded.has(d)).map(keyOf),
      optional: i.optional,
    };
  });

  return {
    key: projectKey,
    name: input.name ?? fill(t.name),
    outcome: fill(t.outcome),
    areaId: input.areaId !== undefined ? input.areaId : t.areaId,
    startDate: start,
    deadlineDate: deadline,
    fieldIds: t.fieldIds,
    sections,
    tasks,
    excluded: [...excluded],
    warnings,
  };
}

/**
 * A template from a project: its sections, steps (finished ones too: they're
 * steps next time), subtasks, checklists, milestones, people, estimates,
 * priorities, reminders, custom fields and dependencies. Dates become relative
 * to `anchor` (the start you choose), or to the deadline when `from` says so.
 * Cancelled and skipped steps are left out.
 */
export function templateFromProject(p: Project, tasks: Task[], opts: { anchor: string; from?: 'start' | 'deadline' }): TemplatePayloadInput {
  const mine = tasks.filter((t) => t.projectId != null && String(t.projectId) === String(p.id) && !t.deletedAt && t.kind !== 'occurrence' && t.status !== 'canceled' && t.status !== 'skipped')
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  // parents before their subtasks, so a step's key exists before anything under it
  const ids = new Set(mine.map((t) => String(t.id)));
  const ordered: Task[] = [];
  const place = (t: Task) => {
    if (ordered.includes(t)) return;
    if (t.parentId != null && ids.has(String(t.parentId))) place(mine.find((x) => String(x.id) === String(t.parentId))!);
    ordered.push(t);
  };
  for (const t of mine) place(t);
  const key = new Map(ordered.map((t, i) => [String(t.id), `i${i + 1}`]));
  const sectionKey = new Map(p.sections.map((s, i) => [String(s.id), `s${i + 1}`]));
  const useDeadline = opts.from === 'deadline' && !!p.deadlineDate;
  const rel = (date: string | null, time: string | null = null): RelDate | null => {
    if (!date) return null;
    return useDeadline
      ? { from: 'deadline', months: 0, days: daysBetween(p.deadlineDate!, date), time }
      : { from: 'start', months: 0, days: daysBetween(opts.anchor, date), time };
  };
  return {
    name: p.name,
    outcome: p.outcome,
    areaId: p.areaId,
    deadline: p.deadlineDate ? { from: 'start', months: 0, days: daysBetween(opts.anchor, p.deadlineDate), time: null } : null,
    variables: [],
    sections: p.sections.map((s, i) => ({ key: `s${i + 1}`, name: s.name })),
    fieldIds: p.fieldIds,
    items: ordered.map((t) => ({
      key: key.get(String(t.id))!,
      parentKey: t.parentId != null ? key.get(String(t.parentId)) ?? null : null,
      sectionKey: t.parentId != null && ids.has(String(t.parentId)) ? null : t.sectionId != null ? sectionKey.get(String(t.sectionId)) ?? null : null,
      kind: t.kind === 'milestone' ? 'milestone' : 'task',
      title: t.title,
      description: t.description,
      priority: t.priority,
      necessity: t.necessity,
      optional: false,
      channel: t.channel,
      scheduled: rel(t.scheduledDate, t.scheduledTime),
      deadline: rel(t.deadlineDate, t.deadlineTime),
      start: rel(t.startDate),
      end: rel(t.endDate),
      estimateMin: t.estimateMin,
      checklist: t.checklist.map((c) => c.text),
      tags: t.tags,
      people: t.people,
      notify: t.notify,
      fields: t.fields,
      dependsOn: t.dependsOn.map((d) => key.get(String(d))).filter((k): k is string => !!k),
    })),
  };
}

/** Where a project's tasks start, for a template's anchor: its start date, else its earliest date, else when it was made. */
export function projectAnchor(p: Project, tasks: Task[], today: string): string {
  if (p.startDate) return p.startDate;
  let first: string | null = null;
  for (const t of tasks) {
    if (t.projectId == null || String(t.projectId) !== String(p.id) || t.deletedAt || TERMINAL.has(t.status) && t.status !== 'done') continue;
    for (const d of [t.scheduledDate, t.deadlineDate, t.startDate, t.endDate]) if (d && (!first || d < first)) first = d;
  }
  return first ?? today;
}
